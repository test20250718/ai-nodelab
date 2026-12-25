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
 * Layered layout: returns the same graph with every executable node's `pos` set, or the input
 * graph (identity) when nothing has to move.
 */
export function layoutGraph(graph: Graph, now: number = Date.now()): Graph {
  const plan = buildPlan(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  // Column x: each wave starts after the previous column's width plus the gap.
  const columns: GraphNode[][] = plan.waves.map((wave) => wave.map((entry) => byId.get(entry.nodeId)).filter((n): n is GraphNode => n !== undefined));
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
