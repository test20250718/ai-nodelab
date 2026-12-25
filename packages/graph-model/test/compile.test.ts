import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Graph, GraphNodeOf, Result } from '../src/index.ts';
import {
  GraphError,
  NODE_OUTPUT_SCHEMA,
  addNode,
  buildPlan,
  buildPrompt,
  clampText,
  collectRefs,
  connect,
  createGraph,
  OUTPUT_REQUIREMENT,
  parseNodeOutput,
  renderOutput,
  resolveTemplate,
  topoOrder,
  updateNode,
} from '../src/index.ts';

function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

const FIXED_NOW = 1_700_000_000_000;

function agentGraph() {
  let g = createGraph('t', FIXED_NOW);
  g = unwrap(addNode(g, 'input', [0, 0], FIXED_NOW)).graph;   // n1
  g = unwrap(addNode(g, 'agent', [0, 0], FIXED_NOW)).graph;   // n2
  g = unwrap(addNode(g, 'output', [0, 0], FIXED_NOW)).graph;  // n3
  g = unwrap(connect(g, 'n1', 'n2', FIXED_NOW));
  g = unwrap(connect(g, 'n2', 'n3', FIXED_NOW));
  g = updateNode(g, 'n2', { title: 'Planner', args: { ...g.nodes[1]!.args, role: 'You plan.', task: 'Plan from {{n1}}' } }, FIXED_NOW);
  g = updateNode(g, 'n1', { title: 'Brief', args: { ...g.nodes[0]!.args, value: 'build a boat' } }, FIXED_NOW);
  return g;
}

function diamond(): Graph {
  let g = createGraph('d', FIXED_NOW);
  for (let i = 0; i < 4; i++) g = unwrap(addNode(g, i === 0 ? 'input' : i === 3 ? 'output' : 'agent', [0, 0], FIXED_NOW)).graph;
  for (const [from, to] of [['n1', 'n2'], ['n1', 'n3'], ['n2', 'n4'], ['n3', 'n4']] as const) {
    g = unwrap(connect(g, from, to, FIXED_NOW));
  }
  return g;
}

describe('topoOrder / buildPlan', () => {
  test('chain: three waves of one node each; notes are skipped', () => {
    let g = agentGraph();
    g = unwrap(addNode(g, 'note', [0, 0], FIXED_NOW)).graph; // n4, not executable
    const plan = buildPlan(g);
    assert.deepEqual(plan.order.map((p) => [p.nodeId, p.wave]), [['n1', 0], ['n2', 1], ['n3', 2]]);
    assert.equal(plan.waves.length, 3);
    assert.ok(plan.waves.every((wave) => wave.length === 1));
    assert.deepEqual(plan.order[1]?.upstream, ['n1']);
  });

  test('diamond: d is in the third wave; wave 1 lists b before c', () => {
    const plan = buildPlan(diamond());
    assert.deepEqual(plan.waves.map((w) => w.map((p) => p.nodeId)), [['n1'], ['n2', 'n3'], ['n4']]);
    assert.equal(plan.order.find((p) => p.nodeId === 'n4')?.wave, 2);
  });

  test('cycle → CYCLE from topoOrder and from buildPlan', () => {
    const g = { ...diamond(), edges: [...diamond().edges, { id: 'e9', from: 'n4', to: 'n1' }] } as Graph;
    assert.equal(topoOrder(g).ok, false);
    assert.throws(() => buildPlan(g), (error: unknown) => error instanceof GraphError && error.code === 'CYCLE');
  });
});

describe('templates', () => {
  test('collectRefs and resolveTemplate handle whitespace, .output, duplicates, and unknown ids', () => {
    const text = 'a {{n1}} b {{ n2.output }} c {{n1}} d {{n9}}';
    assert.deepEqual(collectRefs(text), ['n1', 'n2', 'n9']);
    const r = resolveTemplate(text, { n1: 'ONE', n2: 'TWO' });
    assert.equal(r.text, 'a ONE b TWO c ONE d {{n9}}');
    assert.deepEqual(r.missing, ['n9']);
    assert.deepEqual(resolveTemplate('no refs {{ not-a-node }}', {}).missing, []);
  });

  test('clampText keeps head and tail with a marker', () => {
    const long = 'x'.repeat(100);
    const clamped = clampText(long, 20);
    assert.ok(clamped.includes('已截断 80 字'));
    assert.ok(clamped.startsWith('x'.repeat(14)), 'head = 70% of the limit');
    assert.ok(clamped.endsWith('x'.repeat(6)), 'tail = the rest');
    assert.equal(clampText('short', 20), 'short');
  });
});

