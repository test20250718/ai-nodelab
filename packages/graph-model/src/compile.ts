/**
 * Compilation: topological order, template resolution, prompt assembly, execution plan,
 * output rendering, and the structured-output contract every `agent` node submits to.
 * Pure functions over `Graph`; the runner (Host) consumes `buildPlan` / `buildPrompt`.
 */
import type { EscalationDecision, Graph, GraphNodeOf, NodeId, Result } from './types.ts';
import { GraphError, err, ok } from './types.ts';
import { compareIds, upstreamNodes } from './graph.ts';

export type ExecutableOp = 'input' | 'agent' | 'output';

/**
 * `{{nX}}` or `{{nX.output}}`, whitespace inside the braces allowed.
 */
const TEMPLATE_REF_SOURCE = '\\{\\{\\s*(n\\d+)\\s*(?:\\.output)?\\s*\\}\\}';
const TEMPLATE_REF_RE = new RegExp(TEMPLATE_REF_SOURCE, 'g');

/**
 * `{{me}}` (aliases: `{{产出}}`, `{{output}}`) — the node's OWN final output as a named object
 * (2026-12-27 user request). A schema child's turn ends when it submits, so this is not a
 * runtime value: it is a word for "what you submit through structured_output this turn", so the
 * task can describe the shape of the output instead of saying "你的产出" and hoping. Replaced
 * with `SELF_OUTPUT_PHRASE` before `{{nX}}` resolution; never counts as a node reference.
 */
const SELF_REF_RE = /\{\{\s*(me|产出|output)\s*\}\}/g;
export const SELF_OUTPUT_PHRASE = '你本轮通过 structured_output 提交的正式产出（text 字段）';
export const SELF_REF_NAMES = ['{{me}}', '{{产出}}', '{{output}}'] as const;

/** Does the text use the self-reference anywhere? */
export function usesSelfRef(text: string): boolean {
  SELF_REF_RE.lastIndex = 0;
  return SELF_REF_RE.test(text);
}

/** Replace `{{me}}`-style references with the named phrase. */
export function resolveSelfRef(text: string): string {
  return text.replace(SELF_REF_RE, SELF_OUTPUT_PHRASE);
}

/** Every node id a template references, in order of appearance, deduplicated. */
export function collectRefs(text: string): NodeId[] {
  const refs = new Set<NodeId>();
  for (const match of resolveSelfRef(text).matchAll(TEMPLATE_REF_RE)) refs.add(match[1] as NodeId);
  return [...refs];
}

function executable(graph: Graph): GraphNodeOf<ExecutableOp>[] {
  return graph.nodes.filter((node): node is GraphNodeOf<ExecutableOp> => node.op !== 'note');
}

/**
 * Kahn's algorithm over executable nodes (notes are skipped). The ready set is kept sorted by
 * node id (numeric-aware) so the order is stable and matches creation order. Cycle → `CYCLE`.
 */
export function topoOrder(graph: Graph): Result<NodeId[]> {
  const nodes = executable(graph);
  const indegree = new Map<NodeId, number>();
  const outgoing = new Map<NodeId, NodeId[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (!indegree.has(edge.to) || !outgoing.has(edge.from)) continue;
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }
  const ready = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id).sort(compareIds);
  const order: NodeId[] = [];
  while (ready.length > 0) {
    const id = ready.shift() as NodeId;
    order.push(id);
    for (const to of outgoing.get(id) ?? []) {
      const left = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, left);
      if (left === 0) ready.push(to);
    }
    ready.sort(compareIds);
  }
  if (order.length !== nodes.length) return err(new GraphError('CYCLE', '图里有环'));
  return ok(order);
}

/**
 * Replace `{{nX}}` / `{{nX.output}}` with `outputs[nX]`. Unknown references are kept verbatim
 * and listed in `missing` so the caller can decide (validation already rejects them).
 */
export function resolveTemplate(text: string, outputs: Readonly<Record<NodeId, string>>): { text: string; missing: NodeId[] } {
  const missing = new Set<NodeId>();
  const resolved = resolveSelfRef(text).replace(TEMPLATE_REF_RE, (_match, id: NodeId) => {
    const value = outputs[id];
    if (value === undefined) {
      missing.add(id);
      return _match;
    }
    return value;
  });
  return { text: resolved, missing: [...missing] };
}

export interface PromptUpstream {
  nodeId: NodeId;
  title: string;
  output: string;
}

export interface PromptContext {
  upstream: readonly PromptUpstream[];
  /** Optional extra instruction block appended to the user message (S5: escalation guidance). */
  chainHint?: string;
}

export interface Prompt {
  system: string;
  user: string;
}

/** Upper bound on each upstream output embedded in a prompt; longer outputs keep head and tail. */
export const PROMPT_OUTPUT_LIMIT = 12_000;

