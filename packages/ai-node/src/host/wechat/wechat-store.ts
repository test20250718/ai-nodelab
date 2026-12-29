/**
 * WechatStore: the single `state` record of the `ai_node_wechat` storage domain (v1, S9-1).
 *
 * Holds the bind credentials, the long-poll cursor, the latest `context_token`, the recent
 * `message_id`s (de-dupe), the pending notifications (S9-3) and the health fields the dialog
 * shows. Same shape as the other stores: `open()` wires the running installation's
 * `dsh-storage-domain` + `zod` (docs/03 F36/F44), `fromTable()` takes any table for tests.
 * The record is validated leniently on every load — a field of the wrong type falls back to its
 * default instead of taking the channel down — and kept in memory; every `patch()` is applied
 * synchronously and written through in order. `bot_token` is a secret: nobody logs it whole
 * (`redactToken`).
 */
import { loadDshModule } from '../dsh-modules.ts';

export const WECHAT_DOMAIN_NAME = 'ai_node_wechat' as const;
export const WECHAT_DOMAIN_VERSION = 1 as const;
export const WECHAT_DOMAIN_TABLE = 'state' as const;
export const WECHAT_STATE_KEY = 'state' as const;
export const WECHAT_RECORD_SCHEMA = 'ai-node.wechat/1';
/** Recent inbound `message_id`s kept for de-dupe (the server delivers at-least-once). */
export const WECHAT_DEDUPE_LIMIT = 1000;
/** Recent pushed question keys (`${runId}:${nodeId}:${escalations.length}`) kept so a reload never re-pushes (S9-3). */
export const WECHAT_NOTIFIED_LIMIT = 500;

export interface WechatCredentials {
  bot_token: string;
  ilink_bot_id: string;
  ilink_user_id: string;
  baseurl: string;
}

/** A notification waiting for a fresh `context_token` (written and flushed by S9-3). */
export interface WechatPending {
  runId: string;
  nodeId: string;
  question: string;
  recommend?: string;
  at: number;
  /** Copied from the run at queue time so the push renders without a RunStore lookup. */
  graphName?: string;
  nodeTitle?: string;
  /** The run's `done/total` when queued. */
  progress?: string;
}

export interface WechatState {
  credentials?: WechatCredentials;
  /** `X-WECHAT-UIN` of this install (base64 decimal uint32); stable across binds. */
  uin?: string;
  cursor: string;
  contextToken?: string;
  activatedAt?: number;
  lastInboundAt?: number;
  lastOutboundAt?: number;
  dedupe: number[];
  pending: WechatPending[];
  /**
   * Keys of questions already pushed, most recent last, at most WECHAT_NOTIFIED_LIMIT (S9-3).
   * Optional so records written before S9-3 stay valid: absent while nothing was pushed.
   */
  notified?: string[];
  /** Short code of the last poller failure (`-14`, `NETWORK`, …), or undefined while healthy. */
  lastError?: string;
}

