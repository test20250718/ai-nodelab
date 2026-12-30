/**
 * JSON round trip with schema validation and a version-migration hook.
 * Lenient where user data is concerned (missing arg fields fall back to catalog defaults,
 * dangling edges are dropped), strict about the envelope (schema must be known).
 */
import type { EscalationChain, EscalationLayer, Graph, GraphEdge, GraphNode, NodeArgs, NodeOp, PortAnchor } from './types.ts';
import { DEFAULT_CHAIN, GRAPH_SCHEMA, GraphError, validateChain } from './types.ts';
import { NODE_CATALOG, defaultAgentArgs, isNodeOp } from './catalog.ts';
import { createGraph, normalizeIds } from './graph.ts';
import { MAX_STEPS_LIMIT, SAFE_MAX_TOKENS } from './catalog.ts';

/**
 * Migrations keyed by the schema they upgrade FROM. Register future versions here:
 * `'ai-node.graph/1' → (value) => upgradedValue` once `/2` exists.
 */
export const MIGRATIONS: Readonly<Record<string, (value: unknown) => unknown>> = {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A wire attachment point as stored data: side must be one of the four, t a finite number in 0..1. */
function parsePortAnchor(raw: unknown): PortAnchor | undefined {
  if (!isRecord(raw)) return undefined;
  const side = raw.side;
  if (side !== 'left' && side !== 'right' && side !== 'top' && side !== 'bottom') return undefined;
  const t = raw.t;
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 1) return undefined;
  return { side, t };
}

/** Fill missing/invalid arg fields with catalog defaults so older or hand-edited graphs load. */
function mergeDefaultArgs(op: NodeOp, raw: unknown): NodeArgs {
  const defaults = NODE_CATALOG[op].defaultArgs();
  if (!isRecord(raw)) return defaults;
  const merged: Record<string, unknown> = { ...defaults };
  const defaultsRecord = defaults as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const fallback = defaultsRecord[key];
    if (fallback !== undefined && typeof fallback !== typeof value) continue;
    if (op === 'agent' && key === 'budget') {
      const budget = isRecord(value) ? { ...(defaults as { budget: object }).budget, ...value } : fallback;
      // Graphs saved before F67 may carry a per-request cap above what providers accept; clamp on
      // load so an old graph keeps running instead of failing validation (F67).
      const maxTokens = (budget as { maxTokens?: unknown }).maxTokens;
      if (typeof maxTokens === 'number' && maxTokens > SAFE_MAX_TOKENS) {
        (budget as { maxTokens: number }).maxTokens = SAFE_MAX_TOKENS;
      }
      // Same courtesy for a step budget above the hard cap (a typo'd zero): clamp on load.
      const maxSteps = (budget as { maxSteps?: unknown }).maxSteps;
      if (typeof maxSteps === 'number' && maxSteps > MAX_STEPS_LIMIT) {
        (budget as { maxSteps: number }).maxSteps = MAX_STEPS_LIMIT;
      }
      merged.budget = budget;
      continue;
    }
    // Graphs saved before the per-node supervisor config (S5-2) have no `supervisor` key: the
    // defaults above already hold the "no override" value, so only a well-shaped record replaces it.
    if (op === 'agent' && key === 'supervisor') {
      if (isRecord(value)) {
        merged.supervisor = {
          enabled: value.enabled === true,
          model: typeof value.model === 'string' ? value.model : '',
          notes: typeof value.notes === 'string' ? value.notes : '',
        };
      }
      continue;
    }
    // S11-4: `null` (follow the chain) or a non-negative number of minutes; anything else keeps the default.
    if (op === 'agent' && key === 'autoAnswerMinutes') {
      if (value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0)) merged.autoAnswerMinutes = value;
      continue;
    }
    merged[key] = value;
  }
  return merged as unknown as NodeArgs;
}

function parseNode(raw: unknown): GraphNode | undefined {
  if (!isRecord(raw) || !isNodeOp(raw.op)) return undefined;
  const pos: [number, number] = Array.isArray(raw.pos) && raw.pos.length === 2 && raw.pos.every((n) => typeof n === 'number')
    ? [raw.pos[0] as number, raw.pos[1] as number]
    : [0, 0];
  // Validated above: `op` is a NodeOp and `args` was produced by that op's defaults merge.
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    op: raw.op,
    pos,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : NODE_CATALOG[raw.op].label,
    args: mergeDefaultArgs(raw.op, raw.args),
  } as GraphNode;
}

/** Plain JSON object (deep clone) suitable for storage or the wire. */
export function toJSON(graph: Graph): unknown {
  return structuredClone(graph);
}

