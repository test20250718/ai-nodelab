/**
 * AgentNodeForm — role · task (with upstream references) up front, everything else under a
 * collapsed 「高级设置」 card (S8-3b, design §4.8): model · toolset (preset) · budget · parallel-safe
 * · supervisor. The card's open state is remembered in the plugin's localStorage seat; its title
 * row carries a one-line summary (model · toolset · budget) so the common case needs no click.
 * Every change is written straight back into the graph through `onArgs` (immutable update; the
 * owner marks the graph dirty). Numbers commit on blur / Enter.
 */
import * as React from 'react';

import type { AgentArgs, Graph, GraphNodeOf } from '../../../../graph-model/src/types.ts';
import { upstreamNodes } from '../../../../graph-model/src/graph.ts';
import { Field, NumberInput, Select, Style, Switch, Textarea, TextInput, Tooltip } from '../ui/index.ts';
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

const ADV_KEY = 'an-dsh:props:advanced-open';

/** The card's open state lives across sessions (design §4.8 "实现时记住上次展开状态"). */
function readAdvancedOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(ADV_KEY) === '1';
  } catch {
    return false;
  }
}
function writeAdvancedOpen(open: boolean): void {
  try {
    globalThis.localStorage?.setItem(ADV_KEY, open ? '1' : '0');
  } catch {
    /* storage unavailable: the choice just does not persist */
  }
}

