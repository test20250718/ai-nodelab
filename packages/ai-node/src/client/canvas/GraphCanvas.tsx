/**
 * GraphCanvas — the canvas container: tracks its own size, owns the non-passive wheel listener,
 * and dispatches pointer events in the reference's order (docs/04 §5). One press starts exactly
 * one gesture (`dragRef`), and a leftover gesture is cancelled by the next press.
 *   1. pending placement (S3-2)   7. pan (middle/right) + wheel zoom — first, so they work during any gesture
 *   2. press: output socket → pull a wire · input socket → unplug its edge (or select) ·
 *      node body → select (Shift toggles) + start moving · edge → select · blank → clear + marquee
 *   3. move the selected nodes (S3-4)   4. wire release → connect or plug back (S3-3)
 *   5. marquee release → select what it touched (S3-4)   6. keyboard: Delete / Escape / Ctrl+A
 * Plus double-click on a node → `onNodeOpen` (S4-3 opens the sub-session; until then it just selects).
 *
 * Drawing (cards, SVG edges) positions children in canvas-local px via `nodeRect(node, cam, ORIGIN_ZERO)`;
 * pointer events are converted to canvas-local px once per event, so drawing and hit testing share one geometry.
 */
import * as React from 'react';

import { connect } from '../../../../graph-model/src/graph.ts';
import type { EdgeId, Graph, GraphEdge, GraphNode, NodeId, NodeOp, PortAnchor } from '../../../../graph-model/src/index.ts';
import type { ComponentProps } from 'react';
import type { Run } from '../../shared/run-types.ts';
import { cardBadge, cardRunState, nodeElapsedMs, runningRows, type CardBadge, type ChildLive } from '../run/runLive.ts';
import type { CameraApi } from './useCamera.ts';
import { ORIGIN_ZERO, edgeAnchors, hasInputPort, hitEdge, hitNode, nearestSide, nodeRect, placeNodeWorld, rowCountOf, worldOf, type Camera, type EdgeEnd, type Pt } from './geometry.ts';
import { portAt } from './ports.ts';
import { EdgeLayer, LinkPreviewLayer } from './EdgeLayer.tsx';
import { CARD_CSS, NodeCard } from './NodeCard.tsx';
import { ghostNode, type PendingNodeApi } from './usePendingNode.ts';
import { useDragNodes } from './useDragNodes.ts';
import { useBoxSelect } from './useBoxSelect.ts';
import { useCanvasKeys } from './useCanvasKeys.ts';
import { BoxSelectRect } from './BoxSelectRect.tsx';
import type { SelectionApi } from './useSelection.ts';
import { inputEdgeTo, nodesInRect, type LinkAttempt, type PickedUpEdge } from '../view/edits.ts';
import { Style } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { isSelected, pressNode, selectNode as selectSingleNode } from '../view/selection.ts';

export const CANVAS_CSS = `
.an-canvas {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background-color: var(--dsw-alias-bg-base);
  background-image: radial-gradient(circle, var(--dsw-alias-border-l2) 1px, transparent 1.5px);
  color: var(--dsw-alias-label-primary);
  outline: none;
  user-select: none;
  touch-action: none;
}
/* Keyboard focus (Delete / Escape); pointer focus stays ringless. */
.an-canvas:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
.an-canvas--panning { cursor: grabbing; }
.an-canvas--pending,
.an-canvas--linking { cursor: crosshair; }
.an-canvas--moving,
.an-canvas--marquee { cursor: default; }
.an-canvas-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 24px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xs-13);
  pointer-events: none;
}
`;

/** World-space pitch of the dotted background grid (px at zoom 1). */
const GRID_PX = 24;

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;

/** Pointer travel (screen px) beyond which a press counts as a drag, not a click (suppresses double-click). */
const MOVE_THRESHOLD = 4;

const ZERO: Pt = { x: 0, y: 0 };

/** In-progress pointer gesture that owns the pointer capture. Exactly one at a time. */
type Drag =
  | { kind: 'pan'; pointerId: number; last: Pt }
  | { kind: 'link'; pointerId: number; press: Pt }
  | { kind: 'handle'; pointerId: number; press: Pt; edgeId: EdgeId; end: EdgeEnd }
  | { kind: 'move'; pointerId: number; press: Pt; offset: Pt }
  | { kind: 'marquee'; pointerId: number; press: Pt };

