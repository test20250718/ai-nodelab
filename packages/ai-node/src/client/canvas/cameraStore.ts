/**
 * cameraStore — where each graph's last canvas viewport (pan / zoom) lives between mounts.
 *
 * The camera is React state inside `useCamera`, so switching to another conversation and back
 * (the view unmounts and remounts) used to reset it to the origin (user feedback 2026-12-28).
 * A module map keeps every graph's last camera for the page session; `localStorage` mirrors it so
 * the viewport also survives a reload or a DSH restart. Best effort: a missing or failing storage
 * only means "memory for this page". Keyed by graph id — an unsaved new graph has none.
 */
import type { Camera } from './geometry.ts';

const STORAGE_KEY = 'ai-node.camera.v1';
const memory = new Map<string, Camera>();

const isCamera = (value: unknown): value is Camera =>
  typeof value === 'object' && value !== null
  && typeof (value as Camera).zoom === 'number' && Number.isFinite((value as Camera).zoom)
  && typeof (value as Camera).pan?.x === 'number' && Number.isFinite((value as Camera).pan.x)
  && typeof (value as Camera).pan?.y === 'number' && Number.isFinite((value as Camera).pan.y);

function readAll(): Record<string, Camera> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw === undefined || raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, Camera>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Camera>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Quota, private mode or a storage-less host: the in-memory copy still serves this page.
  }
}

const copy = (cam: Camera): Camera => ({ pan: { x: cam.pan.x, y: cam.pan.y }, zoom: cam.zoom });

/** The remembered camera of a graph, or undefined when it never had one (or it was unreadable). */
export function loadCamera(graphId: string): Camera | undefined {
  const hit = memory.get(graphId);
  if (hit !== undefined) return copy(hit);
  const stored = readAll()[graphId];
  return isCamera(stored) ? copy(stored) : undefined;
}

export function saveCamera(graphId: string, cam: Camera): void {
  const next = copy(cam);
  memory.set(graphId, next);
  const all = readAll();
  all[graphId] = next;
  writeAll(all);
}

/** A deleted graph takes its camera with it. */
export function forgetCamera(graphId: string): void {
  memory.delete(graphId);
  const all = readAll();
  delete all[graphId];
  writeAll(all);
}