/** A tiny info icon that shows `text` as a tooltip (field-level explanations, design §4.8). */
function InfoTip({ text, t }: { text: string; t: Translate }): React.ReactElement {
  return (
    <Tooltip text={text}>
      <span className="an-info" tabIndex={0} role="img" aria-label={text} data-ai-node-info-tip="">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M6 5.4v3M6 3.6v.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>
      </span>
    </Tooltip>
  );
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
  const [advancedOpen, setAdvancedOpen] = React.useState<boolean>(readAdvancedOpen);
  const toggleAdvanced = (): void => {
    setAdvancedOpen((v) => {
      writeAdvancedOpen(!v);
      return !v;
    });
  };

  const insertRef = (nodeId: string): void => {
    const el = taskRef.current;
    const start = el?.selectionStart ?? args.task.length;
    const end = el?.selectionEnd ?? start;
    const next = insertAtCursor(args.task, refToken(nodeId), start, end);
    caretAfter.current = next.caret;
    onArgs((current) => ({ ...current, task: next.text }));
  };

  const inherit = { id: '', label: t('props.agent.modelInherit') };
  const modelName = args.model === '' ? t('props.agent.modelInherit') : models.options.find((o) => o.id === args.model)?.label ?? args.model;
  const presetName = presets.status === 'ready' ? (presets.options.find((o) => o.id === args.preset)?.label ?? t('props.advanced.allTools')) : '';
  const summary = [modelName, presetName, args.budget.maxSteps > 0 ? t('props.advanced.steps', { count: args.budget.maxSteps }) : t('props.advanced.stepsUnlimited'), args.parallelSafe ? t('props.agent.parallelSafe') : '', args.readOnly ? t('props.agent.readOnlyShort') : '', args.supervisor.enabled ? t('props.supervisor.short') : ''].filter(Boolean).join(' · ');
  return (
    <>
      <Style css={FORM_CSS} />
      {/* Core: role + task — visually the heaviest fields (design §4.8). */}
      <div className="an-core" data-ai-node-props-core="">
        <Field label={t('props.agent.role')}>
          <Textarea className="an-core-role" ariaLabel={t('props.agent.role')} rows={2} value={args.role} placeholder={t('props.agent.rolePlaceholder')} onChange={(role) => onArgs((current) => ({ ...current, role }))} />
        </Field>
        <Field
          label={t('props.agent.task')}
          trailing={<RefMenu upstream={upstream} self onPick={insertRef} t={t} />}
          hint={t('props.agent.taskHint', { ref: '{{nX}}', me: '{{me}}' })}
        >
          <Textarea
            className="an-core-task"
            ariaLabel={t('props.agent.task')}
            rows={6}
            textareaRef={taskRef}
            value={args.task}
            placeholder={t('props.agent.taskPlaceholder')}
            onChange={(task) => onArgs((current) => ({ ...current, task }))}
          />
        </Field>
      </div>

      {/* Advanced: collapsed card, visually stepped down. */}
      <section className={advancedOpen ? 'an-advanced an-advanced--open' : 'an-advanced'} data-ai-node-props-advanced={advancedOpen ? 'open' : 'closed'}>
        <button type="button" className="an-advanced-head" aria-expanded={advancedOpen} onClick={toggleAdvanced} data-ai-node-props-advanced-toggle="">
          <span className="an-advanced-title">{t('props.advanced')}</span>
          <span className="an-advanced-summary" title={summary}>{summary}</span>
          <span className="an-advanced-chevron" aria-hidden="true">›</span>
        </button>
        {advancedOpen ? (
          <div className="an-advanced-body">
            <div className="an-advanced-grid">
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
                <Field label={t('props.agent.preset')} trailing={<InfoTip text={t('props.agent.presetHint')} t={t} />}>
                  <Select
                    ariaLabel={t('props.agent.preset')}
                    value={args.preset}
                    options={[{ id: '', label: t('props.agent.presetInherit') }, ...presets.options]}
                    onChange={(preset) => onArgs((current) => ({ ...current, preset }))}
                  />
                </Field>
              ) : null}
            </div>
            <div className="an-advanced-grid an-advanced-grid--3">
              <Field label={t('props.agent.maxSteps')} trailing={<InfoTip text={t('props.agent.maxStepsHint')} t={t} />}>
                <NumberInput ariaLabel={t('props.agent.maxSteps')} value={args.budget.maxSteps} min={0} onCommit={(maxSteps) => onArgs((current) => ({ ...current, budget: { ...current.budget, maxSteps } }))} />
              </Field>
              <Field label={t('props.agent.maxTokens')} trailing={<InfoTip text={t('props.agent.maxTokensHint')} t={t} />}>
                <NumberInput ariaLabel={t('props.agent.maxTokens')} value={args.budget.maxTokens} onCommit={(maxTokens) => onArgs((current) => ({ ...current, budget: { ...current.budget, maxTokens } }))} />
              </Field>
              <Field label={t('props.agent.timeoutMinutes')} trailing={<InfoTip text={t('props.agent.timeoutHint')} t={t} />}>
                <NumberInput ariaLabel={t('props.agent.timeoutMinutes')} value={msToMinutes(args.budget.timeoutMs)} min={0} onCommit={(minutes) => onArgs((current) => ({ ...current, budget: { ...current.budget, timeoutMs: minutesToMs(minutes) } }))} />
              </Field>
            </div>
            <p className="an-field-hint an-advanced-note" data-ai-node-budget-note="">{t('props.budget.note')}</p>
            <Field label={t('props.agent.parallel')} trailing={<InfoTip text={t('props.agent.parallelHint')} t={t} />}>
              <Switch label={t('props.agent.parallelSafe')} checked={args.parallelSafe} onChange={(parallelSafe) => onArgs((current) => ({ ...current, parallelSafe }))} />
            </Field>
            {/* Read-only (D13): the node is told not to write, so it leaves the changes to its downstream. */}
            <Field label={t('props.agent.readOnlyTitle')} trailing={<InfoTip text={t('props.agent.readOnlyHint')} t={t} />}>
              <Switch label={t('props.agent.readOnly')} checked={args.readOnly} onChange={(readOnly) => onArgs((current) => ({ ...current, readOnly }))} />
            </Field>
            {/* Timeout auto-answer (S11-4): follow the chain / never / this node's own minutes. */}
            <Field label={t('props.agent.autoAnswerTitle')} trailing={<InfoTip text={t('props.agent.autoAnswerHint')} t={t} />}>
              <div className="an-auto-answer" data-ai-node-auto-answer={node.id}>
                <Select
                  ariaLabel={t('props.agent.autoAnswerTitle')}
                  value={args.autoAnswerMinutes === undefined ? 'chain' : args.autoAnswerMinutes === null ? 'never' : 'custom'}
                  onChange={(mode) => onArgs((current) => {
                    if (mode === 'chain') {
                      const next: AgentArgs = { ...current };
                      delete next.autoAnswerMinutes;
                      return next;
                    }
                    return { ...current, autoAnswerMinutes: mode === 'never' ? null : (current.autoAnswerMinutes ?? 0) };
                  })}
                  options={[
                    { id: 'chain', label: t('props.agent.autoAnswerChain') },
                    { id: 'never', label: t('props.agent.autoAnswerNever') },
                    { id: 'custom', label: t('props.agent.autoAnswerCustom') },
                  ]}
                />
                {typeof args.autoAnswerMinutes === 'number' ? (
                  <NumberInput ariaLabel={t('props.agent.autoAnswerMinutes')} value={args.autoAnswerMinutes} min={0} onCommit={(minutes) => onArgs((current) => ({ ...current, autoAnswerMinutes: minutes }))} />
                ) : null}
              </div>
            </Field>
            <hr className="an-advanced-sep" />
            {/* Supervisor (S5-2): what decides when this node escalates. Off by default (D11). */}
            <div className="an-supervisor-config" data-ai-node-supervisor-config={node.id}>
              <Field label={t('props.supervisor.enable')} trailing={<InfoTip text={t('props.supervisor.enableHint')} t={t} />}>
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
                      rows={3}
                      value={args.supervisor.notes}
                      placeholder={t('props.supervisor.notesPlaceholder')}
                      onChange={(notes) => onArgs((current) => ({ ...current, supervisor: { ...current.supervisor, notes } }))}
                    />
                  </Field>
                </>
              ) : (
                <p className="an-field-hint" data-ai-node-supervisor-off="">{t('props.supervisor.offHint')}</p>
              )}
            </div>
          </div>
        ) : null}
      </section>
    </>
  );
}

