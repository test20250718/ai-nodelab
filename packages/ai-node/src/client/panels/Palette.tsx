/**
 * Palette — left column: the four node types as "icon + name + one-line description". Clicking an
 * entry starts the pending placement (ghost follows the pointer, click the canvas to place, Escape
 * cancels); the active entry stays highlighted until then (docs/01 §4.3, S3-2).
 */
import * as React from 'react';

import { NODE_OPS } from '../../../../graph-model/src/index.ts';
import type { NodeOp } from '../../../../graph-model/src/index.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';
import type { Translate } from '../locale.ts';
import { Style } from '../ui/index.ts';
import { NodeIcon } from '../canvas/icons.tsx';
import { GROUP_VAR } from '../canvas/NodeCard.tsx';

export const PALETTE_CSS = `
.an-palette {
  box-sizing: border-box;
  flex: none;
  width: 200px;
  min-height: 0;
  overflow: auto;
  padding: 8px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.an-panel-title {
  margin: 0 0 6px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.an-palette-item {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  margin: 0 0 4px;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
  text-align: left;
  cursor: pointer;
}
.an-palette-item:hover:not(:disabled),
.an-palette-item:focus-visible { background: var(--dsw-alias-bg-layer-2); }
.an-palette-item:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-palette-item--active { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }
.an-palette-icon { flex: none; width: 15px; height: 15px; color: var(--an-group); }
.an-palette-icon svg { display: block; width: 100%; height: 100%; }
.an-palette-text { display: flex; flex-direction: column; min-width: 0; }
.an-palette-name { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); line-height: 18px; }
.an-palette-desc {
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

const NAME_KEYS: Record<NodeOp, 'op.input' | 'op.agent' | 'op.output' | 'op.note'> = {
  input: 'op.input',
  agent: 'op.agent',
  output: 'op.output',
  note: 'op.note',
};

const DESC_KEYS: Record<NodeOp, 'palette.desc.input' | 'palette.desc.agent' | 'palette.desc.output' | 'palette.desc.note'> = {
  input: 'palette.desc.input',
  agent: 'palette.desc.agent',
  output: 'palette.desc.output',
  note: 'palette.desc.note',
};

export interface PaletteProps {
  /** Op awaiting placement (highlighted entry), or null. */
  pendingOp: NodeOp | null;
  /** `byKeyboard` is true when Enter/Space activated the button (no pointer): the caller places at once. */
  onPick(op: NodeOp, byKeyboard: boolean): void;
  t: Translate;
}

export function Palette({ pendingOp, onPick, t }: PaletteProps): React.ReactElement {
  return (
    <>
      <Style css={PALETTE_CSS} />
      <aside className="an-palette" aria-label={t('palette.title')}>
        <div className="an-panel-title">{t('palette.title')}</div>
        {NODE_OPS.map((op) => {
          const active = pendingOp === op;
          return (
            <button
              key={op}
              type="button"
              className={active ? 'an-palette-item an-palette-item--active' : 'an-palette-item'}
              style={{ '--an-group': GROUP_VAR[specOf(op).group] } as React.CSSProperties}
              aria-pressed={active}
              data-ai-node-palette={op}
              onClick={(event) => onPick(op, event.detail === 0)}
            >
              <span className="an-palette-icon">
                <NodeIcon op={op} />
              </span>
              <span className="an-palette-text">
                <span className="an-palette-name">{t(NAME_KEYS[op])}</span>
                <span className="an-palette-desc">{t(DESC_KEYS[op])}</span>
              </span>
            </button>
          );
        })}
      </aside>
    </>
  );
}
