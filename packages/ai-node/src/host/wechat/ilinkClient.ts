/**
 * iLink protocol client — WeChat ClawBot (S9-1, docs/03 F70).
 *
 * Speaks the HTTP/JSON protocol of `https://ilinkai.weixin.qq.com` as documented by
 * Tencent/openclaw-weixin `docs/protocol.md`: bind QR (`get_bot_qrcode` / `get_qrcode_status`),
 * inbound long poll (`getupdates`), outbound text (`sendmessage`) and the lifecycle notices.
 * Every endpoint returns the parsed object; a non-zero business `ret` throws `IlinkError`
 * carrying the code (`-14` = account session paused for an hour, `-2` = throttled OR stale
 * `context_token` — the two share a code). Two deliberate exceptions, both protocol rules:
 * a `get_qrcode_status` timeout / network failure resolves to `wait`, and a `getupdates`
 * timeout resolves to an EMPTY result (the server simply held the request).
 *
 * `fetch`, base URL, clock and randomness are injectable so the unit tests drive a fake
 * transport; nothing here touches the network at import time. Zero dependencies (Node's
 * global `fetch`, `node:crypto`).
 */
import { randomInt, randomUUID } from 'node:crypto';

import { AI_NODE_VERSION } from '../../shared/protocol.ts';

export const ILINK_DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com';
/**
 * First three numbers of `base_info.channel_version`: the official openclaw-weixin plugin
 * generation the server recognises ("This plugin generation is 3.x.x … another host must put
 * the openclaw-weixin version in the first three numbers and its own version in the suffix").
 */
export const ILINK_CHANNEL_VERSION_PREFIX = '3.0.1';
export const ILINK_APP_ID = 'bot';
/** The bind QR is valid for about two minutes (protocol); refreshed through the login session. */
export const ILINK_QR_TTL_MS = 120_000;
/** Host-side cap for one `get_qrcode_status` long poll (the official client waits 35 s; the dialog re-polls). */
export const ILINK_QR_POLL_TIMEOUT_MS = 8_000;
/** Server long poll is 35 s; the margin keeps a slow network from being read as "empty". */
export const ILINK_UPDATES_TIMEOUT_MS = 40_000;
export const ILINK_SEND_TIMEOUT_MS = 15_000;
export const ILINK_NOTIFY_TIMEOUT_MS = 10_000;

/** The transport the client needs: the global `fetch` satisfies it, tests pass a fake. */
export interface IlinkResponseLike {
  ok?: boolean;
  status: number;
  text(): Promise<string>;
}
export type IlinkFetch = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<IlinkResponseLike>;

/** Bind-time credentials the `confirmed` QR status hands out (stored verbatim in the wechat store). */
export interface IlinkCredentials {
  bot_token: string;
  ilink_bot_id: string;
  ilink_user_id: string;
  baseurl: string;
}

/** One inbound message as the server sends it (`WeixinMessage`); unknown fields are kept. */
export interface IlinkMessage {
  seq?: number;
  message_id?: number;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  message_type?: number;
  message_state?: number;
  item_list?: Array<{ type?: number; text_item?: { text?: string } }>;
  context_token?: string;
  [key: string]: unknown;
}

export interface BotQrcode { qrcode: string; content: string; expiresAt: number }
export interface QrcodeStatus {
  status: string;
  /** Any status containing `need_verifycode` (also `confirmed_but_need_verifycode`). */
  needVerifyCode: boolean;
  botToken?: string;
  botId?: string;
  baseUrl?: string;
  userId?: string;
  redirectHost?: string;
}
export interface UpdatesResult {
  ret: number;
  errcode?: number;
  errmsg?: string;
  msgs: IlinkMessage[];
  cursor: string;
  longpollingTimeoutMs?: number;
  /** True when the request timed out: this IS the empty result, not an error. */
  timedOut: boolean;
}
export interface SendResult { ret: number; errmsg?: string }
export interface SendMessageInput {
  toUserId: string;
  text: string;
  contextToken?: string;
  clientId?: string;
}

export interface IlinkClientOptions {
  fetch?: IlinkFetch;
  baseUrl?: string;
  /** `channel_version` prefix (default `ILINK_CHANNEL_VERSION_PREFIX`). */
  version?: string;
  /** This package's version for `channel_version`'s suffix and `bot_agent` (default `AI_NODE_VERSION`). */
  agentVersion?: string;
  /** `X-WECHAT-UIN` (base64 of a decimal uint32); drawn once from `random` when absent. Persist it per install. */
  uin?: string;
  /** [0, 1) source for the uin draw (tests make it deterministic). */
  random?: () => number;
  now?: () => number;
  timeouts?: Partial<{ qr: number; qrPoll: number; updates: number; send: number; notify: number }>;
}

