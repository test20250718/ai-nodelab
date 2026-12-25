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
  onStart(inputs: Record<NodeId, string>): void;
  onCancel(): void;
  t: Translate;
}

export function RunDialog({ graph, onStart, onCancel, t }: RunDialogProps): React.ReactElement {
  const inputs = graph.nodes.filter((node): node is GraphNodeOf<'input'> => node.op === 'input');
  const [values, setValues] = React.useState<Record<NodeId, string>>(() =>
    Object.fromEntries(inputs.map((node) => [node.id, node.args.value])),
  );
  const body = (
    <div className="an-run-form" data-ai-node-run-form="">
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
    </div>
  );
  return (
    <Modal
      title={t('run.dialog.title', { name: graph.name })}
      body={body}
      confirmLabel={t('run.dialog.start')}
      cancelLabel={t('confirm.cancel')}
      onConfirm={() => onStart(values)}
      onCancel={onCancel}
    />
  );
}
