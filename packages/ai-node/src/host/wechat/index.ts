/**
 * WechatModule — the Host-side face of the WeChat ClawBot channel (S9-1): what the Remote's five
 * `wechat*` methods delegate to and what later cards hook into.
 *
 * - Binding is a Host-side session: `loginStart()` fetches a bind QR, every `loginPoll()` is one
 *   status long poll; `confirmed` persists the credentials and starts the poller, `expired` /
 *   `verify_code_blocked` refresh the QR at most 3 times, `scaned_but_redirect` moves the status
 *   polls to `https://<redirect_host>`, `need_verifycode*` asks the dialog for the digits.
 * - `autostart()` (plugin load) starts the poller when credentials exist — no re-scan after a
 *   reload; `dispose()` (the effect's disposer) stops it. `mountWechat()` wires both to `ctx.effect`.
 * - Inbound: the poller de-duplicates and refreshes `contextToken`, then `handleMessage()` sends
 *   the activation reply to the FIRST message after binding and hands every message to the
 *   handler installed through `setOnMessage()` (S9-2's bridge; S9-3's flush runs there too).
 * - Outbound: `sendText()` splits long text (≤ 1500 chars per message) and reports `-2`
 *   (throttled / stale token) as `throttled` so S9-3 can queue instead of losing the text.
 *
 * The module is a plain class over a `WechatStore` and an injectable transport; it never throws
 * at the Remote boundary (every method answers a `RemoteReply`), and it logs a bot token only
 * through `redactToken` (first 6 characters).
 */
import { randomUUID } from 'node:crypto';

import { IlinkClient, IlinkError, ilinkCode, isThrottled, redactToken, type IlinkCredentials, type IlinkFetch } from './ilinkClient.ts';
import { WechatPoller, type InboundMessage, type MessageHandler, type Wait } from './poller.ts';
import type { WechatState, WechatStore } from './wechat-store.ts';
import type { RemoteReply, WechatLoginPollReply, WechatLoginPollRequest, WechatLoginStartReply, WechatSendTestReply, WechatStatusReply } from '../../shared/protocol.ts';
import type { HostCtx } from '../cordis-types.ts';

/** Sent (once) in reply to the first inbound message after binding: it proves the bot→user direction. */
export const ACTIVATED_REPLY = '微信遥控已激活。发「状态」看运行中的图，回复数字选一个；有需要你拍板的事我会发在这里，直接回复就是答复。发「帮助」看全部命令。';
/** Body of the dialog's 「发送测试消息」. */
export const TEST_MESSAGE = '【ai-node】微信通道测试：收到这条说明 电脑 → 微信 方向正常。在微信里回一条消息，可以验证 微信 → 电脑。';
/** `expired` / `verify_code_blocked` refresh the bind QR at most this many times per login. */
export const MAX_LOGIN_REFRESHES = 3;
/** Outbound texts are split into messages of at most this many characters (conservative; the official cap is not published). */
export const SEND_CHUNK_LIMIT = 1500;

interface LoginSession {
  qrcode: string;
  expiresAt: number;
  /** `https://<redirect_host>` after `scaned_but_redirect`; the QR itself always comes from the fixed base. */
  host?: string;
  refreshes: number;
}

export interface WechatModuleDeps {
  store: WechatStore;
  fetch?: IlinkFetch;
  now?: () => number;
  random?: () => number;
  log?: (line: string) => void;
  wait?: Wait;
  /** `client_id` of an outbound message (default: a UUID); injectable for tests. */
  newClientId?: () => string;
}

export type SendOutcome =
  | { ok: true; sent: number }
  | { ok: false; code: string; error: string; throttled: boolean; sent: number };

function fail<T>(code: string, message: string): RemoteReply<T> {
  return { ok: false, code, message };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sendCode(error: unknown): string {
  const code = ilinkCode(error);
  if (code !== undefined) return String(code);
  return error instanceof IlinkError ? error.code : 'ERROR';
}

function redactId(id: string): string {
  return `${id.slice(0, 4)}…`;
}

/** Split `text` into pieces of at most `limit` code points, in order; empty text → no pieces. */
export function splitText(text: string, limit: number = SEND_CHUNK_LIMIT): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += limit) out.push(chars.slice(i, i + limit).join(''));
  return out;
}

export class WechatModule {
  readonly client: IlinkClient;
  private readonly store: WechatStore;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly wait: Wait | undefined;
  private readonly newClientId: () => string;
  private poller: WechatPoller | undefined;
  private login: LoginSession | undefined;
  private handler: MessageHandler | undefined;

