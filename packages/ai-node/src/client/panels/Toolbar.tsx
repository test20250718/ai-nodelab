/**
 * Toolbar — the view's top bar (S8-3, design §4.2–4.4): 48px, left = library mark + editable
 * graph title (a "document title" input, not a form field) + chevron (library popover) + New;
 * right = unsaved chip + Save + Run (the one filled button) + ⋯ (menu: save a copy / import /
 * export / chain / tidy / delete). Narrow widths collapse New/Save to icon-only via CSS.
 * The view owns every callback; this file only lays them out.
 */
import * as React from 'react';

import type { Graph } from '../../../../graph-model/src/index.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import type { Translate } from '../locale.ts';
import { Style } from '../ui/Style.tsx';
import { Popover, Menu, type MenuItem } from '../ui/Popover.tsx';
import { LibraryMenu } from './LibraryMenu.tsx';

export interface ToolbarProps {
  graph: Graph | null;
  name: string;
  dirty: boolean;
  saving: boolean;
  /** Why Run is disabled; null = enabled. */
  runDisabledReason: string | null;
  /** Run is in flight (button shows a spinner). */
  starting: boolean;
  /** Label for Run ("运行" / "再跑一次"). */
  runLabel: string;
  runState: 'idle' | 'running' | 'paused' | 'other-graph' | 'done' | 'failed' | 'stopped';
  /** The library's saved graphs + its loading/error state (for the popover). */
  summaries: readonly GraphSummary[];
  openingId: string | null;
  loading: boolean;
  error: { code: string; message: string } | null;
  /** Increment to open the library popover from outside (the empty state's 「打开图库」). */
  librarySignal?: number;
  /** WeChat ClawBot (S9-1): bound → the button carries a small dot. */
  wechatBound?: boolean;
  onWechat?(): void;
  /** Requirement queues (S11-2): the side panel's toggle; a dot while a queue runs or waits for a decision. */
  onQueues?(): void;
  queuesOpen?: boolean;
  queueBusy?: boolean;
  /** Open the chain editor / tidy layout / save-as / import / export / delete; the menu lists them. */
  menuActions: {
    saveAs(): void;
    importJson(): void;
    exportJson(): void;
    chain(): void;
    chainHint: string;
    tidy(): void;
    tidyDisabled: boolean;
    remove(): void;
    removeDisabledReason: string | null;
  };
  onRename(name: string): void;
  /** New blank graph (the library popover's footer button). */
  onNew(): void;
  onOpen(graphId: string): void;
  onRetry(): void;
  onSave(): void;
  onRun(): void;
  t: Translate;
}

