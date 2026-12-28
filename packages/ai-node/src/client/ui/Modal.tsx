/**
 * Modal — a small self-written dialog (docs/03 F9/F10): rendered inline with `position: fixed`
 * (never appended to `document.body`), `role="dialog" aria-modal`, Escape cancels, Tab cycles
 * inside, the confirm button takes focus on open, a press on the mask cancels. Styled by `AN_CSS`.
 *
 * S8-3 (design §5): `size` picks the box — `default` (380), `wide` (560), `center` (920, the
 * decision dialog), `fullscreen` (viewport minus 48). `chrome="bare"` renders only the mask, the
 * box and the focus trap so a screen can compose its own header / body / footer.
 */
import * as React from 'react';

import { Button } from './Button.tsx';
import { AN_CSS } from './an.css.ts';
import { Style } from './Style.tsx';

export type ModalSize = 'default' | 'wide' | 'center' | 'fullscreen';

export interface ModalProps {
  title: string;
  body?: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** The confirm action discards work (leave without saving, delete): drawn in the error colour. */
  danger?: boolean;
  /** The cancel action is the destructive one (e.g. "discard draft"): drawn in the error colour. */
  cancelDanger?: boolean;
  /** A single-action dialog: only the confirm button is drawn (e.g. "Close"). */
  single?: boolean;
  /** Box size (S8-3). `wide`/`fullscreen` remain as shorthands for the legacy call sites. */
  size?: ModalSize;
  /** @deprecated use `size="wide"`. */
  wide?: boolean;
  /** @deprecated use `size="fullscreen"`. */
  fullscreen?: boolean;
  /** Only the mask + box + focus trap: the caller composes header / body / footer (S8-3). */
  bare?: boolean;
  /** Draw an X in the header that calls `onCancel` (S8-3: X == "later" in the decision dialog). */
  closeButton?: boolean;
  /** Extra content at the right end of the title row (e.g. a pager). */
  headerExtra?: React.ReactNode;
  /** Extra buttons between cancel and confirm (e.g. a secondary action in the chain editor). */
  extraActions?: React.ReactNode;
  /** Disable the confirm button (e.g. while the body has validation problems). */
  confirmDisabled?: boolean;
  /** Clicking the mask does NOT close the dialog (a decision the user must not lose by a stray click). */
  maskInert?: boolean;
  /** Enter in a single-line field confirms (default). Off for multi-field forms where Enter commits a field. */
  submitOnEnter?: boolean;
  onConfirm(): void;
  onCancel(): void;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SIZE_CLASS: Record<ModalSize, string> = { default: '', wide: 'an-modal--wide', center: 'an-modal--center', fullscreen: 'an-modal--fullscreen' };

export function Modal({ title, body, confirmLabel, cancelLabel, danger = false, cancelDanger = false, single = false, size, wide = false, fullscreen = false, bare = false, closeButton = false, headerExtra, extraActions, confirmDisabled = false, maskInert = false, submitOnEnter = true, onConfirm, onCancel }: ModalProps): React.ReactElement {
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  const titleId = React.useId();
  const resolved: ModalSize = size ?? (fullscreen ? 'fullscreen' : wide ? 'wide' : 'default');

  React.useEffect((): (() => void) => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A field marked `data-autofocus` (e.g. the rename prompt) takes focus; else the confirm button.
    const field = dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]');
    (field ?? confirmRef.current ?? dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    if (field instanceof HTMLInputElement) field.select();
    return () => previous?.focus();
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    // Enter inside a single-line text field submits the dialog (a textarea keeps Enter for itself) —
    // unless the dialog opts out (`submitOnEnter={false}` for forms with several fields, where Enter
    // should just commit the field, not close the whole dialog; S7-1 review).
    if (event.key === 'Enter' && submitOnEnter && event.target instanceof HTMLInputElement && event.target.type !== 'textarea') {
      event.preventDefault();
      onConfirm();
      return;
    }
    if (event.key !== 'Tab' || dialogRef.current === null) return;
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0] as HTMLElement;
    const last = items[items.length - 1] as HTMLElement;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <Style css={AN_CSS} />
      <div
        className="an-modal-mask"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !single && !maskInert) onCancel();
        }}
      >
        <div ref={dialogRef} className={['an-modal', SIZE_CLASS[resolved], bare ? 'an-modal--bare' : ''].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown} data-ai-node-modal={resolved}>
          {bare ? (
            body
          ) : (
            <>
              <div className="an-modal-head">
                <h2 id={titleId} className="an-modal-title">{title}</h2>
                {headerExtra}
                {closeButton ? (
                  <button type="button" className="an-modal-x" onClick={onCancel} aria-label={cancelLabel} title={cancelLabel} data-ai-node-modal-close="">
                    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
                  </button>
                ) : null}
              </div>
              {body === undefined ? null : <div className="an-modal-body">{body}</div>}
              <div className="an-modal-actions">
                {single ? null : <Button className={cancelDanger ? 'an-btn--danger' : undefined} onClick={onCancel}>{cancelLabel}</Button>}
                {extraActions}
                <Button buttonRef={confirmRef} className={danger ? 'an-btn--danger' : undefined} disabled={confirmDisabled} onClick={onConfirm}>
                  {confirmLabel}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
