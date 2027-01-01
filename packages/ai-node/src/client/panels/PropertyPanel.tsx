/**
 * PropertyPanel — the right column (S8-3, design §4.7): a 40px 「属性 / 运行」 tab strip when the
 * graph has a run record (a dot on 运行 while nodes wait or failed); only 「属性」 otherwise.
 * Selecting a node switches to 属性; nothing selected while a run exists shows 运行. The tab
 * choice is remembered per graph in component state so re-selecting the same node does not flip it.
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
  /** The run attached to the view, when it belongs to this graph; the 运行 tab shows it (S4-2). */
  run?: Run | null;
  /** Focused when a not-yet-run node is double-clicked (S4-3). */
  titleInputRef?: React.RefObject<HTMLInputElement>;
  /** Open a result row's child conversation in the sidebar (S4-3). */
  onOpenChild?(nodeId: string): void;
  /** Open any child session of the run in the sidebar (an escalation layer's supervisor; S5-2). */
  onOpenSession?(sessionId: string): void;
  /** Open the decision dialog for every waiting node (the run tab's CTA). */
  onOpenDecisions?(): void;
  /** S11-7: continue this failed run from the node that failed. */
  onRetryFailed?(): void;
  /** Immutable patch of one node's title. */
  onPatchNode(nodeId: string, patch: NodePatch): void;
  /** Replace one node's args, computed against the LIVE node inside the graph updater. */
  onPatchArgs(nodeId: string, updater: (node: GraphNode) => GraphNode['args']): void;
  onRemoveEdge(edgeId: string): void;
  t: Translate;
}

export function PropertyPanel({ graph, selection, remote, run, titleInputRef, onOpenChild, onOpenSession, onOpenDecisions, onRetryFailed, onPatchNode, onPatchArgs, onRemoveEdge, t }: PropertyPanelProps): React.ReactElement {
  const models = useModelOptions(remote);
  const presets = usePresetOptions(remote);
  const resultRun = run !== undefined && run !== null && graph !== null && run.graphId === graph.id ? run : null;
  const edge = graph !== null && selection.edge !== null ? graph.edges.find((item) => item.id === selection.edge) ?? null : null;
  const node = graph !== null && selection.primary !== null ? graph.nodes.find((item) => item.id === selection.primary) ?? null : null;
  const hasRun = resultRun !== null;
  // Selecting a node (or edge) asks for the property tab; the user can still click 运行 afterwards.
  const [tabOverride, setTabOverride] = React.useState<'props' | 'run' | null>(null);
  const lastSelectionKey = React.useRef<string>('');
  const selectionKey = edge !== null ? `edge:${edge.id}` : node !== null ? `node:${node.id}` : '';
  const selectionChanged = selectionKey !== lastSelectionKey.current;
  if (selectionChanged) lastSelectionKey.current = selectionKey;
  const tab: 'props' | 'run' = !hasRun ? 'props' : tabOverride !== null && !selectionChanged ? tabOverride : selectionKey !== '' ? 'props' : 'run';
  const waiting = resultRun === null ? 0 : Object.values(resultRun.nodes).filter((n) => n.status === 'waiting_human').length;
  const failed = resultRun === null ? 0 : Object.values(resultRun.nodes).filter((n) => n.status === 'failed').length;
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={PANEL_CSS} />
      <aside className="an-props" aria-label={t('props.title')} data-ai-node-props-tab={tab}>
        {hasRun ? (
          <div className="an-props-tabs" role="tablist" aria-label={t('props.tabs')}>
            <button type="button" role="tab" aria-selected={tab === 'props'} className={tab === 'props' ? 'an-props-tab an-props-tab--on' : 'an-props-tab'} onClick={() => setTabOverride('props')} data-ai-node-props-tab-btn="props">{t('props.tab.props')}</button>
            <button type="button" role="tab" aria-selected={tab === 'run'} className={tab === 'run' ? 'an-props-tab an-props-tab--on' : 'an-props-tab'} onClick={() => setTabOverride('run')} data-ai-node-props-tab-btn="run">
              {t('props.tab.run')}
              {waiting > 0 ? <span className="an-props-tab-dot an-props-tab-dot--warn" aria-label={t('run.progress.waiting', { count: waiting })} data-ai-node-props-tab-dot="waiting" /> : failed > 0 ? <span className="an-props-tab-dot an-props-tab-dot--error" aria-label={t('run.progress.failed', { count: failed })} data-ai-node-props-tab-dot="failed" /> : null}
            </button>
          </div>
        ) : (
          <div className="an-panel-title">{t('props.title')}</div>
        )}
        {tab === 'run' && resultRun !== null && graph !== null ? (
          <div className="an-props-scroll" role="tabpanel" data-ai-node-props-panel="run">
            <ResultPanel graph={graph} run={resultRun} onOpenChild={onOpenChild} onOpenSession={onOpenSession} onOpenDecisions={onOpenDecisions} onRetryFailed={onRetryFailed} t={t} />
          </div>
        ) : (
          <div className="an-props-scroll" role="tabpanel" data-ai-node-props-panel="props">
            {edge !== null && graph !== null ? (
              <EdgePanel graph={graph} edge={edge} onDelete={onRemoveEdge} t={t} />
            ) : node !== null && graph !== null ? (
              <>
                {selection.nodes.length > 1 ? <p className="an-field-hint">{t('props.multiSelected', { count: selection.nodes.length })}</p> : null}
                {/* Keyed by node id: a different node starts with fresh field drafts and menus. */}
                <NodePanel key={node.id} graph={graph} node={node} models={models} presets={presets} titleInputRef={titleInputRef} runInput={resultRun === null ? undefined : resultRun.inputs[node.id]} onPatchNode={onPatchNode} onPatchArgs={onPatchArgs} t={t} />
              </>
            ) : (
              <div className="an-props-empty">
                <div className="an-props-empty-icon" aria-hidden="true">
                  <svg width="28" height="28" viewBox="0 0 28 28"><rect x="5" y="7" width="18" height="14" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M9 14h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                </div>
                <div className="an-props-empty-title">{t('props.empty.title')}</div>
                <p className="an-props-empty-body">{t('props.empty.body')}</p>
                <span className="an-props-kbd">
                  <kbd>Delete</kbd> {t('props.kbd.delete')} · <kbd>Esc</kbd> {t('props.kbd.escape')}
                </span>
              </div>
            )}
          </div>
        )}
      </aside>
    </>
  );
}

const PANEL_CSS = `
.an-props-tabs { display: flex; flex: none; height: 40px; padding: 0 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.an-props-tab { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 40px; padding: 0 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-strong-12); cursor: pointer; }
.an-props-tab:hover { color: var(--dsw-alias-label-primary); }
.an-props-tab--on { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
.an-props-tab:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.an-props-tab-dot { width: 6px; height: 6px; border-radius: 50%; }
.an-props-tab-dot--warn { background: var(--dsw-alias-state-warn-primary); }
.an-props-tab-dot--error { background: var(--dsw-alias-state-error-primary); }
.an-props-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 8px; }
.an-props-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; height: 100%; min-height: 240px; padding: 16px; text-align: center; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-props-empty-icon { display: inline-flex; width: 48px; height: 48px; align-items: center; justify-content: center; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); }
.an-props-empty-title { font: var(--dsw-font-xs-strong-13); color: var(--dsw-alias-label-primary); }
.an-props-empty-body { margin: 0; max-width: 220px; line-height: 18px; }
`;