export function Toolbar({ graph, name, dirty, saving, runDisabledReason, starting, runLabel, runState, summaries, openingId, loading, error, librarySignal = 0, wechatBound = false, onWechat, onQueues, queuesOpen = false, queueBusy = false, menuActions, onRename, onNew, onOpen, onRetry, onSave, onRun, t }: ToolbarProps): React.ReactElement {
  const [libraryOpen, setLibraryOpen] = React.useState(false);
  const lastSignal = React.useRef(0);
  React.useEffect((): void => {
    if (librarySignal !== lastSignal.current) {
      lastSignal.current = librarySignal;
      if (librarySignal > 0) setLibraryOpen(true);
    }
  }, [librarySignal]);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const chevronRef = React.useRef<HTMLButtonElement>(null);
  const moreRef = React.useRef<HTMLButtonElement>(null);
  const closeLibrary = React.useCallback((): void => setLibraryOpen(false), []);
  const closeMore = React.useCallback((): void => setMoreOpen(false), []);
  const items: MenuItem[] = [
    { id: 'saveAs', label: t('menu.saveAs'), disabled: graph === null || saving, run: menuActions.saveAs },
    { id: 'import', label: t('menu.import'), run: menuActions.importJson },
    { id: 'export', label: t('menu.export'), disabled: graph === null, run: menuActions.exportJson },
    { id: 'chain', label: t('menu.chain'), hint: menuActions.chainHint, disabled: graph === null, separatorBefore: true, run: menuActions.chain },
    { id: 'tidy', label: t('menu.tidy'), disabled: menuActions.tidyDisabled, run: menuActions.tidy },
    { id: 'delete', label: t('menu.delete'), danger: true, disabled: menuActions.removeDisabledReason !== null, disabledReason: menuActions.removeDisabledReason ?? undefined, separatorBefore: true, run: menuActions.remove },
  ];
  return (
    <>
      <Style css={TOOLBAR_CSS} />
      <div className="an-toolbar" role="toolbar" aria-label={t('toolbar.label')} data-ai-node-toolbar="">
        <div className="an-toolbar-left">
          <span className="an-toolbar-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 20 20"><path d="M10 4.5 4.5 15.5M10 4.5l5.5 11M4.5 15.5h11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /><circle cx="10" cy="4.5" r="2.2" fill="currentColor" /><circle cx="4.5" cy="15.5" r="2.2" fill="currentColor" /><circle cx="15.5" cy="15.5" r="2.2" fill="currentColor" /></svg>
          </span>
          <input
            className="an-toolbar-title"
            aria-label={t('graph.name')}
            title={t('graph.nameTitle')}
            value={name}
            placeholder={t('graph.untitled')}
            disabled={graph === null}
            onChange={(event) => onRename(event.target.value)}
            data-ai-node-graph-name=""
          />
          <button
            ref={chevronRef}
            type="button"
            className="an-btn an-btn--ghost an-btn--icon an-toolbar-chevron"
            aria-label={t('toolbar.library')}
            aria-haspopup="dialog"
            aria-expanded={libraryOpen}
            title={t('toolbar.library')}
            onClick={() => setLibraryOpen((v) => !v)}
            data-ai-node-library-toggle=""
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
        <span className="an-toolbar-spacer" />
        <div className="an-toolbar-right">
          {dirty && graph !== null ? (
            <span className="an-unsaved" role="status" aria-label={t('toolbar.unsaved')} data-ai-node-unsaved="">
              <span className="an-unsaved-dot" aria-hidden="true" />{t('toolbar.unsaved')}
            </span>
          ) : null}
          {onWechat === undefined ? null : (
            <button
              type="button"
              className="an-btn an-btn--ghost an-btn--icon an-toolbar-wechat"
              aria-label={t('wechat.toolbar')}
              aria-haspopup="dialog"
              title={t('wechat.toolbar')}
              onClick={onWechat}
              data-ai-node-wechat=""
              data-ai-node-wechat-bound={wechatBound ? 'true' : undefined}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><circle cx="5.5" cy="7" r="0.9" fill="currentColor" /><circle cx="8" cy="7" r="0.9" fill="currentColor" /><circle cx="10.5" cy="7" r="0.9" fill="currentColor" /></svg>
              {wechatBound ? <span className="an-toolbar-wechat-dot" aria-hidden="true" /> : null}
            </button>
          )}
          {onQueues === undefined ? null : (
            <button
              type="button"
              className="an-btn an-btn--ghost an-btn--icon an-toolbar-queue"
              aria-label={t('queue.toolbar')}
              aria-pressed={queuesOpen}
              title={t('queue.toolbarHint')}
              onClick={onQueues}
              data-ai-node-queue-toggle=""
              data-ai-node-queue-open={queuesOpen ? 'true' : undefined}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><circle cx="12.5" cy="12" r="1.6" fill="currentColor" /></svg>
              {queueBusy ? <span className="an-toolbar-queue-dot" aria-hidden="true" /> : null}
            </button>
          )}
          <button type="button" className="an-btn an-toolbar-save" disabled={!dirty || graph === null || saving} onClick={onSave} title={t('save.label')} data-ai-node-save="">
            <span className="an-toolbar-label">{saving ? t('picker.loading') : t('save.label')}</span>
          </button>
          <button
            type="button"
            className="an-btn an-btn--primary an-btn--lg an-toolbar-run"
            disabled={runDisabledReason !== null || starting}
            aria-disabled={runDisabledReason !== null || starting || undefined}
            title={runDisabledReason ?? runLabel}
            onClick={onRun}
            data-run-state={runState}
            data-ai-node-run=""
          >
            {starting || runState === 'running' ? <span className="an-btn__spinner" aria-hidden="true" /> : (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2l7 4-7 4z" fill="currentColor" /></svg>
            )}
            <span>{starting ? t('run.starting') : runState === 'running' ? t('toolbar.running') : runLabel}</span>
          </button>
          <button
            ref={moreRef}
            type="button"
            className="an-btn an-btn--ghost an-btn--icon an-toolbar-more"
            aria-label={t('toolbar.more')}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            title={t('toolbar.more')}
            onClick={() => setMoreOpen((v) => !v)}
            data-ai-node-more=""
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.4" fill="currentColor" /><circle cx="8" cy="8" r="1.4" fill="currentColor" /><circle cx="13" cy="8" r="1.4" fill="currentColor" /></svg>
          </button>
        </div>
      </div>
      <LibraryMenu
        summaries={summaries}
        graph={graph}
        openingId={openingId}
        loading={loading}
        dirty={dirty}
        error={error}
        open={libraryOpen}
        anchorRef={chevronRef}
        onOpen={onOpen}
        onCreate={onNew}
        onImport={menuActions.importJson}
        onRetry={onRetry}
        onClose={closeLibrary}
        t={t}
      />
      <Popover anchorRef={moreRef} open={moreOpen} onClose={closeMore} label={t('toolbar.more')} className="an-more" data={{ 'ai-node-more-menu': moreOpen ? 'open' : undefined }}>
        <Menu items={items} onClose={closeMore} />
      </Popover>
    </>
  );
}

