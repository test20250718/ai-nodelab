/**
 * EdgeLayer — every edge as an SVG cubic bezier (`edgePath`, the same curve the hit test samples).
 * Sits under the cards and never takes pointer events; selection is computed by `hitEdge` in the
 * canvas. Stroke widths are screen px (reference), independent of zoom.
 *
 * LinkPreviewLayer — the live preview of a wire being pulled (straight line from the output socket
 * to the pointer, 4 px dot at its origin). Rendered ABOVE the cards, as the reference paints it
 * after the cards (main.rs:9856), so the origin dot is not hidden by its own socket.
 */
import * as React from 'react';

import type { EdgeId, Graph, GraphNode, NodeId } from '../../../../graph-model/src/types.ts';
import { ORIGIN_ZERO, borderAnchor, edgeAnchors, edgePath, nodeRect, outputPortPos, type Camera, type EdgeEnd, type Pt } from './geometry.ts';
import { CanvasSvg } from './CanvasSvg.tsx';
import { Style } from '../ui/index.ts';
import { edgeRunClass } from '../run/runLive.ts';

export const EDGE_CSS = `
.an-edge { fill: none; stroke: var(--dsw-alias-brand-primary); stroke-width: 1.6; stroke-linecap: round; }
.an-edge-halo { fill: none; stroke: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); stroke-width: 5; stroke-linecap: round; }
.an-edge--selected { stroke-width: 2.4; }
.an-edge--done { stroke: var(--dsw-alias-state-success-primary); }
.an-edge--flow { stroke-dasharray: 6 6; animation: an-dash 0.8s linear infinite; }
@keyframes an-dash { to { stroke-dashoffset: -12; } }
@media (prefers-reduced-motion: reduce) { .an-edge--flow { animation: none; } }
.an-link-preview { stroke: var(--dsw-alias-brand-primary); stroke-width: 1.6; stroke-linecap: round; }
.an-link-origin { fill: var(--dsw-alias-brand-primary); }
/* Wire attachment handles (S8-1): small dots at both ends, larger when the wire is selected or dragged. */
.an-edge-handle { fill: var(--dsw-alias-bg-layer-1); stroke: var(--dsw-alias-border-l2); stroke-width: 1.4; cursor: grab; }
.an-edge-handle--drag { fill: var(--dsw-alias-brand-primary); stroke: var(--dsw-alias-brand-primary); cursor: grabbing; }
`;

/** The wire being pulled: its source node's output socket and the pointer (canvas-local px). */
export interface LinkPreview {
  from: NodeId;
  pointer: Pt | null;
}

function nodeIndex(nodes: readonly GraphNode[] | undefined): Map<string, GraphNode> {
  const map = new Map<string, GraphNode>();
  for (const node of nodes ?? []) map.set(node.id, node);
  return map;
}

export interface EdgeLayerProps {
  graph: Graph | null;
  pan: Pt;
  zoom: number;
  selectedEdge: EdgeId | null;
  /** Node run states of the attached run: an edge flows while its source is `done` and its target `running`. */
  runNodes?: Readonly<Record<string, { status: string }>>;
  /** The wire end being dragged (S8-1): its handles draw highlighted, the wire follows the pointer live. */
  dragging?: { edgeId: EdgeId; end: EdgeEnd; pointer: Pt | null } | null;
}

export { edgeRunClass } from '../run/runLive.ts';

export function EdgeLayer({ graph, pan, zoom, selectedEdge, runNodes, dragging = null }: EdgeLayerProps): React.ReactElement {
  const cam: Camera = { pan, zoom };
  const nodes = graph?.nodes;
  const byId = React.useMemo(() => nodeIndex(nodes), [nodes]);
  return (
    <>
      <Style css={EDGE_CSS} />
      <CanvasSvg>
        {graph?.edges.map((edge) => {
          const from = byId.get(edge.from);
          const to = byId.get(edge.to);
          if (from === undefined || to === undefined) return null;
          const anchors = edgeAnchors(edge, from, to, cam, ORIGIN_ZERO);
          // While an end is dragged the wire previews its new attachment at the pointer (S8-1).
          const live = dragging !== null && dragging.edgeId === edge.id && dragging.pointer !== null
            ? dragging.end === 'from' ? { a: dragging.pointer, aSide: anchors.aSide, b: anchors.b, bSide: anchors.bSide } : { a: anchors.a, aSide: anchors.aSide, b: dragging.pointer, bSide: anchors.bSide }
            : anchors;
          const d = edgePath(live.a, live.b, live.aSide, live.bSide);
          const selected = edge.id === selectedEdge;
          const runClass = edgeRunClass(edge.from, edge.to, runNodes);
          const className = ['an-edge', selected ? 'an-edge--selected' : '', runClass === '' ? '' : `an-edge--${runClass}`].filter(Boolean).join(' ');
          const isDragged = dragging !== null && dragging.edgeId === edge.id;
          return (
            <g key={edge.id} data-ai-node-edge={edge.id} data-ai-node-edge-run={runClass === '' ? undefined : runClass}>
              {selected ? <path className="an-edge-halo" d={d} /> : null}
              <path className={className} d={d} />
              {/* Attachment handles (S8-1): grab and drag to re-attach this end to another card border. */}
              <circle className={isDragged ? 'an-edge-handle an-edge-handle--drag' : 'an-edge-handle'} cx={live.a.x} cy={live.a.y} r={selected || isDragged ? 5 : 3.5} data-ai-node-edge-handle={`${edge.id}:from`} />
              <circle className={isDragged ? 'an-edge-handle an-edge-handle--drag' : 'an-edge-handle'} cx={live.b.x} cy={live.b.y} r={selected || isDragged ? 5 : 3.5} data-ai-node-edge-handle={`${edge.id}:to`} />
            </g>
          );
        })}
      </CanvasSvg>
    </>
  );
}

export interface LinkPreviewLayerProps {
  graph: Graph | null;
  pan: Pt;
  zoom: number;
  link: LinkPreview | null;
}

export function LinkPreviewLayer({ graph, pan, zoom, link }: LinkPreviewLayerProps): React.ReactElement | null {
  if (link === null || link.pointer === null) return null;
  const source = nodeIndex(graph?.nodes).get(link.from);
  if (source === undefined) return null;
  const cam: Camera = { pan, zoom };
  // The preview leaves the card border towards the pointer (as the finished wire will) and keeps
  // the socket dot at the handle so the gesture reads as "pulled from here".
  const anchor = borderAnchor(nodeRect(source, cam, ORIGIN_ZERO), link.pointer);
  const handle = outputPortPos(source, cam, ORIGIN_ZERO);
  return (
    <>
      <Style css={EDGE_CSS} />
      <CanvasSvg>
        <g data-ai-node-link="preview" aria-hidden="true">
          <path className="an-link-preview" d={edgePath(anchor.pt, link.pointer, anchor.side, 'left')} />
          <circle className="an-link-origin" cx={handle.x} cy={handle.y} r={4} />
        </g>
      </CanvasSvg>
    </>
  );
}
