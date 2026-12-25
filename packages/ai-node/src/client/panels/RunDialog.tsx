/**
 * RunDialog — the form before a run (docs/01 §4.4): one field per `input` node (title + the
 * node's own placeholder), prefilled with the node's default value. "Start" hands the values to
 * `onStart`. Reuses the self-written Modal (Esc cancels, focus trap).
 */
import * as React from 'react';

import type { Graph, GraphNodeOf } from '../../../../graph-model/src/index.ts';
import type { NodeId } from '../../../../graph-model/src/index.ts';
import { Modal, Textarea } from '../ui/index.ts';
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

export function RunDialog({ graph, error, busy = false, onStart, onCancel, t }: RunDialogProps): React.ReactElement {
  const inputs = graph.nodes.filter((node): node is GraphNodeOf<'input'> => node.op === 'input');
  const [values, setValues] = React.useState<Record<NodeId, string>>(() =>
    Object.fromEntries(inputs.map((node) => [node.id, node.args.value])),
  );
  const body = (
    <div className="an-run-form" data-ai-node-run-form="">
      {inputs.length === 0 ? <p className="an-field-hint">{t('run.dialog.noInputs')}</p> : null}
      {inputs.map((node) => (
        <label key={node.id} className="an-field">
          <span className="an-field-label">{node.title.trim() || t('op.input')}</span>
          <Textarea
            ariaLabel={node.title.trim() || t('op.input')}
            rows={3}
            value={values[node.id] ?? ''}
            placeholder={node.args.placeholder}
            onChange={(value) => setValues((current) => ({ ...current, [node.id]: value }))}
          />
        </label>
      ))}
      {inputs.length > 0 ? <p className="an-field-hint" data-ai-node-run-form-note="">{t('run.dialog.valuesNote')}</p> : null}
      {error === undefined ? null : <p className="an-run-error" role="alert" data-ai-node-run-error="">{error}</p>}
    </div>
  );
  return (
    <Modal
      title={t('run.dialog.title', { name: graph.name })}
      body={body}
      submitOnEnter={false}
      confirmLabel={busy ? t('run.starting') : t('run.dialog.start')}
      cancelLabel={t('confirm.cancel')}
      confirmDisabled={busy}
      onConfirm={() => onStart(values)}
      onCancel={onCancel}
    />
  );
}