/** Clamp a text to `limit` code points, keeping head and tail with an ellipsis marker. */
export function clampText(text: string, limit: number = PROMPT_OUTPUT_LIMIT): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const head = Math.ceil(limit * 0.7);
  const tail = limit - head;
  return `${chars.slice(0, head).join('')}\n…（已截断 ${chars.length - limit} 字）…\n${chars.slice(chars.length - tail).join('')}`;
}

export const DEFAULT_ROLE = '你是一个专注于完成所指派任务的 AI 代理。';

export const OUTPUT_REQUIREMENT = [
  '# 产出要求',
  '完成后通过结构化产出提交结果：outcome 为 done 并在 text 写入你的产出。**structured_output 是你本轮的最后一步，必须调用**——用 worklog 记录不替代它，不调用则本轮没有正式结果。',
  `若任务里出现「${SELF_OUTPUT_PHRASE}」或 {{me}}，它指的就是这个 text：按任务对它描述的形状、范围、格式来写，不要额外输出探索过程。`,
  '若确实无法完成（缺信息、缺权限、反复失败、超出能力范围），outcome 为 escalate 并如实填写 reason / attempted / partial，不要编造结果。',
  '若任务要求先与人确认（需求确认、方案选择、需要对方拍板，或任务里有 @ask 标记的事项），outcome 为 escalate，在 question 里写清要请对方确认的内容与可选项，然后结束本轮；对方的答复会作为新消息发给你，届时再继续。',
  '不要用 ask_user_question、send_message 或 wait_agent 去等人：子会话里人工交互不可用，等待不会得到回应。',
].join('\n');

/** Added to the prompt of a `parallelSafe` node (docs/01 D7): it shares the workspace with running siblings. */
export const PARALLEL_SAFE_REQUIREMENT = '你与同一波次的其它节点并行运行，共享同一个工作目录：只读取文件，不要创建、修改或删除任何文件。';

/**
 * `@ask <question>` in a task (2026-12-27 user request): an explicit, nameable "ask the human"
 * directive the author can put in a node's task — the counterpart of `{{nX}}` for control instead
 * of data. One per line; runs to the end of the line; Chinese or ASCII colon optional.
 */
const ASK_RE = /@ask[ \t]*[：:]?[ \t]*([^\n]*)/g;

/** Every `@ask` question in a task text, trimmed, in order; empty ones are kept as '' so validation can flag them. */
export function parseAsks(task: string): string[] {
  return [...task.matchAll(ASK_RE)].map((match) => (match[1] ?? '').trim());
}

/** The prompt block that turns the task's `@ask` lines into an explicit checklist the child must satisfy. */
export function asksRequirement(asks: readonly string[]): string {
  if (asks.length === 0) return '';
  const lines = ['# 必须先问人的事项', '任务里用 @ask 标出了下面这些必须由人拍板的事项。到达对应步骤时，**不要自行决定**：以 outcome 为 escalate 提交，question 原样写该项（可补上必要的上下文与可选项），然后结束本轮；人的答复会作为新消息发给你，届时再继续。'];
  asks.forEach((ask, index) => lines.push(`${index + 1}. ${ask}`));
  return lines.join('\n');
}

/** Build the system/user prompt for an `agent` node exactly in the docs/02 §4 layout. */
export function buildPrompt(node: GraphNodeOf<'agent'>, ctx: PromptContext): Prompt {
  const outputs: Record<NodeId, string> = {};
  for (const item of ctx.upstream) outputs[item.nodeId] = item.output;
  const task = resolveTemplate(node.args.task, outputs).text;
  const sections = [`# 任务\n${task}`];
  if (ctx.upstream.length > 0) {
    const block = ['# 上游输入'];
    for (const item of [...ctx.upstream].sort((a, b) => compareIds(a.nodeId, b.nodeId))) {
      block.push(`## ${item.title}`, clampText(item.output));
    }
    sections.push(block.join('\n'));
  }
  sections.push(OUTPUT_REQUIREMENT);
  const asks = asksRequirement(parseAsks(task));
  if (asks !== '') sections.push(asks);
  if (node.args.parallelSafe) sections.push(PARALLEL_SAFE_REQUIREMENT);
  if (ctx.chainHint && ctx.chainHint.trim()) sections.push(ctx.chainHint.trim());
  return { system: resolveSelfRef(node.args.role.trim()) || DEFAULT_ROLE, user: sections.join('\n\n') };
}

export interface PlanNode {
  nodeId: NodeId;
  op: ExecutableOp;
  wave: number;
  /** Executable upstream ids (notes excluded), sorted. */
  upstream: NodeId[];
}

export interface ExecutionPlan {
  /** Stable topological order. */
  order: PlanNode[];
  /** `waves[w]` holds nodes whose wave is w; same-wave nodes are mutually independent. */
  waves: PlanNode[][];
}

