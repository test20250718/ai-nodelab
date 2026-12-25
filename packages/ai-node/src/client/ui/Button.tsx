/**
 * Button — self-written control (never import a Harness Client package, docs/03 F9). Markup and
 * metrics follow the host's small quiet button; colours come from `--dsw-alias-*` tokens only.
 * S3-5 completes the variants (primary, danger, sizes) as the property panel needs them.
 */
import * as React from 'react';

import { Style } from './Style.tsx';

export const BUTTON_CSS = `
.an-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-12);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
.an-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
.an-btn:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-btn:disabled { color: var(--dsw-alias-state-idle-primary); cursor: default; }
`;

export interface ButtonProps {
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  className?: string;
  /** Ref to the underlying button (focus management in the modal). */
  buttonRef?: React.Ref<HTMLButtonElement>;
  /** Extra `data-*` attributes for the underlying button (test hooks). */
  data?: Record<string, string>;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children?: React.ReactNode;
}

export function Button({ type = 'button', disabled, title, className, buttonRef, data, onClick, children }: ButtonProps): React.ReactElement {
  const dataProps: Record<string, string> = {};
  for (const [key, value] of Object.entries(data ?? {})) if (key.startsWith('data-')) dataProps[key] = value;
  return (
    <>
      <Style css={BUTTON_CSS} />
      <button ref={buttonRef} type={type} {...dataProps} className={className === undefined ? 'an-btn' : `an-btn ${className}`} disabled={disabled} title={title} onClick={onClick}>
        {children}
      </button>
    </>
  );
}