/** The slice of `KvTable<string, unknown>` the store needs. */
export interface WechatTable {
  get(key: string): unknown;
  entries(): IterableIterator<[string, unknown]>;
  readonly size: number;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface WechatStoreDeps {
  table: WechatTable;
  close(): Promise<void>;
  now?: () => number;
}

interface ZodLike {
  object(shape: Record<string, unknown>): unknown;
  number(): unknown;
  string(): unknown;
  unknown(): unknown;
  record(key: unknown, value: unknown): unknown;
}
interface StorageDomainModule {
  defineDomain(spec: unknown): unknown;
  domainTable(schema: unknown): unknown;
}
interface StorageDomainHandle {
  table(name: string): unknown;
  close(): Promise<void>;
}
export interface StorageDomainFacility {
  open(spec: unknown): Promise<unknown>;
}

export function emptyWechatState(): WechatState {
  return { cursor: '', dedupe: [], pending: [] };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Lenient validation: wrong shapes fall back to defaults field by field, never throw; absent fields stay absent. */
export function normalizeWechatState(raw: unknown): WechatState {
  const source = record(raw);
  if (source === undefined) return emptyWechatState();
  const creds = record(source.credentials);
  const botToken = creds === undefined ? undefined : str(creds.bot_token);
  const botId = creds === undefined ? undefined : str(creds.ilink_bot_id);
  const userId = creds === undefined ? undefined : str(creds.ilink_user_id);
  const uin = str(source.uin);
  const contextToken = str(source.contextToken);
  const activatedAt = num(source.activatedAt);
  const lastInboundAt = num(source.lastInboundAt);
  const lastOutboundAt = num(source.lastOutboundAt);
  const lastError = str(source.lastError);
  const recommendOf = (item: unknown): string | undefined => str(record(item)?.recommend);
  const pending: WechatPending[] = Array.isArray(source.pending)
    ? source.pending.flatMap((item) => {
      const entry = record(item);
      const runId = entry === undefined ? undefined : str(entry.runId);
      const nodeId = entry === undefined ? undefined : str(entry.nodeId);
      const question = entry === undefined ? undefined : str(entry.question);
      const at = entry === undefined ? undefined : num(entry.at);
      const graphName = entry === undefined ? undefined : str(entry.graphName);
      const nodeTitle = entry === undefined ? undefined : str(entry.nodeTitle);
      const progress = entry === undefined ? undefined : str(entry.progress);
      const recommend = recommendOf(item);
      if (runId === undefined || nodeId === undefined || question === undefined || at === undefined) return [];
      const optional = {
        ...(recommend === undefined ? {} : { recommend }),
        ...(graphName === undefined ? {} : { graphName }),
        ...(nodeTitle === undefined ? {} : { nodeTitle }),
        ...(progress === undefined ? {} : { progress }),
      };
      return [{ runId, nodeId, question, at, ...optional }];
    })
    : [];
  const notified = Array.isArray(source.notified) ? source.notified.filter((key): key is string => typeof key === 'string' && key !== '') : [];
  return {
    ...(botToken !== undefined && botId !== undefined && userId !== undefined ? { credentials: { bot_token: botToken, ilink_bot_id: botId, ilink_user_id: userId, baseurl: str(creds?.baseurl) ?? '' } } : {}),
    ...(uin === undefined ? {} : { uin }),
    cursor: typeof source.cursor === 'string' ? source.cursor : '',
    ...(contextToken === undefined ? {} : { contextToken }),
    ...(activatedAt === undefined ? {} : { activatedAt }),
    ...(lastInboundAt === undefined ? {} : { lastInboundAt }),
    ...(lastOutboundAt === undefined ? {} : { lastOutboundAt }),
    dedupe: Array.isArray(source.dedupe) ? source.dedupe.filter((id): id is number => typeof id === 'number' && Number.isFinite(id)) : [],
    pending,
    ...(notified.length === 0 ? {} : { notified: notified.slice(-WECHAT_NOTIFIED_LIMIT) }),
    ...(lastError === undefined ? {} : { lastError }),
  };
}

export class WechatStore {
  private readonly deps: WechatStoreDeps;
  private state: WechatState = emptyWechatState();
  /** Writes run in call order: each `put` waits for the previous one. */
  private tail: Promise<void> = Promise.resolve();

  private constructor(deps: WechatStoreDeps) {
    this.deps = deps;
  }

  /** Open the `ai_node_wechat` domain through the running installation's storage-domain facility. */
  static async open(storageDomain: StorageDomainFacility, log?: (line: string) => void): Promise<WechatStore> {
    const [domain, zod] = await Promise.all([
      loadDshModule<StorageDomainModule>('@deepseek-ai/dsh-storage-domain'),
      loadDshModule<{ z: ZodLike }>('zod'),
    ]);
    const spec = domain.defineDomain({
      name: WECHAT_DOMAIN_NAME,
      version: WECHAT_DOMAIN_VERSION,
      tables: {
        [WECHAT_DOMAIN_TABLE]: domain.domainTable(zod.z.object({
          schema: zod.z.string(),
          updatedAt: zod.z.number(),
          state: zod.z.record(zod.z.string(), zod.z.unknown()),
        })),
      },
    });
    const handle = (await storageDomain.open(spec)) as StorageDomainHandle;
    return WechatStore.fromTable({ table: handle.table(WECHAT_DOMAIN_TABLE) as WechatTable, close: () => handle.close() }, log);
  }

  /** Construct over an existing table (tests, probes); loads the record like `open` does. */
  static fromTable(deps: WechatStoreDeps, log?: (line: string) => void): WechatStore {
    const store = new WechatStore(deps);
    store.state = normalizeWechatState(record(deps.table.get(WECHAT_STATE_KEY))?.state);
    log?.(`domain ${WECHAT_DOMAIN_NAME} v${WECHAT_DOMAIN_VERSION} opened (bound=${store.state.credentials === undefined ? 'no' : 'yes'} pending=${store.state.pending.length})`);
    return store;
  }

  close(): Promise<void> {
    return this.deps.close();
  }

  /** The current state (a copy; patch through `patch()`). */
  load(): WechatState {
    return structuredClone(this.state);
  }

  /** What is on disk right now, read leniently (tests / diagnostics). */
  persisted(): WechatState {
    return normalizeWechatState(record(this.deps.table.get(WECHAT_STATE_KEY))?.state);
  }

  /** Replace the whole state. */
  save(state: WechatState): Promise<WechatState> {
    return this.patch(state, true);
  }

  /**
   * Shallow-merge `patch` into the state (an `undefined` value clears its field; `dedupe` /
   * `pending` are replaced wholesale) and write it through. Memory updates synchronously, so
   * a later `load()` never misses a patch even while the disk write is pending.
   */
  async patch(patch: Partial<WechatState>, replace = false): Promise<WechatState> {
    const next: WechatState = replace ? normalizeWechatState(patch) : normalizeWechatState({ ...this.state, ...patch });
    this.state = next;
    await this.write(next);
    return structuredClone(next);
  }

  /** Remove the record entirely (unbind keeps the state record; this is for tests / resets). */
  async clear(): Promise<void> {
    this.state = emptyWechatState();
    await this.enqueue(() => this.deps.table.delete(WECHAT_STATE_KEY).then(() => undefined));
  }

  private write(state: WechatState): Promise<void> {
    const value = { schema: WECHAT_RECORD_SCHEMA, updatedAt: (this.deps.now ?? Date.now)(), state: structuredClone(state) };
    return this.enqueue(() => this.deps.table.put(WECHAT_STATE_KEY, value));
  }

  private enqueue(write: () => Promise<void>): Promise<void> {
    const run = this.tail.then(write);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
