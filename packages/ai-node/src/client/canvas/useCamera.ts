/**
 * useCamera — pan/zoom state of one canvas. `toScreen` / `toWorld` work in canvas-local px
 * (origin = 0,0) because cards and SVG are children of the canvas container; pointer events
 * convert client px once with the live rect before calling `zoomAt` or the hit tests.
 * All math lives in `geometry.ts` (pure, unit-tested); this hook only owns React state.
 */
import * as React from 'react';

import { fittedCamera, ORIGIN_ZERO, WHEEL_FACTOR, screenOf, worldOf, zoomedCamera, type Camera, type Pt } from './geometry.ts';

export const DEFAULT_CAMERA: Camera = { pan: { x: 0, y: 0 }, zoom: 1 };

export interface CameraApi {
  readonly pan: Pt;
  readonly zoom: number;
  /** Canvas-local screen position of a world point. */
  toScreen(world: Pt): Pt;
  /** World position of a canvas-local screen point. */
  toWorld(screen: Pt): Pt;
  /** Zoom by one wheel delta (px, positive = wheel down = zoom out) around client point `p`. */
  zoomAt(p: Pt, origin: Pt, wheelDelta: number): void;
  panBy(delta: Pt): void;
  reset(): void;
  /** Replace the camera wholesale (a remembered viewport restored on open, S8-3 feedback 2026-12-28). */
  set(cam: Camera): void;
  /** Frame a world-space rectangle inside a viewport of the given size, with padding. */
  fit(bounds: { x: number; y: number; w: number; h: number }, viewport: { w: number; h: number }, padding?: number): void;
  /** Zoom in/out by a factor around the viewport centre (the −/+ overlay buttons, S8-3). */
  zoomBy(factor: number, viewport: { w: number; h: number }): void;
}

export function useCamera(initial: Camera = DEFAULT_CAMERA): CameraApi {
  const [cam, setCam] = React.useState<Camera>({ pan: { ...initial.pan }, zoom: initial.zoom });

  const toScreen = React.useCallback((world: Pt): Pt => screenOf(cam, ORIGIN_ZERO, world), [cam]);
  const toWorld = React.useCallback((screen: Pt): Pt => worldOf(cam, ORIGIN_ZERO, screen), [cam]);
  const zoomAt = React.useCallback((p: Pt, origin: Pt, wheelDelta: number): void => {
    setCam((current) => zoomedCamera(current, origin, p, wheelDelta));
  }, []);
  const panBy = React.useCallback((delta: Pt): void => {
    setCam((current) => ({ ...current, pan: { x: current.pan.x + delta.x, y: current.pan.y + delta.y } }));
  }, []);
  const reset = React.useCallback((): void => {
    setCam({ pan: { ...initial.pan }, zoom: initial.zoom });
  }, [initial]);
  const set = React.useCallback((next: Camera): void => {
    setCam({ pan: { ...next.pan }, zoom: next.zoom });
  }, []);
  const fit = React.useCallback((bounds: { x: number; y: number; w: number; h: number }, viewport: { w: number; h: number }, padding = 40): void => {
    const next = fittedCamera(bounds, viewport, padding);
    if (next !== null) setCam(next);
  }, []);

  const zoomBy = React.useCallback((factor: number, viewport: { w: number; h: number }): void => {
    // Same as a wheel notch around the viewport centre; clampZoom keeps the range.
    setCam((current) => zoomedCamera(current, ORIGIN_ZERO, { x: viewport.w / 2, y: viewport.h / 2 }, -Math.log(factor) / WHEEL_FACTOR));
  }, []);

  return { pan: cam.pan, zoom: cam.zoom, toScreen, toWorld, zoomAt, panBy, reset, set, fit, zoomBy };
}
