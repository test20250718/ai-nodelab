/**
 * canvas/geometry.ts — the reference editor's geometry (docs/04 §4, numbers verbatim) as pure
 * functions that drawing and hit-testing share. No React, no DOM: `test/geometry.test.ts` imports
 * this file directly under Node type stripping, so keep to strip-friendly TS syntax.
 *
 * Coordinates. "world" = graph positions (`node.pos`, px at zoom 1). "screen" = client px.
 * `origin` is the canvas element's rect.min in client px; pass `ORIGIN_ZERO` to work in
 * canvas-local px (drawing positions children of the canvas container).
 *   screen = origin + pan + world * zoom        world = (screen - origin - pan) / zoom
 * Card sizes scale with zoom (one deviation from the reference, which keeps cards at a fixed
 * screen size: at zoom 0.35 its cards would overlap). Hit tolerances stay in screen px.
 */
import type { EdgeId, GraphEdge, GraphNode, NodeId } from '../../../../graph-model/src/types.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';

export const CARD_W = 178;
export const HEAD_H = 24;
export const ROW_H = 15;
export const PAD = 8;
export const ZOOM_MIN = 0.35;
export const ZOOM_MAX = 2.5;
export const WHEEL_FACTOR = 0.0015;
export const PORT_R = 5;
export const PORT_HIT_R = 9;
export const EDGE_HIT_R = 6;
export const EDGE_DX_MIN = 36;

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Camera {
  pan: Pt;
  zoom: number;
}

export type PortKind = 'in' | 'out';

export interface PortHit {
  nodeId: NodeId;
  port: PortKind;
}

export const ORIGIN_ZERO: Readonly<Pt> = Object.freeze({ x: 0, y: 0 });

/** Card height `HEAD + PAD*0.5 + rows*ROW + PAD`, at least one row. */
export function cardHeight(rowCount: number): number {
  const rows = Math.max(1, Math.floor(rowCount));
  return HEAD_H + PAD * 0.5 + rows * ROW_H + PAD;
}

