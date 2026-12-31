/**
 * RunStore: durable Run records in the `ai_node_runs` storage domain, with change notification.
 *
 * Writes are coalesced: `patch()` updates memory immediately and notifies subscribers, while the
 * domain write is throttled (default 200 ms) unless the run's overall `status` changed or the
 * caller forces a flush. `flushAll()` is awaited by the disposer so nothing is lost on unload.
 */
import type { Graph, NodeId } from '../../../graph-model/src/index.ts';
import { DEFAULT_CHAIN, initialNodes, newRunId, summarizeRun } from '../shared/run-types.ts';
import type { NodeRun, Run, RunStatus, RunSummary } from '../shared/run-types.ts';
import { loadDshModule } from './dsh-modules.ts';

export const RUN_DOMAIN_NAME = 'ai_node_runs' as const;
export const RUN_DOMAIN_VERSION = 1 as const;
export const RUN_DOMAIN_TABLE = 'runs' as const;

export type RunListener = (run: Run) => void;

/** The slice of `KvTable<string, unknown>` the store needs. */
export interface RunTable {
  get(key: string): unknown;
  entries(): IterableIterator<[string, unknown]>;
  readonly size: number;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface RunStoreDeps {
  table: RunTable;
  close(): Promise<void>;
  now?: () => number;
  throttleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface ZodLike {
  object(shape: Record<string, unknown>): unknown;
  number(): unknown;
  string(): unknown;
  unknown(): unknown;
  record(key: unknown, value: unknown): unknown;
  literal(value: unknown): unknown;
}
interface StorageDomainModule {
  defineDomain(spec: unknown): unknown;
  domainTable(schema: unknown): unknown;
}
interface StorageDomainHandle {
  table(name: string): unknown;
  close(): Promise<void>;
}
export interface StorageDomainFacility {
  open(spec: unknown): Promise<unknown>;
}

export interface CreateRunInput {
  graph: Graph;
  sessionId: string;
  inputs?: Record<NodeId, string>;
  chain?: Run['chain'];
  /** S11-1: the queue item this run serves, if any. */
  origin?: Run['origin'];
  /** S11-5: the batch context block for a queue's run. */
  context?: string;
}

export class RunStore {
  private readonly deps: RunStoreDeps;
  private readonly runs = new Map<string, Run>();
  private readonly listeners = new Set<RunListener>();
  private readonly dirty = new Map<string, NodeJS.Timeout>();
  private closed = false;

  private constructor(deps: RunStoreDeps) {
    this.deps = deps;
  }

  static async open(storageDomain: StorageDomainFacility, log?: (line: string) => void): Promise<RunStore> {
    const [domain, zod] = await Promise.all([
      loadDshModule<StorageDomainModule>('@deepseek-ai/dsh-storage-domain'),
      loadDshModule<{ z: ZodLike }>('zod'),
    ]);
    const spec = domain.defineDomain({
      name: RUN_DOMAIN_NAME,
      version: RUN_DOMAIN_VERSION,
      tables: {
        [RUN_DOMAIN_TABLE]: domain.domainTable(zod.z.object({
          schema: zod.z.literal('ai-node.run/1'),
          updatedAt: zod.z.number(),
          run: zod.z.record(zod.z.string(), zod.z.unknown()),
        })),
      },
    });
    const handle = (await storageDomain.open(spec)) as StorageDomainHandle;
    return RunStore.fromTable({ table: handle.table(RUN_DOMAIN_TABLE) as RunTable, close: () => handle.close() }, log);
  }

  /** Construct over an existing table (tests, probes). Loads persisted runs like `open` does. */
  static fromTable(deps: RunStoreDeps, log?: (line: string) => void): RunStore {
    const store = new RunStore(deps);
    store.loadAll();
    log?.(`domain ${RUN_DOMAIN_NAME} v${RUN_DOMAIN_VERSION} opened (${store.size} run(s))`);
    return store;
  }

  get size(): number {
    return this.runs.size;
  }

  /** Mark runs that were live when the process stopped as paused (S6-3 completes recovery). */
  private loadAll(): void {
    for (const [id, record] of this.deps.table.entries()) {
      const run = (record as { run?: unknown }).run;
      if (typeof run !== 'object' || run === null) continue;
      const parsed = run as Run;
      // S11-3: a run found `running` was cut off by the previous process, not paused by the human.
      if (parsed.status === 'running') {
        parsed.status = 'paused';
        parsed.pausedBy = 'system';
      }
      this.runs.set(id, parsed);
    }
  }

  close(): Promise<void> {
    this.closed = true;
    for (const handle of this.dirty.values()) this.deps.clearTimer?.(handle);
    this.dirty.clear();
    this.listeners.clear();
    return this.deps.close();
  }

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  create(input: CreateRunInput): Run {
    const now = (this.deps.now ?? Date.now)();
    const run: Run = {
      id: newRunId(),
      graphId: input.graph.id,
      graphName: input.graph.name,
      graphSnapshot: structuredClone(input.graph),
      sessionId: input.sessionId,
      status: 'running',
      inputs: { ...(input.inputs ?? {}) },
      nodes: initialNodes(input.graph),
      chain: input.chain ?? structuredClone(DEFAULT_CHAIN),
      startedAt: now,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.context === undefined ? {} : { context: input.context }),
    };
    this.runs.set(run.id, run);
    this.persist(run, true);
    this.notify(run);
    return run;
  }

  get(id: string): Run | undefined {
    return this.runs.get(id);
  }

  listBySession(sessionId: string): RunSummary[] {
    const out: RunSummary[] = [];
    for (const run of this.runs.values()) if (run.sessionId === sessionId) out.push(summarizeRun(run));
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Every run record, oldest first (the Runner scans it for interrupted runs on startup; S6-3). */
  listAll(): Run[] {
    return [...this.runs.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  /** Latest run of a session regardless of status (S4-2 auto-loads it when the view opens). */
  latestBySession(sessionId: string): Run | undefined {
    let latest: Run | undefined;
    for (const run of this.runs.values()) {
      if (run.sessionId !== sessionId) continue;
      if (latest === undefined || run.startedAt > latest.startedAt) latest = run;
    }
    return latest;
  }

  isSessionBusy(sessionId: string): boolean {
    // A paused run still owns its session (S6-3): two runs of one session would race on child names.
    for (const run of this.runs.values()) if (run.sessionId === sessionId && (run.status === 'running' || run.status === 'paused')) return true;
    return false;
  }

  /** Shallow-merge run fields and replace whole node records; notifies and (throttled) persists. */
  patch(id: string, patch: Partial<Omit<Run, 'id' | 'graphSnapshot'>>, options: { immediate?: boolean } = {}): Run | undefined {
    const run = this.runs.get(id);
    if (run === undefined) return undefined;
    const statusChanged = patch.status !== undefined && patch.status !== run.status;
    const next: Run = { ...run, ...patch };
    // A field set to `undefined` is removed (S11-3: `resume` clears `pausedBy` that way).
    for (const key of Object.keys(patch) as (keyof Run)[]) {
      if (key !== 'graphSnapshot' && (patch as Partial<Record<keyof Run, unknown>>)[key] === undefined) delete (next as Partial<Record<keyof Run, unknown>>)[key];
    }
    if (patch.nodes !== undefined) next.nodes = { ...run.nodes, ...patch.nodes };
    this.runs.set(id, next);
    this.persist(next, options.immediate ?? statusChanged);
    this.notify(next);
    return next;
  }

  patchNode(id: string, nodeId: NodeId, nodePatch: Partial<NodeRun>, options: { immediate?: boolean } = {}): Run | undefined {
    const run = this.runs.get(id);
    if (run === undefined) return undefined;
    const current = run.nodes[nodeId] ?? { status: 'pending', steps: 0, escalations: [] };
    return this.patch(id, { nodes: { [nodeId]: { ...current, ...nodePatch } } }, options);
  }

  /** Write everything dirty right now (called by the disposer). */
  async flushAll(): Promise<void> {
    const pending = [...this.dirty.keys()];
    for (const id of pending) await this.flush(id);
  }

  async flush(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (run === undefined) return;
    const handle = this.dirty.get(id);
    if (handle !== undefined) {
      this.deps.clearTimer?.(handle);
      this.dirty.delete(id);
    }
    await this.deps.table.put(id, { schema: 'ai-node.run/1', updatedAt: (this.deps.now ?? Date.now)(), run: structuredClone(run) });
  }

  private persist(run: Run, immediate: boolean): void {
    if (this.closed) return;
    const pending = this.dirty.get(run.id);
    if (immediate) {
      if (pending !== undefined) this.deps.clearTimer?.(pending);
      this.dirty.delete(run.id);
      // A failed write must surface in the log, never as an unhandled rejection.
      void this.flush(run.id).catch((error) => console.error('[ai-node] run persist failed', error));
      return;
    }
    if (pending !== undefined) return;
    const handle = (this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)))(() => {
      this.dirty.delete(run.id);
      void this.flush(run.id).catch((error) => console.error('[ai-node] run persist failed', error));
    }, this.deps.throttleMs ?? 200);
    this.dirty.set(run.id, handle as NodeJS.Timeout);
  }

  private notify(run: Run): void {
    for (const listener of this.listeners) {
      try {
        listener(run);
      } catch (error) {
        console.error('[ai-node] run listener threw', error);
      }
    }
  }
}

export type { Run, RunStatus };
