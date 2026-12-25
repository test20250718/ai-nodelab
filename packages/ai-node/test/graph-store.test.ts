import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Graph } from '../../graph-model/src/index.ts';
import { addNode, connect, createGraph, NODE_OPS, updateNode, validateGraph } from '../../graph-model/src/index.ts';
import type { GraphRecord, GraphTable } from '../src/host/graph-store.ts';
import { GraphStore, seedGraph } from '../src/host/graph-store.ts';
import { makeGraphTool } from '../src/host/graph-tool.ts';

/** In-memory double of the domain table (same shape as dsh-storage-domain's KvTable slice). */
class MemoryTable implements GraphTable {
  private readonly map = new Map<string, GraphRecord>();
  get(key: string): GraphRecord | undefined {
    return this.map.get(key);
  }
  entries(): IterableIterator<[string, GraphRecord]> {
    return this.map.entries();
  }
  get size(): number {
    return this.map.size;
  }
  async put(key: string, value: GraphRecord): Promise<void> {
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string): Promise<boolean> {
    return this.map.delete(key);
  }
}

function ok<T>(r: { ok: true; value: T } | { ok: false; error: Error }): T {
  if (r.ok) return r.value;
  throw r.error;
}

function sample(name: string): Graph {
  let g = createGraph(name, 1);
  g = ok(addNode(g, 'input', [0, 0], 1)).graph;
  const agent = ok(addNode(g, 'agent', [0, 0], 1));
  g = agent.graph;
  assert.equal(agent.node.op, 'agent');
  if (agent.node.op !== 'agent') throw new Error('unreachable');
  g = updateNode(g, agent.node.id, { args: { ...agent.node.args, role: 'worker', task: 'handle {{n1}}' } }, 1);
  g = ok(connect(g, 'n1', agent.node.id, 1));
  const output = ok(addNode(g, 'output', [0, 0], 1));
  g = ok(connect(output.graph, agent.node.id, output.node.id, 1));
  return g;
}

function setup() {
  let now = 1_000;
  const table = new MemoryTable();
  let closed = 0;
  const store = GraphStore.fromTable({ table, close: async () => { closed += 1; }, now: () => (now += 1) });
  return { table, store, closed: () => closed };
}

describe('GraphStore', () => {
  test('seed graph is a valid, fully configured four-node workflow', () => {
    const seed = seedGraph();
    assert.deepEqual(validateGraph(seed), []);
    assert.deepEqual(seed.nodes.map((n) => n.op), ['input', 'agent', 'agent', 'output']);
    assert.equal(seed.edges.length, 3);
    assert.equal(seed.nodes[0]?.op === 'input' && seed.nodes[0].args.value, '');
  });

  test('ensureSeed writes once; save normalizes and stamps updatedAt; get reads back deep-equal', async () => {
    const { store, table } = setup();
    const seededId = await store.ensureSeed();
    assert.ok(seededId);
    assert.equal(await store.ensureSeed(), undefined, 'second call is a no-op');
    assert.equal(table.size, 1);

    const g = sample('mine');
    const saved = await store.save(g);
    assert.equal(saved.id, g.id);
    assert.ok(saved.updatedAt > 1000, 'updatedAt comes from the injected clock (after the seed consumed earlier ticks)');
    assert.deepEqual(store.get(g.id), saved);
    assert.deepEqual(store.list().map((s) => [s.name, s.nodeCount]), [['mine', 3], ['示例：需求分析 → 方案', 4]], 'most recent first');
  });

  test('save keeps drafts with validation issues; delete reports unknown ids; unreadable records are skipped', async () => {
    const { store, table } = setup();
    const draft = ok(addNode(createGraph('draft', 1), 'agent', [0, 0], 1)).graph;
    await store.save(draft);
    assert.ok(validateGraph(store.get(draft.id)!).length > 0, 'draft persisted despite issues');

    assert.equal(await store.delete('nope'), false);
    assert.equal(await store.delete(draft.id), true);
    assert.equal(store.get(draft.id), undefined);

    await table.put('broken', { schema: 'ai-node.graph/1', updatedAt: 5, graph: { schema: 'nope' } });
    assert.deepEqual(store.list(), []);
    assert.equal(store.get('broken'), undefined);
    await store.close?.();
  });

  test('close propagates to the domain handle', async () => {
    const { store, closed } = setup();
    await store.close();
    assert.equal(closed(), 1);
  });
});

