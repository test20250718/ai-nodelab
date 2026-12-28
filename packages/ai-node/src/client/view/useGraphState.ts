/**
 * useGraphState — the graph the view edits plus the list of saved graphs, read and written through
 * the Host Remote: load, save, save-as, create; the `dirty` flag; and unsaved drafts in
 * `localStorage` so a reload or a tab switch does not lose work (the Conversation renders one view
 * at a time, so switching tabs unmounts the view).
 *
 * - `dirty` is derived from identity: every edit makes a new graph object; the object the Host last
 *   stored is `savedRef`. Restoring the pre-gesture object therefore clears the flag by itself.
 * - The graph a session looks at is the session's own state (graph definitions are a global
 *   library): remembered per session in memory and in localStorage, so a reload reopens it. A
 *   session that never opened one starts from a blank, clean untitled graph instead of whatever
 *   was saved last (user decision 2026-12-25).
 * - Drafts are keyed by session AND graph: two sessions editing the same graph never clobber
 *   each other's unsaved work.
 * - Loads and saves are two independent generations: a load never cancels a save's Host write and a
 *   save never cancels a pending load. A save reply only replaces the graph when the graph it saved
 *   is still the current object — edits made while the save was in flight win over the reply.
 * - A draft written after the Host's `updatedAt` (or the only copy of a never-saved graph) is offered
 *   as `pendingDraft` when its graph loads.
 */
import * as React from 'react';

import { createGraph } from '../../../../graph-model/src/index.ts';
import type { Graph } from '../../../../graph-model/src/index.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import { graphApi, type RemoteResult, type RpcCall } from '../run/remote.ts';
import { browserDraftStorage, clearDraft, isDraftNewer, readDraft, readLast, rememberLast, writeDraft, type DraftRecord, type DraftStorage } from './drafts.ts';
import { copyName, duplicateGraph } from './edits.ts';

/** Debounce for draft writes after an edit (docs: S3-6 item 3). */
export const DRAFT_DEBOUNCE_MS = 300;

export interface GraphStateOptions {
  /** Display name for a session's blank start graph (localized by the view). */
  untitledName: string;
  /** Draft storage; `null` disables drafts (tests, blocked storage). Defaults to `window.localStorage`. */
  storage?: DraftStorage | null;
}

export type SaveOutcome =
  | { ok: true; graph: Graph; isNew: boolean }
  | { ok: false; code: string; message: string }
  /** The Host stored the graph, but the user moved on before the reply: nothing to show, nothing to adopt. */
  | { ok: false; code: 'SUPERSEDED'; message: string; superseded: true };