  constructor(deps: WechatModuleDeps) {
    this.store = deps.store;
    this.log = deps.log ?? (() => undefined);
    this.now = deps.now ?? Date.now;
    this.wait = deps.wait;
    this.newClientId = deps.newClientId ?? randomUUID;
    const state = deps.store.load();
    this.client = new IlinkClient({ fetch: deps.fetch, uin: state.uin, random: deps.random, now: this.now });
    this.client.setCredentials(state.credentials);
    // The uin is drawn once per install and persisted so every later client reuses it.
    if (state.uin === undefined) void deps.store.patch({ uin: this.client.uin }).catch((error) => this.log(`wechat: could not persist uin: ${describe(error)}`));
  }

  /** Snapshot for the dialog. `polling` reflects the live poller; `lastError` is its last failure code. */
  status(): WechatStatusReply {
    const state = this.store.load();
    const pausedUntil = this.poller?.pausedUntil;
    return {
      bound: state.credentials !== undefined,
      polling: this.poller?.running === true,
      ...(pausedUntil === undefined ? {} : { pausedUntil }),
      ...(state.lastInboundAt === undefined ? {} : { lastInboundAt: state.lastInboundAt }),
      ...(state.lastError === undefined ? {} : { lastError: state.lastError }),
      pendingCount: state.pending.length,
      activated: state.activatedAt !== undefined,
    };
  }

  /** Plugin load: with saved credentials the poller starts by itself (no re-scan after a reload). */
  async autostart(): Promise<void> {
    const state = this.sync();
    if (state.credentials === undefined) {
      this.log('wechat: not bound, poller idle');
      return;
    }
    await this.startPoller(state.credentials.ilink_user_id);
  }

  /** Stop the poller; credentials stay (a reload must not ask for a new scan). */
  async dispose(): Promise<void> {
    this.login = undefined;
    await this.stopPoller();
  }

  /** Later cards: S9-2 routes texts into its bridge, S9-3 flushes pending notifications first. */
  setOnMessage(handler: MessageHandler | undefined): void {
    this.handler = handler;
  }

  /** Fetch a bind QR (self bind: `local_token_list` only). Refused while bound — unbind first. */
  async loginStart(): Promise<RemoteReply<WechatLoginStartReply>> {
    const state = this.sync();
    if (state.credentials !== undefined) return fail('ALREADY_BOUND', 'already bound; unbind first');
    try {
      const qr = await this.client.getBotQrcode();
      this.login = { qrcode: qr.qrcode, expiresAt: qr.expiresAt, refreshes: 0 };
      this.log('wechat: bind qr fetched');
      return { ok: true, data: qr };
    } catch (error) {
      return fail('ILINK', describe(error));
    }
  }

  /** One `get_qrcode_status` long poll (≤ 8 s). `confirmed` saves the credentials and starts the poller. */
  async loginPoll(request: WechatLoginPollRequest): Promise<RemoteReply<WechatLoginPollReply>> {
    const session = this.login;
    if (session === undefined || typeof request.qrcode !== 'string' || request.qrcode !== session.qrcode) {
      return fail('BAD_REQUEST', 'no login session for this qrcode; call wechatLoginStart');
    }
    const status = await this.client.pollQrcodeStatus(session.qrcode, request.verifyCode, session.host);
    switch (status.status) {
      case 'confirmed': {
        if (status.botToken === undefined || status.botId === undefined || status.userId === undefined) return fail('BAD_REPLY', 'confirmed without credentials');
        const credentials: IlinkCredentials = { bot_token: status.botToken, ilink_bot_id: status.botId, ilink_user_id: status.userId, baseurl: status.baseUrl ?? '' };
        this.client.setCredentials(credentials);
        this.login = undefined;
        await this.store.patch({ credentials, uin: this.client.uin, cursor: '', contextToken: undefined, activatedAt: undefined, lastInboundAt: undefined, lastOutboundAt: undefined, lastError: undefined, dedupe: [] });
        this.log(`wechat: bound user=${redactId(credentials.ilink_user_id)} token=${redactToken(credentials.bot_token)}`);
        await this.startPoller(credentials.ilink_user_id);
        return { ok: true, data: { status: 'confirmed' } };
      }
      case 'expired':
      case 'verify_code_blocked': {
        if (session.refreshes >= MAX_LOGIN_REFRESHES) return { ok: true, data: { status: status.status, attemptsLeft: 0 } };
        try {
          const qr = await this.client.getBotQrcode();
          session.refreshes += 1;
          session.qrcode = qr.qrcode;
          session.expiresAt = qr.expiresAt;
          session.host = undefined;
          this.log(`wechat: bind qr refreshed (${session.refreshes}/${MAX_LOGIN_REFRESHES}) after ${status.status}`);
          return { ok: true, data: { status: status.status, attemptsLeft: MAX_LOGIN_REFRESHES - session.refreshes, qrcode: qr.qrcode, content: qr.content, expiresAt: qr.expiresAt } };
        } catch (error) {
          return fail('ILINK', describe(error));
        }
      }
      case 'scaned_but_redirect':
        if (status.redirectHost !== undefined) session.host = `https://${status.redirectHost}`;
        return { ok: true, data: { status: status.status } };
      default:
        return { ok: true, data: { status: status.status, ...(status.needVerifyCode ? { needVerifyCode: true } : {}) } };
    }
  }

