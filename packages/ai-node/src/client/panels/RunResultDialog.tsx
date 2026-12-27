/**
 * RunResultDialog — shown once when a run finishes while its graph is on screen (docs/01 §4.4):
 * the output nodes' content up front, every other node collapsible below. The right-hand
 * ResultPanel keeps the same information for later; this dialog is the "it's done" moment.
 * Never shown for a run the view did not watch finish (restored runs stay in the panel).
 */
import * as React from 'react';

import type { Graph, GraphNode } from '../../../../graph-model/src/index.ts';
import type { NodeRun, Run } from '../../shared/run-types.ts';
import { describeNodeError, describeWarning } from './ResultPanel.tsx';
import { formatDuration, resultNodes } from '../run/runLive.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Modal, Style } from '../ui/index.ts';
import type { Translate } from '../locale.ts';

export interface RunResultDialogProps {
  graph: Graph;
  run: Run;
  onClose(): void;
  t: Translate;
}

function RunOutput({ node, state, t }: { node: GraphNode; state: NodeRun; t: Translate }): React.ReactElement {
  const [open, setOpen] = React.useState(true);
  const problem = state.error !== undefined ? describeNodeError(state.error, t) : describeWarning(state.warning, t);
  const isOutput = node.op === 'output';
  const title = node.title.trim() || t(`op.${node.op}`);
  return (
    <div className={`an-rr-node ${isOutput ? 'an-rr-node--output' : ''}`} data-ai-node-rr={node.id}>
      <button type="button" className="an-rr-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <span className={`an-result-dot an-result-dot--${state.status}`} aria-hidden="true" />
        <span className="an-rr-title">{title}</span>
        {problem === '' ? null : <span className={`an-result-problem ${state.error === undefined ? 'an-result-problem--warn' : 'an-result-problem--error'}`}>{problem}</span>}
      </button>
      {open ? <pre className="an-rr-output">{state.output ?? ''}</pre> : null}
    </div>
  );
}

export function RunResultDialog({ graph, run, onClose, t }: RunResultDialogProps): React.ReactElement {
  const outputs = resultNodes(run).filter((node) => node.op === 'output' && run.nodes[node.id]?.status === 'done');
  const others = resultNodes(run).filter((node) => !outputs.includes(node));
  const elapsed = formatDuration((run.endedAt ?? Date.now()) - run.startedAt);
  const body = (
    <div className="an-rr" data-ai-node-rr-run={run.id}>
      <div className="an-rr-head">
        <span className={`an-result-status an-result-status--${run.status}`}>{t(`run.status.${run.status}`)}</span>
        {elapsed === undefined ? null : <span className="an-result-elapsed">{elapsed}</span>}
      </div>
      {run.status === 'failed' || run.status === 'stopped' ? <p className="an-rr-note">{t(`run.result.note.${run.status}`)}</p> : null}
      {outputs.length === 0 ? <p className="an-rr-note">{t('run.result.noOutput')}</p> : null}
      {outputs.map((node) => (
        <RunOutput key={node.id} node={node} state={run.nodes[node.id] as NodeRun} t={t} />
      ))}
      {others.length > 0 ? (
        <details className="an-rr-others">
          <summary className="an-rr-summary">{t('run.result.others', { count: others.length })}</summary>
          {others.map((node) => (
            <RunOutput key={node.id} node={node} state={run.nodes[node.id] as NodeRun} t={t} />
          ))}
        </details>
      ) : null}
    </div>
  );
  return (
    <>
      <Style css={RR_CSS} />
      <Style css={AN_CSS} />
      <Modal fullscreen single title={t('run.result.dialog.title', { name: graph.name })} body={body} confirmLabel={t('run.result.close')} cancelLabel={t('run.result.close')} onConfirm={onClose} onCancel={onClose} />
    </>
  );
}

const RR_CSS = `
.an-rr { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.an-rr-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: var(--dsw-font-xxs-strong-12); }
.an-rr-note { margin: 0; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-rr-node { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 4px; }
.an-rr-node--output { border-top: 0; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-1); }
.an-rr-toggle { display: flex; align-items: center; gap: 6px; width: 100%; padding: 4px 0; border: 0; background: none; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); text-align: left; cursor: pointer; }
.an-rr-toggle:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-rr-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.an-rr-output { margin: 0; padding: 6px 8px; max-height: 320px; overflow: auto; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); line-height: 18px; white-space: pre-wrap; word-break: break-word; }
.an-rr-others { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; }
.an-rr-summary { color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); cursor: pointer; }
.an-rr-summary:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
`;
