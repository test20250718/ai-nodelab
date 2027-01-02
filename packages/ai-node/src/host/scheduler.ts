/**
 * scheduler.ts — the requirement queue's "project manager" (S11-1, docs/01 D15).
 *
 * A queue is a persistent, editable list of requirements bound to a session and a graph. While
 * the queue is `active`, the scheduler takes the first `queued` item (held ones keep their place
 * and are skipped), starts ONE run of the graph for it through the normal runner, waits for that
 * run to settle, records the outcome and takes the next; nothing left to run → it simply waits
 * for the next requirement. Every item is an ordinary run with its own record, escalation dialog,
 * pause / resume and work log — the queue only decides when to start the next one.
 *
 * Concurrency: everything runs on the JS thread; state changes are synchronous copies written
 * through `QueueStore.put` (which swaps the in-memory record at once). `kick()` is re-run after
 * every command and on every run-store frame, so "session busy" / "seam not ready" retries need no
 * timers. `starting` guards the window between `runner.start()` and the run record being written
 * onto the item: the frame the run store emits inside `start()` must not start the same item twice.
 * After a reload the scheduler finds the run of the item in flight again by `runId` or `origin`
 * (S11-3), settles it if it already ended, and resumes it when the previous process cut it off.
*/
import { BATCH_PREVIOUS_SUMMARY_LIMIT, batchLine, clampText, renderBatchContext } from '../../../graph-model/src/compile.ts';
import type { BatchEarlierItem } from '../../../graph-model/src/compile.ts';
import type { NodeId } from '../../../graph-model/src/index.ts';
import type { Queue, QueueFailurePolicy, QueueItem, QueuePauseReason } from '../shared/queue-types.ts';
import { CONSECUTIVE_FAILURE_FUSE, itemTitle, MAX_QUEUE_ITEMS, newQueueId, newQueueItemId, splitItems } from '../shared/queue-types.ts';
import type { Run } from '../shared/run-types.ts';
import type { QueueStore } from './queue-store.ts';
import type { RunStore } from './run-store.ts';
import type { GraphStore } from './graph-store.ts';
import type { Runner } from './runner.ts';

export type SchedulerCode = 'NOT_FOUND' | 'ITEM_NOT_FOUND' | 'BAD_REQUEST' | 'NOT_EDITABLE' | 'NO_DECISION' | 'DECISION_PENDING' | 'BUSY' | 'NOT_RETRYABLE';

export type SchedulerResult = { ok: true; queue: Queue } | { ok: false; code: SchedulerCode; message: string };

export interface SchedulerDeps {
  queues: QueueStore;
  runs: Pick<RunStore, 'get' | 'listAll' | 'subscribe'>;
  runner: Pick<Runner, 'start' | 'stop' | 'resume' | 'retryFailed'>;
  graphs: Pick<GraphStore, 'get'>;
  now?: () => number;
  random?: () => string;
  /** Diagnostic lines (what was resumed after a restart); absent in tests. */
  log?: (line: string) => void;
}

export interface CreateQueueInput {
  sessionId: string;
  graphId: string;
  /** The graph's input node that receives each item; defaults to the graph's first input. */
  inputNodeId?: NodeId;
  fixedInputs?: Record<NodeId, string>;
  prefix?: string;
  onFailure?: QueueFailurePolicy;
  waitWhileOtherRun?: boolean;
}

export type QueueDecision = 'skip' | 'retry' | 'continue' | 'stop';

const EDITABLE: ReadonlySet<QueueItem['state']> = new Set(['queued', 'held']);
const RETRYABLE: ReadonlySet<QueueItem['state']> = new Set(['failed', 'skipped']);

function isTerminal(status: Run['status']): boolean {
  return status === 'done' || status === 'failed' || status === 'stopped';
}

const fail = (code: SchedulerCode, message: string): SchedulerResult => ({ ok: false, code, message });

