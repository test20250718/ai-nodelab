/**
 * queues.ts — the Client's view of the requirement queues (S11-2): typed calls into the Host's
 * `aiNode/queue*` commands and the `watchQueues` stream, plus `useQueues`, the hook the panel reads.
 *
 * Same shapes as the run channel (run/remote.ts, run/useRun.ts): unary calls unwrap both envelopes
 * through `callRemote`; stream items travel unwrapped and a `{ ok: false }` frame is a failure.
 * When the stream cannot be opened the hook falls back to a 3 s `queueList` poll, so an older Host
 * never leaves the panel frozen.
 */
import * as React from 'react';

import type { Queue, QueueItem } from '../../shared/queue-types.ts';
import type { QueueDecision } from '../../host/scheduler.ts';
import { callRemote, type RemoteResult, type RpcCall } from '../run/remote.ts';
import type { RpcStreamCall } from '../run/useRun.ts';

export type QueueCommand =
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
  | 'queueDelete';

export function isQueueItem(value: unknown): value is QueueItem {
  return typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { text?: unknown }).text === 'string';
}

export function isQueue(value: unknown): value is Queue {
  return typeof value === 'object' && value !== null
    && typeof (value as { id?: unknown }).id === 'string'
    && typeof (value as { sessionId?: unknown }).sessionId === 'string'
    && Array.isArray((value as { items?: unknown }).items)
    && ((value as { items: unknown[] }).items.every((item) => isQueueItem(item)));
}

export function isQueues(value: unknown): value is Queue[] {
  return Array.isArray(value) && value.every((queue) => isQueue(queue));
}

