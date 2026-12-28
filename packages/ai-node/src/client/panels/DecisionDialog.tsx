/**
 * DecisionDialog — the graph-level modal for a node parked on the human layer (docs/01 §4.5, D8;
 * docs/02 §6; F64). Shows what the child asked, what it tried and what it has so far; the answer is
 * sent through `onAnswer` and the Host continues the child with it. Closing keeps the question: the
 * node keeps its 「待决策」 badge and the dialog comes back when the view re-opens. Several parked
 * nodes are paged with ‹ n/N ›. A human never talks to the child session directly (F20).
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/index.ts';
import type { EscalationDecision, EscalationPacket, NodeRun } from '../../shared/run-types.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Button, Modal, Style, Textarea } from '../ui/index.ts';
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
  onClose(): void;
  t: Translate;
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

export function DecisionDialog({ items, onAnswer, busy, error, onOpenSession, onClose, t }: DecisionDialogProps): React.ReactElement {
  const [page, setPage] = React.useState(0);
  const [answers, setAnswers] = React.useState<Record<NodeId, string>>({});
  const current = items[Math.min(page, items.length - 1)];
  if (current === undefined) return <></>;
  const packet = latestPacket(current.record);
  const layer = current.record.escalations[current.record.escalations.length - 1]?.layer ?? 0;
  const supervisors = supervisorLayers(current.record);
  const answer = answers[current.nodeId] ?? '';
  const submit = (): void => {
    if (answer.trim() === '' || busy) return;
    void onAnswer(current.nodeId, answer);
  };
  const body = (
    <div className="an-decision" data-ai-node-decision={current.nodeId}>
      {items.length > 1 ? (
        <div className="an-decision-pager">
          <Button disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>‹</Button>
          <span>{t('decision.page', { index: page + 1, total: items.length })}</span>
          <Button disabled={page >= items.length - 1} onClick={() => setPage((p) => Math.min(items.length - 1, p + 1))}>›</Button>
        </div>
      ) : null}
      <div className="an-decision-head">
        <span className="an-decision-title">{t('decision.title', { name: current.nodeTitle })}</span>
        <span className="an-decision-layer">{t('decision.layer', { layer })}</span>
      </div>
      {supervisors.length > 0 ? (
        <div className="an-decision-supervisors" data-ai-node-decision-supervisors={current.nodeId}>
          {supervisors.map((item) => (
            <div key={item.layer} className="an-decision-supervisor">
              <span className={`an-esc-action an-esc-action--${item.decision.action}`}>{t(`escalation.action.${item.decision.action}`)}</span>
              <span className="an-decision-supervisor-reason">{item.decision.action === 'give_up' ? item.decision.reason : item.decision.action === 'guide' ? item.decision.guidance : item.decision.action === 'reassign' ? [item.decision.role, item.decision.task, item.decision.model].filter(Boolean).join(' · ') : ''}</span>
              {item.sessionId !== undefined && onOpenSession !== undefined ? (
                <Button data={{ 'data-ai-node-open-supervisor': item.sessionId }} onClick={() => onOpenSession(item.sessionId as string)}>{t('escalation.openSupervisor')}</Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {packet === undefined ? (
        <p className="an-decision-text">{t('decision.noPacket')}</p>
      ) : (
        <>
          <section className="an-decision-section an-decision-question">
            <h3 className="an-decision-label">{t('decision.question')}</h3>
            <div className="an-decision-text">{packet.question ?? packet.reason}</div>
            {packet.reason.startsWith('[预算]') ? <div className="an-decision-note">{t('decision.budgetNote')}</div> : null}
          </section>
          <div className="an-decision-side" data-ai-node-decision-side="">
            {packet.reason !== '' && packet.reason !== packet.question ? (
              <details className="an-decision-section" open>
                <summary className="an-decision-label">{t('decision.why')}</summary>
                <div className="an-decision-text">{packet.reason}</div>
              </details>
            ) : null}
            {packet.attempted !== '' ? (
              <details className="an-decision-section" open>
                <summary className="an-decision-label">{t('decision.attempted')}</summary>
                <div className="an-decision-text">{packet.attempted}</div>
              </details>
            ) : null}
            {packet.partialOutput !== undefined && packet.partialOutput !== '' ? (
              <details className="an-decision-section" open>
                <summary className="an-decision-label">{t('decision.partial')}</summary>
                <pre className="an-decision-output">{packet.partialOutput}</pre>
              </details>
            ) : null}
          </div>
        </>
      )}
      <label className="an-field an-decision-answer">
        <span className="an-field-label">{t('decision.answer')}</span>
        <Textarea
          ariaLabel={t('decision.answer')}
          rows={6}
          value={answer}
          placeholder={t('decision.answerPlaceholder')}
          onChange={(value) => setAnswers((all) => ({ ...all, [current.nodeId]: value }))}
        />
      </label>
      {error === undefined ? null : <p className="an-decision-error" role="alert">{error}</p>}
    </div>
  );
  return (
    <>
      <Style css={DECISION_CSS} />
      <Style css={AN_CSS} />
      <Modal
        fullscreen
        maskInert
        title={t('decision.dialogTitle')}
        body={body}
        confirmLabel={busy ? t('decision.sending') : t('decision.send')}
        cancelLabel={t('decision.later')}
        onConfirm={submit}
        onCancel={onClose}
      />
    </>
  );
}

const DECISION_CSS = `
.an-decision { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: auto auto auto minmax(0, 1fr) auto; grid-template-areas: "pager pager" "head head" "supervisors supervisors" "question side" "answer answer"; gap: 10px 14px; min-width: 0; height: 100%; }
/* The material row takes the leftover height and each column scrolls inside; the answer row stays in view. */
.an-decision-question, .an-decision-side { min-height: 0; overflow: auto; }
.an-decision-pager { grid-area: pager; display: flex; align-items: center; gap: 8px; justify-self: end; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-decision-head { grid-area: head; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.an-decision-title { font: var(--dsw-font-s-strong-14); color: var(--dsw-alias-label-primary); }
.an-decision-layer { flex: none; padding: 1px 6px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-state-warn-primary); font: var(--dsw-font-xxs-12); }
.an-decision-supervisors { grid-area: supervisors; display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); }
.an-decision-question { grid-area: question; }
/* The long material (why / attempted / partial output) stacks in the right column, each piece scrolls in its own box. */
.an-decision-side { grid-area: side; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.an-decision-section { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; min-width: 0; }
.an-decision-question { border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--dsw-alias-state-warn-primary); border-radius: var(--dsw-radius-xs); padding: 8px 10px; background: var(--dsw-alias-bg-layer-1); }
.an-decision-label { margin: 0 0 4px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-strong-12); cursor: pointer; }
.an-decision-text { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); line-height: 18px; white-space: pre-wrap; word-break: break-word; }
/* Host global styles may paint pre/code with their own (dark) colours; inside the dialog the
   token colours win (2026-12-28 user report: a black block covered the text at the bottom). */
