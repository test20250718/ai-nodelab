/**
 * NodeCard — one node drawn as an absolutely positioned card at `nodeRect()` (docs/04 §6):
 * 3 px group colour bar · 15 px icon · 11.5 px title · 9.5 px summary rows · sockets r5 on the
 * edges. Metrics are card pixels scaled by the `--z` custom property, so the DOM keeps real
 * layout at every zoom and the sockets land exactly on the geometry the hit tests use.
 *
 * Border: selected → 2 px accent; a required input left unconnected → warning; else 1 px.
 * S4-2 adds the run-state border and status dot on top.
 */
import * as React from 'react';

import type { GraphNode, NodeGroup, NodeId } from '../../../../graph-model/src/types.ts';
import { specOf, type SummaryRow } from '../../../../graph-model/src/catalog.ts';
import { ORIGIN_ZERO, hasInputPort, hasOutputPort, nodeRect, type Pt } from './geometry.ts';
import { NodeIcon } from './icons.tsx';
import type { CardBadge, CardRunState } from '../run/runLive.ts';
import type { Translate } from '../locale.ts';

/**
 * Group → token. The theme has no semantic category colours, so the four nearest state/brand
 * tokens stand in (card instruction): source = success, ai = brand accent, result = warn, aux = idle.
 */
export const GROUP_VAR: Record<NodeGroup, string> = {
  source: 'var(--dsw-alias-state-success-primary)',
  ai: 'var(--dsw-alias-brand-primary)',
  result: 'var(--dsw-alias-state-warn-primary)',
  aux: 'var(--dsw-alias-state-idle-primary)',
};

