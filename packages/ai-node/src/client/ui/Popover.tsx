/**
 * Popover / Menu — the plugin's own floating surfaces (S8-3, design §4.3–4.4): rendered INSIDE
 * the plugin root (never appended to document.body — AGENTS.md rule 3), anchored below their
 * trigger, closed by Esc / an outside press / a menu pick; focus returns to the trigger on close.
 * Menu items are a roving-tabindex list: ↑↓ move, Enter runs, Home/End jump, Esc closes.
 */
import * as React from 'react';

import { Style } from './Style.tsx';

export interface PopoverProps {
  /** The element that opened it; focus returns here on close. */
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  /** Accessible name. */
  label: string;
  /** Align the panel's right edge to the trigger's (default) or its left edge. */
  align?: 'start' | 'end';
  className?: string;
  children: React.ReactNode;
  /** Extra hooks for tests / smoke: `data-*` attributes on the panel. */
  data?: Record<string, string | undefined>;
}

/** Where to put the panel: below the trigger, right-aligned to it by default, kept inside the viewport. */
function useAnchorStyle(anchorRef: React.RefObject<HTMLElement | null>, open: boolean, align: 'start' | 'end'): React.CSSProperties {
  const [style, setStyle] = React.useState<React.CSSProperties>({ position: 'fixed', top: 0, left: 0, visibility: 'hidden' });
  React.useLayoutEffect((): (() => void) | undefined => {
    if (!open) return undefined;
    const place = (): void => {
      const el = anchorRef.current;
      if (el === null) return;
      const r = el.getBoundingClientRect();
      const width = 320;
      const left = align === 'end' ? Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width)) : Math.max(8, Math.min(window.innerWidth - width - 8, r.left));
      setStyle({ position: 'fixed', top: r.bottom + 4, left, width, visibility: 'visible' });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, open, align]);
  return style;
}

export function Popover({ anchorRef, open, onClose, label, align = 'end', className, children, data }: PopoverProps): React.ReactElement | null {
  const panelRef = React.useRef<HTMLDivElement>(null);
  const style = useAnchorStyle(anchorRef, open, align);
  React.useEffect((): (() => void) | undefined => {
    if (!open) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onDown = (event: PointerEvent): void => {
      if (panelRef.current !== null && event.target instanceof Node && panelRef.current.contains(event.target)) return;
      if (anchorRef.current !== null && event.target instanceof Node && anchorRef.current.contains(event.target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    // The first item (or the panel itself) takes focus so ↑↓ / Enter work at once.
    const first = panelRef.current?.querySelector<HTMLElement>('[role^="menuitem"], [data-popover-focus], button:not([disabled])');
    (first ?? panelRef.current)?.focus();
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [open, onClose, anchorRef]);
  if (!open) return null;
  return (
    <>
      <Style css={POPOVER_CSS} />
      <div ref={panelRef} role="dialog" aria-label={label} tabIndex={-1} className={className === undefined ? 'an-popover' : `an-popover ${className}`} style={style} {...Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]))}>
        {children}
      </div>
    </>
  );
}

export interface MenuItem {
  id: string;
  label: string;
  /** Right-aligned hint ("默认" / "自定义"); optional. */
  hint?: string;
  /** Render in the error colour (destructive). */
  danger?: boolean;
  disabled?: boolean;
  /** Why it is disabled (shown as title). */
  disabledReason?: string;
  /** Draw a separator above this item. */
  separatorBefore?: boolean;
  run(): void;
}

export interface MenuProps {
  items: MenuItem[];
  onClose(): void;
  /** Called after an item ran (so the owner can also close the popover). */
  onPick?(): void;
}

/** A vertical menu with roving focus. Lives inside a Popover. */
export function Menu({ items, onClose, onPick }: MenuProps): React.ReactElement {
  const ref = React.useRef<HTMLUListElement>(null);
  const enabled = items.filter((i) => !i.disabled);
  const focusItem = (id: string): void => {
    const el = ref.current?.querySelector<HTMLElement>(`[role="menuitem"][data-id="${id}"]`);
    el?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    const active = (event.target as HTMLElement).dataset?.id;
    const index = enabled.findIndex((i) => i.id === active);
    const first = enabled[0];
    const last = enabled[enabled.length - 1];
    if (event.key === 'ArrowDown' && first !== undefined) { event.preventDefault(); focusItem((enabled[(index + 1) % enabled.length] ?? first).id); }
    else if (event.key === 'ArrowUp' && first !== undefined && last !== undefined) { event.preventDefault(); focusItem((enabled[(index - 1 + enabled.length) % enabled.length] ?? last).id); }
    else if (event.key === 'Home') { event.preventDefault(); if (enabled[0] !== undefined) focusItem(enabled[0].id); }
    else if (event.key === 'End') { event.preventDefault(); if (last !== undefined) focusItem(last.id); }
    else if (event.key === 'Enter' || event.key === ' ') {
      const item = items.find((i) => i.id === active);
      if (item !== undefined && !item.disabled) { event.preventDefault(); onClose(); item.run(); onPick?.(); }
    } else if (event.key === 'Tab') {
      onClose();
    }
  };
  return (
    <ul ref={ref} role="menu" className="an-menu" onKeyDown={onKeyDown}>
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.separatorBefore ? <li role="separator" className="an-menu-sep" /> : null}
          <li role="none">
            <button
              type="button"
              role="menuitem"
              data-id={item.id}
              data-menu-item={item.id}
              className={item.danger ? 'an-menu-item an-menu-item--danger' : 'an-menu-item'}
              disabled={item.disabled}
              title={item.disabled ? item.disabledReason ?? undefined : undefined}
              tabIndex={-1}
              onClick={() => { onClose(); item.run(); onPick?.(); }}
            >
              <span className="an-menu-label">{item.label}</span>
              {item.hint !== undefined ? <span className="an-menu-hint">{item.hint}</span> : null}
            </button>
          </li>
        </React.Fragment>
      ))}
    </ul>
  );
}

export const POPOVER_CSS = `
.an-popover { position: fixed; z-index: 120; box-sizing: border-box; max-height: calc(100vh - 16px); overflow: auto; padding: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv2); font: var(--dsw-font-xs-13); }
.an-popover:focus { outline: none; }
.an-menu { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 1px; }
.an-menu-sep { height: 1px; margin: 5px 4px; background: var(--dsw-alias-border-l1); }
.an-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); text-align: left; cursor: pointer; }
.an-menu-item:hover:not(:disabled), .an-menu-item:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.an-menu-item:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.an-menu-item--danger { color: var(--dsw-alias-state-error-primary); }
.an-menu-item--danger:hover:not(:disabled), .an-menu-item--danger:focus-visible { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.an-menu-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.an-menu-hint { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); }
`;
