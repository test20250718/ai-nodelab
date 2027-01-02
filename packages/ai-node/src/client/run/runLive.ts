/**
 * runLive.ts — pure derivations over a Run record for the canvas and the status bar (docs/01 §4.2,
 * §4.4). No React, no Host: unit-tested under Node.
 */
import type { GraphNode, NodeId } from '../../../../graph-model/src/index.ts';
import type { NodeRun, Run, RunSummary } from '../../shared/run-types.ts';

/** Visual state of a node card while a run is attached (docs/01 §4.2 table). */
export type CardRunState = 'pending' | 'running' | 'done' | 'escalated' | 'waiting' | 'paused' | 'failed' | 'skipped';

export interface CardBadge {
  kind: 'escalated' | 'waiting' | 'paused' | 'failed' | 'skipped';
  /** Escalation layer reached (1-based) for `escalated`. */
  layer?: number;
}

/** How long a node has been running / did run, from the run record (catalog timing refines it). */
export function nodeElapsedMs(node: NodeRun | undefined, now: number, running: boolean): number | undefined {
  if (node === undefined || node.startedAt === undefined) return undefined;
  const end = running || node.endedAt === undefined ? now : node.endedAt;
  return Math.max(0, end - node.startedAt);
}

/** `mm:ss` (or `h:mm:ss`) for a duration; negative/NaN → `'0:00'`. */
export function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  const total = Math.floor(Math.max(0, ms) / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** `12.3K` / `1.2M` token count, or `undefined` when unknown. */
export function formatTokens(tokens: number | undefined): string | undefined {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens < 0) return undefined;
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 100_000 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

export function cardRunState(node: GraphNode, run: Run | null): CardRunState | null {
  if (run === null) return null;
  const state = run.nodes[node.id];
  if (state === undefined) return null;
  switch (state.status) {
    case 'running': return 'running';
    case 'done': return 'done';
    case 'escalated': return 'escalated';
    case 'waiting_human': return 'waiting';
    case 'paused': return 'paused';
    case 'failed': return 'failed';
    case 'skipped': return 'skipped';
    default: return 'pending';
  }
}

export function cardBadge(node: GraphNode, run: Run | null): CardBadge | null {
  const state = run === null ? undefined : run.nodes[node.id];
  if (state === undefined) return null;
  switch (state.status) {
    case 'escalated': return { kind: 'escalated', layer: Math.max(1, state.escalations.length) };
    case 'waiting_human': return { kind: 'waiting' };
    case 'paused': return { kind: 'paused' };
    case 'failed': return { kind: 'failed' };
    case 'skipped': return { kind: 'skipped' };
    default: return null;
  }
}

/** Summary rows while running: tool, steps, duration, tokens — missing facts are omitted. `thinking` localises the placeholder. */
export function runningRows(node: GraphNode, state: NodeRun | undefined, live: { elapsedMs?: number; tokens?: number } | undefined, thinking = '…'): string[] {
  if (state === undefined) return [];
  const rows: string[] = [];
  rows.push(state.lastTool ?? thinking);
  const parts: string[] = [];
  if (node.op === 'agent' && state.steps > 0) parts.push(node.args.budget.maxSteps > 0 ? `${state.steps}/${node.args.budget.maxSteps}` : `${state.steps}`);
  const duration = formatDuration(live?.elapsedMs);
  if (duration !== undefined) parts.push(duration);
  const tokens = formatTokens(live?.tokens);
  if (tokens !== undefined) parts.push(tokens);
  if (parts.length > 0) rows.push(parts.join(' · '));
  return rows;
}

/** Design-time status on the right of the bar while a run is attached (docs/01 §4.4). */
export interface RunProgress {
  status: Run['status'];
  done: number;
  total: number;
  waiting: number;
  escalated: number;
  failed: number;
  /** First node error/warning text, if any. */
  problem?: { nodeId: NodeId; text: string };
}

export function runProgress(run: Run): RunProgress {
  let done = 0;
  let total = 0;
  let waiting = 0;
  let escalated = 0;
  let failed = 0;
  let problem: RunProgress['problem'];
  for (const node of run.graphSnapshot.nodes) {
    if (node.op === 'note') continue;
    total += 1;
    const state = run.nodes[node.id];
    if (state === undefined) continue;
    if (state.status === 'done') done += 1;
    else if (state.status === 'waiting_human') waiting += 1;
    else if (state.status === 'escalated') escalated += 1;
    else if (state.status === 'failed') {
      failed += 1;
      problem ??= state.error === undefined ? undefined : { nodeId: node.id, text: state.error };
    }
    if (problem === undefined && state.status === 'done' && state.warning !== undefined) problem = { nodeId: node.id, text: state.warning };
  }
  return { status: run.status, done, total, waiting, escalated, failed, ...(problem === undefined ? {} : { problem }) };
}

/** Nodes whose results the result panel lists, in graph order (executable nodes only). */
export function resultNodes(run: Run): GraphNode[] {
  return run.graphSnapshot.nodes.filter((node) => node.op !== 'note');
}

/** Structural guard for a Run coming off the wire (a malformed `data` must never crash the view). */
export function isRun(value: unknown): value is Run {
  if (value === null || typeof value !== 'object') return false;
  const run = value as Partial<Run>;
  return typeof run.id === 'string' && typeof run.graphId === 'string' && typeof run.status === 'string'
    && run.nodes !== null && typeof run.nodes === 'object';
}

/** Structural guard for a run summary (`runListBySession` rows). */
export function isRunSummary(value: unknown): value is RunSummary {
  if (value === null || typeof value !== 'object') return false;
  const run = value as Partial<RunSummary>;
  return typeof run.id === 'string' && typeof run.status === 'string' && typeof run.startedAt === 'number';
}

/** The most recent run worth showing for a session when its view opens: a live one, else the last finished. */
export function pickRun<T extends { status: Run['status']; startedAt: number }>(runs: readonly T[]): T | undefined {
  if (runs.length === 0) return undefined;
  const live = runs.find((run) => run.status === 'running' || run.status === 'paused');
  if (live !== undefined) return live;
  return [...runs].sort((a, b) => b.startedAt - a.startedAt)[0];
}

// ---- live child facts from the Client session list (docs/03 F18) --------------------------

export interface TokenUsageLike {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface TimingLike {
  settledMs: number;
  active?: { since: number; through: number };
}

/** The slice of `ctx.sessions.list.getSnapshot()` we read (dsh-api-session-controller/src/client/sessions/manager.ts). */
export interface SessionListSnapshotLike {
  byId?: Record<string, { running?: boolean }>;
  projectionsBySession: Record<string, { values?: { subagentCatalog?: readonly { id: string; mode?: string }[]; tokenUsage?: TokenUsageLike; subagentTiming?: TimingLike } }>;
}

export interface ChildLive {
  /** True while the child session is in a running turn. */
  running: boolean;
  tokens?: number;
  /** Active-turn duration in ms, following the subagent header's rule. */
  elapsedMs?: number;
}

/** Sum of the four disjoint provider-usage buckets (SubagentHeaderLineage tokenTotal). */
export function tokenTotal(usage: TokenUsageLike | undefined): number | undefined {
  return usage === undefined ? undefined : usage.uncachedInputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

/** Exact active-turn duration (SubagentHeaderLineage activityDuration). */
export function activityDuration(timing: TimingLike | undefined, running: boolean, now: number): number | undefined {
  if (timing === undefined) return undefined;
  if (timing.active === undefined) return timing.settledMs;
  const end = running ? now : timing.active.through;
  return timing.settledMs + Math.max(0, end - timing.active.since);
}

/** Live facts for every child of a run keyed by node id, derived from one store snapshot. */
export function childLiveFrom(snapshot: SessionListSnapshotLike, sessionId: string, nodes: Readonly<Record<NodeId, NodeRun>>, now: number): Record<NodeId, ChildLive> {
  const out: Record<NodeId, ChildLive> = {};
  const parent = snapshot.projectionsBySession[sessionId];
  const catalog = new Set((parent?.values?.subagentCatalog ?? []).map((entry) => entry.id));
  for (const [nodeId, state] of Object.entries(nodes)) {
    const childId = state.childSessionId;
    if (childId === undefined || !catalog.has(childId)) continue;
    const running = snapshot.byId?.[childId]?.running === true || state.status === 'running';
    const values = snapshot.projectionsBySession[childId]?.values;
    const tokens = tokenTotal(values?.tokenUsage);
    const elapsedMs = activityDuration(values?.subagentTiming, running, now);
    out[nodeId as NodeId] = { running, ...(tokens === undefined ? {} : { tokens }), ...(elapsedMs === undefined ? {} : { elapsedMs }) };
  }
  return out;
}

/** Text of an error/unknown for messages. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Decode one `watchRun` stream frame. Stream items travel UNWRAPPED (docs/02 §8, F47 — the gateway
 * `{ ok, value }` envelope is for unary `call` only): the Host yields a bare `Run`, and a failure
 * is `{ ok: false, error }`. Returns the run, a failure message, or `null` for an unexpected shape.
 */
export function decodeRunFrame(frame: unknown): { run: Run } | { failure: string } | null {
  if (frame === null || typeof frame !== 'object') return null;
  if (isRun(frame)) return { run: frame };
  const reply = frame as { ok?: unknown; data?: { run?: unknown }; error?: unknown; message?: unknown };
  if (reply.ok === false) return { failure: describeError(reply.error ?? reply.message) };
  if (reply.ok !== true) return null;
  return isRun(reply.data?.run) ? { run: reply.data.run } : null;
}

/** Edge style for a run: `flow` while the target consumes a finished source, `done` once delivered. */
export function edgeRunClass(from: NodeId, to: NodeId, runNodes: Readonly<Record<string, { status: string }>> | undefined): '' | 'done' | 'flow' {
  if (runNodes === undefined) return '';
  const source = runNodes[from]?.status;
  const target = runNodes[to]?.status;
  if (source === 'done' && target === 'running') return 'flow';
  if (source === 'done' && (target === 'done' || target === 'failed' || target === 'skipped')) return 'done';
  return '';
}