export class Scheduler {
  private readonly deps: SchedulerDeps;
  private readonly now: () => number;
  private readonly random: () => string;
  private unsubscribe: (() => void) | undefined;
  private readonly starting = new Set<string>();
  private disposed = false;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? (() => `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`);
  }

  /** Subscribe to the run store, re-attach to runs that outlived a reload, and start whatever can start. */
  attach(): void {
    if (this.unsubscribe !== undefined) return;
    this.disposed = false;
    this.unsubscribe = this.deps.runs.subscribe((run) => this.onRun(run));
    this.reattach();
    this.kick();
  }

  detach(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.starting.clear();
  }

  // ---- commands -------------------------------------------------------------------------------------

  async createQueue(input: CreateQueueInput): Promise<SchedulerResult> {
    if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') return fail('BAD_REQUEST', 'sessionId is required');
    const graph = this.deps.graphs.get(input.graphId);
    if (graph === undefined) return fail('NOT_FOUND', `no graph ${input.graphId}`);
    const inputNodes = graph.nodes.filter((node) => node.op === 'input');
    const inputNodeId = input.inputNodeId ?? inputNodes[0]?.id;
    if (inputNodeId === undefined || !inputNodes.some((node) => node.id === inputNodeId)) {
      return fail('BAD_REQUEST', `graph ${graph.name} has no input node ${input.inputNodeId ?? '(first)'}`);
    }
    const queue = await this.deps.queues.create({
      id: newQueueId(this.random),
      sessionId: input.sessionId,
      graphId: graph.id,
      graphName: graph.name,
      inputNodeId,
      fixedInputs: { ...(input.fixedInputs ?? {}) },
      prefix: input.prefix ?? '',
      onFailure: input.onFailure ?? 'ask',
      waitWhileOtherRun: input.waitWhileOtherRun ?? false,
      state: 'active',
      consecutiveFailures: 0,
      items: [],
    });
    return this.kicked(queue);
  }

  /** Paste one or more requirements (blank-line separated paragraphs, or one per line). */
  addItem(queueId: string, text: string, position: 'top' | 'bottom' = 'bottom'): SchedulerResult {
    const parts = splitItems(typeof text === 'string' ? text : '');
    if (parts.length === 0) return fail('BAD_REQUEST', 'requirement text is empty');
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    if (queue.items.length + parts.length > MAX_QUEUE_ITEMS) return fail('BAD_REQUEST', `a queue holds at most ${MAX_QUEUE_ITEMS} items`);
    const added = parts.map((part) => ({ id: newQueueItemId(this.random), text: part, title: itemTitle(part), state: 'queued' as const, order: 0, addedAt: this.now() }));
    const pending = queue.items.filter((item) => EDITABLE.has(item.state));
    const min = pending.length > 0 ? Math.min(...pending.map((item) => item.order)) : 1;
    const max = pending.length > 0 ? Math.max(...pending.map((item) => item.order)) : 0;
    const placed = added.map((item, index) => ({ ...item, order: position === 'top' ? min - parts.length + index : max + index + 1 }));
    return this.kicked(this.write(renumber({ ...queue, items: [...queue.items, ...placed] })));
  }

  /** Edit a requirement that has not started (its text), or hold / release it. */
  updateItem(queueId: string, itemId: string, patch: { text?: string; state?: 'queued' | 'held' }): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    const item = queue.items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return fail('ITEM_NOT_FOUND', `no item ${itemId} in queue ${queueId}`);
    if (!EDITABLE.has(item.state)) return fail('NOT_EDITABLE', `item ${itemId} already started; only queued or held items can be edited`);
    const text = patch.text?.trim();
    if (patch.text !== undefined && text === '') return fail('BAD_REQUEST', 'requirement text is empty');
    if (patch.text === undefined && patch.state === undefined) return fail('BAD_REQUEST', 'nothing to change');
    const next: QueueItem = { ...item };
    if (text !== undefined) { next.text = text; next.title = itemTitle(text); }
    if (patch.state !== undefined) next.state = patch.state;
    return this.kicked(this.write({ ...queue, items: queue.items.map((candidate) => (candidate.id === itemId ? next : candidate)) }));
  }

  /** Change the priority of a not-yet-started requirement. */
  moveItem(queueId: string, itemId: string, where: 'top' | 'up' | 'down' | 'bottom'): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    const item = queue.items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return fail('ITEM_NOT_FOUND', `no item ${itemId} in queue ${queueId}`);
    if (!EDITABLE.has(item.state)) return fail('NOT_EDITABLE', `item ${itemId} already started; only queued or held items can be moved`);
    const pending = queue.items.filter((candidate) => EDITABLE.has(candidate.state)).sort((a, b) => a.order - b.order);
    const index = pending.findIndex((candidate) => candidate.id === itemId);
    const target = where === 'top' ? 0 : where === 'bottom' ? pending.length - 1 : where === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= pending.length || target === index) return this.kicked(queue);
    [pending[index], pending[target]] = [pending[target] as QueueItem, pending[index] as QueueItem];
    // The swapped sequence IS the new priority: number it 1..n in that order.
    const order = new Map(pending.map((candidate, position) => [candidate.id, position + 1]));
    return this.kicked(this.write({ ...queue, items: queue.items.map((candidate) => (order.has(candidate.id) ? { ...candidate, order: order.get(candidate.id) as number } : candidate)) }));
  }

  removeItem(queueId: string, itemId: string): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    const item = queue.items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return fail('ITEM_NOT_FOUND', `no item ${itemId} in queue ${queueId}`);
    if (!EDITABLE.has(item.state)) return fail('NOT_EDITABLE', `item ${itemId} already started; stop the queue instead`);
    return this.kicked(this.write(renumber({ ...queue, items: queue.items.filter((candidate) => candidate.id !== itemId) })));
  }

  /**
   * A failed or skipped requirement goes back to the top of the list; a pending decision on it counts as
   * answered "retry". `mode: 'continue'` (S11-7, 2026-01-01): instead of a fresh run, the item continues its
   * latest FAILED run from the node that failed — or, when it has none, the latest run the user STOPPED
   * (2026-01-02: a requirement stopped mid-way is just as worth continuing). Runs are found by origin, and
   * a failed one always wins over a later stopped retry of the same item (an item that died in its last
   * node used to be redone from scratch).
   */
  retryItem(queueId: string, itemId: string, mode: 'start' | 'continue' = 'start'): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    const item = queue.items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return fail('ITEM_NOT_FOUND', `no item ${itemId} in queue ${queueId}`);
    if (!RETRYABLE.has(item.state)) return fail('NOT_EDITABLE', `item ${itemId} is ${item.state}; only failed or skipped items can be retried`);
    let continueRunId: string | undefined;
    if (mode === 'continue') {
      const mine = this.deps.runs.listAll().filter((run) => run.origin?.itemId === itemId).sort((a, b) => b.startedAt - a.startedAt);
      const target = mine.find((run) => run.status === 'failed') ?? mine.find((run) => run.status === 'stopped');
      if (target === undefined) return fail('NOT_RETRYABLE', `requirement ${itemId} has no failed or stopped run to continue`);
      continueRunId = target.id;
    }
    const pending = queue.items.filter((candidate) => EDITABLE.has(candidate.state));
    const min = pending.length > 0 ? Math.min(...pending.map((candidate) => candidate.order)) : 1;
    const reset: QueueItem = { id: item.id, text: item.text, title: item.title, state: 'queued', order: min - 1, addedAt: item.addedAt, queuedAt: this.now(), ...(continueRunId === undefined ? {} : { continueRunId }) };
    const decided = queue.decisionItemId === itemId;
    const next: Queue = { ...renumber({ ...queue, items: queue.items.map((candidate) => (candidate.id === itemId ? reset : candidate)) }), consecutiveFailures: decided ? 0 : queue.consecutiveFailures };
    if (decided) { next.state = 'active'; next.pauseReason = undefined; next.decisionItemId = undefined; }
    return this.kicked(this.write(next));
  }

  /** Soft pause: the run in flight finishes; nothing new starts until `start()`. */
  pause(queueId: string): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    if (queue.state === 'paused') return this.kicked(queue);
    return this.kicked(this.write({ ...queue, state: 'paused', pauseReason: 'user' }));
  }

  /** Pause and cancel the run in flight (its item becomes `skipped`). */
  stop(queueId: string): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    const paused = this.write(queue.state === 'paused' ? { ...queue, pauseReason: queue.pauseReason === 'item_failed' ? queue.pauseReason : 'user' } : { ...queue, state: 'paused', pauseReason: 'user' });
    const running = paused.items.find((item) => item.state === 'running');
    if (running?.runId !== undefined) this.deps.runner.stop(running.runId);
    return this.kicked(paused);
  }

  start(queueId: string): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    if (queue.decisionItemId !== undefined) return fail('DECISION_PENDING', 'decide the failed item first (skip / retry / stop)');
    if (queue.state === 'active') return this.kicked(queue);
    return this.kicked(this.write({ ...queue, state: 'active', pauseReason: undefined }));
  }

  /** Answer the "item failed, what now?" bar: skip it, retry it (to the top), or stay stopped. */
  decide(queueId: string, decision: QueueDecision): SchedulerResult {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    if (queue.state !== 'paused' || queue.pauseReason !== 'item_failed' || queue.decisionItemId === undefined) {
      return fail('NO_DECISION', 'the queue is not waiting for a decision');
    }
    if (decision === 'retry') return this.retryItem(queueId, queue.decisionItemId);
    if (decision === 'continue') return this.retryItem(queueId, queue.decisionItemId, 'continue');
    const next = decision === 'stop' ? { ...queue, decisionItemId: undefined } : { ...queue, decisionItemId: undefined, state: 'active' as const, pauseReason: undefined };
    return this.kicked(this.write(next));
  }

  /** Only a queue with nothing running can be deleted. */
  async removeQueue(queueId: string): Promise<SchedulerResult> {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return fail('NOT_FOUND', `no queue ${queueId}`);
    if (queue.items.some((item) => item.state === 'running')) return fail('BUSY', 'stop the queue before deleting it');
    await this.deps.queues.delete(queueId);
    return { ok: true, queue };
  }

  // ---- the loop ---------------------------------------------------------------------------------------

  /** Start whatever can start right now; safe to call as often as liked. */
  kick(): void {
    if (this.disposed) return;
    this.resumeInterrupted();
    for (const queue of this.deps.queues.list()) {
      if (queue.state !== 'active' || queue.decisionItemId !== undefined) continue;
      if (this.starting.has(queue.id)) continue;
      if (queue.items.some((item) => item.state === 'running')) continue;
      const next = queue.items.filter((item) => item.state === 'queued').sort((a, b) => a.order - b.order)[0];
      if (next === undefined) continue;
      if (queue.waitWhileOtherRun && this.sessionBusy(queue)) continue;
      void this.startItem(queue.id, next.id);
    }
  }

  /**
   * S11-3: a queue's run that was cut off by a reload or a crash comes back as `paused` with
   * `pausedBy: 'system'`. Nobody is there to press 继续, so the scheduler resumes it itself; a run
   * the human paused is left alone. Retried on every kick while the subagent seam is not ready.
   */
  private resumeInterrupted(): void {
    for (const run of this.deps.runs.listAll()) {
      if (run.status !== 'paused' || run.pausedBy !== 'system' || run.origin === undefined) continue;
      const queue = this.deps.queues.get(run.origin.queueId);
      const item = queue?.items.find((candidate) => candidate.id === run.origin?.itemId);
      if (queue === undefined || item === undefined || item.state !== 'running') continue;
      const resumed = this.deps.runner.resume(run.id);
      if (resumed.ok) this.deps.log?.(`queue ${queue.id}: resumed interrupted run ${run.id} for 「${item.title}」`);
    }
  }

  private async startItem(queueId: string, itemId: string): Promise<void> {
    const queue = this.deps.queues.get(queueId);
    const item = queue?.items.find((candidate) => candidate.id === itemId);
    if (queue === undefined || item === undefined || item.state !== 'queued') return;
    this.starting.add(queueId);
    try {
      const graph = this.deps.graphs.get(queue.graphId);
      if (graph === undefined) {
        this.failItem(queueId, itemId, 'GRAPH_MISSING: the graph was deleted');
        return;
      }
      // S11-7: an item queued with 「从失败处继续」 continues its failed run instead of starting over.
      if (item.continueRunId !== undefined) {
        const continued = await this.deps.runner.retryFailed(item.continueRunId);
        if (continued.ok) {
          const runId = item.continueRunId;
          this.write(this.deps.queues.get(queueId) ?? queue, (current) => ({ ...current, items: current.items.map((candidate) => (candidate.id === itemId ? { ...candidate, state: 'running', runId, startedAt: this.now(), error: undefined, continueRunId: undefined } : candidate)) }));
          this.deps.log?.(`queue ${queueId}: continued run ${runId} for 「${item.title}」 from its failed node`);
          return;
        }
        // No longer failed (answered / resumed / deleted meanwhile): start over as before.
        this.deps.log?.(`queue ${queueId}: cannot continue run ${item.continueRunId} (${continued.code}); starting 「${item.title}」 over`);
      }
      const prefix = queue.prefix.trim();
      const inputs = { ...queue.fixedInputs, [queue.inputNodeId]: prefix === '' ? item.text : `${prefix}\n\n${item.text}` };
      const started = await this.deps.runner.start(queue.sessionId, queue.graphId, inputs, { origin: { queueId, itemId }, context: this.batchContext(queue, item) });
      if (!started.ok) {
        // Busy session / seam not ready: the item stays queued; the next run frame (or command) kicks again.
        if (started.code === 'ALREADY_RUNNING' || started.code === 'UNAVAILABLE') return;
        this.failItem(queueId, itemId, `${started.code}: ${started.message}`);
        return;
      }
      const runId = started.run.id;
      const at = this.now();
      const before = this.deps.queues.get(queueId) ?? queue;
      this.write(before, (current) => ({ ...current, items: current.items.map((candidate) => (candidate.id === itemId ? { ...candidate, state: 'running', runId, startedAt: at, error: undefined } : candidate)) }));
    } finally {
      this.starting.delete(queueId);
      this.kick();
    }
  }

  /**
    * S11-5: the「# 批量上下文」block for the run about to start — which requirement it is, how the
    * earlier ones ended (with a PR link or the first line of their output) and the previous one's
    * delivery summary (clamped), read from the runs those items started.
    */
  private batchContext(queue: Queue, item: QueueItem): string | undefined {
    const outputOf = (runId: string | undefined): string => {
      const run = runId === undefined ? undefined : this.deps.runs.get(runId);
      if (run === undefined) return '';
      return run.graphSnapshot.nodes.filter((node) => node.op === 'output').map((node) => run.nodes[node.id]?.output ?? '').join('\n\n');
    };
    const history = queue.items.filter((candidate) => !EDITABLE.has(candidate.state) && candidate.state !== 'running');
    const earlier: BatchEarlierItem[] = history.map((candidate) => ({
      title: candidate.title,
      state: candidate.state as BatchEarlierItem['state'],
      line: batchLine(candidate.state === 'done' ? outputOf(candidate.runId) : (candidate.error ?? '')),
    }));
    const previous = history[history.length - 1];
    const previousSummary = previous === undefined ? undefined : clampText(outputOf(previous.runId), BATCH_PREVIOUS_SUMMARY_LIMIT);
    return renderBatchContext({ label: queue.graphName, index: earlier.length + 1, total: queue.items.length, earlier, ...(previousSummary === undefined || previousSummary.trim() === '' ? {} : { previousSummary }) });
  }

  /** A run frame: settle the item it belongs to when it is over; always give the queues a chance to advance. */
  private onRun(run: Run): void {
    const origin = run.origin;
    if (origin !== undefined && !this.starting.has(origin.queueId)) {
      const queue = this.deps.queues.get(origin.queueId);
      const item = queue?.items.find((candidate) => candidate.id === origin.itemId);
      if (queue !== undefined && item !== undefined && item.state === 'running' && (item.runId === run.id || item.runId === undefined) && isTerminal(run.status)) {
        this.settle(queue.id, item.id, run);
      }
    }
    this.kick();
  }

  private settle(queueId: string, itemId: string, run: Run): void {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return;
    this.write(queue, (current) => {
      const at = this.now();
      const state: QueueItem['state'] = run.status === 'done' ? 'done' : run.status === 'stopped' ? 'skipped' : 'failed';
      const items = finish(current.items, itemId, state, run.error, at);
      if (run.status === 'done') return { ...current, items, consecutiveFailures: 0 };
      if (run.status === 'stopped') return { ...current, items, state: 'paused', pauseReason: current.pauseReason ?? 'user' };
      const failures = current.consecutiveFailures + 1;
      return { ...current, items, consecutiveFailures: failures, ...failurePause(current, failures, itemId) };
    });
    this.kick();
  }

  /** The item could not even start: same policy as a failed run. */
  private failItem(queueId: string, itemId: string, error: string): void {
    const queue = this.deps.queues.get(queueId);
    if (queue === undefined) return;
    this.write(queue, (current) => {
      const failures = current.consecutiveFailures + 1;
      const items = finish(current.items, itemId, 'failed', error, this.now());
      return { ...current, items, consecutiveFailures: failures, ...failurePause(current, failures, itemId) };
    });
    this.kick();
  }

  /** After a reload: find the runs of `running` items again (by id, else by origin) and settle the finished ones. */
  private reattach(): void {
    const runs = this.deps.runs.listAll();
    for (const queue of this.deps.queues.list()) {
      for (const item of queue.items.filter((candidate) => candidate.state === 'running')) {
        const run = (item.runId !== undefined ? this.deps.runs.get(item.runId) : undefined)
          ?? runs.find((candidate) => candidate.origin?.queueId === queue.id && candidate.origin.itemId === item.id);
        if (run === undefined) {
          // The process died before the run existed: the requirement simply has not run yet.
          this.writeIfPresent(queue.id, (current) => ({ ...current, items: current.items.map((candidate) => (candidate.id === item.id ? { ...candidate, state: 'queued' as const, runId: undefined, startedAt: undefined } : candidate)) }));
          continue;
        }
        if (run.id !== item.runId) this.writeIfPresent(queue.id, (current) => ({ ...current, items: current.items.map((candidate) => (candidate.id === item.id ? { ...candidate, runId: run.id } : candidate)) }));
        if (isTerminal(run.status)) this.settle(queue.id, item.id, run);
        // A paused run (left by the previous process) stays: it is resumed like any other run, then settles here.
      }
      // A run that exists for an item still marked queued (the process died between `start()` and the write).
      for (const run of runs) {
        if (run.origin?.queueId !== queue.id) continue;
        const item = queue.items.find((candidate) => candidate.id === run.origin?.itemId);
        if (item === undefined || item.state !== 'queued') continue;
        // S11-7: a retried item's EARLIER runs (failed / stopped before it was queued again) must not
        // settle it; an item waiting to continue adopts exactly the run it continues, while that is live.
        if (item.continueRunId !== undefined ? run.id !== item.continueRunId || run.status !== 'running' : run.startedAt < (item.queuedAt ?? item.addedAt)) continue;
        this.writeIfPresent(queue.id, (current) => ({ ...current, items: current.items.map((candidate) => (candidate.id === item.id ? { ...candidate, state: 'running' as const, runId: run.id } : candidate)) }));
        if (isTerminal(run.status)) this.settle(queue.id, item.id, run);
      }
    }
  }

  private sessionBusy(queue: Queue): boolean {
    for (const run of this.deps.runs.listAll()) {
      if (run.sessionId !== queue.sessionId) continue;
      if (run.status !== 'running' && run.status !== 'paused') continue;
      if (run.origin?.queueId === queue.id) continue;
      return true;
    }
    return false;
  }

  // ---- helpers ----------------------------------------------------------------------------------------

  /** Persist a whole queue record at once (the in-memory copy swaps synchronously); the disk write is watched. */
  private write(queue: Queue, change: (current: Queue) => Queue = (current) => current): Queue {
    const next = change(queue);
    const ordered: Queue = { ...next, items: canonical(next.items) };
    void this.deps.queues.put(ordered).catch((error) => console.error('[ai-node] queue persist failed', error));
    return ordered;
  }

  /** `write` on whatever the store holds now; a no-op when the queue is gone. */
  private writeIfPresent(queueId: string, change: (current: Queue) => Queue): void {
    const current = this.deps.queues.get(queueId);
    if (current !== undefined) this.write(current, change);
  }

  private kicked(queue: Queue): SchedulerResult {
    this.kick();
    return { ok: true, queue };
  }
}

