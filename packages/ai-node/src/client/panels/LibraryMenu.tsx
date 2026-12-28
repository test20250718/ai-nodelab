/**
 * LibraryMenu — the graph library popover behind the title chevron (S8-3, design §4.4; replaces
 * the native `<select>` of S3-2). Width 320; a "saved" list (✓ + highlighted row for the open
 * graph, name 13/18 + meta 11 = node count · relative time) and a footer (New blank graph /
 * Import JSON…). States: loading (a disabled placeholder row), empty ("no saved graphs yet"),
 * error (inline message + Retry). Keyboard: ↑↓ move, Enter open, Esc close, Home/End; focus
 * returns to the chevron. Rendered inside the plugin root via Popover.
 */
import * as React from 'react';

import type { Graph } from '../../../../graph-model/src/index.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import type { Translate } from '../locale.ts';
import { Popover } from '../ui/Popover.tsx';
import { Style } from '../ui/Style.tsx';

export interface LibraryMenuProps {
  summaries: readonly GraphSummary[];
  graph: Graph | null;
  openingId: string | null;
  loading: boolean;
  dirty: boolean;
  error: { code: string; message: string } | null;
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onOpen(graphId: string): void;
  onCreate(): void;
  onImport(): void;
  onRetry(): void;
  onClose(): void;
  t: Translate;
}

/** "3 节点 · 2 小时前" style meta; times are relative to now, coarse on purpose. */
export function relativeTime(at: number, now: number, t: Translate): string {
  const diff = Math.max(0, now - at);
  const min = Math.round(diff / 60_000);
  if (min < 1) return t('picker.justNow');
  if (min < 60) return t('picker.minutesAgo', { count: min });
  const hours = Math.round(min / 60);
  if (hours < 24) return t('picker.hoursAgo', { count: hours });
  const days = Math.round(hours / 24);
  return t('picker.daysAgo', { count: days });
}

export function LibraryMenu({ summaries, graph, openingId, loading, dirty, error, open, anchorRef, onOpen, onCreate, onImport, onRetry, onClose, t }: LibraryMenuProps): React.ReactElement {
  const listRef = React.useRef<HTMLUListElement>(null);
  const currentId = openingId ?? graph?.id ?? '';
  const failedEmpty = error !== null && graph === null && summaries.length === 0;
  const now = Date.now();
  const focusRow = (index: number): void => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    (rows[Math.max(0, Math.min(rows.length - 1, index))] ?? null)?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const active = rows.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); focusRow(active < 0 ? 0 : (active + 1) % rows.length); break;
      case 'ArrowUp': event.preventDefault(); focusRow(active < 0 ? rows.length - 1 : (active - 1 + rows.length) % rows.length); break;
      case 'Home': event.preventDefault(); focusRow(0); break;
      case 'End': event.preventDefault(); focusRow(rows.length - 1); break;
      case 'Enter': case ' ': {
        // The row's own click handler runs on Enter for a <button>; nothing extra here.
        break;
      }
      case 'Tab': onClose(); break;
      default: break;
    }
  };
  return (
    <>
      <Style css={LIBRARY_CSS} />
      <Popover anchorRef={anchorRef} open={open} onClose={onClose} label={t('picker.label')} className="an-library" align="start" data={{ 'ai-node-library': open ? 'open' : undefined }}>
        <div className="an-library-body" onKeyDown={onKeyDown} data-popover-focus tabIndex={-1}>
          <div className="an-library-section">{t('picker.saved')}</div>
          {loading && summaries.length === 0 ? (
            <div className="an-library-empty" data-ai-node-library-state="loading">{t('picker.loading')}</div>
          ) : failedEmpty ? (
            <div className="an-library-empty an-library-error" role="alert" data-ai-node-library-state="error">
              <span>{t('error.load', { message: error.message })}</span>
              <button type="button" className="an-link" onClick={onRetry}>{t('picker.retry')}</button>
            </div>
          ) : summaries.length === 0 ? (
            <div className="an-library-empty" data-ai-node-library-state="empty">{t('picker.empty')}</div>
          ) : (
            <ul ref={listRef} role="menu" className="an-library-list" aria-label={t('picker.saved')}>
              {/* The open unsaved graph sits on top so the user can see "this is not in the library yet". */}
              {graph !== null && !summaries.some((item) => item.id === graph.id) && openingId === null ? (
                <li role="none">
                  <div className="an-library-row an-library-row--current an-library-row--unsaved" data-ai-node-library-current="unsaved">
                    <span className="an-library-mark" aria-hidden="true">✓</span>
                    <span className="an-library-name">{dirty ? t('picker.unsavedOption', { name: graph.name }) : graph.name}</span>
                    <span className="an-library-meta">{t('picker.unsaved')}</span>
                  </div>
                </li>
              ) : null}
              {summaries.map((item) => {
                const isCurrent = item.id === currentId;
                return (
                  <li role="none" key={item.id}>
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      className={isCurrent ? 'an-library-row an-library-row--current' : 'an-library-row'}
                      data-ai-node-library-item={item.id}
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => { onClose(); onOpen(item.id); }}
                    >
                      <span className="an-library-mark" aria-hidden="true">{isCurrent ? '✓' : ''}</span>
                      <span className="an-library-name">{item.name}</span>
                      <span className="an-library-meta">{t('picker.meta', { nodes: item.nodeCount, time: relativeTime(item.updatedAt, now, t) })}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {error !== null && !failedEmpty ? (
            <div className="an-library-error" role="alert">{t('error.load', { message: error.message })}</div>
          ) : null}
        </div>
        <div className="an-library-footer">
          <button type="button" className="an-btn" onClick={() => { onClose(); onCreate(); }} data-ai-node-library-new="">{t('picker.new')}</button>
          <button type="button" className="an-btn an-btn--ghost" onClick={() => { onClose(); onImport(); }} data-ai-node-library-import="">{t('picker.import')}</button>
        </div>
      </Popover>
    </>
  );
}

const LIBRARY_CSS = `
.an-library { display: flex; flex-direction: column; padding: 0; }
.an-library-body { padding: 6px; min-height: 64px; }
.an-library-body:focus { outline: none; }
.an-library-section { padding: 6px 8px 4px; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-library-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 1px; }
.an-library-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 4px 8px 4px 4px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); text-align: left; font: var(--dsw-font-xs-13); cursor: pointer; }
.an-library-row:hover, .an-library-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.an-library-row--current { background: var(--dsw-alias-bg-layer-3); }
.an-library-row--current:hover, .an-library-row--current:focus-visible { background: var(--dsw-alias-interactive-bg-hover); }
.an-library-mark { flex: none; width: 16px; text-align: center; color: var(--dsw-alias-brand-primary); font-size: 12px; }
.an-library-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xs-strong-13); }
.an-library-meta { flex: none; font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.an-library-empty { padding: 10px 8px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-library-error { display: flex; align-items: center; gap: 8px; padding: 8px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-state-error-primary); }
.an-library-footer { display: flex; gap: 8px; padding: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }
.an-library-footer .an-btn { flex: 1 1 0; }
.an-link { padding: 0; border: 0; background: none; color: var(--dsw-alias-brand-primary); font: var(--dsw-font-xxs-12); text-decoration: underline; cursor: pointer; }
`;
