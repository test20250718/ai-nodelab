/**
 * ResultPanel — what a finished or failed run produced (docs/01 §4.4): run status + duration,
 * every `output` node's rendered text, and a collapsible per-agent block with its output, error
 * and warning. Rendered at the top of the right-hand panel while a run is attached.
 */
import * as React from 'react';

import type { Graph, GraphNode, NodeId } from '../../../../graph-model/src/index.ts';
import type { EscalationRecord, NodeRun, Run } from '../../shared/run-types.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Style } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { formatDuration, resultNodes } from '../run/runLive.ts';

export interface ResultPanelProps {
  graph: Graph;
  run: Run;
  /** Open a row's child conversation in the sidebar (S4-3); rows without one show no button. */
  onOpenChild?(nodeId: string): void;
  /** Open an arbitrary child session of this run (the supervisor of an escalation layer). */
  onOpenSession?(sessionId: string): void;
  t: Translate;
}

/** Short, localized description of a node error code (S4-1 prefixes). Unknown codes read as-is. */
export function describeNodeError(error: string, t: Translate): string {
  const [head, ...rest] = error.split(': ');
  const detail = rest.join(': ');
  const key = `run.error.code.${head}`;
  const label = t(key);
  const known = label !== `??${key}??` && label !== key;
  if (!known) return error;
  return detail === '' ? label : `${label}：${detail}`;
}

export function describeWarning(warning: string | undefined, t: Translate): string {
  if (warning === undefined) return '';
  if (warning === 'NO_SUBMIT') return t('run.warning.noSubmit');
  if (warning === 'HUMAN_BYPASSED') return t('run.warning.bypassedAsk');
  if (warning.startsWith('MISSING_REF:')) return t('run.warning.missingRef', { refs: warning.slice('MISSING_REF:'.length).split(',').join(', ') });
  return warning;
}

/** One escalation layer as a line: who decided, what, and a way to open the supervisor's chat. */
function EscalationLine({ record, onOpenSession, t }: { record: EscalationRecord; onOpenSession?: (sessionId: string) => void; t: Translate }): React.ReactElement {
  const kind = record.decision === undefined ? (record.layer >= 0 ? 'pending' : 'pending') : record.decision.action;
  const label = t(`escalation.action.${kind}`);
  const detail = record.decision === undefined
    ? record.reason
    : record.decision.action === 'guide' ? record.decision.guidance
      : record.decision.action === 'answer' ? record.decision.answer
        : record.decision.action === 'reassign' ? [record.decision.role, record.decision.task, record.decision.model].filter(Boolean).join(' · ')
          : record.decision.reason;
  return (
    <div className="an-esc" data-ai-node-escalation={record.layer}>
      <span className="an-esc-layer">{t('escalation.layer', { layer: record.layer })}</span>
      <span className={`an-esc-action an-esc-action--${kind}`}>{label}</span>
      {kind === 'give_up' || kind === 'answer' || kind === 'guide' ? <span className="an-esc-detail">{detail}</span> : null}
      {record.supervisorSessionId !== undefined && onOpenSession !== undefined ? (
        <button type="button" className="an-btn an-btn--ghost an-esc-open" data-ai-node-open-supervisor={record.supervisorSessionId} onClick={() => onOpenSession(record.supervisorSessionId as string)}>
          {t('escalation.openSupervisor')}
        </button>      ) : null}
    </div>
  );
}

