/**
 * Compilation: topological order, template resolution, prompt assembly, execution plan,
 * output rendering, and the structured-output contract every `agent` node submits to.
 * Pure functions over `Graph`; the runner (Host) consumes `buildPlan` / `buildPrompt`.
 */
import type { EscalationDecision, Graph, GraphNode, GraphNodeOf, NodeId, Result } from './types.ts';
import { GraphError, err, ok } from './types.ts';
import { compareIds, downstreamNodes, upstreamNodes } from './graph.ts';

export type ExecutableOp = 'input' | 'agent' | 'output';

/**
 * `{{nX}}` or `{{nX.output}}`, whitespace inside the braces allowed.
 */
const TEMPLATE_REF_SOURCE = '\\{\\{\\s*(n\\d+)\\s*(?:\\.output)?\\s*\\}\\}';
const TEMPLATE_REF_RE = new RegExp(TEMPLATE_REF_SOURCE, 'g');

/**
 * `{{me}}` (aliases: `{{产出}}`, `{{output}}`) — the node's OWN final output as a named object
 * (2026-12-27 user request). A schema child's turn ends when it submits, so this is not a
 * runtime value: it is a word for "your final reply this turn" (S8-4: no structured_output anymore), so the
 * task can describe the shape of the output instead of saying "你的产出" and hoping. Replaced
 * with `SELF_OUTPUT_PHRASE` before `{{nX}}` resolution; never counts as a node reference.
 */
const SELF_REF_RE = /\{\{\s*(me|产出|output)\s*\}\}/g;
export const SELF_OUTPUT_PHRASE = '你本轮的最终回复（正式产出）';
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
  /** The「你在这条流程里的位置」block from `flowPosition` (D13); omitted → no such section. */
  position?: string;
  /** The「# 批量上下文」block from `renderBatchContext` (S11-5); omitted for a run started by hand. */
  batch?: string;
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
  '你的**最终回复**就是本节点的正式产出：直接写出产出本身，不要输出探索过程，不要写「以下是产出」之类的开场。',
  `若任务里出现「${SELF_OUTPUT_PHRASE}」或 {{me}}，它指的就是这段最终回复：按任务对它描述的形状、范围、格式来写。`,
  '若确实无法完成（缺信息、缺权限、反复失败、超出能力范围），或任务要求先与人确认（需求确认、方案选择、需要对方拍板，或任务里有 @ask 标记的事项），**在最终回复的最末尾**追加一个上报块，格式严格如下（一个占位符都不要少）：',
  '<<<ESCALATE',
  '{"question": "要请对方确认的内容与可选项（无法完成时留空）", "recommend": "若你有推荐做法：对方采纳时要回给你的答复原文（没有推荐就留空）", "attempted": "已经尝试了什么", "partial": "目前已有的产出（可留空）", "reason": "为什么停下来"}',
  'question 要让看不到上下文的人也能直接拍板：有多项时**每项单独一行**（JSON 字符串里写 \\n），可用「1. 」「2. 」编号并标出推荐项，**不要把多项用①②③连成一段**；无法完成时 question 留空、把原因写进 reason。',
  '需要对方在几个方案里选择、或你已有倾向时，**给出推荐并写进 recommend**：写成对方采纳时可以直接发给你的答复（一两句话，说清按哪个方案、范围如何），对方可以一键采纳；没有明确推荐就留空，不要编。',
  'ESCALATE>>>',
  '三行缺一不可：第一行 `<<<ESCALATE`、中间一行 JSON、最后一行 `ESCALATE>>>`；JSON 必须完整闭合，闭合标记之后不要再写任何内容。',
  '块之前可以写你已经完成的部分（与拍板无关的探索过程不要写）。上报后本轮结束；对方的答复会作为新消息发给你，届时再继续。**不要**用上报块以外的任何方式提问——写在正文里的「请拍板」不会被人看到。',
  '不要用 ask_user_question、send_message 或 wait_agent 去等人：子会话里人工交互不可用，等待不会得到回应。也**不要用 send_message 把产出、报告或进度发给上级或其它代理**：产出只认你的最终回复，另发一份没人需要，只会打扰对方（2027-01-01：三个复核 / 交付节点都这样抄送过）。',
].join('\n');