export const CARD_CSS = `
.an-card {
  --z: 1;
  --bw: 1;
  --an-group: var(--dsw-alias-state-idle-primary);
  position: absolute;
  box-sizing: border-box;
  border: calc(var(--bw) * 1px * var(--z)) solid var(--dsw-alias-border-l2);
  border-radius: calc(var(--dsw-radius-xs) * var(--z));
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.an-card--selected { --bw: 2; border-color: var(--dsw-alias-brand-primary); }
.an-card--primary { box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
.an-card--warn { border-color: var(--dsw-alias-state-warn-primary); }
.an-card--selected.an-card--warn { border-color: var(--dsw-alias-brand-primary); }
.an-card--ghost { opacity: 0.65; pointer-events: none; }
/* Absolutely positioned children and margins are measured from the padding box; pull the bar,
   head and rows back by the border width so their offsets match the reference's card metrics
   (bar flush with the edge, icon at x=9, title at x=29, rows at x=10) and do not shift when
   the border grows on selection. No overflow:hidden — it would clip the sockets. */
.an-card-bar {
  --pull: calc(var(--bw) * -1px * var(--z));
  position: absolute;
  top: var(--pull);
  bottom: var(--pull);
  left: var(--pull);
  width: calc(3px * var(--z));
  border-radius: calc(var(--dsw-radius-xs) * var(--z)) 0 0 calc(var(--dsw-radius-xs) * var(--z));
  background: var(--an-group);
}
.an-card-head {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: calc(5px * var(--z));
  height: calc(24px * var(--z));
  margin: calc(var(--bw) * -1px * var(--z)) 0 0 calc(var(--bw) * -1px * var(--z));
  padding: 0 calc(8px * var(--z)) 0 calc(9px * var(--z));
}
.an-card-icon { flex: none; width: calc(15px * var(--z)); height: calc(15px * var(--z)); color: var(--dsw-alias-label-secondary); }
.an-card-icon svg { display: block; width: 100%; height: 100%; }
.an-card-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: calc(12px * var(--z));
  line-height: calc(16px * var(--z));
  font-weight: 500;
}
.an-card--group-ai .an-card-title { color: var(--an-group); }
.an-card-rows {
  box-sizing: border-box;
  margin-left: calc(var(--bw) * -1px * var(--z));
  padding: calc(4px * var(--z)) calc(8px * var(--z)) calc(8px * var(--z)) calc(10px * var(--z));
}
.an-card-row {
  height: calc(15px * var(--z));
  line-height: calc(15px * var(--z));
  font-size: calc(11px * var(--z));
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Sockets: a circle of outer radius 5.7 (r5 + half of the 1.4 stroke, like the reference's
   centred stroke), centred exactly on the card's border-box edge — hence the border-width
   compensation, since absolutely positioned children are placed against the padding box. */
.an-card-port {
  --half: calc(5.7px * var(--z));
  position: absolute;
  top: calc(20px * var(--z) - var(--half) - var(--bw) * 1px * var(--z));
  width: calc(var(--half) * 2);
  height: calc(var(--half) * 2);
  box-sizing: border-box;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1);
  border: calc(1.4px * var(--z)) solid var(--dsw-alias-border-l2);
}
.an-card-port-in { left: calc(var(--half) * -1 - var(--bw) * 1px * var(--z)); }
.an-card-port-out { right: calc(var(--half) * -1 - var(--bw) * 1px * var(--z)); }
.an-card--selected .an-card-port { border-color: var(--dsw-alias-brand-primary); }
.an-card--warn .an-card-port { border-color: var(--dsw-alias-state-warn-primary); }
.an-card--selected.an-card--warn .an-card-port { border-color: var(--dsw-alias-brand-primary); }
/* Input socket under a pulled wire: accent when the drop would connect, error when it would be
   refused. Compound selectors so they outrank the selected/warn border colours (0,2,0). */
.an-card .an-card-port--ok { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.an-card .an-card-port--bad { background: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }

/* Run state (docs/01 §4.2): border + status dot + badge; the selected ring still wins on width. */
.an-card--run-pending { border-color: var(--dsw-alias-border-l2); }
.an-card--run-running { border-color: var(--dsw-alias-brand-primary); }
.an-card--run-done { border-color: var(--dsw-alias-state-success-primary); }
.an-card--run-escalated { border-color: var(--dsw-alias-state-warn-primary); }
.an-card--run-waiting { border-color: var(--dsw-alias-state-warn-primary); --bw: 2; }
.an-card--run-paused { border-color: var(--dsw-alias-state-idle-primary); }
.an-card--run-failed { border-color: var(--dsw-alias-state-error-primary); }
.an-card--run-skipped { border-color: var(--dsw-alias-border-l1); opacity: 0.7; }
.an-card--run-selected { --bw: 2; border-color: var(--dsw-alias-brand-primary); }
.an-card--flash { animation: an-flash 0.3s ease-out; }
@keyframes an-flash { 0% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); } 100% { box-shadow: 0 0 0 3px transparent; } }
.an-card:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.an-card-dot {
  position: absolute;
  top: calc((24px - var(--bw) * 1px) * var(--z));
  right: calc(8px * var(--z));
  width: calc(7px * var(--z));
  height: calc(7px * var(--z));
  margin-top: calc(-3.5px * var(--z));
  box-sizing: border-box;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-state-idle-primary);
}
.an-card--run-running .an-card-dot { background: transparent; border: calc(1.5px * var(--z)) solid var(--dsw-alias-brand-primary); border-top-color: transparent; animation: an-spin 0.9s linear infinite; }
.an-card--run-done .an-card-dot { background: var(--dsw-alias-state-success-primary); }
.an-card--run-escalated .an-card-dot,
.an-card--run-waiting .an-card-dot { background: var(--dsw-alias-state-warn-primary); }
.an-card--run-waiting .an-card-dot { animation: an-pulse 1.1s ease-in-out infinite; }
.an-card--run-failed .an-card-dot { background: var(--dsw-alias-state-error-primary); }
.an-card--run-paused .an-card-dot { background: var(--dsw-alias-state-idle-primary); }
@keyframes an-spin { to { transform: rotate(360deg); } }
@keyframes an-pulse { 50% { opacity: 0.35; } }
.an-card-badge {
  position: absolute;
  top: calc(-9px * var(--z));
  right: calc(8px * var(--z));
  height: calc(18px * var(--z));
  display: inline-flex;
  align-items: center;
  padding: 0 calc(6px * var(--z));
  border: 0;
  border-radius: calc(var(--dsw-radius-xs) * var(--z));
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: calc(11px * var(--z));
  line-height: calc(14px * var(--z));
  font-weight: 500;
  white-space: nowrap;
}
/* Waiting / paused are the ONLY text signals: warn-tertiary background + label-primary text for contrast. */
.an-card-badge--escalated,
.an-card-badge--waiting { background: var(--dsw-alias-state-warn-tertiary); }
.an-card-badge--escalated { color: var(--dsw-alias-state-warn-primary); }
/* The 「待决策」badge is a button (2026-12-27): clickable, focusable, breathing until opened. Its hit
   area grows to 26px through a transparent ::before so the visible 18px stays. */
.an-card-badge--button {
  position: absolute;
  cursor: pointer;
  animation: an-badge-breathe 1.6s ease-in-out infinite;
}
.an-card-badge--button::before { content: ''; position: absolute; inset: -4px -6px; }
.an-card-badge--button:hover, .an-card-badge--button:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.an-card-badge--button:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
@keyframes an-badge-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
@media (prefers-reduced-motion: reduce) { .an-card-badge--button { animation: none; } }
.an-card-badge--failed { color: var(--dsw-alias-state-error-primary); }
.an-card-badge--paused,
.an-card-badge--skipped { color: var(--dsw-alias-label-secondary); }
@media (prefers-reduced-motion: reduce) {
  .an-card--run-running .an-card-dot,
  .an-card--run-waiting .an-card-dot { animation: none; }
  .an-card--run-running .an-card-dot { border-top-color: var(--dsw-alias-brand-primary); }
}
`;