function NodeResult({ node, state, onOpenChild, onOpenSession, t }: { node: GraphNode; state: NodeRun; onOpenChild?: (nodeId: string) => void; onOpenSession?: (sessionId: string) => void; t: Translate }): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const problem = state.error !== undefined ? describeNodeError(state.error, t) : describeWarning(state.warning, t);
  const title = node.title.trim() || t(`op.${node.op}`);
  const hasChild = state.childSessionId !== undefined && onOpenChild !== undefined;
  return (
    <div className="an-result-node" data-ai-node-result={node.id} data-ai-node-result-status={state.status}>
      <button type="button" className="an-result-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <span className={`an-result-dot an-result-dot--${state.status}`} aria-hidden="true" />
        <span className="an-result-title">{title}</span>
        {state.escalations.length > 0 ? <span className="an-esc-count">{t('escalation.count', { count: state.escalations.length })}</span> : null}
        {problem === '' ? null : <span className={`an-result-problem ${state.error === undefined ? 'an-result-problem--warn' : 'an-result-problem--error'}`}>{problem}</span>}
      </button>
      {hasChild ? (
        <button type="button" className="an-btn an-btn--ghost an-result-open" data-ai-node-open-child={node.id} onClick={() => onOpenChild?.(node.id)}>
          {t('openChild.label')}
        </button>
      ) : null}
      {open ? (
        <>
          {state.escalations.length > 0 ? (
            <div className="an-esc-list" data-ai-node-escalations={node.id}>
              {state.escalations.map((record) => <EscalationLine key={`${record.layer}:${record.at}`} record={record} onOpenSession={onOpenSession} t={t} />)}
            </div>
          ) : null}
          {state.budgetUsage !== undefined ? (
            <div className="an-budget" data-ai-node-budget={node.id}>{t('result.budget', { steps: state.budgetUsage.steps, elapsed: formatDuration(state.budgetUsage.elapsedMs) ?? '0:00' })}</div>
          ) : null}
          <pre className="an-result-output" data-ai-node-result-output={node.id}>{state.output ?? ''}</pre>
        </>
      ) : null}
    </div>
  );
}

export function ResultPanel({ graph, run, onOpenChild, onOpenSession, t }: ResultPanelProps): React.ReactElement {
  const elapsed = formatDuration((run.endedAt ?? Date.now()) - run.startedAt);
  const statusLabel = t(`run.status.${run.status}`);
  // Run-level failure (`<CODE>@<nodeId>` from the runner, or a bare code such as UNAVAILABLE).
  const runError = run.error === undefined ? '' : run.error.includes('@') ? describeNodeError(run.error.slice(0, run.error.indexOf('@')), t) : describeNodeError(run.error, t);
  return (
    <>
      <Style css={RESULT_CSS} />
      <Style css={AN_CSS} />
      <section className="an-result" data-ai-node-result-panel="" data-ai-node-run-status={run.status} aria-label={t('run.result.title')}>
        <div className="an-result-head">
          <span className={`an-result-status an-result-status--${run.status}`}>{statusLabel}</span>
          {elapsed === undefined ? null : <span className="an-result-elapsed">{elapsed}</span>}
        </div>
        {runError === '' ? null : <div className="an-result-problem an-result-problem--error an-result-run-error" role="alert">{runError}</div>}
        {run.worklog !== undefined && run.worklog.length > 0 ? (
          // The run's shared work log (S8-2): who did what, in order — the one place to see the whole flow.
          <details className="an-result-worklog" data-ai-node-worklog="" data-ai-node-worklog-count={run.worklog.length}>
            <summary className="an-result-toggle">{t('worklog.title', { count: run.worklog.length })}</summary>
            <ol className="an-worklog">
              {run.worklog.map((entry, index) => (
                <li key={index} className="an-worklog-entry" data-ai-node-worklog-kind={entry.kind}>
                  <span className={`an-worklog-kind an-worklog-kind--${entry.kind}`}>{t(`worklog.kind.${entry.kind}`)}</span>
                  <span className="an-worklog-by">{entry.byTitle || entry.by}</span>
                  <span className="an-worklog-summary">{entry.summary}</span>
                  {entry.detail === undefined ? null : <details className="an-worklog-detail"><summary>{t('worklog.detail')}</summary><pre>{entry.detail}</pre></details>}
                </li>
              ))}
            </ol>
          </details>
        ) : null}
        {resultNodes(run).map((node) => {
          const state = run.nodes[node.id];
          if (state === undefined) return null;
          return <NodeResult key={node.id} node={node} state={state} onOpenChild={onOpenChild} onOpenSession={onOpenSession} t={t} />;
        })}
      </section>
    </>
  );
}

