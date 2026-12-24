/**
 * Node catalog: everything the editor and runner need to know about each `NodeOp`
 * (label, palette group, socket limits, default args, card summary rows).
 */
import type { AgentArgs, ArgsFor, GraphNode, NodeArgs, NodeGroup, NodeOp } from './types.ts';
import { NODE_OPS } from './types.ts';

export interface OpSpec {
  readonly op: NodeOp;
  /** Default node title and palette label (Chinese; UI chrome labels still go through locale). */
  readonly label: string;
  readonly group: NodeGroup;
  readonly minInputs: number;
  /** null = unbounded fan-in. */
  readonly maxInputs: number | null;
  readonly hasOutput: boolean;
  readonly defaultArgs: () => NodeArgs;
  /** Card summary rows (design-time). `upstreamCount` specialises the `output` row. */
  readonly summarize: (node: GraphNode, upstreamCount?: number) => string[];
}

const DEFAULT_MAX_STEPS = 40;
const DEFAULT_MAX_TOKENS = 200_000;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;

export const DEFAULT_AGENT_BUDGET = {
  maxSteps: DEFAULT_MAX_STEPS,
  maxTokens: DEFAULT_MAX_TOKENS,
  timeoutMs: DEFAULT_TIMEOUT_MS,
} as const;

export function defaultAgentArgs(): AgentArgs {
  return {
    role: '',
    task: '',
    model: '',
    preset: '',
    budget: { ...DEFAULT_AGENT_BUDGET },
    parallelSafe: false,
  };
}

/** Truncate to `max` code points, appending an ellipsis when something was cut. */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max).join('') + '…';
}

const summarizeAgent = (args: AgentArgs): string[] => [
  args.role.trim() ? truncate(args.role, 18) : '（未设置角色）',
  args.task.trim() ? truncate(args.task, 24) : '（未设置任务）',
  args.model.trim() || '继承模型',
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
      return [args.value.trim() ? truncate(args.value, 24) : '（未填写）'];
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
      upstreamCount === undefined ? '汇总上游产出' : `汇总 ${upstreamCount} 个上游`,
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
      return [args.text.trim() ? truncate(args.text, 24) : '（空备注）'];
    },
  },
};

export function isNodeOp(value: unknown): value is NodeOp {
  return typeof value === 'string' && (NODE_OPS as readonly string[]).includes(value);
}

export function specOf(op: NodeOp): OpSpec {
  return NODE_CATALOG[op];
}
