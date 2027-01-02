/**
 * ResultPanel — the 「运行」 tab of the right panel (S8-3, design §4.7): run head (state icon +
 * word + elapsed) → 4px progress bar + N/M → the 「N 个待决策 · 去答复」 CTA → a timeline with one
 * row per executable node (icon + title + status word + meta; the live / waiting / failed rows carry
 * a faint tint; the row expands to output, budget, escalation history and 「打开对话」) → the work
 * log card (collapsed by default). Failed rows come with their error in the error colour.
 */
import * as React from 'react';

import type { Graph, NodeId } from '../../../../graph-model/src/index.ts';
import type { NodeRun, Run } from '../../shared/run-types.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Markdown, MARKDOWN_CSS } from '../ui/markdown.tsx';
import { Style } from '../ui/Style.tsx';
import type { Translate } from '../locale.ts';
import { formatDuration, resultNodes } from '../run/runLive.ts';

export interface ResultPanelProps {
  graph: Graph;
  run: Run;
  /** Open a row's child conversation in the sidebar (S4-3); rows without one show no button. */
  onOpenChild?(nodeId: string): void;
  /** Open an arbitrary child session of this run (the supervisor of an escalation layer). */
  onOpenSession?(sessionId: string): void;
  /** Open the decision dialog for every waiting node (the CTA). */
  onOpenDecisions?(): void;
  /** S11-7: continue this failed run from the node that failed. */
  onRetryFailed?(): void;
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
  if (warning === 'EDIT_IGNORED') return t('run.warning.editIgnored');
  if (warning.startsWith('MISSING_REF:')) return t('run.warning.missingRef', { refs: warning.slice('MISSING_REF:'.length).split(',').join(', ') });
  if (warning.startsWith('RETRY:')) return t('run.warning.retry', { detail: warning.slice('RETRY:'.length).slice(0, 80) });
  if (warning.startsWith('[预算]')) return warning;
  return warning;
}

/** One escalation layer as a line: who decided, what, and a way to open the supervisor's chat. */
function EscalationLine({ record, onOpenSession, t }: { record: EscalationLineRecord; onOpenSession?: (sessionId: string) => void; t: Translate }): React.ReactElement {
  const kind = record.decision === undefined ? 'pending' : record.decision.action;
  // S11-4: say when the answer was the child's own recommendation sent after a timeout, and when a
  // waiting question will go that way.
  const timedOut = record.decision?.action === 'answer' && record.decision.by === 'timeout';
  const autoAt = kind === 'pending' && record.autoAnswerAt !== undefined ? record.autoAnswerAt : undefined;
  const text = record.decision === undefined
    ? (record.packet?.question ?? record.reason)
    : record.decision.action === 'give_up' ? record.decision.reason
      : record.decision.action === 'guide' ? record.decision.guidance
        : record.decision.action === 'reassign' ? [record.decision.role, record.decision.task, record.decision.model].filter(Boolean).join(' · ')
          : record.decision.answer;
  return (
    <div className="an-esc" data-ai-node-esc-layer={record.layer}>
      <span className="an-esc-layer">{t('decision.layer', { layer: record.layer + 1 })}</span>
      <span className={`an-esc-action an-esc-action--${kind}`} data-ai-node-esc-by={timedOut ? 'timeout' : undefined}>{timedOut ? t('escalation.action.answerTimeout') : t(`escalation.action.${kind}`)}</span>
      <span className="an-esc-detail">{text}</span>
      {autoAt !== undefined ? <span className="an-esc-auto" data-ai-node-esc-auto-at={autoAt}>{t('escalation.autoAnswerAt', { time: new Date(autoAt).toLocaleTimeString() })}</span> : null}
      {record.supervisorSessionId !== undefined && onOpenSession !== undefined ? (
        <button type="button" className="an-link" data-ai-node-open-supervisor={record.supervisorSessionId} onClick={() => onOpenSession(record.supervisorSessionId as string)}>{t('escalation.openSupervisor')}</button>
      ) : null}
    </div>
  );
}
type EscalationLineRecord = { layer: number; reason: string; decision?: EscalationRecordLite; packet?: { question?: string }; supervisorSessionId?: string; autoAnswerAt?: number };
type EscalationRecordLite = { action: 'guide' | 'reassign' | 'give_up' | 'answer'; reason?: string; guidance?: string; role?: string; task?: string; model?: string; answer?: string; by?: 'human' | 'timeout' };

