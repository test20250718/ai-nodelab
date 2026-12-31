import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Graph, GraphNodeOf, Result } from '../src/index.ts';
import {
  PARALLEL_SAFE_REQUIREMENT,
  READ_ONLY_REQUIREMENT,
  addNode,
  buildPrompt,
  connect,
  createGraph,
  defaultAgentArgs,
  disconnect,
  flowNeighbours,
  flowPosition,
  fromJSON,
  serialize,
  taskBrief,
  updateNode,
  batchLine,
  renderBatchContext,
} from '../src/index.ts';

function ok<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

describe('batch context block (S11-5)', () => {
  test('names the position on the list, lists the earlier requirements with a PR link or their first line, and carries the previous summary', () => {
    const first = renderBatchContext({ label: '批量搬运', index: 1, total: 3, earlier: [] });
    assert.match(first, /^# 批量上下文\n这是需求队列「批量搬运」的第 1 条（开始时共 3 条；前面完成 0、失败或中止 0）。\n前面还没有处理过其它需求。/);
    assert.ok(!first.includes('交付摘要'), 'nothing to carry on the first requirement');
    const third = renderBatchContext({
      label: '批量搬运', index: 3, total: 3,
      earlier: [
        { title: '命令 sweep', state: 'done', line: batchLine('分支 feat/sweep\nPR https://github.com/x/y/pull/45 → main\n其它说明很长很长') },
        { title: '命令 revolve', state: 'failed', line: batchLine('cargo: locked') },
      ],
      previousSummary: '## 交付摘要\n失败原因…',
    });
    assert.match(third, /第 3 条（开始时共 3 条；前面完成 1、失败或中止 1）。/);
    assert.match(third, /- 「命令 sweep」— 完成 · https:\/\/github\.com\/x\/y\/pull\/45/, 'a PR link stands for the whole output');
    assert.match(third, /- 「命令 revolve」— 失败 · cargo: locked/);
    assert.match(third, /上一条的交付摘要（可能已截断）：\n## 交付摘要\n失败原因…/);
    assert.match(third, /现状仍要重新核对/);
    assert.equal(batchLine('   '), '');
    assert.equal(batchLine(`x${'y'.repeat(200)}`).length, 121, 'a long first line is cut');
    assert.equal(batchLine('see https://git.example/org/repo/pull/7/files for details'), 'https://git.example/org/repo/pull/7', 'the link is taken without the trailing path');
  });

  test('buildPrompt places the block between the position and the output requirement, and omits it for a hand-started run', () => {
    const node = agent(flow(), 'n3');
    const withBatch = buildPrompt(node, { upstream: [], position: '# 你在这条流程里的位置\n…', batch: '# 批量上下文\n第 2 条' });
    const order = ['# 任务', '# 你在这条流程里的位置', '# 批量上下文', '# 产出要求'].map((heading) => withBatch.user.indexOf(heading));
    assert.ok(order.every((at) => at >= 0) && order.every((at, index) => index === 0 || at > order[index - 1]!), order.join(','));
    const plain = buildPrompt(node, { upstream: [] });
    assert.ok(!plain.user.includes('# 批量上下文'));
    assert.ok(!buildPrompt(node, { upstream: [], batch: '   ' }).user.includes('# 批量上下文'), 'a blank block is dropped');
  });
});

/** n1 input「需求」 → n2 agent「澄清」(read-only) → n3 agent「实现」 → n4 output. */
function flow(): Graph {
  let g = ok(addNode(createGraph('f', 1), 'input', [0, 0], 1)).graph;
  const clarify = ok(addNode(g, 'agent', [0, 0], 1));
  g = updateNode(clarify.graph, clarify.node.id, { title: '澄清', args: { ...clarify.node.args, role: 'r', task: '读需求 {{n1}}，列出疑问。\n@ask 确认理解', readOnly: true } }, 1);
  const build = ok(addNode(g, 'agent', [0, 0], 1));
  g = updateNode(build.graph, build.node.id, { title: '实现', args: { ...build.node.args, role: 'r', task: '1. 按清单写代码：{{me}} = 实现说明' } }, 1);
  g = ok(addNode(g, 'output', [0, 0], 1)).graph;
  g = ok(connect(g, 'n1', 'n2', 1));
  g = ok(connect(g, 'n2', 'n3', 1));
  g = ok(connect(g, 'n3', 'n4', 1));
  return g;
}

const agent = (g: Graph, id: string): GraphNodeOf<'agent'> => g.nodes.find((node) => node.id === id) as GraphNodeOf<'agent'>;

describe('flow position and read-only nodes (D13, 2026-12-30)', () => {
  test('flowNeighbours lists the executable upstream and downstream of a node, each with a one-line brief', () => {
    const g = flow();
    assert.deepEqual(flowNeighbours(g, 'n1'), { upstream: [], downstream: [{ nodeId: 'n2', title: '澄清', op: 'agent', brief: '读需求 ，列出疑问。' }] });
    const mid = flowNeighbours(g, 'n2');
    assert.deepEqual(mid.upstream, [{ nodeId: 'n1', title: '输入', op: 'input', brief: '描述这项输入…' }], 'an input is described by its placeholder');
    assert.deepEqual(mid.downstream, [{ nodeId: 'n3', title: '实现', op: 'agent', brief: '1. 按清单写代码： = 实现说明' }]);
    assert.deepEqual(flowNeighbours(g, 'n4').upstream.map((node) => node.nodeId), ['n3']);
    assert.deepEqual(flowNeighbours(g, 'n4').downstream, []);
  });

  test('taskBrief takes the first working line: markers dropped, @ask and blank lines skipped, long lines clipped', () => {
    assert.equal(taskBrief('@ask 先问人\n\n1. 修复 {{n1}} 里的 {{me}}\n2. 后续'), '1. 修复 里的');
    assert.equal(taskBrief('@ask 只有一个问题'), '');
    assert.equal(taskBrief(''), '');
    const long = taskBrief('x'.repeat(80), 10);
    assert.equal(long.length, 11);
    assert.ok(long.endsWith('…'));
  });

  test('flowPosition tells a middle node who takes over and not to do their work; the last node to finish the job', () => {
    const g = flow();
    const mid = flowPosition(g, 'n2');
    assert.match(mid, /^# 你在这条流程里的位置\n上游（它们的产出已经提供给你）：「输入」。\n下游（它们会接手你的产出）：\n- 「实现」：1\. 按清单写代码： = 实现说明\n/);
    assert.match(mid, /不要替它做/);
    assert.ok(!mid.includes('最后一个节点'), 'a node with an agent downstream is not the last one');
    const last = flowPosition(g, 'n3');
    assert.match(last, /上游（它们的产出已经提供给你）：「澄清」。/);
    assert.match(last, /你是这条流程的最后一个节点/);
    assert.ok(!last.includes('不要替它做'), 'the last node has nobody to leave work to');
    assert.match(flowPosition(g, 'n1'), /你没有上游：这条流程从你这里开始。/, 'the first node has no upstream');
  });

  test('neighbours are described by the graph as saved NOW, while the topology stays the snapshot (S8-5)', () => {
    const snapshot = flow();
    // After the run started the downstream node was renamed and its task rewritten, and the edge to it was even removed.
    let latest = updateNode(snapshot, 'n3', { title: '开发', args: { ...agent(snapshot, 'n3').args, task: '写代码并自测' } }, 2);
    latest = disconnect(latest, 'n2', 'n3', 2);
    const text = flowPosition(snapshot, 'n2', latest);
    assert.match(text, /- 「开发」：写代码并自测/, 'current title and brief, not the snapshot\'s');
    assert.ok(!text.includes('最后一个节点'), 'who is downstream is decided by the snapshot\'s edges');
  });

  test('buildPrompt puts the position between the upstream inputs and the output requirement; without one there is no section', () => {
    const g = flow();
    const node = agent(g, 'n2');
    const prompt = buildPrompt(node, { upstream: [{ nodeId: 'n1', title: '需求', output: 'x' }], position: flowPosition(g, 'n2') });
    const at = (marker: string): number => prompt.user.indexOf(marker);
    assert.ok(at('# 上游输入') < at('# 你在这条流程里的位置') && at('# 你在这条流程里的位置') < at('# 产出要求'), 'task · upstream · position · output rules');
    assert.ok(at('# 产出要求') < at('# 只读节点'), 'the read-only rule closes the prompt');
    assert.ok(prompt.user.includes(READ_ONLY_REQUIREMENT), 'the node is readOnly');
    assert.ok(!buildPrompt(node, { upstream: [] }).user.includes('你在这条流程里的位置'), 'no position supplied → no section (older callers and tests)');
  });

  test('a read-only node is told not to write; a parallelSafe one carries only the stricter parallel rule', () => {
    const g = flow();
    const writer = buildPrompt(agent(g, 'n3'), { upstream: [] });
    assert.ok(!writer.user.includes(READ_ONLY_REQUIREMENT) && !writer.user.includes(PARALLEL_SAFE_REQUIREMENT), 'an implementer is neither');
    const readOnly = updateNode(g, 'n3', { args: { ...agent(g, 'n3').args, readOnly: true } }, 2);
    assert.ok(buildPrompt(agent(readOnly, 'n3'), { upstream: [] }).user.includes(READ_ONLY_REQUIREMENT));
    const both = updateNode(readOnly, 'n3', { args: { ...agent(readOnly, 'n3').args, parallelSafe: true } }, 3);
    const prompt = buildPrompt(agent(both, 'n3'), { upstream: [] }).user;
    assert.ok(prompt.includes(PARALLEL_SAFE_REQUIREMENT) && !prompt.includes(READ_ONLY_REQUIREMENT), 'one no-writes rule, not two');
    assert.equal((prompt.match(/# 只读节点/g) ?? []).length, 0);
  });

  test('readOnly is off by default, absent on graphs saved before it, and a non-boolean is ignored', () => {
    assert.equal(defaultAgentArgs().readOnly, false);
    const raw = JSON.parse(serialize(flow())) as { nodes: Array<{ id: string; op: string; args: Record<string, unknown> }> };
    for (const node of raw.nodes) if (node.op === 'agent') delete node.args.readOnly;
    const old = fromJSON(raw);
    assert.equal(agent(old, 'n2').args.readOnly, false, 'an old graph loads with the guard off');
    raw.nodes[1]!.args.readOnly = true;
    raw.nodes[2]!.args.readOnly = 'yes';
    const mixed = fromJSON(raw);
    assert.equal(agent(mixed, 'n2').args.readOnly, true);
    assert.equal(agent(mixed, 'n3').args.readOnly, false);
  });
});
