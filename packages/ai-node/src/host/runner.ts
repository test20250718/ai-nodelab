/**
 * Runner — executes a graph snapshot node by node in topological order (docs/02 §5, §9).
 *
 * One wave at a time, one node at a time (S5-4 adds parallel waves). `input` nodes take their
 * value from the run's inputs, `agent` nodes spawn a full subagent through the `Spawner` port and
 * take its structured output, `output` nodes render their template. Every transition is written
 * to the RunStore (immediate for status changes, throttled for counters) so the Client's `watchRun`
 * stream sees it. No escalation here (S5-1): an `escalate` outcome or a non-completed child marks
 * the node `failed`, its remaining descendants `skipped`, and the run `failed`.
 *
 * The runner depends only on the `Spawner` port; the unit tests script it, the Host wires
 * `DshSpawner`. One run per orchestrating session at a time (`ALREADY_RUNNING`).
 */
import { buildPlan, renderOutput } from '../../../graph-model/src/compile.ts';
import type { NodeOutput } from '../../../graph-model/src/compile.ts';
import type { Graph, GraphNode, GraphNodeOf, NodeId } from '../../../graph-model/src/index.ts';
import { validateGraph } from '../../../graph-model/src/validate.ts';
import type { EscalationChain } from '../../../graph-model/src/index.ts';
import type { EscalationDecision, EscalationPacket, EscalationRecord, NodeRun, Run } from '../shared/run-types.ts';
import { DEFAULT_CHAIN } from '../shared/run-types.ts';
import type { GraphStore } from './graph-store.ts';
import type { RunStore } from './run-store.ts';
import { SpawnError, type ChildHandle, type ChildObservers, type ChildOutcome, type Spawner } from './spawn.ts';
import { childName, continuationPrompt, nodePrompt, overriddenPrompt, type PriorAttempt } from './prompts.ts';
import { AUTO_ANSWER_CAP, effectiveAutoAnswerMinutes, parseAsks } from '../../../graph-model/src/index.ts';
import { renderWorklog } from './worklog.ts';
import { buildPacket, unansweredHumanRecord } from './escalation.ts';
import { SUPERVISOR_MAX_STEPS, SUPERVISOR_MAX_TOKENS, supervisorDecide } from './supervisor.ts';
import { runWithCap } from './parallel.ts';

export type RunnerStartCode = 'NOT_FOUND' | 'INVALID_GRAPH' | 'MISSING_INPUTS' | 'ALREADY_RUNNING' | 'UNAVAILABLE';

export type RunnerStartResult =
  | { ok: true; run: Run }
  | { ok: false; code: RunnerStartCode; message: string; issues?: unknown[] };

export type RunnerStopResult =
  | { ok: true; run: Run }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_RUNNING'; message: string };

export type RunnerAnswerResult =
  | { ok: true }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_WAITING' | 'BAD_ANSWER' | 'UNAVAILABLE' | 'START_FAILED'; message: string };

export type RunnerControlResult =
  | { ok: true; run: Run }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_RUNNING' | 'UNAVAILABLE' | 'NOT_FAILED' | 'NOTHING_TO_RETRY'; message: string };

/** Why a parked node's wait ended. */
type WakeReason = 'answered' | 'stopped';

/** Stable prefixes for `NodeRun.error` so the UI can phrase them (S4-2). */
export const NODE_ERROR = {
  parentOffline: 'PARENT_OFFLINE',
  startFailed: 'START_FAILED',
  unknownModel: 'UNKNOWN_MODEL',
  child: 'CHILD_',
  timeout: 'TIMEOUT',
  budget: 'STEP_BUDGET',
  escalate: 'ESCALATE',
  noSubmit: 'NO_SUBMIT',
  bypassedAsk: 'HUMAN_BYPASSED',
  malformedEscalation: 'MALFORMED_ESCALATION',
  editIgnored: 'EDIT_IGNORED',
  stopped: 'STOPPED',
  paused: 'PAUSED',
} as const;

