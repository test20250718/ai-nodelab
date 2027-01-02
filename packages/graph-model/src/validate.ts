/**
 * Pre-run validation. Mirrors the reference project's `run_errors`: report everything at once;
 * an empty list means the graph may run. Input values are intentionally not checked here —
 * the Run dialog collects them right before a run.
 */
import type { Graph, NodeId } from './types.ts';
import { downstreamOf, upstreamNodes, upstreamOf } from './graph.ts';
import { collectRefs, parseAsks, topoOrder, usesSelfRef } from './compile.ts';
import { isBudgetMaxTokensAllowed, MAX_STEPS_LIMIT, SAFE_MAX_TOKENS } from './catalog.ts';

export type IssueCode =
  | 'NO_OUTPUT'
  | 'CYCLE'
  | 'ORPHAN_AGENT'
  | 'BAD_REF'
  | 'EMPTY_TASK'
  | 'EMPTY_ROLE'
  | 'UNREACHABLE_OUTPUT'
  | 'BAD_BUDGET'
  | 'BAD_ASK';

export interface GraphIssue {
  code: IssueCode;
  nodeId?: NodeId;
  message: string;
}

/** Can `from` reach `to` following outgoing edges? (local DFS; `reaches` in graph.ts does the same) */
function ancestors(graph: Graph, nodeId: NodeId): Set<NodeId> {
  const seen = new Set<NodeId>();
  const stack = [...upstreamOf(graph, nodeId).map((edge) => edge.from)];
  while (stack.length > 0) {
    const current = stack.pop() as NodeId;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of upstreamOf(graph, current)) stack.push(edge.from);
  }
  return seen;
}

export function validateGraph(graph: Graph): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const nodes = graph.nodes;
  const hasInput = nodes.some((node) => node.op === 'input');

  if (!nodes.some((node) => node.op === 'output')) {
    issues.push({ code: 'NO_OUTPUT', message: '缺少「输出」节点：至少需要一个输出节点来承载结果' });
  }

  if (!topoOrder(graph).ok) {
    issues.push({ code: 'CYCLE', message: '图里有环' });
  }

  for (const node of nodes) {
    const upstream = upstreamNodes(graph, node.id);
    const hasDownstream = downstreamOf(graph, node.id).length > 0;

    if (node.op === 'agent') {
      if (upstream.length === 0 && !hasDownstream) {
        issues.push({ code: 'ORPHAN_AGENT', nodeId: node.id, message: `「${node.title}」既没有上游也没有下游` });
      }
      if (node.args.role.trim() === '') {
        issues.push({ code: 'EMPTY_ROLE', nodeId: node.id, message: `「${node.title}」没有设置角色` });
      }
      if (node.args.task.trim() === '') {
        issues.push({ code: 'EMPTY_TASK', nodeId: node.id, message: `「${node.title}」没有设置任务` });
      }
      checkRefs(node.id, node.title, node.args.task, upstream, issues);
      // `@ask` must carry a question (2026-12-27): an empty marker would be a silent no-op in the prompt.
      const emptyAsk = parseAsks(node.args.task).some((ask) => ask === '');
      if (emptyAsk) issues.push({ code: 'BAD_ASK', nodeId: node.id, message: `「${node.title}」的 @ask 后面要写上要问人的问题，例如 @ask 是否需要补一个测试用例？` });
      // A provider rejects `max_tokens` over its cap before the model runs (F67); stop at the door.
      if (!isBudgetMaxTokensAllowed(node.args.budget.maxTokens)) {
        issues.push({ code: 'BAD_BUDGET', nodeId: node.id, message: `「${node.title}」的单次输出上限 ${node.args.budget.maxTokens} 超过允许的最大值 ${SAFE_MAX_TOKENS}` });
      }
      // 2027-01-02 (user): 0 = no step limit — hard problems legitimately run for hours or days.
      if (!Number.isInteger(node.args.budget.maxSteps) || node.args.budget.maxSteps < 0 || node.args.budget.maxSteps > MAX_STEPS_LIMIT) {
        issues.push({ code: 'BAD_BUDGET', nodeId: node.id, message: `「${node.title}」的步数上限必须是 0（不限）或 1 到 ${MAX_STEPS_LIMIT} 之间的整数` });
      }
      if (!Number.isInteger(node.args.budget.timeoutMs) || node.args.budget.timeoutMs < 0) {
        issues.push({ code: 'BAD_BUDGET', nodeId: node.id, message: `「${node.title}」的超时必须是 0（不限）或正整数毫秒` });
      }
    }

    if (node.op === 'output') {
      checkRefs(node.id, node.title, node.args.template, upstream, issues);
      // `{{me}}` names a child's own submission; an output node has none (it renders upstream text).
      if (usesSelfRef(node.args.template)) issues.push({ code: 'BAD_REF', nodeId: node.id, message: `「${node.title}」是输出节点，没有自己的产出，不能用 {{me}}；用 {{nX}} 引用上游` });
      if (upstream.length === 0) {
        issues.push({ code: 'UNREACHABLE_OUTPUT', nodeId: node.id, message: `「${node.title}」没有上游` });
      } else if (hasInput) {
        // Only enforced when the graph has inputs: an agent-only graph (task written in the agent) is valid.
        const fed = [...ancestors(graph, node.id)].some((id) => nodes.some((n) => n.id === id && n.op === 'input'));
        if (!fed) {
          issues.push({ code: 'UNREACHABLE_OUTPUT', nodeId: node.id, message: `「${node.title}」不可达任何「输入」节点` });
        }
      }
    }
  }

  return issues;
}

function checkRefs(nodeId: NodeId, title: string, text: string, upstream: readonly { id: NodeId }[], issues: GraphIssue[]): void {
  const allowed = new Set(upstream.map((node) => node.id));
  for (const ref of collectRefs(text)) {
    if (!allowed.has(ref)) {
      issues.push({ code: 'BAD_REF', nodeId, message: `「${title}」引用了 {{${ref}}}，但它不是该节点的上游` });
    }
  }
}

/** Human-readable one-line summary for a status bar: `可运行` or `N 个问题 · first`. */
export function summarizeIssues(issues: readonly GraphIssue[]): string {
  if (issues.length === 0) return '可运行';
  return `${issues.length} 个问题 · ${issues[0]?.message ?? ''}`;
}
