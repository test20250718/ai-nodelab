/**
 * formLogic.ts — pure helpers behind the property-panel forms (inserting upstream references,
 * budget unit conversions, flattening the Host model catalog and preset roster into options), so
 * they can be unit-tested without React or the Host.
 */
import type { Graph } from '../../../../graph-model/src/types.ts';
import type { GraphIssue } from '../../../../graph-model/src/validate.ts';
import { validateGraph } from '../../../../graph-model/src/validate.ts';

/** Minimal shapes of the Host payloads (docs: dsh-api-session-controller types, agent-preset-registry roster). */
export interface CatalogModel {
  readonly id: string;
  readonly name: string;
}
export interface CatalogGroup {
  readonly id: string;
  readonly name: string;
  readonly models: readonly CatalogModel[];
}
export interface ModelCatalogLike {
  readonly groups: readonly CatalogGroup[];
}
export interface PresetRow {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly broken?: unknown;
  readonly isDefault?: boolean;
}
export interface PresetRosterLike {
  readonly presets: readonly PresetRow[];
}

export interface Option {
  id: string;
  label: string;
}

/** Reference token for an upstream node's output (docs/02 §4, S1-2 final syntax). */
export function refToken(nodeId: string): string {
  return `{{${nodeId}}}`;
}

/** Splice `insert` into `text` between `start` and `end` (either order), returning the text and the caret after it. */
export function insertAtCursor(text: string, insert: string, start: number, end = start): { text: string; caret: number } {
  const clamp = (value: number): number => Math.max(0, Math.min(value, text.length));
  const s = Math.min(clamp(start), clamp(end));
  const e = Math.max(clamp(start), clamp(end));
  return { text: text.slice(0, s) + insert + text.slice(e), caret: s + insert.length };
}

/** `timeoutMs` ↔ whole minutes (rounded up, at least 1). */
export function msToMinutes(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60000));
}
export function minutesToMs(minutes: number): number {
  return Math.max(1, Math.floor(minutes)) * 60000;
}

/** A digits-only draft becomes a positive integer; anything else (sign, decimal, exponent, text) keeps `fallback`. */
export function parsePositiveInt(draft: string, fallback: number): number {
  const text = draft.trim();
  if (!/^\d+$/.test(text)) return fallback;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Like `parsePositiveInt` but 0 is a value (S11-4: "answer at once"). */
export function parseNonNegativeInt(draft: string, fallback: number): number {
  const text = draft.trim();
  if (!/^\d+$/.test(text)) return fallback;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** Provider groups flattened to one option per model id (first provider wins on duplicate ids). */
export function modelOptions(catalog: ModelCatalogLike | null): Option[] {
  if (catalog === null) return [];
  const seen = new Set<string>();
  const options: Option[] = [];
  for (const group of catalog.groups) {
    for (const model of group.models) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      options.push({ id: model.id, label: group.models.length === 1 && group.id === model.id ? model.name : `${model.name} · ${group.name}` });
    }
  }
  return options;
}

/** Usable presets (activation failures are skipped) as options, in roster order. */
export function presetOptions(roster: PresetRosterLike | null): Option[] {
  if (roster === null) return [];
  return roster.presets
    .filter((row) => !row.broken)
    .map((row) => ({ id: row.id, label: row.name ?? row.id }));
}

/** Issues `validateGraph` reports for one node, in validation order. */
export function nodeIssues(graph: Graph, nodeId: string): GraphIssue[] {
  return validateGraph(graph).filter((issue) => issue.nodeId === nodeId);
}
