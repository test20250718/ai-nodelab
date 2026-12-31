/**
 * DecisionDialog — the graph-level modal for a node parked on the human layer (docs/01 §4.5, D8;
 * docs/02 §6; F64). Redone to the design (docs/design §5, S8-3): a centred 920×812 single column —
 * header (icon + title / pager + X), scrolling body (who asks → the question in markdown → an
 * optional one-line supervisor summary → three collapsed material cards), and a fixed footer with
 * the answer box. The answer is sent through `onAnswer`; the Host re-runs the node with it. Closing
 * keeps the question: the node keeps its 「待决策」 badge and the dialog can be reopened from the
 * card, the status bar or the result panel. Several parked nodes are paged with ‹ 1 / N ›.
 * A human never talks to the child session directly (F20).
 * The child's recommendation (packet.recommend, user request 2026-12-29: nearly every answer is
 * "go with the recommendation") is shown under the question, and one click sends it as the answer.
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/index.ts';
import type { EscalationDecision, EscalationPacket, NodeRun } from '../../shared/run-types.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Style } from '../ui/Style.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Markdown, MARKDOWN_CSS } from '../ui/markdown.tsx';
import { breakEnumerations } from '../ui/markdown.ts';
import { markdownToText } from '../ui/markdown.ts';
import { Textarea } from '../ui/TextInput.tsx';
import type { Translate } from '../locale.ts';

export interface DecisionItem {
  nodeId: NodeId;
  nodeTitle: string;
  record: NodeRun;
}

export interface DecisionDialogProps {
  items: DecisionItem[];
  onAnswer(nodeId: NodeId, answer: string): Promise<void>;
  /** Set while the answer is being delivered; the dialog waits for the Host. */
  busy: boolean;
  /** Error text of the last failed answer, if any. */
  error?: string;
  /** Open the supervisor child that decided an earlier AI layer of this node (S5-2). */
  onOpenSession?(sessionId: string): void;
  /** S11-4: 「再等等」 — this escalation never auto-answers; the node keeps waiting for a typed answer. */
  onKeepWaiting?(nodeId: NodeId): Promise<void>;
  onClose(): void;
  t: Translate;
}

/** `m:ss` under an hour, `h:mm:ss` above (the countdown to a timeout auto-answer, S11-4). */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Earlier AI layers of this node that a supervisor decided, newest first. */
export function supervisorLayers(record: NodeRun): { layer: number; decision: EscalationDecision; sessionId: string | undefined }[] {
  const out: { layer: number; decision: EscalationDecision; sessionId: string | undefined }[] = [];
  for (const escalation of record.escalations) {
    if (escalation.decision !== undefined && escalation.decision.action !== 'answer') {
      out.push({ layer: escalation.layer, decision: escalation.decision, sessionId: escalation.supervisorSessionId });
    }
  }
  return out.reverse();
}

/** The packet of the latest (unanswered) escalation of a parked node. */
export function latestPacket(record: NodeRun): EscalationPacket | undefined {
  for (let index = record.escalations.length - 1; index >= 0; index--) {
    const escalation = record.escalations[index];
    if (escalation !== undefined && escalation.decision === undefined) return escalation.packet;
  }
  return record.escalations[record.escalations.length - 1]?.packet;
}

/** One line of a supervisor decision, for the summary strip. */
function supervisorSummary(decision: EscalationDecision): string {
  switch (decision.action) {
    case 'give_up': return decision.reason;
    case 'guide': return decision.guidance;
    case 'reassign': return [decision.role, decision.task, decision.model].filter(Boolean).join(' · ');
    default: return '';
  }
}

/** A collapsed material card (design §5.5): 32px title row + a 2-line preview; expands to the full text. */
function MaterialCard({ label, text, mono, open, onToggle, t }: { label: string; text: string; mono?: boolean; open: boolean; onToggle(): void; t: Translate }): React.ReactElement {
  const preview = React.useMemo(() => markdownToText(text), [text]);
  return (
    <section className={open ? 'an-material an-material--open' : 'an-material'} data-ai-node-decision-material={label}>
      <button type="button" className="an-material-head" aria-expanded={open} onClick={onToggle}>
        <span className="an-material-chevron" aria-hidden="true">›</span>
        <span className="an-material-label">{label}</span>
        <span className="an-material-toggle">{open ? t('decision.collapse') : t('decision.expand')}</span>
      </button>
      {open ? (
        <div className="an-material-full">{mono ? <pre className="an-material-pre">{text}</pre> : <Markdown source={breakEnumerations(text)} softBreaks="br" />}</div>
      ) : (
        <div className={mono ? 'an-material-preview an-material-preview--mono' : 'an-material-preview'}>{preview}</div>
      )}
    </section>
  );
}