/** Parse and validate an unknown value into a `Graph`. Unknown schema → `BAD_SCHEMA`. */
export function fromJSON(value: unknown): Graph {
  if (!isRecord(value)) throw new GraphError('BAD_SCHEMA', '图必须是一个对象');
  let current: Record<string, unknown> = value;
  const seen = new Set<string>();
  while (current.schema !== GRAPH_SCHEMA) {
    const from = typeof current.schema === 'string' ? current.schema : '';
    if (seen.has(from)) throw new GraphError('BAD_SCHEMA', `图 schema 迁移成环：${from || '（缺失）'}`);
    seen.add(from);
    const migrate = MIGRATIONS[from];
    if (migrate === undefined) throw new GraphError('BAD_SCHEMA', `未知的图 schema：${from || '（缺失）'}`);
    const next = migrate(current);
    if (!isRecord(next)) throw new GraphError('BAD_SCHEMA', `迁移 ${from} 没有产生对象`);
    current = next;
  }
  const now = Date.now();
  const base = createGraph(typeof current.name === 'string' ? current.name : '未命名图', now);
  const nodes: GraphNode[] = [];
  for (const rawNode of Array.isArray(current.nodes) ? current.nodes : []) {
    const node = parseNode(rawNode);
    if (node !== undefined) nodes.push(node);
  }
  const edges = (Array.isArray(current.edges) ? current.edges : [])
    .filter(isRecord)
    .filter((edge) => typeof edge.from === 'string' && typeof edge.to === 'string')
    .map((edge) => {
      const out: GraphEdge = { id: typeof edge.id === 'string' ? edge.id : '', from: edge.from as string, to: edge.to as string };
      // Attachment points are optional and only visual (S8-1): a malformed one is dropped, never fatal.
      const fromPort = parsePortAnchor(edge.fromPort);
      const toPort = parsePortAnchor(edge.toPort);
      if (fromPort !== undefined) out.fromPort = fromPort;
      if (toPort !== undefined) out.toPort = toPort;
      return out;
    });
  const chain = isRecord(current.chain) ? parseChain(current.chain) : undefined;
  const graph: Graph = {
    schema: GRAPH_SCHEMA,
    id: typeof current.id === 'string' && current.id.length > 0 ? current.id : base.id,
    name: base.name,
    nodes,
    edges,
    createdAt: typeof current.createdAt === 'number' ? current.createdAt : now,
    updatedAt: typeof current.updatedAt === 'number' ? current.updatedAt : now,
    // A per-graph chain override (S6-2); absent on graphs saved before it, and dropped when malformed
    // so one bad hand edit never makes the whole graph unreadable.
    ...(chain === undefined ? {} : { chain }),
  };
  return normalizeIds(graph);
}

/** Lenient read of a chain override: known shapes only; a chain that fails `validateChain` is dropped. */
function parseChain(raw: Record<string, unknown>): EscalationChain | undefined {
  const layers: EscalationLayer[] = [];
  for (const item of Array.isArray(raw.layers) ? raw.layers : []) {
    if (!isRecord(item)) continue;
    if (item.kind === 'ai') {
      layers.push({ kind: 'ai', model: typeof item.model === 'string' ? item.model : '', role: typeof item.role === 'string' ? item.role : '' });
    } else if (item.kind === 'human') {
      layers.push({ kind: 'human' });
    }
  }
  const autoAnswerMinutes = raw.autoAnswerMinutes;
  const minutes = autoAnswerMinutes === null || (typeof autoAnswerMinutes === 'number' && Number.isInteger(autoAnswerMinutes) && autoAnswerMinutes >= 0)
    ? autoAnswerMinutes
    : undefined;
  const chain: EscalationChain = { maxEscalations: typeof raw.maxEscalations === 'number' ? raw.maxEscalations : DEFAULT_CHAIN.maxEscalations, layers, ...(minutes === undefined ? {} : { autoAnswerMinutes: minutes }) };
  return validateChain(chain).length === 0 ? chain : undefined;
}

export function serialize(graph: Graph): string {
  return JSON.stringify(toJSON(graph));
}

export function parse(text: string): Graph {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new GraphError('BAD_SCHEMA', `不是合法的 JSON：${(error as Error).message}`);
  }
  return fromJSON(value);
}

/** Schema tag of a multi-graph export file (`{ schema, exportedAt, graphs: [...] }`). */
export const BUNDLE_SCHEMA = 'ai-node.graphs/1';

/** A whole-library export: every graph in its `toJSON` form, with the time it was taken. */
export function toBundle(graphs: readonly Graph[], now: number = Date.now()): { schema: string; exportedAt: number; graphs: unknown[] } {
  return { schema: BUNDLE_SCHEMA, exportedAt: now, graphs: graphs.map((graph) => toJSON(graph)) };
}

/**
 * Parse a pasted/opened document that is either one graph or a bundle (2026-12-28 export/import
 * round-trip). Returns the graphs (lenient `fromJSON` each) and how many entries were unreadable.
 */
export function parseBundle(text: string): { graphs: Graph[]; skipped: number } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new GraphError('BAD_SCHEMA', `不是合法的 JSON：${(error as Error).message}`);
  }
  if (isRecord(value) && value.schema === BUNDLE_SCHEMA && Array.isArray(value.graphs)) {
    const graphs: Graph[] = [];
    let skipped = 0;
    for (const entry of value.graphs) {
      if (!isRecord(entry) || !Array.isArray(entry.nodes)) { skipped++; continue; }
      try { graphs.push(fromJSON(entry)); } catch { skipped++; }
    }
    return { graphs, skipped };
  }
  return { graphs: [fromJSON(value)], skipped: 0 };
}
