import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, buildPrompt, connect, createGraph, FORMAT_EXAMPLE, formatGuide, layoutGraph, needsLayout, NODE_OPS, parse, parseAsks, updateNode, validateGraph } from '../src/index.ts';
import type { Graph, GraphNodeOf, Result } from '../src/index.ts';

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

describe('format guide (S6-4)', () => {
  test('describes every op from the catalog with its fields and the reference rules', () => {
    const guide = formatGuide();
    for (const op of NODE_OPS) assert.match(guide, new RegExp(`### \\\`${op}\\\``), `op ${op} documented`);
    for (const needle of ['`role` (string) **必填**', '`task` (string) **必填**', '{{nX}}', 'ai-node.graph/1', '至少有一个 `output`', 'parallelSafe', 'supervisor', 'maxTokens ≤ 65536']) {
      assert.ok(guide.includes(needle), `guide mentions ${needle}`);
    }
  });

  test('the embedded example parses, validates clean, and is laid out by waves', () => {
    const graph = parse(JSON.stringify(FORMAT_EXAMPLE));
    assert.deepEqual(validateGraph(graph), []);
    assert.equal(graph.nodes.length, 4);
    assert.equal(graph.edges.length, 3);
    assert.deepEqual(graph.nodes.map((n) => n.pos[0]), [0, 226, 452, 678], 'the example already has a readable layout');
    assert.equal(needsLayout(graph.nodes), false);
  });
});

describe('layoutGraph (S6-4 simple layered layout)', () => {
  test('a diamond of stacked nodes gets four columns (b, c share one), stacked vertically, edges pointing right', () => {
    let g = createGraph('d', 1);
    g = ok(addNode(g, 'input', [0, 0], 1)).graph;
    const b = ok(addNode(g, 'agent', [0, 0], 1));
    g = updateNode(b.graph, b.node.id, { title: 'B', args: { ...b.node.args, role: 'rb', task: 't' } }, 1);
    const c = ok(addNode(g, 'agent', [0, 0], 1));
    g = updateNode(c.graph, c.node.id, { title: 'C', args: { ...c.node.args, role: 'rc', task: 't' } }, 1);
    const d = ok(addNode(g, 'output', [0, 0], 1));
    g = d.graph;
    g = ok(connect(g, 'n1', 'n2', 1));
    g = ok(connect(g, 'n1', 'n3', 1));
    g = ok(connect(g, 'n2', 'n4', 1));
    g = ok(connect(g, 'n3', 'n4', 1));
    assert.equal(needsLayout(g.nodes), true, 'all at the origin');
    const laid = layoutGraph(g, 99);
    assert.equal(laid.updatedAt, 99);
    const pos = Object.fromEntries(laid.nodes.map((n) => [n.id, n.pos]));
    assert.equal(pos.n1?.[0], 0);
    assert.equal(pos.n2?.[0], pos.n3?.[0], 'b and c share column 1');
    assert.ok((pos.n2?.[0] as number) > 0);
    assert.ok((pos.n4?.[0] as number) > (pos.n2?.[0] as number), 'the join is further right');
    assert.notEqual(pos.n2?.[1], pos.n3?.[1], 'stacked, not overlapping');
    assert.ok(Math.abs((pos.n2?.[1] as number) - (pos.n3?.[1] as number)) >= 40, 'enough vertical room for the cards');
    // Identity when nothing is stacked.
    assert.equal(layoutGraph(laid, 100), laid, 'an already placed graph is left untouched');
    assert.deepEqual(laid.edges, g.edges, 'layout never touches edges');
  });

  test('a note keeps its offset to the node it sat next to; on a stacked graph it goes under the first node', () => {
    // Placed graph: the note is 300 below n2 → stays 300 below n2 after layout.
    let g = createGraph('n', 1);
    g = ok(addNode(g, 'input', [0, 0], 1)).graph;
    const a = ok(addNode(g, 'agent', [226, 0], 1));
    g = updateNode(a.graph, a.node.id, { args: { ...a.node.args, role: 'r', task: 't' } }, 1);
    const note = ok(addNode(g, 'note', [226, 300], 1));
    g = note.graph;
    g = ok(addNode(g, 'output', [452, 0], 1)).graph;
    g = ok(connect(g, 'n1', 'n2', 1));
    g = ok(connect(g, 'n2', 'n4', 1));
    const laid = layoutGraph(g);
    const pos = Object.fromEntries(laid.nodes.map((n) => [n.id, n.pos]));
    assert.equal(pos.n3?.[0], pos.n2?.[0], 'same column as n2');
    assert.ok((pos.n3?.[1] as number) > (pos.n2?.[1] as number), 'below n2');
    // Stacked graph: everything at the origin → the note lands under the first executable node.
    let s = createGraph('s', 1);
    s = ok(addNode(s, 'input', [0, 0], 1)).graph;
    s = ok(addNode(s, 'note', [0, 0], 1)).graph;
    const laidS = layoutGraph(s);
    const posS = Object.fromEntries(laidS.nodes.map((n) => [n.id, n.pos]));
    assert.equal(posS.n2?.[0], posS.n1?.[0]);
    assert.ok((posS.n2?.[1] as number) > (posS.n1?.[1] as number));
    assert.equal(needsLayout([{ pos: [0, 0] }, { pos: [0, 0] }]), true);
    assert.equal(needsLayout([{ pos: [10, 10] }, { pos: [10, 10] }]), true, 'a duplicate position counts as stacked');
    assert.equal(needsLayout([]), false);
  });
});

