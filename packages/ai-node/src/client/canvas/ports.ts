/**
 * ports.ts — socket hit-testing in canvas-local screen px (origin 0), the one place outside
 * `geometry.ts` that knows which socket kinds exist and how a hit is reported.
 */
import type { GraphNode, NodeId } from '../../../../graph-model/src/types.ts';
import { ORIGIN_ZERO, hitPort, type Camera, type Pt, type PortKind } from './geometry.ts';

export interface PortRef {
  nodeId: NodeId;
  kind: PortKind;
}

/** Socket of `kind` within the hit radius of canvas-local point `p`, top-most node first; null when none. */
export function portAt(nodes: readonly GraphNode[], p: Pt, cam: Camera, kind: PortKind): PortRef | null {
  const hit = hitPort(nodes, p, cam, ORIGIN_ZERO, kind);
  return hit === null ? null : { nodeId: hit.nodeId, kind };
}
