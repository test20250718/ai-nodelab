/**
 * Modal — a small self-written dialog (docs/03 F9/F10): rendered inline with `position: fixed`
 * (never appended to `document.body`), `role="dialog" aria-modal`, Escape cancels, Tab cycles
 * inside, the confirm button takes focus on open, a press on the mask cancels. Styled by `AN_CSS`.
 *
 * S8-3 (design §5): `size` picks the box — `default` (380), `wide` (560), `center` (920, the
 * decision dialog), `fullscreen` (viewport minus 48). `chrome="bare"` renders only the mask, the
 * box and the focus trap so a screen can compose its own header / body / footer.
 *
 * S8-3 feedback (2026-12-29): the big boxes (`center`, `fullscreen`) can be DRAGGED by their
 * header and RESIZED from the bottom-right grip. The offset / size is remembered per `persistKey`
 * (default: the size) across mounts and reloads, and reset by double-clicking the header. The
 * math lives in `dialogGeometry.ts`; the masks render outside the view's stacking context (the
 * caller places them as siblings of `.an-view`), so the composer never covers them.
 */
import * as React from 'react';

import { Button } from './Button.tsx';
import { AN_CSS } from './an.css.ts';
import { Style } from './Style.tsx';
import { clampOffset, resizeAnchored, type DialogBox, type Rect } from './dialogGeometry.ts';
import { forgetDialogPrefs, loadDialogPrefs, saveDialogPrefs } from './dialogPrefs.ts';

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
  /** Draw an X in the header that calls `onCancel` (every dialog gets one; pass false to hide). */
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
  /** Drag by the header (default: the `center` and `fullscreen` boxes). */
  draggable?: boolean;
  /** Resize from the bottom-right grip (default: same as `draggable`). */
  resizable?: boolean;
  /** Tooltip on the resize grip ("drag the title to move, the corner to resize…"). */
  dragHint?: string;
  /** What the offset / size is remembered as across opens (default: the box size). */
  persistKey?: string;
  onConfirm(): void;
  onCancel(): void;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const CONTROL = 'button, a, input, textarea, select, [data-no-drag]';
const HEADER = '.an-modal-head, .an-dialog-header';
const MIN_SIZE = { w: 360, h: 220 };
const VIEWPORT_MARGIN = 16;

const SIZE_CLASS: Record<ModalSize, string> = { default: '', wide: 'an-modal--wide', center: 'an-modal--center', fullscreen: 'an-modal--fullscreen' };

export function Modal({ title, body, confirmLabel, cancelLabel, danger = false, cancelDanger = false, single = false, size, wide = false, fullscreen = false, bare = false, closeButton = true, headerExtra, extraActions, confirmDisabled = false, maskInert = false, submitOnEnter = true, draggable, resizable, dragHint, persistKey, onConfirm, onCancel }: ModalProps): React.ReactElement {
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  const titleId = React.useId();
  const resolved: ModalSize = size ?? (fullscreen ? 'fullscreen' : wide ? 'wide' : 'default');
  const canDrag = draggable ?? (resolved === 'center' || resolved === 'fullscreen');
  const canResize = resizable ?? canDrag;
  const prefsKey = persistKey ?? resolved;
  /** The user's box (offset + explicit size), or null for the size's own centred default. */
  const [box, setBox] = React.useState<DialogBox | null>(() => (canDrag ? loadDialogPrefs(prefsKey) : null));
  const boxRef = React.useRef(box);
  boxRef.current = box;
  const [gesture, setGesture] = React.useState<'drag' | 'resize' | null>(null);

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

  /**
   * Drag (header) or resize (grip): the box is centred by the mask, so a drag is a translate on
   * top of that; a resize grows from the bottom-right with the top-left held in place (the
   * translate absorbs half the size change). The box persists when the gesture ends.
   */
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = dialogRef.current;
    if (event.button !== 0 || el === null) return;
    const target = event.target as HTMLElement;
    const onGrip = target.closest('[data-ai-node-resize]') !== null;
    const onHeader = target.closest(HEADER) !== null && target.closest(CONTROL) === null;
    const mode: 'drag' | 'resize' | null = onGrip ? (canResize ? 'resize' : null) : onHeader ? (canDrag ? 'drag' : null) : null;
    if (mode === null) return;
    event.preventDefault();
    const rect = el.getBoundingClientRect();
    const current = boxRef.current;
    const centred: Rect = { left: rect.left - (current?.dx ?? 0), top: rect.top - (current?.dy ?? 0), width: rect.width, height: rect.height };
    const start = { x: event.clientX, y: event.clientY, dx: current?.dx ?? 0, dy: current?.dy ?? 0, w: current?.w ?? rect.width, h: current?.h ?? rect.height };
    const viewport = (): { w: number; h: number } => ({ w: window.innerWidth, h: window.innerHeight });
    let latest: DialogBox = current ?? { dx: 0, dy: 0, w: null, h: null };
    const move = (e: PointerEvent): void => {
      const delta = { x: e.clientX - start.x, y: e.clientY - start.y };
      if (mode === 'drag') {
        const clamped = clampOffset(start.dx + delta.x, start.dy + delta.y, centred, viewport(), canResize ? 48 : 80);
        latest = { dx: clamped.dx, dy: clamped.dy, w: boxRef.current?.w ?? null, h: boxRef.current?.h ?? null };
      } else {
        const vp = viewport();
        latest = resizeAnchored({ dx: start.dx, dy: start.dy, w: start.w, h: start.h }, delta, MIN_SIZE, { w: vp.w - VIEWPORT_MARGIN, h: vp.h - VIEWPORT_MARGIN });
      }
      setBox(latest);
    };
    const end = (): void => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      setGesture(null);
      saveDialogPrefs(prefsKey, latest);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.setPointerCapture?.(event.pointerId);
    setGesture(mode);
  };

  /** Double-click the header: back to the centred default, and forget the remembered box. */
  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    if (canDrag && target.closest(HEADER) !== null && target.closest(CONTROL) === null) {
      setBox(null);
      forgetDialogPrefs(prefsKey);
    }
  };

  const boxStyle = box === null ? undefined : {
    transform: `translate(${box.dx}px, ${box.dy}px)`,
    ...(box.w !== null ? { width: `${box.w}px`, maxWidth: `calc(100vw - ${VIEWPORT_MARGIN}px)` } : {}),
    ...(box.h !== null ? { height: `${box.h}px`, maxHeight: `calc(100vh - ${VIEWPORT_MARGIN}px)` } : {}),
  };
  const grip = canResize ? (
    <div className="an-modal-grip" data-ai-node-resize="" aria-hidden="true" title={dragHint}>
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M9 1 1 9M9 5 5 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none" /></svg>
    </div>
  ) : null;

  return (
    <>
      <Style css={AN_CSS} />
      <div
        className="an-modal-mask"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !single && !maskInert) onCancel();
        }}
      >
        <div
          ref={dialogRef}
          className={['an-modal', SIZE_CLASS[resolved], bare ? 'an-modal--bare' : '', canDrag ? 'an-modal--draggable' : '', gesture === 'drag' ? 'an-modal--dragging' : '', gesture === 'resize' ? 'an-modal--resizing' : ''].filter(Boolean).join(' ')}
          style={boxStyle}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          onKeyDown={onKeyDown}
          onPointerDown={canDrag ? onPointerDown : undefined}
          onDoubleClick={onDoubleClick}
          data-ai-node-modal={resolved}
        >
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
          {grip}
        </div>
      </div>
    </>
  );
}
