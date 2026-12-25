/**
 * useCanvasKeys — keyboard handling for the focused canvas (docs/04 §5.6): Delete / Backspace
 * remove the selection, Escape clears it, Ctrl/Cmd+A selects every node. The handler is bound on
 * the canvas element, so a focused text field elsewhere never routes its keys here; the typing
 * guard is kept for the day the handler is delegated. A pending placement or a pulled wire owns
 * Escape first (their own listeners), so the canvas ignores keys while either is active.
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/types.ts';
import type { Selection } from '../view/selection.ts';
import { isEmptySelection } from '../view/selection.ts';

export interface CanvasKeysOptions {
  selection: Selection;
  /** A placement or a wire is in progress: the keyboard stays out of its way. */
  gestureActive: boolean;
  allNodeIds: readonly NodeId[];
  onDeleteSelection(): void;
  onClearSelection(): void;
  onSelectAll(): void;
  /** Move keyboard focus between cards (arrow keys) — roving tabindex (S7-1 review). */
  onMoveFocus?(from: NodeId, delta: -1 | 1): void;
  /** Open the focused/selected node's conversation (Enter on the canvas body). */
  onOpenNode?(nodeId: NodeId): void;
  /** Place the pending op at the viewport centre when Enter is pressed on the canvas body. */
  onPlaceAtCentre?(): void;
}

/** Text entry and other editable controls keep their own keys. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
}

export function useCanvasKeys({ selection, gestureActive, allNodeIds, onDeleteSelection, onClearSelection, onSelectAll, onMoveFocus, onOpenNode, onPlaceAtCentre }: CanvasKeysOptions): (event: React.KeyboardEvent<HTMLDivElement>) => void {
  return (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (gestureActive || isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
    const key = event.key;
    if (key === 'Delete' || key === 'Backspace') {
      if (isEmptySelection(selection)) return;
      event.preventDefault();
      onDeleteSelection();
      return;
    }
    if (key === 'Escape') {
      if (isEmptySelection(selection)) return;
      event.preventDefault();
      onClearSelection();
      return;
    }
    if ((key === 'a' || key === 'A') && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSelectAll();
      return;
    }
    // Roving tabindex between cards: ←/→/↑/↓ (optionally with Shift to extend) move the focus.
    const target = event.target instanceof HTMLElement ? event.target : null;
    const focused = target?.getAttribute('data-ai-node-card') ?? null;
    if (target !== null && focused !== null && !target.hasAttribute('data-ai-node-ghost')) {
      const delta = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
      if (delta !== 0) {
        event.preventDefault();
        const index = allNodeIds.indexOf(focused);
        const next = allNodeIds[index + delta];
        if (next !== undefined) onMoveFocus?.(next, delta);
        return;
      }
      if (key === 'Enter' || key === ' ') {
        event.preventDefault();
        onOpenNode?.(focused);
        return;
      }
    }
    // Enter on the canvas body with a palette op pending: place it at the viewport centre.
    if (key === 'Enter' && focused === null) {
      event.preventDefault();
      onPlaceAtCentre?.();
    }
  };
}