/** Added to the prompt of a `parallelSafe` node (docs/01 D7): it shares the workspace with running siblings. */
export const PARALLEL_SAFE_REQUIREMENT = '你与同一波次的其它节点并行运行，共享同一个工作目录：只读取文件，不要创建、修改或删除任何文件。';

/**
 * Added to the prompt of a `readOnly` node (docs/01 D13). A `parallelSafe` node already carries the
 * stricter parallel rule, so a node that is both gets only that one.
 */
export const READ_ONLY_REQUIREMENT = [
  '# 只读节点',
  '本节点只读：不要创建、修改或删除任何文件（源码、文档、配置都算），不要建分支、提交、推送，不要改动工作区。可以读取和分析，可以运行不会改动工作区的检查命令（查询、测试、构建；它们产生的缓存和构建产物不算改动）。',
  '发现了需要修改的地方：写进你的产出，交给下游节点去做，不要自己动手。',
].join('\n');

/** One neighbour of a node in the flow, as the node is told about it (docs/01 D13). */
export interface FlowNeighbour {
  nodeId: NodeId;
  title: string;
  op: ExecutableOp;
  /** What the neighbour does in its author's words: the first line of its task (an input: its placeholder). */
  brief: string;
}

/** The first line of a task that says what the node does: template refs dropped, `@ask` lines skipped. */
export function taskBrief(task: string, max = 60): string {
  for (const rawLine of task.split('\n')) {
    // Markers are dropped, not resolved: a brief says what the node does, not what it was given.
    const line = rawLine.replace(SELF_REF_RE, '').replace(TEMPLATE_REF_RE, '').replace(/\s+/g, ' ').trim();
    if (line === '' || line.startsWith('@ask')) continue;
    return Array.from(line).length <= max ? line : `${Array.from(line).slice(0, max).join('')}…`;
  }
  return '';
}

/**
 * The direct upstream and downstream executable nodes of `nodeId`, by the graph's edges. Titles and
 * briefs come from `latest` while it still has a node of that id and op (S8-5: the flow is described
 * as saved NOW, the topology stays the run's snapshot); otherwise from `graph` itself.
 */
export function flowNeighbours(graph: Graph, nodeId: NodeId, latest?: Graph): { upstream: FlowNeighbour[]; downstream: FlowNeighbour[] } {
  const describe = (node: GraphNodeOf<ExecutableOp>): FlowNeighbour => {
    const current = latest?.nodes.find((candidate) => candidate.id === node.id && candidate.op === node.op) ?? node;
    const brief = current.op === 'agent' ? taskBrief(current.args.task) : current.op === 'input' ? taskBrief(current.args.placeholder) : '';
    return { nodeId: node.id, title: current.title.trim() || node.id, op: node.op, brief };
  };
  const executable = (node: GraphNode): node is GraphNodeOf<ExecutableOp> => node.op !== 'note';
  return {
    upstream: upstreamNodes(graph, nodeId).filter(executable).map(describe),
    downstream: downstreamNodes(graph, nodeId).filter(executable).map(describe),
  };
}

/**
 * The「# 你在这条流程里的位置」section (docs/01 D13): who produced the node's inputs and, above all,
 * who takes its output over — the reason a capable agent stops at its own remit instead of doing
 * the downstream node's job. A node with no agent downstream (only an `output`, or nothing) is the
 * last one and is told to finish the job itself.
 */
