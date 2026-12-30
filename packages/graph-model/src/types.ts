/**
 * Public types of the graph model (docs/02 §3 is the authority).
 *
 * Node 24 strips these types natively: no `enum`, `namespace`, or parameter properties, and
 * relative imports carry the `.ts` extension so the tests can run the sources directly.
 */

/** Schema identifier written into every serialized graph. */
export const GRAPH_SCHEMA = 'ai-node.graph/1' as const;

/** Node operations available in the MVP. */
export type NodeOp = 'input' | 'agent' | 'output' | 'note';
export const NODE_OPS: readonly NodeOp[] = ['input', 'agent', 'output', 'note'] as const;

/** Visual category used for the card's colour bar and palette grouping. */
export type NodeGroup = 'source' | 'ai' | 'result' | 'aux';

export type NodeId = string;
export type EdgeId = string;

/** Per-node execution limits (D5: budget exhaustion is an escalation signal). */
export interface AgentBudget {
  maxSteps: number;
  maxTokens: number;
  timeoutMs: number;
}

/**
 * How THIS node is supervised when it escalates (docs/02 §6, S5-2). Per node, because what needs a
 * human differs per task: a requirements node should pass confirmations up, a code node may take
 * guidance. Both fields are optional overrides of the chain's AI layer.
 */
export interface SupervisorConfig {
  /**
   * Whether the chain's AI layers run for this node at all (2026-12-25 user decision: off by
   * default). Off → an escalation goes straight to the human, whatever the chain says.
   */
  enabled: boolean;
  /** Model id for the supervisor; '' inherits the chain layer's model, else the session route. */
  model: string;
  /** Extra instructions appended to the supervisor's built-in role ("what to watch out for"). */
  notes: string;
}

/** `agent`: one full tool-using subagent conversation. */
export interface AgentArgs {
  /** Persona; becomes the system-prompt lead. */
  role: string;
  /** Prompt template; `{{nX}}` / `{{nX.output}}` reference upstream outputs. */
  task: string;
  /** Model id; '' inherits the orchestrating session's model. */
  model: string;
  /** Agent preset id (toolset); '' inherits. Only the in-process spawn provider honours it. */
  preset: string;
  budget: AgentBudget;
  /** Declared read-only safe, so the runner may execute it in parallel with siblings. */
  parallelSafe: boolean;
  /**
   * Declared read-only (docs/01 D13, 2026-12-30): the node's prompt carries a no-writes requirement
   * — no file changes, no branches, no commits. For analysis / confirmation / review nodes, so a
   * capable agent does not do the downstream implementer's job. A prompt-level guard only.
   */
  readOnly: boolean;
  /**
   * Minutes the human layer waits before answering this node with its own `recommend` (S11-4, D14).
   * Absent = follow the chain; `null` = never (wait for the human forever); a number = override
   * (0 = at once). Only applies when the escalation carries a recommendation and the node has not
   * used up `AUTO_ANSWER_CAP` auto-answers.
   */
  autoAnswerMinutes?: number | null;
  /** Supervisor overrides for this node's escalation (model + notes). */
  supervisor: SupervisorConfig;
}

/** `input`: a value the user supplies before a run. */
export interface InputArgs {
  value: string;
  placeholder: string;
}

/** `output`: collects upstream outputs; '' template = concatenate in upstream order. */
export interface OutputArgs {
  template: string;
}

/** `note`: canvas annotation, never executes. */
export interface NoteArgs {
  text: string;
}

export interface NodeArgsMap {
  input: InputArgs;
  agent: AgentArgs;
  output: OutputArgs;
  note: NoteArgs;
}

export type NodeArgs = NodeArgsMap[NodeOp];
export type ArgsFor<Op extends NodeOp> = NodeArgsMap[Op];

interface NodeBase {
  id: NodeId;
  /** World coordinates in px. */
  pos: [number, number];
  /** User-editable; defaults to the catalog label. */
  title: string;
}

/**
 * Discriminated union: narrowing on `op` narrows `args`
 * (`if (node.op === 'agent') node.args.budget`). Construct through `addNode`; the one
 * controlled cast that builds a node from catalog defaults lives in `graph.ts`.
 */
export type GraphNode =
  | (NodeBase & { op: 'input'; args: InputArgs })
  | (NodeBase & { op: 'agent'; args: AgentArgs })
  | (NodeBase & { op: 'output'; args: OutputArgs })
  | (NodeBase & { op: 'note'; args: NoteArgs });

export type GraphNodeOf<Op extends NodeOp> = Extract<GraphNode, { op: Op }>;

/** Which card border a wire is attached to. */
export type PortSide = 'left' | 'right' | 'top' | 'bottom';

/**
 * Where a wire meets a card border (S8-1): `t` is the position along that side as a fraction
 * 0..1 from the side's start (left/top edges start at the card's top-left corner), so the point
 * stays on the border whatever the card's height. Relative on purpose: zoom- and layout-independent.
 */
