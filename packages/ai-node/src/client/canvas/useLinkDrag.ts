/**
 * useLinkDrag — the "pull a wire" gesture (docs/04 §5.2–§5.4): which node's output socket the wire
 * starts from, where the pointer is (canvas-local screen px), and the edge that was unplugged
 * from an input socket so it can be plugged back when the gesture ends nowhere valid.
 *
 * The gesture itself is resolved by the owner through `edits.resolveLink`; this hook only tracks it.
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/types.ts';
import type { PickedUpEdge } from '../view/edits.ts';
import type { Pt } from './geometry.ts';

export interface LinkDrag {
  from: NodeId;
  /** Pointer position in canvas-local screen px; null until the first move. */
  pointer: Pt | null;
  /** Edge unplugged from an input socket at the start of this gesture, to restore on a blank/refused release. */
  pickup: PickedUpEdge | null;
}

export interface LinkDragApi {
  readonly link: LinkDrag | null;
  readonly active: boolean;
  /** Source node of the wire being pulled, or null when idle. */
  readonly from: NodeId | null;
  /** Pointer position while pulling (canvas-local px), or null. */
  readonly pointer: Pt | null;
  start(from: NodeId, pickup?: PickedUpEdge): void;
  moveTo(screen: Pt): void;
  /** End the gesture and hand it back (with its last pointer position) for the caller to resolve. */
  finish(): LinkDrag | null;
}

export function useLinkDrag(): LinkDragApi {
  const [link, setLink] = React.useState<LinkDrag | null>(null);
  // Mirror readable from event handlers without re-creating them per move.
  const linkRef = React.useRef<LinkDrag | null>(null);

  const start = React.useCallback((from: NodeId, pickup: PickedUpEdge | null = null): void => {
    const next: LinkDrag = { from, pointer: null, pickup };
    linkRef.current = next;
    setLink(next);
  }, []);
  const moveTo = React.useCallback((screen: Pt): void => {
    const current = linkRef.current;
    if (current === null) return;
    const next = { ...current, pointer: screen };
    linkRef.current = next;
    setLink(next);
  }, []);
  const finish = React.useCallback((): LinkDrag | null => {
    const current = linkRef.current;
    linkRef.current = null;
    setLink(null);
    return current;
  }, []);

  return {
    link,
    active: link !== null,
    from: link?.from ?? null,
    pointer: link?.pointer ?? null,
    start,
    moveTo,
    finish,
  };
}
