/**
 * RunResultDialog — shown once when a run finishes while its graph is on screen (docs/01 §4.4;
 * S8-3b, design §8.2): the output nodes' content up front as markdown, every other node collapsible
 * below (failed rows first). Reuses the decision dialog's box (centred 920, mask-1, lv3, fixed
 * footer). The right-hand run tab keeps the same information for later; this dialog is the "it's
 * done" moment. Never shown for a run the view did not watch finish (restored runs stay in the tab).
 */
import * as React from 'react';

import type { Graph, GraphNode, NodeId } from '../../../../graph-model/src/index.ts';
import type { NodeRun, Run } from '../../shared/run-types.ts';
import { describeNodeError, describeWarning } from './ResultPanel.tsx';
import { formatDuration, resultNodes } from '../run/runLive.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Markdown, MARKDOWN_CSS } from '../ui/markdown.tsx';
import { Modal, Style } from '../ui/index.ts';
import type { Translate } from '../locale.ts';

export interface RunResultDialogProps {
  graph: Graph;
  run: Run;
  /** Open a failed / finished agent's child conversation in the sidebar (the footer action). */
  onOpenChild?(nodeId: NodeId): void;
  onClose(): void;
  t: Translate;
}

function RunOutput({ node, state, open, onToggle, t }: { node: GraphNode; state: NodeRun; open: boolean; onToggle(): void; t: Translate }): React.ReactElement {
  const problem = state.error !== undefined ? describeNodeError(state.error, t) : describeWarning(state.warning, t);
  const isOutput = node.op === 'output';
  const title = node.title.trim() || t(`op.${node.op}`);
  return (
    <div className={`an-rr-node an-rr-node--${state.status}${isOutput ? ' an-rr-node--output' : ''}`} data-ai-node-rr={node.id} data-ai-node-rr-status={state.status}>
      <button type="button" className="an-rr-toggle" aria-expanded={open} onClick={onToggle}>
        <span className={`an-rr-dot an-rr-dot--${state.status}`} aria-hidden="true" />
        <span className="an-rr-title">{title}</span>
        <span className={`an-rr-word an-rr-word--${state.status}`}>{t(`run.status.node.${state.status}`)}</span>
        {problem === '' ? null : <span className={`an-rr-problem ${state.error === undefined ? 'an-rr-problem--warn' : 'an-rr-problem--error'}`}>{problem}</span>}
        <span className="an-rr-chevron" aria-hidden="true">›</span>
      </button>
      {open ? (
        state.output !== undefined && state.output !== ''
          ? (isOutput ? <Markdown source={state.output} className="an-rr-output" softBreaks="br" /> : <pre className="an-rr-output an-rr-output--mono">{state.output}</pre>)
          : <p className="an-rr-nofmt">{t('run.result.noOutputNode')}</p>
      ) : null}
    </div>
  );
}

export function RunResultDialog({ graph, run, onOpenChild, onClose, t }: RunResultDialogProps): React.ReactElement {
  const nodes = resultNodes(run);
  const outputs = nodes.filter((node) => node.op === 'output' && run.nodes[node.id]?.status === 'done');
  const failed = nodes.filter((node) => !outputs.includes(node) && run.nodes[node.id]?.status === 'failed');
  const others = nodes.filter((node) => !outputs.includes(node) && run.nodes[node.id]?.status !== 'failed');
  const elapsed = formatDuration((run.endedAt ?? Date.now()) - run.startedAt);
  const [open, setOpen] = React.useState<Record<NodeId, boolean>>(() => Object.fromEntries(outputs.map((n) => [n.id, true])));
  const runError = run.error === undefined ? '' : run.error.includes('@') ? describeNodeError(run.error.slice(0, run.error.indexOf('@')), t) : describeNodeError(run.error, t);
  const toggle = (id: NodeId): void => setOpen((all) => ({ ...all, [id]: !all[id] }));
  const lastFailedChild = failed.map((n) => run.nodes[n.id]?.childSessionId).filter((s): s is string => s !== undefined)[0];
  const body = (
    <div className="an-rr" data-ai-node-rr-run={run.id}>
      <div className="an-rr-head">
        <span className={`an-rr-state an-rr-state--${run.status}`} role="status">{t(`run.status.${run.status}`)}</span>
        {elapsed === undefined ? null : <span className="an-rr-elapsed">{elapsed}</span>}
      </div>
      {runError === '' ? null : <div className="an-rr-problem an-rr-problem--error an-rr-run-error" role="alert">{runError}</div>}
      {run.status === 'failed' || run.status === 'stopped' ? <p className="an-rr-note">{t(`run.result.note.${run.status}`)}</p> : null}
      {outputs.length === 0 ? <p className="an-rr-note">{t('run.result.noOutput')}</p> : null}
      <div className="an-rr-outputs" data-ai-node-rr-outputs={outputs.length}>
        {outputs.map((node) => <RunOutput key={node.id} node={node} state={run.nodes[node.id] as NodeRun} open={open[node.id] !== false} onToggle={() => toggle(node.id)} t={t} />)}
      </div>
      {failed.length > 0 ? (
        <section className="an-rr-others an-rr-others--failed" data-ai-node-rr-failed={failed.length}>
          <div className="an-rr-others-title">{t('run.result.failedNodes', { count: failed.length })}</div>
          {failed.map((node) => <RunOutput key={node.id} node={node} state={run.nodes[node.id] as NodeRun} open={open[node.id] === true} onToggle={() => toggle(node.id)} t={t} />)}
        </section>
      ) : null}
      {others.length > 0 ? (
        <details className="an-rr-others" data-ai-node-rr-others={others.length}>
          <summary className="an-rr-others-title">{t('run.result.others', { count: others.length })}</summary>
          {others.map((node) => <RunOutput key={node.id} node={node} state={run.nodes[node.id] as NodeRun} open={open[node.id] === true} onToggle={() => toggle(node.id)} t={t} />)}
        </details>
      ) : null}
    </div>
  );
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={MARKDOWN_CSS} />
      <Style css={RR_CSS} />
      <Modal size="center" title={t('run.result.dialog.title', { name: graph.name })} body={body} single confirmLabel={t('run.result.close')} cancelLabel={t('run.result.close')}
        extraActions={lastFailedChild !== undefined && onOpenChild !== undefined ? (
          <button type="button" className="an-btn" data-ai-node-rr-open="" onClick={() => onOpenChild(lastFailedChild)}>{t('run.result.open')}</button>
        ) : undefined}
        onConfirm={onClose} onCancel={onClose} />
    </>
  );
}

