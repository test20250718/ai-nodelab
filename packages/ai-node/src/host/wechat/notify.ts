/**
 * notify.ts — WeChat push of human decisions (S9-3; 调研-微信ClawBot接入.md §2.3 / §4.3).
 *
 * A node that parks on the human layer is queued as a `pending` record of the wechat store and
 * pushed to the phone; a push that cannot go out (`-2` throttled / stale token, network, no
 * `context_token` yet) stays queued until the next inbound message — which always carries a fresh
 * token — flushes the queue first. The desktop dialog stays the primary channel: nothing here
 * touches the run, a failed push costs nothing but time.
 *
 * - Detection: every RunStore frame is scanned; a node with `status === 'waiting_human'` whose
 *   LAST escalation is undecided and whose key `${runId}:${nodeId}:${escalations.length}` was
 *   never pushed is queued (once per question: an answered question that is asked again grows
 *   `escalations` and gets a new key). Pushed keys are persisted (latest 500) so a reload does
 *   not push the same question twice.
 * - Settling: when the question is decided elsewhere (desktop, or answered from the phone) or
 *   the run ends, its queued push is dropped — a stale question never reaches the phone.
 * - Flushing: the queue is packed into as few messages as possible (连发有上限), in order, each
 *   dequeued only after it was sent; the first failure keeps the rest. The last question pushed
 *   is handed to the bridge's `openAsk`: free text is its answer until `0`.
 *
 * Plain class over a store, a run source and a send function, so it is unit-tested with fakes.
 */
import { CHUNK_LIMIT } from './bridge.ts';
import { pendingQuestionOf } from './bridgeService.ts';
import { batchHeader, questionText } from './texts.ts';
import type { PendingQuestion } from './texts.ts';
import type { SendOutcome } from './index.ts';
import { WECHAT_NOTIFIED_LIMIT, type WechatPending, type WechatState } from './wechat-store.ts';
import { summarizeRun } from '../../shared/run-types.ts';
import type { Run } from '../../shared/run-types.ts';

/** What the notifier reads: the RunStore's `subscribe` / `get` / `listAll` (structural, for fakes). */
export interface NotifyRuns {
  subscribe(listener: (run: Run) => void): () => void;
  get(id: string): Run | undefined;
  listAll(): Run[];
}

/** The slice of `WechatStore` the notifier uses. */
export interface NotifyStore {
  load(): WechatState;
  patch(patch: Partial<WechatState>): Promise<WechatState>;
}

/** `WechatModule.sendText` (no token: it uses the store's latest, which the poller refreshed). */
export type NotifySend = (text: string) => Promise<SendOutcome>;

export interface NotifierDeps {
  store: NotifyStore;
  runs: NotifyRuns;
  send: NotifySend;
  log?: (line: string) => void;
  now?: () => number;
}

/** One question per key: the same question asked again after an answer has one more escalation. */
export function notifyKey(runId: string, nodeId: string, escalations: number): string {
  return `${runId}:${nodeId}:${escalations}`;
}

/** The push text of one queued question (same format as 「看」, minus nothing). */
export function pendingText(item: WechatPending): string {
  const question: PendingQuestion = {
    runId: item.runId,
    graphName: item.graphName ?? item.runId,
    nodeId: item.nodeId,
    nodeTitle: item.nodeTitle ?? item.nodeId,
    question: item.question,
    ...(item.recommend === undefined ? {} : { recommend: item.recommend }),
  };
  return questionText(question, item.progress);
}

/**
 * Pack the queue into as few messages as possible: consecutive questions share a message while
 * the whole fits in `limit` chars (`\n\n` between them). An overlong question sits alone and is
 * split by the sender. Order is kept; every item lands in exactly one batch.
 */
