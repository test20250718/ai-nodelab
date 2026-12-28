/**
 * Button — self-written control (never import a Harness Client package, docs/03 F9). Markup and
 * metrics follow the design (docs/design §3.3): 32px default, 28 small (status bar / pagers),
 * 36 large (the one primary action on a surface). Colours come from `--dsw-alias-*` tokens only;
 * `primary` is the filled brand button, `ghost` has no border until hovered.
 */
import * as React from 'react';

import { Style } from './Style.tsx';

export const BUTTON_CSS = `
.an-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-strong-12);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
.an-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.an-btn:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.an-btn:disabled { color: var(--dsw-alias-label-tertiary); border-color: var(--dsw-alias-border-l1); cursor: default; }
.an-btn--sm { height: 28px; padding: 0 8px; }
.an-btn--lg { height: 36px; padding: 0 16px; font: var(--dsw-font-xs-strong-13); }
.an-btn--icon { width: 32px; padding: 0; }
.an-btn--sm.an-btn--icon { width: 28px; }
.an-btn--ghost { border-color: transparent; background: transparent; }
.an-btn--ghost:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-interactive-bg-hover); }
.an-btn--ghost:disabled { border-color: transparent; }
.an-btn--danger { color: var(--dsw-alias-state-error-primary); }
.an-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); border-color: var(--dsw-alias-state-error-primary); }
/* The one filled button per surface (design §2.1). */
.an-btn--primary {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground);
}
.an-btn--primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); border-color: var(--dsw-alias-button-primary-hover); }
.an-btn--primary:disabled { background: var(--dsw-alias-button-primary-dimmed); border-color: var(--dsw-alias-button-primary-dimmed); color: var(--dsw-alias-label-secondary); }
.an-btn__spinner { width: 12px; height: 12px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: an-spin 0.8s linear infinite; }
@keyframes an-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .an-btn__spinner { animation: none; } }
`;

export interface ButtonProps {
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  className?: string;
  /** Ref to the underlying button (focus management in the modal / popovers). */
  buttonRef?: React.Ref<HTMLButtonElement>;
  /** Extra `data-*` attributes for the underlying button (test hooks). */
  data?: Record<string, string>;
  /** Show a leading spinner (busy). */
  busy?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children?: React.ReactNode;
}

export function Button({ type = 'button', disabled, title, className, buttonRef, data, busy = false, onClick, children }: ButtonProps): React.ReactElement {
  const dataProps: Record<string, string> = {};
  for (const [key, value] of Object.entries(data ?? {})) if (key.startsWith('data-')) dataProps[key] = value;
  return (
    <>
      <Style css={BUTTON_CSS} />
      <button ref={buttonRef} type={type} {...dataProps} className={className === undefined ? 'an-btn' : `an-btn ${className}`} disabled={disabled || busy} title={title} aria-busy={busy || undefined} onClick={onClick}>
        {busy ? <span className="an-btn__spinner" aria-hidden="true" /> : null}
        {children}
      </button>
    </>
  );
}