export interface RunnerDeps {
  runs: RunStore;
  graphs: GraphStore;
  spawner: Spawner | undefined;
  /** Concurrent `parallelSafe` agents per wave (docs/01 D7); 1 makes every wave sequential. */
  parallelCap?: number;
  /** Deployment-default escalation chain (docs/01 D4); a graph's own `chain` overrides it. */
  defaultChain?: EscalationChain;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** Default concurrent `parallelSafe` agents per wave; aligned with DSH's own subagent capacity. */
export const DEFAULT_PARALLEL_CAP = 3;

/** Re-runs a node gets after a transient provider failure before the error is final (S6-3). */
export const TRANSIENT_RETRIES = 1;

/** Provider failure texts that are worth one retry: server errors, rate limits, transport hiccups. */
const TRANSIENT_PATTERN = /\b(5\d\d)\b|\b(429)\b|rate.?limit|SERVER\b|overloaded|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|service unavailable|temporarily/i;

/** Node error texts that mean "the system cut this node off", not "the node failed" (recovery re-runs them). */
const SYSTEM_INTERRUPT = new Set([NODE_ERROR.stopped, NODE_ERROR.paused, 'UNAVAILABLE']);

/** Node states `retryFailed` brings back to `pending`: what a failure or a stop left unfinished (S11-7). */
const RETRYABLE_NODE_STATUS: ReadonlySet<NodeRun['status']> = new Set(['failed', 'skipped', 'paused', 'waiting_human', 'escalated']);

/** Whether a child's error outcome looks like the provider's fault rather than the node's. */
export function isTransientFailure(outcome: ChildOutcome): boolean {
  if (outcome.stopReason !== 'error' || outcome.budget !== undefined) return false;
  return TRANSIENT_PATTERN.test(outcome.diagnostic ?? '');
}

/** One line for the card / the retry prompt: the status code and the gist, without the JSON envelope. */
function briefOutcome(outcome: ChildOutcome): string {
  const text = (outcome.diagnostic ?? '').trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export class Runner {
  private readonly runs: RunStore;
  private readonly graphs: GraphStore;
  private spawner: Spawner | undefined;
  private readonly parallelCap: number;
  private readonly defaultChain: EscalationChain;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  /** Live children per run, so `stop()` can cancel exactly the running nodes' subagents. */
  private readonly children = new Map<string, Map<NodeId, ChildHandle>>();
  private readonly timeouts = new Map<string, unknown>();

  constructor(deps: RunnerDeps) {
    this.runs = deps.runs;
    this.graphs = deps.graphs;
    this.spawner = deps.spawner;
    this.parallelCap = Math.max(1, Math.floor(deps.parallelCap ?? DEFAULT_PARALLEL_CAP));
    this.defaultChain = deps.defaultChain ?? DEFAULT_CHAIN;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  /** The subagent seam arrives through an optional service scope; without it runs are refused. */
  setSpawner(spawner: Spawner | undefined): void {
    this.spawner = spawner;
    // Losing the seam cancels every live child; their nodes fail and the loop ends the run.
    if (spawner === undefined) this.dispose();
  }

  async start(sessionId: string, graphId: string, inputs: Record<string, string> = {}, options: { chain?: EscalationChain; origin?: Run['origin']; context?: string } = {}): Promise<RunnerStartResult> {
    const graph = this.graphs.get(graphId);
    if (graph === undefined) return { ok: false, code: 'NOT_FOUND', message: `no graph ${graphId}` };
    const issues = validateGraph(graph);
    if (issues.length > 0) return { ok: false, code: 'INVALID_GRAPH', message: issues[0]?.message ?? 'graph has issues', issues };
    const inputNodes = graph.nodes.filter((node) => node.op === 'input');
    const missing = inputNodes.filter((node) => (inputs[node.id] ?? node.args.value ?? '').trim() === '');
    if (missing.length > 0) {
      return { ok: false, code: 'MISSING_INPUTS', message: `输入节点未填写：${missing.map((n) => n.title).join('、')}`, issues: missing.map((n) => n.id) };
    }
    if (this.runs.isSessionBusy(sessionId)) {
      return { ok: false, code: 'ALREADY_RUNNING', message: '这个会话已有正在运行的图' };
    }
    if (this.spawner === undefined) return { ok: false, code: 'UNAVAILABLE', message: '子代理服务不可用，无法运行' };
    // Chain precedence (docs/01 D4, S6-2): an explicit caller override > the graph's own `chain` > the
    // deployment default. The chosen chain is frozen into the Run so `run.get` shows what was used.
    const chain = options.chain ?? graph.chain ?? this.defaultChain;
    const run = this.runs.create({ graph, sessionId, inputs: this.resolvedInputs(graph, inputs), chain, ...(options.origin === undefined ? {} : { origin: options.origin }), ...(options.context === undefined ? {} : { context: options.context }) });
    // The loop runs in the background; `start` answers with the fresh `running` record at once.
    // `execute` settles the run on every path itself; the catch only keeps a stray bug from
    // becoming an unhandled rejection.
    void this.execute(run.id).catch((error) => console.error('[ai-node] runner crashed', error));
    return { ok: true, run };
  }

  /** Stop a run: cancel its live children first (their node states land in the terminal frame), then mark it. */
  stop(runId: string): RunnerStopResult {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (run.status !== 'running' && run.status !== 'paused') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
    this.cancelChildren(runId, NODE_ERROR.stopped);
    const stopped = this.runs.patch(runId, { status: 'stopped', endedAt: this.now() });
    return stopped === undefined ? { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` } : { ok: true, run: stopped };
  }

  /** Pause a running run (S6-3): children are cancelled but their nodes keep `paused`; `resume()` re-enters the loop. */
  pause(runId: string): RunnerControlResult {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (run.status !== 'running') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
    // The status flips first so the loop and the parked waits see `paused` and leave quietly.
    this.runs.patch(runId, { status: 'paused', pausedBy: 'user' }, { immediate: true });
    this.cancelChildren(runId, NODE_ERROR.paused, 'paused');
    const nodes: Record<NodeId, NodeRun> = {};
    for (const [id, state] of Object.entries(this.runs.get(runId)?.nodes ?? {})) {
      if (state.status === 'running' || state.status === 'escalated' || state.status === 'waiting_human') {
        // S11-4: a countdown in flight stops here; the time left is kept on the record for the re-park after `resume()`.
        nodes[id as NodeId] = state.status === 'waiting_human' ? this.freezeAutoAnswer(state) : { ...state, status: 'paused' };
      }
    }
    const paused = Object.keys(nodes).length > 0 ? this.runs.patch(runId, { nodes }, { immediate: true }) : this.runs.get(runId);
    return paused === undefined ? { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` } : { ok: true, run: paused };
  }

  /**
   * Resume a paused run (S6-3). Paused nodes go back to `pending` and the loop is re-entered: it
   * skips what is already done and re-runs the paused nodes with a note about the earlier attempt
   * (schema children cannot be resumed once they exist — F65 — so this is a fresh child, not a
   * continuation). A parked human decision survives ASKING (2026-12-29): the node goes back to
   * `waiting_human` on its original question and `execNode` re-parks it — it is not re-run, because
   * a re-run child may decide its own question was "non-blocking" and never ask again.
   */
  resume(runId: string): RunnerControlResult {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (run.status !== 'paused') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
    if (this.spawner === undefined) return { ok: false, code: 'UNAVAILABLE', message: 'subagent service unavailable' };
    const nodes: Record<NodeId, NodeRun> = {};
    for (const [id, state] of Object.entries(run.nodes)) {
      if (state.status === 'paused') {
        nodes[id as NodeId] = unansweredHumanRecord(state, run.chain) === undefined
          ? { ...state, status: 'pending', error: undefined, warning: undefined }
          : { ...state, status: 'waiting_human' };
      }
    }
    const resumed = this.runs.patch(runId, { status: 'running', pausedBy: undefined, ...(Object.keys(nodes).length > 0 ? { nodes } : {}) }, { immediate: true });
    if (resumed === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    // A new generation: the paused loop (if still unwinding) exits without touching the run.
    this.generations.set(runId, (this.generations.get(runId) ?? 0) + 1);
    void this.execute(runId).catch((error) => console.error('[ai-node] runner crashed', error));
    return { ok: true, run: resumed };
  }

  /**
   * 「从失败处继续」(S11-7, 2026-01-01): a run that failed (or was stopped) continues from the node
   * that failed. Finished nodes keep their outputs and are skipped on re-entry; the failed node, the
   * nodes skipped behind it and the nodes a stop left `paused` go back to `pending` (2026-01-02: a
   * run stopped while paused keeps its nodes `paused`, since a pause has no live children to mark);
   * the failed node starts with a fresh escalation
   * budget and is told every earlier round of question + answer, so it does not ask them again.
   * Nothing before the failed node is re-run — a queue item that died in its last node used to cost
   * the whole run again (`retryItem` started over from the first node).
   */
  retryFailed(runId: string): RunnerControlResult {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (run.status !== 'failed' && run.status !== 'stopped') return { ok: false, code: 'NOT_FAILED', message: `run is ${run.status}` };
    if (this.spawner === undefined) return { ok: false, code: 'UNAVAILABLE', message: 'subagent service unavailable' };
    const nodes: Record<NodeId, NodeRun> = {};
    for (const [id, state] of Object.entries(run.nodes)) {
      if (!RETRYABLE_NODE_STATUS.has(state.status)) continue;
      this.keepRounds(runId, id, state);
      // `attempts` stays: it is the child-name serial (a re-run must not collide with the node's earlier children).
      nodes[id as NodeId] = { ...state, status: 'pending', error: undefined, warning: undefined, output: undefined, startedAt: undefined, endedAt: undefined, escalations: [] };
    }
    if (Object.keys(nodes).length === 0) return { ok: false, code: 'NOTHING_TO_RETRY', message: 'the run has no node to continue from' };
    const resumed = this.runs.patch(runId, { status: 'running', error: undefined, endedAt: undefined, nodes }, { immediate: true });
    if (resumed === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    this.generations.set(runId, (this.generations.get(runId) ?? 0) + 1);
    void this.execute(runId).catch((error) => console.error('[ai-node] runner crashed', error));
    return { ok: true, run: resumed };
  }

  /** The answered rounds of a failed node, folded into one continuation prompt for its re-run. */
  private keepRounds(runId: string, nodeId: string, state: NodeRun): void {
    const rounds = state.escalations.filter((record) => record.decision?.action === 'answer' && record.packet !== undefined);
    if (rounds.length === 0) return;
    const round = (index: number): string => `第 ${index + 1} 轮`;
    this.retryPriors.set(`${runId}:${nodeId}`, {
      question: rounds.map((record, index) => `${round(index)}：${record.packet?.question ?? record.reason}`).join('\n\n'),
      reason: state.error ?? '',
      partial: [...rounds].reverse().find((record) => (record.packet?.partialOutput ?? '') !== '')?.packet?.partialOutput ?? '',
      answer: rounds.map((record, index) => `${round(index)}答复：${record.decision?.action === 'answer' ? record.decision.answer : ''}`).join('\n\n'),
    });
  }

  /**
   * Runs left `running` by a previous Host process (reload, crash) cannot have live children: mark
   * them `paused` with their unsettled nodes `paused`, so the user can `resume()` them. Called once
   * when the plugin's storage opens (docs/02 §9).
   */
  recoverInterrupted(): string[] {
    const recovered: string[] = [];
    for (const run of this.runs.listAll()) {
      if (run.status !== 'paused') continue;
      const nodes: Record<NodeId, NodeRun> = {};
      let changed = false;
      for (const [id, state] of Object.entries(run.nodes)) {
        if (state.status === 'running' || state.status === 'escalated' || state.status === 'waiting_human') {
          nodes[id as NodeId] = { ...state, status: 'paused' };
          changed = true;
          continue;
        }
        // A node the PREVIOUS process cut off mid-work (older builds marked it failed with the
        // system's own reason instead of pausing it — 2026-12-27 reload incident) is not the
        // node's fault: bring it back as `paused` so `resume()` re-runs it. Real child errors
        // (`CHILD_*`, budget, NO_SUBMIT…) stay failed.
        if (state.status === 'failed' && state.error !== undefined && SYSTEM_INTERRUPT.has(state.error)) {
          nodes[id as NodeId] = { ...state, status: 'paused', error: undefined };
          changed = true;
        }
      }
      if (!changed) continue;
      this.runs.patch(run.id, { nodes }, { immediate: true });
      recovered.push(run.id);
    }
    return recovered;
  }

  /**
   * Plugin unload / seam gone: every live run becomes `paused` (not failed) so the user can resume
   * it after the plugin comes back (S6-3). The status is persisted BEFORE the children are
   * cancelled so a crash in between still leaves a resumable run. Seen 2026-12-27: a reload
   * mid-run marked a node `UNAVAILABLE` and the run `failed`, and recovery had nothing to pick up.
   */
  dispose(): void {
    for (const runId of [...this.children.keys()]) {
      const run = this.runs.get(runId);
      if (run === undefined || run.status !== 'running') continue;
      // S11-3: `pausedBy: 'system'` — the requirement queues resume these by themselves after the reload.
      this.runs.patch(runId, { status: 'paused', pausedBy: 'system' }, { immediate: true });
      this.cancelChildren(runId, NODE_ERROR.paused, 'paused');
    }
    // Runs parked on a human decision have no live child in `children`: park them too.
    for (const run of this.runs.listAll()) {
      if (run.status !== 'running') continue;
      // S11-4: stop every countdown where it stands (the record keeps the time left).
      for (const [id, state] of Object.entries(run.nodes)) {
        if (state.status === 'waiting_human') this.runs.patchNode(run.id, id as NodeId, { escalations: this.freezeAutoAnswer(state).escalations }, { immediate: true });
      }
      this.runs.patch(run.id, { status: 'paused', pausedBy: 'system' }, { immediate: true });
    }
    this.clearAllAutoAnswerTimers();
  }

  private resolvedInputs(graph: Graph, inputs: Record<string, string>): Record<NodeId, string> {
    const resolved: Record<NodeId, string> = { ...inputs };
    for (const node of graph.nodes) if (node.op === 'input' && (resolved[node.id] ?? '').trim() === '') resolved[node.id] = node.args.value;
    return resolved;
  }

  /** Cancel every live child of a run (`paused` nodes keep their state; failed ones get `reason`). */
  private cancelChildren(runId: string, reason: string, nodeStatus: 'failed' | 'paused' = 'failed'): void {
    this.clearAutoAnswerTimers(runId);
    const live = this.children.get(runId);
    if (live !== undefined) {
      for (const [nodeId, handle] of [...live]) {
        live.delete(nodeId);
        this.clearTimeout(runId, nodeId);
        if (nodeStatus === 'failed') this.runs.patchNode(runId, nodeId, { status: 'failed', error: reason, endedAt: this.now() });
        else this.runs.patchNode(runId, nodeId, { status: 'paused' }, { immediate: true });
        handle.cancel();
      }
    }
    // Parked nodes (waiting for a human) have no live child to cancel: wake their loops so they
    // see the run's status and return instead of waiting forever.
    for (const key of [...this.parked.keys()]) {
      if (key.startsWith(`${runId}:`)) this.parked.get(key)?.resolve('stopped');
    }
  }

  private clearTimeouts(runId: string): void {
    for (const key of [...this.timeouts.keys()]) if (key.startsWith(`${runId}:`)) this.clearTimeoutByKey(key);
  }

  private clearTimeoutByKey(key: string): void {
    const handle = this.timeouts.get(key);
    if (handle !== undefined) {
      this.timeouts.delete(key);
      this.clearTimer(handle);
    }
  }

  private clearTimeout(runId: string, nodeId: NodeId): void {
    this.clearTimeoutByKey(`${runId}:${nodeId}`);
  }

  private mark(runId: string, nodeId: NodeId, patch: Partial<NodeRun>, immediate = false): void {
    this.runs.patchNode(runId, nodeId, patch, { immediate });
  }

  private async execute(runId: string): Promise<void> {
    const generation = this.generations.get(runId) ?? 0;
    const superseded = (): boolean => (this.generations.get(runId) ?? 0) !== generation;
    try {
      await this.executeLoop(runId);
    } catch (error) {
      // Never leave a run `running` (the session would stay busy forever); persist the failure.
      const message = `RUNNER_ERROR: ${error instanceof Error ? error.message : String(error)}`;
      const run = this.runs.get(runId);
      if (!superseded() && run !== undefined && run.status === 'running') {
        this.cancelChildren(runId, message);
        const nodes: Record<NodeId, NodeRun> = {};
        for (const [id, node] of Object.entries(run.nodes)) {
          nodes[id as NodeId] = node.status === 'pending' || node.status === 'running' ? { ...node, status: 'skipped' } : node;
        }
        this.runs.patch(runId, { status: 'failed', error: message, endedAt: this.now(), nodes });
      }
    } finally {
      // A superseded loop owns nothing: the resumed loop's children and timers stay.
      if (!superseded()) {
        this.clearTimeouts(runId);
        this.children.delete(runId);
      }
    }
  }

  private async executeLoop(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run === undefined) return;
    const generation = this.generations.get(runId) ?? 0;
    // True once this loop has been superseded (a resume re-entered the loop while this one was
    // still unwinding a pause): it must then exit silently and leave the run to the new loop.
    const superseded = (): boolean => (this.generations.get(runId) ?? 0) !== generation;
    const graph = run.graphSnapshot;
    const spawner = this.spawner;
    if (spawner === undefined) {
      this.finish(runId, 'failed', 'UNAVAILABLE');
      return;
    }
    const plan = buildPlan(graph);
    // Sibling names must stay unique across runs (earlier runs' children remain cataloged).
    const suffix = run.id.slice(-4);
    const outputs: Record<NodeId, string> = {};
    // Idempotent re-entry (S6-3): a resumed run already holds finished nodes; their outputs feed
    // the nodes that have not run yet, and finished nodes are skipped instead of re-run.
    for (const [id, state] of Object.entries(run.nodes)) {
      if (state.status === 'done' && state.output !== undefined) outputs[id as NodeId] = state.output;
    }
    const takenNames = new Set<string>();
    const failures: { nodeId: NodeId; error: string }[] = [];
    const notStopped = (): boolean => !superseded() && this.runs.get(runId)?.status === 'running';
    for (const wave of plan.waves) {
      if (!notStopped()) break;
      // Within a wave (docs/01 D7): input/output run at once in order; agents that did not opt into
      // `parallelSafe` run one at a time in topological order; the rest run together under the cap.
      const agents: GraphNode[] = [];
      for (const entry of wave) {
        const node = graph.nodes.find((candidate) => candidate.id === entry.nodeId);
        if (node === undefined || node.op === 'note') continue;
        if (node.op === 'agent') {
          agents.push(node);
          continue;
        }
        const failure = await this.execNode(runId, node, graph, outputs, spawner, takenNames, suffix);
        if (failure !== null) failures.push(failure);
      }
      if (agents.length > 0) {
        const sequential: GraphNode[] = [];
        const parallel: GraphNode[] = [];
        for (const node of agents) (node.op === 'agent' && node.args.parallelSafe ? parallel : sequential).push(node);
        for (const node of sequential) {
          if (!notStopped()) break;
          const failure = await this.execNode(runId, node, graph, outputs, spawner, takenNames, suffix);
          if (failure !== null) failures.push(failure);
        }
        if (parallel.length > 0 && notStopped()) {
          // Sibling agents of one wave start together; a failure in one never cancels the others.
          const results = await runWithCap(parallel.map((node) => () => this.execNode(runId, node, graph, outputs, spawner, takenNames, suffix).then((failure) => ({ node, failure }))), this.parallelCap);
          for (const result of results) if (result.failure !== null) failures.push(result.failure);
        }
      }
      // A wave with a failed node cuts the run short: later waves would read missing outputs.
      if (failures.length > 0) break;
    }
    const final = this.runs.get(runId);
    if (final === undefined) return;
    // Superseded by a resume while this loop was unwinding: nothing here is ours any more.
    if (superseded()) return;
    // A paused run keeps its node states as they are (paused nodes stay paused, pending stay
    // pending): `resume()` re-enters this loop and picks them up. Any other exit (still running →
    // done/failed, or stopped by `stop()`) marks what never ran as skipped.
    if (final.status === 'paused') return;
    // Mark what never ran BEFORE the terminal status: `watchRun` ends on the first non-running
    // frame, so the Client must already see every node's final state in that frame.
    const remaining = plan.order.map((entry) => entry.nodeId).filter((id) => final.nodes[id]?.status === 'pending' || final.nodes[id]?.status === 'running');
    for (const id of remaining) this.mark(runId, id, { status: 'skipped', endedAt: this.now() });
    if (final.status !== 'running') return;
    const first = failures[0];
    if (first === undefined) {
      this.runs.patch(runId, { status: 'done', endedAt: this.now() });
    } else {
      this.runs.patch(runId, { status: 'failed', endedAt: this.now(), error: `${first.error}@${first.nodeId}` });
    }
    this.clearTimeouts(runId);
    this.children.delete(runId);
  }

  /**
   * S8-5: the definition a node runs with. The plan — which nodes, in what order, reading which
   * upstream — is the run's start snapshot and never changes. A node's own title / args, however,
   * come from the graph as SAVED when the node starts or re-runs, so edits made while earlier nodes
   * run take effect (user decision 2026-12-28). The saved graph is trusted only when it still
   * validates and still has this node with the same op; otherwise the snapshot definition runs and
   * the node is flagged `EDIT_IGNORED`. Moving a card is not an edit.
   */
  private resolveLiveNode(runId: string, snapshotNode: GraphNode): { node: GraphNode; edited: boolean; ignored: boolean } {
    const run = this.runs.get(runId);
    const liveGraph = run === undefined ? undefined : this.graphs.get(run.graphId);
    const liveNode = liveGraph?.nodes.find((candidate) => candidate.id === snapshotNode.id);
    const same = liveNode !== undefined && liveNode.op === snapshotNode.op && JSON.stringify([liveNode.title, liveNode.args]) === JSON.stringify([snapshotNode.title, snapshotNode.args]);
    if (same) return { node: snapshotNode, edited: false, ignored: false };
    // Deleted from the saved graph (or the graph itself is gone), a changed op, or a saved graph
    // that no longer validates: the edit cannot be honoured, the snapshot runs and the node says so.
    if (liveNode === undefined || liveNode.op !== snapshotNode.op || validateGraph(liveGraph as Graph).length > 0) return { node: snapshotNode, edited: false, ignored: true };
    return { node: liveNode, edited: true, ignored: false };
  }

  /** Run one non-agent node or one agent node to completion; resolves null on success. */
  private async execNode(runId: string, snapshotNode: GraphNode, graph: Graph, outputs: Record<NodeId, string>, spawner: Spawner, takenNames: Set<string>, suffix: string): Promise<{ nodeId: NodeId; error: string } | null> {
    const live = this.runs.get(runId);
    if (live === undefined || live.status !== 'running') return null;
    if (live.nodes[snapshotNode.id]?.status === 'done') return null; // already finished (resumed run)
    // S6-3 fix (2026-12-29): a node resumed onto a question the human never answered is RE-PARKED on
    // that question, not re-run. The loop waits here exactly as it does after a fresh escalation.
    let resumedAnswer: PriorAttempt | undefined;
    if (live.nodes[snapshotNode.id]?.status === 'waiting_human' && snapshotNode.op === 'agent') {
      const pending = unansweredHumanRecord(live.nodes[snapshotNode.id], live.chain);
      if (pending?.packet !== undefined) {
        const packet = pending.packet;
        const wait = this.park(runId, snapshotNode.id);
        let wake: WakeReason;
        try {
          wake = await wait.promise;
        } finally {
          // Only our own slot: a resume that re-parked this node in the meantime owns the map entry.
          if (this.parked.get(`${runId}:${snapshotNode.id}`) === wait) {
            this.parked.delete(`${runId}:${snapshotNode.id}`);
            this.clearAutoAnswerTimer(`${runId}:${snapshotNode.id}`);
          }
        }
        if (wake === 'stopped' || (this.runs.get(runId)?.status ?? 'running') !== 'running') {
          const current = this.runs.get(runId);
          if (current !== undefined && current.status !== 'paused' && current.nodes[snapshotNode.id]?.status !== 'failed') this.mark(runId, snapshotNode.id, { status: 'failed', error: NODE_ERROR.stopped, endedAt: this.now() }, true);
          return null;
        }
        resumedAnswer = { question: packet.question ?? '', reason: packet.reason, partial: packet.partialOutput ?? '', answer: wait.answer ?? '' };
      }
    }
    // S8-5: the node runs as saved NOW, not as it was when the run started (see resolveLiveNode).
    const resolved = this.resolveLiveNode(runId, snapshotNode);
    const node = resolved.node;
    this.mark(runId, node.id, {
      status: 'running',
      startedAt: this.now(),
      error: undefined,
      warning: undefined,
      ...(resolved.edited ? { edited: true, nodeSnapshot: node } : {}),
      ...(resolved.ignored ? { warning: NODE_ERROR.editIgnored } : {}),
    }, true);
    if (node.op === 'input') {
      outputs[node.id] = live.inputs[node.id] ?? node.args.value;
      this.mark(runId, node.id, { status: 'done', output: outputs[node.id], endedAt: this.now() }, true);
      return null;
    }
    if (node.op === 'output') {
      const rendered = renderOutput(graph, node, outputs);
      outputs[node.id] = rendered.text;
      this.mark(runId, node.id, {
        status: 'done',
        output: rendered.text,
        endedAt: this.now(),
        ...(rendered.missing.length > 0 ? { warning: `MISSING_REF:${rendered.missing.join(',')}` } : {}),
      }, true);
      return null;
    }
    if (node.op !== 'agent') return null;
    // S11-7: a node re-run by `retryFailed` is told every earlier round of question + answer.
    const retryPrior = resumedAnswer ?? this.retryPriors.get(`${runId}:${node.id}`);
    this.retryPriors.delete(`${runId}:${node.id}`);
    const failure = await this.runAgent(runId, node, graph, outputs, spawner, takenNames, suffix, retryPrior);
    if (failure === null) {
      outputs[node.id] = this.runs.get(runId)?.nodes[node.id]?.output ?? '';
      return null;
    }
    return failure;
  }

  /** What an interrupted earlier attempt left on a node record, as a continuation prompt (S6-3). */
  private priorFromRecord(state: NodeRun | undefined): PriorAttempt | undefined {
    if (state === undefined) return undefined;
    const partial = state.output ?? [...state.escalations].reverse().find((record) => record.packet?.partialOutput)?.packet?.partialOutput;
    if (partial === undefined || partial === '') return undefined;
    const lastReason = [...state.escalations].reverse()[0]?.reason;
    return {
      question: [...state.escalations].reverse().find((record) => record.packet?.question)?.packet?.question ?? '',
      reason: lastReason ?? '',
      partial,
      answer: '【系统提示】上一次执行被中断（暂停或服务重启），请基于你已有的产出继续完成原任务，不要从头重复已完成的部分。',
    };
  }

  /**
   * One agent node; resolves null when it produced an output, else the failure record.
   *
   * A loop of attempts. Each attempt spawns a fresh child with the node's prompt (plus, from the
   * second attempt on, the previous attempt's question and the human's answer — F66: a schema child
   * closes its input once it has submitted, so it is never resumed, the node is re-run). When an
   * attempt escalates WITH a question and the chain has a human layer, the node parks as
   * `waiting_human` (docs/02 §6, F64) until `answer()` wakes the loop.
   */
  private async runAgent(runId: string, node: GraphNodeOf<'agent'>, graph: Graph, outputs: Record<NodeId, string>, spawner: Spawner, takenNames: Set<string>, suffix: string, resumed?: PriorAttempt): Promise<{ nodeId: NodeId; error: string } | null> {
    // D13: the node is told who is upstream and downstream, by the graph as saved now (`latest`).
    const latestGraph = (): Graph | undefined => {
      const run = this.runs.get(runId);
      return run === undefined ? undefined : this.graphs.get(run.graphId);
    };
    // S11-5: a queue's run carries its batch context block, frozen at start on the run record.
    const batchContext = this.runs.get(runId)?.context;
    let base = nodePrompt(graph, node, outputs, latestGraph(), batchContext);
    // A resumed node (S6-3) may carry what an earlier, interrupted attempt left on its record: hand
    // that to the fresh child so it continues instead of starting from scratch. A node re-parked on
    // its unanswered question (2026-12-29) starts from the answer the human just gave instead.
    let prior: PriorAttempt | undefined = resumed ?? this.priorFromRecord(this.runs.get(runId)?.nodes[node.id]);
    const stoppedMeanwhile = (): boolean => (this.runs.get(runId)?.status ?? 'running') !== 'running';
    // A run that was merely paused leaves this node `paused` (resume re-runs it); only a stopped or
    // failed run marks it failed (S6-3). And if the run is already `running` again — the loop was
    // resumed before this (old) attempt woke up — the node belongs to the new attempt: touch nothing.
    const failStopped = (): { nodeId: NodeId; error: string } => {
      const current = this.runs.get(runId);
      const status = current?.status;
      if (status === 'running') return { nodeId: node.id, error: NODE_ERROR.paused };
      if (status !== 'paused' && current?.nodes[node.id]?.status !== 'failed') this.mark(runId, node.id, { status: 'failed', error: NODE_ERROR.stopped, endedAt: this.now() }, true);
      return { nodeId: node.id, error: status === 'paused' ? NODE_ERROR.paused : NODE_ERROR.stopped };
    };
    let live = this.children.get(runId);
    if (live === undefined) {
      live = new Map();
      this.children.set(runId, live);
    }

    /** A `reassign` decision's overrides for every later attempt of this node (model/role/task). */
    let override: EscalationDecision & { action: 'reassign' } | undefined;
    /** The prompt the current attempt was built from: `base`, or `base` with a reassign's role/task. */
    let promptBase = base;
    /** Transient-failure retries used so far (S6-3); reset when an attempt completes cleanly. */
    let retries = 0;

    for (let attempt = 0; ; attempt++) {
      if (stoppedMeanwhile()) return failStopped();
      if (attempt > 0) {
        // S8-5: a re-run takes the node as SAVED now (the user may have edited it while it waited for
        // an answer or a resume); a reassign's overrides are re-applied on top of the new definition.
        const latest = this.resolveLiveNode(runId, node);
        if (latest.edited) {
          node = latest.node as GraphNodeOf<'agent'>;
          base = nodePrompt(graph, node, outputs, latestGraph(), batchContext);
          promptBase = override === undefined ? base : overriddenPrompt(base, node, override);
          this.mark(runId, node.id, { edited: true, nodeSnapshot: node }, true);
        } else if (latest.ignored) {
          this.mark(runId, node.id, { warning: NODE_ERROR.editIgnored }, true);
        }
      }
      const prompt = prior === undefined ? promptBase : continuationPrompt(promptBase, prior);
      let timedOut = false;
      const timeoutMs = Math.max(0, node.args.budget.timeoutMs);
      this.clearTimeoutByKey(`${runId}:${node.id}`);
      if (timeoutMs > 0) this.timeouts.set(`${runId}:${node.id}`, this.setTimer(() => {
        // Cancel just this child; its outcome settles as aborted and the loop below reads `timedOut`
        // as a budget signal (an automatic escalation, not a failure — S5-3).
        timedOut = true;
        this.cancelNode(runId, node.id);
      }, timeoutMs));
      let handle: ChildHandle;
      try {
        // A re-run takes a fresh name: every child of this node stays in the parent's catalog, and
        // DSH rejects a duplicate sibling name. The attempt counter lives on the run record so it
        // survives a reload (2026-12-27: a resumed node collided with its pre-reload child).
        const attempt = (this.runs.get(runId)?.nodes[node.id]?.attempts ?? 0) + 1;
        this.runs.patchNode(runId, node.id, { attempts: attempt }, { immediate: true });
        const name = attempt === 1 ? childName(node.id, suffix, takenNames) : childName(`${node.id}-${attempt}`, suffix, takenNames);
        takenNames.add(name);
        // The shared work log (S8-2): the child sees what earlier nodes recorded, and appends its own
        // entries to the run as it goes. The snapshot is taken per attempt, so a re-run sees the latest.
        const worklogSoFar = this.runs.get(runId)?.worklog ?? [];
        const nodeTitle = node.title.trim() || node.id;
        handle = await spawner.spawn({
          sessionId: this.runs.get(runId)?.sessionId ?? '',
          nodeId: node.id,
          title: node.title,
          name,
          system: prompt.system,
          user: `${prompt.user}\n\n${renderWorklog(worklogSoFar)}`,
          model: override?.model ?? node.args.model,
          maxTokens: node.args.budget.maxTokens,
          preset: node.args.preset,
          maxSteps: node.args.budget.maxSteps,
          worklog: { soFar: worklogSoFar, by: { nodeId: node.id, nodeTitle } },
        }, {
          onStep: (step: number) => this.mark(runId, node.id, { steps: step }),
          onTool: (tool: string) => this.mark(runId, node.id, { lastTool: tool }),
          // The live error text on the node record, so the card can show the cause while the run settles.
          onError: (detail: string) => this.mark(runId, node.id, { error: `${NODE_ERROR.child}${detail}` }),
          onStructured: () => undefined,
          // Live on the card: why the child was cut off (the escalation record carries the full story).
          onBudget: (_kind, detail) => this.mark(runId, node.id, { warning: `[预算] ${detail}` }),
          onWorklog: (entry) => {
            const current = this.runs.get(runId)?.worklog ?? [];
            this.runs.patch(runId, { worklog: [...current, entry] }, { immediate: true });
          },
        });
      } catch (error) {
        this.clearTimeoutByKey(`${runId}:${node.id}`);
        const code = error instanceof SpawnError ? error.code : NODE_ERROR.startFailed;
        const detail = error instanceof Error ? error.message : String(error);
        this.mark(runId, node.id, { status: 'failed', error: `${code}: ${detail}`, endedAt: this.now() }, true);
        return { nodeId: node.id, error: code };
      }
      // The child session id at once: S4-3 opens it and the catalog subscription keys on it. A later
      // attempt replaces it; the earlier child sessions stay in the parent's catalog.
      this.mark(runId, node.id, { childSessionId: handle.childId }, true);
      // `stop()` or an unload may have landed while the child was starting (it could not cancel what
      // it did not know about yet): end it now instead of letting it run for a run that is over.
      if (stoppedMeanwhile() || this.spawner !== spawner) {
        handle.cancel();
        this.mark(runId, node.id, { status: 'failed', error: this.spawner === spawner ? NODE_ERROR.stopped : 'UNAVAILABLE', endedAt: this.now() }, true);
        return { nodeId: node.id, error: this.spawner === spawner ? NODE_ERROR.stopped : 'UNAVAILABLE' };
      }
      live.set(node.id, handle);
      let outcome: ChildOutcome;
      try {
        outcome = await handle.result;
      } finally {
        live.delete(node.id);
        this.clearTimeoutByKey(`${runId}:${node.id}`);
      }
      if (stoppedMeanwhile()) return failStopped();
      // Transient provider failure (S6-3; seen 2026-12-25: LongCat `503 (no body)` on a healthy
      // node): the child did nothing wrong, so re-run it once before treating the error as final.
      // The retry is a fresh child that is told what happened; a second failure is final.
      if (isTransientFailure(outcome) && retries < TRANSIENT_RETRIES) {
        retries += 1;
        this.mark(runId, node.id, { warning: `RETRY: ${briefOutcome(outcome)}`, error: undefined }, true);
        prior = { question: '', reason: '', partial: outcome.text ?? '', answer: `【系统提示】上一次执行因模型服务临时错误中断（${briefOutcome(outcome)}），请从头继续完成原任务。` };
        continue;
      }
      // Budget guards (docs/01 D5, S5-3): a child that ran out of steps, time, or kept repeating
      // itself is NOT a failure — it is an escalation the system files on the child's behalf, with
      // whatever it managed so far as the partial output. The chain decides like any other escalation.
      const budget = timedOut
        ? { kind: 'timeout' as const, detail: `超过时长上限 ${Math.round(timeoutMs / 1000)} 秒`, steps: this.runs.get(runId)?.nodes[node.id]?.steps ?? 0, elapsedMs: timeoutMs }
        : outcome.budget;
      if (budget !== undefined) {
        this.mark(runId, node.id, { budgetUsage: { steps: budget.steps, elapsedMs: budget.elapsedMs } }, true);
      }
      const escalated = budget !== undefined
        ? { outcome: 'escalate' as const, text: outcome.text ?? '', reason: `[预算] ${budget.detail}`, attempted: `（${budget.detail}，由系统上报）`, partial: outcome.text ?? '', question: '' }
        : outcome.final?.outcome === 'escalate' ? outcome.final : undefined;
      if (escalated === undefined) {
        const settled = this.settleChild(runId, node.id, outcome);
        return settled === null ? null : settled;
      }
      // Escalate through the chain (docs/02 §6): AI layers decide, the human layer parks, exhaustion fails.
      const packet = buildPacket(this.runs.get(runId) ?? ({} as Run), node, outputs, escalated);
      const next = await this.escalate(runId, node, packet, spawner, takenNames, suffix, stoppedMeanwhile);
      if (next.kind === 'failed') {
        this.mark(runId, node.id, { status: 'failed', error: `${NODE_ERROR.escalate}: ${next.reason}`, endedAt: this.now() }, true);
        return { nodeId: node.id, error: NODE_ERROR.escalate };
      }
      if (next.kind === 'stopped') return failStopped();
      // 'rerun': re-run the node with the decision (F66).
      prior = next.prior;
      if (next.override !== undefined) {
        override = next.override;
        promptBase = overriddenPrompt(base, node, next.override);
      }
    }
  }

  /**
   * Walk the escalation chain from the node's next free layer (docs/02 §6, S5-2).
   * - `ai` layer: a one-shot supervisor decides. `guide` / `reassign` → `rerun`; `give_up` → the
   *   reason is merged into the packet and the walk continues with the next layer.
   * - `human` layer: the node parks as `waiting_human` until `answer()`; → `rerun` with the answer.
   * - Past the last layer (the human) or `maxEscalations`: the human is asked again (2026-01-01 — a
   *   quota is not a failure); only a chain without any human layer is `failed`.
   */
  private async escalate(runId: string, node: GraphNodeOf<'agent'>, packet: EscalationPacket, spawner: Spawner, takenNames: Set<string>, suffix: string, stoppedMeanwhile: () => boolean): Promise<
    | { kind: 'rerun'; prior: PriorAttempt; override?: EscalationDecision & { action: 'reassign' } }
    | { kind: 'failed'; reason: string }
    | { kind: 'stopped' }
  > {
    const run = this.runs.get(runId);
    if (run === undefined) return { kind: 'stopped' };
    const chain = run.chain;
    let reason = packet.reason;
    // Supervisors are opt-in per node (2026-12-25 user decision): a node that did not ask for one
    // skips every AI layer and goes straight to the human, whatever the chain holds.
    const supervised = node.args.supervisor.enabled;
    // 2026-01-01 (user): a quota is not a failure. Validation makes the chain's last layer the human;
    // past that layer — or past `maxEscalations` — every further escalation goes to that LAST HUMAN
    // layer again: the human is the final authority and can stop the run, and a node that asks
    // instead of guessing did the right thing (a queue item once died in its last node after two
    // answered rounds). Only a chain without any human layer still exhausts.
    const lastHuman = chain.layers.map((spec) => spec.kind).lastIndexOf('human');
    for (let layer = this.escalationCount(runId, node.id); ; layer++) {
      if (stoppedMeanwhile()) return { kind: 'stopped' };
      const index = lastHuman < 0 ? layer : Math.min(layer, lastHuman);
      const spec = chain.layers[index];
      if (spec === undefined) return { kind: 'failed', reason: `冒泡链耗尽：${reason}` };
      if (spec.kind === 'ai' && (!supervised || layer >= chain.maxEscalations)) continue;
      if (spec.kind === 'human') {
        this.recordEscalation(runId, node.id, { layer: index, at: this.now(), reason, packet: { ...packet, layer: index, reason } }, 'waiting_human');
        const wait = this.park(runId, node.id);
        let wake: WakeReason;
        try {
          wake = await wait.promise;
        } finally {
          if (this.parked.get(`${runId}:${node.id}`) === wait) {
            this.parked.delete(`${runId}:${node.id}`);
            this.clearAutoAnswerTimer(`${runId}:${node.id}`);
          }
        }
        if (wake === 'stopped' || stoppedMeanwhile()) return { kind: 'stopped' };
        return { kind: 'rerun', prior: { question: packet.question ?? '', reason: packet.reason, partial: packet.partialOutput ?? '', answer: wait.answer ?? '' } };
      }
      // AI layer: a supervisor reads the packet and decides. Model precedence: the node's own
      // supervisor.model > the chain layer's model > the session route (S5-2, per node).
      this.recordEscalation(runId, node.id, { layer: index, at: this.now(), reason, packet: { ...packet, layer: index, reason } }, 'escalated');
      const sessionId = this.runs.get(runId)?.sessionId ?? '';
      // One supervisor per escalation record: the record count (just appended) is a stable, persisted
      // serial, so a node that escalates again never collides with its earlier supervisor.
      const serial = this.runs.get(runId)?.nodes[node.id]?.escalations.length ?? 1;
      const decided = await supervisorDecide(spawner, {
        sessionId,
        // The label is what the user sees in the subagent menu: make the supervisor unmistakable.
        title: `🔍 监督者 · ${node.title.trim() || node.id}`,
        name: childName(`supervisor-${node.id}-${serial}`, suffix, takenNames),
        model: node.args.supervisor.model !== '' ? node.args.supervisor.model : spec.model,
        maxTokens: SUPERVISOR_MAX_TOKENS,
        maxSteps: SUPERVISOR_MAX_STEPS,
      }, spec, { ...packet, layer: index, reason }, node.args.supervisor.notes);
      takenNames.add(childName(`sup-${node.id}`, suffix, takenNames));
      if (stoppedMeanwhile()) return { kind: 'stopped' };
      const decision = decided.decision;
      this.recordDecision(runId, node.id, index, decision, decided.supervisorSessionId);
      if (decision.action === 'guide' || decision.action === 'reassign' || decision.action === 'answer') {
        // (The supervisor schema never yields `answer`; the arm keeps the type narrow.)
        const prior: PriorAttempt = { question: packet.question ?? '', reason: packet.reason, partial: packet.partialOutput ?? '', answer: decision.action === 'guide' ? `【上级指导】\n${decision.guidance}` : '' };
        return decision.action === 'reassign' ? { kind: 'rerun', prior, override: decision } : { kind: 'rerun', prior };
      }
      // give_up → bubble to the next layer with the supervisor's reason.
      reason = decision.reason;
    }
  }

  private escalationCount(runId: string, nodeId: NodeId): number {
    return this.runs.get(runId)?.nodes[nodeId]?.escalations.length ?? 0;
  }

  /** Append an escalation record and set the node status in one immediate write. */
  private recordEscalation(runId: string, nodeId: NodeId, record: EscalationRecord, status: 'escalated' | 'waiting_human'): void {
    const current = this.runs.get(runId)?.nodes[nodeId];
    if (current === undefined) return;
    this.mark(runId, nodeId, { status, escalations: [...current.escalations, record], error: undefined, lastTool: undefined }, true);
  }

  /** Write the supervisor's decision onto its escalation record. */
  private recordDecision(runId: string, nodeId: NodeId, layer: number, decision: EscalationDecision, supervisorSessionId: string | undefined): void {
    const current = this.runs.get(runId)?.nodes[nodeId];
    if (current === undefined) return;
    const escalations = current.escalations.map((record) => (record.layer === layer && record.decision === undefined ? { ...record, decision, ...(supervisorSessionId === undefined ? {} : { supervisorSessionId }) } : record));
    this.mark(runId, nodeId, { escalations }, true);
  }

  /** Register the node as parked and hand back the slot `answer()` resolves. */
  private park(runId: string, nodeId: NodeId): { promise: Promise<WakeReason>; answer: string | undefined } {
    const slot: { promise: Promise<WakeReason>; answer: string | undefined; resolve: (reason: WakeReason) => void } = { promise: Promise.resolve('stopped'), answer: undefined, resolve: () => undefined };
    slot.promise = new Promise<WakeReason>((done) => { slot.resolve = done; });
    this.parked.set(`${runId}:${nodeId}`, slot);
    this.armAutoAnswer(runId, nodeId);
    return slot;
  }

  /**
   * Human answer for a `waiting_human` node (the S6-1 dialog calls this through `runAnswer`): the
   * node is re-run with the answer (F66). The node goes back to `running` at once; the new child's
   * outcome settles it — or parks again if it asks a further question.
   */
  async answer(runId: string, nodeId: NodeId, text: string): Promise<RunnerAnswerResult> {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    const node = run.nodes[nodeId];
    const slot = this.parked.get(`${runId}:${nodeId}`);
    if (node === undefined || node.status !== 'waiting_human' || slot === undefined) {
      return { ok: false, code: 'NOT_WAITING', message: `node ${nodeId} is not waiting for a decision` };
    }
    if (text.trim() === '') return { ok: false, code: 'BAD_ANSWER', message: 'answer is empty' };
    this.settleAnswer(runId, nodeId, node, slot, text, 'human');
    return { ok: true };
  }

  /**
   * S11-4: the human pressed 「再等等」 — this escalation never auto-answers; the node keeps waiting
   * for a typed answer. The countdown is dropped from the record so the dialog stops showing it.
   */
  keepWaiting(runId: string, nodeId: NodeId): RunnerAnswerResult {
    const run = this.runs.get(runId);
    const node = run?.nodes[nodeId];
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (node === undefined || node.status !== 'waiting_human' || !this.parked.has(`${runId}:${nodeId}`)) {
      return { ok: false, code: 'NOT_WAITING', message: `node ${nodeId} is not waiting for a decision` };
    }
    this.clearAutoAnswerTimer(`${runId}:${nodeId}`);
    const escalations = node.escalations.map((record, index) => {
      if (index !== node.escalations.length - 1) return record;
      const next: EscalationRecord = { ...record, autoAnswerOff: true };
      delete next.autoAnswerAt;
      delete next.autoAnswerRemainingMs;
      return next;
    });
    this.mark(runId, nodeId, { escalations }, true);
    return { ok: true };
  }

  /** Write one answer (human or timeout) onto the node, wake the parked loop. */
  private settleAnswer(runId: string, nodeId: NodeId, node: NodeRun, slot: { answer: string | undefined; resolve: (reason: WakeReason) => void }, text: string, by: 'human' | 'timeout'): void {
    this.clearAutoAnswerTimer(`${runId}:${nodeId}`);
    const escalations = node.escalations.map((record, index) => {
      if (index !== node.escalations.length - 1) return record;
      const next: EscalationRecord = { ...record, decision: { action: 'answer', answer: text, by } };
      delete next.autoAnswerAt;
      delete next.autoAnswerRemainingMs;
      return next;
    });
    slot.answer = text;
    this.mark(runId, nodeId, { status: 'running', escalations, lastTool: undefined, error: undefined }, true);
    slot.resolve('answered');
  }

  /**
   * S11-4: arm the human layer's countdown for a node just parked. Only when the node's effective
   * wait is finite, the question carries a recommendation, this escalation was not switched off by
   * 「再等等」, and the node has not spent its `AUTO_ANSWER_CAP` auto-answers. After a pause the
   * time left (`autoAnswerRemainingMs`) is used instead of the full wait.
   */
  private armAutoAnswer(runId: string, nodeId: NodeId): void {
    const run = this.runs.get(runId);
    const state = run?.nodes[nodeId];
    if (run === undefined || state === undefined) return;
    const snapshotNode = run.graphSnapshot.nodes.find((node) => node.id === nodeId && node.op === 'agent');
    if (snapshotNode === undefined || snapshotNode.op !== 'agent') return;
    const minutes = effectiveAutoAnswerMinutes(snapshotNode, run.chain);
    if (minutes === null) return;
    const last = state.escalations[state.escalations.length - 1];
    if (last === undefined || last.decision !== undefined || last.autoAnswerOff === true) return;
    if ((last.packet?.recommend ?? '').trim() === '') return;
    const spent = state.escalations.filter((record) => record.decision !== undefined && record.decision.action === 'answer' && record.decision.by === 'timeout').length;
    if (spent >= AUTO_ANSWER_CAP) return;
    const remaining = last.autoAnswerRemainingMs ?? minutes * 60_000;
    const autoAnswerAt = this.now() + remaining;
    const escalations = state.escalations.map((record, index) => {
      if (index !== state.escalations.length - 1) return record;
      const next: EscalationRecord = { ...record, autoAnswerAt };
      delete next.autoAnswerRemainingMs;
      return next;
    });
    this.mark(runId, nodeId, { escalations }, true);
    const key = `${runId}:${nodeId}`;
    this.clearAutoAnswerTimer(key);
    this.autoAnswerTimers.set(key, this.setTimer(() => {
      this.autoAnswerTimers.delete(key);
      void this.autoAnswer(runId, nodeId);
    }, Math.max(0, remaining)));
  }

  /** S11-4: the countdown ran out — answer with the child's own recommendation, the same move as the 「按推荐继续」 button. */
  private autoAnswer(runId: string, nodeId: NodeId): void {
    const run = this.runs.get(runId);
    const node = run?.nodes[nodeId];
    const slot = this.parked.get(`${runId}:${nodeId}`);
    if (run === undefined || run.status !== 'running' || node === undefined || node.status !== 'waiting_human' || slot === undefined) return;
    const recommend = (node.escalations[node.escalations.length - 1]?.packet?.recommend ?? '').trim();
    if (recommend === '') return;
    this.settleAnswer(runId, nodeId, node, slot, recommend, 'timeout');
    const title = run.graphSnapshot.nodes.find((candidate) => candidate.id === nodeId)?.title.trim() || nodeId;
    this.runs.patch(runId, { worklog: [...(run.worklog ?? []), { at: this.now(), by: nodeId, byTitle: title, kind: 'decision', summary: `超时按推荐继续：${recommend.slice(0, 80)}` }] }, { immediate: true });
  }

  /** S11-4: stop a countdown where it stands; the time left goes onto the record for the re-park after `resume()`. */
  private freezeAutoAnswer(state: NodeRun): NodeRun {
    const escalations = state.escalations.map((record, index) => {
      if (index !== state.escalations.length - 1 || record.autoAnswerAt === undefined) return record;
      const next: EscalationRecord = { ...record, autoAnswerRemainingMs: Math.max(0, record.autoAnswerAt - this.now()) };
      delete next.autoAnswerAt;
      return next;
    });
    return { ...state, status: 'paused', escalations };
  }

  private clearAutoAnswerTimer(key: string): void {
    const timer = this.autoAnswerTimers.get(key);
    if (timer !== undefined) this.clearTimer(timer);
    this.autoAnswerTimers.delete(key);
  }

  private clearAutoAnswerTimers(runId: string): void {
    for (const key of [...this.autoAnswerTimers.keys()]) if (key.startsWith(`${runId}:`)) this.clearAutoAnswerTimer(key);
  }

  private clearAllAutoAnswerTimers(): void {
    for (const key of [...this.autoAnswerTimers.keys()]) this.clearAutoAnswerTimer(key);
  }

  /** Nodes parked for a human answer, keyed `${runId}:${nodeId}`. */
  private readonly parked = new Map<string, { promise: Promise<WakeReason>; answer: string | undefined; resolve: (reason: WakeReason) => void }>();
  /** S11-7: the earlier rounds (question + answer) of a node `retryFailed` is about to re-run; taken once by `execNode`. */
  private readonly retryPriors = new Map<string, PriorAttempt>();
  /** S11-4: live countdowns to answer with the recommendation, keyed `${runId}:${nodeId}`. */
  private readonly autoAnswerTimers = new Map<string, unknown>();
  /** Loop generation per run: `resume()` bumps it so the paused loop, which may still be unwinding, exits without touching the run (S6-3). */
  private readonly generations = new Map<string, number>();

  private cancelNode(runId: string, nodeId: NodeId): void {
    this.children.get(runId)?.get(nodeId)?.cancel();
  }
  /** Map a child's outcome onto the node record; resolves null on success. Budget outcomes never reach here (the loop escalates them). */
  private settleChild(runId: string, nodeId: NodeId, outcome: ChildOutcome): { nodeId: NodeId; error: string } | null {
    const endedAt = this.now();
    if (outcome.stopReason !== 'completed') {
      const detail = outcome.diagnostic ? `: ${outcome.diagnostic}` : '';
      this.mark(runId, nodeId, { status: 'failed', error: `${NODE_ERROR.child}${outcome.stopReason}${detail}`, endedAt, ...((outcome.text ?? '') !== '' ? { output: outcome.text } : {}) }, true);
      return { nodeId, error: `${NODE_ERROR.child}${outcome.stopReason}` };
    }
    // S8-4: the final text protocol. The runner routes escalations BEFORE settling; a malformed
    // block that still parsed as "escalate" is handled there too, so reaching here means done.
    const final = outcome.final ?? { outcome: 'done' as const, text: outcome.text ?? '', reason: '', attempted: '', partial: '', question: '' };
    if (final.outcome === 'escalate') {
      // Defensive: should have gone through the chain; treat as a failed escalation rather than lose it.
      this.mark(runId, nodeId, { status: 'failed', error: `${NODE_ERROR.escalate}: ${final.reason}`, output: final.text, endedAt }, true);
      return { nodeId, error: NODE_ERROR.escalate };
    }
    const bypass = this.bypassedAsks(runId, nodeId);
    // A block that could not be read is surfaced on the node (S8-4 decision 2): the work may be
    // fine, but the user must see the node tried to ask and failed to format it.
    const warnings = [bypass ? NODE_ERROR.bypassedAsk : '', final.malformed !== undefined ? `${NODE_ERROR.malformedEscalation}: ${final.malformed}` : ''].filter(Boolean).join('; ');
    this.mark(runId, nodeId, { status: 'done', output: final.text, ...(warnings !== '' ? { warning: warnings } : {}), endedAt }, true);
    return null;
  }

  /**
   * `@ask` audit (2026-12-27): the task named things the human must decide, and the node finished
   * without ever asking one of them. Reported as a warning, not a failure — the work may still be
   * fine — so the result panel shows 「该问没问」 and the user can judge.
   */
  private bypassedAsks(runId: string, nodeId: NodeId): boolean {
    const run = this.runs.get(runId);
    const node = run?.graphSnapshot.nodes.find((n) => n.id === nodeId);
    if (run === undefined || node === undefined || node.op !== 'agent') return false;
    const asks = parseAsks(node.args.task);
    if (asks.length === 0) return false;
    const asked = new Set<string>();
    for (const escalation of run.nodes[nodeId]?.escalations ?? []) {
      const q = (escalation.packet?.question ?? '').trim();
      if (q !== '') asked.add(q);
    }
    // An ask counts as honoured when some escalation's question carries its text (the child may add context).
    return asks.some((ask) => ask !== '' && ![...asked].some((q) => q.includes(ask) || ask.includes(q)));
  }

  private finish(runId: string, status: 'failed', error: string): void {
    const run = this.runs.get(runId);
    if (run === undefined) return;
    const nodes: Record<NodeId, NodeRun> = {};
    for (const id of Object.keys(run.nodes)) nodes[id as NodeId] = { ...(run.nodes[id as NodeId] as NodeRun), status: 'skipped' };
    this.runs.patch(runId, { status, error, endedAt: this.now(), nodes });
  }
}
