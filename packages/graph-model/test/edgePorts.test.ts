import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, connect, createGraph, BUNDLE_SCHEMA, disconnect, fromJSON, GRAPH_SCHEMA, parseBundle, setEdgePorts, toBundle, toJSON, updateNode, validateGraph } from '../src/index.ts';
import type { Graph, PortAnchor, Result } from '../src/index.ts';

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

/** input n1 → agent n2 → output n3, connected. */
function twoNodes(): Graph {
  let g = createGraph('p', 1);
  g = ok(addNode(g, 'input', [0, 0], 1)).graph;
  const agent = ok(addNode(g, 'agent', [226, 0], 1));
  g = updateNode(agent.graph, agent.node.id, { args: { ...agent.node.args, role: 'r', task: 't {{n1}}' } }, 1);
  g = ok(addNode(g, 'output', [452, 0], 1)).graph;
  g = ok(connect(g, 'n1', 'n2', 1));
  return ok(connect(g, 'n2', 'n3', 1));
}

const ANCHOR: PortAnchor = { side: 'bottom', t: 0.25 };

describe('edge attachment points (S8-1)', () => {
  test('setEdgePorts pins, replaces and clears an end; same values are a no-op; the edge keeps its identity', () => {
    const g0 = twoNodes();
    const edge = g0.edges[0]!;
    const g1 = setEdgePorts(g0, edge.id, { fromPort: ANCHOR }, 10);
    assert.deepEqual(g1.edges[0]!.fromPort, ANCHOR);
    assert.equal(g1.updatedAt, 10);
    assert.equal(setEdgePorts(g1, edge.id, { fromPort: ANCHOR }, 11), g1, 'identical → same graph');
    const g2 = setEdgePorts(g1, edge.id, { toPort: { side: 'top', t: 0.5 } }, 12);
    assert.deepEqual(g2.edges[0]!.fromPort, ANCHOR, 'from untouched when only to is given');
    assert.deepEqual(g2.edges[0]!.toPort, { side: 'top', t: 0.5 });
    const g3 = setEdgePorts(g2, edge.id, { fromPort: undefined }, 13);
    assert.equal('fromPort' in g3.edges[0]!, false, 'cleared back to auto');
    assert.deepEqual(g3.edges[0]!.toPort, { side: 'top', t: 0.5 });
    assert.equal(setEdgePorts(g3, 'nope', { fromPort: ANCHOR }), g3, 'unknown edge → unchanged');
    assert.deepEqual(validateGraph(g2), []);
    const back = fromJSON(toJSON(g2) as Record<string, unknown>);
    assert.deepEqual(back.edges[0]!.fromPort, ANCHOR);
    assert.deepEqual(back.edges[0]!.toPort, { side: 'top', t: 0.5 });
    const g4 = ok(connect(disconnect(g3, 'n1', 'n2', 14), 'n1', 'n2', 15));
    assert.equal(g4.edges.length, 2);
    assert.ok(g4.edges.every((edge) => 'fromPort' in edge === false), 'no fromPort survives the reconnect');
    assert.equal('toPort' in g4.edges[1]!, false, 'the fresh n1→n2 edge is auto again');
  });

  test('fromJSON drops a malformed anchor and keeps a well-formed one; never fails the graph', () => {
    const base = { schema: GRAPH_SCHEMA, name: 'x', nodes: [
      { id: 'n1', op: 'input', pos: [0, 0], args: {} },
      { id: 'n2', op: 'agent', pos: [226, 0], args: { role: 'r', task: 't {{n1}}' } },
    ] };
    const good = fromJSON({ ...base, edges: [{ id: 'e1', from: 'n1', to: 'n2', fromPort: { side: 'left', t: 0.1 }, toPort: { side: 'bottom', t: 1 } }] });
    assert.deepEqual(good.edges[0]!.fromPort, { side: 'left', t: 0.1 });
    assert.deepEqual(good.edges[0]!.toPort, { side: 'bottom', t: 1 });
    const bad = fromJSON({ ...base, edges: [
      { id: 'e1', from: 'n1', to: 'n2', fromPort: { side: 'diagonal', t: 0.5 } },
      { id: 'e2', from: 'n1', to: 'n2', toPort: { side: 'top', t: 1.7 } },
      { id: 'e3', from: 'n1', to: 'n2', fromPort: 'nope' },
      { id: 'e4', from: 'n1', to: 'n2', fromPort: { side: 'right' } },
      { id: 'e5', from: 'n1', to: 'n2', fromPort: { side: 'right', t: 'NaN' } },
    ] });
    assert.equal(bad.edges.length, 5);
    for (const edge of bad.edges) {
      assert.equal('fromPort' in edge, false, `edge ${edge.id}: malformed anchor dropped`);
      assert.equal('toPort' in edge, false, `edge ${edge.id}: malformed toPort dropped`);
    }
  });
});

describe('export / import bundles (2026-12-28)', () => {
  test('toBundle → parseBundle round-trips every graph; a single-graph document is also accepted', () => {
    const a = twoNodes();
    const b = setEdgePorts(twoNodes(), twoNodes().edges[0]!.id, { fromPort: ANCHOR });
    const bundle = toBundle([a, b], 1234);
    assert.equal(bundle.schema, BUNDLE_SCHEMA);
    assert.equal(bundle.exportedAt, 1234);
    assert.equal(bundle.graphs.length, 2);
    const back = parseBundle(JSON.stringify(bundle));
    assert.equal(back.skipped, 0);
    assert.equal(back.graphs.length, 2);
    assert.deepEqual(back.graphs.map((g) => g.id), [a.id, b.id]);
    assert.deepEqual(back.graphs[1]!.edges[0]!.fromPort, ANCHOR, 'anchors survive the bundle');
    const single = parseBundle(JSON.stringify(toJSON(a)));
    assert.equal(single.graphs.length, 1);
    assert.equal(single.graphs[0]!.id, a.id);
    assert.equal(single.skipped, 0);
  });

  test('parseBundle skips unreadable entries but keeps the rest; a non-JSON document throws', () => {
    const good = toJSON(twoNodes());
    const text = JSON.stringify({ schema: BUNDLE_SCHEMA, exportedAt: 1, graphs: [good, { nodes: 'nope' }, 42, good] });
    const parsed = parseBundle(text);
    assert.equal(parsed.skipped, 2, 'the two malformed entries are counted');
    assert.equal(parsed.graphs.length, 2, 'both well-formed ones are kept');
    assert.throws(() => parseBundle('{not json'), /不是合法的 JSON/);
    assert.throws(() => parseBundle(JSON.stringify({ schema: BUNDLE_SCHEMA })));
  });
});
