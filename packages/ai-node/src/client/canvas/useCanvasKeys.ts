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
}

/** Text entry and other editable controls keep their own keys. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
}

export function useCanvasKeys({ selection, gestureActive, allNodeIds, onDeleteSelection, onClearSelection, onSelectAll }: CanvasKeysOptions): (event: React.KeyboardEvent<HTMLDivElement>) => void {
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
    }
  };
}
