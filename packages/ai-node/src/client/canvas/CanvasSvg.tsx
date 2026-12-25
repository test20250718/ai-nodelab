/**
 * CanvasSvg — the SVG layer under the cards, in canvas-local px (no viewBox: one user unit is one
 * screen px), so edge paths from `edgePath(outputPortPos(a), inputPortPos(b))` drop in unchanged.
 * S3-3 draws the edges here; this card only provides the container. Never receives pointer events.
 */
import * as React from 'react';

import { Style } from '../ui/index.ts';

export const SVG_CSS = `
.an-canvas-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
`;

export interface CanvasSvgProps {
  children?: React.ReactNode;
}

export function CanvasSvg({ children }: CanvasSvgProps): React.ReactElement {
  return (
    <>
      <Style css={SVG_CSS} />
      <svg className="an-canvas-svg" data-ai-node-edges="" aria-hidden="true">
        {children}
      </svg>
    </>
  );
}