export function flowPosition(graph: Graph, nodeId: NodeId, latest?: Graph): string {
  const { upstream, downstream } = flowNeighbours(graph, nodeId, latest);
  const takers = downstream.filter((node) => node.op === 'agent');
  const lines = ['# 你在这条流程里的位置'];
  lines.push(upstream.length > 0
    ? `上游（它们的产出已经提供给你）：${upstream.map((node) => `「${node.title}」`).join('、')}。`
    : '你没有上游：这条流程从你这里开始。');
  if (takers.length > 0) {
    lines.push('下游（它们会接手你的产出）：');
    for (const node of takers) lines.push(`- 「${node.title}」${node.brief === '' ? '' : `：${node.brief}`}`);
    lines.push('你只负责本节点的任务，做到你的产出完整，本节点就完成了。属于下游节点的事不要替它做：发现了问题、有额外想法、或看到范围之外的工作，写进你的产出交给下游，不要自己动手。');
  } else {
    lines.push('你是这条流程的最后一个节点，没有下游接手你的产出：把本节点的任务做完整、做彻底，不要留一半等别人收尾；需要人拍板的仍然按产出要求上报。');
  }
  return lines.join('\n');
}

/** What a run started by a requirement queue knows about the requirements before it (S11-5). */
export interface BatchContext {
  /** The list's name as the human knows it (the graph's name). */
  label: string;
  /** 1-based position of this requirement. */
  index: number;
  /** Requirements on the list when this one started. */
  total: number;
  /** Earlier requirements in the order they were started: title, how they ended, one line each. */
  earlier: readonly BatchEarlierItem[];
  /** The previous requirement's delivery summary (its output node text), already clamped. */
  previousSummary?: string;
}

export interface BatchEarlierItem {
  title: string;
  state: 'done' | 'failed' | 'skipped';
  /** One line: a PR / issue link found in the output, else the first non-empty line of it. */
  line: string;
}

/** Upper bound on the previous requirement's summary embedded in a prompt. */
export const BATCH_PREVIOUS_SUMMARY_LIMIT = 3_000;

/** The one line an earlier requirement is listed under: a pull-request link when its output has one, else its first non-empty line. */
export function batchLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const pr = flat.match(/https?:\/\/\S+\/pull\/\d+/);
  const line = pr !== null ? pr[0] : (flat === '' ? '' : flat);
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/**
 * The「# 批量上下文」block (S11-5): which requirement of the list this run is, how the earlier ones
 * ended and what the last one delivered, so a later run keeps the conventions (branch names, PR
 * wording, ledger format) without re-discovering them — while still re-checking the current state,
 * because the code has changed since. Runs outside a queue get no such block.
 */
export function renderBatchContext(batch: BatchContext): string {
  const done = batch.earlier.filter((item) => item.state === 'done').length;
  const failed = batch.earlier.filter((item) => item.state !== 'done').length;
  const lines = ['# 批量上下文'];
  lines.push(`这是需求队列「${batch.label}」的第 ${batch.index} 条（开始时共 ${batch.total} 条；前面完成 ${done}、失败或中止 ${failed}）。`);
  if (batch.earlier.length === 0) {
    lines.push('前面还没有处理过其它需求。');
  } else {
    lines.push('前面各条（按处理顺序）：');
    const stateLabel: Record<BatchEarlierItem['state'], string> = { done: '完成', failed: '失败', skipped: '中止' };
    for (const item of batch.earlier) lines.push(`- 「${item.title}」— ${stateLabel[item.state]}${item.line === '' ? '' : ` · ${item.line}`}`);
  }
  if (batch.previousSummary !== undefined && batch.previousSummary.trim() !== '') {
    lines.push('上一条的交付摘要（可能已截断）：');
    lines.push(batch.previousSummary.trim());
  }
  lines.push('用它来保持约定一致（分支命名、提交与 PR 的写法、台账或清单的格式），不要重复前面各条已经做过的事；但现状仍要重新核对——代码自那以后已经变了。');
  return lines.join('\n');
}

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
  const lines = ['# 必须先问人的事项', '任务里用 @ask 标出了下面这些必须由人拍板的事项。到达对应步骤时，**不要自行决定**：在最终回复末尾追加上报块（见「产出要求」），question 原样写该项（可补上必要的上下文与可选项；多项时每项单独一行、用「1. 」编号，不要连成一段），然后结束本轮；人的答复会作为新消息发给你，届时再继续。'];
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
  // D13: where the node sits in the flow comes before the output rules — first know what the job is
  // (and what is NOT), then how to submit it.
  if (ctx.position !== undefined && ctx.position.trim() !== '') sections.push(ctx.position.trim());
  if (ctx.batch !== undefined && ctx.batch.trim() !== '') sections.push(ctx.batch.trim());
  sections.push(OUTPUT_REQUIREMENT);
  const asks = asksRequirement(parseAsks(task));
  if (asks !== '') sections.push(asks);
  if (node.args.parallelSafe) sections.push(PARALLEL_SAFE_REQUIREMENT);
  else if (node.args.readOnly) sections.push(READ_ONLY_REQUIREMENT);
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
 * The shape of a node's result (docs/02 §5): the fields of a trailing ESCALATE block, or the
 * final text itself when the node is done. See the final-text protocol below (S8-4).
 */
