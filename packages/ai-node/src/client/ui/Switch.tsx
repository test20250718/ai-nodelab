/**
 * Switch — a native button with `role="switch"` + `aria-checked`: Tab-focusable, Space/Enter
 * toggles (native button behaviour), focus ring on the track. Styled by `AN_CSS`.
 */
import * as React from 'react';

export interface SwitchProps {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, disabled }: SwitchProps): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={checked ? 'an-switch an-switch--on' : 'an-switch'}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="an-switch-track" aria-hidden="true">
        <span className="an-switch-thumb" />
      </span>
      <span>{label}</span>
    </button>
  );
}
