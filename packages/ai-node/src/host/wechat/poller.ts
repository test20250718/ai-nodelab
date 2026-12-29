/**
 * WechatPoller — the inbound long-poll loop of the WeChat channel (S9-1, docs/03 F70).
 *
 * One loop, one in-flight `getupdates` at a time: send the stored cursor → the server holds the
 * request until a message arrives or ~35 s pass → process what came back → repeat. Rules
 * (card + protocol):
 * - a timeout IS the empty result (the client resolves it), the loop simply goes round again;
 * - `ret`/`errcode` `-14` → the account session is paused: no requests for an hour
 *   (`pausedUntil`), then polling resumes by itself;
 * - any other failure → exponential backoff 1 s → 2 s → … capped at 60 s, reset by a success;
 * - the cursor is saved only when the server returned a non-empty `get_updates_buf`;
 * - only the bound user's own text (`from_user_id === ilink_user_id`, `message_type === 1`)
 *   reaches `onMessage`; delivery is at-least-once, so `message_id`s are de-duplicated
 *   against the last 1000 (persisted);
 * - every accepted message refreshes `contextToken` / `lastInboundAt` BEFORE handlers run
 *   (replies need that token; it is what expires after 24 h of silence).
 *
 * Lifecycle: `start()` sends `notifystart`, `stop()` aborts the in-flight request, waits for
 * the loop, then sends `notifystop` — both notices only log on failure. Time (`now`) and the
 * sleep (`wait`) are injectable, so the unit test drives pause / backoff with a fake clock.
 */
import { IlinkError, ilinkCode, isAccountPaused, type IlinkMessage, type UpdatesResult } from './ilinkClient.ts';
import { WECHAT_DEDUPE_LIMIT, type WechatState, type WechatStore } from './wechat-store.ts';

/** What a handler receives: the user's text plus what a reply needs. */
export interface InboundMessage {
  messageId?: number;
  text: string;
  fromUserId: string;
  /** Latest conversation token (also already persisted as the store's `contextToken`). */
  contextToken?: string;
  /** When the poller accepted it (`now()`). */
  at: number;
}

export type MessageHandler = (message: InboundMessage) => Promise<void> | void;

/** The slice of `IlinkClient` the poller uses; tests pass a scripted double. */
export interface PollerClient {
  notifyStart(): Promise<unknown>;
  notifyStop(): Promise<unknown>;
  getUpdates(cursor: string, signal?: AbortSignal): Promise<UpdatesResult>;
}

/** Sleep that ends early when aborted. */
export type Wait = (ms: number, signal: AbortSignal) => Promise<void>;

export function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal.aborted) done();
    else signal.addEventListener('abort', done, { once: true });
  });
}

export interface PollerDeps {
  client: PollerClient;
  store: WechatStore;
  /** `ilink_user_id`: the only sender whose messages are processed. */
  userId: string;
  onMessage: MessageHandler;
  log?: (line: string) => void;
  now?: () => number;
  wait?: Wait;
  /** `-14` pause (default one hour). */
  pauseMs?: number;
  /** First retry delay after a failure (default 1 s); doubles up to `maxBackoffMs` (60 s). */
  backoffMs?: number;
  maxBackoffMs?: number;
}

/** The text of a message: its `item_list[].type === 1` `text_item.text`s joined in order. */
export function textOf(message: IlinkMessage): string {
  const items = Array.isArray(message.item_list) ? message.item_list : [];
  const parts: string[] = [];
  for (const item of items) {
    if (item !== null && typeof item === 'object' && item.type === 1 && typeof item.text_item?.text === 'string') parts.push(item.text_item.text);
  }
  return parts.join('');
}

/** Only the bound user's own text messages are processed (docs/调研 §4.4: everything else is ignored). */
export function isOwnText(message: IlinkMessage, userId: string): boolean {
  return message.from_user_id === userId && message.message_type === 1;
}

/** De-dupe key: `message_id` (number or numeric string), else `seq`; undefined = cannot de-dupe. */
export function dedupeKey(message: IlinkMessage): number | undefined {
  const id = message.message_id;
  if (typeof id === 'number' && Number.isFinite(id)) return id;
  if (typeof id === 'string' && id !== '' && Number.isFinite(Number(id))) return Number(id);
  return typeof message.seq === 'number' && Number.isFinite(message.seq) ? message.seq : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  const code = ilinkCode(error);
  if (code !== undefined) return String(code);
  return error instanceof IlinkError ? error.code : 'ERROR';
}

function redactId(id: unknown): string {
  return typeof id === 'string' && id !== '' ? `${id.slice(0, 4)}…` : '(none)';
}

export class WechatPoller {
  private readonly deps: PollerDeps;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly wait: Wait;
  private readonly pauseMs: number;
  private readonly backoffMs: number;
  private readonly maxBackoffMs: number;
  private runningFlag = false;
  private loop: Promise<void> | undefined;
  private aborter: AbortController | undefined;
  private pausedUntilValue: number | undefined;
  private lastErrorCode: string | undefined;

