/**
 * escalation.ts — the escalation packet a child's `escalate` outcome becomes (docs/02 §3, §6).
 *
 * Bounded on purpose: a supervisor (S5-2) or the human dialog (S6-1) reads this, not the child's
 * whole transcript. Every upstream output and the partial output are truncated head+tail.
 */
import type { EscalationChain, Graph, GraphNode, NodeId } from '../../../graph-model/src/index.ts';
import type { EscalationPacket, EscalationRecord, NodeRun, Run } from '../shared/run-types.ts';

/** Longest run of an upstream/partial output kept verbatim in a packet. */
export const PACKET_FIELD_LIMIT = 4000;

/** Keep head and tail of `text` up to `limit` chars, marking the elided middle. */
export function truncate(text: string, limit = PACKET_FIELD_LIMIT): string {
  if (text.length <= limit) return text;
  const head = Math.ceil(limit / 2);
  const tail = Math.floor(limit / 2);
  const cut = text.length - limit;
  return `${text.slice(0, head)}\n…（已截断 ${cut} 字）\n${text.slice(text.length - tail)}`;
}

/**
 * Build the packet for a node that just escalated. `outputs` are the finished upstream outputs
 * (what the child was given); `layer` is the escalation's index in `node.escalations`.
 */
export function buildPacket(run: Run, node: GraphNode, outputs: Record<NodeId, string>, submission: { reason: string; attempted: string; partial: string; question: string; recommend?: string; malformed?: string }): EscalationPacket {
  const graph: Graph | undefined = run.graphSnapshot;
  const upstreamIds = (graph?.edges ?? []).filter((edge) => edge.to === node.id).map((edge) => edge.from);
  const upstream = upstreamIds
    .map((id) => ({ nodeId: id, title: graph?.nodes.find((n) => n.id === id)?.title ?? id, output: truncate(outputs[id] ?? run.nodes[id]?.output ?? '') }))
    .filter((item) => item.output !== '');
  const state = run.nodes[node.id];
  const args = node.op === 'agent' ? node.args : { role: '', task: '', budget: { maxSteps: 0, maxTokens: 0, timeoutMs: 0 } };
  const layer = state?.escalations.length ?? 0;
  return {
    runId: run.id,
    nodeId: node.id,
    nodeTitle: node.title,
    role: args.role,
    task: args.task,
    upstream,
    attempted: submission.attempted !== '' ? submission.attempted : '（未说明）',
    reason: submission.reason !== '' ? submission.reason : submission.question,
    ...(submission.question !== '' ? { question: submission.question } : {}),
    ...(submission.recommend !== undefined && submission.recommend !== '' ? { recommend: truncate(submission.recommend) } : {}),
    ...(submission.partial !== '' ? { partialOutput: truncate(submission.partial) } : {}),
    ...(submission.malformed !== undefined && submission.malformed !== '' ? { malformed: truncate(submission.malformed) } : {}),
    layer,
  };
}

/**
 * The escalation a node is still waiting on a HUMAN answer for: its LAST record, undecided, parked
 * on a `human` layer (S6-3 fix, 2026-12-29). A reload or a pause turns such a node `paused`; on
 * resume it is re-parked on this question instead of being re-run from scratch. Seen 2026-12-29:
 * the re-run child decided its own question was "non-blocking" and finished without asking again,
 * so the human never got the decision. An undecided `ai` layer is a supervisor that was cut short,
 * not a human question: the node is simply re-run.
 */
export function unansweredHumanRecord(state: NodeRun | undefined, chain: EscalationChain): EscalationRecord | undefined {
  if (state === undefined) return undefined;
  const last = state.escalations[state.escalations.length - 1];
  if (last === undefined || last.decision !== undefined || last.packet === undefined) return undefined;
  return chain.layers[last.layer]?.kind === 'human' ? last : undefined;
}