describe('buildPrompt', () => {
  test('layout: # 任务, # 上游输入 (sorted), # 产出要求; role is the system prompt', () => {
    const g = agentGraph();
    const node = g.nodes[1]!;
    assert.equal(node.op, 'agent');
    if (node.op !== 'agent') throw new Error('unreachable');
    const prompt = buildPrompt(node, { upstream: [{ nodeId: 'n1', title: 'Brief', output: 'build a boat' }], chainHint: '上级指导：先列提纲' });
    assert.equal(prompt.system, 'You plan.');
    assert.ok(prompt.user.includes('# 任务\nPlan from build a boat'));
    assert.ok(prompt.user.includes('# 上游输入\n## Brief\nbuild a boat'));
    assert.ok(prompt.user.includes('# 产出要求'));
    assert.ok(prompt.user.endsWith('上级指导：先列提纲'));
    assert.ok(prompt.user.indexOf('# 任务') < prompt.user.indexOf('# 上游输入'));
    assert.ok(prompt.user.indexOf('# 上游输入') < prompt.user.indexOf('# 产出要求'));
  });

  test('no upstream → no 上游输入 section; empty role falls back to the default system prompt', () => {
    const base = agentGraph().nodes[1]!;
    assert.equal(base.op, 'agent');
    if (base.op !== 'agent') throw new Error('unreachable');
    const node: GraphNodeOf<'agent'> = { ...base, args: { ...base.args, role: '', task: 'standalone' } };
    const prompt = buildPrompt(node, { upstream: [] });
    assert.ok(!prompt.user.includes('# 上游输入'));
    assert.ok(prompt.user.includes('# 任务\nstandalone'));
    assert.ok(prompt.system.length > 0);
  });
});

describe('renderOutput / parseNodeOutput', () => {
  test('default concatenation in upstream order; template uses resolveTemplate', () => {
    const g = diamond();
    const output = g.nodes[3]!;
    assert.equal(output.op, 'output');
    if (output.op !== 'output') throw new Error('unreachable');
    const rendered = renderOutput(g, output, { n2: 'B', n3: 'C' });
    assert.equal(rendered.text, `## ${g.nodes[1]!.title}\nB\n\n## ${g.nodes[2]!.title}\nC`);
    assert.deepEqual(rendered.missing, []);
    const templated = renderOutput(g, { ...output, args: { template: 'B={{n2}} C={{n3}}' } }, { n2: 'B', n3: 'C' });
    assert.equal(templated.text, 'B=B C=C');
    const partial = renderOutput(g, output, { n2: 'B' });
    assert.deepEqual(partial.missing, ['n3']);
  });

  test('parseNodeOutput is defensive', () => {
    assert.deepEqual(parseNodeOutput({ outcome: 'done', text: 'ok' }), { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' });
    assert.deepEqual(parseNodeOutput({ outcome: 'escalate', reason: 'stuck', attempted: 'tried', partial: 'half' }), { outcome: 'escalate', text: '', reason: 'stuck', attempted: 'tried', partial: 'half', question: '' });
    assert.equal(parseNodeOutput(undefined).outcome, 'escalate');
    assert.equal(parseNodeOutput({ outcome: 'escalate' }).reason, '子代理未给出原因');
    assert.equal(parseNodeOutput({ outcome: 'weird', text: 'x' }).partial, 'x', 'unknown outcome escalates and keeps the text as partial');
    assert.deepEqual(NODE_OUTPUT_SCHEMA.required, ['outcome']);
    // A question makes the escalation a request for a decision (F64); it doubles as the reason.
    assert.deepEqual(parseNodeOutput({ outcome: 'escalate', question: '确认这份需求？' }), { outcome: 'escalate', text: '', reason: '确认这份需求？', attempted: '', partial: '', question: '确认这份需求？' });
    assert.equal(parseNodeOutput({ outcome: 'done', text: 'x', question: 'ignored' }).question, '', 'a done outcome never carries a question');
    assert.equal(NODE_OUTPUT_SCHEMA.properties.question.type, 'string');
    assert.match(OUTPUT_REQUIREMENT, /question/);
    assert.match(OUTPUT_REQUIREMENT, /不要用 ask_user_question/);
  });
});
