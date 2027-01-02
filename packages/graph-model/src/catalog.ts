/**
 * Node catalog: everything the editor and runner need to know about each `NodeOp`
 * (label, palette group, socket limits, default args, card summary rows).
 */
import type { AgentArgs, ArgsFor, GraphNode, NodeArgs, NodeGroup, NodeOp } from './types.ts';
import { NODE_OPS } from './types.ts';

/**
 * One card summary row (design-time). Either literal text from the graph, or a placeholder the
 * Client localises (`key`; `count` for the output row). The catalog stays locale-free (S7-1).
 */
export type SummaryRow = { text: string } | { key: SummaryKey; count?: number };
export type SummaryKey = 'unsetRole' | 'unsetTask' | 'inheritModel' | 'unfilled' | 'emptyNote' | 'outputCount' | 'noUpstream';

export interface OpSpec {
  readonly op: NodeOp;
  /** Default node title and palette label (Chinese data stored in graphs; the Client shows the localized `op.*` label until the user renames). */
  readonly label: string;
  readonly group: NodeGroup;
  readonly minInputs: number;
  /** null = unbounded fan-in. */
  readonly maxInputs: number | null;
  readonly hasOutput: boolean;
  readonly defaultArgs: () => NodeArgs;
  /** Card summary rows (design-time). `upstreamCount` specialises the `output` row. */
  readonly summarize: (node: GraphNode, upstreamCount?: number) => SummaryRow[];
}

/**
 * Default step budget of an agent node. 2026-12-27: 40 was too small for real multi-step work → 400.
 * 2026-01-02 (user): a queue item parked at 02:56→04:56 on the 2 h limit of a node that was simply
 * slow, and real problems take "hours, sometimes days" → **no limit by default** (0). A node can still
 * set its own guard in the property panel; the repeat-call guard catches stuck loops either way.
 * `MAX_STEPS_LIMIT` only caps an explicit number.
 */
export const DEFAULT_MAX_STEPS = 0;
export const MAX_STEPS_LIMIT = 10_000;
/**
 * Per-request output budget of an agent node. A provider rejects `max_tokens` above its own cap
 * with a 400 before the model runs (glm routes: 131072 — seen 2026-12-25 with 200000, F67), and
 * the catalog does not disclose that cap, so the default stays under the lowest known route cap.
 * A node's whole output is far smaller than this anyway.
 */
export const SAFE_MAX_TOKENS = 65_536;
const DEFAULT_MAX_TOKENS = SAFE_MAX_TOKENS;
/**
 * Default wall-clock budget of an agent node. 2026-12-27: 20 min → 2 h. 2026-01-02 (user): no limit
 * by default (0) — a hard node legitimately runs for hours, and an unattended run must not park on
 * a budget escalation at night. A node can still set its own limit in the property panel.
 */
export const DEFAULT_TIMEOUT_MS = 0;

export const DEFAULT_AGENT_BUDGET = {
  maxSteps: DEFAULT_MAX_STEPS,
  maxTokens: DEFAULT_MAX_TOKENS,
  timeoutMs: DEFAULT_TIMEOUT_MS,
} as const;

/** Largest `maxTokens` a node may ask for; `validateGraph` reports anything above as an issue. */
export function isBudgetMaxTokensAllowed(maxTokens: number): boolean {
  return Number.isInteger(maxTokens) && maxTokens >= 0 && maxTokens <= SAFE_MAX_TOKENS;
}

export function defaultAgentArgs(): AgentArgs {
  return {
    role: '',
    task: '',
    model: '',
    preset: '',
    budget: { ...DEFAULT_AGENT_BUDGET },
    parallelSafe: false,
    readOnly: false,
    supervisor: { ...DEFAULT_SUPERVISOR_CONFIG },
  };
}

/** Supervisors are opt-in per node (2026-12-25 user decision): off, inherit the chain's model, no notes. */
export const DEFAULT_SUPERVISOR_CONFIG = { enabled: false, model: '', notes: '' } as const;

/** Truncate to `max` code points, appending an ellipsis when something was cut. */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max).join('') + '…';
}

const summarizeAgent = (args: AgentArgs): SummaryRow[] => [
  args.role.trim() ? { text: truncate(args.role, 18) } : { key: 'unsetRole' },
  args.task.trim() ? { text: truncate(args.task, 24) } : { key: 'unsetTask' },
  args.model.trim() ? { text: args.model } : { key: 'inheritModel' },
];

export const NODE_CATALOG: Readonly<Record<NodeOp, OpSpec>> = {
  input: {
    op: 'input',
    label: '输入',
    group: 'source',
    minInputs: 0,
    maxInputs: 0,
    hasOutput: true,
    defaultArgs: () => ({ value: '', placeholder: '描述这项输入…' }),
    summarize: (node) => {
      const args = node.args as ArgsFor<'input'>;
      return [args.value.trim() ? { text: truncate(args.value, 24) } : { key: 'unfilled' }];
    },
  },
  agent: {
    op: 'agent',
    label: 'AI 代理',
    group: 'ai',
    minInputs: 0,
    maxInputs: null,
    hasOutput: true,
    defaultArgs: defaultAgentArgs,
    summarize: (node) => summarizeAgent(node.args as ArgsFor<'agent'>),
  },
  output: {
    op: 'output',
    label: '输出',
    group: 'result',
    minInputs: 1,
    maxInputs: null,
    hasOutput: false,
    defaultArgs: () => ({ template: '' }),
    summarize: (_node, upstreamCount) => [
      upstreamCount === undefined || upstreamCount === 0 ? { key: 'noUpstream' } : { key: 'outputCount', count: upstreamCount },
    ],
  },
  note: {
    op: 'note',
    label: '备注',
    group: 'aux',
    minInputs: 0,
    maxInputs: 0,
    hasOutput: false,
    defaultArgs: () => ({ text: '' }),
    summarize: (node) => {
      const args = node.args as ArgsFor<'note'>;
      return [args.text.trim() ? { text: truncate(args.text, 24) } : { key: 'emptyNote' }];
    },
  },
};

export function isNodeOp(value: unknown): value is NodeOp {
  return typeof value === 'string' && (NODE_OPS as readonly string[]).includes(value);
}

export function specOf(op: NodeOp): OpSpec {
  return NODE_CATALOG[op];
}
