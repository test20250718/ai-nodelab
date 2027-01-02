/**
 * formatGuide.ts — the node-graph format described FOR a model, generated FROM the catalog so the
 * description can never drift from the implementation (S6-4). Returned by the `ai_node_graph`
 * tool's `describe` action; the Client's import dialog reuses the same rules for its error text.
 */
import { NODE_CATALOG } from './catalog.ts';
import type { GraphNode, NodeOp } from './types.ts';
import { NODE_OPS } from './types.ts';

/** Per-op field documentation, in the order a model should write them. Types are prose, not JSON Schema. */
const FIELD_DOCS: Record<NodeOp, readonly { name: string; type: string; doc: string; required?: boolean }[]> = {
  input: [
    { name: 'value', type: 'string', doc: '默认值（运行前用户可在运行对话框里改）' },
    { name: 'placeholder', type: 'string', doc: '输入框占位提示' },
  ],
  agent: [
    { name: 'role', type: 'string', doc: '系统提示前导（人设）', required: true },
    { name: 'task', type: 'string', doc: '任务提示词模板；用 {{nX}} 引用上游节点的产出（只能引用直接上游）；用 {{me}} 指代本节点将要提交的产出，用它描述产出的形状/范围/格式（例如「{{me}} = 不超过 500 字的 markdown，含结论和证据」）。要让人拍板的事项写成单独一行 `@ask 问题`，AI 到那一步会上报问人，而不是自行决定', required: true },
    { name: 'model', type: 'string', doc: '模型 id；"" = 继承编排会话的模型' },
    { name: 'preset', type: 'string', doc: '工具集（agent preset）id；"" = 继承' },
    { name: 'parallelSafe', type: 'boolean', doc: 'true 时可与同层其它 parallelSafe 节点并行运行（只读任务才设 true）' },
    { name: 'readOnly', type: 'boolean', doc: 'true 时本节点只读：提示词要求它不改任何文件、不建分支、不提交。分析 / 确认 / 审查类节点应设 true，实现类节点保持 false' },
    { name: 'autoAnswerMinutes', type: 'number | null', doc: '人多久没答复就按你的推荐继续（分钟）：不写 = 跟随冒泡链的设置；null = 不限时、一直等人；0 = 立即采纳。没有推荐的上报永远等人——所以必须由人拍板的事，不要写 recommend' },
    { name: 'budget', type: 'object', doc: '{ maxSteps, maxTokens, timeoutMs } 预算；超限自动上报到冒泡链。maxSteps / timeoutMs 填 0 = 不限制（难题可能跑几小时甚至几天）。maxTokens ≤ 65536' },
    { name: 'supervisor', type: 'object', doc: '{ enabled, model, notes }：上报时是否先由 AI 监督者裁决（默认 false，直接冒泡给人）' },
  ],
  output: [
    { name: 'template', type: 'string', doc: '汇总模板；"" = 按上游顺序拼接。可用 {{nX}}' },
  ],
  note: [
    { name: 'text', type: 'string', doc: '备注内容（画布批注，不执行）' },
  ],
};

/** A minimal, valid, runnable example the model can copy. */
export const FORMAT_EXAMPLE = {
  schema: 'ai-node.graph/1',
  name: '示例：翻译并润色',
  nodes: [
    { id: 'n1', op: 'input', pos: [0, 40], title: '原文', args: { value: '', placeholder: '要翻译的文本' } },
    { id: 'n2', op: 'agent', pos: [226, 40], title: '翻译', args: { role: '你是资深译者。', task: '把 {{n1}} 翻译成英文，保持原意。' } },
    { id: 'n3', op: 'agent', pos: [452, 40], title: '润色', args: { role: '你是英文编辑。', task: '润色 {{n2}}，使其自然流畅。' } },
    { id: 'n4', op: 'output', pos: [678, 40], title: '结果', args: { template: '{{n3}}' } },
  ],
  edges: [
    { id: 'e1', from: 'n1', to: 'n2' },
    { id: 'e2', from: 'n2', to: 'n3' },
    { id: 'e3', from: 'n3', to: 'n4' },
  ],
};