const FORM_CSS = `
/* Core fields: 13/20 text, 8×10 padding, role ≥ 60px, task ≥ 128px (design §4.8). */
.an-core { display: flex; flex-direction: column; gap: 12px; margin-bottom: 12px; }
.an-core .an-textarea { font: var(--dsw-font-xs-13); line-height: 20px; padding: 8px 10px; }
.an-core .an-core-role { min-height: 60px; }
.an-core .an-core-task { min-height: 128px; }
/* Advanced card: stepped down — layer-2 background, 11px labels, 30px controls. */
.an-advanced { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); margin-bottom: 12px; }
.an-advanced-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 0 10px 0 8px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: inherit; text-align: left; cursor: pointer; }
.an-advanced-head:hover { background: var(--dsw-alias-interactive-bg-hover); }
.an-advanced-head:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.an-advanced-title { flex: none; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-advanced-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
.an-advanced-chevron { flex: none; width: 12px; color: var(--dsw-alias-label-secondary); transform: rotate(0deg); transition: transform 120ms ease; }
.an-advanced--open .an-advanced-chevron { transform: rotate(90deg); }
.an-advanced-body { display: flex; flex-direction: column; gap: 10px; padding: 4px 10px 12px; }
.an-advanced-body .an-field-label { font: var(--dsw-font-xxxs-11); }
.an-advanced-body .an-input, .an-advanced-body .an-select { height: 30px; font: var(--dsw-font-xxs-12); }
.an-advanced-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.an-advanced-grid--3 { grid-template-columns: 1fr 1fr 1fr; }
.an-advanced-note { margin: -4px 0 0; }
.an-advanced-sep { margin: 2px 0; border: 0; border-top: 1px solid var(--dsw-alias-border-l1); }
.an-supervisor-config { display: flex; flex-direction: column; gap: 8px; }
.an-auto-answer { display: flex; align-items: center; gap: 8px; }
.an-auto-answer .an-input { width: 72px; }
.an-info { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--dsw-alias-label-tertiary); cursor: help; }
.an-info:hover, .an-info:focus-visible { color: var(--dsw-alias-label-primary); outline: none; }
.an-info:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) { .an-advanced-chevron { transition: none; } }
`;
