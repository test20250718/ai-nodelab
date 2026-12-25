/**
 * Tooltip — hover/focus hint positioned under its trigger inside a relative wrapper; Escape
 * dismisses it. Styled by `AN_CSS`. Light-weight on purpose (a label-level hint, not a rich popover).
 * Focus and key events bubble from the trigger (React's onFocus/onBlur bubble), so the trigger keeps
 * its own handlers.
 */
import * as React from 'react';

export interface TooltipProps {
  text: string;
  children: React.ReactNode;
}

export function Tooltip({ text, children }: TooltipProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  // An empty text disables the tooltip (the trigger needs no explanation right now).
  const show = (visible: boolean): void => setOpen(visible && text !== '');
  return (
    <span
      style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={() => show(true)}
      onMouseLeave={() => show(false)}
      onFocus={() => show(true)}
      onBlur={() => show(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') show(false);
      }}
    >
      {children}
      {open ? <span className="an-tooltip" role="tooltip">{text}</span> : null}
    </span>
  );
}
