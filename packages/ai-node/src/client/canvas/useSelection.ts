/**
 * useSelection — the editor's selection, keyed by graph id: node ids (n1…) repeat across graphs,
 * so a selection must never leak into a graph the user switched to (Delete would remove a node
 * they never picked). All mutations go through the pure helpers in `view/selection.ts`.
 */
import * as React from 'react';

import type { EdgeId, NodeId } from '../../../../graph-model/src/types.ts';
import { EMPTY_SELECTION, addMany, clearSelection, pressNode, selectEdge, selectMany, selectNode, type Selection } from '../view/selection.ts';

export interface SelectionApi {
  /** Selection in force for the current graph; empty for another graph's stored selection. */
  readonly selection: Selection;
  /** Replace wholesale (used by handlers that already built a `Selection`). */
  replace(next: Selection): void;
  select(nodeId: NodeId): void;
  /** Press with Shift held: add, or remove when already selected. */
  toggle(nodeId: NodeId): void;
  /** Press without Shift following docs/04 §5.2: unselected → single-select, selected → keep the set, make primary. */
  press(nodeId: NodeId, additive: boolean): void;
  selectEdge(edgeId: EdgeId): void;
  clear(): void;
  /** Marquee / Ctrl+A result: all ids, the last one primary; an empty list leaves the selection as is. */
  selectMany(ids: readonly NodeId[]): void;
  /** Shift + marquee: add the ids to the current set, the last one becoming primary. */
  addMany(ids: readonly NodeId[]): void;
}

export function useSelection(graphId: string | null): SelectionApi {
  const [state, setState] = React.useState<{ graphId: string | null; sel: Selection }>({ graphId: null, sel: EMPTY_SELECTION });
  const selection = state.graphId === graphId ? state.sel : EMPTY_SELECTION;

  const replace = React.useCallback((next: Selection): void => {
    setState({ graphId, sel: next });
  }, [graphId]);
  const select = React.useCallback((nodeId: NodeId): void => replace(selectNode(nodeId)), [replace]);
  const toggle = React.useCallback((nodeId: NodeId): void => {
    setState((current) => ({ graphId, sel: pressNode(current.graphId === graphId ? current.sel : EMPTY_SELECTION, nodeId, true) }));
  }, [graphId]);
  const press = React.useCallback((nodeId: NodeId, additive: boolean): void => {
    setState((current) => ({ graphId, sel: pressNode(current.graphId === graphId ? current.sel : EMPTY_SELECTION, nodeId, additive) }));
  }, [graphId]);
  const selectOneEdge = React.useCallback((edgeId: EdgeId): void => replace(selectEdge(edgeId)), [replace]);
  const clear = React.useCallback((): void => replace(clearSelection()), [replace]);
  const selectAll = React.useCallback((ids: readonly NodeId[]): void => {
    if (ids.length === 0) return;
    replace(selectMany(ids));
  }, [replace]);
  const addAll = React.useCallback((ids: readonly NodeId[]): void => {
    if (ids.length === 0) return;
    setState((current) => ({ graphId, sel: addMany(current.graphId === graphId ? current.sel : EMPTY_SELECTION, ids) }));
  }, [graphId]);

  return { selection, replace, select, toggle, press, selectEdge: selectOneEdge, clear, selectMany: selectAll, addMany: addAll };
}