export interface NodeCardProps {
  node: GraphNode;
  /** Camera pan (canvas-local) and zoom; the card derives its own rect so `React.memo` can skip it. */
  pan: Pt;
  zoom: number;
  selected: boolean;
  /** The primary selected node (shown in the property panel): an extra inner ring. */
  primary?: boolean;
  /** Number of incoming edges, for the `output` summary row and the required-input warning. */
  upstreamCount: number;
  /** Pre-placement preview: translucent and non-interactive. */
  ghost?: boolean;
  /** Input socket highlight while a pulled wire hovers it (`ok` = the drop connects, `bad` = refused). */
  hot?: 'ok' | 'bad';
  /** Localised op name: shown while the node still carries the catalog's default title. */
  opLabel?: string;
  /** Run state of this node while a run is attached (docs/01 §4.2); absent in design time. */
  run?: { state: CardRunState; badge: CardBadge | null; badgeLabel: string; rows: string[] };
  /** Brief highlight after its conversation was opened in the sidebar (S4-3). */
  flash?: boolean;
  /** Locale seat: the card's summary placeholders go through it (S7-1). */
  t: Translate;
  /** Keyboard reach (S7-1 review): roving tabindex — one card is in the Tab order at a time. */
  tabIndex?: 0 | -1;
  /** `aria-selected` for the canvas listbox semantics. */
  ariaSelected?: boolean;
  /** The 「待决策」badge was pressed: open this node's decision dialog. */
  onOpenDecision?(nodeId: NodeId): void;
}

/** One card summary row as display text: literal text as-is, placeholders through the locale (S7-1). */
export function summaryText(row: SummaryRow, t: Translate): string {
  if ('text' in row) return row.text;
  switch (row.key) {
    case 'unsetRole': return t('card.unsetRole');
    case 'unsetTask': return t('card.unsetTask');
    case 'inheritModel': return t('card.inheritModel');
    case 'unfilled': return t('card.unfilled');
    case 'emptyNote': return t('card.emptyNote');
    case 'noUpstream': return t('card.noUpstream');
    case 'outputCount': return t('card.outputCount', { count: row.count ?? 0 });
  }
}

