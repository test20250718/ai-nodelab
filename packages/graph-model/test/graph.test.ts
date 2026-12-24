import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Result } from '../src/index.ts';
import {
  NODE_CATALOG,
  addNode,
  clone,
  compareIds,
  connect,
  createGraph,
  disconnect,
  downstreamOf,
  newGraphId,
  nextNodeId,
  normalizeIds,
  reaches,
  removeEdge,
  removeNode,
  updateNode,
  upstreamNodes,
  upstreamOf,
} from '../src/index.ts';

/** node:assert's `ok` does not narrow a `Result`; this throws the error and returns the value. */
function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

function expectError<T>(result: Result<T>, code: string): void {
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, code);
}

const FIXED_NOW = 1_700_000_000_000;
const graph = () => createGraph('test', FIXED_NOW);

/** Adds `ops` and connects them in order, returning the graph and node ids. */
function chain(ops: readonly ('input' | 'agent' | 'output' | 'note')[]) {
  let g = graph();
  const ids: string[] = [];
  for (const op of ops) {
    const added = unwrap(addNode(g, op, [ids.length * 200, 0], FIXED_NOW));
    g = added.graph;
    ids.push(added.node.id);
  }
  for (let i = 1; i < ids.length; i++) {
    g = unwrap(connect(g, ids[i - 1] as string, ids[i] as string, FIXED_NOW));
  }
  return { g, ids };
}

describe('createGraph / addNode', () => {
  test('graph id is g_<base36 time><4 random> and timestamps are set', () => {
    const g = createGraph('x', FIXED_NOW, () => 0);
    assert.equal(g.id, `g_${FIXED_NOW.toString(36)}0000`);
    assert.equal(g.createdAt, FIXED_NOW);
    assert.equal(g.updatedAt, FIXED_NOW);
    assert.deepEqual(g.nodes, []);
    assert.deepEqual(g.edges, []);
  });

  test('addNode yields n1 with catalog defaults and the label as title', () => {
    const { graph: g, node } = unwrap(addNode(graph(), 'agent', [100, 50], FIXED_NOW));
    assert.equal(node.id, 'n1');
    assert.equal(node.title, 'AI 代理');
    assert.deepEqual(node.pos, [100, 50]);
    assert.equal(node.op, 'agent');
    assert.deepEqual(node.args, NODE_CATALOG.agent.defaultArgs());
    assert.equal(g.nodes.length, 1);
    assert.equal(g.updatedAt, FIXED_NOW);
  });

  test('addNode is immutable and numbering continues from max without reuse', () => {
    const base = graph();
    const a = unwrap(addNode(base, 'input', [0, 0], FIXED_NOW));
    const b = unwrap(addNode(a.graph, 'output', [0, 0], FIXED_NOW));
    assert.equal(b.node.id, 'n2');
    assert.equal(base.nodes.length, 0, 'original graph untouched');
    const removed = removeNode(b.graph, 'n1', FIXED_NOW);
    assert.equal(nextNodeId(removed), 'n3', 'ids are never reused');
    expectError(addNode(base, 'spaceship' as 'agent', [0, 0], FIXED_NOW), 'BAD_TYPE');
  });
});

describe('connect', () => {
  test('rejects self loop, note target, input target', () => {
    const { g, ids } = chain(['agent']);
    expectError(connect(g, ids[0] as string, ids[0] as string, FIXED_NOW), 'SELF_LOOP');
    const withNote = unwrap(addNode(g, 'note', [0, 0], FIXED_NOW));
    expectError(connect(withNote.graph, ids[0] as string, withNote.node.id, FIXED_NOW), 'BAD_TYPE');
    const withInput = unwrap(addNode(withNote.graph, 'input', [0, 0], FIXED_NOW));
    expectError(connect(withInput.graph, ids[0] as string, withInput.node.id, FIXED_NOW), 'BAD_TYPE');
  });

  test('rejects output/note as source and unknown nodes', () => {
    const { g, ids } = chain(['input', 'output']);
    expectError(connect(g, ids[1] as string, ids[0] as string, FIXED_NOW), 'BAD_TYPE');
    expectError(connect(g, ids[0] as string, 'n99', FIXED_NOW), 'NODE_NOT_FOUND');
  });

  test('rejects cycles and duplicates; edge ids are e1, e2, …', () => {
    const { g, ids } = chain(['agent', 'agent', 'agent']);
    assert.deepEqual(g.edges.map((edge) => edge.id), ['e1', 'e2']);
    expectError(connect(g, ids[2] as string, ids[0] as string, FIXED_NOW), 'CYCLE');
    expectError(connect(g, ids[0] as string, ids[1] as string, FIXED_NOW), 'DUPLICATE');
  });

  test('fan-in is allowed: three agents may all feed one output', () => {
    let g = graph();
    for (let i = 0; i < 4; i++) g = unwrap(addNode(g, i === 3 ? 'output' : 'agent', [0, 0], FIXED_NOW)).graph;
    for (const source of ['n1', 'n2', 'n3']) g = unwrap(connect(g, source, 'n4', FIXED_NOW));
    assert.equal(g.edges.length, 3);
    assert.deepEqual(upstreamOf(g, 'n4').map((e) => e.from), ['n1', 'n2', 'n3']);
    assert.deepEqual(upstreamNodes(g, 'n4').map((n) => n.op), ['agent', 'agent', 'agent']);
  });
});

