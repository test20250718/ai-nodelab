/**
 * useRun — the run attached to the view: the latest run of this session when the view opens
 * (docs: S4-2 item 4), then every change pushed by the Host's `watchRun` stream (U8), with a
 * `runGet` re-read as the fallback when the stream cannot be opened, and `stop()`.
 *
 * Stream shape (docs/02 §8, F47): `rpc.open('/api', 'aiNode/watchRun', { args: { request } }, signal)`
 * yields Run snapshots and ends on the first non-running frame. A client-side 1 s tick keeps the
 * elapsed-time display moving while a run is live; it re-reads nothing.
 */
import * as React from 'react';

import type { Run, RunSummary } from '../../shared/run-types.ts';
import { callRemote, type RemoteResult, type RpcCall } from './remote.ts';
import { decodeRunFrame, isRun, isRunSummary, pickRun } from './runLive.ts';

/** The slice of `ctx.connection.rpc` with the stream opener (dsh-client-connection/src/client/rpc.ts). */
export interface RpcStreamCall extends RpcCall {
  open<T = unknown>(channel: string, endpoint: string, payload: { args: Record<string, unknown> }, signal: AbortSignal): AsyncIterable<T>;
}

export interface RunApi {
  readonly run: Run | null;
  /** True while the view is looking for the session's run (first open / after a start). */
  readonly loading: boolean;
  /** True while a `watchRun` stream is attached to a live run. */
  readonly streaming: boolean;
  /** Wall clock, updated once per second while a run is live (for elapsed displays). */
  readonly now: number;
  /** Adopt a run the view itself just started (the stream picks it up from here). */
  track(run: Run): void;
  /** Drop the attached run (switching graphs); the next open re-picks the session's latest. */
  detach(): void;
  stop(): Promise<RemoteResult<{ run: Run }>>;
  /** Pause the live run (S6-3). */
  pause(): Promise<RemoteResult<{ run: Run }>>;
  /** Resume a paused run (S6-3). */
  resume(): Promise<RemoteResult<{ run: Run }>>;
  /** Continue a failed run from the node that failed (S11-7). */
  retryFailed(): Promise<RemoteResult<{ run: Run }>>;
}

/** Read the session's runs once and pick the one worth showing; a malformed reply counts as "none". */
async function latestRun(rpc: RpcCall | undefined, sessionId: string): Promise<Run | null> {
  if (rpc === undefined) return null;
  const listed = await callRemote<{ runs: RunSummary[] }>(rpc, 'runListBySession', { sessionId });
  if (!listed.ok || !Array.isArray(listed.value?.runs)) return null;
  const picked = pickRun(listed.value.runs.filter(isRunSummary));
  if (picked === undefined) return null;
  const got = await callRemote<{ run: Run }>(rpc, 'runGet', { runId: picked.id });
  const run: unknown = got.ok ? got.value?.run : undefined;
  return isRun(run) ? run : null;
}

