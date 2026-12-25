import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, connect, createGraph, layoutGraph, orderColumns, updateNode } from '../src/index.ts';
import type { Graph, GraphNode, Result } from '../src/index.ts';

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

function agent(g: Graph, id: string, title: string, role: string): Graph {
  const added = ok(addNode(g, 'agent', [0, 0], 1));
  return updateNode(added.graph, added.node.id, { title, args: { ...added.node.args, role, task: `t ${title}` } }, 1);
}

describe('orderColumns — barycentre crossing reduction (S6-5)', () => {
  test('two siblings are ordered like their upstreams so the edges do not cross', () => {
    // a (top) feeds B; b (bottom) feeds A. Column 1 starts as [A, B] (the wrong order): after
    // the sweep B sits above A, mirroring a/b, and the two edges no longer cross.
    let g = createGraph('x', 1);
    g = ok(addNode(g, 'input', [0, 0], 1)).graph;
    const a = ok(addNode(g, 'input', [0, 0], 1));
    g = updateNode(a.graph, a.node.id, { title: 'a' }, 1);
    g = agent(g, 'n3', 'A', 'rA');
    g = agent(g, 'n4', 'B', 'rB');
    g = ok(connect(g, 'n1', 'n4', 1)); // a → B
    g = ok(connect(g, 'n2', 'n3', 1)); // b → A
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const columns = [[byId.get('n1') as GraphNode, byId.get('n2') as GraphNode], [byId.get('n3') as GraphNode, byId.get('n4') as GraphNode]];
    const ordered = orderColumns(columns, g.edges);
    assert.deepEqual(ordered[1]?.map((n) => n.id), ['n4', 'n3'], 'B above A, like their upstreams');
    // Deterministic.
    assert.deepEqual(orderColumns(columns, g.edges)[1]?.map((n) => n.id), ['n4', 'n3']);
  });

  test('the second sweep (downstream) also straightens a column whose order is wrong relative to its outputs', () => {
    // Two sources feed two joins in a crossed way; after both sweeps the picture has no crossing
    // (either both columns flip together or neither — what matters is that they agree).
    let g = createGraph('y', 1);
    g = ok(addNode(g, 'input', [0, 0], 1)).graph;
    const s2 = ok(addNode(g, 'input', [0, 0], 1));
    g = updateNode(s2.graph, s2.node.id, { title: 's2' }, 1);
    g = agent(g, 'n3', 'J1', 'r');
    g = agent(g, 'n4', 'J2', 'r');
    g = ok(connect(g, 'n2', 'n3', 1)); // s2 → J1
    g = ok(connect(g, 'n1', 'n4', 1)); // s1 → J2
    const laid = layoutGraph(g);
    const pos = Object.fromEntries(laid.nodes.map((n) => [n.id, n.pos[1]]));
    const s2AboveS1 = (pos.n2 as number) < (pos.n1 as number);
    const j1AboveJ2 = (pos.n3 as number) < (pos.n4 as number);
    assert.equal(s2AboveS1, j1AboveJ2, 's2→J1 and s1→J2 run in the same direction: no crossing');
  });

  test('nodes without links to the adjacent column keep their relative order, after the linked ones', () => {
    let g = createGraph('z', 1);
    g = ok(addNode(g, 'input', [0, 0], 1)).graph;
    g = agent(g, 'n2', 'linked', 'r');
    g = agent(g, 'n3', 'loose1', 'r');
    g = agent(g, 'n4', 'join', 'r');
    g = ok(connect(g, 'n1', 'n2', 1));
    g = ok(connect(g, 'n2', 'n4', 1));
    g = ok(connect(g, 'n3', 'n4', 1));
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const columns = [[byId.get('n1') as GraphNode], [byId.get('n2') as GraphNode, byId.get('n3') as GraphNode]];
    const ordered = orderColumns(columns, g.edges);
    assert.deepEqual(ordered[1]?.map((n) => n.id), ['n2', 'n3'], 'the linked node first, the loose one after, in its old relative order');
  });
});
