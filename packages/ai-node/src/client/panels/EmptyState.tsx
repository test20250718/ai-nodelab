/**
 * EmptyState — the canvas's welcome card (S8-3, design §6.1): shown when the open graph has no
 * nodes (or no graph is open) and nothing is being placed. 430px wide: a small illustration, a
 * title, one sentence, the three steps (pick · place · connect), the two ways in (library /
 * import), and the double-click footnote. Only the buttons take pointer events; the rest is
 * transparent to the canvas so placement still works around it.
 */
import * as React from 'react';

import type { Translate } from '../locale.ts';
import { Style } from '../ui/Style.tsx';

export interface EmptyStateProps {
  /** No graph open at all (title input disabled, Run disabled) vs an open empty graph. */
  noGraph: boolean;
  onOpenLibrary(): void;
  onImport(): void;
  t: Translate;
}

export function EmptyState({ noGraph, onOpenLibrary, onImport, t }: EmptyStateProps): React.ReactElement {
  return (
    <>
      <Style css={EMPTY_CSS} />
      <div className="an-empty" data-ai-node-empty-state={noGraph ? 'no-graph' : 'empty-graph'} role="region" aria-label={t('empty.title')}>
        <div className="an-empty-art" aria-hidden="true">
          <svg width="120" height="56" viewBox="0 0 120 56">
            <rect x="4" y="18" width="28" height="20" rx="5" fill="none" stroke="var(--dsw-alias-border-l2)" strokeWidth="1.4" />
            <rect x="46" y="6" width="28" height="20" rx="5" fill="none" stroke="var(--dsw-alias-brand-primary)" strokeWidth="1.4" />
            <rect x="88" y="30" width="28" height="20" rx="5" fill="none" stroke="var(--dsw-alias-border-l2)" strokeWidth="1.4" />
            <path d="M32 28 C 38 28, 40 16, 46 16 M74 16 C 80 16, 82 40, 88 40" fill="none" stroke="var(--dsw-alias-border-l2)" strokeWidth="1.4" strokeDasharray="3 3" />
          </svg>
        </div>
        <div className="an-empty-title">{t('empty.title')}</div>
        <p className="an-empty-body">{t('empty.body')}</p>
        <ol className="an-empty-steps">
          <li><span className="an-empty-step-n">1</span><span className="an-empty-step-title">{t('empty.step.pick')}</span><span className="an-empty-step-body">{t('empty.step.pickBody')}</span></li>
          <li><span className="an-empty-step-n">2</span><span className="an-empty-step-title">{t('empty.step.place')}</span><span className="an-empty-step-body">{t('empty.step.placeBody')}</span></li>
          <li><span className="an-empty-step-n">3</span><span className="an-empty-step-title">{t('empty.step.connect')}</span><span className="an-empty-step-body">{t('empty.step.connectBody')}</span></li>
        </ol>
        <div className="an-empty-actions">
          <button type="button" className="an-btn" onClick={onOpenLibrary} data-ai-node-empty-library="">{t('empty.openLibrary')}</button>
          <button type="button" className="an-btn an-btn--ghost" onClick={onImport} data-ai-node-import="">{t('empty.import')}</button>
        </div>
        <div className="an-empty-note">{t('empty.note')}</div>
      </div>
    </>
  );
}

const EMPTY_CSS = `
.an-empty { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(430px, calc(100% - 24px)); box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 20px 24px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-shadow-lv1); pointer-events: none; z-index: 2; text-align: center; }
.an-empty button { pointer-events: auto; }
.an-empty-art { display: inline-flex; height: 56px; align-items: center; margin-bottom: 4px; }
.an-empty-title { font: var(--dsw-font-base-strong-16); line-height: 24px; color: var(--dsw-alias-label-primary); }
.an-empty-body { margin: 0; max-width: 340px; font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-secondary); }
.an-empty-steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; width: 100%; margin: 8px 0 4px; padding: 0; list-style: none; }
.an-empty-steps li { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 8px 10px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); text-align: left; }
.an-empty-step-n { display: inline-flex; width: 18px; height: 18px; align-items: center; justify-content: center; border-radius: 50%; background: var(--dsw-alias-bg-layer-3); font: var(--dsw-font-xxxs-11); font-weight: 500; color: var(--dsw-alias-label-secondary); }
.an-empty-step-title { font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-primary); }
.an-empty-step-body { font: var(--dsw-font-xxxs-11); line-height: 14px; color: var(--dsw-alias-label-tertiary); }
.an-empty-actions { display: flex; gap: 8px; margin-top: 4px; }
.an-empty-note { font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
`;