/** The wire-drag state the canvas reads and drives (see `useLinkDrag`). */
export interface LinkDragView {
  readonly active: boolean;
  readonly from: NodeId | null;
  readonly pointer: Pt | null;
  start(from: NodeId, pickup?: PickedUpEdge): void;
  moveTo(screen: Pt): void;
  /** Ends the gesture; returns its final state or null when none was active. */
  finish(): { from: NodeId; pickup: PickedUpEdge | null } | null;
}

export interface GraphCanvasProps {
  graph: Graph | null;
  /** Still loading the session's graph: show nothing rather than flash the "no graph" empty state (S7-1). */
  loading?: boolean;
  camera: CameraApi;
  selection: SelectionApi;
  pending: PendingNodeApi;
  link: LinkDragView;
  /** The user clicked the canvas while an op awaited placement: add it at the world position. */
  onPlaceNode(op: NodeOp, world: Pt): void;
  /** A wire gesture just started (from an output socket or by unplugging one): clear stale feedback. */
  onLinkStart(): void;
  /** The user pressed an input socket that already has an edge: detach it (it is being re-plugged). */
  onUnplugEdge(edgeId: string): void;
  /** A pulled wire was released: connect to `target` or plug the picked-up edge back. */
  onLinkFinish(attempt: LinkAttempt): void;
  /** The selected nodes move so `primaryId` lands on `desired` (world px). */
  onMoveNodes(primaryId: NodeId, desired: Pt): void;
  /** Double-click on a node (not after a drag). */
  onNodeOpen(nodeId: NodeId): void;
  /** The 「待决策」badge on a card was pressed (2026-12-27): open that node's decision dialog. */
  onOpenDecision?(nodeId: NodeId): void;
  /** A wire end was dropped on a card border (S8-1): pin it there (`undefined` side = back to auto). */
  onSetEdgePorts?(edgeId: EdgeId, ports: { fromPort?: PortAnchor; toPort?: PortAnchor }): void;
  onDeleteSelection(): void;
  /** The run attached to the view, if any (docs/01 §4.2); absent in design time. */
  run?: Run | null;
  /** Live child facts (tokens, exact duration) keyed by node id, from the session list. */
  childLive?: Record<NodeId, ChildLive>;
  /** Wall clock ticking once a second while a run is live. */
  now?: number;
  /** Node whose card flashes briefly (its conversation was just opened; S4-3). */
  flash?: NodeId | null;
  /** Increment to frame the whole graph in the view (S6-5「整理布局」). */
  fitRequest?: number;
  /** The canvas reported its size (keyboard placement from the palette needs the centre; S7-1). */
  onSize?: (size: { w: number; h: number }) => void;
  t: Translate;
}

/** Run-state props for one card, or undefined in design time. */
function cardRun(node: GraphNode, run: Run | null | undefined, childLive: Record<NodeId, ChildLive> | undefined, now: number, t: Translate): ComponentProps<typeof NodeCard>['run'] {
  if (run === undefined || run === null) return undefined;
  const state = cardRunState(node, run);
  if (state === null) return undefined;
  const nodeRun = run.nodes[node.id];
  const badge = cardBadge(node, run);
  const live = childLive?.[node.id];
  return {
    state,
    badge,
    badgeLabel: badge === null ? '' : badgeText(badge, t),
    rows: runningRows(node, nodeRun, { elapsedMs: live?.elapsedMs ?? nodeElapsedMs(nodeRun, now, state === 'running'), tokens: live?.tokens }, t('run.thinking')),
  };
}

function badgeText(badge: CardBadge, t: Translate): string {
  switch (badge.kind) {
    case 'escalated': return t('run.badge.escalated', { layer: badge.layer ?? 1 });
    case 'waiting': return t('run.badge.waiting');
    case 'paused': return t('run.badge.paused');
    case 'failed': return t('run.badge.failed');
    case 'skipped': return t('run.badge.skipped');
  }
}

function rectOrigin(el: Element): Pt {
  const rect = el.getBoundingClientRect();
  return { x: rect.left, y: rect.top };
}

/** Normalize a wheel delta to pixels: Chromium/Electron report pixels, Firefox reports lines (≈3) or pages. */
function wheelPixels(event: WheelEvent, pageHeight: number): number {
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(pageHeight, 1) : 1;
  return event.deltaY * scale;
}