.an-decision-text pre, .an-decision-text code, .an-decision-output, .an-decision-output * { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.an-decision-text pre { margin: 4px 0; padding: 6px; border-radius: var(--dsw-radius-xs); white-space: pre-wrap; }
.an-decision-text code { padding: 0 3px; border-radius: var(--dsw-radius-xs); font-family: var(--ds-font-family-code, monospace); font-size: 12px; }
.an-decision-question .an-decision-text { max-height: none; overflow: visible; }
.an-decision-output { margin: 0; padding: 6px; max-height: none; overflow: visible; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12); line-height: 16px; white-space: pre-wrap; word-break: break-word; }
.an-decision-answer { grid-area: answer; }
.an-decision-answer .an-input, .an-decision-answer textarea { width: 100%; }
.an-decision-error { grid-area: answer; margin: 0; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
.an-decision-note { margin-top: 6px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-decision-supervisor { display: flex; align-items: flex-start; gap: 6px; font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-decision-supervisor-reason { flex: 1 1 auto; min-width: 0; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
.an-esc-action--guide { color: var(--dsw-alias-brand-primary); }
.an-esc-action--give_up { color: var(--dsw-alias-state-warn-primary); }
.an-esc-action--reassign { color: var(--dsw-alias-brand-primary); }
@media (max-width: 900px) { .an-decision { grid-template-columns: minmax(0, 1fr); grid-template-areas: "pager" "head" "supervisors" "question" "side" "answer"; } }
`;
