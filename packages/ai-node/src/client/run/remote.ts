/**
 * run/remote.ts — typed calls into the Host Remote `aiNode/*` (docs/02 §8, docs/03 U8 + F47).
 *
 * Third-party Clients cannot `$mount` generated contributions, so every call goes through the
 * low-level `ctx.connection.rpc.call('/api', 'aiNode/<method>', { args: { request } })`. The reply
 * has two envelopes: the Gateway's `{ ok, value } | { ok, error }` and, inside `value`, the method's
 * own `{ ok: true, data } | { ok: false, code, message }`. `callRemote` flattens both into one
 * `RemoteResult`; business errors keep the Host's `code`.
 */
import type { EscalationChain, Graph, GraphNode, NodeId } from '../../../../graph-model/src/index.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import type { NodeRun, Run } from '../../shared/run-types.ts';
import { REMOTE_NAMESPACE } from '../../shared/protocol.ts';

/** The slice of `ctx.connection.rpc` the Client uses (docs/03 U8). */
export interface RpcCall {
  call<T = unknown>(
    channel: string,
    endpoint: string,
    payload: { args: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<{ ok: true; value: T } | { ok: false; error: unknown }>;
}

export type RemoteResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

/** Uniform envelope every unary Host method returns (src/shared/protocol.ts `RemoteReply`). */
interface RemoteReply<T> {
  ok: boolean;
  data?: T;
  code?: string;
  message?: string;
}

function isReply(value: unknown): value is RemoteReply<unknown> {
  return typeof value === 'object' && value !== null && 'ok' in value && typeof (value as { ok: unknown }).ok === 'boolean';
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Call `aiNode/<method>` with one named `request` object (Typert SRC mode) and unwrap both envelopes. */
export async function callRemote<T>(
  rpc: RpcCall,
  method: string,
  request: Record<string, unknown> = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<RemoteResult<T>> {
  let outer: Awaited<ReturnType<RpcCall['call']>>;
  try {
    outer = await rpc.call<RemoteReply<T>>('/api', `${REMOTE_NAMESPACE}/${method}`, { args: { request } }, signal);
  } catch (error) {
    return { ok: false, code: 'TRANSPORT', message: describe(error) };
  }
  if (!outer.ok) return { ok: false, code: 'TRANSPORT', message: describe(outer.error) };
  const inner: unknown = outer.value;
  if (!isReply(inner)) {
    return { ok: false, code: 'BAD_REPLY', message: `aiNode/${method} returned ${describe(inner)}` };
  }
  if (!inner.ok) return { ok: false, code: typeof inner.code === 'string' ? inner.code : 'UNKNOWN', message: typeof inner.message === 'string' ? inner.message : '' };
  return { ok: true, value: inner.data as T };
}

/** The graph-definition methods S2-2 exposes; run methods join in S4-1/S4-2. */
export const graphApi = {
  list: (rpc: RpcCall, signal?: AbortSignal): Promise<RemoteResult<{ graphs: GraphSummary[] }>> =>
    callRemote<{ graphs: GraphSummary[] }>(rpc, 'graphList', {}, signal),
  get: (rpc: RpcCall, graphId: string, signal?: AbortSignal): Promise<RemoteResult<{ graph: Graph }>> =>
    callRemote<{ graph: Graph }>(rpc, 'graphGet', { graphId }, signal),
  save: (rpc: RpcCall, graph: Graph, signal?: AbortSignal): Promise<RemoteResult<{ graph: Graph; isNew: boolean }>> =>
    callRemote<{ graph: Graph; isNew: boolean }>(rpc, 'graphSave', { graph }, signal),
  delete: (rpc: RpcCall, graphId: string, signal?: AbortSignal): Promise<RemoteResult<{ ok: boolean }>> =>
    callRemote<{ ok: boolean }>(rpc, 'graphDelete', { graphId }, signal),
};

/** Start a run of a SAVED graph in the orchestrating session; the Host answers with the `running` record. */
export const runApi = {
  start: (rpc: RpcCall, request: { graphId: string; inputs: Record<string, string>; sessionId: string }): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runStart', request),
  stop: (rpc: RpcCall, runId: string): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runStop', { runId }),
  /** Pause a running run (S6-3). */
  pause: (rpc: RpcCall, runId: string): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runPause', { runId }),
  /** Resume a paused run (S6-3). */
  resume: (rpc: RpcCall, runId: string): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runResume', { runId }),
  /** S11-7: continue a failed run from the node that failed. */
  retryFailed: (rpc: RpcCall, runId: string): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runRetryFailed', { runId }),
  /** Human answer for a `waiting_human` node (docs/02 §6, F64): the Host continues the child with it. */
  answer: (rpc: RpcCall, request: { runId: string; nodeId: string; answer: string }): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runAnswer', request),
  /** S11-4: 「再等等」 — this escalation never auto-answers; the node keeps waiting for a typed answer. */
  keepWaiting: (rpc: RpcCall, request: { runId: string; nodeId: string }): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runKeepWaiting', request),
  get: (rpc: RpcCall, runId: string): Promise<RemoteResult<{ run: Run }>> =>
    callRemote<{ run: Run }>(rpc, 'runGet', { runId }),
};

/** The deployment defaults the chain editor edits against (S6-2). */
export interface AiNodeConfigView {
  escalationChain: EscalationChain;
  parallelCap: number;
}

export const configApi = {
  get: (rpc: RpcCall): Promise<RemoteResult<{ config: AiNodeConfigView }>> =>
    callRemote<{ config: AiNodeConfigView }>(rpc, 'configGet', {}),
};

/*
 * WeChat ClawBot (S9-1). Mirrors `WechatStatusReply` / `WechatLoginStartReply` /
 * `WechatLoginPollReply` / `WechatSendTestReply` of src/shared/protocol.ts. `lastError` / `error`
 * are short codes the dialog maps to locale text (`-14`, `-2`, `NETWORK`, …).
 */
export interface WechatStatus {
  bound: boolean;
  polling: boolean;
  pausedUntil?: number;
  lastInboundAt?: number;
  lastError?: string;
  pendingCount: number;
  activated: boolean;
}

export interface WechatLoginQr { qrcode: string; content: string; expiresAt: number }

export interface WechatLoginPoll {
  status: string;
  needVerifyCode?: boolean;
  attemptsLeft?: number;
  /** Present when the Host refreshed the QR itself (`expired` / `verify_code_blocked`). */
  qrcode?: string;
  content?: string;
  expiresAt?: number;
}

/** A malformed reply (older Host, stub transport) reads as "unknown" rather than crashing the view. */
export function isWechatStatus(value: unknown): value is WechatStatus {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.bound === 'boolean' && typeof v.polling === 'boolean' && typeof v.pendingCount === 'number';
}

export const wechatApi = {
  status: (rpc: RpcCall, signal?: AbortSignal): Promise<RemoteResult<WechatStatus>> =>
    callRemote<WechatStatus>(rpc, 'wechatStatus', {}, signal),
  /** Fetch a bind QR; the dialog draws `content` and polls `wechatLoginPoll` with `qrcode`. */
  loginStart: (rpc: RpcCall, signal?: AbortSignal): Promise<RemoteResult<WechatLoginQr>> =>
    callRemote<WechatLoginQr>(rpc, 'wechatLoginStart', {}, signal),
  /** One status long poll (the Host caps it at 8 s; timeouts come back as `wait`). */
  loginPoll: (rpc: RpcCall, request: { qrcode: string; verifyCode?: string }, signal?: AbortSignal): Promise<RemoteResult<WechatLoginPoll>> =>
    callRemote<WechatLoginPoll>(rpc, 'wechatLoginPoll', request, signal),
  unbind: (rpc: RpcCall): Promise<RemoteResult<{ ok: true }>> =>
    callRemote<{ ok: true }>(rpc, 'wechatUnbind', {}),
  sendTest: (rpc: RpcCall): Promise<RemoteResult<{ ok: boolean; error?: string }>> =>
    callRemote<{ ok: boolean; error?: string }>(rpc, 'wechatSendTest', {}),
};

/** The nodes of a run currently waiting for a human decision, in graph order. */
export function waitingNodes(run: Run | null | undefined, graph: Graph | null): { nodeId: NodeId; node: GraphNode; record: NodeRun }[] {
  if (run === null || run === undefined || graph === null) return [];
  const out: { nodeId: NodeId; node: GraphNode; record: NodeRun }[] = [];
  for (const node of graph.nodes) {
    const record = run.nodes[node.id];
    if (record !== undefined && record.status === 'waiting_human') out.push({ nodeId: node.id, node, record });
  }
  return out;
}