/**
 * Business / transport failure of one endpoint. `code`:
 * `ILINK` (non-zero `ret`/`errcode`, see `ret`), `HTTP` (non-2xx), `NETWORK`, `TIMEOUT`, `BAD_REPLY`.
 */
export class IlinkError extends Error {
  readonly code: 'ILINK' | 'HTTP' | 'NETWORK' | 'TIMEOUT' | 'BAD_REPLY';
  readonly ret: number | undefined;
  readonly errcode: number | undefined;
  readonly status: number | undefined;

  constructor(code: 'ILINK' | 'HTTP' | 'NETWORK' | 'TIMEOUT' | 'BAD_REPLY', message: string, extra: { ret?: number; errcode?: number; status?: number } = {}) {
    super(message);
    this.name = 'IlinkError';
    this.code = code;
    this.ret = extra.ret;
    this.errcode = extra.errcode;
    this.status = extra.status;
  }
}

/** The business code of an error: `ret` when non-zero, else `errcode` (for the log / the UI). */
export function ilinkCode(error: unknown): number | undefined {
  if (!(error instanceof IlinkError)) return undefined;
  if (error.ret !== undefined && error.ret !== 0) return error.ret;
  return error.errcode;
}

/** `ret` / `errcode` `-14`: the account session is paused for an hour (stop polling meanwhile). */
export function isAccountPaused(error: unknown): boolean {
  const code = ilinkCode(error);
  return code === -14;
}

/** `ret` `-2`: rate limit OR expired `context_token` (indistinguishable; the caller queues and retries after the next inbound message). */
export function isThrottled(error: unknown): boolean {
  return error instanceof IlinkError && error.ret === -2;
}

/** Logs only ever show the first 6 characters of a bot token. */
export function redactToken(token: string | undefined): string {
  return token === undefined || token === '' ? '(none)' : `${token.slice(0, 6)}…`;
}

/** `iLink-App-ClientVersion`: `0x00MMNNPP` of a `major.minor.patch` prefix as a decimal string; unparseable → `0`. */
export function encodeClientVersion(version: string): string {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) return '0';
  const value = ((Number(match[1]) & 0xff) << 16) | ((Number(match[2]) & 0xff) << 8) | (Number(match[3]) & 0xff);
  return String(value);
}

/** `X-WECHAT-UIN`: base64 of the decimal text of a random uint32. */
export function encodeUin(uint32: number): string {
  return Buffer.from(String(uint32 >>> 0), 'utf8').toString('base64');
}

