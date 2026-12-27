import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addNode, connect, createGraph } from '../../graph-model/src/index.ts';
import type { Graph, GraphNode } from '../../graph-model/src/index.ts';
import {
  CARD_W,
  EDGE_DX_MIN,
  EDGE_HIT_R,
  ORIGIN_ZERO,
  PORT_HIT_R,
  ZOOM_MAX,
  ZOOM_MIN,
  bezierControlDx,
  cardHeight,
  clampZoom,
  distToSegment,
  edgePath,
  edgePoints,
  edgeAnchors,
  borderAnchor,
  anchorOnSide,
  nearestSide,
  hitEdgeHandle,
  fittedCamera,
  hitEdge,
  hitNode,
  hitPort,
  inputPortPos,
  nodeRect,
  outputPortPos,
  rowCountOf,
  screenOf,
  worldOf,
  zoomedCamera,
  type Camera,
  type Pt,
} from '../src/client/canvas/geometry.ts';

const NOW = 1;
const IDENTITY: Camera = { pan: { x: 0, y: 0 }, zoom: 1 };

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: Error }): T {
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

function fixture(): Graph {
  let g = createGraph('geometry', NOW);
  for (const [op, pos] of [['input', [0, 0]], ['agent', [300, 0]], ['output', [600, 0]], ['note', [0, 200]]] as const) {
    g = unwrap(addNode(g, op, [...pos], NOW)).graph;
  }
  g = unwrap(connect(g, 'n1', 'n2', NOW));
  return unwrap(connect(g, 'n2', 'n3', NOW));
}

function node(graph: Graph, id: string): GraphNode {
  const found = graph.nodes.find((n) => n.id === id);
  assert.ok(found, `node ${id} exists`);
  return found;
}

const near = (actual: number, expected: number, eps = 1e-9, message?: string) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${message ?? ''} expected ${expected}, got ${actual}`);

test('cardHeight follows HEAD + PAD*0.5 + rows*ROW + PAD with at least one row', () => {
  assert.equal(cardHeight(1), 24 + 4 + 15 + 8);
  assert.equal(cardHeight(3), 24 + 4 + 45 + 8);
  assert.equal(cardHeight(0), cardHeight(1));
  assert.equal(cardHeight(2.7), cardHeight(2));
});

test('rowCountOf counts catalog summary rows', () => {
  const g = fixture();
  assert.equal(rowCountOf(node(g, 'n1')), 1); // input: value
  assert.equal(rowCountOf(node(g, 'n2')), 3); // agent: role / task / model
  assert.equal(rowCountOf(node(g, 'n4')), 1); // note
});

test('screen ↔ world round-trips through pan, zoom and origin', () => {
  const cam: Camera = { pan: { x: 40, y: -12.5 }, zoom: 1.75 };
  const origin: Pt = { x: 300, y: 80 };
  const world: Pt = { x: 123.4, y: -56.8 };
  const screen = screenOf(cam, origin, world);
  near(screen.x, origin.x + cam.pan.x + world.x * cam.zoom);
  near(screen.y, origin.y + cam.pan.y + world.y * cam.zoom);
  const back = worldOf(cam, origin, screen);
  near(back.x, world.x);
  near(back.y, world.y);
});

test('clampZoom keeps zoom inside 0.35–2.5', () => {
  assert.equal(clampZoom(0.1), ZOOM_MIN);
  assert.equal(clampZoom(9), ZOOM_MAX);
  assert.equal(clampZoom(1.2), 1.2);
});

test('zoomedCamera keeps the world point under the pointer fixed', () => {
  const cam: Camera = { pan: { x: 25, y: -30 }, zoom: 1 };
  const origin: Pt = { x: 120, y: 64 };
  const pointer: Pt = { x: 400, y: 300 };
  const before = worldOf(cam, origin, pointer);
  const next = zoomedCamera(cam, origin, pointer, -240); // wheel up: zoom in
  near(next.zoom, 1 * (1 + 240 * 0.0015));
  const after = worldOf(next, origin, pointer);
  near(after.x, before.x);
  near(after.y, before.y);
});

test('zoomedCamera clamps at both ends and still anchors the pointer', () => {
  const cam: Camera = { pan: { x: 10, y: 10 }, zoom: 1 };
  const pointer: Pt = { x: 50, y: 50 };
  const farOut = zoomedCamera(cam, ORIGIN_ZERO, pointer, 1e6);
  assert.equal(farOut.zoom, ZOOM_MIN);
  const farIn = zoomedCamera(cam, ORIGIN_ZERO, pointer, -1e6);
  assert.equal(farIn.zoom, ZOOM_MAX);
  near(worldOf(farOut, ORIGIN_ZERO, pointer).x, worldOf(cam, ORIGIN_ZERO, pointer).x);
  near(worldOf(farIn, ORIGIN_ZERO, pointer).y, worldOf(cam, ORIGIN_ZERO, pointer).y);
});

test('nodeRect places the card at pan + pos*zoom and scales its size with zoom', () => {
  const g = fixture();
  const agent = node(g, 'n2');
  const r1 = nodeRect(agent, IDENTITY, ORIGIN_ZERO);
  assert.deepEqual(r1, { x: 300, y: 0, w: CARD_W, h: cardHeight(3) });
  const cam: Camera = { pan: { x: 100, y: 50 }, zoom: 2 };
  const r2 = nodeRect(agent, cam, ORIGIN_ZERO);
  assert.deepEqual(r2, { x: 700, y: 50, w: CARD_W * 2, h: cardHeight(3) * 2 });
  // origin shifts everything without touching sizes
  const r3 = nodeRect(agent, cam, { x: 5, y: 7 });
  assert.deepEqual(r3, { x: 705, y: 57, w: CARD_W * 2, h: cardHeight(3) * 2 });
});

test('ports sit on the card edges at every zoom', () => {
  const g = fixture();
  const agent = node(g, 'n2');
  for (const zoom of [ZOOM_MIN, 1, ZOOM_MAX]) {
    const cam: Camera = { pan: { x: 3, y: 4 }, zoom };
    const r = nodeRect(agent, cam, ORIGIN_ZERO);
    const input = inputPortPos(agent, cam, ORIGIN_ZERO);
    const output = outputPortPos(agent, cam, ORIGIN_ZERO);
    near(input.x, r.x);
    near(output.x, r.x + r.w);
    near(input.y, r.y + (24 * 0.5 + 8) * zoom);
    near(input.y, output.y);
  }
});

test('edgePath is a cubic bezier leaving and arriving horizontally with dx = max(|Δx|,36)*0.5', () => {
  const a: Pt = { x: 0, y: 0 };
  const b: Pt = { x: 400, y: 100 };
  near(bezierControlDx(a, b), 200);
  assert.equal(edgePath(a, b), 'M 0 0 C 200 0, 200 100, 400 100');
  const close: Pt = { x: 10, y: 30 };
  near(bezierControlDx(a, close), EDGE_DX_MIN * 0.5);
  assert.equal(edgePath(a, close), 'M 0 0 C 18 0, -8 30, 10 30');
});

test('edgePoints samples the same curve as edgePath', () => {
  const a: Pt = { x: 0, y: 0 };
  const b: Pt = { x: 100, y: 0 };
  const points = edgePoints(a, b);
  assert.equal(points.length, 17);
  assert.deepEqual(points[0], a);
  assert.deepEqual(points[16], b);
  assert.deepEqual(points[8], { x: 50, y: 0 });
  assert.equal(edgePoints(a, b, 4).length, 5);
  // The sampled polyline agrees with the bezier's analytic midpoint on a bent curve
  // (dx = 178/2 = 89: x = (0 + 3·89 + 3·89 + 178) / 8).
  const bent = edgePoints({ x: 0, y: 0 }, { x: 178, y: 60 });
  const mid = bent[8] as Pt;
  near(mid.x, 89);
  near(mid.y, 30);
});

test('distToSegment handles the perpendicular case and both ends', () => {
  const a: Pt = { x: 0, y: 0 };
  const b: Pt = { x: 10, y: 0 };
  near(distToSegment({ x: 5, y: 3 }, a, b), 3);
  near(distToSegment({ x: -4, y: 0 }, a, b), 4);
  near(distToSegment({ x: 15, y: 0 }, a, b), 5);
  near(distToSegment({ x: 1, y: 1 }, a, a), Math.SQRT2);
});

test('hitNode returns the topmost card (later nodes first) or null on blank canvas', () => {
  const g = fixture();
  const agent = node(g, 'n2');
  const rect = nodeRect(agent, IDENTITY, ORIGIN_ZERO);
  const center: Pt = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  assert.equal(hitNode(g.nodes, center, IDENTITY, ORIGIN_ZERO), 'n2');
  assert.equal(hitNode(g.nodes, { x: -1, y: -1 }, IDENTITY, ORIGIN_ZERO), null);
  // n4 (note) overlaps n2 after a pan that lines them up in screen space: later wins.
  const shifted = { ...g, nodes: g.nodes.map((n) => (n.id === 'n4' ? { ...n, pos: [300, 0] as [number, number] } : n)) };
  assert.equal(hitNode(shifted.nodes, center, IDENTITY, ORIGIN_ZERO), 'n4');
  // hit-testing in client px honours origin
  const origin: Pt = { x: 1000, y: 500 };
  assert.equal(hitNode(g.nodes, { x: center.x + origin.x, y: center.y + origin.y }, IDENTITY, origin), 'n2');
});

test('hitPort matches sockets by kind within 9 px and skips nodes without that socket', () => {
  const g = fixture();
  const out = outputPortPos(node(g, 'n1'), IDENTITY, ORIGIN_ZERO);
  assert.deepEqual(hitPort(g.nodes, { x: out.x + 8, y: out.y }, IDENTITY, ORIGIN_ZERO, 'out'), { nodeId: 'n1', port: 'out' });
  assert.equal(hitPort(g.nodes, { x: out.x + PORT_HIT_R + 1, y: out.y }, IDENTITY, ORIGIN_ZERO, 'out'), null);
  // input nodes and notes have no input socket; output has no output socket
  assert.deepEqual(hitPort(g.nodes, inputPortPos(node(g, 'n3'), IDENTITY, ORIGIN_ZERO), IDENTITY, ORIGIN_ZERO, 'in'), { nodeId: 'n3', port: 'in' });
  const inputLeft: Pt = { x: 0, y: 20 };
  assert.equal(hitPort(g.nodes, inputLeft, IDENTITY, ORIGIN_ZERO, 'in'), null);
  assert.equal(hitPort(g.nodes, { x: CARD_W + 2, y: 220 }, IDENTITY, ORIGIN_ZERO, 'out'), null);
});

test('hitEdge picks the edge under the pointer (≤ 6 px), nearest first, else null', () => {
  const g = fixture();
  const anchors = edgeAnchors(g.edges[0]!, node(g, 'n1'), node(g, 'n2'), IDENTITY, ORIGIN_ZERO);
  const mid = edgePoints(anchors.a, anchors.b, 16, anchors.aSide, anchors.bSide)[8] as Pt;
  assert.equal(hitEdge(g.edges, g.nodes, mid, IDENTITY, ORIGIN_ZERO), 'e1');
  assert.notEqual(hitEdge(g.edges, g.nodes, { x: mid.x, y: mid.y + EDGE_HIT_R - 0.5 }, IDENTITY, ORIGIN_ZERO), null);
  assert.equal(hitEdge(g.edges, g.nodes, { x: mid.x, y: mid.y + EDGE_HIT_R + 2 }, IDENTITY, ORIGIN_ZERO), null);
  assert.equal(hitEdge(g.edges, g.nodes, { x: 5000, y: 5000 }, IDENTITY, ORIGIN_ZERO), null);
  // edges referencing unknown nodes are ignored instead of throwing
  assert.equal(hitEdge([{ id: 'e9', from: 'n1', to: 'nope' }], g.nodes, anchors.a, IDENTITY, ORIGIN_ZERO), null);
});

test('anchorOnSide places a point on each border at fraction t; nearestSide inverts it (S8-1)', () => {
  const rect = { x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(anchorOnSide(rect, 'left', 0.25), { x: 100, y: 125 }, 'left runs top→bottom');
  assert.deepEqual(anchorOnSide(rect, 'right', 0.75), { x: 300, y: 175 });
  assert.deepEqual(anchorOnSide(rect, 'top', 0.25), { x: 150, y: 100 }, 'top runs left→right');
  assert.deepEqual(anchorOnSide(rect, 'bottom', 0.75), { x: 250, y: 200 });
  assert.deepEqual(anchorOnSide(rect, 'bottom', 2), { x: 300, y: 200 }, 't is clamped to 1');
  // Inverse: a point near a side maps back to (side, t).
  assert.deepEqual(nearestSide(rect, { x: 100, y: 130 }), { side: 'left', t: 0.3 });
  assert.deepEqual(nearestSide(rect, { x: 260, y: 200 }), { side: 'bottom', t: 0.8 });
  assert.deepEqual(nearestSide(rect, { x: 300, y: 175 }), { side: 'right', t: 0.75 });
  assert.deepEqual(nearestSide(rect, { x: 150, y: 100 }), { side: 'top', t: 0.25 });
});

test('edgeAnchors prefers a stored attachment over the nearest-edge default (S8-1)', () => {
  const cam = { pan: { x: 0, y: 0 }, zoom: 1 };
  let g = createGraph('g', 1);
  g = unwrap(addNode(g, 'input', [0, 0], 1)).graph;
  g = unwrap(addNode(g, 'agent', [400, 0], 1)).graph; // side by side → default right/left
  const a = g.nodes[0] as GraphNode;
  const b = g.nodes[1] as GraphNode;
  const auto = edgeAnchors({ id: 'e1', from: a.id, to: b.id }, a, b, cam, ORIGIN_ZERO);
  assert.equal(auto.aSide, 'right');
  assert.equal(auto.bSide, 'left');
  // Pinned: the wire now leaves the TOP of a and enters the BOTTOM of b, whatever their positions.
  const pinned = edgeAnchors({ id: 'e1', from: a.id, to: b.id, fromPort: { side: 'top', t: 0.5 }, toPort: { side: 'bottom', t: 0.25 } }, a, b, cam, ORIGIN_ZERO);
  assert.equal(pinned.aSide, 'top');
  assert.equal(pinned.bSide, 'bottom');
  assert.deepEqual(pinned.a, anchorOnSide(nodeRect(a, cam, ORIGIN_ZERO), 'top', 0.5));
  assert.deepEqual(pinned.b, anchorOnSide(nodeRect(b, cam, ORIGIN_ZERO), 'bottom', 0.25));
  // The handle hit-test finds the pinned end where it now sits.
  const hit = hitEdgeHandle([{ id: 'e1', from: a.id, to: b.id, fromPort: { side: 'top', t: 0.5 } }], [a, b], { x: pinned.a.x + 2, y: pinned.a.y - 2 }, cam, ORIGIN_ZERO);
  assert.deepEqual(hit, { edgeId: 'e1', end: 'from' });
  assert.equal(hitEdgeHandle([{ id: 'e1', from: a.id, to: b.id }], [a, b], { x: pinned.a.x, y: pinned.a.y }, cam, ORIGIN_ZERO), null, 'not within reach of the auto handle');
});

test('fittedCamera frames a bounds inside the viewport: centred, padded, zoom clamped to [ZOOM_MIN, 1]', () => {
  // A wide graph in a narrow viewport → zoomed out so the width fits with padding, centred.
  const cam = fittedCamera({ x: 0, y: 0, w: 1000, h: 200 }, { w: 540, h: 400 });
  assert.ok(cam !== null);
  assert.equal(cam.zoom, 0.46, '(540 - 80) / 1000');
  assert.equal(cam.pan.x, 270 - 500 * cam.zoom, 'bounds centre x lands at the viewport centre');
  assert.equal(cam.pan.y, 200 - 100 * cam.zoom);
  // The screen-space bounds stay inside the viewport minus padding.
  const left = cam.pan.x + 0 * cam.zoom;
  const right = cam.pan.x + 1000 * cam.zoom;
  assert.ok(left >= 39.9 && right <= 500.1, `bounds fit horizontally: ${left}..${right}`);
  // A small graph never zooms past 1.
  const small = fittedCamera({ x: 0, y: 0, w: 200, h: 100 }, { w: 1000, h: 800 });
  assert.equal(small?.zoom, 1);
  // Never below ZOOM_MIN even for a huge graph.
  const huge = fittedCamera({ x: 0, y: 0, w: 100_000, h: 100_000 }, { w: 500, h: 500 });
  assert.equal(huge?.zoom, ZOOM_MIN);
  // Degenerate inputs → null (caller keeps the camera).
  assert.equal(fittedCamera({ x: 0, y: 0, w: 0, h: 10 }, { w: 100, h: 100 }), null);
  assert.equal(fittedCamera({ x: 0, y: 0, w: 10, h: 10 }, { w: 0, h: 100 }), null);
  // Framing is exact: screenOf(bounds centre) === viewport centre.
  const centre = screenOf(cam as Camera, ORIGIN_ZERO, { x: 500, y: 100 });
  assert.equal(centre.x, 270);
  assert.equal(centre.y, 200);

test('borderAnchor: the border point on the centre→towards ray, with the side it lands on', () => {
  const rect = { x: 100, y: 100, w: 200, h: 100 }; // centre (200, 150)
  assert.deepEqual(borderAnchor(rect, { x: 400, y: 150 }), { pt: { x: 300, y: 150 }, side: 'right' }, 'straight right → right edge middle');
  assert.deepEqual(borderAnchor(rect, { x: 0, y: 150 }), { pt: { x: 100, y: 150 }, side: 'left' });
  assert.deepEqual(borderAnchor(rect, { x: 200, y: 400 }), { pt: { x: 200, y: 200 }, side: 'bottom' });
  assert.deepEqual(borderAnchor(rect, { x: 200, y: 0 }), { pt: { x: 200, y: 100 }, side: 'top' });
  // Diagonal to the corner (dx=100, dy=50: both half-extents reached at s=1 → tie → right, the corner point).
  const diag = borderAnchor(rect, { x: 300, y: 200 });
  assert.equal(diag.side, 'right');
  assert.equal(diag.pt.x, 300);
  assert.equal(diag.pt.y, 200);
  // Steeper diagonal hits the bottom edge instead.
  const steep = borderAnchor(rect, { x: 220, y: 250 });
  assert.equal(steep.side, 'bottom');
  assert.equal(steep.pt.y, 200);
  // Degenerate: towards the centre itself → right edge, middle (never NaN).
  const same = borderAnchor(rect, { x: 200, y: 150 });
  assert.deepEqual(same, { pt: { x: 300, y: 150 }, side: 'right' });
});

test('edgeAnchors: an unpinned wire uses the classic sockets (right of source, left of target) whatever the layout; a pinned one uses its side', () => {
  const a = unwrap(addNode(createGraph('g', 1), 'input', [0, 0], 1)).node;
  const below = unwrap(addNode(createGraph('g', 1), 'agent', [0, 400], 1)).node;
  const cam = { pan: { x: 0, y: 0 }, zoom: 1 };
  // 2026-12-27 user decision: wires start concentrated at the big sockets (not "nearest edge").
  const vertical = edgeAnchors({ id: 'e1', from: a.id, to: below.id }, a, below, cam, ORIGIN_ZERO);
  assert.equal(vertical.aSide, 'right', 'still the output socket, even with the target below');
  assert.equal(vertical.bSide, 'left', 'still the input socket');
  assert.deepEqual(vertical.a, outputPortPos(a, cam, ORIGIN_ZERO), 'a == the big output socket');
  assert.deepEqual(vertical.b, inputPortPos(below, cam, ORIGIN_ZERO), 'b == the big input socket');
  // Pinned by the user → that side wins.
  const pinned = edgeAnchors({ id: 'e1', from: a.id, to: below.id, fromPort: { side: 'bottom', t: 0.2 }, toPort: { side: 'top', t: 0.8 } }, a, below, cam, ORIGIN_ZERO);
  assert.equal(pinned.aSide, 'bottom');
  assert.equal(pinned.bSide, 'top');
  assert.ok(pinned.a.y < pinned.b.y, 'a is above b');
  const right = unwrap(addNode(createGraph('g', 1), 'agent', [400, 0], 1)).node;
  const horizontal = edgeAnchors({ id: 'e1', from: a.id, to: right.id }, a, right, cam, ORIGIN_ZERO);
  assert.equal(horizontal.aSide, 'right');
  assert.equal(horizontal.bSide, 'left');
  assert.ok(horizontal.a.x < horizontal.b.x);
});

test('edgePath defaults reproduce the original horizontal curve; a vertical pair leaves vertically', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 200, y: 0 };
  const legacy = `M 0 0 C ${100} 0, ${100} 0, 200 0`; // max(|dx|,36)*0.5 = 100 horizontally
  assert.equal(edgePath(a, b), legacy);
  const vertical = edgePath({ x: 0, y: 0 }, { x: 0, y: 200 }, 'bottom', 'top');
  assert.equal(vertical, `M 0 0 C 0 100, 0 100, 0 200`, 'control points along the side normals');
  // The sampled polyline follows the same curve (first/last points are the anchors).
  const pts = edgePoints(a, b, 4, 'right', 'left');
  assert.deepEqual(pts[0], a);
  assert.deepEqual(pts[pts.length - 1], b);
});
});