const RESULT_CSS = `
.an-result { margin: 0 0 12px; padding: 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-2); }
.an-result-node { position: relative; border-top: 1px solid var(--dsw-alias-border-l1); }
.an-result-open { position: absolute; top: 3px; right: 0; padding: 1px 6px; font: var(--dsw-font-xxs-12); }
.an-result-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 6px; font: var(--dsw-font-xxs-strong-12); }
.an-result-status { color: var(--dsw-alias-label-primary); }
.an-result-status--done { color: var(--dsw-alias-state-success-primary); }
.an-result-status--failed { color: var(--dsw-alias-state-error-primary); }
.an-result-status--running, .an-result-status--paused { color: var(--dsw-alias-brand-primary); }
.an-result-elapsed { color: var(--dsw-alias-label-secondary); font-weight: 400; }
.an-result-node { border-top: 1px solid var(--dsw-alias-border-l1); }
.an-result-toggle { display: flex; align-items: center; gap: 6px; width: 100%; padding: 5px 2px; border: 0; background: none; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); text-align: left; cursor: pointer; }
.an-result-toggle:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-result-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-state-idle-primary); }
.an-result-dot--done { background: var(--dsw-alias-state-success-primary); }
.an-result-dot--failed { background: var(--dsw-alias-state-error-primary); }
.an-result-dot--running { background: var(--dsw-alias-brand-primary); }
.an-result-dot--skipped, .an-result-dot--paused { background: var(--dsw-alias-state-idle-primary); }
.an-result-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.an-result-problem { flex: 1 2 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xxs-12); }
.an-result-problem--error { color: var(--dsw-alias-state-error-primary); }
.an-result-problem--warn { color: var(--dsw-alias-state-warn-primary); }
.an-result-output { margin: 0 0 6px; padding: 6px; max-height: 260px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12); line-height: 16px; white-space: pre-wrap; word-break: break-word; }
.an-esc-count { flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-esc-list { display: flex; flex-direction: column; gap: 3px; margin: 0 0 6px; padding: 6px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); }
.an-esc { display: flex; align-items: flex-start; gap: 6px; font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-esc-layer { flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); }
.an-esc-action { flex: none; font-weight: 500; color: var(--dsw-alias-label-primary); }
.an-esc-action--give_up { color: var(--dsw-alias-state-warn-primary); }
.an-esc-action--answer { color: var(--dsw-alias-state-success-primary); }
.an-esc-action--reassign { color: var(--dsw-alias-brand-primary); }
.an-esc-action--pending { color: var(--dsw-alias-label-secondary); }
.an-esc-detail { flex: 1 1 auto; min-width: 0; max-height: 48px; overflow: hidden; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
/* Work log (S8-2) */
.an-result-worklog { border-top: 1px solid var(--dsw-alias-border-l1); margin-bottom: 6px; }
.an-worklog { margin: 0 0 6px; padding: 0 0 0 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.an-worklog-entry { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-worklog-kind { flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); }
.an-worklog-kind--test, .an-worklog-kind--build { color: var(--dsw-alias-brand-primary); }
.an-worklog-kind--decision { color: var(--dsw-alias-state-warn-primary); }
.an-worklog-by { flex: none; color: var(--dsw-alias-label-primary); font-weight: 500; }
.an-worklog-summary { flex: 1 1 240px; min-width: 0; color: var(--dsw-alias-label-primary); white-space: pre-wrap; word-break: break-word; }
.an-worklog-detail { flex: 1 1 100%; color: var(--dsw-alias-label-secondary); }
.an-worklog-detail pre { margin: 2px 0 0; padding: 4px 6px; max-height: 160px; overflow: auto; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-1); white-space: pre-wrap; word-break: break-word; }
.an-esc-open { flex: none; padding: 0 6px; font: var(--dsw-font-xxs-12); }
.an-budget { margin: 0 0 6px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
`;