  /** Stop the poller and forget the credentials (and the cursor / token that belong to them). */
  async unbind(): Promise<void> {
    await this.stopPoller();
    this.login = undefined;
    this.client.setCredentials(undefined);
    await this.store.patch({ credentials: undefined, cursor: '', contextToken: undefined, activatedAt: undefined, lastInboundAt: undefined, lastOutboundAt: undefined, lastError: undefined, dedupe: [] });
    this.log('wechat: unbound');
  }

  /** The dialog's test: one message through the normal outbound path. */
  async sendTest(): Promise<WechatSendTestReply> {
    const outcome = await this.sendText(TEST_MESSAGE);
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.code };
  }

  /**
   * Send `text` (split into ≤ `SEND_CHUNK_LIMIT`-char messages, in order) to the bound user using
   * `contextToken` (default: the latest stored one). `-2` (throttled or stale token) is reported
   * as `throttled` — the caller keeps the text for after the next inbound message.
   */
  async sendText(text: string, contextToken?: string): Promise<SendOutcome> {
    const state = this.sync();
    const credentials = state.credentials;
    if (credentials === undefined) return { ok: false, code: 'NOT_BOUND', error: 'not bound', throttled: false, sent: 0 };
    const token = contextToken ?? state.contextToken;
    if (token === undefined || token === '') return { ok: false, code: 'NO_CONTEXT', error: 'no context_token yet: the user has not sent a message since binding', throttled: false, sent: 0 };
    let sent = 0;
    for (const chunk of splitText(text)) {
      try {
        await this.client.sendMessage({ toUserId: credentials.ilink_user_id, text: chunk, contextToken: token, clientId: this.newClientId() });
        sent += 1;
      } catch (error) {
        this.log(`wechat: sendmessage failed (${sendCode(error)}): ${describe(error)}`);
        return { ok: false, code: sendCode(error), error: describe(error), throttled: isThrottled(error), sent };
      }
    }
    if (sent > 0) await this.store.patch({ lastOutboundAt: this.now() });
    return { ok: true, sent };
  }

  /** Re-read the store into the client: the store is the source of truth for credentials. */
  private sync(): WechatState {
    const state = this.store.load();
    this.client.setCredentials(state.credentials);
    return state;
  }

  private async startPoller(userId: string): Promise<void> {
    if (this.poller?.running === true) return;
    this.poller = new WechatPoller({ client: this.client, store: this.store, userId, onMessage: (message) => this.handleMessage(message), log: (line) => this.log(`wechat ${line}`), now: this.now, wait: this.wait });
    await this.poller.start();
  }

  private async stopPoller(): Promise<void> {
    const poller = this.poller;
    this.poller = undefined;
    if (poller !== undefined) await poller.stop();
  }

  /** First message after binding → activation reply (and `activatedAt`); then the installed handler, if any. */
  private async handleMessage(message: InboundMessage): Promise<void> {
    const state = this.store.load();
    if (state.activatedAt === undefined) {
      const outcome = await this.sendText(ACTIVATED_REPLY, message.contextToken ?? state.contextToken);
      if (outcome.ok) {
        await this.store.patch({ activatedAt: this.now() });
        this.log('wechat: activation reply sent');
      } else {
        this.log(`wechat: activation reply failed (${outcome.code})`);
      }
    }
    if (this.handler !== undefined) await this.handler(message);
  }
}

/** Register the module on the storage scope: autostart now, stop the poller when the scope goes away. */
export function mountWechat(scoped: Pick<HostCtx, 'effect'>, wechat: WechatModule): void {
  scoped.effect(() => {
    void wechat.autostart();
    return () => wechat.dispose();
  }, 'ai-node: wechat');
}