export interface GraphState {
  /** Saved graphs, most recently updated first (Host order). */
  readonly summaries: readonly GraphSummary[];
  /** The graph being edited, or null before one is opened. */
  readonly graph: Graph | null;
  /** Id of the graph an `open()` is still loading; the picker shows it as selected meanwhile. */
  readonly openingId: string | null;
  /** True when `graph` is not the object the Host last stored (new or edited, unsaved). */
  readonly dirty: boolean;
  /** True while the list or a graph is being fetched. */
  readonly loading: boolean;
  /** True while a save is in flight. */
  readonly saving: boolean;
  /** Last failed Remote call, or null. */
  readonly error: { code: string; message: string } | null;
  /** A draft newer than the Host's copy (or a never-saved graph), found while loading; the view asks the user. */
  readonly pendingDraft: { graph: Graph | null; draft: DraftRecord } | null;
  /** Re-read the saved list, then restore the remembered (or most recent) graph. Also the retry path. */
  reload(): Promise<void>;
  /** Load a saved graph by id and make it current. */
  open(graphId: string): Promise<void>;
  /** Start a new empty graph with the given display name (unsaved; it joins the list once saved). Returns it. */
  createNew(name: string): Graph;
  /**
   * Delete a saved graph from the library (2026-12-27). If it is the current one, the view goes blank
   * (its draft, if any, is dropped too). Returns an error message instead of throwing.
   */
  remove(graphId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Immutable update of the current graph. No-op without a current graph; an updater that returns the same graph leaves `dirty` as is. */
  setGraph(updater: (graph: Graph) => Graph): void;
  /** Put a graph back without marking it dirty (a cancelled gesture restores the pre-gesture graph). */
  restoreGraph(graph: Graph): void;
  /** Persist the current graph (or `candidate`, e.g. a just-renamed copy); on success the Host's normalized copy becomes current and clean. */
  save(candidate?: Graph): Promise<SaveOutcome>;
  /** Persist a copy of the current graph (or `candidate`) under a new name (「副本」) and make the copy current. */
  saveAs(candidate?: Graph): Promise<SaveOutcome>;
  /** Adopt the offered draft as the current (dirty) graph. */
  restorePendingDraft(): void;
  /** Forget the offered draft. */
  discardPendingDraft(): void;
  /** Forget the current graph's draft (the user chose to leave without saving). */
  discardCurrentDraft(): void;
  /** The current graph, readable from event handlers closed over an older render. */
  current(): Graph | null;
}

const lastOpened = new Map<string, string>();

type RemoteFailure = Extract<RemoteResult<unknown>, { ok: false }>;

function failure(result: RemoteFailure): { code: string; message: string } {
  return { code: result.code, message: result.message };
}

function upsertSummary(list: readonly GraphSummary[], graph: Graph): GraphSummary[] {
  const summary: GraphSummary = { id: graph.id, name: graph.name, nodeCount: graph.nodes.length, updatedAt: graph.updatedAt };
  return [summary, ...list.filter((item) => item.id !== graph.id)].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function useGraphState(rpc: RpcCall | undefined, sessionId: string, options: GraphStateOptions): GraphState {
  const untitledName = options.untitledName;
  const [summaries, setSummaries] = React.useState<readonly GraphSummary[]>([]);
  const [graph, setGraphState] = React.useState<Graph | null>(null);
  const [openingId, setOpeningId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<{ code: string; message: string } | null>(null);
  const [pendingDraft, setPendingDraft] = React.useState<{ graph: Graph | null; draft: DraftRecord } | null>(null);
  const rpcRef = React.useRef(rpc);
  rpcRef.current = rpc;
  const storageRef = React.useRef(options.storage === undefined ? browserDraftStorage() : options.storage);
  storageRef.current = options.storage === undefined ? browserDraftStorage() : options.storage;
  /** Load generation: bumped by every (re)start so replies from a previous load are dropped. */
  const generation = React.useRef(0);
  /** Save generation: bumped by every save so only the newest save's reply is adopted. */
  const saveGeneration = React.useRef(0);
  // The graph object as the Host last stored it (see `dirty`).
  const savedRef = React.useRef<Graph | null>(null);
  const dirty = graph !== null && graph !== savedRef.current;

  // Ref mirror of the latest graph for handlers that must not resolve against a stale render.
  const currentRef = React.useRef<Graph | null>(null);
  currentRef.current = graph;
  const current = React.useCallback((): Graph | null => currentRef.current, []);

  /** Remember the graph this session looks at (memory + storage) so a reload reopens it. */
  const remember = React.useCallback((graphId: string): void => {
    lastOpened.set(sessionId, graphId);
    const store = storageRef.current;
    if (store !== null) rememberLast(store, sessionId, graphId);
  }, [sessionId]);

  /** Adopt a graph loaded from the Host: clean, remembered, and checked for a newer draft to offer. */
  const adoptLoaded = React.useCallback((loaded: Graph): void => {
    savedRef.current = loaded;
    setPendingDraft(null);
    setGraphState(loaded);
    remember(loaded.id);
    const store = storageRef.current;
    if (store === null) return;
    const draft = readDraft(store, sessionId, loaded.id);
    if (draft !== null && isDraftNewer(draft, loaded)) setPendingDraft({ graph: loaded, draft });
  }, [sessionId, remember]);

  /**
   * A session that never opened a graph starts blank: a clean, empty untitled graph (no leave
   * prompts until the first edit). The user picks a saved graph from the picker when wanted.
   */
  const startBlank = React.useCallback((): Graph => {
    const created = createGraph(untitledName);
    savedRef.current = created; // clean until the first edit makes a new object
    setPendingDraft(null);
    setGraphState(created);
    remember(created.id);
    return created;
  }, [untitledName, remember]);

  const remove = React.useCallback(async (graphId: string): Promise<{ ok: true } | { ok: false; message: string }> => {
    const handle = rpcRef.current;
    if (handle === undefined) return { ok: false, message: 'ctx.connection.rpc is unavailable' };
    const result = await graphApi.delete(handle, graphId);
    if (!result.ok) return { ok: false, message: result.message };
    setSummaries((list) => list.filter((item) => item.id !== graphId));
    // Deleting the open graph: drop its draft and go blank. Another graph open meanwhile stays.
    const store = storageRef.current;
    if (store !== null) clearDraft(store, sessionId, graphId);
    if (currentRef.current?.id === graphId) {
      generation.current += 1;
      setOpeningId(null);
      setError(null);
      setPendingDraft(null);
      startBlank();
    }
    return { ok: true };
  }, [sessionId, startBlank]);

  const open = React.useCallback(async (graphId: string): Promise<void> => {
    const handle = rpcRef.current;
    if (handle === undefined) return;
    const gen = ++generation.current;
    setOpeningId(graphId);
    setLoading(true);
    const result = await graphApi.get(handle, graphId);
    if (gen !== generation.current) return;
    setLoading(false);
    setOpeningId(null);
    if (!result.ok) {
      setError(failure(result));
      return;
    }
    setError(null);
    adoptLoaded(result.value.graph);
  }, [adoptLoaded]);

  /**
   * List, then restore what this session had open: a saved graph (loaded from the Host, a newer
   * draft offered), a never-saved graph (blank start + its draft offered), or nothing remembered
   * (blank start). Never another session's "most recently saved" graph.
   */
  const reload = React.useCallback(async (): Promise<void> => {
    const handle = rpcRef.current;
    if (handle === undefined) {
      setLoading(false);
      setError({ code: 'NO_RPC', message: 'ctx.connection.rpc is unavailable' });
      return;
    }
    const gen = ++generation.current;
    setLoading(true);
    const listed = await graphApi.list(handle);
    if (gen !== generation.current) return;
    if (!listed.ok) {
      setLoading(false);
      setError(failure(listed));
      return;
    }
    const list = listed.value.graphs;
    setSummaries(list);
    setError(null);
    setLoading(false);
    const store = storageRef.current;
    const remembered = lastOpened.get(sessionId) ?? (store !== null ? readLast(store, sessionId) : null);
    if (remembered !== null && remembered !== undefined && list.some((item) => item.id === remembered)) {
      const loaded = await graphApi.get(handle, remembered);
      if (gen !== generation.current) return;
      if (!loaded.ok) {
        setError(failure(loaded));
        return;
      }
      adoptLoaded(loaded.value.graph);
      return;
    }
    startBlank();
    if (remembered !== null && remembered !== undefined && store !== null) {
      // The remembered graph was never saved: its draft is the only copy of that work.
      const orphan = readDraft(store, sessionId, remembered);
      if (orphan !== null) setPendingDraft({ graph: null, draft: orphan });
    }
  }, [sessionId, adoptLoaded, startBlank]);

  React.useEffect((): (() => void) => {
    void reload();
    // A later open / createNew / next mount supersedes this load's requests.
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  // Drafts: write (debounced) while dirty, clear once the graph is clean again.
  React.useEffect((): (() => void) | undefined => {
    if (graph === null || !dirty) return undefined;
    const timer = setTimeout(() => {
      const store = storageRef.current;
      if (store !== null) writeDraft(store, sessionId, graph);
    }, DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [graph, dirty, sessionId]);
  // The view unmounts on a tab switch: flush a pending (not yet debounced) edit so nothing is lost.
  React.useEffect((): (() => void) => () => {
    const g = currentRef.current;
    const store = storageRef.current;
    if (g !== null && g !== savedRef.current && store !== null) writeDraft(store, sessionId, g);
  }, [sessionId]);
  const cleanId = graph !== null && !dirty ? graph.id : null;
  const pendingId = pendingDraft?.draft.graph.id ?? null;
  React.useEffect((): void => {
    // Not while a newer draft for this very graph is waiting for the user's decision.
    if (cleanId === null || cleanId === pendingId) return;
    const store = storageRef.current;
    if (store !== null) clearDraft(store, sessionId, cleanId);
  }, [cleanId, pendingId, sessionId]);

  const createNew = React.useCallback((name: string): Graph => {
    const created = createGraph(name);
    generation.current += 1;
    setLoading(false);
    setOpeningId(null);
    setError(null);
    setPendingDraft(null);
    savedRef.current = null;
    setGraphState(created);
    remember(created.id);
    return created;
  }, [remember]);

  // Dirty is derived (see `savedRef`): an updater that returns the same graph leaves it untouched.
  const setGraph = React.useCallback((updater: (current: Graph) => Graph): void => {
    setGraphState((current) => (current === null ? current : updater(current)));
  }, []);

  /**
   * Store a graph through the Host. The saved list always reflects the Host afterwards; the
   * normalized copy replaces the current graph only when the graph that was saved is still current
   * (edits made meanwhile win). The draft is cleared only in that case — otherwise it is the newer copy.
   */
  const persist = React.useCallback(async (candidate: Graph): Promise<SaveOutcome> => {
    const handle = rpcRef.current;
    if (handle === undefined) return { ok: false, code: 'NO_RPC', message: 'ctx.connection.rpc is unavailable' };
    const gen = ++saveGeneration.current;
    // What the state held when the request left. A save is superseded only if the user edited the
    // graph MEANWHILE (the state moved on) — not merely because `candidate` is a fresh object built
    // from the state (2026-12-28 bug: every "save on run" with edited inputs looked superseded,
    // because the candidate never was the state's own reference, and the graph stayed dirty for good).
    const atStart = currentRef.current;
    setSaving(true);
    const result = await graphApi.save(handle, candidate);
    // Always release the button, even when a newer save superseded this one's reply.
    setSaving(false);
    if (gen !== saveGeneration.current) return { ok: false, code: 'SUPERSEDED', message: 'a newer save superseded this one', superseded: true };
    if (!result.ok) {
      setError(failure(result));
      return { ok: false, ...failure(result) };
    }
    const saved = result.value.graph;
    setError(null);
    setSummaries((list) => upsertSummary(list, saved));
    remember(saved.id);
    const moved = currentRef.current !== atStart && currentRef.current !== candidate;
    if (moved) return { ok: false, code: 'SUPERSEDED', message: 'the graph changed while saving', superseded: true };
    savedRef.current = saved;
    setPendingDraft(null);
    setGraphState(saved);
    const store = storageRef.current;
    if (store !== null) {
      clearDraft(store, sessionId, saved.id);
      if (candidate.id !== saved.id) clearDraft(store, sessionId, candidate.id);
    }
    return { ok: true, graph: saved, isNew: result.value.isNew };
  }, [sessionId, remember]);

  /**
   * `candidate` overrides the current graph: a rename applied through `setGraph` right before a save
   * has not re-rendered yet, so `currentRef.current` would still be the pre-rename object (the
   * concurrent root renders the update in a later task) and the Host would store the old name.
   */
  const save = React.useCallback((candidate?: Graph): Promise<SaveOutcome> => {
    const g = candidate ?? currentRef.current;
    if (g === null) return Promise.resolve({ ok: false, code: 'NO_GRAPH', message: 'no graph is open' });
    return persist(g);
  }, [persist]);

  const saveAs = React.useCallback((candidate?: Graph): Promise<SaveOutcome> => {
    const g = candidate ?? currentRef.current;
    if (g === null) return Promise.resolve({ ok: false, code: 'NO_GRAPH', message: 'no graph is open' });
    // The copy starts clean; the original keeps its own draft.
    const taken = summaries.map((item) => item.name);
    return persist(duplicateGraph(g, copyName(g.name, '副本', taken)));
  }, [persist, summaries]);

  const restoreGraph = React.useCallback((next: Graph): void => {
    setGraphState(next);
  }, []);

  const pendingRef = React.useRef(pendingDraft);
  pendingRef.current = pendingDraft;
  const restorePendingDraft = React.useCallback((): void => {
    const current = pendingRef.current;
    if (current === null) return;
    // The draft is unsaved work on top of the Host copy: that copy stays the clean reference
    // (`null` for a never-saved graph: there is nothing clean to fall back to).
    savedRef.current = current.graph;
    setGraphState(current.draft.graph);
    setPendingDraft(null);
  }, []);
  const discardPendingDraft = React.useCallback((): void => {
    const current = pendingRef.current;
    if (current !== null) {
      const store = storageRef.current;
      if (store !== null) clearDraft(store, sessionId, current.draft.graph.id);
    }
    setPendingDraft(null);
  }, [sessionId]);
  const discardCurrentDraft = React.useCallback((): void => {
    const g = currentRef.current;
    const store = storageRef.current;
    if (g !== null && store !== null) clearDraft(store, sessionId, g.id);
  }, [sessionId]);

  return {
    summaries, graph, openingId, dirty, loading, saving, error, pendingDraft,
    reload, open, createNew, remove, setGraph, restoreGraph, save, saveAs, restorePendingDraft, discardPendingDraft, discardCurrentDraft, current,
  };
}
