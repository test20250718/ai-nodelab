/**
 * Immutable graph operations, ported from the reference project's `node_graph.rs:661-870`.
 * Every operation returns a new `Graph`; nothing is mutated in place (React state / undo friendly).
 */
import type { EdgeId, EscalationChain, Graph, GraphEdge, GraphNode, NodeId, NodeOp, PortAnchor, Result } from './types.ts';
import { GRAPH_SCHEMA, GraphError, err, ok } from './types.ts';
import { NODE_CATALOG, specOf } from './catalog.ts';

/** Numeric-aware id order: n2 < n10, otherwise lexicographic. Used for stable upstream ordering. */
export function compareIds(a: string, b: string): number {
  const na = /^n(\d+)$/.exec(a);
  const nb = /^n(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `g_` + base36 timestamp + 4 random base36 chars; injectable for tests. */
export function newGraphId(now: number = Date.now(), random: () => number = Math.random): string {
  const rand = Array.from({ length: 4 }, () => Math.floor(random() * 36).toString(36)).join('');
  return `g_${now.toString(36)}${rand}`;
}

export function createGraph(name = '未命名图', now: number = Date.now(), random?: () => number): Graph {
  return {
    schema: GRAPH_SCHEMA,
    id: newGraphId(now, random),
    name,
    nodes: [],
    edges: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function clone(graph: Graph): Graph {
  return structuredClone(graph);
}

function maxNumericSuffix(ids: readonly string[], prefix: string): number {
  let max = 0;
  for (const id of ids) {
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
}

/** Next free node id (`n1`, `n2`, …) = max existing numeric suffix + 1. */
export function nextNodeId(graph: Graph): NodeId {
  return `n${maxNumericSuffix(graph.nodes.map((node) => node.id), 'n') + 1}`;
}

export function nextEdgeId(graph: Graph): string {
  return `e${maxNumericSuffix(graph.edges.map((edge) => edge.id), 'e') + 1}`;
}

function touch(graph: Graph, patch: Partial<Pick<Graph, 'nodes' | 'edges' | 'name'>>, now: number): Graph {
  return { ...graph, ...patch, updatedAt: now };
}

export interface AddNodeResult {
  graph: Graph;
  node: GraphNode;
}

/** Add a node with catalog default args and the catalog label as title. Unknown op → error result. */
export function addNode(
  graph: Graph,
  op: NodeOp,
  pos: [number, number],
  now: number = Date.now(),
): Result<AddNodeResult> {
  if (!(op in NODE_CATALOG)) return err(new GraphError('BAD_TYPE', `unknown node type ${String(op)}`));
  const spec = specOf(op);
  // The one controlled cast: `spec.defaultArgs()` is typed for `op`, the union cannot know that.
  const node: GraphNode = { id: nextNodeId(graph), op, pos: [pos[0], pos[1]], title: spec.label, args: spec.defaultArgs() } as GraphNode;
  return ok({ graph: touch(graph, { nodes: [...graph.nodes, node] }, now), node });
}

/** Remove a node and every edge touching it. Unknown id is a no-op. */
export function removeNode(graph: Graph, nodeId: NodeId, now: number = Date.now()): Graph {
  if (!graph.nodes.some((node) => node.id === nodeId)) return graph;
  return touch(graph, {
    nodes: graph.nodes.filter((node) => node.id !== nodeId),
    edges: graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
  }, now);
}

/** Remove one edge. Unknown id is a no-op. */
export function removeEdge(graph: Graph, edgeId: string, now: number = Date.now()): Graph {
  if (!graph.edges.some((edge) => edge.id === edgeId)) return graph;
  return touch(graph, { edges: graph.edges.filter((edge) => edge.id !== edgeId) }, now);
}

export type NodePatch = Partial<Pick<GraphNode, 'pos' | 'title' | 'args'>>;

/** Shallow-merge node fields (caller merges `args` itself). Unknown id is a no-op. `op` is fixed. */
export function updateNode(graph: Graph, nodeId: NodeId, patch: NodePatch, now: number = Date.now()): Graph {
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    changed = true;
    const next = {
      ...node,
      ...(patch.pos !== undefined ? { pos: [patch.pos[0], patch.pos[1]] as [number, number] } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.args !== undefined ? { args: patch.args } : {}),
    };
    // Callers narrow by `op` before touching `args`; the spread above keeps `op` intact.
    return next as GraphNode;
  });
  return changed ? touch(graph, { nodes }, now) : graph;
}

export function renameGraph(graph: Graph, name: string, now: number = Date.now()): Graph {
  return name === graph.name ? graph : touch(graph, { name }, now);
}

/** Set (`chain`) or clear (`undefined`) this graph's escalation-chain override (docs/01 D4, S6-2). */
export function setChain(graph: Graph, chain: EscalationChain | undefined, now: number = Date.now()): Graph {
  const current = graph.chain;
  const same = current === undefined ? chain === undefined : chain !== undefined && JSON.stringify(current) === JSON.stringify(chain);
  if (same) return graph;
  const { chain: _dropped, ...rest } = graph;
  return touch((chain === undefined ? rest : { ...rest, chain }) as Graph, {}, now);
}

/** Incoming edges of `nodeId`, sorted by upstream node id (ascending, numeric-aware). */
export function upstreamOf(graph: Graph, nodeId: NodeId): GraphEdge[] {
  return graph.edges
    .filter((edge) => edge.to === nodeId)
    .sort((a, b) => compareIds(a.from, b.from));
}

/** Outgoing edges of `nodeId`, sorted by downstream node id. */
export function downstreamOf(graph: Graph, nodeId: NodeId): GraphEdge[] {
  return graph.edges
    .filter((edge) => edge.from === nodeId)
    .sort((a, b) => compareIds(a.to, b.to));
}

export function upstreamNodes(graph: Graph, nodeId: NodeId): GraphNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  return upstreamOf(graph, nodeId)
    .map((edge) => byId.get(edge.from))
    .filter((node): node is GraphNode => node !== undefined);
}

export function downstreamNodes(graph: Graph, nodeId: NodeId): GraphNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  return downstreamOf(graph, nodeId)
    .map((edge) => byId.get(edge.to))
    .filter((node): node is GraphNode => node !== undefined);
}

/** Can `a` reach `b` along outgoing edges? `a === b` counts as reachable (reference `reaches`). */
export function reaches(graph: Graph, a: NodeId, b: NodeId): boolean {
  if (a === b) return true;
  const stack = [a];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const current = stack.pop() as NodeId;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of graph.edges) {
      if (edge.from !== current) continue;
      if (edge.to === b) return true;
      stack.push(edge.to);
    }
  }
  return false;
}

