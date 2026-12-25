/**
 * usePendingNode — the "pick a type in the palette, then click the canvas to place it" state
 * (docs/01 §4.3, docs/04 §5.1): which op is pending and where the pointer is (canvas-local screen
 * px, null outside the canvas). The ghost card and the real placement both anchor the pointer at
 * the card centre through `placeNodeWorld`, so the card does not jump when it lands.
 */
import * as React from 'react';

import type { GraphNode, NodeOp } from '../../../../graph-model/src/types.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';
import type { Pt } from './geometry.ts';

/** Node id of the pre-placement preview; never stored in a graph. */
export const GHOST_ID = '__ai-node-ghost__';

/** A throw-away node with catalog defaults for the op, for drawing the ghost and counting its rows. */
export function ghostNode(op: NodeOp, pos: Pt): GraphNode {
  const spec = specOf(op);
  // The one controlled cast, same as graph-model's `addNode`: `defaultArgs()` is typed per op.
  return { id: GHOST_ID, op, pos: [pos.x, pos.y], title: spec.label, args: spec.defaultArgs() } as GraphNode;
}

export interface PendingNodeApi {
  /** Op awaiting placement, or null when idle. */
  readonly op: NodeOp | null;
  /** Pointer position in canvas-local screen px while pending; null before the first move or once the pointer left. */
  readonly hover: Pt | null;
  readonly active: boolean;
  begin(op: NodeOp): void;
  cancel(): void;
  /** Pointer moved over the canvas (`screen`), or left it (`null`). No-op while idle. */
  moveTo(screen: Pt | null): void;
}

export function usePendingNode(): PendingNodeApi {
  const [op, setOp] = React.useState<NodeOp | null>(null);
  const [hover, setHover] = React.useState<Pt | null>(null);
  // Mirror of `op !== null` readable inside the per-move callback without re-creating it.
  const activeRef = React.useRef(false);

  const begin = React.useCallback((next: NodeOp): void => {
    activeRef.current = true;
    setOp(next);
    setHover(null);
  }, []);
  const cancel = React.useCallback((): void => {
    activeRef.current = false;
    setOp(null);
    setHover(null);
  }, []);
  const moveTo = React.useCallback((screen: Pt | null): void => {
    if (activeRef.current) setHover(screen);
  }, []);

  return { op, hover, active: op !== null, begin, cancel, moveTo };
}