/** Renumber the not-yet-started items 1..n in their order; finished ones keep their last number. */
function renumber(queue: Queue): Queue {
  const pending = queue.items.filter((item) => EDITABLE.has(item.state)).sort((a, b) => a.order - b.order);
  const order = new Map(pending.map((item, index) => [item.id, index + 1]));
  return { ...queue, items: queue.items.map((item) => (order.has(item.id) ? { ...item, order: order.get(item.id) as number } : item)) };
}

/**
 * Settle one item into a finished state. Its `order` becomes one past the largest number in the
 * queue, so history keeps the order it happened in (pending items are renumbered from 1).
 */
function finish(items: QueueItem[], itemId: string, state: 'done' | 'failed' | 'skipped', error: string | undefined, at: number): QueueItem[] {
  const next = Math.max(0, ...items.map((item) => item.order)) + 1;
  return items.map((item) => (item.id === itemId ? { ...item, state, endedAt: at, error, order: next } : item));
}

/** The array the panel shows: not yet started (by priority), then the one running, then history in the order it happened. */
function canonical(items: QueueItem[]): QueueItem[] {
  const rank = (item: QueueItem): number => (EDITABLE.has(item.state) ? 0 : item.state === 'running' ? 1 : 2);
  return [...items].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
}

/** How a failure pauses the queue, if at all. */
function failurePause(queue: Queue, failures: number, itemId: string): Partial<Pick<Queue, 'state' | 'pauseReason' | 'decisionItemId'>> {
  if (failures >= CONSECUTIVE_FAILURE_FUSE) return { state: 'paused', pauseReason: 'consecutive_failures' as QueuePauseReason, decisionItemId: undefined };
  if (queue.onFailure === 'stop') return { state: 'paused', pauseReason: 'item_failed' as QueuePauseReason, decisionItemId: undefined };
  if (queue.onFailure === 'ask') return { state: 'paused', pauseReason: 'item_failed' as QueuePauseReason, decisionItemId: itemId };
  return {};
}
