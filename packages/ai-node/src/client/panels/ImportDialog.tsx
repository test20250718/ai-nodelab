/**
 * ImportDialog — bring graphs in from JSON written elsewhere (by an AI in a chat, by hand, or an
 * export file) and save them into the library (S6-4; file import + multi-graph bundles 2026-12-28).
 * Parsing is `parseBundle`: one graph or a `{ schema: "ai-node.graphs/1", graphs: [...] }` bundle,
 * each through the lenient `fromJSON`. Validation problems are listed but do not block saving — the
 * graph is stored with its issues and the user can fix it in the editor. Stacked positions get the
 * layered layout so the result opens readable.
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

/** Parse + validate a pasted document: what the dialog shows live under the textarea. */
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
  const body = (
    <div className="an-import" data-ai-node-import-dialog="">
      <div className="an-import-tools">
        <Button onClick={() => fileRef.current?.click()} data={{ 'data-ai-node-import-file': '' }}>{t('import.openFile')}</Button>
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
        <span className="an-field-hint">{t('import.fileHint')}</span>
      </div>
      <Textarea
        ariaLabel={t('import.paste')}
        rows={10}
        mono
        value={text}
        placeholder={t('import.placeholder')}
        onChange={setText}
      />
      {preview.kind === 'error' ? <p className="an-import-error" role="alert" data-ai-node-import-status="error">{t('import.parseError', { message: preview.message })}</p> : null}
      {preview.kind === 'ready' ? (
        <div className="an-import-preview" data-ai-node-import-status={issueCount > 0 ? 'issues' : 'ok'}>
          {preview.graphs.length === 1 ? (
            <span>{t('import.preview', { name: preview.graphs[0]!.graph.name, nodes: preview.graphs[0]!.graph.nodes.length, edges: preview.graphs[0]!.graph.edges.length })}</span>
          ) : (
            <span>{t('import.previewBundle', { count: preview.graphs.length })}</span>
          )}
          {preview.graphs.length > 1 ? (
            <ul className="an-import-list">
              {preview.graphs.map(({ graph, issues }) => (
                <li key={graph.id}>{graph.name} · {graph.nodes.length}{issues.length > 0 ? ` · ${t('import.issuesCount', { count: issues.length })}` : ''}</li>
              ))}
            </ul>
          ) : null}
          {preview.skipped > 0 ? <span className="an-import-warn">{t('import.skipped', { count: preview.skipped })}</span> : null}
          {issueCount > 0 ? (
            <>
              <span className="an-import-warn">{t('import.issuesWarn', { count: issueCount })}</span>
              {preview.graphs.length === 1 ? (
                <ul className="an-import-issues">
                  {preview.graphs[0]!.issues.map((issue) => <li key={`${issue.code}:${issue.nodeId ?? ''}:${issue.message}`}>{issue.message}</li>)}
                </ul>
              ) : null}
            </>
          ) : <span className="an-import-ok">{t('import.valid')}</span>}
        </div>
      ) : null}
      {error === undefined ? null : <p className="an-import-error" role="alert">{t('import.saveFailed', { message: error })}</p>}
    </div>
  );
  return (
    <>
      <Style css={IMPORT_CSS} />
      <Style css={AN_CSS} />
      <Modal
        wide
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
.an-import { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.an-import-tools { display: flex; align-items: center; gap: 8px; }
.an-import-preview { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-import-preview[data-ai-node-import-status="issues"] { border-color: var(--dsw-alias-state-warn-primary); }
.an-import-list { margin: 0; padding-left: 18px; line-height: 16px; }
.an-import-warn { color: var(--dsw-alias-state-warn-primary); }
.an-import-ok { color: var(--dsw-alias-state-success-primary); }
.an-import-issues { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-warn-primary); line-height: 16px; }
.an-import-error { margin: 0; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
`;
