/**
 * icons.tsx — the four node-type glyphs, 15 × 15 inline SVG drawn with `currentColor`
 * (input: arrow into a box · agent: robot head · output: arrow out of a box · note: sticky note).
 * Artwork only: no host icon package is imported (docs/03 F9).
 */
import * as React from 'react';

import type { NodeOp } from '../../../../graph-model/src/types.ts';

const STROKE = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const GLYPHS: Record<NodeOp, React.ReactNode> = {
  input: (
    <>
      <path d="M1 7.5h7.5" {...STROKE} />
      <path d="M5.5 4.5l3 3-3 3" {...STROKE} />
      <rect x="9.5" y="3.5" width="4" height="8" rx="1" {...STROKE} />
    </>
  ),
  agent: (
    <>
      <rect x="2" y="5.5" width="11" height="7" rx="1.6" {...STROKE} />
      <path d="M7.5 5.5V2.9" {...STROKE} />
      <circle cx="7.5" cy="2" r="0.9" {...STROKE} />
      <circle cx="5.3" cy="9" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="9.7" cy="9" r="0.95" fill="currentColor" stroke="none" />
    </>
  ),
  output: (
    <>
      <rect x="1.5" y="3.5" width="4" height="8" rx="1" {...STROKE} />
      <path d="M6.5 7.5H14" {...STROKE} />
      <path d="M11 4.5l3 3-3 3" {...STROKE} />
    </>
  ),
  note: (
    <>
      <path d="M2.5 2.5h6.5l3.5 3.5v6.5h-10z" {...STROKE} />
      <path d="M9 2.5V6h3.5" {...STROKE} />
    </>
  ),
};

export interface NodeIconProps {
  op: NodeOp;
}

export function NodeIcon({ op }: NodeIconProps): React.ReactElement {
  return (
    <svg viewBox="0 0 15 15" width="15" height="15" aria-hidden="true" focusable="false">
      {GLYPHS[op]}
    </svg>
  );
}
