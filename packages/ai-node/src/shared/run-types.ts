/**
 * Run records (docs/02 §3). A Run binds a graph snapshot to the orchestrating session that
 * executes it; node states are plain JSON so they persist in a storage domain and cross the wire.
 */
import type { EscalationChain, EscalationDecision, Graph, NodeId, GraphNode } from '../../../graph-model/src/index.ts';
import { DEFAULT_CHAIN as GRAPH_MODEL_DEFAULT_CHAIN } from '../../../graph-model/src/index.ts';

export type { EscalationDecision };

/** Kept as an alias for Host callers; the definition lives in graph-model (S6-2). */
export const DEFAULT_CHAIN: EscalationChain = GRAPH_MODEL_DEFAULT_CHAIN;

export type NodeStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'escalated'
  | 'waiting_human'
  | 'paused'
  | 'failed'
  | 'skipped';

export type RunStatus = 'running' | 'paused' | 'done' | 'stopped' | 'failed';

export interface EscalationRecord {
  layer: number;
  at: number;
  reason: string;
  /** Supervisor decision for this layer, once made. */
  decision?: EscalationDecision;
  /** Structured packet handed to the supervisor (bounded; see docs/02 §6). */
  packet?: EscalationPacket;
  /** The supervisor child that decided this AI layer (S5-2); openable for audit. */
  supervisorSessionId?: string;
  /** Child replaced by a `reassign` decision; kept for navigation history. */
  previousChildSessionId?: string;
  /**
   * S11-4: when the human layer will answer with the child's `recommend` if nobody does first
   * (epoch ms). Set while the node is parked and the run is live; the dialog counts down to it.
   */
  autoAnswerAt?: number;
  /** S11-4: time left when the run was paused; the re-park after `resume()` counts down from here. */
  autoAnswerRemainingMs?: number;
  /** S11-4: the human pressed 「再等等」 for this escalation — never auto-answer it. */
  autoAnswerOff?: true;
}

export interface EscalationPacket {
  runId: string;
  nodeId: NodeId;
  nodeTitle: string;
  role: string;
  task: string;
  upstream: { nodeId: NodeId; title: string; output: string }[];
  attempted: string;
  reason: string;
  /** The concrete question the child needs answered (human layer dialog body; F64). */
  question?: string;
  /**
   * The child's recommended way forward, written as the answer the human sends to accept it
   * (2026-12-29 user request: almost every decision is "go with the recommendation", so the
   * decision dialog offers a one-click 「按推荐继续」). Absent when the child gave none.
   */
  recommend?: string;
  partialOutput?: string;
  /** 2026-12-31: the block was not readable as JSON — its raw text, so the human can still read the question. */
  malformed?: string;
  layer: number;
}

export interface BudgetUsage {
  steps: number;
  tokens?: number;
  elapsedMs: number;
}

export interface NodeRun {
  status: NodeStatus;
  childSessionId?: string;
  output?: string;
  startedAt?: number;
  endedAt?: number;
  steps: number;
  /**
   * How many children this node has been given so far (persisted). Part of the child name so a
   * re-run after a resume, an answer, or a retry never collides with the earlier child still in the
   * parent's catalog (`DUPLICATE_AGENT_NAME`, 2026-12-27 incident).
   */
  attempts?: number;
  /** Last tool the child called (card summary). */
  lastTool?: string;
  tokenUsage?: number;
  budgetUsage?: BudgetUsage;
  escalations: EscalationRecord[];
  error?: string;
  warning?: string;
  /**
   * S8-5: the node ran with a definition that differs from the run's start snapshot (the user edited
   * and saved it while the run was going); `nodeSnapshot` is what it actually ran with, so the
   * record stays reproducible. Undefined when the start definition was used.
   */
  edited?: boolean;
  nodeSnapshot?: GraphNode;
}

export interface Run {
  id: string;
  graphId: string;
  graphName: string;
  /** Deep copy taken when the run starts; later graph edits do not affect it. */
  graphSnapshot: Graph;
  /** Orchestrating session (the subagent tree root). */
  sessionId: string;
  status: RunStatus;
  inputs: Record<NodeId, string>;
  nodes: Record<NodeId, NodeRun>;
  chain: EscalationChain;
  /**
   * Run-level shared work log (S8-2): every node appends what it did (tests run, branches, edits,
   * decisions) through the `worklog` tool, and every later node reads it before starting, so work is
   * not repeated. Not enforced — a node may still redo something, but it has to see it first.
   */
  worklog?: WorkEntry[];
  startedAt: number;
  endedAt?: number;
  error?: string;
  /**
   * S11-3: who paused a `paused` run. `system` = the plugin unloaded or the process died under it
   * (the requirement queues resume such runs by themselves); `user` = the human pressed pause.
   */
  pausedBy?: 'user' | 'system';
  /**
   * S11-1: the requirement queue and item this run was started for; absent for a run the human
    * started by hand. The scheduler finds "its" run again after a reload by this (S11-3).
    */
  origin?: { queueId: string; itemId: string };
  /**
    * S11-5: the「# 批量上下文」block of a run started by a requirement queue (which requirement it
    * is, how the earlier ones ended, the previous one's summary). Frozen at start so a re-run after
    * a pause, an answer or a reload carries the same context.
    */
  context?: string;
}

export type WorkKind = 'test' | 'build' | 'branch' | 'edit' | 'decision' | 'note';

export const WORK_KINDS: readonly WorkKind[] = ['test', 'build', 'branch', 'edit', 'decision', 'note'];

export interface WorkEntry {
  /** Run clock (ms) when the entry was recorded. */
  at: number;
  /** Node that recorded it. */
  by: NodeId;
  /** That node's title at run time (so the panel does not need the snapshot). */
  byTitle: string;
  kind: WorkKind;
  /** One line, what was done (e.g. `cargo test — 42 passed`). */
  summary: string;
  /** Optional longer detail (full command output, decision rationale); kept out of prompts. */
  detail?: string;
}

export interface RunSummary {
  id: string;
  graphId: string;
  graphName: string;
  sessionId: string;
  status: RunStatus;
  startedAt: number;
  endedAt?: number;
  /** `${done}/${total}` over executable nodes, for lists. */
  progress: string;
}

export function newRunId(random: () => string = defaultRandom): string {
  return `r_${random()}`;
}

function defaultRandom(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

export function summarizeRun(run: Run): RunSummary {
  const executable = run.graphSnapshot.nodes.filter((node) => node.op !== 'note');
  const done = executable.filter((node) => run.nodes[node.id]?.status === 'done').length;
  return {
    id: run.id,
    graphId: run.graphId,
    graphName: run.graphName,
    sessionId: run.sessionId,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    progress: `${done}/${executable.length}`,
  };
}

/** Initial node states for a graph: every executable node pending, notes omitted. */
export function initialNodes(graph: Graph): Record<NodeId, NodeRun> {
  const nodes: Record<NodeId, NodeRun> = {};
  for (const node of graph.nodes) {
    if (node.op === 'note') continue;
    nodes[node.id] = { status: 'pending', steps: 0, escalations: [] };
  }
  return nodes;
}
