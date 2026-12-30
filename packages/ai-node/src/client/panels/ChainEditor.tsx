/**
 * ChainEditor — edit a graph's escalation chain (docs/01 D4, docs/02 §6; S6-2; S8-3b, design §8.3).
 * A vertical stepper: one card per layer (a 22px numbered dot + its fields), joined by a downward
 * connector, so the order 「AI → AI → 人」 reads top to bottom. The human layer is pinned last and
 * drawn differently (a person icon + 「最后：由你决定」); it cannot be removed or moved. 「添加 AI
 * 层」 inserts before the human; ↑/↓ reorder AI layers only. The intro line says AI layers apply only
 * to nodes that enabled a supervisor (D11). Validation is live (`validateChain`): the save button
 * stays disabled and the problems are listed at the bottom in the error colour.
 */
import * as React from 'react';

import type { EscalationChain, EscalationLayer } from '../../../../graph-model/src/index.ts';
import { validateChain } from '../../../../graph-model/src/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Button, Modal, NumberInput, Style, Switch, Textarea, TextInput } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import type { ModelOptionsState } from './useModelOptions.ts';

export interface ChainEditorProps {
  /** The graph's own override, or undefined when it follows the deployment default. */
  chain: EscalationChain | undefined;
  /** The deployment default, shown as the starting point and the "reset" target. */
  defaultChain: EscalationChain;
  models: ModelOptionsState;
  onSave(chain: EscalationChain): void;
  /** Drop the override so the graph follows the deployment default again. */
  onReset(): void;
  onClose(): void;
  t: Translate;
}

/** A fresh AI layer with the deployment default's supervisor role. */
function newAiLayer(defaultChain: EscalationChain): EscalationLayer {
  const template = defaultChain.layers.find((layer) => layer.kind === 'ai');
  return { kind: 'ai', model: '', role: template !== undefined && template.kind === 'ai' ? template.role : '' };
}