const RR_CSS = `
.an-rr { display: flex; flex-direction: column; gap: 10px; }
.an-rr-head { display: flex; align-items: center; gap: 8px; font: var(--dsw-font-xs-strong-13); }
.an-rr-elapsed { margin-left: auto; font: var(--dsw-font-xxxs-11); font-weight: 400; color: var(--dsw-alias-label-secondary); }
.an-rr-state--done { color: var(--dsw-alias-state-success-primary); }
.an-rr-state--failed { color: var(--dsw-alias-state-error-primary); }
.an-rr-state--stopped { color: var(--dsw-alias-label-secondary); }
.an-rr-note { margin: 0; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-rr-run-error { margin: 0; padding: 8px 10px; border-radius: var(--dsw-radius-sm); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); white-space: pre-wrap; }
.an-rr-outputs { display: flex; flex-direction: column; gap: 8px; }
.an-rr-node { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 4px; }
.an-rr-node--output { border-top: 0; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); }
.an-rr-node--failed { padding: 4px 8px; border-radius: var(--dsw-radius-sm); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
.an-rr-toggle { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 28px; padding: 2px 4px; border: 0; border-radius: var(--dsw-radius-xs); background: none; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); text-align: left; cursor: pointer; }
.an-rr-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); }
.an-rr-toggle:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-rr-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-border-l2); }
.an-rr-dot--done { background: var(--dsw-alias-state-success-primary); }
.an-rr-dot--failed { background: var(--dsw-alias-state-error-primary); }
.an-rr-dot--stopped, .an-rr-dot--skipped { background: var(--dsw-alias-label-tertiary); }
.an-rr-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.an-rr-word { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-rr-word--failed { color: var(--dsw-alias-state-error-primary); }
.an-rr-problem { flex: 1 1 200px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xxs-12); }
.an-rr-problem--error { color: var(--dsw-alias-state-error-primary); }
.an-rr-problem--warn { color: var(--dsw-alias-state-warn-primary); }
.an-rr-chevron { flex: none; width: 12px; color: var(--dsw-alias-label-secondary); transform: rotate(0deg); transition: transform 120ms ease; }
.an-rr-toggle[aria-expanded="true"] .an-rr-chevron { transform: rotate(90deg); }
/* The output itself: 13/20 markdown (design §8.2). */
.an-rr-output { margin: 4px 0 4px 23px; padding: 8px 10px; max-height: 360px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); font: var(--dsw-font-xs-13); line-height: 20px; }
.an-rr-output--mono { font: var(--dsw-font-xxs-12); line-height: 18px; font-family: var(--ds-font-family-code, monospace); white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-primary); }
.an-rr-nofmt { margin: 4px 0 4px 23px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-tertiary); }
.an-rr-others { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; }
.an-rr-others--failed { border-top: 0; }
.an-rr-others-title { padding: 4px 4px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-strong-12); cursor: pointer; }
.an-rr-others--failed .an-rr-others-title { color: var(--dsw-alias-state-error-primary); cursor: default; }
.an-rr-others summary:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; border-radius: var(--dsw-radius-xs); }
@media (prefers-reduced-motion: reduce) { .an-rr-chevron { transition: none; } }
`;