/** Decode one `watchQueues` frame: the bare list, `{ queues }`, or a failure. */
export function decodeQueuesFrame(frame: unknown): { queues: Queue[] } | { failure: string } | null {
  if (frame === null || typeof frame !== 'object') return null;
  if (isQueues(frame)) return { queues: frame };
  const reply = frame as { ok?: unknown; data?: { queues?: unknown }; queues?: unknown; error?: unknown; message?: unknown };
  if (reply.ok === false) return { failure: describe(reply.error ?? reply.message) };
  if (isQueues(reply.queues)) return { queues: reply.queues };
  if (reply.ok === true && isQueues(reply.data?.queues)) return { queues: reply.data.queues };
  return null;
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

/** One queue command; the reply carries the whole queue record it changed. */
export function queueCommand(rpc: RpcCall, method: QueueCommand, request: Record<string, unknown>): Promise<RemoteResult<{ queue: Queue }>> {
  return callRemote<{ queue: Queue }>(rpc, method, request).then((result) => (result.ok && !isQueue(result.value?.queue) ? { ok: false, code: 'BAD_REPLY', message: `aiNode/${method} returned no queue` } : result));
}

export async function queueList(rpc: RpcCall, sessionId: string): Promise<RemoteResult<{ queues: Queue[] }>> {
  const result = await callRemote<{ queues: Queue[] }>(rpc, 'queueList', { sessionId });
  return result.ok && !isQueues(result.value?.queues) ? { ok: false, code: 'BAD_REPLY', message: 'aiNode/queueList returned no queues' } : result;
}

export interface QueuesApi {
  readonly queues: Queue[];
  readonly loading: boolean;
  /** True while the `watchQueues` stream is attached. */
  readonly streaming: boolean;
  /** The last command's refusal, if any (cleared by the next successful command). */
  readonly error: string | undefined;
  /** Replace the cached copy of one queue (what every command's reply carries). */
  adopt(queue: Queue): void;
  create(request: { sessionId: string; graphId: string; inputNodeId?: string; fixedInputs?: Record<string, string>; prefix?: string; onFailure?: 'ask' | 'skip' | 'stop'; waitWhileOtherRun?: boolean }): Promise<RemoteResult<{ queue: Queue }>>;
  addItem(queueId: string, text: string, position?: 'top' | 'bottom'): Promise<RemoteResult<{ queue: Queue }>>;
  updateItem(queueId: string, itemId: string, patch: { text?: string; state?: 'queued' | 'held' }): Promise<RemoteResult<{ queue: Queue }>>;
  moveItem(queueId: string, itemId: string, where: 'top' | 'up' | 'down' | 'bottom'): Promise<RemoteResult<{ queue: Queue }>>;
  removeItem(queueId: string, itemId: string): Promise<RemoteResult<{ queue: Queue }>>;
  /** `mode: 'continue'` (S11-7) continues the item's latest failed run from its failed node instead of starting over. */
  retryItem(queueId: string, itemId: string, mode?: 'start' | 'continue'): Promise<RemoteResult<{ queue: Queue }>>;
  pause(queueId: string): Promise<RemoteResult<{ queue: Queue }>>;
  stop(queueId: string): Promise<RemoteResult<{ queue: Queue }>>;
  start(queueId: string): Promise<RemoteResult<{ queue: Queue }>>;
  decide(queueId: string, decision: QueueDecision): Promise<RemoteResult<{ queue: Queue }>>;
  remove(queueId: string): Promise<RemoteResult<{ queue: Queue }>>;
}

export function useQueues(rpc: RpcStreamCall | undefined, sessionId: string): QueuesApi {
  const [queues, setQueues] = React.useState<Queue[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [streaming, setStreaming] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const queuesRef = React.useRef<Queue[]>([]);
  queuesRef.current = queues;

  const adopt = React.useCallback((queue: Queue): void => {
    setError(undefined);
    setQueues((current) => {
      const others = current.filter((candidate) => candidate.id !== queue.id);
      return [...others, queue].sort((a, b) => a.createdAt - b.createdAt);
    });
  }, []);

  // Follow the session's queues: the Host stream, else a 3 s poll. Re-opens when the session changes.
  React.useEffect((): (() => void) | undefined => {
    if (rpc === undefined) {
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    let fallback: ReturnType<typeof setInterval> | undefined;
    const apply = (next: Queue[]): void => {
      if (cancelled) return;
      queuesRef.current = next;
      setQueues(next);
      setLoading(false);
    };
    const reread = (): Promise<void> => queueList(rpc, sessionId).then((result) => {
      if (cancelled) return;
      if (result.ok) apply(result.value.queues);
    });
    const poll = (): void => {
      if (fallback !== undefined) return;
      fallback = setInterval(() => void reread(), 3000);
    };
    if (typeof rpc.open !== 'function') {
      poll();
    } else {
      setStreaming(true);
      void (async () => {
        let undecodable = 0;
        let frames = 0;
        try {
          for await (const frame of rpc.open<unknown>('/api', 'aiNode/watchQueues', { args: { request: { sessionId } } }, controller.signal)) {
            frames += 1;
            const decoded = decodeQueuesFrame(frame);
            if (decoded === null) {
              if (++undecodable >= 3) throw new Error('watchQueues: unreadable stream frames');
              continue;
            }
            undecodable = 0;
            if ('failure' in decoded) throw new Error(decoded.failure);
            apply(decoded.queues);
          }
        } catch (failure) {
          if (!cancelled && !controller.signal.aborted) {
            console.warn('[ai-node] watchQueues stream failed; polling queueList', failure);
            poll();
          }
        } finally {
          if (!cancelled) {
            setStreaming(false);
            // The stream ended without a usable frame (older Host, no queue yet): read once so the
            // panel never sits on "loading"; a stream that really stays open re-feeds on the next change.
            if (frames === 0) void reread();
          }
        }
      })();
    }
    return () => {
      cancelled = true;
      controller.abort();
      if (fallback !== undefined) clearInterval(fallback);
    };
  }, [rpc, sessionId]);

  const command = React.useCallback(async (method: QueueCommand, request: Record<string, unknown>): Promise<RemoteResult<{ queue: Queue }>> => {
    if (rpc === undefined) return { ok: false, code: 'NO_RPC', message: 'not connected' };
    const result = await queueCommand(rpc, method, request);
    if (result.ok) adopt(result.value.queue);
    else setError(`${method}: ${result.code} ${result.message}`.trim());
    return result;
  }, [rpc, adopt]);

  return {
    queues,
    loading,
    streaming,
    error,
    adopt,
    create: (request) => command('queueCreate', { ...request }),
    addItem: (queueId, text, position) => command('queueAddItem', { queueId, text, ...(position === undefined ? {} : { position }) }),
    updateItem: (queueId, itemId, patch) => command('queueUpdateItem', { queueId, itemId, ...patch }),
    moveItem: (queueId, itemId, where) => command('queueMoveItem', { queueId, itemId, where }),
    removeItem: (queueId, itemId) => command('queueRemoveItem', { queueId, itemId }),
    retryItem: (queueId, itemId, mode) => command('queueRetryItem', { queueId, itemId, ...(mode === undefined ? {} : { mode }) }),
    pause: (queueId) => command('queuePause', { queueId }),
    stop: (queueId) => command('queueStop', { queueId }),
    start: (queueId) => command('queueStart', { queueId }),
    decide: (queueId, decision) => command('queueDecide', { queueId, decision }),
    remove: (queueId) => command('queueDelete', { queueId }),
  };
}
