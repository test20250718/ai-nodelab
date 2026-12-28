/**
 * CanvasOverlay — the floating controls over the canvas (S8-3, design §4.6 / §4.10): 「整理布局」
 * top-right, a zoom strip bottom-right (− / readout / + / fit), and the placement banner across the
 * top while a palette op awaits a click on the canvas. Pure presentation: the view supplies the
 * camera and the actions. Buttons never take pointer events away from the canvas except on themselves.
 */
import * as React from 'react';

import type { Translate } from '../locale.ts';
import { Style } from '../ui/Style.tsx';

export interface CanvasOverlayProps {
  zoom: number;
  canTidy: boolean;
  /** A palette op awaits placement (the banner names it). */
  pendingLabel: string | null;
  onTidy(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onFit(): void;
  t: Translate;
}

export function CanvasOverlay({ zoom, canTidy, pendingLabel, onTidy, onZoomIn, onZoomOut, onFit, t }: CanvasOverlayProps): React.ReactElement {
  return (
    <>
      <Style css={OVERLAY_CSS} />
      {pendingLabel !== null ? (
        <div className="an-canvas-banner" role="status" data-ai-node-place-banner="">
          <span>{t('palette.placeBanner', { name: pendingLabel })}</span>
          <span className="an-canvas-banner-esc">{t('palette.placeEsc')}</span>
        </div>
      ) : null}
      <div className="an-canvas-float an-canvas-float--tr">
        <button type="button" className="an-btn an-btn--ghost an-btn--icon an-canvas-tool" disabled={!canTidy} onClick={onTidy} title={t('layout.tidy')} aria-label={t('layout.tidy')} data-ai-node-tidy="">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h6M3 12h8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="an-canvas-float an-canvas-float--br an-zoom" role="group" aria-label={t('canvas.zoom')} data-ai-node-zoom-strip="">
        <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" onClick={onZoomOut} aria-label={t('canvas.zoomOut')} title={t('canvas.zoomOut')} data-ai-node-zoom-out="">−</button>
        <span className="an-zoom-readout" data-ai-node-zoom-readout="">{Math.round(zoom * 100)}%</span>
        <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" onClick={onZoomIn} aria-label={t('canvas.zoomIn')} title={t('canvas.zoomIn')} data-ai-node-zoom-in="">+</button>
        <button type="button" className="an-btn an-btn--ghost an-btn--sm an-btn--icon" onClick={onFit} aria-label={t('canvas.fit')} title={t('canvas.fit')} data-ai-node-zoom-fit="">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 5V2h3M12 5V2H9M2 9v3h3M12 9v3H9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </>
  );
}

const OVERLAY_CSS = `
.an-canvas-float { position: absolute; display: flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-shadow-lv1); z-index: 3; }
.an-canvas-float--tr { top: 12px; right: 12px; }
.an-canvas-float--br { bottom: 12px; right: 12px; }
.an-canvas-tool { width: 32px; height: 32px; }
.an-zoom-readout { min-width: 44px; padding: 0 4px; text-align: center; font: var(--dsw-font-xxs-12); font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
/* Placement banner (design §4.6): 34px, centred at the top, does not take focus. */
.an-canvas-banner { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 12px; height: 34px; padding: 0 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-strong-12); box-shadow: var(--dsw-shadow-lv1); z-index: 3; pointer-events: none; white-space: nowrap; }
.an-canvas-banner-esc { font: var(--dsw-font-xxxs-11); font-weight: 400; color: var(--dsw-alias-label-tertiary); }
`;
