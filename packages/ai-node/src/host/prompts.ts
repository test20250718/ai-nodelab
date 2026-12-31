/**
 * prompts.ts — the prompt handed to a node's subagent, assembled by graph-model's `buildPrompt`
 * (docs/02 §4 layout: task · upstream inputs · position in the flow · output requirement). The role becomes a system
 * prompt section on the child agent (docs/02 §5); everything else is the user message.
 */
import { buildPrompt, flowPosition, OUTPUT_REQUIREMENT } from '../../../graph-model/src/compile.ts';
import type { Graph, GraphNodeOf, NodeId } from '../../../graph-model/src/index.ts';
import { upstreamNodes } from '../../../graph-model/src/graph.ts';

export interface NodePrompt {
  /** System prompt section text (the node's role, or graph-model's default role). */
  system: string;
  /** User message content. */
  user: string;
  /** Executable upstream in prompt order. */
  upstream: { nodeId: NodeId; title: string; output: string }[];
  /** The「你在这条流程里的位置」block (D13), kept so a reassign's rebuilt task keeps it. */
  position: string;
  /** The「# 批量上下文」block (S11-5); undefined for a run started by hand. */
  batch?: string;
}

/**
 * Prompt for an `agent` node given every finished output so far (missing outputs become empty).
 * `latest` is the graph as saved NOW: the node is told about its neighbours by their current titles
 * and tasks, while who is upstream / downstream stays the run's snapshot (S8-5, D13). `batch` is the
 * run's「# 批量上下文」block (S11-5).
 */
export function nodePrompt(graph: Graph, node: GraphNodeOf<'agent'>, outputs: Readonly<Record<NodeId, string>>, latest?: Graph, batch?: string): NodePrompt {
  const upstream = upstreamNodes(graph, node.id)
    .filter((up) => up.op !== 'note')
    .map((up) => ({ nodeId: up.id, title: up.title, output: outputs[up.id] ?? '' }));
  const position = flowPosition(graph, node.id, latest);
  const prompt = buildPrompt(node, { upstream, position, ...(batch === undefined ? {} : { batch }) });
  return { system: prompt.system, user: prompt.user, upstream, position, ...(batch === undefined ? {} : { batch }) };
}

/** What the previous attempt of a node left behind when it asked for a decision. */
export interface PriorAttempt {
  /** The question it asked (its escalation's `question`, or the reason when there was none). */
  question: string;
  /** Why it stopped, when different from the question. */
  reason: string;
  /** What it had produced so far. */
  partial: string;
  /** The human's answer. */
  answer: string;
}

/**
 * Prompt for a node's SECOND (or later) attempt after a human answered (docs/02 §6, F66): the
 * original task and inputs, then the earlier attempt's question with the answer, so the fresh
 * child continues from the decision instead of asking again. A schema child cannot be resumed
 * once it has submitted (`INPUT_CLOSED`), so the node runs as a new child.
 */
export function continuationPrompt(base: NodePrompt, prior: PriorAttempt): NodePrompt {
  const sections = [
    '# 上一轮请示与人的答复',
    '上一轮你（本节点的前一个代理）停下来请人确认，内容如下：',
    '## 它请示的内容',
    prior.question !== '' ? prior.question : prior.reason,
    ...(prior.reason !== '' && prior.reason !== prior.question ? ['## 它停下来的原因', prior.reason] : []),
    ...(prior.partial !== '' ? ['## 它当时的产出', prior.partial] : []),
    '## 人的答复（原文）',
    prior.answer,
    '',
    '请按人的答复继续完成原任务，不要再问同一个问题；如仍有必须由人决定的新问题，按产出要求上报。',
  ];
  return { ...base, user: `${base.user}\n\n${sections.join('\n')}` };
}

/**
 * Prompt of a node re-run after a `reassign` decision (docs/02 §6): the supervisor may replace the
 * role and/or the task; the model override is applied by the spawner, not here. Template refs in a
 * new task are resolved against the same upstream outputs as the original.
 */
export function overriddenPrompt(base: NodePrompt, node: GraphNodeOf<'agent'>, override: { role?: string; task?: string }): NodePrompt {
  if (override.role === undefined && override.task === undefined) return base;
  const patched = { ...node, args: { ...node.args, ...(override.role === undefined ? {} : { role: override.role }), ...(override.task === undefined ? {} : { task: override.task }) } };
  // Only the role / task change: the upstream inputs and the position in the flow are the node's own.
  const rebuilt = nodePrompt({ nodes: [patched], edges: [] } as unknown as Graph, patched, {});
  return { ...base, system: rebuilt.system, user: override.task === undefined ? base.user : buildPrompt(patched, { upstream: base.upstream, position: base.position, ...(base.batch === undefined ? {} : { batch: base.batch }) }).user };
}

/**
 * Model-facing child name: `node-<sanitized id>-<suffix>`, 1–32 chars of [a-z0-9-], starting with a
 * letter. The suffix makes it unique across runs: a parent's catalog keeps the continuable children
 * of earlier runs, and `startActivation` rejects a name already used by a sibling
 * (`DUPLICATE_AGENT_NAME`, dsh-subagent/src/names.ts).
 */
export function childName(nodeId: NodeId, suffix: string, taken: ReadonlySet<string> = new Set()): string {
  const tail = suffix.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(-4).padStart(1, 'x');
  const budget = 32 - 6 - tail.length; // "node-" + "-" + tail
  const stem = `node-${nodeId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, Math.max(1, budget)).replace(/-+$/, '');
  let name = `${stem}-${tail}`;
  for (let n = 2; taken.has(name); n++) name = `${stem.slice(0, 32 - String(n).length - 1)}-${tail}-${n}`;
  return name;
}

/** Unused here but part of the prompt contract; re-exported for the Host tests. */
export { OUTPUT_REQUIREMENT };