function StepCard({ layer, index, isLast, models, onChange, onMove, onRemove, autoAnswerMinutes, defaultMinutes, onAutoAnswer, t }: {
  layer: EscalationLayer;
  index: number;
  isLast: boolean;
  models: ModelOptionsState;
  onChange(layer: EscalationLayer): void;
  onMove(delta: -1 | 1): void;
  onRemove(): void;
  /** S11-4, human layer only: the chain's wait in minutes (null = off). */
  autoAnswerMinutes: number | null;
  /** What to suggest when the switch is turned on. */
  defaultMinutes: number;
  onAutoAnswer(minutes: number | null): void;
  t: Translate;
}): React.ReactElement {
  const human = layer.kind === 'human';
  const autoOn = autoAnswerMinutes !== null;
  return (
    <li className={human ? 'an-step an-step--human' : 'an-step'} data-ai-node-chain-layer={index} data-ai-node-chain-kind={layer.kind}>
      <div className="an-step-rail">
        <span className="an-step-dot" aria-hidden="true">{human ? (
          <svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="4" r="2.2" fill="currentColor" /><path d="M2 10.5c.5-2.4 2-3.5 4-3.5s3.5 1.1 4 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        ) : index + 1}</span>
        {isLast ? null : <span className="an-step-connector" aria-hidden="true" />}
      </div>
      <div className="an-step-card">
        {human ? (
          <div className="an-step-human-wrap">
            <div className="an-step-human">
              <span className="an-step-human-title">{t('chain.humanLayer')}</span>
              <span className="an-step-human-tag">{t('chain.humanLast')}</span>
            </div>
            {/* S11-4: the human layer may hand the decision to the child's own recommendation after a wait. */}
            <div className="an-step-auto" data-ai-node-chain-auto={autoOn ? 'on' : 'off'}>
              <Switch label={t('chain.autoAnswer')} checked={autoOn} onChange={(on) => onAutoAnswer(on ? defaultMinutes : null)} />
              {autoOn ? (
                <label className="an-step-auto-minutes">
                  <span className="an-field-label">{t('chain.autoAnswerMinutes')}</span>
                  <NumberInput ariaLabel={t('chain.autoAnswerMinutes')} value={autoAnswerMinutes ?? defaultMinutes} min={0} onCommit={onAutoAnswer} />
                </label>
              ) : null}
            </div>
            <p className="an-field-hint">{autoOn ? t('chain.autoAnswerHint') : t('chain.autoAnswerOffHint')}</p>
          </div>
        ) : (
          <>
            <div className="an-step-head">
              <span className="an-step-title">{t('chain.aiLayer', { index: index + 1 })}</span>
              <span className="an-step-actions">
                <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" disabled={index === 0} onClick={() => onMove(-1)} title={t('chain.moveUp')} aria-label={t('chain.moveUp')}>↑</button>
                <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" onClick={() => onMove(1)} title={t('chain.moveDown')} aria-label={t('chain.moveDown')}>↓</button>
                <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" onClick={onRemove} title={t('chain.remove')} aria-label={t('chain.remove')}>✕</button>
              </span>
            </div>
            <div className="an-step-grid">
              <label className="an-field">
                <span className="an-field-label">{t('chain.model')}</span>
                {models.status === 'ready' && models.options.length > 0 ? (
                  <select className="an-input an-select" aria-label={t('chain.model')} value={layer.model} onChange={(event) => onChange({ ...layer, model: event.target.value })}>
                    <option value="">{t('chain.modelInherit')}</option>
                    {models.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                ) : (
                  <TextInput ariaLabel={t('chain.model')} value={layer.model} placeholder={t('chain.modelInherit')} mono onChange={(model) => onChange({ ...layer, model })} />
                )}
              </label>
              <label className="an-field">
                <span className="an-field-label">{t('chain.role')}</span>
                <Textarea ariaLabel={t('chain.role')} rows={2} value={layer.role} placeholder={t('chain.rolePlaceholder')} onChange={(role) => onChange({ ...layer, role })} />
              </label>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

export function ChainEditor({ chain, defaultChain, models, onSave, onReset, onClose, t }: ChainEditorProps): React.ReactElement {
  const isDefault = chain === undefined;
  const [draft, setDraft] = React.useState<EscalationChain>(() => structuredClone(chain ?? defaultChain));
  const update = (layers: EscalationLayer[]): void => setDraft((current) => ({ ...current, layers }));
  const problems = validateChain(draft);
  const humanLast = draft.layers[draft.layers.length - 1]?.kind === 'human';
  // Only AI layers can move: the human layer stays at the end; moving down past the last AI swaps with it.
  const moveAi = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    const layers = [...draft.layers];
    if (layers[index]?.kind !== 'human' && target >= 0 && target < layers.length - 1) {
      [layers[index], layers[target]] = [layers[target] as EscalationLayer, layers[index] as EscalationLayer];
      update(layers);
    }
  };
  const body = (
    <div className="an-chain" data-ai-node-chain-editor="">
      <p className="an-chain-intro" data-ai-node-chain-note="">{t('chain.intro')}</p>
      {isDefault ? <p className="an-field-hint">{t('chain.usingDefault')}</p> : null}
      <ol className="an-steps">
        {draft.layers.map((layer, index) => (
          <StepCard
            key={index}
            layer={layer}
            index={index}
            isLast={index === draft.layers.length - 1}
            models={models}
            onChange={(next) => update(draft.layers.map((item, i) => (i === index ? next : item)))}
            onMove={(delta) => moveAi(index, delta)}
            onRemove={() => update(draft.layers.filter((_, i) => i !== index))}
            autoAnswerMinutes={draft.autoAnswerMinutes ?? null}
            defaultMinutes={defaultChain.autoAnswerMinutes ?? 20}
            onAutoAnswer={(minutes) => setDraft((current) => ({ ...current, autoAnswerMinutes: minutes }))}
            t={t}
          />
        ))}
      </ol>
      <div className="an-chain-footer">
        <Button className="an-btn--ghost" onClick={() => update(humanLast ? [...draft.layers.slice(0, -1), newAiLayer(defaultChain), { kind: 'human' }] : [...draft.layers, newAiLayer(defaultChain)])} data-ai-node-chain-add="">{t('chain.addAi')}</Button>
        <label className="an-chain-max">
          <span className="an-field-label">{t('chain.maxEscalations')}</span>
          <NumberInput ariaLabel={t('chain.maxEscalations')} value={draft.maxEscalations} onCommit={(maxEscalations) => setDraft((current) => ({ ...current, maxEscalations }))} />
        </label>
      </div>
      {problems.length > 0 ? (
        <ul className="an-chain-problems" role="alert" data-ai-node-chain-problems={problems.length}>
          {problems.map((problem) => <li key={problem}>{problem}</li>)}
        </ul>
      ) : null}
    </div>
  );
  return (
    <>
      <Style css={CHAIN_CSS} />
      <Style css={AN_CSS} />
      <Modal
        size="center"
        submitOnEnter={false}
        title={t('chain.title')}
        body={body}
        confirmLabel={t('chain.save')}
        cancelLabel={t('confirm.cancel')}
        confirmDisabled={problems.length > 0}
        onConfirm={() => { if (problems.length === 0) onSave(draft); }}
        onCancel={onClose}
        extraActions={isDefault ? undefined : <Button onClick={onReset}>{t('chain.reset')}</Button>}
      />
    </>
  );
}

const CHAIN_CSS = `
.an-chain { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.an-chain-intro { margin: 0; padding: 8px 10px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); line-height: 18px; }
/* Stepper (design §8.3): a 22px numbered dot per layer, a connector down to the next, cards to the right. */
.an-steps { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
.an-step { display: grid; grid-template-columns: 22px 1fr; gap: 10px; }
.an-step-rail { display: flex; flex-direction: column; align-items: center; }
.an-step-dot { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-strong-12); }
.an-step--human .an-step-dot { background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-primary); }
.an-step-connector { flex: 1 1 auto; width: 2px; min-height: 14px; margin: 2px 0; border-radius: 1px; background: var(--dsw-alias-border-l2); }
.an-step-card { margin-bottom: 10px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.an-step--human .an-step-card { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); }
.an-step-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.an-step-title { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-step-actions { display: inline-flex; gap: 2px; }
.an-step-grid { display: grid; grid-template-columns: 1fr 1.4fr; gap: 8px; }
.an-step-human { display: flex; align-items: center; gap: 10px; min-height: 40px; }
.an-step-human-title { font: var(--dsw-font-xs-strong-13); color: var(--dsw-alias-label-primary); }
.an-step-human-tag { padding: 1px 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxxs-11); }
/* S11-4: the human layer's "go with the recommendation after N minutes" switch. */
.an-step-human-wrap { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.an-step-auto { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l2); }
.an-step-auto-minutes { display: flex; align-items: center; gap: 6px; }
.an-step-auto-minutes .an-input { width: 72px; }
.an-chain-footer { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.an-chain-max { display: flex; flex-direction: column; gap: 2px; }
.an-chain-max .an-input { width: 80px; }
.an-chain-problems { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); line-height: 16px; }
`;
