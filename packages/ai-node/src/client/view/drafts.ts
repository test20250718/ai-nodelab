/**
 * drafts.ts — per-session editor memory in `localStorage`, so a reload or a tab switch does not
 * lose work before S4's save-on-run:
 *   - unsaved-graph drafts, keyed `an-draft:<sessionId>:<graphId>` (two sessions editing the same
 *     graph never overwrite each other's drafts);
 *   - the last graph a session had open, keyed `an-last:<sessionId>` (graph definitions are a
 *     global library; which one a session looks at is the session's own state).
 * Pure functions over an injectable storage so the tests use a Map-backed double; the view owns
 * the debounce and the prompts.
 */
import type { Graph } from '../../../../graph-model/src/types.ts';
import { fromJSON } from '../../../../graph-model/src/serialize.ts';

export const DRAFT_PREFIX = 'an-draft:';
export const LAST_PREFIX = 'an-last:';

export interface DraftRecord {
  graph: Graph;
  /** Wall-clock ms when the draft was written. */
  at: number;
}

/** The slice of `Storage` the drafts need. */
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function draftKey(sessionId: string, graphId: string): string {
  return `${DRAFT_PREFIX}${sessionId}:${graphId}`;
}

export function writeDraft(storage: DraftStorage, sessionId: string, graph: Graph, at: number = Date.now()): DraftRecord {
  const record: DraftRecord = { graph, at };
  storage.setItem(draftKey(sessionId, graph.id), JSON.stringify(record));
  return record;
}

/**
 * The stored draft for a graph in a session, or null when absent, unreadable or not a valid graph
 * (schema drift, corruption). The graph is normalized through `fromJSON`, so a draft written by
 * an older build cannot crash the editor.
 */
export function readDraft(storage: DraftStorage, sessionId: string, graphId: string): DraftRecord | null {
  const raw = storage.getItem(draftKey(sessionId, graphId));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftRecord>;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.graph !== 'object' || parsed.graph === null) return null;
    const graph = fromJSON(parsed.graph as unknown);
    if (graph.id !== graphId) return null;
    return { graph, at: typeof parsed.at === 'number' ? parsed.at : 0 };
  } catch {
    return null;
  }
}

export function clearDraft(storage: DraftStorage, sessionId: string, graphId: string): void {
  storage.removeItem(draftKey(sessionId, graphId));
}

/** A draft is worth offering only when it was written after the Host last stored the graph. */
export function isDraftNewer(draft: DraftRecord, stored: Graph): boolean {
  return draft.at > stored.updatedAt;
}

/** Remember which graph a session currently looks at (also a never-saved one, so its draft can be offered). */
export function rememberLast(storage: DraftStorage, sessionId: string, graphId: string): void {
  storage.setItem(`${LAST_PREFIX}${sessionId}`, graphId);
}

/** The graph a session had open, or null when none was remembered (or the value is unreadable). */
export function readLast(storage: DraftStorage, sessionId: string): string | null {
  const raw = storage.getItem(`${LAST_PREFIX}${sessionId}`);
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** `window.localStorage`, or null when storage is unavailable or blocked (the draft feature degrades to the dirty flag). */
export function browserDraftStorage(): DraftStorage | null {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}
