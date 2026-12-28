/**
 * worklog.ts — the run-level shared work log (S8-2). A child records what it did through the
 * `worklog` tool; the runner appends it to `Run.worklog` and injects the log into every later
 * node's prompt. Nothing is enforced: the point is that a node never redoes work it can see.
 *
 * Tool registration mirrors `dsh-subagent/src/structured.ts` (`childCtx.tools.register`): the
 * child's own ctx is a fiber whose `tools` is in its inject list (the runtime registers
 * `structured_output` the same way). Unlike `structured_output`, `worklog` may be called many
 * times and never concludes the turn — but after the submission the runtime's guard blocks every
 * tool, so the prompt tells the child to log BEFORE submitting.
 */
import type { AgentCtxLike, Disposer } from './cordis-types.ts';
import { WORK_KINDS, type WorkEntry, type WorkKind } from '../shared/run-types.ts';
import type { NodeId } from '../../../graph-model/src/index.ts';

export const WORKLOG_TOOL = 'worklog';

/** Longest summary kept (code points); the model is told the limit. */
export const WORKLOG_SUMMARY_LIMIT = 200;
/** Newest entries injected into a prompt; older ones are still in the panel. */
export const WORKLOG_PROMPT_LIMIT = 40;

const PARAMETERS = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...WORK_KINDS], description: 'test | build | branch | edit | decision | note' },
    summary: { type: 'string', description: `One line, what was done (≤ ${WORKLOG_SUMMARY_LIMIT} chars), e.g. "cargo test — 42 passed" / "created branch feat/fix-preview @ abc1234"` },
    detail: { type: 'string', description: 'Optional: command output, decision rationale. Kept for the user; not shown to later nodes.' },
  },
  required: ['kind', 'summary'],
  additionalProperties: false,
} as const;

const DESCRIPTION = [
  'Record one thing you did in this run\'s shared work log, so later nodes do not redo it.',
  'Use it for: tests/builds you ran (with the result), branches you created, files you changed, decisions you made.',
  'This does NOT finish your turn: when everything is done you must still call structured_output (outcome done/escalate) as your last step — logging is not submitting.',
].join(' ');

/** Defensive read of the tool arguments; anything malformed is an argument error the model retries. */
function parseEntryArgs(args: unknown, by: NodeId, byTitle: string): WorkEntry {
  const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  const kind = WORK_KINDS.includes(a.kind as WorkKind) ? (a.kind as WorkKind) : undefined;
  const summary = typeof a.summary === 'string' ? a.summary.trim() : '';
  if (kind === undefined) throw new Error(`worklog: kind must be one of ${WORK_KINDS.join(', ')}`);
  if (summary === '') throw new Error('worklog: summary is required');
  const chars = Array.from(summary);
  const detail = typeof a.detail === 'string' && a.detail.trim() !== '' ? a.detail.trim() : undefined;
  return {
    at: Date.now(),
    by,
    byTitle,
    kind,
    summary: chars.length > WORKLOG_SUMMARY_LIMIT ? `${chars.slice(0, WORKLOG_SUMMARY_LIMIT).join('')}…` : summary,
    ...(detail !== undefined ? { detail } : {}),
  };
}

export interface WorklogToolDeps {
  nodeId: NodeId;
  nodeTitle: string;
  /** Receives each well-formed entry (the runner appends it to the run). */
  onEntry(entry: WorkEntry): void;
}

/**
 * Register `worklog` on one child agent. Returns the disposer (also registered on the child's ctx
 * so an `agent/disposed` unwinds it). `ctx.tools` must be in the child fiber's inject list — the
 * runtime guarantees it for schema children; if it is missing the tool is simply not offered.
 */
export function makeWorklogTool(ctx: AgentCtxLike & { tools?: { register(definition: unknown): () => void } }, deps: WorklogToolDeps): Disposer | null {
  if (ctx.tools === undefined || typeof ctx.tools.register !== 'function') return null;
  let count = 0;
  const off = ctx.tools.register({
    name: WORKLOG_TOOL,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean', const: true }, count: { type: 'number' } }, required: ['ok', 'count'], additionalProperties: false },
      // The tool result nudges the model back to the submission: 2026-12-28 — six of six nodes
      // logged diligently and then ended their turn without calling structured_output (NO_SUBMIT).
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: `Recorded in the work log (entry #${String((value as { count?: number }).count ?? '')}). Remember: logging does not end your turn — call structured_output when your work is done.` }],
    },
    execute(args: unknown): Promise<{ ok: true; count: number }> {
      deps.onEntry(parseEntryArgs(args, deps.nodeId, deps.nodeTitle));
      count += 1;
      return Promise.resolve({ ok: true, count });
    },
  });
  return off;
}

/** The prompt block: the rules, then the newest entries as a list (empty log → rules only). */
export function renderWorklog(entries: readonly WorkEntry[] | undefined): string {
  const rules = [
    '# 工作记录（本次运行里前面节点已做的事）',
    `开工前先看下面的记录：**已完成的事不要重做**（跑过的测试/构建、建过的分支、改过的文件、做过的决定）。确实有理由重做时，先说明为什么要重做。`,
    `你做完一件值得记录的事（跑了测试、建了分支、改了文件、做了决定），立刻调用 \`worklog\` 工具记一笔（kind + 一行 summary，可附 detail）；**必须在提交 structured_output 之前记**，提交后工具不可用。`,
  ];
  const list = entries ?? [];
  if (list.length === 0) return rules.join('\n');
  const shown = list.slice(-WORKLOG_PROMPT_LIMIT);
  const skipped = list.length - shown.length;
  const lines = shown.map((e) => `- [${e.kind}] ${e.byTitle || e.by}：${e.summary}`);
  return [...rules, '', skipped > 0 ? `（更早的 ${skipped} 条略）` : '', ...lines].filter((l) => l !== '').join('\n');
}