const TOOLBAR_CSS = `
.an-toolbar { display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.an-toolbar-left, .an-toolbar-right { display: flex; align-items: center; gap: 4px; min-width: 0; }
.an-toolbar-spacer { flex: 1 1 auto; }
.an-toolbar-mark { display: inline-flex; flex: none; width: 28px; height: 28px; align-items: center; justify-content: center; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
/* The title is a "document title": borderless until hovered, brand border + ring on focus. */
.an-toolbar-title { flex: 0 1 230px; min-width: 130px; height: 32px; padding: 0 8px; border: 1px solid transparent; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-strong-14); line-height: 22px; overflow: hidden; text-overflow: ellipsis; }
.an-toolbar-title:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
.an-toolbar-title:focus { border-color: var(--dsw-alias-brand-primary); outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.an-toolbar-title:disabled { color: var(--dsw-alias-label-tertiary); }
.an-toolbar-chevron { color: var(--dsw-alias-label-secondary); }
.an-toolbar-chevron[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-active); }
.an-toolbar-more[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-active); }
/* WeChat remote (S9-1): a chat bubble; a small success dot marks a bound channel. */
.an-toolbar-wechat { position: relative; }
.an-toolbar-wechat-dot { position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); }
.an-toolbar-queue { position: relative; }
.an-toolbar-queue-dot { position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); }
.an-toolbar-run { min-width: 96px; }
.an-toolbar-run[aria-disabled="true"] { cursor: default; }
/* Unsaved chip next to Save (design §4.2): warn-tertiary background, label-primary text for contrast. */
.an-unsaved { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxxs-11); white-space: nowrap; }
.an-unsaved-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); }
.an-toolbar-label { white-space: nowrap; }
/* Narrow (< 900, design §4.2 / §6.2): Save loses its text; title shrinks. New lives in the library popover. */
@media (max-width: 900px) {
  .an-toolbar-save .an-toolbar-label { display: none; }
  .an-toolbar-save { width: 32px; padding: 0; }
  .an-toolbar-title { flex-basis: 160px; }
}
`;
