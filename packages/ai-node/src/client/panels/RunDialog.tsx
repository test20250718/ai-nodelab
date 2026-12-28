/**
 * RunDialog — the form before a run (docs/01 §4.4; S8-3b, design §8.1). Top: 「将要运行」 — a one-line
 * summary (N AI agents · M will stop to ask you), then one card per AI node (title · model · parallel ·
 * a 2-line task excerpt · an `@ask · will stop and wait for you` badge when the task has @ask). Below:
 * one card per input node (label + textarea). The note that values are saved as defaults sits under
 * the inputs; a start failure shows as an error line ABOVE the actions, never only in the status
 * bar. "Start" hands the values to `onStart`.
 */
import * as React from 'react';

import type { Graph, GraphNodeOf, NodeId } from '../../../../graph-model/src/index.ts';
import { parseAsks } from '../../../../graph-model/src/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Markdown, MARKDOWN_CSS } from '../ui/markdown.tsx';
import { markdownToText } from '../ui/markdown.ts';
import { Modal, Style, Textarea } from '../ui/index.ts';
import type { Translate } from '../locale.ts';

export interface RunDialogProps {
  graph: Graph;
  /** Why the last 「开始」 did not start anything (shown inside the dialog; S7-1 review). */
  error?: string;
  /** While the start request is in flight: the button says so and is disabled. */
  busy?: boolean;
  onStart(inputs: Record<NodeId, string>): void;
  onCancel(): void;
  t: Translate;
}

/** Two-line excerpt of a task: the first non-@ask line, then the next, each trimmed. */
export function taskBrief(task: string, maxPerLine = 120): string[] {
  const lines = task.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('@ask'));
  return lines.slice(0, 2).map((line) => (Array.from(line).length > maxPerLine ? `${Array.from(line).slice(0, maxPerLine).join('')}…` : line));
}

export function RunDialog({ graph, error, busy = false, onStart, onCancel, t }: RunDialogProps): React.ReactElement {
  const inputs = graph.nodes.filter((node): node is GraphNodeOf<'input'> => node.op === 'input');
  const agents = graph.nodes.filter((node): node is GraphNodeOf<'agent'> => node.op === 'agent');
  const askNodes = agents.filter((node) => parseAsks(node.args.task).some((ask) => ask !== ''));
  const [values, setValues] = React.useState<Record<NodeId, string>>(() =>
    Object.fromEntries(inputs.map((node) => [node.id, node.args.value])),
  );
  const body = (
    <div className="an-run-form" data-ai-node-run-form="">
      <section className="an-run-plan" aria-label={t('run.dialog.plan')} data-ai-node-run-plan="">
        <div className="an-run-plan-head">
          <span className="an-run-plan-title">{t('run.dialog.plan')}</span>
          <span className="an-run-plan-summary">{t('run.dialog.planSummary', { agents: agents.length, asks: askNodes.length })}</span>
        </div>
        {agents.length === 0 ? <p className="an-field-hint">{t('run.dialog.noAgents')}</p> : null}
        <ol className="an-run-plan-list">
          {agents.map((node) => {
            const asks = parseAsks(node.args.task).filter((ask) => ask !== '');
            const brief = taskBrief(node.args.task);
            return (
              <li key={node.id} className="an-run-plan-item" data-ai-node-run-plan-node={node.id}>
                <div className="an-run-plan-row">
                  <span className="an-run-plan-name">{node.title.trim() || t('op.agent')}</span>
                  {node.args.model.trim() !== '' ? <span className="an-run-plan-meta">{node.args.model}</span> : null}
                  {node.args.parallelSafe ? <span className="an-run-plan-meta">{t('run.dialog.parallel')}</span> : null}
                </div>
                {brief.length === 0 ? null : (
                  <div className="an-run-plan-task" title={node.args.task}>{brief.map((line, i) => <div key={i} className="an-run-plan-task-line">{line}</div>)}</div>
                )}
                {asks.length > 0 ? (
                  <span className="an-run-plan-ask" data-ai-node-run-plan-ask={asks.length} title={asks.join('\n')}>
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2.5h8v5.5H5.5L3 10V8H2z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg>
                    {t('run.dialog.askBadge', { count: asks.length })}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>
      {inputs.length === 0 ? <p className="an-field-hint">{t('run.dialog.noInputs')}</p> : (
        <section className="an-run-inputs" aria-label={t('run.dialog.inputs')} data-ai-node-run-inputs="">
          {inputs.map((node) => (
            <label key={node.id} className="an-run-input">
              <span className="an-run-input-label">{node.title.trim() || t('op.input')}</span>
              <Textarea
                ariaLabel={node.title.trim() || t('op.input')}
                rows={inputs.length === 1 ? 8 : 4}
                value={values[node.id] ?? ''}
                placeholder={node.args.placeholder}
                onChange={(value) => setValues((current) => ({ ...current, [node.id]: value }))}
              />
            </label>
          ))}
          <p className="an-field-hint an-run-note" data-ai-node-run-form-note="">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M6 5.4v3M6 3.6v.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>
            {t('run.dialog.valuesNote')}
          </p>
        </section>
      )}
      {error === undefined ? null : <p className="an-run-error" role="alert" data-ai-node-run-error="">{error}</p>}
    </div>
  );
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={MARKDOWN_CSS} />
      <Style css={RUN_FORM_CSS} />
      <Modal
        size="center"
        title={t('run.dialog.title', { name: graph.name })}
        body={body}
        submitOnEnter={false}
        confirmLabel={busy ? t('run.starting') : t('run.dialog.start')}
        cancelLabel={t('confirm.cancel')}
        confirmDisabled={busy}
        onConfirm={() => onStart(values)}
        onCancel={onCancel}
      />
    </>
  );
}

const RUN_FORM_CSS = `
.an-run-form { display: flex; flex-direction: column; gap: 14px; }
.an-run-plan-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.an-run-plan-title { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-run-plan-summary { font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
.an-run-plan-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
.an-run-plan-item { position: relative; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); }
.an-run-plan-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.an-run-plan-name { font: var(--dsw-font-xs-strong-13); color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.an-run-plan-meta { flex: none; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-run-plan-task { margin-top: 2px; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-secondary); }
.an-run-plan-task-line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* @ask badge: warn-tertiary background + chat icon — "this node will stop and wait for you". */
.an-run-plan-ask { display: inline-flex; align-items: center; gap: 6px; margin-top: 6px; height: 22px; padding: 0 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxxs-11); font-weight: 500; }
.an-run-inputs { display: flex; flex-direction: column; gap: 10px; }
.an-run-input { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.an-run-input-label { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-run-input textarea { resize: vertical; }
.an-run-note { display: flex; align-items: center; gap: 6px; margin: 0; }
.an-run-note svg { flex: none; color: var(--dsw-alias-label-tertiary); }
/* The error sits above the actions (inside the scrolling body's end), error colour, role=alert. */
.an-run-error { margin: 0; padding: 8px 10px; border-radius: var(--dsw-radius-sm); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
`;