/** 18px status icon: check / chat / spinner / alert / dot (design §4.7, state = colour + icon + word). */
function StatusIcon({ status }: { status: NodeRun['status'] }): React.ReactElement {
  switch (status) {
    case 'done': return <svg className="an-tl-icon an-tl-icon--done" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="currentColor" opacity="0.15" /><path d="M5.5 9.5l2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case 'waiting_human': return <svg className="an-tl-icon an-tl-icon--waiting" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 4h11v7.5H8L5 14v-2.5H3.5z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>;
    case 'escalated': return <svg className="an-tl-icon an-tl-icon--escalated" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 3 15.5 14.5h-13z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M9 7.5v3M9 12.3v.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case 'running': return <span className="an-btn__spinner an-tl-spinner" aria-hidden="true" />;
    case 'failed': return <svg className="an-tl-icon an-tl-icon--failed" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="currentColor" opacity="0.15" /><path d="M6 6l6 6M12 6l-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
    case 'paused': return <svg className="an-tl-icon an-tl-icon--paused" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M7.5 6v6M10.5 6v6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
    case 'skipped': return <svg className="an-tl-icon an-tl-icon--skipped" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2" /></svg>;
    default: return <svg className="an-tl-icon an-tl-icon--pending" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="3" fill="currentColor" /></svg>;
  }
}

