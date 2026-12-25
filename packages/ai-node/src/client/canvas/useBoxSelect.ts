/**
 * useBoxSelect — the marquee drawn from a blank press (docs/04 §5.5): two canvas-local screen
 * points, or null while idle. The canvas decides what the finished rectangle selects
 * (`edits.nodesInRect`); this hook only tracks the gesture.
 */
import * as React from 'react';

import type { Pt } from './geometry.ts';

export interface Box {
  a: Pt;
  b: Pt;
}

export interface BoxSelectApi {
  readonly box: Box | null;
  readonly active: boolean;
  begin(p: Pt): void;
  moveTo(p: Pt): void;
  /** Finish and hand back the rectangle (null when none was being drawn). */
  end(): Box | null;
}

export function useBoxSelect(): BoxSelectApi {
  const [box, setBox] = React.useState<Box | null>(null);
  const boxRef = React.useRef<Box | null>(null);

  /** Press on blank canvas: remember the anchor without publishing yet — a click that never moves is not a marquee. */
  const begin = React.useCallback((p: Pt): void => {
    boxRef.current = { a: p, b: p };
  }, []);
  /** First move past the threshold publishes the rectangle; later moves extend it. No-op while idle. */
  const moveTo = React.useCallback((p: Pt): void => {
    const current = boxRef.current;
    if (current === null) return;
    const next = { a: current.a, b: p };
    boxRef.current = next;
    setBox(next);
  }, []);
  const end = React.useCallback((): Box | null => {
    const current = boxRef.current;
    boxRef.current = null;
    setBox(null);
    return current;
  }, []);

  return { box, active: box !== null, begin, moveTo, end };
}
