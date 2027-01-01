/**
 * InputNodeForm / OutputNodeForm / NoteNodeForm — the small per-op forms.
 * Input: the placeholder shown in the run dialog and the default value — and, while a run is
 * viewed, what THAT run actually received (a queue item, or values typed at start) above them
 * (2027-01-01: a queue run was paused because the form showed only the saved default).
 * Output: the optional template (empty = concatenate upstream outputs in order) with references.
 * Note: free text.
 */
import * as React from 'react';

import type { InputArgs, NoteArgs, OutputArgs } from '../../../../graph-model/src/types.ts';
import { upstreamNodes } from '../../../../graph-model/src/graph.ts';
import { Field, Textarea, TextInput } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { insertAtCursor, refToken } from './formLogic.ts';
import { RefMenu } from './RefMenu.tsx';
import type { GraphNodeFormProps } from './formProps.ts';

export function InputNodeForm({ node, onArgs, runInput, t }: GraphNodeFormProps<'input', InputArgs> & { runInput?: string }): React.ReactElement {
  const args = node.args;
  return (
    <>
      {runInput !== undefined ? (
        <Field label={t('props.input.runValue')} hint={runInput === args.value ? t('props.input.runValueSame') : t('props.input.runValueHint')}>
          <pre className="an-props-runinput" data-ai-node-run-input="">{runInput}</pre>
        </Field>
      ) : null}
      <Field label={t('props.input.placeholder')} hint={t('props.input.placeholderHint')}>
        <TextInput ariaLabel={t('props.input.placeholder')} value={args.placeholder} onChange={(placeholder) => onArgs((current) => ({ ...current, placeholder }))} />
      </Field>
      <Field label={t('props.input.value')} hint={t('props.input.valueHint')}>
        <Textarea ariaLabel={t('props.input.value')} rows={3} value={args.value} onChange={(value) => onArgs((current) => ({ ...current, value }))} />
      </Field>
    </>
  );
}

export function OutputNodeForm({ node, graph, onArgs, t }: GraphNodeFormProps<'output', OutputArgs>): React.ReactElement {
  const args = node.args;
  const upstream = upstreamNodes(graph, node.id);
  const templateRef = React.useRef<HTMLTextAreaElement>(null);
  const caretAfter = React.useRef<number | null>(null);
  React.useLayoutEffect(() => {
    const caret = caretAfter.current;
    if (caret === null || templateRef.current === null) return;
    caretAfter.current = null;
    templateRef.current.focus();
    templateRef.current.setSelectionRange(caret, caret);
  });
  const insertRef = (nodeId: string): void => {
    const el = templateRef.current;
    const start = el?.selectionStart ?? args.template.length;
    const end = el?.selectionEnd ?? start;
    const next = insertAtCursor(args.template, refToken(nodeId), start, end);
    caretAfter.current = next.caret;
    onArgs((current) => ({ ...current, template: next.text }));
  };
  return (
    <Field
      label={t('props.output.template')}
      trailing={<RefMenu upstream={upstream} onPick={insertRef} t={t} />}
      hint={`${t('props.output.templateHint')} ${t('props.agent.refHint', { ref: '{{nX}}' })}`}
    >
      <Textarea
        ariaLabel={t('props.output.template')}
        rows={6}
        textareaRef={templateRef}
        value={args.template}
        placeholder={t('props.output.templatePlaceholder')}
        onChange={(template) => onArgs((current) => ({ ...current, template }))}
      />
    </Field>
  );
}

export function NoteNodeForm({ node, onArgs, t }: GraphNodeFormProps<'note', NoteArgs>): React.ReactElement {
  const args = node.args;
  return (
    <Field label={t('props.note.text')} hint={t('props.note.textHint')}>
      <Textarea ariaLabel={t('props.note.text')} rows={6} value={args.text} onChange={(text) => onArgs((current) => ({ ...current, text }))} />
    </Field>
  );
}