describe('remove / update / disconnect', () => {
  test('removeNode drops attached edges; removeEdge drops only that edge', () => {
    const { g, ids } = chain(['agent', 'agent', 'agent']);
    const withoutMiddle = removeNode(g, ids[1] as string, FIXED_NOW);
    assert.deepEqual(withoutMiddle.nodes.map((n) => n.id), [ids[0], ids[2]]);
    assert.deepEqual(withoutMiddle.edges, []);
    assert.equal(g.nodes.length, 3, 'original untouched');
    const oneEdgeGone = removeEdge(g, 'e1', FIXED_NOW);
    assert.deepEqual(oneEdgeGone.edges.map((e) => e.id), ['e2']);
    assert.equal(oneEdgeGone.nodes.length, 3);
    assert.equal(removeEdge(g, 'nope', FIXED_NOW), g, 'unknown edge is a no-op returning the same reference');
    assert.equal(disconnect(g, ids[0] as string, ids[1] as string, FIXED_NOW).edges.length, 1);
  });

  test('updateNode merges pos/title/args immutably; op narrows args', () => {
    const { g, ids } = chain(['agent']);
    const original = g.nodes[0]!;
    assert.equal(original.op, 'agent');
    const moved = updateNode(g, ids[0] as string, { pos: [5, 6], title: 'Writer' }, FIXED_NOW);
    assert.deepEqual(moved.nodes[0]?.pos, [5, 6]);
    assert.equal(moved.nodes[0]?.title, 'Writer');
    assert.deepEqual(original.pos, [0, 0]);
    const withArgs = updateNode(moved, ids[0] as string, { args: { ...original.args, role: 'reviewer' } }, FIXED_NOW);
    const updated = withArgs.nodes[0]!;
    assert.equal(updated.op, 'agent');
    assert.equal(updated.args.role, 'reviewer');
    assert.equal(updateNode(g, 'n99', { title: 'x' }, FIXED_NOW), g);
  });
});

describe('ordering / reaches', () => {
  test('upstreamOf sorts by upstream id numerically (n2 before n10)', () => {
    let g = graph();
    for (let i = 0; i < 12; i++) g = unwrap(addNode(g, 'agent', [0, 0], FIXED_NOW)).graph;
    for (const source of ['n10', 'n2', 'n11']) g = unwrap(connect(g, source, 'n12', FIXED_NOW));
    assert.deepEqual(upstreamOf(g, 'n12').map((e) => e.from), ['n2', 'n10', 'n11']);
    assert.deepEqual(upstreamNodes(g, 'n12').map((n) => n.id), ['n2', 'n10', 'n11']);
    assert.deepEqual(downstreamOf(g, 'n2').map((e) => e.to), ['n12']);
    assert.ok(compareIds('n2', 'n10') < 0);
    assert.ok(compareIds('b', 'a') > 0);
  });

  test('reaches follows outgoing edges and treats a===b as reachable', () => {
    const { g, ids } = chain(['agent', 'agent', 'agent']);
    assert.equal(reaches(g, ids[0] as string, ids[2] as string), true);
    assert.equal(reaches(g, ids[2] as string, ids[0] as string), false);
    assert.equal(reaches(g, ids[1] as string, ids[1] as string), true);
    assert.equal(reaches(g, ids[0] as string, 'n99'), false);
  });
});

describe('clone / normalizeIds / ids', () => {
  test('clone is deep and independent', () => {
    const { g } = chain(['agent', 'output']);
    const c = clone(g);
    assert.deepEqual(c, g);
    assert.notEqual(c, g);
    assert.notEqual(c.nodes[0], g.nodes[0]);
  });

  test('normalizeIds fills missing ids and drops dangling edges, returning the same reference when clean', () => {
    const { g } = chain(['agent', 'output']);
    assert.equal(normalizeIds(g), g);
    const dirty = {
      ...g,
      nodes: [{ ...g.nodes[0]!, id: '' }, { ...g.nodes[1]!, id: 'n1' }],
      edges: [{ id: '', from: 'n1', to: 'n2' }, { id: 'e9', from: 'n1', to: 'n404' }],
    };
    const clean = normalizeIds(dirty);
    assert.equal(new Set(clean.nodes.map((n) => n.id)).size, 2);
    assert.equal(clean.edges.length, 1, 'dangling edge dropped');
    assert.equal(clean.edges[0]?.id, 'e10', 'duplicate/empty edge id gets a fresh one');
  });

  test('newGraphId uses the injected random source', () => {
    assert.equal(newGraphId(1000, () => 0.5), `g_${(1000).toString(36)}iiii`);
  });
});
