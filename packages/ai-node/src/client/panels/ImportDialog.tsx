/**
 * ImportDialog — paste a graph JSON written elsewhere (by an AI in a chat, by hand, from a file) and
 * save it into the library (S6-4). Parsing is `fromJSON` (lenient: unknown fields dropped, defaults
 * filled); validation problems are listed but do not block saving — the graph is stored, marked
 * with its issues, and the user can fix it in the editor. Stacked/origin-only positions get the
 * layered layout so the result opens readable.
 */
import * as React from 'react';

import type { Graph, GraphIssue } from '../../../../graph-model/src/index.ts';
import { fromJSON, layoutGraph, needsLayout, parse, validateGraph } from '../../../../graph-model/src/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Button, Modal, Style, Textarea } from '../ui/index.ts';
import type { Translate } from '../locale.ts';

export interface ImportDialogProps {
  /** Persist the parsed graph; resolves the stored graph or an error message. */
  onSave(graph: Graph): Promise<{ ok: true; graph: Graph } | { ok: false; message: string }>;
  onClose(): void;
  t: Translate;
}

/** Parse + validate a pasted document: what the dialog shows live under the textarea. */
export function previewImport(text: string): { kind: 'empty' } | { kind: 'error'; message: string } | { kind: 'ready'; graph: Graph; issues: GraphIssue[] } {
  if (text.trim() === '') return { kind: 'empty' };
  let graph: Graph;
  try {
    graph = parse(text);
  } catch (error) {
    return { kind: 'error', message: (error as Error).message };
  }
  return { kind: 'ready', graph, issues: validateGraph(graph) };
}

export function ImportDialog({ onSave, onClose, t }: ImportDialogProps): React.ReactElement {
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const preview = React.useMemo(() => previewImport(text), [text]);
  const submit = async (): Promise<void> => {
    if (preview.kind !== 'ready' || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const graph = needsLayout(preview.graph.nodes) ? layoutGraph(preview.graph) : preview.graph;
      const result = await onSave(graph);
      if (!result.ok) setError(result.message);
    } finally {
      setBusy(false);
    }
  };
  const body = (
    <div className="an-import" data-ai-node-import-dialog="">
      <Textarea
        ariaLabel={t('import.paste')}
        rows={12}
        mono
        value={text}
        placeholder={t('import.placeholder')}
        onChange={setText}
      />
      {preview.kind === 'error' ? <p className="an-import-error" role="alert" data-ai-node-import-status="error">{t('import.parseError', { message: preview.message })}</p> : null}
      {preview.kind === 'ready' ? (
        <div className="an-import-preview" data-ai-node-import-status={preview.issues.length > 0 ? 'issues' : 'ok'}>
          <span>{t('import.preview', { name: preview.graph.name, nodes: preview.graph.nodes.length, edges: preview.graph.edges.length })}</span>
          {preview.issues.length > 0 ? (
            <>
              <span className="an-import-warn">{t('import.issuesWarn', { count: preview.issues.length })}</span>
              <ul className="an-import-issues">
                {preview.issues.map((issue) => <li key={`${issue.code}:${issue.nodeId ?? ''}:${issue.message}`}>{issue.message}</li>)}
              </ul>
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
        confirmDisabled={preview.kind !== 'ready'}
        onConfirm={() => void submit()}
        onCancel={onClose}
      />
    </>
  );
}

const IMPORT_CSS = `
.an-import { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.an-import-preview { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-import-preview[data-ai-node-import-status="issues"] { border-color: var(--dsw-alias-state-warn-primary); }
.an-import-ok { color: var(--dsw-alias-state-success-primary); }
.an-import-issues { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-warn-primary); line-height: 16px; }
.an-import-error { margin: 0; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
`;