/**
 * Connect `from`'s output socket to `to`'s input socket.
 * Rejects, in order: self loop, missing nodes, socket/op type mismatches, duplicates, cycles.
 */
export function connect(graph: Graph, from: NodeId, to: NodeId, now: number = Date.now()): Result<Graph> {
  if (from === to) return err(new GraphError('SELF_LOOP', '不能连接到自己'));
  const source = graph.nodes.find((node) => node.id === from);
  const target = graph.nodes.find((node) => node.id === to);
  if (source === undefined || target === undefined) return err(new GraphError('NODE_NOT_FOUND', '节点不存在'));
  const sourceSpec = specOf(source.op);
  const targetSpec = specOf(target.op);
  if (!sourceSpec.hasOutput) return err(new GraphError('BAD_TYPE', `「${sourceSpec.label}」没有输出端口`));
  if (targetSpec.maxInputs === 0) return err(new GraphError('BAD_TYPE', `「${targetSpec.label}」没有输入端口`));
  if (graph.edges.some((edge) => edge.from === from && edge.to === to)) {
    return err(new GraphError('DUPLICATE', '这两个节点已经连接'));
  }
  if (reaches(graph, to, from)) return err(new GraphError('CYCLE', '会形成环'));
  const edge: GraphEdge = { id: nextEdgeId(graph), from, to };
  return ok(touch(graph, { edges: [...graph.edges, edge] }, now));
}

/** Remove the edge from → to if present. */
export function disconnect(graph: Graph, from: NodeId, to: NodeId, now: number = Date.now()): Graph {
  if (!graph.edges.some((edge) => edge.from === from && edge.to === to)) return graph;
  return touch(graph, { edges: graph.edges.filter((edge) => !(edge.from === from && edge.to === to)) }, now);
}

/**
 * Pin (or unpin) where a wire meets its cards (S8-1): `undefined` clears a side back to "auto".
 * Returns the same graph when nothing changes.
 */
export function setEdgePorts(graph: Graph, edgeId: EdgeId, ports: { fromPort?: PortAnchor | undefined; toPort?: PortAnchor | undefined }, now: number = Date.now()): Graph {
  const edge = graph.edges.find((item) => item.id === edgeId);
  if (edge === undefined) return graph;
  const fromPort = 'fromPort' in ports ? ports.fromPort : edge.fromPort;
  const toPort = 'toPort' in ports ? ports.toPort : edge.toPort;
  if (fromPort === edge.fromPort && toPort === edge.toPort) return graph;
  const { fromPort: _f, toPort: _t, ...rest } = edge;
  const next: GraphEdge = { ...rest, ...(fromPort === undefined ? {} : { fromPort }), ...(toPort === undefined ? {} : { toPort }) };
  return touch(graph, { edges: graph.edges.map((item) => (item.id === edgeId ? next : item)) }, now);
}

/**
 * Repair identities after deserialization: assign missing or duplicate node/edge ids and drop
 * edges that reference unknown nodes. Returns the same reference when nothing changes.
 */
export function normalizeIds(graph: Graph): Graph {
  const seenNodes = new Set<NodeId>();
  let counter = maxNumericSuffix(graph.nodes.map((node) => node.id), 'n');
  let nodesChanged = false;
  const nodes = graph.nodes.map((node) => {
    if (typeof node.id === 'string' && node.id.length > 0 && !seenNodes.has(node.id)) {
      seenNodes.add(node.id);
      return node;
    }
    nodesChanged = true;
    counter += 1;
    return { ...node, id: `n${counter}` };
  });
  const known = new Set(nodes.map((node) => node.id));
  const seenEdges = new Set<string>();
  let edgeCounter = maxNumericSuffix(graph.edges.map((edge) => edge.id), 'e');
  let edgesChanged = false;
  const edges: GraphEdge[] = [];
  for (const edge of graph.edges) {
    if (!known.has(edge.from) || !known.has(edge.to)) { edgesChanged = true; continue; }
    if (typeof edge.id === 'string' && edge.id.length > 0 && !seenEdges.has(edge.id)) {
      seenEdges.add(edge.id);
      edges.push(edge);
      continue;
    }
    edgesChanged = true;
    edgeCounter += 1;
    const next = { ...edge, id: `e${edgeCounter}` };
    seenEdges.add(next.id);
    edges.push(next);
  }
  if (!nodesChanged && !edgesChanged) return graph;
  return { ...graph, nodes, edges };
}
