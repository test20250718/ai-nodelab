/**
 * selection.ts — what the editor has selected: a set of nodes (one is the primary, shown in the
 * property panel) or one edge. Pure helpers so every caller (click, Shift-click, marquee, Ctrl+A,
 * keyboard Delete) goes through the same shape rules; `useSelection` owns the state.
 */
import type { EdgeId, NodeId } from '../../../../graph-model/src/types.ts';

export interface Selection {
  /** Selected node ids; `primary` is always a member when the set is not empty. */
  readonly nodes: readonly NodeId[];
  readonly primary: NodeId | null;
  readonly edge: EdgeId | null;
}

export const EMPTY_SELECTION: Selection = Object.freeze({ nodes: Object.freeze([]) as readonly NodeId[], primary: null, edge: null });

export function isEmptySelection(selection: Selection): boolean {
  return selection.nodes.length === 0 && selection.edge === null;
}

export function isSelected(selection: Selection, nodeId: NodeId): boolean {
  return selection.nodes.includes(nodeId);
}

/** Select exactly one node and drop any edge selection. */
export function selectNode(nodeId: NodeId): Selection {
  return { nodes: [nodeId], primary: nodeId, edge: null };
}

/** Select exactly one edge and drop any node selection. */
export function selectEdge(edgeId: EdgeId): Selection {
  return { nodes: [], primary: null, edge: edgeId };
}

export function clearSelection(): Selection {
  return EMPTY_SELECTION;
}

/** Node press (docs/04 §5.2): an unselected node joins as primary (replacing the set unless Shift);
 * a selected node keeps the set and becomes primary (Shift removes it instead). */
export function pressNode(selection: Selection, nodeId: NodeId, additive: boolean): Selection {
  if (!isSelected(selection, nodeId)) {
    if (!additive || isEmptySelection(selection) || selection.edge !== null) return selectNode(nodeId);
    return { nodes: [...selection.nodes, nodeId], primary: nodeId, edge: null };
  }
  if (!additive) return { nodes: selection.nodes, primary: nodeId, edge: null };
  return removeNode(selection, nodeId);
}

/** Shift-click on a selected node: take it out; the last remaining node becomes primary. */
export function removeNode(selection: Selection, nodeId: NodeId): Selection {
  const nodes = selection.nodes.filter((id) => id !== nodeId);
  return { nodes, primary: nodes[nodes.length - 1] ?? null, edge: null };
}

/** Marquee result: every id selected, the last one primary (reference main.rs:10174). */
export function selectMany(ids: readonly NodeId[]): Selection {
  if (ids.length === 0) return EMPTY_SELECTION;
  return { nodes: [...ids], primary: ids[ids.length - 1] as NodeId, edge: null };
}

/** Shift + marquee: keep the current nodes, append the new ones (no duplicates), last new one primary. */
export function addMany(selection: Selection, ids: readonly NodeId[]): Selection {
  if (ids.length === 0) return selection;
  const merged = [...selection.nodes, ...ids.filter((id) => !selection.nodes.includes(id))];
  return { nodes: merged, primary: ids[ids.length - 1] as NodeId, edge: null };
}