export interface NodeOutput {
  outcome: 'done' | 'escalate';
  text: string;
  reason: string;
  attempted: string;
  partial: string;
  /** When the child needs a human (or supervisor) decision: the concrete question (F64). */
  question: string;
  /**
   * The child's recommended way forward, written as the answer the human would send to accept it
   * (2026-12-29 user request: nearly every decision is "go with the recommendation", so the dialog
   * offers a one-click 「按推荐继续」). Absent when the child gave none.
   */
  recommend?: string;
}

/** Defensive read of a supervisor's decision object (the JSON inside a DECISION block); anything malformed is `undefined` (→ `give_up`). */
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

/* ------------------------------------------------------------------------------------------------
 * Final-text protocol (S8-4). DSH v0.3.0-rc.4 removed `structured_output` from subagents
 * (docs/upgrade-guide/v0.3.0-rc.4/subagent-results): the child's LAST assistant text is its
 * result. Escalation and supervisor decisions therefore travel in a trailing block:
 *
 *   <<<ESCALATE\n{ "question": "…", "recommend": "…", "attempted": "…", "partial": "…", "reason": "…" }\nESCALATE>>>
 *   <<<DECISION\n{ "action": "give_up", "reason": "…" }\nDECISION>>>
 *
 * The parser is lenient about case, surrounding whitespace, a markdown code fence and a MISSING
 * closing marker (seen 2026-12-28: the model wrote the opener and the whole JSON but forgot the
 * `ESCALATE>>>` line), takes the LAST block, and everything before it is the partial output.
 * ---------------------------------------------------------------------------------------------- */

export const ESCALATE_OPEN = '<<<ESCALATE';
export const ESCALATE_CLOSE = 'ESCALATE>>>';
export const DECISION_OPEN = '<<<DECISION';
export const DECISION_CLOSE = 'DECISION>>>';

export interface FinalTextResult {
  outcome: 'done' | 'escalate';
  /** The output the node keeps: the whole text when done; the text before the block when escalating. */
  text: string;
  reason: string;
  attempted: string;
  partial: string;
  question: string;
  /** The block's optional `recommend`: an answer the human can accept in one click (2026-12-29). */
  recommend?: string;
  /** The block was found but could not be read as JSON — the raw block text, so the user can see it. */
  malformed?: string;
}

/**
 * Find the last `<<<TAG … TAG>>>` block; returns the body (trimmed) and the text before it.
 * A complete block (opener + closer) always counts, even when its body is not JSON. An UNCLOSED
 * block counts too when what follows the last opener looks like the body — it starts with `{` or
 * a code fence after stripping a mangled closer (`ESCALATE>>>`, `>>>`, `ESCALATE`) — so a
 * forgotten closing line never turns a real escalation into a plain "done". An opener followed by
 * ordinary prose is ignored (the text is the output).
 */
