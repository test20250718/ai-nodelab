/**
 * QueueStore: durable requirement queues in a `dsh-storage-domain` KV domain (S11-1).
 *
 * One record per queue, holding its items; every change rewrites the record at once (queue
 * records are small and change rarely, so there is no throttling) and notifies subscribers.
 * Same table port as the other stores, so the unit test uses an in-memory double.
 */
import type { Queue } from '../shared/queue-types.ts';
import { loadDshModule } from './dsh-modules.ts';
import type { StorageDomainFacility } from './graph-store.ts';

/** Domain names must match `/^[a-z][a-z0-9_]*$/` (defineDomain rejects anything else). */
export const QUEUE_DOMAIN_NAME = 'ai_node_queues' as const;
export const QUEUE_DOMAIN_VERSION = 1 as const;
export const QUEUE_DOMAIN_TABLE = 'queues' as const;
export const QUEUE_SCHEMA = 'ai-node.queue/1' as const;

export interface QueueRecord {
  schema: typeof QUEUE_SCHEMA;
  updatedAt: number;
  queue: unknown;
}

/** The slice of `KvTable<string, QueueRecord>` the store needs (mirrors dsh-storage-domain's KvTable). */
export interface QueueTable {
  get(key: string): QueueRecord | undefined;
  entries(): IterableIterator<[string, QueueRecord]>;
  readonly size: number;
  put(key: string, value: QueueRecord): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface QueueStoreDeps {
  table: QueueTable;
  close(): Promise<void>;
  now?: () => number;
}

export type QueueListener = (queue: Queue) => void;

interface ZodLike {
  object(shape: Record<string, unknown>): unknown;
  literal(value: unknown): unknown;
  number(): unknown;
  string(): unknown;
  unknown(): unknown;
  record(key: unknown, value: unknown): unknown;
}
interface StorageDomainModule {
  defineDomain(spec: unknown): unknown;
  domainTable(schema: unknown): unknown;
}
interface StorageDomainHandle {
  table(name: string): unknown;
  close(): Promise<void>;
}

export class QueueStore {
  private readonly deps: QueueStoreDeps;
  private readonly queues = new Map<string, Queue>();
  private readonly listeners = new Set<QueueListener>();
  private readonly now: () => number;

  private constructor(deps: QueueStoreDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    for (const [id, record] of deps.table.entries()) {
      const queue = readRecord(record);
      if (queue !== undefined) this.queues.set(id, queue);
    }
  }

  static async open(storageDomain: StorageDomainFacility, log?: (line: string) => void): Promise<QueueStore> {
    const [domain, zod] = await Promise.all([
      loadDshModule<StorageDomainModule>('@deepseek-ai/dsh-storage-domain'),
      loadDshModule<{ z: ZodLike }>('zod'),
    ]);
    const spec = domain.defineDomain({
      name: QUEUE_DOMAIN_NAME,
      version: QUEUE_DOMAIN_VERSION,
      tables: {
        [QUEUE_DOMAIN_TABLE]: domain.domainTable(zod.z.object({
          schema: zod.z.literal(QUEUE_SCHEMA),
          updatedAt: zod.z.number(),
          queue: zod.z.record(zod.z.string(), zod.z.unknown()),
        })),
      },
    });
    const handle = (await storageDomain.open(spec)) as StorageDomainHandle;
    return QueueStore.fromTable({ table: handle.table(QUEUE_DOMAIN_TABLE) as QueueTable, close: () => handle.close() }, log);
  }

  /** Construct over an existing table (tests, probes); loads persisted queues like `open` does. */
  static fromTable(deps: QueueStoreDeps, log?: (line: string) => void): QueueStore {
    const store = new QueueStore(deps);
    log?.(`domain ${QUEUE_DOMAIN_NAME} v${QUEUE_DOMAIN_VERSION} opened (table ${QUEUE_DOMAIN_TABLE}, ${store.size} record(s))`);
    return store;
  }

  get size(): number {
    return this.queues.size;
  }

  /** Oldest first: a stable order for the scheduler's sweep. */
  list(): Queue[] {
    return [...this.queues.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  listBySession(sessionId: string): Queue[] {
    return this.list().filter((queue) => queue.sessionId === sessionId);
  }

  get(id: string): Queue | undefined {
    return this.queues.get(id);
  }

  /** Persist a new queue and notify. */
  async create(queue: Omit<Queue, 'createdAt' | 'updatedAt'>): Promise<Queue> {
    const now = this.now();
    const created: Queue = { ...queue, createdAt: now, updatedAt: now };
    this.queues.set(created.id, created);
    await this.deps.table.put(created.id, { schema: QUEUE_SCHEMA, updatedAt: now, queue: structuredClone(created) });
    this.notify(created);
    return created;
  }

  /** Replace the whole record (items included), stamp `updatedAt`, persist and notify. */
  async put(queue: Queue): Promise<Queue> {
    const updatedAt = this.now();
    const next: Queue = { ...queue, updatedAt };
    this.queues.set(next.id, next);
    await this.deps.table.put(next.id, { schema: QUEUE_SCHEMA, updatedAt, queue: structuredClone(next) });
    this.notify(next);
    return next;
  }

  /** false when the id is unknown. */
  async delete(id: string): Promise<boolean> {
    this.queues.delete(id);
    return this.deps.table.delete(id);
  }

  subscribe(listener: QueueListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): Promise<void> {
    this.listeners.clear();
    return this.deps.close();
  }

  private notify(queue: Queue): void {
    for (const listener of this.listeners) {
      try {
        listener(queue);
      } catch (error) {
        console.error('[ai-node] queue listener threw', error);
      }
    }
  }
}

/** Lenient read: a record that is not a queue is skipped, never fatal. */
function readRecord(record: QueueRecord): Queue | undefined {
  const queue = record.queue as Partial<Queue> | null | undefined;
  if (typeof queue !== 'object' || queue === null) return undefined;
  if (typeof queue.id !== 'string' || !Array.isArray(queue.items)) return undefined;
  return queue as Queue;
}