/** The full format guide, ready to hand to a model as the `describe` reply. */
export function formatGuide(): string {
  const lines: string[] = [
    '# 节点图格式（ai-node.graph/1）',
    '',
    '一张图 = 一个 JSON 对象：`{ schema, name, nodes[], edges[], chain? }`。',
    '- `schema` 固定为 `"ai-node.graph/1"`。',
    '- `nodes[]`：每个节点 `{ id, op, pos: [x, y], title, args }`。`id` 用 `n1, n2, …`（字符串）。`pos` 是画布坐标；留 `[0,0]` 或重叠也行，保存时会自动分层布局。',
    '- `edges[]`：`{ id, from, to }`，`id` 用 `e1, e2, …`；`from` 必须是有输出的节点，`to` 必须能接收输入。不能成环。可选 `fromPort` / `toPort: { side, t }` 固定连线在卡片边框上的位置（side ∈ left/right/top/bottom，t 为沿边比例 0–1）；不写就自动取最近边。',
    '- `chain`（可选）：这张图的冒泡链覆盖；不写就用全局默认。一般不用写。',
    '',
    '## 节点类型（op）与 args',
  ];
  for (const op of NODE_OPS) {
    const spec = NODE_CATALOG[op];
    const ports = `${spec.minInputs === 0 ? '可无上游' : `至少 ${spec.minInputs} 个上游`}${spec.maxInputs === null ? '' : `，至多 ${spec.maxInputs} 个`}${spec.hasOutput ? '；有产出可供下游引用' : '；无产出'}`;
    lines.push(`### \`${op}\` — ${spec.label}（${ports}）`);
    for (const field of FIELD_DOCS[op]) {
      lines.push(`- \`${field.name}\` (${field.type})${field.required === true ? ' **必填**' : ''}：${field.doc}`);
    }
  }
  lines.push(
    '',
    '## 规则',
    '- 必须至少有一个 `output` 节点；每个 `agent` 必须有 `role` 和 `task`；孤立的 agent（无上游也无下游）不允许。',
    '- `{{nX}}` 只能引用**直接上游**节点的产出；引用下游或不存在的节点会校验失败。',
    '- `agent` 的 `task` 里引用上游是把上游产出拼进提示词；不写引用则该 agent 看不到上游。',
    '- 图在**用户点「运行」时**才会执行；保存只是存数据。',
    '',
    '## 最小可运行示例',
    '```json',
    JSON.stringify(FORMAT_EXAMPLE, null, 2),
    '```',
    '',
    '## 设计一张图的建议',
    '- 用 `input` 承接用户每次运行要改的内容；固定的背景知识直接写进 agent 的 `task` 或 `role`。',
    '- 一个 agent 只做一件事；把"分析 / 决策 / 执行 / 审校"拆成串联的节点，比一个大节点稳。',
    '- 需要人拍板的节点，在 `task` 里明确写"先确认再继续"——它会通过冒泡链弹窗问人。',
    '- 一个节点只做一件事：运行时每个节点会自动被告知它的上游和下游是谁，并被要求不替下游做事。任务里写清「产出是什么、到哪为止」（用 `{{me}}` 描述产出并限定篇幅）；分析 / 确认 / 审查类节点设 `readOnly: true`，免得它顺手把实现做了。',
    '- 并行只对只读任务有意义：分析类节点可设 `parallelSafe: true`。写入/修改类节点保持 false。',
  );
  return lines.join('\n');
}

/**
 * Where a graph's positions are unusable: several nodes share one spot (a model wrote `[0,0]`
 * everywhere). A single node at the origin is a legitimate position, not a layout trigger.
 */
export function needsLayout(nodes: readonly Pick<GraphNode, 'pos'>[]): boolean {
  const seen = new Set<string>();
  for (const node of nodes) {
    const key = `${node.pos[0]},${node.pos[1]}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