export function GraphCanvas({ graph, loading = false, camera, selection, pending, link, onPlaceNode, onLinkStart, onUnplugEdge, onLinkFinish, onMoveNodes, onNodeOpen, onOpenDecision, onSetEdgePorts, onDeleteSelection, run, childLive, now, flash, fitRequest, onSize, t }: GraphCanvasProps): React.ReactElement {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const dragRef = React.useRef<Drag | null>(null);
  const [size, setSize] = React.useState<{ w: number; h: number }>({ w: 0, h: 0 });
  // Wire-end drag (S8-1): which end is being re-attached and where the pointer is now.
  const [handleDrag, setHandleDrag] = React.useState<{ edgeId: EdgeId; end: EdgeEnd; pointer: Pt | null } | null>(null);
  const [panning, setPanning] = React.useState(false);
  // Set once a press moved past the threshold; a double-click that follows a drag is ignored.
  const movedRef = React.useRef(false);
  const dragNodes = useDragNodes(onMoveNodes);
  const box = useBoxSelect();
  // The wheel listener is attached once; it reads the camera of the latest render through this ref.
  const cameraRef = React.useRef(camera);
  cameraRef.current = camera;

  // Canvas size for later "centre the view" / fit logic; pointer math reads the rect per event instead.
  React.useEffect(() => {
    const el = rootRef.current;
    if (el === null) return undefined;
    const measure = (): void => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  React.useEffect(() => { onSize?.(size); }, [size]);

  // 「整理布局」(S6-5): frame every card, measured at zoom 1 (card sizes scale with zoom).
  React.useEffect(() => {
    if (fitRequest === undefined || graph === null || graph.nodes.length === 0 || size.w <= 0 || size.h <= 0) return;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const node of graph.nodes) {
      const r = nodeRect(node, { pan: { x: 0, y: 0 }, zoom: 1 }, ORIGIN_ZERO);
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w);
      maxY = Math.max(maxY, r.y + r.h);
    }
    camera.fit({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, size);
    // `fitRequest` is the trigger; `size` and `graph` are read as of this frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);

  // React registers `onWheel` as passive, so `preventDefault` needs a listener attached by hand (docs/03 F51).
  React.useEffect(() => {
    const el = rootRef.current;
    if (el === null) return undefined;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      cameraRef.current.zoomAt({ x: event.clientX, y: event.clientY }, rectOrigin(el), wheelPixels(event, el.clientHeight));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Escape cancels a pending placement wherever focus is (the palette button had it when the pick began).
  const cancelPending = pending.cancel;
  const pendingActive = pending.active;
  React.useEffect(() => {
    if (!pendingActive) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') cancelPending();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingActive, cancelPending]);

  // Escape also puts a pulled wire back (pointer capture keeps the gesture alive without the canvas being focused).
  const finishLinkDrag = link.finish;
  const linkActive = link.active;
  React.useEffect(() => {
    if (!linkActive) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      const finished = finishLinkDrag();
      if (finished !== null) onLinkFinish({ from: finished.from, target: null, pickup: finished.pickup });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [linkActive, finishLinkDrag]);

  /** Client px → canvas-local screen px, against the live rect (sidebar drags move the canvas without resizing it). */
  const localPoint = React.useCallback((event: { clientX: number; clientY: number }): Pt => {
    const el = rootRef.current;
    if (el === null) return { x: event.clientX, y: event.clientY };
    const o = rectOrigin(el);
    return { x: event.clientX - o.x, y: event.clientY - o.y };
  }, []);

  const zoom = camera.zoom;
  const cam: Camera = { pan: camera.pan, zoom };
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const current = selection.selection;
  const graphId = graph?.id ?? null;

  // Latest owner callbacks, readable from stable cancel paths (blur, graph switch).
  const onLinkFinishRef = React.useRef(onLinkFinish);
  onLinkFinishRef.current = onLinkFinish;

  /**
   * End whatever gesture is in progress without treating it as a release: a pulled wire is
   * plugged back, a node move is flushed where it is, a marquee selects nothing, panning stops.
   * Used when the next press finds a leftover gesture (its button-up was never seen), when the
   * window loses focus mid-gesture, and when the graph under the canvas changes.
   */
  const cancelGesture = React.useCallback((): void => {
    const stale = dragRef.current;
    if (stale === null) return;
    dragRef.current = null;
    if (stale.kind === 'pan') setPanning(false);
    const el = rootRef.current;
    if (el !== null && el.hasPointerCapture(stale.pointerId)) el.releasePointerCapture(stale.pointerId);
    switch (stale.kind) {
      case 'pan':
        return;
      case 'link': {
        const finished = link.finish();
        if (finished !== null) onLinkFinishRef.current({ from: finished.from, target: null, pickup: finished.pickup });
        return;
      }
      case 'move':
        dragNodes.end();
        return;
      case 'marquee':
        box.end();
    }
  }, [link.finish, dragNodes.end, box.end]);

  // Losing the window mid-gesture (no pointerup will come) must not leave the canvas stuck.
  React.useEffect(() => {
    window.addEventListener('blur', cancelGesture);
    return () => window.removeEventListener('blur', cancelGesture);
  }, [cancelGesture]);

  // Node ids repeat across graphs: a gesture belongs to the graph it started in.
  React.useEffect(() => {
    cancelGesture();
  }, [graphId, cancelGesture]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = event.currentTarget;
    // One gesture at a time; a leftover one is cancelled first (see `cancelGesture`).
    cancelGesture();
    // §5.7 Pan: middle button anywhere, right button inside the canvas (context menu stays suppressed here only).
    if (event.button === MIDDLE || event.button === RIGHT) {
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      dragRef.current = { kind: 'pan', pointerId: event.pointerId, last: { x: event.clientX, y: event.clientY } };
      setPanning(true);
      return;
    }
    if (event.button !== LEFT) return;
    el.focus({ preventScroll: true });
    movedRef.current = false;
    const p = localPoint(event);
    // §5.1 待落点态：画布内按下 → 落点（指针落在卡片中心）；吞掉下面所有分支，平移在上面已经放行。
    if (pending.active) {
      if (pending.op !== null && graph !== null) {
        const rows = rowCountOf(ghostNode(pending.op, ZERO));
        onPlaceNode(pending.op, placeNodeWorld(cam, ORIGIN_ZERO, p, rows));
      }
      pending.cancel();
      return;
    }
    // S8-1 (2026-12-27 user decision): press ON A WIRE to re-attach it — but only its MIDDLE.
    // A press within reach of a big socket is a socket gesture (pull a NEW wire), never a wire
    // drag: the socket sits exactly where a pinned wire starts (2026-12-27 user report).
    if (graph !== null) {
      const nearSocket = portAt(nodes, p, cam, 'out') !== null || portAt(nodes, p, cam, 'in') !== null;
      const onWire = nearSocket ? null : hitEdge(graph.edges, nodes, p, cam, ORIGIN_ZERO);
      if (onWire !== null) {
        const edge = graph.edges.find((item) => item.id === onWire);
        const from = nodes.find((n) => n.id === edge?.from);
        const to = nodes.find((n) => n.id === edge?.to);
        if (edge !== undefined && from !== undefined && to !== undefined) {
          const anchors = edgeAnchors(edge, from, to, cam, ORIGIN_ZERO);
          const end: EdgeEnd = Math.hypot(p.x - anchors.a.x, p.y - anchors.a.y) <= Math.hypot(p.x - anchors.b.x, p.y - anchors.b.y) ? 'from' : 'to';
          event.preventDefault();
          el.setPointerCapture(event.pointerId);
          dragRef.current = { kind: 'handle', pointerId: event.pointerId, press: p, edgeId: edge.id, end };
          setHandleDrag({ edgeId: edge.id, end, pointer: null });
          selection.selectEdge(edge.id);
          return;
        }
      }
    }
    // §5.2.1 输出端口 → 开始拉线（捕获指针），并选中它所在的节点。
    const outPort = portAt(nodes, p, cam, 'out');
    if (outPort !== null && graph !== null) {
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      dragRef.current = { kind: 'link', pointerId: event.pointerId, press: p };
      onLinkStart();
      link.start(outPort.nodeId);
      selection.select(outPort.nodeId);
      return;
    }
    // §5.2.2 输入端口：已有线 → 拔起来（先断开，松手不成立再原样接回）；没有线 → 选中该节点。
    // With several upstreams (2026-12-27) each wire enters the card border from its own side, so
    // the press picks the wire nearest to the pointer; the last one is the fallback.
    const inPort = portAt(nodes, p, cam, 'in');
    if (inPort !== null && graph !== null) {
      const nearEdge = hitEdge(graph.edges, nodes, p, cam, ORIGIN_ZERO);
      const near = nearEdge === null ? undefined : graph.edges.find((edge) => edge.id === nearEdge && edge.to === inPort.nodeId);
      const existing = near ?? inputEdgeTo(graph, inPort.nodeId);
      if (existing !== undefined) {
        event.preventDefault();
        el.setPointerCapture(event.pointerId);
        dragRef.current = { kind: 'link', pointerId: event.pointerId, press: p };
        onLinkStart();
        onUnplugEdge(existing.id);
        link.start(existing.from, { id: existing.id, from: existing.from, to: existing.to, index: graph.edges.indexOf(existing) });
      } else {
        selection.press(inPort.nodeId, event.shiftKey);
      }
      return;
    }
    // §5.2.3 节点体 → 选中（Shift 切换；已选中的保持选集并成为 primary）+ 开始拖动。
    const hit = hitNode(nodes, p, cam, ORIGIN_ZERO);
    if (hit !== null) {
      selection.press(hit, event.shiftKey);
      const pressed = nodes.find((node) => node.id === hit);
      const after = pressNode(current, hit, event.shiftKey);
      // A Shift-click that deselected the node does not start a move.
      if (pressed !== undefined && isSelected(after, hit)) {
        const world = worldOf(cam, ORIGIN_ZERO, p);
        event.preventDefault();
        el.setPointerCapture(event.pointerId);
        dragRef.current = { kind: 'move', pointerId: event.pointerId, press: p, offset: { x: pressed.pos[0] - world.x, y: pressed.pos[1] - world.y } };
        dragNodes.begin(hit);
      }
      return;
    }
    // §5.2.4 连线 → 选中连线（Delete 删这条线）。
    const edge = hitEdge(edges, nodes, p, cam, ORIGIN_ZERO);
    if (edge !== null) {
      selection.selectEdge(edge);
      return;
    }
    // §5.2.5 空白 → 清选（非 Shift）+ 开始框选。
    if (!event.shiftKey) selection.clear();
    el.setPointerCapture(event.pointerId);
    dragRef.current = { kind: 'marquee', pointerId: event.pointerId, press: p };
    box.begin(p);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const recorded = dragRef.current;
    const drag = recorded !== null && recorded.pointerId === event.pointerId ? recorded : null;
    if (drag?.kind === 'pan') {
      camera.panBy({ x: event.clientX - drag.last.x, y: event.clientY - drag.last.y });
      drag.last = { x: event.clientX, y: event.clientY };
    }
    const p = localPoint(event);
    // Click or drag? Past the threshold the press becomes a gesture (and a following double-click is ignored).
    if (drag !== null && drag.kind !== 'pan' && !movedRef.current && Math.hypot(p.x - drag.press.x, p.y - drag.press.y) > MOVE_THRESHOLD) {
      movedRef.current = true;
    }
    // The ghost follows the pointer whenever an op awaits placement.
    if (pending.active) pending.moveTo(p);
    // §5.3 拖动 / §5.5 框选 / §5.4 拉线预览 all start only once the press has actually moved.
    if (!movedRef.current) return;
    if (link.active) link.moveTo(p);
    if (drag?.kind === 'handle') setHandleDrag((current) => (current === null ? current : { ...current, pointer: p }));
    if (drag?.kind === 'move') {
      const world = worldOf(cam, ORIGIN_ZERO, p);
      dragNodes.moveTo({ x: world.x + drag.offset.x, y: world.y + drag.offset.y });
    }
    if (drag?.kind === 'marquee') box.moveTo(p);
  };

  const onPointerLeave = (): void => {
    if (pending.active) pending.moveTo(null);
  };

  /** World position the moved primary should take for a canvas-local pointer position. */
  const desiredFor = (drag: Extract<Drag, { kind: 'move' }>, p: Pt): Pt => {
    const world = worldOf(cam, ORIGIN_ZERO, p);
    return { x: world.x + drag.offset.x, y: world.y + drag.offset.y };
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.kind === 'pan') setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const released = event.type === 'pointerup';
    const p = localPoint(event);
    // The release itself may have moved the pointer: count it before deciding click vs gesture.
    if (!movedRef.current && drag.kind !== 'pan' && Math.hypot(p.x - drag.press.x, p.y - drag.press.y) > MOVE_THRESHOLD) movedRef.current = true;
    switch (drag.kind) {
      case 'pan':
        return;
      case 'move': {
        if (!movedRef.current) {
          // A click on a node that did not move: nothing to flush.
          dragNodes.end();
          return;
        }
        // Flush the release position too, so the node lands exactly where the pointer is.
        dragNodes.moveTo(desiredFor(drag, p));
        dragNodes.end();
        return;
      }
      case 'marquee': {
        // A click on blank canvas (or a cancel / lost capture) selects nothing; the press already cleared.
        const rect = box.end();
        if (!released || !movedRef.current || rect === null) return;
        const ids = nodesInRect(nodes, cam, rect.a, rect.b);
        if (event.shiftKey) selection.addMany(ids);
        else selection.selectMany(ids);
        return;
      }
      case 'handle': {
        // S8-1: the wire end lands on a card → pin THAT end (the one being dragged) to the card's
        // nearest border at that spot; blank canvas / cancel → springs back, nothing written.
        setHandleDrag(null);
        const edge = graph?.edges.find((item) => item.id === drag.edgeId);
        const under = released && movedRef.current ? hitNode(nodes, p, cam, ORIGIN_ZERO) : null;
        if (edge === undefined || under === null) return;
        // Which end moves is re-decided at release too (the user may have dragged across): the
        // end whose card was hit — if both ends belong to it, the nearer anchor.
        const owner = under === edge.from ? 'from' : under === edge.to ? 'to' : null;
        if (owner === null) return;
        const card = nodes.find((n) => n.id === under) as GraphNode;
        // Snap to the MIDDLE of the nearest side (2026-12-27 user decision): four predictable
        // landing spots per card instead of an arbitrary point along the border.
        const anchor: PortAnchor = { side: nearestSide(nodeRect(card, cam, ORIGIN_ZERO), p).side, t: 0.5 };
        onSetEdgePorts?.(edge.id, owner === 'from' ? { fromPort: anchor } : { toPort: anchor });
        return;
      }
      case 'link': {
        // §5.4 拉线松手：落在输入端口 → connect（失败会接回原线并提示）；没落在端口 → 接回原线。
        // A cancel or a lost capture is not a drop, and a press that never moved is just a click on a socket.
        const finished = link.finish();
        if (finished === null) return;
        const target = released && movedRef.current ? dropTarget(p) : null;
        onLinkFinish({ from: finished.from, target, pickup: finished.pickup });
      }
    }
  };

  /** What a released wire points at: an input socket; a card without one (so the refusal is said aloud); else blank. */
  const dropTarget = (p: Pt): NodeId | null => {
    // Under pointer capture the release may land outside the canvas, over the palette or the
    // panel: nothing there is visible, so it counts as blank (reference requires rect.contains).
    if (p.x < 0 || p.y < 0 || p.x > size.w || p.y > size.h) return null;
    const socket = portAt(nodes, p, cam, 'in');
    if (socket !== null) return socket.nodeId;
    const card = hitNode(nodes, p, cam, ORIGIN_ZERO);
    if (card === null) return null;
    const node = nodes.find((candidate) => candidate.id === card);
    // Dropping back on the source's own card is a cancel, not a self-loop error.
    return node !== undefined && !hasInputPort(node) && card !== link.from ? card : null;
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (movedRef.current) return;
    const hit = hitNode(nodes, localPoint(event), cam, ORIGIN_ZERO);
    if (hit !== null) onNodeOpen(hit);
  };

  const allIds = nodes.map((node) => node.id);
  const clearSelection = selection.clear;
  const selectAll = selection.selectMany;
  // Keyboard reach (S7-1 review): focus a card by id (arrow keys), and Enter on the canvas body
  // with a palette op pending places it at the viewport centre.
  const focusCard = (nodeId: NodeId, selectToo: boolean): void => {
    const el = rootRef.current?.querySelector(`[data-ai-node-card="${nodeId}"]`);
    if (el instanceof HTMLElement) el.focus();
    if (selectToo) selection.replace(selectSingleNode(nodeId));
  };
  const onKeyDown = useCanvasKeys({
    selection: current,
    gestureActive: pending.active || link.active || dragNodes.dragging || box.active,
    allNodeIds: allIds,
    onDeleteSelection,
    onClearSelection: clearSelection,
    onSelectAll: () => selectAll(allIds),
    onMoveFocus: (nodeId) => focusCard(nodeId, true),
    onOpenNode: (nodeId) => {
      selection.replace(selectSingleNode(nodeId));
      onNodeOpen(nodeId);
    },
    onPlaceAtCentre: () => {
      if (pending.op === null || rootRef.current === null) return;
      const world = camera.toWorld({ x: size.w / 2, y: size.h / 2 });
      onPlaceNode(pending.op, world);
    },
  });
  // Roving tabindex: the primary (or first selected, or first) card is the Tab stop.
  const tabStopId = current.primary ?? current.nodes[0] ?? nodes[0]?.id ?? null;

  const className = [
    'an-canvas',
    panning ? 'an-canvas--panning' : '',
    pending.active ? 'an-canvas--pending' : '',
    link.active ? 'an-canvas--linking' : '',
    dragNodes.dragging ? 'an-canvas--moving' : '',
    box.active ? 'an-canvas--marquee' : '',
  ].filter(Boolean).join(' ');
  const gridStyle: React.CSSProperties = {
    backgroundSize: `${GRID_PX * zoom}px ${GRID_PX * zoom}px`,
    backgroundPosition: `${camera.pan.x}px ${camera.pan.y}px`,
  };
  const emptyText = pending.active || link.active || loading
    ? null
    : graph === null
      ? t('canvas.noGraph')
      : graph.nodes.length === 0
        ? t('canvas.empty')
        : null;

  const upstreamCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of edges) counts.set(edge.to, (counts.get(edge.to) ?? 0) + 1);
    return counts;
  }, [edges]);

  // Input socket under the pulled wire: accent when the drop connects, error when refused.
  let hot: { nodeId: NodeId; state: 'ok' | 'bad' } | null = null;
  if (link.active && link.from !== null && link.pointer !== null && graph !== null) {
    const over = portAt(nodes, link.pointer, cam, 'in');
    if (over !== null) hot = { nodeId: over.nodeId, state: connect(graph, link.from, over.nodeId).ok ? 'ok' : 'bad' };
  }

  const pendingOp = pending.op;
  const pendingHover = pending.hover;
  let ghost: GraphNode | null = null;
  if (pendingOp !== null && pendingHover !== null) {
    const rows = rowCountOf(ghostNode(pendingOp, ZERO));
    ghost = ghostNode(pendingOp, placeNodeWorld(cam, ORIGIN_ZERO, pendingHover, rows));
  }

  const linkFrom = link.from;
  const linkPointer = link.pointer;
  const marquee = box.box;

  return (
    <>
      <Style css={`${CANVAS_CSS}\n${CARD_CSS}`} />
      <div
        ref={rootRef}
        className={className}
        style={gridStyle}
        tabIndex={0}
        role="listbox"
        aria-label={t('canvas.aria')}
        aria-multiselectable="true"
        data-ai-node-canvas=""
        data-ai-node-size={`${size.w}x${size.h}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onContextMenu={(event) => event.preventDefault()}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      >
        {/* Edges sit under the cards. */}
        <EdgeLayer graph={graph} pan={camera.pan} zoom={zoom} selectedEdge={current.edge} runNodes={run === undefined || run === null ? undefined : run.nodes} dragging={handleDrag} />
        {graph?.nodes.map((node: GraphNode) => (
          <NodeCard
            key={node.id}
            node={node}
            pan={camera.pan}
            zoom={zoom}
            selected={current.nodes.includes(node.id)}
            primary={current.primary === node.id}
            upstreamCount={upstreamCounts.get(node.id) ?? 0}
            hot={hot !== null && hot.nodeId === node.id ? hot.state : undefined}
            opLabel={t(`op.${node.op}`)}
            run={cardRun(node, run, childLive, now ?? Date.now(), t)}
            flash={flash === node.id}
            t={t}
            tabIndex={node.id === tabStopId ? 0 : -1}
            onOpenDecision={onOpenDecision}
            ariaSelected={current.nodes.includes(node.id)}
          />
        ))}
        {ghost === null ? null : (
          <NodeCard node={ghost} pan={camera.pan} zoom={zoom} selected={false} upstreamCount={0} ghost opLabel={pendingOp === null ? undefined : t(`op.${pendingOp}`)} t={t} />
        )}
        {/* The pulled wire and the marquee are painted above the cards, like the reference. */}
        <LinkPreviewLayer graph={graph} pan={camera.pan} zoom={zoom} link={link.active && linkFrom !== null ? { from: linkFrom, pointer: linkPointer } : null} />
        {marquee === null ? null : <BoxSelectRect box={marquee} />}
        {emptyText === null ? null : <div className="an-canvas-empty">{emptyText}</div>}
      </div>
    </>
  );
}
