/**
 * RunDialog — the form before a run (docs/01 §4.4): a compact strip on top listing what the run
 * will execute (agent nodes, their task brief, `@ask` markers), then one field per `input` node
 * (title + the node's own placeholder) filling the rest of a near-full-viewport dialog, prefilled
 * with the node's default value. "Start" hands the values to `onStart`. Reuses the self-written
 * Modal (Esc cancels, focus trap).
 */
import * as React from 'react';

import type { Graph, GraphNodeOf } from '../../../../graph-model/src/index.ts';
import type { NodeId } from '../../../../graph-model/src/index.ts';
import { parseAsks } from '../../../../graph-model/src/index.ts';
import { AN_CSS, Modal, Style, Textarea } from '../ui/index.ts';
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

/** First line of a task, trimmed, for the run list. */
export function taskBrief(task: string, max = 80): string {
  const first = task.split('\n').map((line) => line.trim()).find((line) => line !== '' && !line.startsWith('@ask')) ?? '';
  const chars = Array.from(first);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : first;
}

export function RunDialog({ graph, error, busy = false, onStart, onCancel, t }: RunDialogProps): React.ReactElement {
  const inputs = graph.nodes.filter((node): node is GraphNodeOf<'input'> => node.op === 'input');
  const agents = graph.nodes.filter((node): node is GraphNodeOf<'agent'> => node.op === 'agent');
  const [values, setValues] = React.useState<Record<NodeId, string>>(() =>
    Object.fromEntries(inputs.map((node) => [node.id, node.args.value])),
  );
  const body = (
    <div className="an-run-form" data-ai-node-run-form="">
      <aside className="an-run-form-plan" aria-label={t('run.dialog.plan')} data-ai-node-run-plan="">
        <div className="an-panel-title">{t('run.dialog.plan')}</div>
        <ol className="an-run-plan">
          {agents.map((node) => {
            const asks = parseAsks(node.args.task).filter((ask) => ask !== '');
            return (
              <li key={node.id} className="an-run-plan-item" data-ai-node-run-plan-node={node.id}>
                <span className="an-run-plan-title">{node.title.trim() || t('op.agent')}</span>
                {node.args.model.trim() !== '' ? <span className="an-run-plan-meta">{node.args.model}</span> : null}
                {node.args.parallelSafe ? <span className="an-run-plan-meta">{t('run.dialog.parallel')}</span> : null}
                <span className="an-run-plan-task">{taskBrief(node.args.task, 120)}</span>
                {asks.map((ask, index) => (
                  <span key={index} className="an-run-plan-ask" data-ai-node-run-plan-ask="">{t('run.dialog.askBadge', { ask })}</span>
                ))}
              </li>
            );
          })}
        </ol>
      </aside>
      <div className="an-run-form-inputs">
        {inputs.length === 0 ? <p className="an-field-hint">{t('run.dialog.noInputs')}</p> : null}
        {inputs.map((node) => (
          <label key={node.id} className="an-field an-run-input">
            <span className="an-field-label">{node.title.trim() || t('op.input')}</span>
            <Textarea
              ariaLabel={node.title.trim() || t('op.input')}
              rows={1}
              value={values[node.id] ?? ''}
              placeholder={node.args.placeholder}
              onChange={(value) => setValues((current) => ({ ...current, [node.id]: value }))}
            />
          </label>
        ))}
        {inputs.length > 0 ? <p className="an-field-hint" data-ai-node-run-form-note="">{t('run.dialog.valuesNote')}</p> : null}
        {error === undefined ? null : <p className="an-run-error" role="alert" data-ai-node-run-error="">{error}</p>}
      </div>
    </div>
  );
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={RUN_FORM_CSS} />
      <Modal
        fullscreen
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

/* Stacked (2026-12-27 user request): the plan is a compact strip on top; the inputs fill the rest. */
const RUN_FORM_CSS = `
.an-run-form { display: flex; flex-direction: column; gap: 12px; min-width: 0; height: 100%; }
.an-run-form-plan { flex: none; }
.an-run-plan { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 8px; }
.an-run-plan-item { display: flex; flex-direction: column; gap: 2px; max-width: 320px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-run-plan-title { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-strong-12); }
.an-run-plan-meta { color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-run-plan-task { color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
.an-run-plan-ask { color: var(--dsw-alias-state-warn-primary); }
.an-run-form-inputs { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 10px; }
.an-run-input { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.an-run-input .an-textarea { flex: 1 1 auto; min-height: 120px; height: 100%; resize: none; }
.an-run-error { flex: none; margin: 0; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); }
`;
