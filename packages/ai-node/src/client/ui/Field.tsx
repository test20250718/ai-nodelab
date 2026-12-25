/**
 * Field — label row (label + optional trailing control), the control, an optional hint line.
 * Styled by `AN_CSS`, rendered once by the hosting panel.
 */
import * as React from 'react';

export interface FieldProps {
  label: string;
  /** Rendered at the end of the label row (e.g. an "insert reference" button). */
  trailing?: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
}

export function Field({ label, trailing, hint, children }: FieldProps): React.ReactElement {
  return (
    <div className="an-field">
      <div className="an-field-label-row">
        <span className="an-field-label">{label}</span>
        {trailing}
      </div>
      {children}
      {hint === undefined ? null : <span className="an-field-hint">{hint}</span>}
    </div>
  );
}