describe('ai_node_graph tool', () => {
  test('list/get/save/delete go through the store; unknown action and missing store are reported', async () => {
    const { store } = setup();
    await store.ensureSeed();
    const tool = makeGraphTool(() => store);
    const run = async (args: unknown) => JSON.parse(((await tool.execute(args, {})) as { json: string }).json) as Record<string, unknown>;
    const rendered = tool.output.render({}, { json: '{"ok":true}' });
    assert.deepEqual(rendered, [{ type: 'text', text: '{"ok":true}' }]);

    const listed = await run({ action: 'list' });
    assert.equal(listed.ok, true);
    assert.equal((listed.graphs as unknown[]).length, 1);

    const missing = await run({ action: 'get', graphId: 'g_x' });
    assert.equal(missing.error, 'NOT_FOUND');

    const saved = await run({ action: 'save', graph: sample('via tool') });
    assert.equal(saved.ok, true);
    assert.equal((saved.issues as unknown[]).length, 0, 'input→agent chain validates clean');
    const savedGraph = saved.graph as Graph;
    const got = await run({ action: 'get', graphId: savedGraph.id });
    assert.deepEqual(got.graph, savedGraph);

    const bad = await run({ action: 'save' });
    assert.equal(bad.error, 'BAD_REQUEST');
    const unknown = await run({ action: 'run' });
    assert.equal(unknown.error, 'BAD_REQUEST');

    assert.equal((await run({ action: 'delete', graphId: savedGraph.id })).ok, true);
    assert.equal((await run({ action: 'get', graphId: savedGraph.id })).error, 'NOT_FOUND');

    const offline = makeGraphTool(() => undefined);
    const unavailable = JSON.parse(((await offline.execute({ action: 'list' }, {})) as { json: string }).json) as { error: string };
    assert.equal(unavailable.error, 'STORE_UNAVAILABLE');
  });

  test('S6-4: describe returns the generated guide even without a store; save auto-lays a stacked graph and reports issues with a hint', async () => {
    // describe works before the storage domain opens (a model may call it at any time).
    const offline = makeGraphTool(() => undefined);
    const described = JSON.parse(((await offline.execute({ action: 'describe' }, {})) as { json: string }).json) as { ok: boolean; format: string };
    assert.equal(described.ok, true);
    for (const op of NODE_OPS) assert.ok(described.format.includes(`### \`${op}\``), `describe documents ${op}`);
    assert.match(offline.description, /describe/, 'the tool description points the model at describe first');
    assert.match(offline.description, /laid out automatically/);

    const { store } = setup();
    const tool2 = makeGraphTool(() => store);
    const run = async (args: unknown) => JSON.parse(((await tool2.execute(args, {})) as { json: string }).json) as Record<string, unknown>;
    // A model-written graph: every node at [0,0].
    const stacked = { ...sample('stacked'), nodes: sample('stacked').nodes.map((n) => ({ ...n, pos: [0, 0] })) };
    const saved = await run({ action: 'save', graph: stacked });
    assert.equal(saved.ok, true);
    const laid = saved.graph as Graph;
    assert.equal(new Set(laid.nodes.map((n) => `${n.pos[0]},${n.pos[1]}`)).size, laid.nodes.length, 'no two nodes share a position after save');
    assert.ok(laid.nodes.every((n) => !(n.pos[0] === 0 && n.pos[1] === 0) || laid.nodes.filter((m) => m.pos[0] === 0 && m.pos[1] === 0).length === 1), 'the origin is used by at most one node');
    // A hand-placed graph keeps its coordinates.
    const placed: Graph = { ...sample('placed'), nodes: sample('placed').nodes.map((n, i) => ({ ...n, pos: [i * 226 as number, 40 as number] })) };
    const kept = await run({ action: 'save', graph: placed });
    assert.deepEqual((kept.graph as Graph).nodes.map((n) => n.pos), placed.nodes.map((n) => n.pos));
    // An invalid graph is stored with its issues and a hint, so the model can fix and re-save.
    const broken = { ...sample('broken'), edges: [] };
    const withIssues = await run({ action: 'save', graph: broken });
    assert.equal(withIssues.ok, true);
    assert.ok((withIssues.issues as unknown[]).length > 0);
    assert.match(String(withIssues.hint), /Fix the issues/);
    assert.equal((await run({ action: 'get', graphId: (withIssues.graph as Graph).id })).ok, true, 'stored despite the issues');
  });
});