function findTrailingBlock(text: string, open: string, close: string): { body: string; before: string } | null {
  const esc = (s: string): string => s.replace(/[<>]/g, (ch) => `\\${ch}`);
  const re = new RegExp(esc(open) + '\\s*\\n?([\\s\\S]*?)\\n?\\s*' + esc(close), 'gi');
  let last: RegExpExecArray | null = null;
  for (const m of text.matchAll(re)) last = m;
  if (last !== null) return { body: (last[1] ?? '').trim(), before: text.slice(0, last.index).trimEnd() };
  const openRe = new RegExp(esc(open), 'gi');
  let opener: RegExpExecArray | null = null;
  for (const m of text.matchAll(openRe)) opener = m;
  if (opener === null) return null;
  const rest = text.slice(opener.index + opener[0].length).replace(/^[>]+\s*/, '').replace(/\s*\n?\s*[a-z]*\s*>*\s*$/i, '').trim();
  if (!rest.startsWith('{') && !/^```[a-zA-Z]*\s*\n/.test(rest)) return null;
  return { body: rest, before: text.slice(0, opener.index).trimEnd() };
}

/** Strip a markdown code fence a model may have wrapped the JSON in. */
function unfence(body: string): string {
  const m = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/.exec(body);
  return m !== null ? (m[1] ?? '').trim() : body;
}

/**
 * The block's JSON object, read leniently (2026-12-31 incident: the model closed a complete
 * ESCALATE block with `}**` — a bold marker — and strict parsing threw the whole question away as
 * "not JSON"). In order: strict parse; the outermost `{ … }` with whatever decorates it dropped;
 * that repaired (trailing commas removed, real newlines / tabs inside strings escaped); and as a
 * last resort each known string field read on its own. `undefined` only when nothing reads.
 */
function readObject(body: string): Record<string, unknown> | undefined {
  const text = unfence(body).trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  const core = first >= 0 && last > first ? text.slice(first, last + 1) : text;
  for (const candidate of [text, core, repairJson(core)]) {
    const parsed = tryParse(candidate);
    if (parsed !== undefined) return parsed;
  }
  return extractFields(core);
}

function tryParse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The two mistakes models make most: a trailing comma, and a real line break inside a string. */
function repairJson(text: string): string {
  const withoutTrailingCommas = text.replace(/,\s*([}\]])/g, '$1');
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of withoutTrailingCommas) {
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === '\\') { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

/** Every string field an ESCALATE or DECISION block may carry. */
const OBJECT_FIELDS = ['action', 'question', 'recommend', 'attempted', 'partial', 'reason', 'guidance', 'model', 'role', 'task'] as const;

/** Last resort: read each known string field by itself, so one broken bracket never hides a whole question. */
function extractFields(text: string): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const key of OBJECT_FIELDS) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`, 's').exec(text);
    if (match === null) continue;
    try {
      out[key] = JSON.parse(`"${match[1]}"`);
    } catch {
      out[key] = match[1];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Interpret a child's final text under the final-text protocol: a trailing ESCALATE block makes the
 * node escalate (its question / attempted / partial / reason come from the block; the text before
 * the block is the partial output); no block means done with the whole text as the output.
 */
export function parseFinalText(text: string): FinalTextResult {
  const whole = (text ?? '').trim();
  const block = findTrailingBlock(whole, ESCALATE_OPEN, ESCALATE_CLOSE);
  if (block === null) {
    return { outcome: 'done', text: whole, reason: '', attempted: '', partial: '', question: '' };
  }
  const obj = readObject(block.body);
  if (obj === undefined) {
    return { outcome: 'escalate', text: block.before, reason: '上报块无法解析（不是合法 JSON）', attempted: '', partial: block.before, question: '', malformed: block.body.slice(0, 4_000) };
  }
  const str = (key: string): string => (typeof obj[key] === 'string' ? (obj[key] as string).trim() : '');
  const question = str('question');
  const recommend = str('recommend');
  return {
    outcome: 'escalate',
    text: block.before,
    reason: str('reason') || question || '子代理未给出原因',
    attempted: str('attempted'),
    partial: str('partial') || block.before,
    question,
    ...(recommend !== '' ? { recommend } : {}),
  };
}

/**
 * A supervisor's decision under the final-text protocol: a trailing DECISION block read as JSON;
 * anything missing or malformed → `undefined` (the runner then treats it as `give_up`).
 */
export function parseDecisionText(text: string): EscalationDecision | undefined {
  const block = findTrailingBlock((text ?? '').trim(), DECISION_OPEN, DECISION_CLOSE);
  if (block === null) return undefined;
  const obj = readObject(block.body);
  return obj === undefined ? undefined : parseDecision(obj);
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