export function ResultPanel({ graph, run, onOpenChild, onOpenSession, onOpenDecisions, onRetryFailed, t }: ResultPanelProps): React.ReactElement {
  const [open, setOpen] = React.useState<Record<NodeId, boolean>>({ [primaryOutput(run)]: true });
  const [logOpen, setLogOpen] = React.useState(false);
  const elapsed = formatDuration((run.endedAt ?? Date.now()) - run.startedAt);
  const live = run.status === 'running' || run.status === 'paused';
  const nodes = resultNodes(run);
  const done = nodes.filter((n) => run.nodes[n.id]?.status === 'done').length;
  const total = nodes.length;
  const waiting = nodes.filter((n) => run.nodes[n.id]?.status === 'waiting_human').length;
  const runError = run.error === undefined ? '' : run.error.includes('@') ? describeNodeError(run.error.slice(0, run.error.indexOf('@')), t) : describeNodeError(run.error, t);
  const statusWord = t(`run.status.${run.status}`);
  const toggle = (id: NodeId): void => setOpen((all) => ({ ...all, [id]: !all[id] }));
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={MARKDOWN_CSS} />
      <Style css={RESULT_CSS} />
      <section className="an-result" data-ai-node-result-panel="" data-ai-node-run-status={run.status} aria-label={t('run.result.title')}>
        {/* 1. run head */}
        <div className="an-result-head">
          <span className={`an-result-status an-result-status--${run.status}`} role="status">
            {live ? <span className="an-btn__spinner an-result-spinner" aria-hidden="true" /> : <StatusIcon status={run.status === 'done' ? 'done' : run.status === 'failed' ? 'failed' : 'paused'} />}
            {statusWord}
          </span>
          {elapsed === undefined ? null : <span className="an-result-elapsed">{elapsed}</span>}
        </div>
        {runError === '' ? null : <div className="an-result-problem an-result-problem--error an-result-run-error" role="alert">{runError}</div>}
        {run.status === 'failed' && onRetryFailed !== undefined ? (
          <button type="button" className="an-result-cta" onClick={onRetryFailed} data-ai-node-retry-failed-cta="" title={t('run.result.retryFailedHint')}>
            <span className="an-result-cta-text">{t('run.result.retryFailed')}</span>
            <span className="an-result-cta-go">{t('run.result.retryFailedHint')}</span>
          </button>
        ) : null}
        {/* 2. progress bar + N/M */}
        <div className="an-result-progress">
          <span className="an-result-bar" aria-hidden="true"><span className={`an-result-bar-fill an-result-bar-fill--${waiting > 0 ? 'waiting' : run.status}`} style={{ width: `${total === 0 ? 0 : Math.round((done / total) * 100)}%` }} /></span>
          <span className="an-result-count">{done} / {total}</span>
        </div>
        {/* 3. waiting CTA */}
        {waiting > 0 && onOpenDecisions !== undefined ? (
          <button type="button" className="an-result-cta" onClick={onOpenDecisions} data-ai-node-open-decisions={waiting} data-ai-node-result-cta="">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 3h9v6H6.5L4 11V9H2.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
            <span className="an-result-cta-text">{t('run.progress.waiting', { count: waiting })}</span>
            <span className="an-result-cta-go">{t('decision.cta.go')}</span>
            <span aria-hidden="true">→</span>
          </button>
        ) : null}
        {/* 4. timeline */}
        <ol className="an-timeline" aria-label={t('run.result.timeline')}>
          {nodes.map((node) => {
            const state = run.nodes[node.id];
            if (state === undefined) return null;
            const isOpen = open[node.id] === true;
            const word = t(`run.status.node.${state.status}`);
            const problem = state.status === 'failed' && state.error !== undefined ? describeNodeError(state.error, t) : describeWarning(state.warning, t);
            const meta = state.steps > 0 ? `${state.steps} ${t('run.result.steps')}${node.op === 'agent' && node.args.budget.maxSteps > 0 ? ` / ${node.args.budget.maxSteps}` : ''}` : '';
            return (
              <li key={node.id} className={`an-tl-row an-tl-row--${state.status}${isOpen ? ' an-tl-row--open' : ''}`} data-ai-node-result={node.id} data-ai-node-result-status={state.status}>
                <button type="button" className="an-tl-head" aria-expanded={isOpen} onClick={() => toggle(node.id)} data-ai-node-result-toggle={node.id}>
                  <StatusIcon status={state.status} />
                  <span className="an-tl-title">{node.title.trim() || t(`op.${node.op}`)}</span>
                  <span className={`an-tl-word an-tl-word--${state.status}`}>{word}</span>
                  {meta === '' ? null : <span className="an-tl-meta">{meta}</span>}
                  {state.edited ? <span className="an-tl-meta an-tl-edited" data-ai-node-result-edited={node.id}>{t('run.edited')}</span> : null}
                  <span className="an-tl-chevron" aria-hidden="true">›</span>
                </button>
                {!isOpen ? null : (
                  <div className="an-tl-body">
                    {problem === '' ? null : <div className={state.status === 'failed' ? 'an-result-problem an-result-problem--error' : 'an-result-problem an-result-problem--warn'} role={state.status === 'failed' ? 'alert' : undefined}>{problem}</div>}
                    {state.budgetUsage !== undefined ? <div className="an-tl-meta an-tl-budget">{t('run.result.budgetUsage', { steps: state.budgetUsage.steps, time: formatDuration(state.budgetUsage.elapsedMs) ?? '' })}</div> : null}
                    {state.escalations.length > 0 ? (
                      <div className="an-esc-list" data-ai-node-result-escalations={node.id}>
                        {state.escalations.map((record) => <EscalationLine key={`${record.layer}:${record.at}`} record={record} onOpenSession={onOpenSession} t={t} />)}
                      </div>
                    ) : null}
                    {state.output !== undefined && state.output !== '' ? (
                      node.op === 'output' ? <Markdown source={state.output} className="an-result-output" softBreaks="br" /> : <pre className="an-result-output an-result-output--mono">{state.output}</pre>
                    ) : null}
                    <div className="an-tl-actions">
                      {state.childSessionId !== undefined && onOpenChild !== undefined ? (
                        <button type="button" className="an-link" data-ai-node-result-open={node.id} onClick={() => onOpenChild(node.id)}>{t('run.result.open')}</button>
                      ) : null}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {/* 5. work log card (collapsed by default) */}
        {run.worklog !== undefined && run.worklog.length > 0 ? (
          <section className={logOpen ? 'an-worklog-card an-worklog-card--open' : 'an-worklog-card'} data-ai-node-worklog="" data-ai-node-worklog-count={run.worklog.length}>
            <button type="button" className="an-worklog-head" aria-expanded={logOpen} onClick={() => setLogOpen((v) => !v)}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 3h9M2.5 7h9M2.5 11h6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
              <span className="an-worklog-title">{t('worklog.title', { count: run.worklog.length })}</span>
              <span className="an-worklog-toggle">{logOpen ? t('worklog.collapse') : t('worklog.expand')}</span>
              <span className="an-tl-chevron" aria-hidden="true">›</span>
            </button>
            {logOpen ? (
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
            ) : null}
          </section>
        ) : null}
      </section>
    </>
  );
}

/** The first `output` node, expanded by default when the run finished. */
function primaryOutput(run: Run): NodeId {
  for (const node of run.graphSnapshot.nodes) if (node.op === 'output') return node.id;
  return '';
}

const RESULT_CSS = `
.an-result { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 2px 0 8px; }
/* 1. head */
.an-result-head { display: flex; align-items: center; gap: 8px; font: var(--dsw-font-xs-strong-13); }
.an-result-status { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-primary); }
.an-result-status--running, .an-result-status--paused { color: var(--dsw-alias-brand-primary); }
.an-result-status--done { color: var(--dsw-alias-state-success-primary); }
.an-result-status--failed { color: var(--dsw-alias-state-error-primary); }
.an-result-status--stopped { color: var(--dsw-alias-label-secondary); }
.an-result-spinner { width: 14px; height: 14px; }
.an-result-elapsed { margin-left: auto; font: var(--dsw-font-xxxs-11); font-weight: 400; color: var(--dsw-alias-label-secondary); }
.an-result-run-error { margin: 0; padding: 6px 8px; border-radius: var(--dsw-radius-sm); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); white-space: normal; }
/* 2. progress */
.an-result-progress { display: flex; align-items: center; gap: 8px; }
.an-result-bar { flex: 1 1 auto; display: block; height: 4px; border-radius: 2px; background: var(--dsw-alias-border-l2); overflow: hidden; }
.an-result-bar-fill { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-state-success-primary); transition: width 200ms ease; }
.an-result-bar-fill--running, .an-result-bar-fill--paused { background: var(--dsw-alias-brand-primary); }
.an-result-bar-fill--failed { background: var(--dsw-alias-state-error-primary); }
.an-result-bar-fill--waiting { background: var(--dsw-alias-state-warn-primary); }
.an-result-count { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
/* 3. CTA */
.an-result-cta { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 0 10px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-strong-12); text-align: left; cursor: pointer; animation: an-status-breathe 1.6s ease-in-out infinite; }
.an-result-cta:hover, .an-result-cta:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.an-result-cta:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.an-result-cta-go { margin-left: auto; font-weight: 400; color: var(--dsw-alias-label-secondary); }
@keyframes an-status-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
/* 4. timeline */
.an-timeline { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
.an-tl-row { border-radius: var(--dsw-radius-sm); }
.an-tl-row--running, .an-tl-row--waiting_human, .an-tl-row--escalated { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); }
.an-tl-row--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
.an-tl-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 2px 6px 2px 4px; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; border-radius: var(--dsw-radius-sm); }
.an-tl-head:hover { background: var(--dsw-alias-interactive-bg-hover); }
.an-tl-head:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.an-tl-icon { flex: none; color: var(--dsw-alias-label-tertiary); }
.an-tl-icon--done { color: var(--dsw-alias-state-success-primary); }
.an-tl-icon--waiting, .an-tl-icon--escalated { color: var(--dsw-alias-state-warn-primary); }
.an-tl-icon--failed { color: var(--dsw-alias-state-error-primary); }
.an-tl-icon--paused { color: var(--dsw-alias-label-secondary); }
.an-tl-spinner { flex: none; width: 14px; height: 14px; margin: 2px; color: var(--dsw-alias-brand-primary); }
.an-tl-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xs-13); color: var(--dsw-alias-label-primary); }
.an-tl-word { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-tl-word--running { color: var(--dsw-alias-brand-primary); }
.an-tl-word--waiting_human, .an-tl-word--escalated { color: var(--dsw-alias-state-warn-primary); }
.an-tl-word--failed { color: var(--dsw-alias-state-error-primary); }
.an-tl-word--done { color: var(--dsw-alias-state-success-primary); }
.an-tl-meta { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.an-tl-chevron { flex: none; width: 12px; color: var(--dsw-alias-label-secondary); transform: rotate(0deg); transition: transform 120ms ease; }
.an-tl-row--open .an-tl-chevron, .an-worklog-card--open .an-tl-chevron { transform: rotate(90deg); }
.an-tl-body { display: flex; flex-direction: column; gap: 6px; padding: 2px 6px 8px 30px; }
.an-tl-budget { color: var(--dsw-alias-label-secondary); }
.an-result-problem { margin: 0; font: var(--dsw-font-xxs-12); line-height: 18px; white-space: pre-wrap; word-break: break-word; }
.an-result-problem--error { color: var(--dsw-alias-state-error-primary); }
.an-result-problem--warn { color: var(--dsw-alias-state-warn-primary); }
.an-result-output { margin: 0; padding: 8px; max-height: 260px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.an-result-output--mono { font: var(--dsw-font-xxs-12); line-height: 18px; font-family: var(--ds-font-family-code, monospace); white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-primary); }
.an-esc-list { display: flex; flex-direction: column; gap: 4px; padding: 6px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); }
.an-esc { display: flex; align-items: flex-start; gap: 6px; font: var(--dsw-font-xxs-12); line-height: 18px; }
.an-esc-layer { flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); }
.an-esc-action { flex: none; font-weight: 500; color: var(--dsw-alias-label-primary); }
.an-esc-action--give_up { color: var(--dsw-alias-state-warn-primary); }
.an-esc-action--answer { color: var(--dsw-alias-state-success-primary); }
.an-esc-action--reassign { color: var(--dsw-alias-brand-primary); }
.an-esc-action--pending { color: var(--dsw-alias-label-secondary); }
.an-esc-auto { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-esc-detail { flex: 1 1 auto; min-width: 0; max-height: 72px; overflow: hidden; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
.an-tl-actions { display: flex; gap: 8px; }
.an-link { padding: 0; border: 0; background: none; color: var(--dsw-alias-brand-primary); font: var(--dsw-font-xxs-12); text-decoration: underline; cursor: pointer; }
/* 5. work log card */
.an-worklog-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.an-worklog-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 0 10px 0 8px; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); text-align: left; cursor: pointer; border-radius: var(--dsw-radius-sm); }
.an-worklog-head:hover { background: var(--dsw-alias-interactive-bg-hover); }
.an-worklog-head:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.an-worklog-title { flex: 1 1 auto; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-worklog-toggle { font: var(--dsw-font-xxxs-11); }
.an-worklog { margin: 0; padding: 0 10px 10px; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.an-worklog-entry { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font: var(--dsw-font-xxs-12); line-height: 18px; }
.an-worklog-kind { flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxxs-11); font-weight: 500; }
.an-worklog-kind--test, .an-worklog-kind--build { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); }
.an-worklog-kind--decision { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: var(--dsw-alias-label-primary); }
.an-worklog-by { flex: none; font-weight: 500; color: var(--dsw-alias-label-primary); }
.an-worklog-summary { flex: 1 1 200px; min-width: 0; color: var(--dsw-alias-label-primary); white-space: pre-wrap; word-break: break-word; }
.an-worklog-detail { flex: 1 1 100%; color: var(--dsw-alias-label-secondary); }
.an-worklog-detail pre { margin: 2px 0 0; padding: 6px; max-height: 160px; overflow: auto; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-markdown-code-block); white-space: pre-wrap; word-break: break-word; font: var(--dsw-font-xxs-12); }
@media (prefers-reduced-motion: reduce) { .an-result-cta { animation: none; } .an-tl-chevron, .an-result-bar-fill { transition: none; } }
`;