export function packBatches(items: readonly WechatPending[], limit = CHUNK_LIMIT): WechatPending[][] {
  const batches: WechatPending[][] = [];
  let current: WechatPending[] = [];
  let length = 0;
  for (const item of items) {
    const size = pendingText(item).length;
    if (current.length > 0 && length + 2 + size > limit) {
      batches.push(current);
      current = [];
      length = 0;
    }
    length += (current.length === 0 ? 0 : 2) + size;
    current.push(item);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** The message for `batch`; a merged push (more than one queued) opens with the 「你不在时」header. */
export function pushText(queued: number, batch: readonly WechatPending[], first: boolean): string {
  const body = batch.map(pendingText).join('\n\n');
  return first && queued > 1 ? `${batchHeader(queued)}\n${body}` : body;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WechatNotifier {
  private readonly deps: NotifierDeps;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  /** The queue and the pushed keys live here; the store is their persisted copy. */
  private queued: WechatPending[];
  private readonly notified = new Set<string>();
  private openAskFn: ((runId: string, nodeId: string) => void) | undefined;
  /** The round in flight, if any; re-entrant flushes join it (and ask for one more pass). */
  private current: Promise<number> | undefined;
  private again = false;
  /** Set by the unsubscribe `start()` returns: no more scans, no more pushes (a replaced notifier stays quiet). */
  private disposed = false;

  constructor(deps: NotifierDeps) {
    this.deps = deps;
    this.log = deps.log ?? (() => undefined);
    this.now = deps.now ?? Date.now;
    const state = deps.store.load();
    this.queued = [...state.pending];
    for (const key of state.notified ?? []) this.notified.add(key);
  }

  /** Questions waiting for a push (a copy). */
  get pending(): WechatPending[] {
    return [...this.queued];
  }

  /** The bridge's `openAsk`: the last question pushed is the one free text answers. */
  setOpenAsk(openAsk: (runId: string, nodeId: string) => void): void {
    this.openAskFn = openAsk;
  }

  /**
   * Subscribe to the RunStore, sweep the runs that are already parked (the plugin may have been
   * unloaded when they asked) and flush what is queued. Returns the unsubscribe function.
   */
  start(): () => void {
    const unsubscribe = this.deps.runs.subscribe((run) => {
      try {
        if (!this.disposed && this.scan(run)) void this.flush();
      } catch (error) {
        this.log(`wechat: notify scan failed: ${describe(error)}`);
      }
    });
    for (const run of this.deps.runs.listAll()) {
      try {
        this.scan(run);
      } catch (error) {
        this.log(`wechat: notify sweep failed: ${describe(error)}`);
      }
    }
    void this.flush();
    return () => {
      this.disposed = true;
      unsubscribe();
    };
  }

  /**
   * One run frame: queue newly asked questions, drop queued ones that were decided or whose run
   * ended. Returns whether the queue changed (then it is persisted).
   */
  scan(run: Run): boolean {
    if (this.disposed) return false;
    let changed = false;
    if (run.status !== 'running' && run.status !== 'paused') {
      // Ended: nothing of this run is decidable any more — and nothing of it stays queued.
      const dropped = this.dropWhere((item) => item.runId === run.id);
      if (dropped) void this.persist();
      return dropped;
    }
    for (const node of run.graphSnapshot.nodes) {
      const question = pendingQuestionOf(run, node.id);
      const state = run.nodes[node.id];
      if (question === undefined) {
        const last = state?.escalations[state.escalations.length - 1];
        if (last !== undefined && last.decision !== undefined) changed = this.dropWhere((item) => item.runId === run.id && item.nodeId === node.id) || changed;
        continue;
      }
      const escalations = state?.escalations.length ?? 0;
      const key = notifyKey(run.id, node.id, escalations);
      if (this.notified.has(key)) continue;
      this.notified.add(key);
      while (this.notified.size > WECHAT_NOTIFIED_LIMIT) {
        const oldest = this.notified.values().next().value;
        if (oldest === undefined) break;
        this.notified.delete(oldest);
      }
      this.queued.push({
        runId: run.id,
        nodeId: node.id,
        question: question.question,
        ...(question.recommend === undefined ? {} : { recommend: question.recommend }),
        at: this.now(),
        graphName: run.graphName,
        nodeTitle: question.nodeTitle,
        progress: summarizeRun(run).progress,
      });
      changed = true;
    }
    if (changed) void this.persist();
    return changed;
  }

  /**
   * Push the queue in order, as few messages as possible. A message that fails to send keeps its
   * questions queued (and the rest behind them) and is logged; the queue is persisted after every
   * message that went out. A call while a round is running joins it (one more pass is made for
   * what arrived meanwhile) and resolves when the whole round is done. Returns messages sent —
   * 0 when the round was someone else's.
   */
  flush(): Promise<number> {
    if (this.current !== undefined) {
      this.again = true;
      return this.current;
    }
    const round = Promise.resolve().then(() => this.round());
    this.current = round;
    return round.finally(() => {
      this.current = undefined;
    });
  }

  private async round(): Promise<number> {
    let sent = 0;
    try {
      do {
        this.again = false;
        sent += await this.flushOnce();
      } while (this.again && this.queued.length > 0);
    } catch (error) {
      this.log(`wechat: notify flush failed: ${describe(error)}`);
    }
    return sent;
  }

  private async flushOnce(): Promise<number> {
    if (this.disposed || this.queued.length === 0) return 0;
    const token = this.deps.store.load().contextToken;
    if (token === undefined || token === '') {
      this.log(`wechat: ${this.queued.length} push(es) queued, no context_token yet`);
      return 0;
    }
    let sent = 0;
    const batches = packBatches(this.queued);
    for (const [index, packed] of batches.entries()) {
      // The queue may have changed while an earlier message was in flight.
      const batch = packed.filter((item) => this.queued.includes(item));
      if (batch.length === 0) continue;
      const outcome = await this.deps.send(pushText(this.queued.length, batch, index === 0));
      if (!outcome.ok) {
        this.log(`wechat: push not sent (${outcome.code}): ${outcome.error}; ${this.queued.length} kept`);
        break;
      }
      sent += 1;
      this.queued = this.queued.filter((item) => !batch.includes(item));
      const last = batch[batch.length - 1];
      if (last !== undefined) this.openAskFn?.(last.runId, last.nodeId);
      await this.persist();
    }
    return sent;
  }

  private dropWhere(predicate: (item: WechatPending) => boolean): boolean {
    const before = this.queued.length;
    this.queued = this.queued.filter((item) => !predicate(item));
    return this.queued.length !== before;
  }

  private async persist(): Promise<void> {
    try {
      await this.deps.store.patch({ pending: [...this.queued], ...(this.notified.size === 0 ? {} : { notified: [...this.notified] }) });
    } catch (error) {
      this.log(`wechat: notify persist failed: ${describe(error)}`);
    }
  }
}
