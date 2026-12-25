/**
 * BoxSelectRect — the marquee rectangle (docs/04 §6: accent_soft fill + 1 px accent stroke),
 * drawn above the cards from two canvas-local screen points.
 */
import * as React from 'react';

import { Style } from '../ui/index.ts';
import type { Box } from './useBoxSelect.ts';

export const MARQUEE_CSS = `
.an-marquee {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent);
  pointer-events: none;
}
`;

export function BoxSelectRect({ box }: { box: Box }): React.ReactElement | null {
  const width = Math.abs(box.b.x - box.a.x);
  const height = Math.abs(box.b.y - box.a.y);
  // A press that has not moved yet is a click, not a marquee: nothing to draw.
  if (width === 0 && height === 0) return null;
  const style: React.CSSProperties = {
    left: Math.min(box.a.x, box.b.x),
    top: Math.min(box.a.y, box.b.y),
    width,
    height,
  };
  return (
    <>
      <Style css={MARQUEE_CSS} />
      <div className="an-marquee" style={style} data-ai-node-marquee="" aria-hidden="true" />
    </>
  );
}
