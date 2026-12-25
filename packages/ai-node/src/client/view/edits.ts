/**
 * edits.ts — graph edits the canvas triggers (place a node, delete the selection, finish a link),
 * kept pure so the pointer handlers, the keyboard handler and the tests share one path
 * (docs/03 F23 in the small).
 */
import type { Graph, GraphEdge, GraphError, GraphNode, NodeId, NodeOp, Result } from '../../../../graph-model/src/types.ts';
import { addNode, connect, createGraph, removeEdge, removeNode } from '../../../../graph-model/src/graph.ts';
import { ORIGIN_ZERO, nodeRect, type Camera, type Pt } from '../canvas/geometry.ts';
import type { Selection } from './selection.ts';

export interface PlacedNode {
  graph: Graph;
  node: GraphNode;
}

/** `addNode` at a world position (catalog default args and label). Unknown op → error result. */
export function placeNode(graph: Graph, op: NodeOp, world: Pt, now: number = Date.now()): Result<PlacedNode> {
  return addNode(graph, op, [world.x, world.y], now);
}

/** Delete the selected edge, then every selected node with its touching edges. Returns `graph` itself when nothing is selected. */
export function removeSelected(graph: Graph, selection: Selection, now: number = Date.now()): Graph {
  let next = selection.edge === null ? graph : removeEdge(graph, selection.edge, now);
  for (const id of selection.nodes) next = removeNode(next, id, now);
  return next;
}

/** Detach one edge when its input socket is picked up to be re-plugged (docs/04 §5.2). */
export function unplugEdge(graph: Graph, edgeId: string, now: number = Date.now()): Graph {
  return removeEdge(graph, edgeId, now);
}

/**
 * Move the selected nodes so `primaryId` lands on `desired`: every selected node shifts by the
 * same delta, so their relative positions are preserved (docs/04 §5.3). The delta is computed
 * against the graph the updater receives, so successive drags never accumulate rounding error.
 * An empty `ids` moves nothing (the caller passes the selection captured at press time).
 * Unselected nodes, edges and the z-order stay untouched; returns `graph` itself when nothing moves.
 */
export function moveNodes(graph: Graph, ids: readonly NodeId[], primaryId: NodeId, desired: Pt, now: number = Date.now()): Graph {
  const primary = graph.nodes.find((node) => node.id === primaryId);
  if (primary === undefined || ids.length === 0) return graph;
  const delta: Pt = { x: desired.x - primary.pos[0], y: desired.y - primary.pos[1] };
  if (delta.x === 0 && delta.y === 0) return graph;
  const moving = new Set(ids);
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (!moving.has(node.id)) return node;
    changed = true;
    return { ...node, pos: [node.pos[0] + delta.x, node.pos[1] + delta.y] as [number, number] };
  });
  return changed ? { ...graph, nodes, updatedAt: now } : graph;
}

/**
 * Nodes whose card intersects the marquee drawn between two canvas-local screen points, in
 * graph order (the caller makes the last one the primary). Returns an empty array for a
 * degenerate rectangle (a plain click).
 */
export function nodesInRect(nodes: readonly GraphNode[], cam: Camera, a: Pt, b: Pt): NodeId[] {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  if (w <= 0 || h <= 0) return [];
  return nodes
    .filter((node) => {
      const r = nodeRect(node, cam, ORIGIN_ZERO);
      return r.x < x + w && r.x + r.w > x && r.y < y + h && r.y + r.h > y;
    })
    .map((node) => node.id);
}

export function selectAllIds(graph: Graph): NodeId[] {
  return graph.nodes.map((node) => node.id);
}

/** "Save as": the same nodes and edges (ids kept, so `{{nX}}` references stay valid) under a new graph id and name. */
export function duplicateGraph(graph: Graph, name: string, now: number = Date.now(), random: () => number = Math.random): Graph {
  return { ...createGraph(name, now, random), nodes: graph.nodes, edges: graph.edges };
}

/** A save-as name that stays readable: 「名字 副本」, 「名字 副本 2」, … ; an empty base yields just 「副本」. */
export function copyName(base: string, suffix: string, taken: readonly string[]): string {
  const root = base.trim();
  const candidate = (n: number): string => (root === ''
    ? (n === 1 ? suffix : `${suffix} ${n}`)
    : (n === 1 ? `${root} ${suffix}` : `${root} ${suffix} ${n}`));
  let n = 1;
  while (taken.includes(candidate(n))) n += 1;
  return candidate(n);
}

/**
 * The edge "picked up" when the user presses a node's input socket (docs/04 §5.2): the most
 * recently connected incoming edge, since our single socket fans in and the reference's
 * one-edge-per-port rule leaves no other choice.
 */
export function inputEdgeTo(graph: Graph, nodeId: NodeId): GraphEdge | undefined {
  const incoming = graph.edges.filter((edge) => edge.to === nodeId);
  return incoming[incoming.length - 1];
}

/** A wire gesture: where it started, where it was released, and the edge it unplugged (if any). */
export interface LinkAttempt {
  from: NodeId;
  /** Input-socket node released on — or a card without an input socket, which `connect` refuses — or null on blank. */
  target: NodeId | null;
  /** The edge unplugged from the input socket this gesture started on, to plug back where it was when nothing replaces it. */
  pickup: PickedUpEdge | null;
}

export interface PickedUpEdge {
  id: string;
  from: NodeId;
  to: NodeId;
  /** Position in `graph.edges` before the unplug, so a restore puts it back in drawing order. */
  index: number;
}

export interface LinkOutcome {
  graph: Graph;
  /** Why `connect` refused `target` (the picked-up edge was plugged back first); null on success or blank release. */
  error: GraphError | null;
}

/** Put an unplugged edge back verbatim (same id, same slot): no re-validation, no new identity. */
export function plugBack(graph: Graph, pickup: PickedUpEdge): Graph {
  if (graph.edges.some((edge) => edge.id === pickup.id)) return graph;
  const edges = [...graph.edges];
  edges.splice(Math.min(Math.max(pickup.index, 0), edges.length), 0, { id: pickup.id, from: pickup.from, to: pickup.to });
  return { ...graph, edges };
}

/**
 * Resolve a wire gesture the way the reference does (main.rs:10131-10161): connect `from → target`;
 * on refusal or a blank release, plug the picked-up edge back where it was so a stray click never
 * loses a connection. Dropping a picked-up wire on its own socket is a pure restore.
 */
export function resolveLink(graph: Graph, attempt: LinkAttempt, now: number = Date.now()): LinkOutcome {
  const restored = (): Graph => (attempt.pickup === null ? graph : plugBack(graph, attempt.pickup));
  if (attempt.target === null) return { graph: restored(), error: null };
  const pickup = attempt.pickup;
  if (pickup !== null && pickup.from === attempt.from && pickup.to === attempt.target) {
    return { graph: restored(), error: null };
  }
  const linked = connect(graph, attempt.from, attempt.target, now);
  if (linked.ok) return { graph: linked.value, error: null };
  return { graph: restored(), error: linked.error };
}