export function randomUint32(random: () => number): number {
  return Math.floor(random() * 0x1_0000_0000) >>> 0;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export class IlinkClient {
  private readonly fetchFn: IlinkFetch;
  private readonly version: string;
  private readonly agentVersion: string;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly timeouts: { qr: number; qrPoll: number; updates: number; send: number; notify: number };
  private readonly uinValue: string;
  private botToken: string | undefined;
  /** The origin the bind QR always comes from (protocol: the QR flow starts at the fixed base URL). */
  private readonly fixedBaseUrl: string;
  /** Origin of the authenticated bot API: the credentials' `baseurl`, else the fixed base. */
  baseUrl: string;

  constructor(options: IlinkClientOptions = {}) {
    this.fetchFn = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.fixedBaseUrl = (options.baseUrl ?? ILINK_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.baseUrl = this.fixedBaseUrl;
    this.version = options.version ?? ILINK_CHANNEL_VERSION_PREFIX;
    this.agentVersion = options.agentVersion ?? AI_NODE_VERSION;
    this.random = options.random ?? (() => randomInt(0, 0x1_0000_0000) / 0x1_0000_0000);
    this.now = options.now ?? Date.now;
    this.timeouts = {
      qr: ILINK_QR_POLL_TIMEOUT_MS,
      qrPoll: ILINK_QR_POLL_TIMEOUT_MS,
      updates: ILINK_UPDATES_TIMEOUT_MS,
      send: ILINK_SEND_TIMEOUT_MS,
      notify: ILINK_NOTIFY_TIMEOUT_MS,
      ...options.timeouts,
    };
    this.uinValue = options.uin ?? encodeUin(randomUint32(this.random));
  }

  /** The stable `X-WECHAT-UIN` of this client (persist it in the wechat store). */
  get uin(): string {
    return this.uinValue;
  }

  get hasCredentials(): boolean {
    return this.botToken !== undefined;
  }

  /** Install / clear the bot token; a `baseurl` of the form `https://host[/path]` also moves the bot API origin. */
  setCredentials(credentials: IlinkCredentials | undefined): void {
    this.botToken = credentials === undefined ? undefined : credentials.bot_token;
    const base = credentials === undefined ? undefined : nonEmptyString(credentials.baseurl);
    this.baseUrl = base !== undefined && /^https?:\/\/\S+$/.test(base) ? base.replace(/\/+$/, '') : this.fixedBaseUrl;
  }

  /** `base_info` of every authenticated POST: `"<openclaw-weixin generation>/ai-node-<package>"` and `ai-node/<package>`. */
  baseInfo(): { channel_version: string; bot_agent: string } {
    return { channel_version: `${this.version}/ai-node-${this.agentVersion}`, bot_agent: `ai-node/${this.agentVersion}` };
  }

  private headers(kind: 'full' | 'json-noauth' | 'app-only'): Record<string, string> {
    const app: Record<string, string> = { 'iLink-App-Id': ILINK_APP_ID, 'iLink-App-ClientVersion': encodeClientVersion(this.version) };
    if (kind === 'app-only') return app;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': this.uinValue, ...app };
    if (kind === 'full' && this.botToken !== undefined) headers.Authorization = `Bearer ${this.botToken}`;
    return headers;
  }

  private async request(path: string, init: { method: 'GET' | 'POST'; body?: unknown; headers: Record<string, string>; timeoutMs: number; signal?: AbortSignal; host?: string }): Promise<unknown> {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = (): void => controller.abort();
    if (init.signal?.aborted) onAbort();
    else init.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, init.timeoutMs);
    const url = `${init.host ?? this.baseUrl}${path}`;
    try {
      const response = await this.fetchFn(url, { method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: controller.signal });
      const text = await response.text();
      const ok = response.ok ?? (response.status >= 200 && response.status < 300);
      if (!ok) throw new IlinkError('HTTP', `HTTP ${response.status} from ${path}`, { status: response.status });
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new IlinkError('BAD_REPLY', `non-JSON reply from ${path}: ${text.slice(0, 80)}`);
      }
    } catch (error) {
      if (timedOut) throw new IlinkError('TIMEOUT', `${path} timed out after ${init.timeoutMs}ms`);
      if (error instanceof IlinkError) throw error;
      throw new IlinkError('NETWORK', `${path}: ${describe(error)}`);
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Step 1 of binding: `POST get_bot_qrcode?bot_type=3` with ONLY `local_token_list` (self bind); always the fixed base URL. */
  async getBotQrcode(): Promise<BotQrcode> {
    const reply = await this.request('/ilink/bot/get_bot_qrcode?bot_type=3', { method: 'POST', body: { local_token_list: [] }, headers: this.headers('json-noauth'), timeoutMs: this.timeouts.qr, host: this.fixedBaseUrl });
    const record = isRecord(reply) ? reply : {};
    const qrcode = nonEmptyString(record.qrcode);
    if (qrcode === undefined) throw new IlinkError('BAD_REPLY', 'get_bot_qrcode: missing qrcode');
    return { qrcode, content: typeof record.qrcode_img_content === 'string' ? record.qrcode_img_content : '', expiresAt: this.now() + ILINK_QR_TTL_MS };
  }

  /**
   * One long poll of the bind status (`GET get_qrcode_status?qrcode=…[&verify_code=…]`), capped at
   * `qrPoll` ms. A timeout, network error or bad reply resolves to `wait` (protocol rule), so the
   * caller simply polls again. `host` overrides the origin after `scaned_but_redirect` (else the fixed base URL).
   */
  async pollQrcodeStatus(qrcode: string, verifyCode?: string, host?: string): Promise<QrcodeStatus> {
    const query = `qrcode=${encodeURIComponent(qrcode)}${verifyCode === undefined || verifyCode === '' ? '' : `&verify_code=${encodeURIComponent(verifyCode)}`}`;
    let reply: unknown;
    try {
      reply = await this.request(`/ilink/bot/get_qrcode_status?${query}`, { method: 'GET', headers: this.headers('app-only'), timeoutMs: this.timeouts.qrPoll, host: host ?? this.fixedBaseUrl });
    } catch {
      return { status: 'wait', needVerifyCode: false };
    }
    const record = isRecord(reply) ? reply : {};
    const status = nonEmptyString(record.status) ?? 'wait';
    return {
      status,
      needVerifyCode: status.includes('need_verifycode'),
      botToken: nonEmptyString(record.bot_token),
      botId: nonEmptyString(record.ilink_bot_id),
      baseUrl: nonEmptyString(record.baseurl),
      userId: nonEmptyString(record.ilink_user_id),
      redirectHost: nonEmptyString(record.redirect_host),
    };
  }

  /**
   * Inbound long poll. A timeout resolves to an EMPTY result (`timedOut: true`, no cursor); any
   * other failure (HTTP, network, non-zero `ret` / `errcode` such as `-14`) throws `IlinkError`.
   */
  async getUpdates(cursor: string, signal?: AbortSignal): Promise<UpdatesResult> {
    let reply: unknown;
    try {
      reply = await this.request('/ilink/bot/getupdates', { method: 'POST', body: { get_updates_buf: cursor, base_info: this.baseInfo() }, headers: this.headers('full'), timeoutMs: this.timeouts.updates, signal });
    } catch (error) {
      if (error instanceof IlinkError && error.code === 'TIMEOUT') return { ret: 0, errcode: undefined, errmsg: undefined, msgs: [], cursor: '', longpollingTimeoutMs: undefined, timedOut: true };
      throw error;
    }
    const record = isRecord(reply) ? reply : {};
    const ret = typeof record.ret === 'number' ? record.ret : 0;
    const errcode = typeof record.errcode === 'number' ? record.errcode : undefined;
    if (ret !== 0 || errcode !== undefined && errcode !== 0) {
      const detail = typeof record.errmsg === 'string' && record.errmsg !== '' ? record.errmsg : errcode !== undefined && errcode !== 0 ? `errcode ${errcode}` : `ret ${ret}`;
      throw new IlinkError('ILINK', `getupdates: ${detail}`, { ret, errcode });
    }
    return {
      ret,
      errcode,
      errmsg: typeof record.errmsg === 'string' ? record.errmsg : undefined,
      msgs: Array.isArray(record.msgs) ? record.msgs.filter(isRecord) as IlinkMessage[] : [],
      cursor: typeof record.get_updates_buf === 'string' ? record.get_updates_buf : '',
      longpollingTimeoutMs: typeof record.longpolling_timeout_ms === 'number' ? record.longpolling_timeout_ms : undefined,
      timedOut: false,
    };
  }

  /** Outbound text (`POST sendmessage`); `context_token` is included only when known (it is absent before the first inbound message). */
  async sendMessage(input: SendMessageInput): Promise<SendResult> {
    const msg: Record<string, unknown> = {
      from_user_id: '',
      to_user_id: input.toUserId,
      client_id: input.clientId ?? randomUUID(),
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text: input.text } }],
    };
    if (input.contextToken !== undefined && input.contextToken !== '') msg.context_token = input.contextToken;
    return this.send('/ilink/bot/sendmessage', { msg, base_info: this.baseInfo() }, this.timeouts.send);
  }

  /** Client started (`POST msg/notifystart`): failure is logged by the caller, never blocks. */
  notifyStart(): Promise<SendResult> {
    return this.send('/ilink/bot/msg/notifystart', { base_info: this.baseInfo() }, this.timeouts.notify);
  }

  /** Client stopped (`POST msg/notifystop`), sent by the poller's `stop()`. */
  notifyStop(): Promise<SendResult> {
    return this.send('/ilink/bot/msg/notifystop', { base_info: this.baseInfo() }, this.timeouts.notify);
  }

  private async send(path: string, body: unknown, timeoutMs: number): Promise<SendResult> {
    const reply = await this.request(path, { method: 'POST', body, headers: this.headers('full'), timeoutMs });
    const record = isRecord(reply) ? reply : {};
    const ret = typeof record.ret === 'number' ? record.ret : 0;
    if (ret !== 0) throw new IlinkError('ILINK', `${path}: ${typeof record.errmsg === 'string' && record.errmsg !== '' ? record.errmsg : `ret ${ret}`}`, { ret });
    return { ret, errmsg: typeof record.errmsg === 'string' ? record.errmsg : undefined };
  }
}
