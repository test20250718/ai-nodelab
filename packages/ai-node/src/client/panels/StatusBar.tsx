/**
 * StatusBar — the view's bottom bar (S8-3, design §4.9): 40px. Running: spinner + state + N/M +
 * an 88px progress bar + the 「N 个待决策」button (left) · a quiet hint (middle) · Pause / Stop
 * (right). Design time: the hint (left) · 「可运行」 or 「N 个问题 · first」 (right). The zoom
 * readout moved to the canvas overlay and 「未保存」 to the toolbar chip (both S8-3).
 */
import * as React from 'react';

import type { Graph, GraphIssue } from '../../../../graph-model/src/index.ts';
import type { Run } from '../../shared/run-types.ts';
import { runProgress } from '../run/runLive.ts';
import type { Translate } from '../locale.ts';
import { Style } from '../ui/Style.tsx';
import { issueText } from './issueText.ts';

export interface StatusBarProps {
  graph: Graph | null;
  /** Still loading: the right-hand state stays quiet instead of flashing "no graph" (S7-1). */
  loading?: boolean;
  /** `validateGraph(graph)` — the design-time state on the right. */
  issues: readonly GraphIssue[];
  /** A transient notice (error / ok) that replaces the hint until the next gesture. */
  hint?: string | undefined;
  notice?: string | undefined;
  noticeTone?: 'error' | 'ok';
  /** Selection announcement (read by screen readers). */
  announcement?: string | undefined;
  run: Run | null | undefined;
  /** Shown while running / paused (what the run is doing or how to resume). */
  runHint?: string | undefined;
  onStop?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  /** S11-7: continue a failed run from the node that failed. */
  onRetryFailed?: () => void;
  /** Open the decision dialog for every waiting node (2026-12-27). */
  onOpenDecisions?(): void;
  /** Number of waiting nodes, so the CTA can render even without a live progress frame. */
  waitingCount?: number;
  t: Translate;
}

export function StatusBar({ graph, loading = false, issues, hint, notice, noticeTone = 'error', announcement, run, runHint, onStop, onPause, onResume, onRetryFailed, onOpenDecisions, waitingCount, t }: StatusBarProps): React.ReactElement {
  const live = run !== undefined && run !== null && (run.status === 'running' || run.status === 'paused');
  const running = run?.status === 'running';
  const paused = run?.status === 'paused';
  const progress = run === undefined || run === null ? null : runProgress(run);
  const waiting = waitingCount ?? progress?.waiting ?? 0;
  const lead = notice ?? runHint ?? hint ?? (graph === null || graph.nodes.length === 0 ? t('status.emptyLeft') : t('status.hint'));
  const statusWord = run === undefined || run === null ? '' : t(`run.status.${run.status}`);
  return (
    <>
      <Style css={STATUS_CSS} />
      <div className="an-status" role="group" aria-label={t('status.title')} data-ai-node-status-bar="" data-ai-node-status-mode={live ? 'run' : 'design'}>
        <div className="an-status-left">
          {announcement === undefined ? null : <span className="an-sr-only" role="status">{announcement}</span>}
          {live && progress !== null ? (
            <>
              <span className={`an-status-state an-status-state--${run?.status ?? 'running'}`} role="status" data-ai-node-status-progress="">
                {(running || run?.status === 'paused') ? <span className="an-btn__spinner an-status-spinner" aria-hidden="true" /> : null}
                <span className="an-status-word">{statusWord}</span>
                <span className="an-status-count">{progress.done} / {progress.total}</span>
              </span>
              <span className="an-status-bar" aria-hidden="true" data-ai-node-status-bar-fill={progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}>
                <span className="an-status-bar-fill" style={{ width: `${progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}%` }} />
              </span>
              {waiting > 0 && onOpenDecisions !== undefined ? (
                <button type="button" className="an-status-waiting" onClick={onOpenDecisions} data-ai-node-open-decisions={waiting} title={t('run.progress.waitingHint')}>
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2.5h8v5.5H5.5L3 10V8H2z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg>
                  {t('run.progress.waiting', { count: waiting })}
                </button>
              ) : null}
            </>
          ) : null}
          <span className={notice === undefined ? 'an-status-hint' : `an-status-hint ${noticeTone === 'ok' ? 'an-status-ok' : 'an-status-notice'}`} role="status" title={lead} data-ai-node-status-lead="">
            {lead}
          </span>
        </div>
        <div className="an-status-right">
          {live && paused && onResume !== undefined ? (
            <button type="button" className="an-btn an-btn--ghost an-btn--sm" onClick={onResume} data-ai-node-resume="">{t('run.resume')}</button>
          ) : null}
          {live && running && onPause !== undefined ? (
            <button type="button" className="an-btn an-btn--ghost an-btn--sm" onClick={onPause} data-ai-node-pause="">{t('run.pause')}</button>
          ) : null}
          {live && onStop !== undefined ? (
            <button type="button" className="an-btn an-btn--ghost an-btn--sm" onClick={onStop} data-ai-node-stop="">{t('run.stop')}</button>
          ) : null}
          {!live && run?.status === 'failed' && onRetryFailed !== undefined ? (
            <button type="button" className="an-btn an-btn--ghost an-btn--sm" onClick={onRetryFailed} data-ai-node-retry-failed="" title={t('run.result.retryFailedHint')}>{t('run.retryFailed')}</button>
          ) : null}
          {!live && progress !== null ? (
            <span className={`an-status-state an-status-state--${run?.status ?? 'done'}`}>{statusWord}{progress.total > 0 ? <span className="an-status-count">{progress.done} / {progress.total}</span> : null}</span>
          ) : null}
          {!live && progress === null ? (
            graph === null
              ? (loading ? '' : <span className="an-status-state an-status-state--idle" data-ai-node-status-state="no-graph">{t('status.noGraph')}</span>)
              : graph.nodes.length === 0
                ? <span className="an-status-state an-status-state--idle" data-ai-node-status-state="empty">{t('status.emptyRight')}</span>
                : issues.length === 0
                  ? <span className="an-status-state an-status-state--ready" data-ai-node-status-state="ready">{t('status.ready')}</span>
                  : (
                    <span className="an-status-state an-status-state--issues" role="status" data-ai-node-status-state="issues" title={issueText(issues[0] as GraphIssue, graph, t)}>
                      {t('status.issueCount', { count: issues.length })} · {issueText(issues[0] as GraphIssue, graph, t)}
                    </span>
                  )
          ) : null}
        </div>
      </div>
    </>
  );
}

