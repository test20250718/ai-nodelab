/**
 * dialogPrefs — where a dialog's user-adjusted position / size lives between mounts (S8-3
 * feedback 2026-12-29), keyed by the dialog's `persistKey`. Same shape as `cameraStore`: a
 * module map for the page session and a best-effort `localStorage` mirror for reloads.
 */
import type { DialogBox } from './dialogGeometry.ts';

const STORAGE_KEY = 'ai-node.dialog.v1';
const memory = new Map<string, DialogBox>();

const isBox = (value: unknown): value is DialogBox => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const num = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  return num(v.dx) && num(v.dy) && (v.w === null || num(v.w)) && (v.h === null || num(v.h));
};

function readAll(): Record<string, DialogBox> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw === undefined || raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, DialogBox>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, DialogBox>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Quota, private mode or a storage-less host: the in-memory copy still serves this page.
  }
}

export function loadDialogPrefs(key: string): DialogBox | null {
  const hit = memory.get(key) ?? readAll()[key];
  return isBox(hit) ? { dx: hit.dx, dy: hit.dy, w: hit.w, h: hit.h } : null;
}

export function saveDialogPrefs(key: string, box: DialogBox): void {
  memory.set(key, { ...box });
  const all = readAll();
  all[key] = { ...box };
  writeAll(all);
}

export function forgetDialogPrefs(key: string): void {
  memory.delete(key);
  const all = readAll();
  delete all[key];
  writeAll(all);
}
