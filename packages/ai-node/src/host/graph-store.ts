/**
 * GraphStore: durable graph definitions in a `dsh-storage-domain` KV domain.
 *
 * Reads are synchronous from the domain's validated in-memory state; writes are durable before
 * they resolve (docs/03 F11 — plugin data lives in storage, never in session events). The store
 * depends only on a small table port so the unit test can use an in-memory double; `open()`
 * wires the real domain through the running installation's `dsh-storage-domain` + `zod` (F36).
 */
import {
  addNode,
  connect,
  createGraph,
  fromJSON,
  toJSON,
  updateNode,
} from '../../../graph-model/src/index.ts';
import type { Graph, NodeOp, Result } from '../../../graph-model/src/index.ts';
import { loadDshModule } from './dsh-modules.ts';

/** Domain names must match `/^[a-z][a-z0-9_]*$/` (defineDomain rejects anything else). */
export const DOMAIN_NAME = 'ai_node_graphs' as const;
export const DOMAIN_VERSION = 1 as const;
export const DOMAIN_TABLE = 'graphs' as const;

/** The durable record. `graph` is validated leniently by `fromJSON` on every read. */
export interface GraphRecord {
  schema: string;
  updatedAt: number;
  graph: unknown;
}

export interface GraphSummary {
  id: string;
  name: string;
  nodeCount: number;
  updatedAt: number;
}

/** The slice of `KvTable<string, GraphRecord>` the store needs (mirrors dsh-storage-domain's KvTable). */
export interface GraphTable {
  get(key: string): GraphRecord | undefined;
  entries(): IterableIterator<[string, GraphRecord]>;
  readonly size: number;
  put(key: string, value: GraphRecord): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface GraphStoreDeps {
  table: GraphTable;
  close(): Promise<void>;
  now?: () => number;
}

/** Minimal shapes of the two DSH modules `open()` needs (resolved at runtime, docs/03 F36). */
interface ZodLike {
  object(shape: Record<string, unknown>): unknown;
  string(): unknown;
  number(): unknown;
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
export interface StorageDomainFacility {
  open(spec: unknown): Promise<unknown>;
}

function ok<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

/** The sample graph written when the domain is empty, so a first-time user has something to open. */
export function seedGraph(now: number = Date.now()): Graph {
  let g = createGraph('示例：需求分析 → 方案', now);
  const ids: string[] = [];
  for (const op of ['input', 'agent', 'agent', 'output'] as NodeOp[]) {
    const added = ok(addNode(g, op, [ids.length * 220, 40], now));
    g = added.graph;
    ids.push(added.node.id);
  }
  const setAgent = (id: string, title: string, role: string, task: string): void => {
    const node = g.nodes.find((n) => n.id === id);
    if (node?.op !== 'agent') throw new Error(`seed: ${id} is not an agent`);
    g = updateNode(g, id, { title, args: { ...node.args, role, task } }, now);
  };
  setAgent(ids[1] as string, '分析需求', '你是一名资深需求分析师。', '根据 {{n1}} 列出关键需求点、约束和风险，给出结构化的需求清单。');
  setAgent(ids[2] as string, '制定方案', '你是一名资深解决方案架构师。', '基于需求清单 {{n2}} 制定可执行的实施方案，分步骤、注明依赖与验收标准。');
  const input = g.nodes.find((n) => n.id === ids[0]);
  if (input?.op === 'input') g = updateNode(g, ids[0] as string, { args: { ...input.args, placeholder: '描述你要完成的任务…' } }, now);
  for (let i = 1; i < ids.length; i++) g = ok(connect(g, ids[i - 1] as string, ids[i] as string, now));
  return g;
}

export class GraphStore {
  private readonly deps: GraphStoreDeps;

  private constructor(deps: GraphStoreDeps) {
    this.deps = deps;
  }

  /** Open the `aiNodeGraphs` domain through the running installation's storage-domain facility. */
  static async open(storageDomain: StorageDomainFacility, log?: (line: string) => void): Promise<GraphStore> {
    const [domain, zod] = await Promise.all([
      loadDshModule<StorageDomainModule>('@deepseek-ai/dsh-storage-domain'),
      loadDshModule<{ z: ZodLike }>('zod'),
    ]);
    const spec = domain.defineDomain({
      name: DOMAIN_NAME,
      version: DOMAIN_VERSION,
      tables: {
        [DOMAIN_TABLE]: domain.domainTable(
          zod.z.object({
            schema: zod.z.string(),
            updatedAt: zod.z.number(),
            graph: zod.z.record(zod.z.string(), zod.z.unknown()),
          }),
        ),
      },
    });
    const handle = (await storageDomain.open(spec)) as StorageDomainHandle;
    const table = handle.table(DOMAIN_TABLE) as GraphTable;
    log?.(`domain ${DOMAIN_NAME} v${DOMAIN_VERSION} opened (table ${DOMAIN_TABLE}, ${table.size} record(s))`);
    return new GraphStore({ table, close: () => handle.close() });
  }

  /** In-memory construction for tests and probes. */
  static fromTable(deps: GraphStoreDeps): GraphStore {
    return new GraphStore(deps);
  }

  close(): Promise<void> {
    return this.deps.close();
  }

  get size(): number {
    return this.deps.table.size;
  }

  /** Summaries sorted by most recently updated first. Unreadable records are skipped. */
  list(): GraphSummary[] {
    const out: GraphSummary[] = [];
    for (const [, record] of this.deps.table.entries()) {
      const graph = readRecord(record);
      if (graph === undefined) continue;
      out.push({ id: graph.id, name: graph.name, nodeCount: graph.nodes.length, updatedAt: record.updatedAt });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Graph | undefined {
    const record = this.deps.table.get(id);
    return record === undefined ? undefined : readRecord(record);
  }

  /** Normalize (lenient round trip), stamp `updatedAt`, persist. Drafts with issues are allowed. */
  async save(graph: Graph): Promise<Graph> {
    const normalized = fromJSON(toJSON(graph));
    const updatedAt = (this.deps.now ?? Date.now)();
    const stamped: Graph = { ...normalized, updatedAt };
    await this.deps.table.put(normalized.id, { schema: normalized.schema, updatedAt, graph: toJSON(stamped) });
    return stamped;
  }

  /** false when the id is unknown. */
  async delete(id: string): Promise<boolean> {
    return this.deps.table.delete(id);
  }

  /** Write the sample graph when the domain is empty. Returns the seeded id, or undefined when not empty. */
  async ensureSeed(): Promise<string | undefined> {
    if (this.deps.table.size > 0) return undefined;
    return (await this.save(seedGraph((this.deps.now ?? Date.now)()))).id;
  }
}

function readRecord(record: GraphRecord): Graph | undefined {
  try {
    return fromJSON(record.graph);
  } catch {
    return undefined;
  }
}