/** Summary rows the card shows (catalog `summarize`); never below one. */
export function rowCountOf(node: GraphNode): number {
  return Math.max(1, specOf(node.op).summarize(node).length);
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

export function screenOf(cam: Camera, origin: Pt, world: Pt): Pt {
  return { x: origin.x + cam.pan.x + world.x * cam.zoom, y: origin.y + cam.pan.y + world.y * cam.zoom };
}

export function worldOf(cam: Camera, origin: Pt, screen: Pt): Pt {
  return { x: (screen.x - origin.x - cam.pan.x) / cam.zoom, y: (screen.y - origin.y - cam.pan.y) / cam.zoom };
}

/**
 * Zoom by one wheel delta around screen point `p` so the world point under `p` stays there:
 * remember `before = world(p)`, change zoom, then `pan = p - origin - before * zoom`.
 */
export function zoomedCamera(cam: Camera, origin: Pt, p: Pt, wheelDelta: number): Camera {
  const before = worldOf(cam, origin, p);
  const zoom = clampZoom(cam.zoom * (1 - wheelDelta * WHEEL_FACTOR));
  return { zoom, pan: { x: p.x - origin.x - before.x * zoom, y: p.y - origin.y - before.y * zoom } };
}

/**
 * The camera that frames a world-space rectangle inside a viewport with `padding` on every side,
 * never zooming past 1 (cards stop growing) and never below ZOOM_MIN. Null for empty inputs.
 */
export function fittedCamera(bounds: Rect, viewport: { w: number; h: number }, padding = 40): Camera | null {
  if (bounds.w <= 0 || bounds.h <= 0 || viewport.w <= 0 || viewport.h <= 0) return null;
  const zoom = Math.min(1, Math.max(ZOOM_MIN, Math.min((viewport.w - padding * 2) / bounds.w, (viewport.h - padding * 2) / bounds.h)));
  // screen = origin + pan + world * zoom → pan puts the bounds' centre at the viewport's centre.
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  return { zoom, pan: { x: viewport.w / 2 - cx * zoom, y: viewport.h / 2 - cy * zoom } };
}

export function nodeRect(node: GraphNode, cam: Camera, origin: Pt, rows: number = rowCountOf(node)): Rect {
  const min = screenOf(cam, origin, { x: node.pos[0], y: node.pos[1] });
  return { x: min.x, y: min.y, w: CARD_W * cam.zoom, h: cardHeight(rows) * cam.zoom };
}

/** Vertical offset of the (single) socket from the card top, in card px. */
const PORT_DY = HEAD_H * 0.5 + 8;

/**
 * World position for a node placed so the pointer sits at the card's centre — the ghost and the
 * real placement share this anchor, so the card does not jump when it lands (docs/04 §4 落点锚).
 */
export function placeNodeWorld(cam: Camera, origin: Pt, screen: Pt, rows: number): Pt {
  return worldOf(cam, origin, {
    x: screen.x - (CARD_W * cam.zoom) / 2,
    y: screen.y - (cardHeight(rows) * cam.zoom) / 2,
  });
}

/** `maxInputs` is `null` for unbounded fan-in, `0` for nodes without an input socket. */
export function hasInputPort(node: GraphNode): boolean {
  return specOf(node.op).maxInputs !== 0;
}

export function hasOutputPort(node: GraphNode): boolean {
  return specOf(node.op).hasOutput;
}

/** Input socket: on the card's left edge. */
export function inputPortPos(node: GraphNode, cam: Camera, origin: Pt): Pt {
  const r = nodeRect(node, cam, origin);
  return { x: r.x, y: r.y + PORT_DY * cam.zoom };
}

/** Output socket: on the card's right edge. */
export function outputPortPos(node: GraphNode, cam: Camera, origin: Pt): Pt {
  const r = nodeRect(node, cam, origin);
  return { x: r.x + r.w, y: r.y + PORT_DY * cam.zoom };
}

/** Horizontal distance of both cubic control points from their end: `max(|Δx|, 36) * 0.5`. */
export function bezierControlDx(a: Pt, b: Pt): number {
  return Math.max(Math.abs(b.x - a.x), EDGE_DX_MIN) * 0.5;
}

/** SVG path of one edge: a cubic bezier whose control points leave horizontally. */
export function edgePath(a: Pt, b: Pt): string {
  const dx = bezierControlDx(a, b);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

/** The same curve as `edgePath`, sampled into `segments` straight pieces for hit-testing. */
export function edgePoints(a: Pt, b: Pt, segments = 16): Pt[] {
  const dx = bezierControlDx(a, b);
  const c1 = { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  const points: Pt[] = [];
  for (let i = 0; i <= segments; i++) {
    const s = i / segments;
    const u = 1 - s;
    points.push({
      x: u * u * u * a.x + 3 * u * u * s * c1.x + 3 * u * s * s * c2.x + s * s * s * b.x,
      y: u * u * u * a.y + 3 * u * u * s * c1.y + 3 * u * s * s * c2.y + s * s * s * b.y,
    });
  }
  return points;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  const t = len2 <= 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  return Math.sqrt(dx * dx + dy * dy);
}

export function dist(a: Pt, b: Pt): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
}

export function pointInRect(p: Pt, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** Topmost card under `p` (later nodes paint above earlier ones), or null. */
export function hitNode(nodes: readonly GraphNode[], p: Pt, cam: Camera, origin: Pt): NodeId | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node !== undefined && pointInRect(p, nodeRect(node, cam, origin))) return node.id;
  }
  return null;
}

/** Topmost socket of `kind` within `PORT_HIT_R` screen px of `p`, or null. */
export function hitPort(nodes: readonly GraphNode[], p: Pt, cam: Camera, origin: Pt, kind: PortKind): PortHit | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node === undefined) continue;
    const has = kind === 'in' ? hasInputPort(node) : hasOutputPort(node);
    if (!has) continue;
    const at = kind === 'in' ? inputPortPos(node, cam, origin) : outputPortPos(node, cam, origin);
    if (dist(p, at) <= PORT_HIT_R) return { nodeId: node.id, port: kind };
  }
  return null;
}

/** Nearest edge whose curve passes within `EDGE_HIT_R` screen px of `p`, or null. */
export function hitEdge(edges: readonly GraphEdge[], nodes: readonly GraphNode[], p: Pt, cam: Camera, origin: Pt): EdgeId | null {
  const byId = new Map<string, GraphNode>();
  for (const node of nodes) byId.set(node.id, node);
  // First edge within range wins; a later one must be strictly closer (reference `hit_edge`).
  let best: EdgeId | null = null;
  let bestDist = EDGE_HIT_R;
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const points = edgePoints(outputPortPos(from, cam, origin), inputPortPos(to, cam, origin));
    for (let i = 1; i < points.length; i++) {
      const d = distToSegment(p, points[i - 1] as Pt, points[i] as Pt);
      if (best === null ? d <= bestDist : d < bestDist) {
        bestDist = d;
        best = edge.id;
      }
    }
  }
  return best;
}
