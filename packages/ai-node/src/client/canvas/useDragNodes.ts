/**
 * useDragNodes — moving the selected nodes (docs/04 §5.3). The pressed node is the primary; the
 * canvas tells the hook where the primary should be (`toWorld(pointer) + offset`) and the hook
 * forwards that to the owner, coalesced to one update per animation frame so 1000 Hz mice do not
 * render 1000 times a second. `end()` flushes the last position synchronously so the drop lands
 * exactly where the pointer is.
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/types.ts';
import type { Pt } from './geometry.ts';

export interface DragNodesApi {
  readonly dragging: boolean;
  readonly primaryId: NodeId | null;
  begin(primaryId: NodeId): void;
  /** World position the primary node should take (already offset by where it was grabbed). */
  moveTo(desiredPrimaryPos: Pt): void;
  /** Flush and stop; returns the primary id for the caller's bookkeeping, or null when not dragging. */
  end(): NodeId | null;
}

export function useDragNodes(onMove: (primaryId: NodeId, desired: Pt) => void): DragNodesApi {
  const [primaryId, setPrimaryId] = React.useState<NodeId | null>(null);
  const primaryRef = React.useRef<NodeId | null>(null);
  const latest = React.useRef<Pt | null>(null);
  const frame = React.useRef<number | null>(null);
  const onMoveRef = React.useRef(onMove);
  onMoveRef.current = onMove;

  const flush = React.useCallback((): void => {
    frame.current = null;
    const desired = latest.current;
    const id = primaryRef.current;
    if (desired === null || id === null) return;
    latest.current = null;
    onMoveRef.current(id, desired);
  }, []);

  React.useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const begin = React.useCallback((id: NodeId): void => {
    primaryRef.current = id;
    latest.current = null;
    setPrimaryId(id);
  }, []);
  const moveTo = React.useCallback((desired: Pt): void => {
    if (primaryRef.current === null) return;
    latest.current = desired;
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  }, [flush]);
  const end = React.useCallback((): NodeId | null => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      flush();
    }
    const id = primaryRef.current;
    primaryRef.current = null;
    latest.current = null;
    setPrimaryId(null);
    return id;
  }, [flush]);

  return { dragging: primaryId !== null, primaryId, begin, moveTo, end };
}
