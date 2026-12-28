/**
 * ImportDialog — bring graphs in from JSON written elsewhere (by an AI in a chat, by hand, or an
 * export file) and save them into the library (S6-4; file import + bundles 2026-12-28; S8-3b,
 * design §8.4: two columns). Left: a monospace textarea + 「打开文件…」; right: a live preview —
 * graph count / node count / edge count, the list of graphs for a bundle, and the problems
 * (errors in the error colour, warnings in the warn colour). Parsing is `parseBundle`: one graph
 * or a `{ schema: "ai-node.graphs/1", graphs: [...] }` bundle, each through the lenient
 * `fromJSON`. Validation problems do not block saving — the graph is stored with its issues and
 * the user can fix it in the editor. Stacked positions get the layered layout. Narrow widths stack.
 */
import * as React from 'react';

import type { Graph, GraphIssue } from '../../../../graph-model/src/index.ts';
import { layoutGraph, needsLayout, parseBundle, validateGraph } from '../../../../graph-model/src/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Button, Modal, Style, Textarea } from '../ui/index.ts';
import type { Translate } from '../locale.ts';

export interface ImportDialogProps {
  /** Persist every parsed graph; resolves the stored copies or an error message. */
  onSave(graphs: Graph[]): Promise<{ ok: true; graphs: Graph[] } | { ok: false; message: string }>;
  onClose(): void;
  t: Translate;
}

export interface ImportPreview {
  graphs: { graph: Graph; issues: GraphIssue[] }[];
  /** Bundle entries that could not be read (reported, not fatal). */
  skipped: number;
}

/** Parse + validate a pasted document: what the dialog shows live on the right. */
export function previewImport(text: string): { kind: 'empty' } | { kind: 'error'; message: string } | ({ kind: 'ready' } & ImportPreview) {
  if (text.trim() === '') return { kind: 'empty' };
  try {
    const parsed = parseBundle(text);
    return { kind: 'ready', graphs: parsed.graphs.map((graph) => ({ graph, issues: validateGraph(graph) })), skipped: parsed.skipped };
  } catch (error) {
    return { kind: 'error', message: (error as Error).message };
  }
}

export function ImportDialog({ onSave, onClose, t }: ImportDialogProps): React.ReactElement {
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const preview = React.useMemo(() => previewImport(text), [text]);
  const openFile = async (file: File): Promise<void> => {
    setText(await file.text());
  };
  const submit = async (): Promise<void> => {
    if (preview.kind !== 'ready' || preview.graphs.length === 0 || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await onSave(preview.graphs.map(({ graph }) => (needsLayout(graph.nodes) ? layoutGraph(graph) : graph)));
      if (!result.ok) setError(result.message);
    } finally {
      setBusy(false);
    }
  };
  const issueCount = preview.kind === 'ready' ? preview.graphs.reduce((sum, item) => sum + item.issues.length, 0) : 0;
  const single = preview.kind === 'ready' && preview.graphs.length === 1 ? preview.graphs[0] ?? null : null;
  const body = (
    <div className="an-import" data-ai-node-import-dialog="">
      <div className="an-import-left">
        <div className="an-import-tools">
          <Button className="an-btn--sm" onClick={() => fileRef.current?.click()} data={{ 'data-ai-node-import-file': '' }}>{t('import.openFile')}</Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) void openFile(file);
              event.target.value = '';
            }}
          />
        </div>
        <Textarea
          ariaLabel={t('import.paste')}
          rows={14}
          mono
          value={text}
          placeholder={t('import.placeholder')}
          onChange={setText}
        />
      </div>
      <aside className="an-import-right" aria-label={t('import.previewTitle')} data-ai-node-import-status={preview.kind === 'ready' ? (issueCount > 0 ? 'issues' : 'ok') : preview.kind}>
        <div className="an-import-preview-head">{t('import.previewTitle')}</div>
        {preview.kind === 'empty' ? <p className="an-field-hint">{t('import.previewEmpty')}</p> : null}
        {preview.kind === 'error' ? <p className="an-import-error" role="alert">{t('import.parseError', { message: preview.message })}</p> : null}
        {preview.kind === 'ready' ? (
          <>
            {single !== null ? (
              <div className="an-import-stats" data-ai-node-import-stats="">
                <span>{t('import.preview', { name: single.graph.name, nodes: single.graph.nodes.length, edges: single.graph.edges.length })}</span>
              </div>
            ) : (
              <>
                <div className="an-import-stats">{t('import.previewBundle', { count: preview.graphs.length })}</div>
                <ul className="an-import-list">
                  {preview.graphs.map(({ graph, issues }) => (
                    <li key={graph.id}>{graph.name} · {graph.nodes.length}{issues.length > 0 ? ` · ${t('import.issuesCount', { count: issues.length })}` : ''}</li>
                  ))}
                </ul>
              </>
            )}
            {preview.skipped > 0 ? <p className="an-import-warn">{t('import.skipped', { count: preview.skipped })}</p> : null}
            {issueCount > 0 ? (
              <>
                <p className="an-import-warn">{t('import.issuesWarn', { count: issueCount })}</p>
                {single !== null ? (
                  <ul className="an-import-issues">
                    {single.issues.map((issue) => <li key={`${issue.code}:${issue.nodeId ?? ''}:${issue.message}`}>{issue.message}</li>)}
                  </ul>
                ) : null}
              </>
            ) : <p className="an-import-ok">{t('import.valid')}</p>}
            <p className="an-import-note">{t('import.writesNote')}</p>
          </>
        ) : null}
        {error === undefined ? null : <p className="an-import-error" role="alert">{t('import.saveFailed', { message: error })}</p>}
      </aside>
    </div>
  );
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={IMPORT_CSS} />
      <Modal
        size="center"
        title={t('import.title')}
        body={body}
        confirmLabel={busy ? t('import.saving') : t('import.save')}
        cancelLabel={t('confirm.cancel')}
        confirmDisabled={preview.kind !== 'ready' || preview.graphs.length === 0}
        onConfirm={() => void submit()}
        onCancel={onClose}
      />
    </>
  );
}

const IMPORT_CSS = `
.an-import { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(240px, 1fr); gap: 14px; min-height: 0; }
.an-import-left { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.an-import-left textarea { flex: 1 1 auto; min-height: 260px; font-size: var(--dsw-font-xxs-12); line-height: 18px; }
.an-import-tools { display: flex; align-items: center; gap: 8px; }
.an-import-right { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); }
.an-import-preview-head { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-import-stats { font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-primary); }
.an-import-list { margin: 0; padding-left: 18px; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-primary); }
.an-import-note { margin: auto 0 0; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
.an-import-warn { margin: 0; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-state-warn-primary); }
.an-import-ok { margin: 0; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-state-success-primary); }
.an-import-issues { margin: 0; padding-left: 18px; font: var(--dsw-font-xxs-12); line-height: 16px; color: var(--dsw-alias-state-warn-primary); }
.an-import-error { margin: 0; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-state-error-primary); }
@media (max-width: 800px) { .an-import { grid-template-columns: minmax(0, 1fr); } }
`;