export interface PortAnchor {
  side: PortSide;
  t: number;
}

/** Directed edge. Every node has one input socket and one output socket; fan-in/out is by edges. */
export interface GraphEdge {
  id: EdgeId;
  from: NodeId;
  to: NodeId;
  /** Optional fixed attachment points (S8-1, user-dragged). Absent → computed as the nearest edge. */
  fromPort?: PortAnchor;
  toPort?: PortAnchor;
}

export type EscalationLayer = { kind: 'ai'; model: string; role: string } | { kind: 'human' };

export interface EscalationChain {
  maxEscalations: number;
  layers: EscalationLayer[];
  /**
   * Minutes the human layer waits before answering with the child's `recommend` (S11-4, docs/01 D14).
   * Absent / `null` = wait for the human forever; `0` = answer at once (unattended). Per node,
   * `AgentArgs.autoAnswerMinutes` overrides it.
   */
  autoAnswerMinutes?: number | null;
}

/** What an escalation layer decides (docs/02 §3, §6). `answer` is the human layer's only move. */
export type EscalationDecision =
  | { action: 'guide'; guidance: string }
  | { action: 'reassign'; model?: string; role?: string; task?: string }
  | { action: 'answer'; answer: string; by?: 'human' | 'timeout' }
  | { action: 'give_up'; reason: string };

/**
 * Auto-answers one node may spend per run (S11-4): past it the human layer waits for the human
 * again, so a node that keeps asking never burns its budget on a loop of self-approved re-runs.
 */
export const AUTO_ANSWER_CAP = 3;

/**
 * The wait that applies to a node's human-layer escalation (S11-4): the node's own override, else
 * the chain's; `null` = wait for the human forever.
 */
export function effectiveAutoAnswerMinutes(node: Pick<GraphNodeOf<'agent'>, 'args'>, chain: Pick<EscalationChain, 'autoAnswerMinutes'>): number | null {
  const own = node.args.autoAnswerMinutes;
  if (own === null) return null;
  if (own !== undefined) return own;
  return chain.autoAnswerMinutes ?? null;
}

/** Built-in default supervisor persona (docs/02 §6); a chain layer's `role` adds to it, never replaces it. */
export const DEFAULT_SUPERVISOR_ROLE = '你是一名 AI 工作流的监督者。你只拿到下属的上报包，看不到完整对话。你的职责是给出可立即执行的下一步；信息不足时选择 give_up。';

/** The deployment-default chain (docs/01 D4): straight to the human. AI layers are opt-in per node (`SupervisorConfig.enabled`). */
export const DEFAULT_CHAIN: EscalationChain = {
  maxEscalations: 3,
  layers: [
    { kind: 'ai', model: '', role: DEFAULT_SUPERVISOR_ROLE },
    { kind: 'human' },
  ],
};

export interface Graph {
  schema: typeof GRAPH_SCHEMA;
  id: string;
  name: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  createdAt: number;
  updatedAt: number;
  /** This graph's escalation chain override (docs/01 D4, S6-2); absent → the deployment default. */
  chain?: EscalationChain;
}

/** Everything wrong with an escalation chain, as user-readable lines (empty = valid). */
export function validateChain(chain: EscalationChain): string[] {
  const problems: string[] = [];
  if (!Array.isArray(chain.layers) || chain.layers.length === 0) problems.push('至少需要一层');
  if (!Number.isInteger(chain.maxEscalations) || chain.maxEscalations < 1) problems.push('最大冒泡次数必须是不小于 1 的整数');
  if (chain.autoAnswerMinutes !== undefined && chain.autoAnswerMinutes !== null && (!Number.isInteger(chain.autoAnswerMinutes) || chain.autoAnswerMinutes < 0)) {
    problems.push('自动答复的等待分钟数必须是不小于 0 的整数（留空 = 不限时）');
  }
  chain.layers.forEach((layer, index) => {
    if (layer.kind === 'ai' && layer.role.trim() === '') problems.push(`第 ${index + 1} 层（AI）没有填写角色`);
    if (layer.kind !== 'ai' && layer.kind !== 'human') problems.push(`第 ${index + 1} 层类型未知：${String((layer as { kind: unknown }).kind)}`);
  });
  // A chain that ends anywhere but a human leaves the last escalation with nowhere to go.
  const last = chain.layers[chain.layers.length - 1];
  if (last !== undefined && last.kind !== 'human') problems.push('最后一层必须是「人」：否则最后一个上报无处可去');
  return problems;
}

export type GraphErrorCode =
  | 'SELF_LOOP'
  | 'NODE_NOT_FOUND'
  | 'BAD_TYPE'
  | 'DUPLICATE'
  | 'CYCLE'
  | 'BAD_SCHEMA'
  | 'BAD_GRAPH';

export class GraphError extends Error {
  readonly code: GraphErrorCode;
  constructor(code: GraphErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'GraphError';
    this.code = code;
  }
}

export type Result<T, E = GraphError> = { ok: true; value: T } | { ok: false; error: E };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
