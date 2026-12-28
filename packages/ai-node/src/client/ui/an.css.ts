/**
 * an.css — styles of the self-written controls (docs/03 F9: no host client package is imported;
 * markup and metrics follow the host's small quiet controls, colours are `--dsw-alias-*` tokens
 * only). Rendered ONCE by the panel that hosts the controls (`<Style css={AN_CSS}/>`), not per control.
 * The host's `dsh-client-ui-primitives` sources are not shipped in this installation, so the
 * values were derived from the theme token sheets rather than copied (recorded in S3-5).
 */
export const AN_CSS = `
.an-field { display: flex; flex-direction: column; gap: 4px; margin: 0 0 10px; min-width: 0; }
.an-field-label { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12); font-weight: 500; }
.an-field-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.an-field-hint { color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-field code { font-family: var(--ds-font-family-code, monospace); font-size: 0.95em; }
.an-input,
.an-textarea,
.an-select {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
}
.an-input { height: 26px; }
.an-textarea { min-height: 56px; line-height: 18px; resize: vertical; }
.an-textarea--mono { font-family: var(--ds-font-family-code, monospace); }
.an-select { height: 26px; padding: 0 4px; }
.an-input:focus-visible,
.an-textarea:focus-visible,
.an-select:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-input::placeholder,
.an-textarea::placeholder { color: var(--dsw-alias-state-idle-primary); }
.an-input:disabled,
.an-textarea:disabled,
.an-select:disabled { color: var(--dsw-alias-state-idle-primary); cursor: default; }
.an-row { display: flex; gap: 8px; }
.an-row > .an-field { flex: 1 1 0; }
.an-btn--danger { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.an-btn--ghost { background: transparent; border-color: transparent; padding: 0 6px; }
.an-btn--ghost:hover:not(:disabled) { border-color: var(--dsw-alias-border-l1); }

/* Switch: a button with role="switch"; Tab-focusable, Space/Enter toggles (native button). */
.an-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
  cursor: pointer;
}
.an-switch-track {
  position: relative;
  flex: none;
  width: 30px;
  height: 18px;
  border-radius: 9px;
  corner-shape: round;
  background: var(--dsw-alias-state-idle-primary);
}
.an-switch--on .an-switch-track { background: var(--dsw-alias-brand-primary); }
.an-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1);
}
.an-switch--on .an-switch-thumb { left: 14px; }
.an-switch:focus-visible .an-switch-track { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }

/* Popover menu (insert-reference) and tooltip: positioned inside a relative wrapper, above cards. */
.an-pop {
  position: absolute;
  z-index: 3;
  min-width: 160px;
  max-width: 280px;
  max-height: 220px;
  overflow: auto;
  padding: 4px;
  margin: 2px 0 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-overlay);
  box-shadow: var(--dsw-shadow-lv2);
  list-style: none;
}
.an-pop-item {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.an-pop-item:hover,
.an-pop-item:focus-visible { background: var(--dsw-alias-bg-layer-2); }
.an-pop-item code { font-family: var(--ds-font-family-code, monospace); font-size: 0.95em; }
.an-tooltip {
  position: absolute;
  z-index: 4;
  left: 0;
  top: 100%;
  max-width: 240px;
  margin-top: 4px;
  padding: 4px 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-12);
  line-height: 16px;
  box-shadow: var(--dsw-shadow-lv2);
  pointer-events: none;
}

/* Property panel layout. */
.an-props {
  box-sizing: border-box;
  flex: none;
  width: 300px;
  min-height: 0;
  overflow: auto;
  padding: 8px 10px;
  border-left: 1px solid var(--dsw-alias-border-l1);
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
.an-props-head { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }
.an-props-head .an-field { flex: 1 1 0; margin: 0; }
.an-props-icon { flex: none; width: 15px; height: 15px; color: var(--dsw-alias-label-secondary); }
.an-props-icon svg { display: block; width: 100%; height: 100%; }
.an-props-section { margin: 0 0 6px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); font-weight: 500; text-transform: uppercase; letter-spacing: 0.02em; }
/* Collapsible section (the supervisor config): a summary row with a chevron, fields only when open. */
details.an-props-supervisor { margin: 10px 0 0; padding: 0; text-transform: none; letter-spacing: 0; }
details.an-props-supervisor > summary { margin: 0 0 6px; cursor: pointer; color: var(--dsw-alias-label-secondary); font-weight: 500; list-style: none; display: flex; align-items: center; gap: 6px; }
details.an-props-supervisor > summary::-webkit-details-marker { display: none; }
details.an-props-supervisor > summary::before { content: '›'; display: inline-block; width: 10px; transition: transform 0.12s ease; color: var(--dsw-alias-label-tertiary); }
details.an-props-supervisor[open] > summary::before { transform: rotate(90deg); }
details.an-props-supervisor > summary:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
details.an-props-supervisor > .an-field { margin-top: 8px; }
details.an-props-supervisor[open] > summary { color: var(--dsw-alias-label-primary); }
@media (prefers-reduced-motion: reduce) { details.an-props-supervisor > summary::before { transition: none; } }
.an-props-empty { padding: 18px 0; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xs-13); text-align: center; }
.an-props-kbd { display: block; margin-top: 6px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-props-kbd kbd { font-family: var(--ds-font-family-code, monospace); font-size: 0.95em; padding: 0 3px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 3px; }
.an-issues { margin: 8px 0 0; padding: 0; list-style: none; color: var(--dsw-alias-state-error-primary); font: var(--dsw-font-xxs-12); line-height: 16px; }
.an-issues li { margin: 2px 0; }
.an-edge-route { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); }
.an-edge-route .an-route-arrow { color: var(--dsw-alias-label-secondary); }

/* Modal: fixed mask (never appended to document.body), dialog centred. Mask / surface / radius per design §3.1. */
.an-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-mask-1);
}
.an-modal {
  position: relative; /* anchors the resize grip */
  box-sizing: border-box;
  width: min(380px, calc(100vw - 32px));
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
  box-shadow: var(--dsw-shadow-lv3);
}
.an-modal-head { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; }
.an-modal-head .an-modal-title { flex: 1 1 auto; min-width: 0; margin: 0; }
.an-modal-head > :not(.an-modal-title) { flex: none; }
.an-modal-title { margin: 0 0 8px; font: var(--dsw-font-base-strong-16); line-height: 24px; }
.an-modal-x { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.an-modal-x:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.an-modal-x:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.an-modal-body { margin: 0 0 14px; color: var(--dsw-alias-label-secondary); line-height: 18px; }
.an-modal--wide { width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; }
.an-modal--wide .an-modal-body { color: inherit; }
/* Centered 920 wide (design §5.1; the fixed 812 height was relaxed on user feedback 2026-12-28
   "make it shorter"): header / scrolling body / fixed footer inside a box as tall as its content,
   capped at the room ABOVE the composer — so the composer can never cover the send button and a
   short question gets a short dialog. Past the cap the body scrolls and the footer stays. */
.an-modal--center {
  width: min(920px, calc(100vw - 48px));
  max-height: min(812px, calc(100vh - var(--dsh-composer-height, 152px) - 48px));
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}
/* Center that box in the area above the composer (its height is published by the conversation);
   the mask itself still paints over the whole viewport, composer included. */
.an-modal-mask:has(> .an-modal--center) { padding-bottom: var(--dsh-composer-height, 152px); }
.an-modal--center .an-modal-head { padding: 16px 22px 0; }
.an-modal--center .an-modal-body { flex: 1 1 auto; min-height: 0; margin: 0; padding: 12px 22px; overflow: auto; color: inherit; line-height: 20px; }
.an-modal--center .an-modal-actions { padding: 12px 22px 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
/* Draggable / resizable boxes (S8-3 feedback 2026-12-29): the header moves, the corner grip resizes,
   a double-click on the header resets. Only the big boxes carry the --draggable modifier. */
.an-modal--draggable .an-modal-head, .an-modal--draggable .an-dialog-header { cursor: move; touch-action: none; }
.an-modal--draggable .an-modal-head button, .an-modal--draggable .an-dialog-header button { cursor: pointer; }
.an-modal--dragging, .an-modal--resizing { user-select: none; }
.an-modal--resizing .an-dialog-body, .an-modal--resizing .an-modal-body { pointer-events: none; }
.an-modal-grip { position: absolute; right: 0; bottom: 0; display: flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 0 0 var(--dsw-radius-md) 0; color: var(--dsw-alias-label-tertiary); cursor: nwse-resize; touch-action: none; }
.an-modal-grip:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
/* Bare: the caller composes everything; the box only sizes and traps focus. */
.an-modal--bare { padding: 0; }
/* Near-full viewport: a column box whose body scrolls and whose actions stay in reach. */
.an-modal--fullscreen {
  width: min(1400px, calc(100vw - 48px));
  height: calc(100vh - 48px);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  padding: 16px 20px;
  overflow: hidden;
}
.an-modal--fullscreen .an-modal-body { flex: 1 1 auto; min-height: 0; margin: 0 0 12px; overflow: auto; color: inherit; }
.an-modal--fullscreen .an-modal-actions { flex: none; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
.an-modal-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
/* The shared header/body/footer building blocks for bare modals (S8-3). */
.an-dialog-header { display: flex; align-items: center; gap: 8px; flex: none; padding: 16px 22px 0; }
.an-dialog-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 22px; }
.an-dialog-footer { flex: none; padding: 12px 22px 16px; border-top: 1px solid var(--dsw-alias-border-l1); }

/* Status bar design-time state. */
.an-status-ok { color: var(--dsw-alias-state-success-primary); }
.an-status-warn { color: var(--dsw-alias-state-warn-primary); }
/* Toolbar wraps instead of squeezing the graph-name field out of sight on a narrow column. */
.an-toolbar { flex-wrap: wrap; height: auto; min-height: 36px; padding-top: 4px; padding-bottom: 4px; row-gap: 4px; }
.an-toolbar .an-picker-select { flex: 0 1 200px; }
.an-toolbar > .an-btn { flex: none; }
.an-toolbar-spacer { flex: 1 1 auto; min-width: 0; }
.an-name-field { position: relative; display: inline-flex; flex: 1 1 160px; min-width: 160px; max-width: 280px; }
.an-name-field .an-input { flex: 1 1 auto; padding-right: 44px; }
.an-name-flag { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
`;
