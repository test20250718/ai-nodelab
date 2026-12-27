/**
 * AgentNodeForm — role · task (with upstream references) · model · toolset (preset) · budget ·
 * parallel-safe. Every change is written straight back into the graph through `onArgs`
 * (immutable update; the owner marks the graph dirty). Numbers commit on blur / Enter.
 */
import * as React from 'react';

import type { AgentArgs, Graph, GraphNodeOf } from '../../../../graph-model/src/types.ts';
import { upstreamNodes } from '../../../../graph-model/src/graph.ts';
import { Field, NumberInput, Select, Switch, Textarea, TextInput, Tooltip } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { insertAtCursor, minutesToMs, msToMinutes, refToken } from './formLogic.ts';
import type { ModelOptionsState } from './useModelOptions.ts';
import type { PresetOptionsState } from './usePresetOptions.ts';
import { RefMenu } from './RefMenu.tsx';

export interface AgentNodeFormProps {
  node: GraphNodeOf<'agent'>;
  graph: Graph;
  onArgs(updater: (args: AgentArgs) => AgentArgs): void;
  /** Host model catalog / preset roster, read once by the hosting panel. */
  models: ModelOptionsState;
  presets: PresetOptionsState;
  t: Translate;
}

export function AgentNodeForm({ node, graph, onArgs, models, presets, t }: AgentNodeFormProps): React.ReactElement {
  const args = node.args;
  const upstream = upstreamNodes(graph, node.id);
  const taskRef = React.useRef<HTMLTextAreaElement>(null);
  // Caret to restore after the task text changes through a reference insertion.
  const caretAfter = React.useRef<number | null>(null);
  React.useLayoutEffect(() => {
    const caret = caretAfter.current;
    if (caret === null || taskRef.current === null) return;
    caretAfter.current = null;
    taskRef.current.focus();
    taskRef.current.setSelectionRange(caret, caret);
  });

  const insertRef = (nodeId: string): void => {
    const el = taskRef.current;
    const start = el?.selectionStart ?? args.task.length;
    const end = el?.selectionEnd ?? start;
    const next = insertAtCursor(args.task, refToken(nodeId), start, end);
    caretAfter.current = next.caret;
    onArgs((current) => ({ ...current, task: next.text }));
  };

  const inherit = { id: '', label: t('props.agent.modelInherit') };
  return (
    <>
      <Field label={t('props.agent.role')}>
        <Textarea ariaLabel={t('props.agent.role')} rows={2} value={args.role} placeholder={t('props.agent.rolePlaceholder')} onChange={(role) => onArgs((current) => ({ ...current, role }))} />
      </Field>
      <Field
        label={t('props.agent.task')}
        trailing={<RefMenu upstream={upstream} self onPick={insertRef} t={t} />}
        hint={t('props.agent.taskHint', { ref: '{{nX}}', me: '{{me}}' })}
      >
        <Textarea
          ariaLabel={t('props.agent.task')}
          rows={6}
          textareaRef={taskRef}
          value={args.task}
          placeholder={t('props.agent.taskPlaceholder')}
          onChange={(task) => onArgs((current) => ({ ...current, task }))}
        />
      </Field>
      {models.status === 'ready' && models.options.length > 0 ? (
        <Field label={t('props.agent.model')}>
          <Select ariaLabel={t('props.agent.model')} value={args.model} options={[inherit, ...models.options]} onChange={(model) => onArgs((current) => ({ ...current, model }))} />
        </Field>
      ) : (
        <Field label={t('props.agent.model')} hint={models.status === 'error' ? t('props.agent.modelFallback') : undefined}>
          <TextInput ariaLabel={t('props.agent.model')} value={args.model} placeholder={t('props.agent.modelInherit')} mono onChange={(model) => onArgs((current) => ({ ...current, model }))} />
        </Field>
      )}
      {presets.status === 'ready' && presets.options.length > 0 ? (
        <Field label={t('props.agent.preset')} hint={t('props.agent.presetHint')}>
          <Select
            ariaLabel={t('props.agent.preset')}
            value={args.preset}
            options={[{ id: '', label: t('props.agent.presetInherit') }, ...presets.options]}
            onChange={(preset) => onArgs((current) => ({ ...current, preset }))}
          />
        </Field>
      ) : null}
      <div className="an-props-section">{t('props.agent.budget')}</div>
      <p className="an-field-hint" data-ai-node-budget-note="">{t('props.agent.budgetHint')}</p>
      <div className="an-row">
        <Field label={t('props.agent.maxSteps')} hint={t('props.agent.maxStepsHint')}>
          <NumberInput ariaLabel={t('props.agent.maxSteps')} value={args.budget.maxSteps} onCommit={(maxSteps) => onArgs((current) => ({ ...current, budget: { ...current.budget, maxSteps } }))} />
        </Field>
        <Field label={t('props.agent.maxTokens')} hint={t('props.agent.maxTokensHint')}>
          <NumberInput ariaLabel={t('props.agent.maxTokens')} value={args.budget.maxTokens} onCommit={(maxTokens) => onArgs((current) => ({ ...current, budget: { ...current.budget, maxTokens } }))} />
        </Field>
        <Field label={t('props.agent.timeoutMinutes')} hint={t('props.agent.timeoutHint')}>
          <NumberInput ariaLabel={t('props.agent.timeoutMinutes')} value={msToMinutes(args.budget.timeoutMs)} onCommit={(minutes) => onArgs((current) => ({ ...current, budget: { ...current.budget, timeoutMs: minutesToMs(minutes) } }))} />
        </Field>
      </div>
      <Field label={t('props.agent.parallel')}>
        <Tooltip text={t('props.agent.parallelHint')}>
          <Switch label={t('props.agent.parallelSafe')} checked={args.parallelSafe} onChange={(parallelSafe) => onArgs((current) => ({ ...current, parallelSafe }))} />
        </Tooltip>
      </Field>
      {/* Supervisor (S5-2): what decides when this node escalates. Collapsed by default — most
          nodes are fine with the chain's defaults; open it to pin a model (e.g. one with its own
          quota) or to tell the supervisor what to watch out for on this node. */}
      <details className="an-props-section an-props-supervisor" data-ai-node-supervisor-config={node.id}>
        <summary>{t('props.supervisor.section')}{args.supervisor.enabled ? ' •' : ''}</summary>
        <Field label={t('props.supervisor.enable')} hint={t('props.supervisor.enableHint')}>
          <Switch label={t('props.supervisor.enable')} checked={args.supervisor.enabled} onChange={(enabled) => onArgs((current) => ({ ...current, supervisor: { ...current.supervisor, enabled } }))} />
        </Field>
        {args.supervisor.enabled ? (
          <>
            <Field label={t('props.supervisor.model')} hint={t('props.supervisor.modelHint')}>
              {models.status === 'ready' && models.options.length > 0 ? (
                <Select
                  ariaLabel={t('props.supervisor.model')}
                  value={args.supervisor.model}
                  options={[{ id: '', label: t('props.supervisor.modelChain') }, ...models.options]}
                  onChange={(model) => onArgs((current) => ({ ...current, supervisor: { ...current.supervisor, model } }))}
                />
              ) : (
                <TextInput ariaLabel={t('props.supervisor.model')} value={args.supervisor.model} placeholder={t('props.supervisor.modelChain')} mono onChange={(model) => onArgs((current) => ({ ...current, supervisor: { ...current.supervisor, model } }))} />
              )}
            </Field>
            <Field label={t('props.supervisor.notes')} hint={t('props.supervisor.notesHint')}>
              <Textarea
                ariaLabel={t('props.supervisor.notes')}
                rows={4}
                value={args.supervisor.notes}
                placeholder={t('props.supervisor.notesPlaceholder')}
                onChange={(notes) => onArgs((current) => ({ ...current, supervisor: { ...current.supervisor, notes } }))}
              />
            </Field>
          </>
        ) : (
          <p className="an-field-hint" data-ai-node-supervisor-off="">{t('props.supervisor.offHint')}</p>
        )}
      </details>
    </>
  );
}
