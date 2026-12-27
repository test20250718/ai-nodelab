/**
 * StatusBar — bottom strip (22 px): operation hint on the left (follows the gesture), design-time
 * state on the right (docs/01 §4.3): `可运行` when `validateGraph` is empty, else `N 个问题 · first`.
 * S4-2 adds the running state next to it. The zoom readout stays as a muted trailing item.
 *
 * Live regions: the hint (changes only when a gesture starts or ends), the graph-level state, and a
 * hidden line announcing the selection. The zoom percentage changes on every wheel tick and stays
 * outside them so a screen reader is not flooded.
 */
import * as React from 'react';

import type { Graph } from '../../../../graph-model/src/index.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';
import type { GraphIssue } from '../../../../graph-model/src/validate.ts';
import type { Run } from '../../shared/run-types.ts';
import { runProgress } from '../run/runLive.ts';
import type { Translate } from '../locale.ts';
import { Style } from '../ui/index.ts';

export const STATUS_CSS = `
.an-status {
  box-sizing: border-box;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 22px;
  padding: 0 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  line-height: 1;
  white-space: nowrap;
}
.an-status-hint { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.an-status-state { flex: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.an-status-dirty { color: var(--dsw-alias-state-warn-primary); }
.an-status-notice { color: var(--dsw-alias-state-error-primary); }
.an-status-ok { color: var(--dsw-alias-state-success-primary); }
.an-status-warn { color: var(--dsw-alias-state-warn-primary); }
.an-status-zoom { color: var(--dsw-alias-label-secondary); }
/* Running state on the right (docs/01 §4.4) and the stop button next to the hint. */
.an-status-run--running, .an-status-run--paused { color: var(--dsw-alias-brand-primary); }
.an-status-run--done { color: var(--dsw-alias-state-success-primary); }
.an-status-run--stopped { color: var(--dsw-alias-label-secondary); }
.an-status-run--failed { color: var(--dsw-alias-state-error-primary); }
.an-status-stop { flex: none; margin-right: 8px; }
/* The 「N 个待决策」entry in the status bar: warn colour, breathing, hover/focus inverts (2026-12-27). */
.an-status-waiting { padding: 0 5px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: var(--dsw-radius-xs); background: transparent; color: var(--dsw-alias-state-warn-primary); font: var(--dsw-font-xxs-strong-12); line-height: 16px; cursor: pointer; animation: an-status-breathe 1.6s ease-in-out infinite; }
.an-status-waiting:hover, .an-status-waiting:focus-visible { background: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-bg-layer-1); outline: none; }
@keyframes an-status-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
@media (prefers-reduced-motion: reduce) { .an-status-waiting { animation: none; } }
/* Screen-reader-only text. */
.an-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
`;

export interface StatusBarProps {
  graph: Graph | null;
  /** Still loading: the right-hand state stays quiet instead of flashing "no graph" (S7-1). */
  loading?: boolean;
  /** `validateGraph(graph)` — the design-time state on the right. */
  issues: readonly GraphIssue[];
  dirty: boolean;
  zoom: number;
  /** Replaces the default hint, e.g. while a node awaits placement. */
  hint?: string;
  /** Transient line (refused connection, failed save, run started…); shown in the hint's place while present. */
  notice?: string;
  /** Tone of the notice line; `error` draws it in the error colour, `ok` in the success colour. */
  noticeTone?: 'error' | 'ok';
  /** Screen-reader announcement of what is selected (a node's title, or "edge selected"); changes only on selection. */
  announcement?: string;
  /** The run attached to the view: the right-hand state becomes the running state (docs/01 §4.4). */
  run?: Run | null;
  /** Shown instead of the default hint while a run is live or finished. */
  runHint?: string;
  /** Stop the live run; present only while `run.status` is `running`/`paused`. */
  onStop?: () => void;
  /** Pause the running run / resume the paused one (S6-3). */
  onPause?: () => void;
  onResume?: () => void;
  /** Open the decision dialog for every waiting node (2026-12-27). */
  onOpenDecisions?(): void;
  t: Translate;
}

