/**
 * supervisor.ts — the AI layer of the escalation chain (docs/02 §6, S5-2).
 *
 * A supervisor is a one-shot child (S8-4: its final text must end in a DECISION block, parsed by
 * `parseDecisionText`): it sees ONLY the escalation packet (never the node child's transcript),
 * answers with a `Decision`, and ends. `supervisorDecide` never throws: no decision (malformed, errored, timed
 * out, budget) becomes `give_up` with the cause as the reason, so the chain always moves.
 */
import { DEFAULT_SUPERVISOR_ROLE, type EscalationLayer } from '../../../graph-model/src/index.ts';
import type { EscalationDecision, EscalationPacket } from '../shared/run-types.ts';
import { SpawnError, type DecisionOutcome, type DecisionSpec, type Spawner } from './spawn.ts';

/** A supervisor gets a few steps at most: it reads one packet and decides. */
export const SUPERVISOR_MAX_STEPS = 6;
/**
 * Output budget of one supervisor request. Deliberately modest: a decision is a few hundred
 * tokens, and a provider rejects `max_tokens` above its own cap (glm: 131072) with a 400 — a
 * supervisor inheriting a node's 200k budget never reaches the model (seen 2026-12-25, F67).
 * `0` would mean "inherit", which is the session default, so a small explicit value is safest.
 */
export const SUPERVISOR_MAX_TOKENS = 8192;
/** Wall-clock bound on a decision; past it the supervisor is cancelled and the chain sees `give_up`. */
export const SUPERVISOR_TIMEOUT_MS = 60_000;

/**
 * Render the packet as the supervisor's user message: sectioned text, bounded fields.
 *
 * The role is layered so the safety rules can never be lost (S5-2): the BUILT-IN role first
 * (pass human decisions up, never invent facts), then the chain layer's role as extra guidance,
 * then the node's own `notes` ("what to watch out for here"). Each layer adds; none replaces.
 */
export function supervisorPrompt(layer: EscalationLayer, packet: EscalationPacket, depth: number, notes = ''): { system: string; user: string } {
  const chainRole = layer.kind === 'ai' ? layer.role.trim() : '';
  const trimmedNotes = notes.trim();
  const role = [
    DEFAULT_SUPERVISOR_ROLE,
    ...(chainRole === '' || chainRole === DEFAULT_SUPERVISOR_ROLE ? [] : [`\n\n# 冒泡链对这个监督者的要求\n${chainRole}`]),
    ...(trimmedNotes === '' ? [] : [`\n\n# 关于这个节点的注意事项（节点作者写给你）\n${trimmedNotes}`]),
  ].join('');
  const upstream = packet.upstream.map((item) => `## ${item.title}\n${item.output}`).join('\n\n');
  const sections = [
    `# 上报包（第 ${depth + 1} 级）`,
    `## 节点：${packet.nodeTitle}`,
    `## 它的角色\n${packet.role}`,
    `## 它的任务\n${packet.task}`,
    ...(upstream === '' ? [] : ['## 它拿到的上游输入', upstream]),
    `## 它停下来的原因\n${packet.reason}`,
    ...(packet.question !== undefined && packet.question !== '' ? ['## 它请示的问题', packet.question] : []),
    `## 它已经尝试了什么\n${packet.attempted}`,
    ...(packet.partialOutput !== undefined && packet.partialOutput !== '' ? ['## 它目前的部分产出', packet.partialOutput] : []),
    '',
    '# 你要做的决定',
    '在最终回复的最末尾追加一个决定块，格式严格如下（一个占位符都不要少）：',
    '<<<DECISION',
    '{"action": "guide | reassign | give_up", "guidance": "…", "model": "…", "role": "…", "task": "…", "reason": "…"}',
    'DECISION>>>',
    '三行缺一不可（开头 <<<DECISION、一行 JSON、最后一行 DECISION>>>）；闭合标记之后不要再写任何内容。',
    'action 三选一，只带用到的字段：',
    '- guide：给它一条能立刻执行的指导（guidance，具体、可操作，≤ 2000 字）。适合缺信息但你能补、方向偏离、方法不对。',
    '- reassign：换配置重跑——可改 model / role / task（留空 = 不变）。适合它能力或角色不适合这个任务。',
    '- give_up：你判断这个问题只能由人（或更高层）决定，reason 写清为什么。**如果它请示的问题本质是需要人拍板（需求确认、方案选择、风险接受），选 give_up。**',
    '块之前可以用一两句话说明你的判断；不要编造上游没有的事实。',
  ];
  return { system: role, user: sections.join('\n') };
}

/**
 * Shorten a provider failure for an escalation reason: keep the code and the gist, drop the JSON
 * envelope and request ids (the full text stays in the supervisor's own transcript).
 */
export function briefFailure(text: string): string {
  // `describeAgentError` appends the code as ` (CODE)`; a provider body may follow the status.
  let t = text.trim().replace(/\s*\([A-Z0-9_]+\)\s*$/, (code) => code).trim();
  const suffix = t.match(/\s*\(([A-Z0-9_]+)\)$/);
  const codeSuffix = suffix?.[1] ?? '';
  if (suffix !== null) t = t.slice(0, suffix.index).trim();
  // `429 {"type":"error","error":{"type":"rate_limit_error","code":"1308","message":"[…重置。][id]"},"request_id":"…"}`
  const match = t.match(/\b(\d{3})\s*(\{.*\})\s*$/s);
  if (match !== null) {
    try {
      const body = JSON.parse(match[2] as string) as { error?: { type?: string; code?: string; message?: string } };
      const message = (body.error?.message ?? '').replace(/\[\w{20,}\]/g, '').trim();
      t = `${match[1]} ${body.error?.type ?? ''}${body.error?.code ? `(${body.error.code})` : ''} ${message}`.replace(/\s+/g, ' ').trim();
    } catch {
      t = `${match[1]} ${t.slice(0, 200)}`;
    }
  }
  if (codeSuffix !== '' && !t.includes(codeSuffix)) t = `${t} (${codeSuffix})`;
  return t.length > 300 ? `${t.slice(0, 300)}…` : t;
}

/**
 * Ask the AI layer for a decision. Returns the decision, or a `give_up` carrying why there is none.
 * The caller records the outcome on the escalation either way. `spec.model` already carries the
 * node's override when it has one (the runner resolves precedence).
 */
export async function supervisorDecide(spawner: Spawner, spec: Omit<DecisionSpec, 'system' | 'user'>, layer: EscalationLayer, packet: EscalationPacket, notes = ''): Promise<{ decision: EscalationDecision; supervisorSessionId?: string }> {
  const prompt = supervisorPrompt(layer, packet, packet.layer, notes);
  try {
    const handle = await spawner.decide({ ...spec, system: prompt.system, user: prompt.user });
    const outcome: DecisionOutcome = await handle.decision;
    if (outcome.decision !== undefined) return { decision: outcome.decision, supervisorSessionId: handle.childId };
    const why = outcome.stopReason === 'completed' ? '监督者未给出有效决定' : `监督者未完成（${outcome.stopReason}${outcome.diagnostic ? `：${briefFailure(outcome.diagnostic)}` : ''}）`;
    return { decision: { action: 'give_up', reason: why }, supervisorSessionId: handle.childId };
  } catch (error) {
    const detail = error instanceof SpawnError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
    return { decision: { action: 'give_up', reason: `监督者无法启动（${briefFailure(detail)}）` } };
  }
}
