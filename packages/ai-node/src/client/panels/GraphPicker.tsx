/**
 * GraphPicker — toolbar control: a select listing the saved graphs (plus the current unsaved one)
 * and a "New" button. Native `<select>` styled with tokens; S3-5 may swap in a self-written list.
 *
 * States: loading (option says so, control disabled) · error with nothing to show (control
 * disabled, error text, Retry) · unsaved current graph (extra option) · normal.
 */
import * as React from 'react';

import type { Graph } from '../../../../graph-model/src/index.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import type { Translate } from '../locale.ts';
import { Button, Style } from '../ui/index.ts';

export const PICKER_CSS = `
.an-picker { display: flex; align-items: center; gap: 6px; min-width: 0; }
.an-picker-select {
  box-sizing: border-box;
  height: 24px;
  min-width: 160px;
  max-width: 320px;
  padding: 0 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
}
.an-picker-select:disabled { color: var(--dsw-alias-state-idle-primary); }
.an-picker-select:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-picker-status,
.an-picker-error { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.an-picker-status { color: var(--dsw-alias-label-secondary); }
.an-picker-error { color: var(--dsw-alias-state-error-primary); }
`;

export interface GraphPickerProps {
  summaries: readonly GraphSummary[];
  graph: Graph | null;
  /** Graph an `open()` is still loading; shown as the selected option meanwhile. */
  openingId: string | null;
  loading: boolean;
  /** An unsaved graph is labelled "（未保存）" only once it actually differs from what is stored. */
  dirty: boolean;
  error: { code: string; message: string } | null;
  onOpen(graphId: string): void;
  onCreate(): void;
  /** Open the "import JSON" dialog (S6-4): paste or open a graph written elsewhere. */
  onImport?(): void;
  /** Download the open graph as a file (2026-12-28). */
  onExport?(): void;
  /** Download every saved graph as one bundle file (2026-12-28). */
  onExportAll?(): void;
  /** Delete the open saved graph (2026-12-27); absent while none is open or it is not saved. */
  onDelete?(): void;
  /** The open graph has a live run: it cannot be deleted (the button explains). */
  deleteBlockedReason?: string;
  onRetry(): void;
  t: Translate;
}

export function GraphPicker({ summaries, graph, openingId, loading, dirty, error, onOpen, onCreate, onImport, onExport, onExportAll, onDelete, deleteBlockedReason, onRetry, t }: GraphPickerProps): React.ReactElement {
  const currentId = openingId ?? graph?.id ?? '';
  const currentSaved = graph !== null && summaries.some((item) => item.id === graph.id);
  // Nothing to pick until the first list arrives, and nothing to pick after a failed one: disable.
  const blocked = (loading && summaries.length === 0) || (error !== null && graph === null && summaries.length === 0);
  const failedEmpty = error !== null && graph === null && summaries.length === 0;
  const onChange = (event: React.ChangeEvent<HTMLSelectElement>): void => {
    const id = event.target.value;
    if (id !== '' && id !== currentId) onOpen(id);
  };
  const placeholder = loading
    ? t('picker.loading')
    : failedEmpty
      ? t('error.load', { message: error.message })
      : summaries.length === 0
        ? t('picker.empty')
        : t('picker.choose');
  return (
    <>
      <Style css={PICKER_CSS} />
      <div className="an-picker">
        <select className="an-picker-select" aria-label={t('picker.label')} value={currentId} onChange={onChange} disabled={blocked}>
          {/* Placeholder while nothing is open (first load, failed load, or nothing saved yet). */}
          {currentId === '' ? <option value="">{placeholder}</option> : null}
          {graph !== null && !currentSaved && openingId === null ? (
            <option value={graph.id}>{dirty ? t('picker.unsavedOption', { name: graph.name }) : graph.name}</option>
          ) : null}
          {summaries.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        {failedEmpty ? (
          <Button onClick={onRetry} title={error.message}>{t('picker.retry')}</Button>
        ) : null}
        <Button onClick={onCreate}>{t('picker.new')}</Button>
        {onImport !== undefined ? (
          <Button className="an-btn--ghost" onClick={onImport} title={t('import.title')} data={{ 'data-ai-node-import': '' }}>{t('picker.import')}</Button>
        ) : null}
        {onExport !== undefined ? (
          <Button className="an-btn--ghost" onClick={onExport} disabled={graph === null} title={t('export.hint')} data={{ 'data-ai-node-export': '' }}>{t('picker.export')}</Button>
        ) : null}
        {onExportAll !== undefined ? (
          <Button className="an-btn--ghost" onClick={onExportAll} disabled={summaries.length === 0} title={t('export.allHint')} data={{ 'data-ai-node-export-all': '' }}>{t('picker.exportAll')}</Button>
        ) : null}
        {onDelete !== undefined && currentSaved ? (
          <Button className="an-btn--ghost an-btn--danger" onClick={onDelete} disabled={deleteBlockedReason !== undefined} title={deleteBlockedReason ?? t('picker.deleteHint')} data={{ 'data-ai-node-delete-graph': deleteBlockedReason === undefined ? 'ready' : 'blocked' }}>
            {t('picker.delete')}
          </Button>
        ) : null}
        {/* The option already says "loading"; only a non-empty-state error needs the extra line. */}
        {error !== null && !failedEmpty ? (
          <span className="an-picker-error" role="alert">{t('error.load', { message: error.message })}</span>
        ) : null}
      </div>
    </>
  );
}
