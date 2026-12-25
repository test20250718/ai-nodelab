/**
 * ChainEditor — edit a graph's escalation chain (docs/01 D4, docs/02 §6; S6-2). Layers in order:
 * AI layers pick a model (or inherit) and carry a role; the last layer must be the human. A graph
 * without an override uses the deployment default, shown here greyed with a 「恢复全局默认」 action.
 * Validation is live (`validateChain`): the save button stays disabled and the problems are listed.
 */
import * as React from 'react';

import type { EscalationChain, EscalationLayer } from '../../../../graph-model/src/index.ts';
import { validateChain } from '../../../../graph-model/src/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Button, Modal, NumberInput, Style, Textarea, TextInput } from '../ui/index.ts';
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

function LayerRow({ layer, index, total, models, onChange, onMove, onRemove, t }: {
  layer: EscalationLayer;
  index: number;
  total: number;
  models: ModelOptionsState;
  onChange(layer: EscalationLayer): void;
  onMove(delta: -1 | 1): void;
  onRemove(): void;
  t: Translate;
}): React.ReactElement {
  return (
    <div className="an-chain-row" data-ai-node-chain-layer={index} data-ai-node-chain-kind={layer.kind}>
      <span className="an-chain-index">{index + 1}</span>
      <div className="an-chain-fields">
        {layer.kind === 'human' ? (
          <span className="an-chain-human">{t('chain.humanLayer')}</span>
        ) : (
          <>
            <div className="an-field">
              <span className="an-field-label">{t('chain.model')}</span>
              {models.status === 'ready' && models.options.length > 0 ? (
                <select
                  className="an-input an-select"
                  aria-label={t('chain.model')}
                  value={layer.model}
                  onChange={(event) => onChange({ ...layer, model: event.target.value })}
                >
                  <option value="">{t('chain.modelInherit')}</option>
                  {models.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              ) : (
                <TextInput ariaLabel={t('chain.model')} value={layer.model} placeholder={t('chain.modelInherit')} mono onChange={(model) => onChange({ ...layer, model })} />
              )}
            </div>
            <div className="an-field">
              <span className="an-field-label">{t('chain.role')}</span>
              <Textarea ariaLabel={t('chain.role')} rows={3} value={layer.role} placeholder={t('chain.rolePlaceholder')} onChange={(role) => onChange({ ...layer, role })} />
            </div>
          </>
        )}
      </div>
      <div className="an-chain-actions">
        <Button disabled={index === 0} onClick={() => onMove(-1)} title={t('chain.moveUp')}>↑</Button>
        <Button disabled={index === total - 1} onClick={() => onMove(1)} title={t('chain.moveDown')}>↓</Button>
        <Button disabled={total <= 1} onClick={onRemove} title={t('chain.remove')}>✕</Button>
      </div>
    </div>
  );
}

export function ChainEditor({ chain, defaultChain, models, onSave, onReset, onClose, t }: ChainEditorProps): React.ReactElement {
  const isDefault = chain === undefined;
  const [draft, setDraft] = React.useState<EscalationChain>(() => structuredClone(chain ?? defaultChain));
  const update = (layers: EscalationLayer[]): void => setDraft((current) => ({ ...current, layers }));
  const problems = validateChain(draft);
  const humanLast = draft.layers[draft.layers.length - 1]?.kind === 'human';
  const body = (
    <div className="an-chain" data-ai-node-chain-editor="">
      {isDefault ? <p className="an-field-hint">{t('chain.usingDefault')}</p> : null}
      <p className="an-field-hint" data-ai-node-chain-note="">{t('chain.aiLayersOptIn')}</p>
      <div className="an-chain-list">
        {draft.layers.map((layer, index) => (
          <LayerRow
            key={index}
            layer={layer}
            index={index}
            total={draft.layers.length}
            models={models}
            onChange={(next) => update(draft.layers.map((item, i) => (i === index ? next : item)))}
            onMove={(delta) => update(draft.layers.flatMap((item, i) => (i === index ? [] : i === index + delta ? [draft.layers[index] as EscalationLayer, item] : [item])))}
            onRemove={() => update(draft.layers.filter((_, i) => i !== index))}
            t={t}
          />
        ))}
      </div>
      <div className="an-chain-footer">
        <Button onClick={() => update(humanLast ? [...draft.layers.slice(0, -1), newAiLayer(defaultChain), { kind: 'human' }] : [...draft.layers, newAiLayer(defaultChain)])}>{t('chain.addAi')}</Button>
        <div className="an-chain-max">
          <span className="an-field-label">{t('chain.maxEscalations')}</span>
          <NumberInput ariaLabel={t('chain.maxEscalations')} value={draft.maxEscalations} onCommit={(maxEscalations) => setDraft((current) => ({ ...current, maxEscalations }))} />
        </div>
      </div>
      {problems.length > 0 ? (
        <ul className="an-chain-problems" role="alert">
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
        wide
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
.an-chain { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.an-chain-list { display: flex; flex-direction: column; gap: 6px; }
.an-chain-row { display: grid; grid-template-columns: 22px 1fr auto; gap: 8px; align-items: start; padding: 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-1); }
.an-chain-index { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; margin-top: 2px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-chain-fields { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.an-chain-human { padding: 6px 0; color: var(--dsw-alias-state-warn-primary); font: var(--dsw-font-xs-13); }
.an-chain-actions { display: flex; flex-direction: column; gap: 2px; }
.an-chain-actions .an-btn { padding: 0 6px; min-width: 24px; }
.an-chain-footer { display: flex; align-items: flex-end; gap: 12px; }
.an-chain-max { display: flex; flex-direction: column; gap: 2px; }
.an-chain-max .an-input { width: 80px; }
.an-chain-problems { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); line-height: 16px; }
`;
