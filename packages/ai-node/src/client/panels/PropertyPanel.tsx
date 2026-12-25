/**
 * PropertyPanel — right column (docs/01 §4.1): the selected edge, else the primary selected node
 * (with a note when several are selected), else the empty state with the keyboard hints. While a
 * run of this graph is attached, its results (S4-2) render above the editor.
 *
 * The Host option reads (model catalog, preset roster) live here so switching between nodes does
 * not refetch them; the node panel is keyed by node id so per-node drafts never leak across nodes.
 */
import * as React from 'react';

import type { Graph, GraphNode } from '../../../../graph-model/src/types.ts';
import type { NodePatch } from '../../../../graph-model/src/graph.ts';
import type { Run } from '../../shared/run-types.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Style } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import type { Selection } from '../view/selection.ts';
import type { RemoteApi } from './remoteTypes.ts';
import { EdgePanel } from './EdgePanel.tsx';
import { NodePanel } from './NodePanel.tsx';
import { ResultPanel } from './ResultPanel.tsx';
import { useModelOptions } from './useModelOptions.ts';
import { usePresetOptions } from './usePresetOptions.ts';

export interface PropertyPanelProps {
  graph: Graph | null;
  selection: Selection;
  remote: RemoteApi | undefined;
  /** The run attached to the view, when it belongs to this graph; its results render on top (S4-2). */
  run?: Run | null;
  /** Focused when a not-yet-run node is double-clicked (S4-3). */
  titleInputRef?: React.RefObject<HTMLInputElement>;
  /** Open a result row's child conversation in the sidebar (S4-3). */
  onOpenChild?(nodeId: string): void;
  /** Open any child session of the run in the sidebar (an escalation layer's supervisor; S5-2). */
  onOpenSession?(sessionId: string): void;
  /** Immutable patch of one node's title. */
  onPatchNode(nodeId: string, patch: NodePatch): void;
  /** Replace one node's args, computed against the LIVE node inside the graph updater. */
  onPatchArgs(nodeId: string, updater: (node: GraphNode) => GraphNode['args']): void;
  onRemoveEdge(edgeId: string): void;
  t: Translate;
}

export function PropertyPanel({ graph, selection, remote, run, titleInputRef, onOpenChild, onOpenSession, onPatchNode, onPatchArgs, onRemoveEdge, t }: PropertyPanelProps): React.ReactElement {
  const models = useModelOptions(remote);
  const presets = usePresetOptions(remote);
  const edge = graph !== null && selection.edge !== null ? graph.edges.find((item) => item.id === selection.edge) ?? null : null;
  const node = graph !== null && selection.primary !== null ? graph.nodes.find((item) => item.id === selection.primary) ?? null : null;
  const resultRun = run !== undefined && run !== null && graph !== null && run.graphId === graph.id ? run : null;
  return (
    <>
      <Style css={AN_CSS} />
      <aside className="an-props" aria-label={t('props.title')}>
        <div className="an-panel-title">{t('props.title')}</div>
        {resultRun === null ? null : <ResultPanel graph={graph as Graph} run={resultRun} onOpenChild={onOpenChild} onOpenSession={onOpenSession} t={t} />}
        {edge !== null && graph !== null ? (
          <EdgePanel graph={graph} edge={edge} onDelete={onRemoveEdge} t={t} />
        ) : node !== null && graph !== null ? (
          <>
            {selection.nodes.length > 1 ? <p className="an-field-hint">{t('props.multiSelected', { count: selection.nodes.length })}</p> : null}
            {/* Keyed by node id: a different node starts with fresh field drafts and menus. */}
            <NodePanel key={node.id} graph={graph} node={node} models={models} presets={presets} titleInputRef={titleInputRef} onPatchNode={onPatchNode} onPatchArgs={onPatchArgs} t={t} />
          </>
        ) : (
          <div className="an-props-empty">
            {t('props.empty')}
            <span className="an-props-kbd">
              <kbd>Delete</kbd> {t('props.kbd.delete')} · <kbd>Esc</kbd> {t('props.kbd.escape')}
            </span>
          </div>
        )}
      </aside>
    </>
  );
}