describe('@ask directive (2026-12-27)', () => {
  test('parseAsks finds @ask lines, tolerates colons and spacing, keeps empty ones for validation', () => {
    assert.deepEqual(parseAsks('做测试\n@ask 是否需要补一个测试用例？\n继续'), ['是否需要补一个测试用例？']);
    assert.deepEqual(parseAsks('@ask：要重构吗\n@ask  用哪个库'), ['要重构吗', '用哪个库']);
    assert.deepEqual(parseAsks('@ask\n@ask   \n正常任务'), ['', '']);
    assert.deepEqual(parseAsks('没有标记的任务'), []);
  });

  test('buildPrompt appends an explicit checklist for @ask items; no block when there are none', () => {
    const base = createGraph('g', 1);
    const agent = ok(addNode(base, 'agent', [0, 0], 1));
    const g = updateNode(agent.graph, agent.node.id, { args: { ...agent.node.args, role: 'r', task: '先写实现\n@ask 是否需要补一个测试用例？\n然后收尾' } }, 1);
    const prompt = buildPrompt(g.nodes[0] as GraphNodeOf<'agent'>, { upstream: [] });
    assert.match(prompt.user, /先写实现\n@ask 是否需要补一个测试用例？\n然后收尾/, 'the task text itself is untouched');
    assert.match(prompt.user, /# 必须先问人的事项\n[^\n]*\n1\. 是否需要补一个测试用例？/, 'a numbered checklist follows the output requirement');
    assert.ok(prompt.user.indexOf('# 必须先问人的事项') > prompt.user.indexOf('# 产出要求'));
    const plain = buildPrompt((ok(addNode(base, 'agent', [0, 0], 1)).graph).nodes[0] as GraphNodeOf<'agent'>, { upstream: [] });
    assert.ok(!plain.user.includes('必须先问人的事项'));
    assert.match(plain.user, /@ask/, 'the general requirement still mentions the directive');
  });

  test('an @ask without a question is a BAD_ASK issue (run disabled until fixed)', () => {
    const base = createGraph('g', 1);
    const agent = ok(addNode(base, 'agent', [0, 0], 1));
    const good = updateNode(agent.graph, agent.node.id, { args: { ...agent.node.args, role: 'r', task: '@ask 要不要' } }, 1);
    assert.ok(!validateGraph(good).some((i) => i.code === 'BAD_ASK'), 'a question after @ask is fine (other issues like ORPHAN_AGENT are not this test\'s concern)');
    const bad = updateNode(good, agent.node.id, { args: { ...agent.node.args, task: '@ask  \n干活' } }, 1);
    assert.ok(validateGraph(bad).some((i) => i.code === 'BAD_ASK'));
  });
});
