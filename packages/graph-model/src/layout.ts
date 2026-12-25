/**
 * layout.ts — a plain left-to-right layered layout (S6-4's "good enough" placement for AI-written
 * and imported graphs; S6-5 refines the ordering). Columns follow `buildPlan` waves so every edge
 * points rightwards; nodes of one column are stacked and centred on the column's vertical middle.
 * Notes keep their relative offsets to the nearest executable node.
 */
import type { Graph, GraphNode, NodeId } from './types.ts';
import { buildPlan } from './compile.ts';
import { specOf } from './catalog.ts';
import { needsLayout } from './formatGuide.ts';

/** Card metrics mirrored from the Client (canvas/geometry.ts): width, header, per-row height, padding. */
export const LAYOUT_CARD_W = 178;
const HEAD_H = 24;
const ROW_H = 15;
const PAD = 8;
export const LAYOUT_COLUMN_GAP = 48;
export const LAYOUT_ROW_GAP = 28;

/** Estimated card height from its design-time summary rows (what the Client draws). */
function cardHeight(node: GraphNode): number {
  const rows = specOf(node.op).summarize(node, 0).length;
  return Math.max(HEAD_H + PAD, HEAD_H + PAD * 0.5 + rows * ROW_H + PAD);
}

/**
 * Order the nodes of each column to reduce edge crossings (S6-5): the barycentre heuristic. Each
 * node's desired position is the mean centre of its neighbours in the adjacent column(s); two
 * sweeps (downstream, then upstream) are enough for a DAG and keep the result deterministic —
 * ties fall back to the current order, then to id order, so the same graph always lays out the same.
 */
export function orderColumns(columns: GraphNode[][], edges: readonly { from: NodeId; to: NodeId }[]): GraphNode[][] {
  const neighbours = new Map<NodeId, { up: NodeId[]; down: NodeId[] }>();
  for (const edge of edges) {
    (neighbours.get(edge.from) ?? { up: [], down: [] }).down.push(edge.to);
    (neighbours.get(edge.to) ?? { up: [], down: [] }).up.push(edge.from);
    if (!neighbours.has(edge.from)) neighbours.set(edge.from, { up: [], down: [edge.to] });
    if (!neighbours.has(edge.to)) neighbours.set(edge.to, { up: [edge.from], down: [] });
  }
  const columnOf = new Map<NodeId, number>();
  columns.forEach((column, index) => { for (const node of column) columnOf.set(node.id, index); });
  const centreOf = (column: GraphNode[]): Map<NodeId, number> => {
    const centres = new Map<NodeId, number>();
    let y = 0;
    for (const node of column) {
      centres.set(node.id, y + cardHeight(node) / 2);
      y += cardHeight(node) + LAYOUT_ROW_GAP;
    }
    return centres;
  };
  const orderByBarycentre = (column: GraphNode[], index: number, direction: 'up' | 'down'): GraphNode[] => {
    // Measure the adjacent column as it is NOW (after earlier sweeps), not as it started.
    const adjacent = ordered[index + (direction === 'up' ? -1 : 1)];
    if (adjacent === undefined) return column;
    const centres = centreOf(adjacent);
    const keyed = column.map((node, order) => {
      const links = neighbours.get(node.id)?.[direction] ?? [];
      const positions = links.map((id) => centres.get(id)).filter((c): c is number => c !== undefined);
      const bary = positions.length === 0 ? undefined : positions.reduce((a, b) => a + b, 0) / positions.length;
      return { node, order, key: bary ?? Number.POSITIVE_INFINITY };
    });
    // Nodes with no link to the adjacent column keep their relative place: rank them by their
    // current order, interleaved after the linked ones in that order.
    keyed.sort((a, b) => {
      if (a.key === b.key) return a.order - b.order;
      if (a.key === Number.POSITIVE_INFINITY) return 1;
      if (b.key === Number.POSITIVE_INFINITY) return -1;
      return a.key - b.key;
    });
    return keyed.map((item) => item.node);
  };
  let ordered = columns.map((column) => [...column]);
  for (let i = 1; i < ordered.length; i++) ordered[i] = orderByBarycentre(ordered[i] as GraphNode[], i, 'up');
  for (let i = ordered.length - 2; i >= 0; i--) ordered[i] = orderByBarycentre(ordered[i] as GraphNode[], i, 'down');
  return ordered;
}

/**
 * Layered layout: returns the same graph with every executable node's `pos` set, or the input
 * graph (identity) when nothing has to move.
 */
export function layoutGraph(graph: Graph, now: number = Date.now()): Graph {
  const plan = buildPlan(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  // Column x: each wave starts after the previous column's width plus the gap.
  const rawColumns: GraphNode[][] = plan.waves.map((wave) => wave.map((entry) => byId.get(entry.nodeId)).filter((n): n is GraphNode => n !== undefined));
  const columns = orderColumns(rawColumns, graph.edges);
  const columnHeights = columns.map((column) => column.reduce((sum, node) => sum + cardHeight(node) + LAYOUT_ROW_GAP, -LAYOUT_ROW_GAP));
  const tallest = Math.max(0, ...columnHeights);
  const pos = new Map<NodeId, [number, number]>();
  let x = 0;
  columns.forEach((column, index) => {
    const height = columnHeights[index] ?? 0;
    let y = (tallest - height) / 2;
    for (const node of column) {
      pos.set(node.id, [x, y]);
      y += cardHeight(node) + LAYOUT_ROW_GAP;
    }
    x += LAYOUT_CARD_W + LAYOUT_COLUMN_GAP;
  });
  // Notes keep the offset they had to the executable node they sat closest to; when the graph was
  // stacked (no usable offsets) they go under the first column.
  const executable = graph.nodes.filter((node) => node.op !== 'note');
  const stacked = needsLayout(executable);
  for (const note of graph.nodes) {
    if (note.op !== 'note' || pos.has(note.id)) continue;
    let anchorNode: GraphNode | undefined;
    let offset: [number, number] = [0, 0];
    if (!stacked && executable.length > 0) {
      let best = Number.POSITIVE_INFINITY;
      for (const other of executable) {
        const dx = other.pos[0] - note.pos[0];
        const dy = other.pos[1] - note.pos[1];
        const d = dx * dx + dy * dy;
        if (d < best) {
          best = d;
          anchorNode = other;
          offset = [-dx, -dy];
        }
      }
    } else {
      anchorNode = executable[0];
      offset = [0, LAYOUT_ROW_GAP];
    }
    const anchor = anchorNode !== undefined ? pos.get(anchorNode.id) : undefined;
    if (anchor === undefined) {
      pos.set(note.id, [0, tallest + LAYOUT_ROW_GAP]);
      continue;
    }
    pos.set(note.id, [anchor[0] + offset[0], anchor[1] + (anchorNode !== undefined ? cardHeight(anchorNode) : 0) + Math.max(LAYOUT_ROW_GAP, offset[1])]);
  }
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    const next = pos.get(node.id);
    if (next === undefined || (next[0] === node.pos[0] && next[1] === node.pos[1])) return node;
    changed = true;
    return { ...node, pos: next };
  });
  return changed ? { ...graph, nodes, updatedAt: now } : graph;
}