export function DecisionDialog({ items, onAnswer, busy, error, onOpenSession, onKeepWaiting, onClose, t }: DecisionDialogProps): React.ReactElement {
  const [page, setPage] = React.useState(0);
  const [answers, setAnswers] = React.useState<Record<NodeId, string>>({});
  const [openMaterials, setOpenMaterials] = React.useState<Record<string, boolean>>({});
  const [supervisorOpen, setSupervisorOpen] = React.useState(false);
  const current = items[Math.min(page, items.length - 1)];
  // S11-4: tick once a second while a countdown is on the record, so the strip stays honest.
  const countdownTo = current?.record.escalations[current.record.escalations.length - 1]?.autoAnswerAt;
  const [tick, setTick] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (countdownTo === undefined) return;
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [countdownTo]);
  if (current === undefined) return <></>;
  const packet = latestPacket(current.record);
  const layer = current.record.escalations[current.record.escalations.length - 1]?.layer ?? 0;
  const supervisors = supervisorLayers(current.record);
  const answer = answers[current.nodeId] ?? '';
  const canSend = answer.trim() !== '' && !busy;
  const recommend = (packet?.recommend ?? '').trim();
  const canGo = recommend !== '' && !busy;
  const submit = (): void => {
    if (!canSend) return;
    void onAnswer(current.nodeId, answer);
  };
  /** One click sends the child's own recommendation as the answer (it is kept in the box too, as a record). */
  const goRecommended = (): void => {
    if (!canGo) return;
    setAnswers((all) => ({ ...all, [current.nodeId]: recommend }));
    void onAnswer(current.nodeId, recommend);
  };
  const toggleMaterial = (key: string): void => setOpenMaterials((all) => ({ ...all, [key]: !all[key] }));
  const titleId = React.useId();

  const body = (
    <div className="an-decision" data-ai-node-decision={current.nodeId}>
      {/* Who is asking (design §5.3) */}
      <div className="an-decision-who">
        <span className="an-decision-who-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16"><rect x="2.5" y="3.5" width="11" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" /><circle cx="6" cy="8" r="1.1" fill="currentColor" /><circle cx="10" cy="8" r="1.1" fill="currentColor" /></svg>
        </span>
        <span className="an-decision-who-name">{current.nodeTitle}</span>
        <span className="an-decision-who-kind">{t('op.agent')}</span>
        <span className="an-decision-layer">{t('decision.layer', { layer: layer + 1 })}</span>
        <span className="an-decision-waiting"><span className="an-decision-waiting-dot" aria-hidden="true" />{t('decision.waiting')}</span>
      </div>

      {/* The question (design §5.4) — the loudest thing on the screen */}
      <section className="an-decision-question" data-ai-node-decision-question="">
        <div className="an-decision-label">{t('decision.question')}</div>
        {packet === undefined ? (
          <p className="an-decision-text">{t('decision.noPacket')}</p>
        ) : (
          <Markdown source={breakEnumerations(packet.question ?? packet.reason)} className="an-md--question" softBreaks="br" />
        )}
        {packet?.reason.startsWith('[预算]') ? <div className="an-decision-note">{t('decision.budgetNote')}</div> : null}
      </section>

      {/* The child's recommendation (2026-12-29): shown in full; the filled footer button sends it as the answer. */}
      {recommend !== '' ? (
        <section className="an-decision-recommend" data-ai-node-decision-recommend="">
          <div className="an-decision-label">{t('decision.recommend')}</div>
          <Markdown source={breakEnumerations(recommend)} className="an-md--question" softBreaks="br" />
        </section>
      ) : null}

      {/* Materials (design §5.5) */}
      {packet !== undefined ? (
        <div className="an-decision-materials">
          <div className="an-decision-materials-head">
            <span>{t('decision.materials')}</span>
            <span className="an-decision-materials-hint">{t('decision.materialsHint')}</span>
          </div>
          {supervisors.length > 0 ? (
            <div className={supervisorOpen ? 'an-supervisor an-supervisor--open' : 'an-supervisor'} data-ai-node-decision-supervisors={current.nodeId}>
              <button type="button" className="an-supervisor-head" aria-expanded={supervisorOpen} onClick={() => setSupervisorOpen((v) => !v)}>
                <span className="an-supervisor-icon" aria-hidden="true">🤖</span>
                <span className="an-supervisor-name">{t('decision.supervisor')}</span>
                <span className={`an-esc-action an-esc-action--${supervisors[0]!.decision.action}`}>{t(`escalation.action.${supervisors[0]!.decision.action}`)}</span>
                <span className="an-supervisor-reason">{supervisorSummary(supervisors[0]!.decision)}</span>
                <span className="an-material-chevron" aria-hidden="true">›</span>
              </button>
              {supervisorOpen ? (
                <ul className="an-supervisor-list">
                  {supervisors.map((item) => (
                    <li key={item.layer} className="an-supervisor-item">
                      <span className={`an-esc-action an-esc-action--${item.decision.action}`}>{t('decision.layer', { layer: item.layer + 1 })} · {t(`escalation.action.${item.decision.action}`)}</span>
                      <span className="an-supervisor-reason">{supervisorSummary(item.decision)}</span>
                      {item.sessionId !== undefined && onOpenSession !== undefined ? (
                        <button type="button" className="an-link" data-ai-node-open-supervisor={item.sessionId} onClick={() => onOpenSession(item.sessionId as string)}>{t('escalation.openSupervisor')}</button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {packet.reason !== '' && packet.reason !== packet.question ? (
            <MaterialCard label={t('decision.why')} text={packet.reason} open={openMaterials.why === true} onToggle={() => toggleMaterial('why')} t={t} />
          ) : null}
          {packet.attempted !== '' ? (
            <MaterialCard label={t('decision.attempted')} text={packet.attempted} open={openMaterials.attempted === true} onToggle={() => toggleMaterial('attempted')} t={t} />
          ) : null}
          {packet.partialOutput !== undefined && packet.partialOutput !== '' ? (
            <MaterialCard label={t('decision.partial')} text={packet.partialOutput} mono open={openMaterials.partial === true} onToggle={() => toggleMaterial('partial')} t={t} />
          ) : null}
          {/* The block could not be read as JSON (rare with the lenient reader): show it raw so the question stays readable. */}
          {packet.malformed !== undefined && packet.malformed !== '' ? (
            <MaterialCard label={t('decision.malformed')} text={packet.malformed} mono open={openMaterials.malformed === true} onToggle={() => toggleMaterial('malformed')} t={t} />
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      <Style css={AN_CSS} />
      <Style css={MARKDOWN_CSS} />
      <Style css={DECISION_CSS} />
      <Modal
        bare
        size="center"
        maskInert
        dragHint={t('decision.dragHint')}
        persistKey="decision"
        title={t('decision.dialogTitle')}
        confirmLabel={busy ? t('decision.sending') : t('decision.send')}
        cancelLabel={t('decision.later')}
        confirmDisabled={!canSend}
        onConfirm={submit}
        onCancel={onClose}
        body={
          <>
            <div className="an-dialog-header an-decision-header" title={t('decision.dragHint')}>
              <span className="an-decision-title-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 2.5 14 13H2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><path d="M8 6.5v3.2M8 11.3v.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
              </span>
              <h2 id={titleId} className="an-decision-title">{t('decision.dialogTitle')}</h2>
              {items.length > 1 ? (
                <div className="an-decision-pager" role="group" aria-label={t('decision.pager', { index: page + 1, total: items.length })}>
                  <button type="button" className="an-decision-pager-btn" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))} aria-label={t('decision.prev')}>‹</button>
                  <span className="an-decision-pager-count">{t('decision.pager', { index: page + 1, total: items.length })}</span>
                  <span className="an-decision-dots" aria-hidden="true">
                    {items.map((item, index) => <span key={item.nodeId} className={index === page ? 'an-decision-dot an-decision-dot--on' : 'an-decision-dot'} />)}
                  </span>
                  <button type="button" className="an-decision-pager-btn" disabled={page >= items.length - 1} onClick={() => setPage((p) => Math.min(items.length - 1, p + 1))} aria-label={t('decision.next')}>›</button>
                </div>
              ) : null}
              <button type="button" className="an-modal-x" onClick={onClose} aria-label={t('decision.later')} title={t('decision.later')} data-ai-node-modal-close="">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
              </button>
            </div>
            <div className="an-dialog-body">{body}</div>
            <div className="an-dialog-footer an-decision-footer">
              <div className="an-decision-answer-row">
                <label className="an-decision-answer-label" htmlFor={`${titleId}-answer`}>{t('decision.answer')}</label>
                <span className="an-decision-answer-target">{t('decision.answerTarget', { name: current.nodeTitle })}</span>
              </div>
              <Textarea
                id={`${titleId}-answer`}
                ariaLabel={t('decision.answer')}
                rows={3}
                value={answer}
                placeholder={t('decision.answerPlaceholder')}
                onChange={(value) => setAnswers((all) => ({ ...all, [current.nodeId]: value }))}
                autoFocusTarget
              />
              {error === undefined ? null : <p className="an-decision-error" role="alert" data-ai-node-decision-error="">{error}</p>}
              {/* S11-4: nobody answered in time → the recommendation goes out by itself; 「再等等」 cancels that for this question. */}
              {countdownTo !== undefined && recommend !== '' ? (
                <div className="an-decision-countdown" data-ai-node-decision-countdown={formatCountdown(countdownTo - tick)} role="status">
                  <span className="an-decision-countdown-dot" aria-hidden="true" />
                  <span className="an-decision-countdown-text">{t('decision.autoAnswerIn', { time: formatCountdown(countdownTo - tick) })}</span>
                  {onKeepWaiting !== undefined ? (
                    <button type="button" className="an-btn an-btn--ghost an-btn--sm" disabled={busy} onClick={() => void onKeepWaiting?.(current.nodeId)} data-ai-node-decision-keep-waiting="">{t('decision.keepWaiting')}</button>
                  ) : null}
                </div>
              ) : null}
              <div className="an-decision-actions">
                <span className="an-decision-shortcut">{t('decision.shortcutHint')}</span>
                <button type="button" className="an-btn an-btn--ghost an-decision-later" onClick={onClose}>{t('decision.later')}</button>
                {recommend !== '' ? (
                  <button type="button" className="an-btn an-btn--primary an-btn--run an-decision-send" disabled={!canGo} onClick={goRecommended} title={t('decision.recommendHint')} data-ai-node-decision-recommend-go="">
                    {busy ? t('decision.sending') : t('decision.recommendGo')} <span aria-hidden="true">→</span>
                  </button>
                ) : null}
                <button type="button" className={recommend === '' ? 'an-btn an-btn--primary an-btn--run an-decision-send' : 'an-btn an-decision-send an-decision-send--own'} disabled={!canSend} onClick={submit} data-ai-node-decision-send="">
                  {busy ? t('decision.sending') : t('decision.send')}
                  {recommend === '' ? ' ' : ''}
                  {recommend === '' ? <span aria-hidden="true">→</span> : null}
                </button>
              </div>
            </div>
          </>
        }
      />
    </>
  );
}

const DECISION_CSS = `
/* Header (design §5.2) */
.an-decision-header { align-items: center; }
.an-decision-title-icon { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-primary); flex: none; }
.an-decision-title { flex: 1 1 auto; min-width: 0; margin: 0; font: var(--dsw-font-base-strong-16); line-height: 24px; color: var(--dsw-alias-label-primary); }
.an-decision-pager { display: flex; align-items: center; gap: 6px; flex: none; }
.an-decision-pager-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); font-size: 18px; line-height: 1; cursor: pointer; }
.an-decision-pager-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.an-decision-pager-btn:disabled { color: var(--dsw-alias-state-idle-primary); cursor: default; }
.an-decision-pager-btn:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.an-decision-pager-count { font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.an-decision-dots { display: inline-flex; gap: 4px; margin-left: 2px; }
.an-decision-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--dsw-alias-border-l2); }
.an-decision-dot--on { background: var(--dsw-alias-brand-primary); }
/* Body (design §5.3–5.5) */
.an-decision { display: flex; flex-direction: column; gap: 12px; }
.an-decision-who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.an-decision-who-icon { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); flex: none; }
.an-decision-who-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-s-strong-14); color: var(--dsw-alias-label-primary); }
.an-decision-who-kind { flex: none; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-decision-layer { flex: none; padding: 1px 6px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); font: var(--dsw-font-xxxs-11); line-height: 16px; color: var(--dsw-alias-label-secondary); }
.an-decision-waiting { display: inline-flex; align-items: center; gap: 6px; flex: none; margin-left: auto; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-decision-waiting-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); }
.an-decision-question { padding: 14px 16px; border-radius: var(--dsw-radius-sm); border-left: 3px solid var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-tertiary); }
.an-decision-label { margin: 0 0 6px; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-decision-text { margin: 0; color: var(--dsw-alias-label-primary); font: var(--dsw-font-base-16); line-height: 24px; white-space: pre-wrap; word-break: break-word; }
.an-decision-note { margin-top: 8px; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
/* Materials */
.an-decision-materials { display: flex; flex-direction: column; gap: 8px; }
.an-decision-materials-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-decision-materials-hint { font: var(--dsw-font-xxxs-11); font-weight: 400; color: var(--dsw-alias-label-tertiary); }
.an-material { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.an-material-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 0 10px 0 8px; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.an-material-head:hover { background: var(--dsw-alias-interactive-bg-hover); border-radius: var(--dsw-radius-sm); }
.an-material-head:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; border-radius: var(--dsw-radius-sm); }
.an-material-chevron { display: inline-block; width: 12px; color: var(--dsw-alias-label-secondary); transform: rotate(0deg); transition: transform 120ms ease; }
.an-material--open .an-material-chevron, .an-supervisor--open .an-material-chevron { transform: rotate(90deg); }
.an-material-label { flex: 1 1 auto; min-width: 0; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-material-toggle { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-material-preview { padding: 0 12px 10px 28px; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
.an-material-preview--mono { font-family: var(--ds-font-family-code, monospace); font-size: 11px; line-height: 17px; }
.an-material-full { padding: 0 12px 12px 12px; }
.an-material-pre { margin: 0; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-markdown-code-block); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12); line-height: 18px; font-family: var(--ds-font-family-code, monospace); white-space: pre-wrap; word-break: break-word; }
/* Supervisor strip (design §5.5) */
.an-supervisor { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); }
.an-supervisor-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 38px; padding: 0 10px 0 8px; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.an-supervisor-head:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.an-supervisor-icon { flex: none; font-size: 14px; }
.an-supervisor-name { flex: none; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-supervisor-reason { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-supervisor-list { margin: 0; padding: 0 10px 10px; list-style: none; display: flex; flex-direction: column; gap: 6px; }
.an-supervisor-item { display: flex; align-items: flex-start; gap: 8px; font: var(--dsw-font-xxs-12); line-height: 18px; }
.an-supervisor-item .an-supervisor-reason { white-space: pre-wrap; }
.an-esc-action { flex: none; font-weight: 500; color: var(--dsw-alias-label-primary); }
.an-esc-action--give_up { color: var(--dsw-alias-state-warn-primary); }
.an-esc-action--answer { color: var(--dsw-alias-state-success-primary); }
.an-esc-action--reassign { color: var(--dsw-alias-brand-primary); }
.an-link { flex: none; padding: 0; border: 0; background: none; color: var(--dsw-alias-brand-primary); font: var(--dsw-font-xxs-12); text-decoration: underline; cursor: pointer; }
/* Footer (design §5.6) */
.an-decision-footer { display: flex; flex-direction: column; gap: 8px; }
.an-decision-answer-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.an-decision-answer-label { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-decision-answer-target { font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-decision-footer textarea { min-height: 84px; height: 84px; resize: none; font: var(--dsw-font-xs-13); line-height: 20px; }
.an-decision-error { margin: 0; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
.an-decision-actions { display: flex; align-items: center; gap: 8px; }
.an-decision-shortcut { flex: 1 1 auto; min-width: 0; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
.an-decision-later { flex: none; }
.an-decision-send { flex: none; min-height: 34px; }
.an-decision-send:disabled { background: var(--dsw-alias-button-primary-dimmed); border-color: var(--dsw-alias-button-primary-dimmed); color: var(--dsw-alias-label-secondary); }
/* Recommendation (2026-12-29): what the child suggests; the filled footer button sends it as the answer,
   and the typed answer becomes the secondary button next to it. */
.an-decision-recommend { padding: 12px 16px; border-radius: var(--dsw-radius-sm); border-left: 3px solid var(--dsw-alias-state-success-primary); background: var(--dsw-alias-bg-layer-1); }
.an-decision-recommend .an-decision-label { margin-bottom: 4px; }
.an-decision-send--own { min-height: 34px; }
/* Countdown (S11-4) */
.an-decision-countdown { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-primary); }
.an-decision-countdown-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); animation: an-decision-pulse 1s ease-in-out infinite; }
.an-decision-countdown-text { flex: 1 1 auto; min-width: 0; }
@keyframes an-decision-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .an-material-chevron { transition: none; } }
`;
