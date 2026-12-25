import assert from 'node:assert/strict';
import { test } from 'node:test';

import { removeEdge } from '../../graph-model/src/index.ts';
import { connect, createGraph, downstreamOf, upstreamOf } from '../../graph-model/src/index.ts';
import type { Graph } from '../../graph-model/src/index.ts';
import { ORIGIN_ZERO, cardHeight, placeNodeWorld } from '../src/client/canvas/geometry.ts';
import { clearSelection, selectEdge, selectNode } from '../src/client/view/selection.ts';
import { inputEdgeTo, moveNodes, nodesInRect, placeNode, plugBack, removeSelected, resolveLink, selectAllIds, unplugEdge } from '../src/client/view/edits.ts';

const NOW = 1;

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: Error }): T {
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

function chain(): Graph {
  let g = createGraph('edits', NOW);
  ['input', 'agent', 'output'].forEach((op, index) => {
    g = unwrap(placeNode(g, op as 'input' | 'agent' | 'output', { x: index * 300, y: 0 }, NOW)).graph;
  });
  g = unwrap(connect(g, 'n1', 'n2', NOW));
  return unwrap(connect(g, 'n2', 'n3', NOW));
}

test('placeNode adds a node with catalog defaults at the world position', () => {
  const g = chain();
  const placed = unwrap(placeNode(g, 'agent', { x: 120.5, y: -3 }, NOW));
  assert.equal(placed.graph.nodes.length, 4);
  assert.deepEqual(placed.node.pos, [120.5, -3]);
  assert.equal(placed.node.title, 'AI 代理');
  assert.equal(placed.node.op, 'agent');
  if (placed.node.op === 'agent') assert.equal(placed.node.args.role, '');
  assert.equal(placed.graph.nodes.length, g.nodes.length + 1);
  // the source graph is untouched (immutable updates)
  assert.equal(g.nodes.length, 3);
});

test('placeNodeWorld centres the card on the pointer at every zoom', () => {
  for (const zoom of [0.35, 1, 2.5]) {
    const cam = { pan: { x: 40, y: -10 }, zoom };
    const pointer = { x: 300, y: 200 };
    const world = placeNodeWorld(cam, ORIGIN_ZERO, pointer, 3);
    const screenOfCentre = { x: cam.pan.x + (world.x + 178 / 2) * zoom, y: cam.pan.y + (world.y + cardHeight(3) / 2) * zoom };
    assert.ok(Math.abs(screenOfCentre.x - pointer.x) < 1e-9, `zoom ${zoom}: x`);
    assert.ok(Math.abs(screenOfCentre.y - pointer.y) < 1e-9, `zoom ${zoom}: y`);
  }
});

test('removeSelected deletes the selected node together with its edges', () => {
  const g = chain();
  const next = removeSelected(g, selectNode('n2'), NOW);
  assert.deepEqual(next.nodes.map((n) => n.id), ['n1', 'n3']);
  assert.equal(next.edges.length, 0);
  assert.equal(upstreamOf(next, 'n3').length, 0);
  assert.equal(downstreamOf(next, 'n1').length, 0);
});

test('removeSelected deletes only the selected edge and keeps its nodes', () => {
  const g = chain();
  const next = removeSelected(g, selectEdge('e1'), NOW);
  assert.equal(next.nodes.length, 3);
  assert.deepEqual(next.edges.map((e) => e.id), ['e2']);
});

test('removeSelected is the identity for an empty selection', () => {
  const g = chain();
  assert.equal(removeSelected(g, clearSelection(), NOW), g);
});

test('inputEdgeTo returns the most recently connected incoming edge', () => {
  const g = chain();
  assert.deepEqual(inputEdgeTo(g, 'n2'), { id: 'e1', from: 'n1', to: 'n2' });
  assert.equal(inputEdgeTo(g, 'n1'), undefined); // no incoming edge
  const fanIn = unwrap(connect(g, 'n1', 'n3', NOW));
  assert.deepEqual(inputEdgeTo(fanIn, 'n3'), { id: 'e3', from: 'n1', to: 'n3' });
});

test('resolveLink connects from → target and reports the refusal reason otherwise', () => {
  const g = chain(); // n1 → n2 → n3
  const ok = resolveLink(g, { from: 'n1', target: 'n3', pickup: null }, NOW);
  assert.equal(ok.error, null);
  assert.deepEqual(ok.graph.edges.map((e) => [e.from, e.to, e.id]), [['n1', 'n2', 'e1'], ['n2', 'n3', 'e2'], ['n1', 'n3', 'e3']]);
  // the output node has no output socket: nothing can be pulled from it
  assert.equal(resolveLink(g, { from: 'n3', target: 'n1', pickup: null }, NOW).error?.code, 'BAD_TYPE');
  // duplicate
  assert.equal(resolveLink(g, { from: 'n1', target: 'n2', pickup: null }, NOW).error?.code, 'DUPLICATE');
  // self
  assert.equal(resolveLink(g, { from: 'n1', target: 'n1', pickup: null }, NOW).error?.code, 'SELF_LOOP');
  // a → b → c (agents) then c → a closes a cycle
  let agents = createGraph('cycle', NOW);
  for (let i = 0; i < 3; i++) agents = unwrap(placeNode(agents, 'agent', { x: i * 200, y: 0 }, NOW)).graph;
  agents = unwrap(connect(agents, 'n1', 'n2', NOW));
  agents = unwrap(connect(agents, 'n2', 'n3', NOW));
  const cycle = resolveLink(agents, { from: 'n3', target: 'n1', pickup: null }, NOW);
  assert.equal(cycle.error?.code, 'CYCLE');
  assert.equal(cycle.graph, agents);
});

test('resolveLink to a note is refused (no input socket)', () => {
  let g = chain();
  g = unwrap(placeNode(g, 'note', { x: 0, y: 300 }, NOW)).graph; // n4
  const outcome = resolveLink(g, { from: 'n2', target: 'n4', pickup: null }, NOW);
  assert.equal(outcome.error?.code, 'BAD_TYPE');
  assert.equal(outcome.graph, g);
});

test('resolveLink plugs the picked-up edge back verbatim on a blank release or a refused target', () => {
  const g = chain();
  // a→b (e1) was unplugged and the gesture from n1 ends nowhere: same edge, same slot, no re-stamp.
  const unplugged = removeEdge(g, 'e1', NOW);
  const pickup = { id: 'e1', from: 'n1', to: 'n2', index: 0 };
  const blank = resolveLink(unplugged, { from: 'n1', target: null, pickup }, NOW);
  assert.equal(blank.error, null);
  assert.deepEqual(blank.graph.edges.map((e) => [e.id, e.from, e.to]), [['e1', 'n1', 'n2'], ['e2', 'n2', 'n3']]);
  assert.equal(blank.graph.updatedAt, unplugged.updatedAt);
  // released back on its own socket is a pure restore too
  assert.deepEqual(resolveLink(unplugged, { from: 'n1', target: 'n2', pickup }, NOW).graph.edges, blank.graph.edges);
  // released on a note (no input socket) → refused, original connection survives unchanged
  const withNote = unwrap(placeNode(unplugged, 'note', { x: 0, y: 0 }, NOW)).graph;
  const refused = resolveLink(withNote, { from: 'n1', target: 'n4', pickup }, NOW);
  assert.equal(refused.error?.code, 'BAD_TYPE');
  assert.deepEqual(refused.graph.edges.map((e) => [e.id, e.from, e.to]), [['e1', 'n1', 'n2'], ['e2', 'n2', 'n3']]);
  // dropped elsewhere → the old edge is replaced by the new connection
  const moved = resolveLink(unplugged, { from: 'n1', target: 'n3', pickup }, NOW);
  assert.equal(moved.error, null);
  assert.deepEqual(moved.graph.edges.map((e) => [e.from, e.to]), [['n2', 'n3'], ['n1', 'n3']]);
});

test('moveNodes shifts every selected node by the primary’s delta and leaves others alone', () => {
  const g = chain(); // n1 (0,0) input · n2 (300,0) agent · n3 (600,0) output
  const moved = moveNodes(g, ['n1', 'n2'], 'n2', { x: 330, y: 10 }, NOW);
  assert.deepEqual(moved.nodes.map((n) => n.pos), [[30, 10], [330, 10], [600, 0]]);
  assert.equal(moved.updatedAt, NOW);
  // a drag chain never accumulates: each step is computed against the latest positions
  const again = moveNodes(moved, ['n1', 'n2'], 'n2', { x: 330.5, y: 10 }, NOW);
  assert.deepEqual(again.nodes.map((n) => n.pos), [[30.5, 10], [330.5, 10], [600, 0]]);
  // no movement / empty selection / unknown primary → identity (an empty set never moves "just the primary")
  assert.equal(moveNodes(g, ['n1', 'n2'], 'n2', { x: 300, y: 0 }, NOW), g);
  assert.equal(moveNodes(g, [], 'n1', { x: 5, y: 5 }, NOW), g);
  assert.equal(moveNodes(g, [], 'nope', { x: 1, y: 1 }, NOW), g);
});

test('nodesInRect returns the cards a marquee touches, in graph order, and nothing for a click', () => {
  const g = chain();
  const cam = { pan: { x: 0, y: 0 }, zoom: 1 };
  // n1 spans x 0–178, n2 x 300–478 (agent, 3 rows), n3 x 600–778
  assert.deepEqual(nodesInRect(g.nodes, cam, { x: 100, y: 10 }, { x: 320, y: 40 }), ['n1', 'n2']);
  assert.deepEqual(nodesInRect(g.nodes, cam, { x: 320, y: 40 }, { x: 100, y: 10 }), ['n1', 'n2']); // either corner order
  assert.deepEqual(nodesInRect(g.nodes, cam, { x: 200, y: -50 }, { x: 299, y: 500 }), []); // touches neither
  assert.deepEqual(nodesInRect(g.nodes, cam, { x: 10, y: 10 }, { x: 10, y: 10 }), []); // click, not a drag
  // zoomed out to 0.5 the cards shrink to n1 0–89, n2 150–239, n3 300–389: the gap between them is wider
  assert.deepEqual(nodesInRect(g.nodes, { pan: { x: 0, y: 0 }, zoom: 0.5 }, { x: 100, y: 0 }, { x: 145, y: 40 }), []);
  assert.deepEqual(nodesInRect(g.nodes, { pan: { x: 0, y: 0 }, zoom: 0.5 }, { x: 100, y: 0 }, { x: 160, y: 40 }), ['n2']);
  assert.deepEqual(selectAllIds(g), ['n1', 'n2', 'n3']);
});

test('unplugEdge removes exactly that edge; plugBack is a no-op when it is already present', () => {
  const g = chain();
  const unplugged = unplugEdge(g, 'e1', NOW);
  assert.deepEqual(unplugged.edges.map((e) => e.id), ['e2']);
  assert.deepEqual(plugBack(unplugged, { id: 'e1', from: 'n1', to: 'n2', index: 0 }), g); // back to the original, content-wise
  assert.equal(plugBack(g, { id: 'e1', from: 'n1', to: 'n2', index: 0 }), g); // already present: identity
  // an out-of-range index clamps to the end instead of throwing
  assert.deepEqual(plugBack(unplugged, { id: 'e9', from: 'n1', to: 'n3', index: 99 }).edges.map((e) => e.id), ['e2', 'e9']);
});