export const STATUS_CSS = `
.an-status { box-sizing: border-box; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 40px; padding: 0 12px; border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); line-height: 1; white-space: nowrap; }
.an-status-left, .an-status-right { display: flex; align-items: center; gap: 10px; min-width: 0; }
.an-status-left { flex: 1 1 auto; }
.an-status-right { flex: none; }
.an-status-hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
.an-status-notice { color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
.an-status-ok { color: var(--dsw-alias-state-success-primary); font: var(--dsw-font-xxs-12); }
.an-status-state { display: inline-flex; align-items: center; gap: 6px; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; }
.an-status-count { font: var(--dsw-font-xxxs-11); font-weight: 400; color: var(--dsw-alias-label-secondary); }
.an-status-state--running, .an-status-state--paused { color: var(--dsw-alias-brand-primary); }
.an-status-state--done, .an-status-state--ready { color: var(--dsw-alias-state-success-primary); }
.an-status-state--stopped, .an-status-state--idle { color: var(--dsw-alias-label-secondary); }
.an-status-state--failed, .an-status-state--issues { color: var(--dsw-alias-state-error-primary); }
.an-status-state--issues { color: var(--dsw-alias-state-warn-primary); max-width: 420px; }
.an-status-spinner { width: 12px; height: 12px; }
.an-status-bar { display: inline-block; width: 88px; height: 4px; border-radius: 2px; background: var(--dsw-alias-border-l2); overflow: hidden; }
.an-status-bar-fill { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-state-success-primary); transition: width 200ms ease; }
.an-status[data-ai-node-status-mode="run"] .an-status-bar-fill { background: var(--dsw-alias-brand-primary); }
/* The 「N 个待决策」pill: warn-tertiary background + label-primary text (11px on warn is unreadable on white). */
.an-status-waiting { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxxs-11); font-weight: 500; line-height: 1; cursor: pointer; animation: an-status-breathe 1.6s ease-in-out infinite; }
.an-status-waiting:hover, .an-status-waiting:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.an-status-waiting:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
@keyframes an-status-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
@media (prefers-reduced-motion: reduce) { .an-status-waiting { animation: none; } .an-status-bar-fill { transition: none; } }
.an-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (max-width: 800px) { .an-status-hint { display: none; } }
`;