export function StatusBar({ graph, loading = false, issues, dirty, zoom, hint, notice, noticeTone = 'error', announcement, run, runHint, onStop, onPause, onResume, onOpenDecisions, t }: StatusBarProps): React.ReactElement {
  const live = run !== undefined && run !== null && (run.status === 'running' || run.status === 'paused');
  const running = run?.status === 'running';
  const paused = run?.status === 'paused';
  const progress = run === undefined || run === null ? null : runProgress(run);
  const lead = notice ?? runHint ?? hint ?? t('status.hint');
  return (
    <>
      <Style css={STATUS_CSS} />
      <div className="an-status" role="group" aria-label={t('status.title')}>
        <span className={notice === undefined ? 'an-status-hint' : `an-status-hint ${noticeTone === 'ok' ? 'an-status-ok' : 'an-status-notice'}`} role="status" title={lead}>
          {lead}
        </span>
        {running && onPause !== undefined ? (
          <button type="button" className="an-btn an-btn--ghost an-status-stop" onClick={onPause} data-ai-node-pause="">
            {t('run.pause')}
          </button>
        ) : null}
        {paused && onResume !== undefined ? (
          <button type="button" className="an-btn an-btn--ghost an-status-stop" onClick={onResume} data-ai-node-resume="">
            {t('run.resume')}
          </button>
        ) : null}
        {live && onStop !== undefined ? (
          <button type="button" className="an-btn an-btn--ghost an-status-stop" onClick={onStop} data-ai-node-stop="">
            {t('run.stop')}
          </button>
        ) : null}
        <span className="an-status-state">
          <span role="status">
            {progress !== null ? (
              <span className={`an-status-run an-status-run--${run?.status ?? 'running'}`}>
                {t('run.progress', { done: progress.done, total: progress.total, status: t(`run.status.${progress.status}`) })}
                {progress.waiting > 0 ? (
                  // 「N 个待决策」is the second way into the decision dialog (2026-12-27); it breathes until answered.
                  onOpenDecisions !== undefined ? (
                    <>
                      {' · '}
                      <button type="button" className="an-status-waiting" onClick={onOpenDecisions} data-ai-node-open-decisions={progress.waiting} title={t('run.progress.waitingHint')}>
                        <span aria-hidden="true">💬</span> {t('run.progress.waiting', { count: progress.waiting })}
                      </button>
                    </>
                  ) : ` · ${t('run.progress.waiting', { count: progress.waiting })}`
                ) : ''}
                {progress.escalated > 0 ? ` · ${t('run.progress.escalated', { count: progress.escalated })}` : ''}
                {progress.failed > 0 ? ` · ${t('run.progress.failed', { count: progress.failed })}` : ''}
              </span>
            ) : graph === null ? (
              loading ? '' : t('status.noGraph')
            ) : issues.length === 0 ? (
              <span className="an-status-ok">{t('status.ready')}</span>
            ) : (
              <span className="an-status-warn">
                {t('status.issueCount', { count: issues.length })}
                {' · '}
                {issueText(issues[0] as GraphIssue, graph, t)}
              </span>
            )}
            {dirty ? (
              <>
                {' · '}
                <span className="an-status-dirty">{t('status.unsaved')}</span>
              </>
            ) : null}
          </span>
          <span className="an-status-zoom">
            {' · '}
            {t('status.zoom', { percent: Math.round(zoom * 100) })}
          </span>
        </span>
        <span className="an-sr-only" role="status" aria-atomic="true">
          {announcement ?? ''}
        </span>
      </div>
    </>
  );
}

/** The first issue in one line, localized by code (graph-model's own messages are Chinese data). */
export function issueText(issue: GraphIssue, graph: Graph, t: Translate): string {
  const node = issue.nodeId === undefined ? undefined : graph.nodes.find((item) => item.id === issue.nodeId);
  const key = `issue.${issue.code}`;
  const label = t(key);
  // A code without a locale line (a new validator rule) falls back to the validator's own message
  // instead of the `??key??` placeholder the locale returns (S7-1 review).
  const text = label === `??${key}??` || label === key ? issue.message : label;
  if (node === undefined) return text;
  const spec = specOf(node.op);
  const custom = node.title.trim();
  const name = custom === '' || custom === spec.label ? t(`op.${node.op}`) : custom;
  return `${t('issue.of', { name })}${text}`;
}