/** Wave = max(wave of executable upstream) + 1, 0 when none. Throws `CYCLE` on a cyclic graph. */
export function buildPlan(graph: Graph): ExecutionPlan {
  const sorted = topoOrder(graph);
  if (!sorted.ok) throw sorted.error;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const planNode = new Map<NodeId, PlanNode>();
  const order: PlanNode[] = [];
  for (const id of sorted.value) {
    const node = byId.get(id) as GraphNodeOf<ExecutableOp>;
    const upstream = upstreamNodes(graph, id)
      .filter((up) => up.op !== 'note')
      .map((up) => up.id)
      .sort(compareIds);
    const wave = upstream.length === 0 ? 0 : Math.max(...upstream.map((up) => planNode.get(up)?.wave ?? 0)) + 1;
    const entry: PlanNode = { nodeId: id, op: node.op, wave, upstream };
    planNode.set(id, entry);
    order.push(entry);
  }
  const waves: PlanNode[][] = [];
  for (const entry of order) (waves[entry.wave] ??= []).push(entry);
  return { order, waves };
}

export interface RenderedOutput {
  text: string;
  missing: NodeId[];
}

/** Render an `output` node: its template, or upstream outputs concatenated in upstream order. */
export function renderOutput(graph: Graph, node: GraphNodeOf<'output'>, outputs: Readonly<Record<NodeId, string>>): RenderedOutput {
  const template = node.args.template.trim();
  if (template) return resolveTemplate(template, outputs);
  const upstream = upstreamNodes(graph, node.id).sort((a, b) => compareIds(a.id, b.id));
  const missing: NodeId[] = [];
  const parts: string[] = [];
  for (const up of upstream) {
    const value = outputs[up.id];
    if (value === undefined) missing.push(up.id);
    parts.push(`## ${up.title}\n${value ?? ''}`);
  }
  return { text: parts.join('\n\n'), missing };
}

/**
 * Structured-output contract every agent node submits through the runtime-provided
 * `structured_output` tool (docs/02 §5, docs/03 F35). `enum` support is confirmed at S4-1;
 * drop it if `assertObjectJsonSchema` rejects it.
 */
export const NODE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['done', 'escalate'] },
    text: { type: 'string' },
    reason: { type: 'string' },
    attempted: { type: 'string' },
    partial: { type: 'string' },
    question: { type: 'string' },
  },
  required: ['outcome'],
} as const;

export interface NodeOutput {
  outcome: 'done' | 'escalate';
  text: string;
  reason: string;
  attempted: string;
  partial: string;
  /** When the child needs a human (or supervisor) decision: the concrete question (F64). */
  question: string;
}

export const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['guide', 'reassign', 'give_up'] },
    guidance: { type: 'string' },
    model: { type: 'string' },
    role: { type: 'string' },
    task: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['action'],
} as const;

/** Defensive read of a supervisor's `structured_output`; anything malformed is `undefined` (→ `give_up`). */
export function parseDecision(structured: unknown): EscalationDecision | undefined {
  const s = (typeof structured === 'object' && structured !== null ? structured : {}) as Record<string, unknown>;
  const str = (key: string): string => (typeof s[key] === 'string' ? (s[key] as string).trim() : '');
  switch (s.action) {
    case 'guide':
      return str('guidance') === '' ? undefined : { action: 'guide', guidance: str('guidance') };
    case 'reassign':
      return { action: 'reassign', ...(str('model') === '' ? {} : { model: str('model') }), ...(str('role') === '' ? {} : { role: str('role') }), ...(str('task') === '' ? {} : { task: str('task') }) };
    case 'give_up':
      return { action: 'give_up', reason: str('reason') || '监督者未说明原因' };
    default:
      return undefined;
  }
}

/** Defensive read of `result.structured`; anything malformed becomes an `escalate` with the reason filled. */
export function parseNodeOutput(structured: unknown): NodeOutput {
  const s = (typeof structured === 'object' && structured !== null ? structured : {}) as Record<string, unknown>;
  const str = (key: string): string => (typeof s[key] === 'string' ? (s[key] as string) : '');
  const outcome = s.outcome === 'done' ? 'done' : 'escalate';
  const question = outcome === 'escalate' ? str('question') : '';
  return {
    outcome,
    text: str('text'),
    // A question makes an escalation a request for a decision (F64) and serves as its reason.
    reason: str('reason') || question || (outcome === 'escalate' && str('text') === '' ? '子代理未给出原因' : ''),
    attempted: str('attempted'),
    partial: str('partial') || (outcome === 'escalate' ? str('text') : ''),
    question,
  };
}

/** All template references in a graph that point at nodes which do not exist (sanity for storage reads). */
export function danglingRefs(graph: Graph): { nodeId: NodeId; ref: NodeId }[] {
  const known = new Set(graph.nodes.map((node) => node.id));
  const result: { nodeId: NodeId; ref: NodeId }[] = [];
  for (const node of graph.nodes) {
    const text = node.op === 'agent' ? node.args.task : node.op === 'output' ? node.args.template : '';
    for (const ref of collectRefs(text)) if (!known.has(ref)) result.push({ nodeId: node.id, ref });
  }
  return result;
}