export function useRun(rpc: RpcStreamCall | undefined, sessionId: string, graphId: string | null): RunApi {
  const [run, setRun] = React.useState<Run | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [streaming, setStreaming] = React.useState(false);
  const [now, setNow] = React.useState(() => Date.now());
  const runRef = React.useRef<Run | null>(null);
  runRef.current = run;
  const graphIdRef = React.useRef(graphId);
  graphIdRef.current = graphId;
  /** Bumped by `track`; an open reply from an older generation is dropped. */
  const generation = React.useRef(0);

  const track = React.useCallback((next: Run): void => {
    generation.current += 1;
    runRef.current = next;
    setRun(next);
    setLoading(false);
  }, []);
  const detach = React.useCallback((): void => {
    generation.current += 1;
    runRef.current = null;
    setRun(null);
  }, []);

  // Open: find the session's latest run. Runs are bound to a session, not a graph, but a run of
  // another graph than the one on screen would be confusing → only attach it when the graph matches.
  // `track()` bumps `generation` so a run the user started meanwhile is never clobbered by a late reply.
  React.useEffect((): (() => void) | undefined => {
    if (rpc === undefined) {
      setLoading(false);
      return undefined;
    }
    const gen = ++generation.current;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const found = await latestRun(rpc, sessionId);
      if (cancelled || gen !== generation.current) return;
      setLoading(false);
      // A run of another graph than the one on screen is not attached (node ids repeat across graphs).
      if (found === null || (graphIdRef.current !== null && found.graphId !== graphIdRef.current)) {
        if (runRef.current !== null && runRef.current.graphId !== graphIdRef.current) {
          runRef.current = null;
          setRun(null);
        }
        return;
      }
      runRef.current = found;
      setRun(found);
    })();
    return () => {
      cancelled = true;
    };
    // Re-pick when the session or the graph on screen changes.
  }, [rpc, sessionId, graphId]);

  // Follow a live run: the Host stream while it can be opened, else a 1 s `runGet` poll. Both end
  // on the terminal frame; the timer is cleared with the view. A run the Host no longer knows
  // (NOT_FOUND) is detached so the view never sits on a phantom "running" forever.
  const runId = run !== null && (run.status === 'running' || run.status === 'paused') ? run.id : null;
  React.useEffect((): (() => void) | undefined => {
    if (rpc === undefined || runId === null) {
      setStreaming(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let gone = false;
    const apply = (next: Run): void => {
      if (cancelled || next.id !== runId) return;
      runRef.current = next;
      setRun(next);
    };
    /** One `runGet`; `NOT_FOUND` detaches (the Host dropped the record: reload, another profile). */
    const reread = (): Promise<void> => callRemote<{ run: Run }>(rpc, 'runGet', { runId }, controller.signal).then((result) => {
      if (cancelled || gone) return;
      if (result.ok) {
        if (isRun(result.value?.run)) apply(result.value.run);
        return;
      }
      if (result.code === 'NOT_FOUND') {
        gone = true;
        runRef.current = null;
        setRun(null);
      }
    });
    const poll = (): void => {
      if (fallback !== undefined) return;
      fallback = setInterval(() => void reread(), 1000);
    };
    if (typeof rpc.open !== 'function') {
      poll();
    } else {
      setStreaming(true);
      void (async () => {
        let ended = false;
        let undecodable = 0;
        try {
          for await (const frame of rpc.open<unknown>('/api', 'aiNode/watchRun', { args: { request: { runId } } }, controller.signal)) {
            const decoded = decodeRunFrame(frame);
            if (decoded === null) {
              // Three frames in a row we cannot read: the wire shape is not what we parse — fall back.
              if (++undecodable >= 3) throw new Error('watchRun: unreadable stream frames');
              continue;
            }
            undecodable = 0;
            if ('failure' in decoded) throw new Error(decoded.failure);
            ended = decoded.run.status !== 'running' && decoded.run.status !== 'paused';
            apply(decoded.run);
          }
        } catch (error) {
          if (!cancelled && !controller.signal.aborted) {
            // Stream unavailable (older Host, transport, shape): fall back to polling instead of freezing.
            console.warn('[ai-node] watchRun stream failed; polling runGet', error);
            poll();
          }
        } finally {
          if (!cancelled) {
            setStreaming(false);
            // The stream closed without a terminal frame (Host restarted mid-run, or the Host ended
            // the stream for an unknown run): re-read once, then keep polling until the run settles.
            if (!ended && runRef.current?.id === runId) {
              void reread().then(() => {
                if (!cancelled && !gone && runRef.current?.id === runId) poll();
              });
            }
          }
        }
      })();
    }
    return () => {
      cancelled = true;
      controller.abort();
      if (fallback !== undefined) clearInterval(fallback);
    };
  }, [rpc, runId]);

  // A 1 s display clock while a run is live, so elapsed times move without any Host traffic.
  React.useEffect((): (() => void) | undefined => {
    if (runId === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runId]);

  const control = React.useCallback(async (method: 'runStop' | 'runPause' | 'runResume' | 'runRetryFailed'): Promise<RemoteResult<{ run: Run }>> => {
    const current = runRef.current;
    if (rpc === undefined || current === null) return { ok: false, code: 'NO_RUN', message: 'no run is attached' };
    const result = await callRemote<{ run: Run }>(rpc, method, { runId: current.id });
    if (result.ok && isRun(result.value?.run)) {
      runRef.current = result.value.run;
      setRun(result.value.run);
    }
    return result;
  }, [rpc]);
  const stop = React.useCallback((): Promise<RemoteResult<{ run: Run }>> => control('runStop'), [control]);
  const pause = React.useCallback((): Promise<RemoteResult<{ run: Run }>> => control('runPause'), [control]);
  const resume = React.useCallback((): Promise<RemoteResult<{ run: Run }>> => control('runResume'), [control]);
  /** S11-7: a failed run continues from its failed node; the reply is `running`, so the stream effect re-attaches. */
  const retryFailed = React.useCallback((): Promise<RemoteResult<{ run: Run }>> => control('runRetryFailed'), [control]);

  return { run, loading, streaming, now, track, detach, stop, pause, resume, retryFailed };
}