  constructor(deps: PollerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => undefined);
    this.wait = deps.wait ?? defaultWait;
    this.pauseMs = deps.pauseMs ?? 3_600_000;
    this.backoffMs = deps.backoffMs ?? 1_000;
    this.maxBackoffMs = deps.maxBackoffMs ?? 60_000;
  }

  get running(): boolean {
    return this.runningFlag;
  }

  /** While paused by `-14`: when polling resumes (epoch ms). */
  get pausedUntil(): number | undefined {
    return this.pausedUntilValue;
  }

  /** Short code of the last failure (`-14`, `NETWORK`, …); undefined while healthy. */
  get lastError(): string | undefined {
    return this.lastErrorCode;
  }

  /** Idempotent. `notifystart` first (failure only logged), then the loop runs in the background. */
  async start(): Promise<void> {
    if (this.runningFlag) return;
    this.runningFlag = true;
    this.pausedUntilValue = undefined;
    this.lastErrorCode = undefined;
    this.aborter = new AbortController();
    try {
      await this.deps.client.notifyStart();
      this.log('poller: notifystart sent');
    } catch (error) {
      this.log(`poller: notifystart failed: ${describe(error)}`);
    }
    if (!this.runningFlag) return;
    const signal = this.aborter.signal;
    this.loop = this.run(signal).catch((error) => {
      this.runningFlag = false;
      this.log(`poller: loop crashed: ${describe(error)}`);
    });
  }

  /** Idempotent. Aborts the in-flight request, waits for the loop to settle, then `notifystop`. */
  async stop(): Promise<void> {
    if (!this.runningFlag) return;
    this.runningFlag = false;
    this.pausedUntilValue = undefined;
    this.aborter?.abort();
    await (this.loop ?? Promise.resolve());
    this.aborter = undefined;
    this.loop = undefined;
    try {
      await this.deps.client.notifyStop();
      this.log('poller: notifystop sent');
    } catch (error) {
      this.log(`poller: notifystop failed: ${describe(error)}`);
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    let backoff = this.backoffMs;
    while (this.runningFlag) {
      if (this.pausedUntilValue !== undefined) {
        const remaining = this.pausedUntilValue - this.now();
        if (remaining > 0) {
          await this.wait(remaining, signal);
          continue;
        }
        this.pausedUntilValue = undefined;
        this.log('poller: pause over, polling again');
      }
      try {
        const result = await this.deps.client.getUpdates(this.deps.store.load().cursor, signal);
        if (!this.runningFlag) break;
        backoff = this.backoffMs;
        if (this.lastErrorCode !== undefined) {
          this.lastErrorCode = undefined;
          await this.deps.store.patch({ lastError: undefined });
        }
        await this.ingest(result);
      } catch (error) {
        if (!this.runningFlag) break;
        if (isAccountPaused(error)) {
          this.pausedUntilValue = this.now() + this.pauseMs;
          await this.noteError('-14', `account session paused (-14); polling resumes at ${new Date(this.pausedUntilValue).toISOString()}`);
          continue;
        }
        await this.noteError(errorCode(error), `getupdates failed: ${describe(error)}; retry in ${backoff}ms`);
        await this.wait(backoff, signal);
        backoff = Math.min(backoff * 2, this.maxBackoffMs);
      }
    }
  }

  private async noteError(code: string, line: string): Promise<void> {
    this.lastErrorCode = code;
    this.log(`poller: ${line}`);
    try {
      await this.deps.store.patch({ lastError: code });
    } catch (error) {
      this.log(`poller: could not persist lastError: ${describe(error)}`);
    }
  }

  /** Filter → de-dupe → persist cursor / token / timestamps → dispatch each accepted message. */
  private async ingest(result: UpdatesResult): Promise<void> {
    const state = this.deps.store.load();
    const dedupe = [...state.dedupe];
    const accepted: IlinkMessage[] = [];
    for (const message of result.msgs) {
      if (!isOwnText(message, this.deps.userId)) {
        this.log(`poller: ignored message from=${redactId(message.from_user_id)} type=${String(message.message_type)}`);
        continue;
      }
      const key = dedupeKey(message);
      if (key !== undefined) {
        if (dedupe.includes(key)) {
          this.log(`poller: duplicate message ${key} skipped`);
          continue;
        }
        dedupe.push(key);
      }
      accepted.push(message);
    }
    while (dedupe.length > WECHAT_DEDUPE_LIMIT) dedupe.shift();
    const patch: Partial<WechatState> = {};
    if (result.cursor !== '') patch.cursor = result.cursor;
    if (accepted.length > 0) {
      const latest = accepted[accepted.length - 1] as IlinkMessage;
      if (typeof latest.context_token === 'string' && latest.context_token !== '') patch.contextToken = latest.context_token;
      patch.lastInboundAt = this.now();
      patch.dedupe = dedupe;
    }
    if (Object.keys(patch).length > 0) await this.deps.store.patch(patch);
    for (const message of accepted) {
      const inbound: InboundMessage = {
        messageId: dedupeKey(message),
        text: textOf(message),
        fromUserId: this.deps.userId,
        contextToken: typeof message.context_token === 'string' && message.context_token !== '' ? message.context_token : undefined,
        at: this.now(),
      };
      try {
        await this.deps.onMessage(inbound);
      } catch (error) {
        this.log(`poller: onMessage failed: ${describe(error)}`);
      }
    }
  }
}