export const NodeCard = React.memo(function NodeCard({ node, pan, zoom, selected, primary = false, upstreamCount, ghost = false, hot, opLabel, run, flash = false, t, tabIndex, ariaSelected, onOpenDecision }: NodeCardProps): React.ReactElement {
  const spec = specOf(node.op);
  const catalogRows = spec.summarize(node, upstreamCount).map((row) => summaryText(row, t));
  // While running, the summary shows live facts instead of the design-time summary (docs/01 §4.2).
  const rows = run !== undefined && run.state === 'running' && run.rows.length > 0 ? run.rows : catalogRows;
  const rect = nodeRect(node, { pan, zoom }, ORIGIN_ZERO, rows.length);
  const runState = run?.state ?? null;
  // The "required input unconnected" warning yields to the run state border once a run is attached.
  const warn = spec.minInputs > upstreamCount && runState === null;
  // A node keeps the catalog label as its data title until the user renames it; show that one localized.
  const customTitle = node.title.trim();
  const title = customTitle === '' || customTitle === spec.label ? opLabel ?? spec.label : customTitle;
  const className = [
    'an-card',
    `an-card--op-${node.op}`,
    `an-card--group-${spec.group}`,
    selected ? 'an-card--selected' : '',
    selected && primary ? 'an-card--primary' : '',
    warn && !selected ? 'an-card--warn' : '',
    ghost ? 'an-card--ghost' : '',
    runState === null ? '' : `an-card--run-${runState}`,
    runState !== null && selected ? 'an-card--run-selected' : '',
    flash ? 'an-card--flash' : '',
  ].filter(Boolean).join(' ');
  const style = {
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    '--z': zoom,
    '--an-group': GROUP_VAR[spec.group],
  } as React.CSSProperties;
  // CARD_CSS is rendered once by the canvas (`<Style css={CARD_CSS}/>`), not per card.
  return (
    <div
      className={className}
      style={style}
      data-ai-node-card={ghost ? 'ghost' : node.id}
      data-ai-node-op={node.op}
      data-ai-node-run={runState ?? undefined}
      aria-hidden={ghost ? true : undefined}
      role={ghost ? undefined : 'option'}
      aria-selected={ghost ? undefined : (ariaSelected ?? selected)}
      aria-label={ghost ? undefined : `${title}${runState !== null ? ` · ${run?.badgeLabel ?? runState}` : ''}`}
      tabIndex={ghost ? undefined : tabIndex}
    >
      <span className="an-card-bar" />
      <div className="an-card-head">
        <span className="an-card-icon">
          <NodeIcon op={node.op} />
        </span>
        <span className="an-card-title">{title}</span>
      </div>
      <div className="an-card-rows">
        {rows.map((row, index) => (
          <div key={index} className="an-card-row">{row}</div>
        ))}
      </div>
      {hasInputPort(node) ? (
        <span className={hot === undefined ? 'an-card-port an-card-port-in' : `an-card-port an-card-port-in an-card-port--${hot}`} data-ai-node-port="in" />
      ) : null}
      {hasOutputPort(node) ? <span className="an-card-port an-card-port-out" data-ai-node-port="out" /> : null}
      {runState === null ? null : <span className="an-card-dot" aria-hidden="true" />}
      {run?.badge === null || run?.badge === undefined ? null : run.badge.kind === 'waiting' ? (
        // 「待决策」is a button (2026-12-27 user request): the graph-level dialog no longer pops up on
        // its own; the badge on the card is how the user opens it for this node.
        <button
          type="button"
          className="an-card-badge an-card-badge--waiting an-card-badge--button"
          data-ai-node-badge="waiting"
          data-ai-node-open-decision={node.id}
          aria-label={run.badgeLabel}
          title={run.badgeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onOpenDecision?.(node.id);
          }}
        >
          <span aria-hidden="true">💬</span> {run.badgeLabel}
        </button>
      ) : (
        <span className={`an-card-badge an-card-badge--${run.badge.kind}`} data-ai-node-badge={run.badge.kind}>
          {run.badgeLabel}
        </span>
      )}
    </div>
  );
});
