/**
 * Wire contract between the Client and the Host Remote (Typert SRC mode, docs/03 U8).
 * SRC mode requires one named object parameter per method; the Client sends `{ args: { request } }`.
 */

/** Client module id; must equal the package name (the loader keys factories by it). */
export const CLIENT_ID = '@local/ai-node';

/** Client build marker (`data-ai-node-rev` on the probe); bump to see a reload take effect. */
export const CLIENT_REV = 's9-1-a';

/** Package version, kept in sync with package.json: reported as iLink `bot_agent` and in `channel_version` (docs/03 F70). */
export const AI_NODE_VERSION = '0.1.0';

/** PROBE: absolute path of the Host diagnostics log inside the workspace (tools/ probe convention). */
export const DIAG_PATH = 'D:/works2/ai-node/.spike/host-diag.log';

/** Slot used by the S0-1 client probe; S3-1 replaces it with the conversation view. */
export const PROBE_SLOT = 'conversation.composer.dock';

export const REMOTE_NAMESPACE = 'aiNode' as const;

export type RemoteMethodName =
  | 'graphList'
  | 'graphGet'
  | 'graphSave'
  | 'graphDelete'
  | 'runStart'
  | 'runStop'
  | 'runPause'
  | 'runResume'
  | 'runRetryFailed'
  | 'runAnswer'
 | 'runKeepWaiting'
  | 'queueList'
  | 'queueCreate'
  | 'queueAddItem'
  | 'queueUpdateItem'
  | 'queueMoveItem'
  | 'queueRemoveItem'
  | 'queueRetryItem'
  | 'queuePause'
  | 'queueStop'
  | 'queueStart'
  | 'queueDecide'
  | 'queueDelete'
  | 'watchQueues'
  | 'runGet'
  | 'runListBySession'
  | 'configGet'
  | 'watchRun'
  | 'ping'
  | 'wechatStatus'
  | 'wechatLoginStart'
  | 'wechatLoginPoll'
  | 'wechatUnbind'
  | 'wechatSendTest';

/** Uniform envelope for unary methods; streams yield plain values. */
export type RemoteReply<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

export interface GraphListRequest { }
export interface GraphGetRequest { graphId: string }
export interface GraphSaveRequest { graph: unknown }
export interface GraphDeleteRequest { graphId: string }
export interface RunStartRequest { graphId: string; inputs: Record<string, string> }
export interface RunStopRequest { runId: string }
/** S11-7: continue a failed run from the node that failed. */
export interface RunRetryFailedRequest { runId: string }
/** Human answer for a `waiting_human` node (docs/02 §6, F64). */
export interface RunAnswerRequest { runId: string; nodeId: string; answer: string }
/** S11-4: the human pressed 「再等等」 — this escalation never auto-answers with the recommendation. */
export interface RunKeepWaitingRequest { runId: string; nodeId: string }
/*
 * Requirement queues (S11-1 / S11-2). Every command answers with the whole queue record it changed;
 * `watchQueues` streams the session's queues (current list first, then every change).
 */
export interface QueueListRequest { sessionId: string }
export interface WatchQueuesRequest { sessionId: string }
export interface QueueCreateRequest {
  sessionId: string;
  graphId: string;
  inputNodeId?: string;
  fixedInputs?: Record<string, string>;
  prefix?: string;
  onFailure?: 'ask' | 'skip' | 'stop';
  waitWhileOtherRun?: boolean;
}
export interface QueueIdRequest { queueId: string }
export interface QueueAddItemRequest extends QueueIdRequest { text: string; position?: 'top' | 'bottom' }
/** `mode: 'continue'` (S11-7) continues the item's latest failed run instead of starting over. */
export interface QueueItemIdRequest extends QueueIdRequest { itemId: string; mode?: 'start' | 'continue' }
export interface QueueUpdateItemRequest extends QueueItemIdRequest { text?: string; state?: 'queued' | 'held' }
export interface QueueMoveItemRequest extends QueueItemIdRequest { where: 'top' | 'up' | 'down' | 'bottom' }
export interface QueueDecideRequest extends QueueIdRequest { decision: 'skip' | 'retry' | 'continue' | 'stop' }
export interface RunGetRequest { runId: string }
export interface RunListBySessionRequest { sessionId: string }
export interface WatchRunRequest { runId: string }
export interface PingRequest { text?: string }

/*
 * WeChat ClawBot (S9-1, docs/03 F70). The QR-code login is a Host-side session: `wechatLoginStart`
 * fetches a bind QR, every `wechatLoginPoll` is one `get_qrcode_status` long poll (≤ 8 s Host-side),
 * and `confirmed` saves the credentials and starts the poller before the reply leaves.
 */
export interface WechatStatusRequest { }
/** `lastError` is a short code (`-14`, `-2`, `NETWORK`, `HTTP`, …) the Client maps to locale text. */
export interface WechatStatusReply {
  bound: boolean;
  polling: boolean;
  pausedUntil?: number;
  lastInboundAt?: number;
  lastError?: string;
  pendingCount: number;
  /** The first inbound message after binding was answered (the channel can now be pushed to). */
  activated: boolean;
}
export interface WechatLoginStartRequest { }
/** `content` is `qrcode_img_content`: the Client draws it as a QR code. */
export interface WechatLoginStartReply { qrcode: string; content: string; expiresAt: number }
export interface WechatLoginPollRequest { qrcode: string; verifyCode?: string }
/** On `expired` / `verify_code_blocked` the Host may refresh the QR itself (≤ 3 times per login): the reply then carries the new code and `attemptsLeft`. */
export interface WechatLoginPollReply {
  status: string;
  needVerifyCode?: boolean;
  attemptsLeft?: number;
  qrcode?: string;
  content?: string;
  expiresAt?: number;
}
export interface WechatUnbindRequest { }
export interface WechatUnbindReply { ok: true }
export interface WechatSendTestRequest { }
/** `error` is a short code (`-2`, `NOT_BOUND`, `NO_CONTEXT`, `NETWORK`, …). */
export interface WechatSendTestReply { ok: boolean; error?: string }
