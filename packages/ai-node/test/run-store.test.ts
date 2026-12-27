import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, connect, createGraph, updateNode } from '../../graph-model/src/index.ts';
import type { Graph } from '../../graph-model/src/index.ts';
import type { Run } from '../src/shared/run-types.ts';
import type { RunTable as StoredRunTable } from '../src/host/run-store.ts';
import { RunStore } from '../src/host/run-store.ts';
import type { GraphTable } from '../src/host/graph-store.ts';
import { GraphStore } from '../src/host/graph-store.ts';
import { Runner } from '../src/host/runner.ts';
import { AiNodeService } from '../src/host/remote.ts';

class MemoryRunTable implements StoredRunTable {
  readonly map = new Map<string, unknown>();
  get(key: string): unknown {
    return this.map.get(key);
  }
  entries(): IterableIterator<[string, unknown]> {
    return this.map.entries();
  }
  get size(): number {
    return this.map.size;
  }
  async put(key: string, value: unknown): Promise<void> {
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string): Promise<boolean> {
    return this.map.delete(key);
  }
}

class MemoryGraphTable implements GraphTable {
  readonly map = new Map<string, { schema: string; updatedAt: number; graph: unknown }>();
  get(key: string) {
    return this.map.get(key);
  }
  entries() {
    return this.map.entries();
  }
  get size() {
    return this.map.size;
  }
  async put(key: string, value: { schema: string; updatedAt: number; graph: unknown }) {
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}

function ok<T>(r: { ok: true; value: T } | { ok: false; error: Error }): T {
  if (r.ok) return r.value;
  throw r.error;
}

/** A valid graph: input → agent → output, with input left empty (the run supplies it). */
function validGraph(name: string): Graph {
  let g = createGraph(name, 1);
  g = ok(addNode(g, 'input', [0, 0], 1)).graph;
  const agent = ok(addNode(g, 'agent', [0, 0], 1));
  g = agent.graph;
  g = updateNode(g, agent.node.id, { args: { ...agent.node.args, role: 'r', task: 't {{n1}}' } }, 1);
  g = ok(connect(g, 'n1', agent.node.id, 1));
  const output = ok(addNode(g, 'output', [0, 0], 1));
  g = ok(connect(output.graph, agent.node.id, output.node.id, 1));
  return g;
}

function harness() {
  let now = 10_000;
  const timers: { fn: () => void; ms: number }[] = [];
  const graphs = GraphStore.fromTable({ table: new MemoryGraphTable(), close: async () => {}, now: () => (now += 1) });
  const table = new MemoryRunTable();
  const runs = RunStore.fromTable({
    table,
    close: async () => {},
    now: () => (now += 1),
    throttleMs: 200,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const runner = new Runner({ runs, graphs, spawner: undefined, now: () => now, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  const service = new AiNodeService({ graphs, runs, runner });
  return { graphs, runs, runner, service, table, timers, tick: () => { while (timers.length) timers.shift()!.fn(); } };
}

describe('RunStore', () => {
  test('create snapshots the graph, patches nodes, notifies listeners, and throttles writes', async () => {
    const h = harness();
    const graph = validGraph('g');
    const run = h.runs.create({ graph, sessionId: 's1', inputs: { n1: 'x' } });
    assert.equal(run.status, 'running');
    assert.equal(run.nodes.n1?.status, 'pending');
    assert.equal(run.nodes.n4, undefined, 'notes/absent nodes are not tracked');
    assert.deepEqual(run.inputs, { n1: 'x' });
    graph.name = 'mutated';
    assert.equal(h.runs.get(run.id)?.graphSnapshot.name, 'g', 'snapshot is a deep copy');
    assert.equal(h.table.size, 1, 'create is persisted immediately (a new run must survive a crash)');

    const seen: Run[] = [];
    const unsubscribe = h.runs.subscribe((r) => seen.push(r));
    h.runs.patchNode(run.id, 'n2', { status: 'running', startedAt: 5 });
    assert.equal(seen.length, 1);
    assert.equal(h.runs.get(run.id)?.nodes.n2?.status, 'running');
    h.runs.patchNode(run.id, 'n2', { output: 'hi' });
    assert.equal(h.runs.get(run.id)?.nodes.n2?.output, 'hi');
    assert.equal(h.runs.get(run.id)?.nodes.n2?.startedAt, 5, 'node patch merges, not replaces');
    assert.equal(h.timers.length, 1, 'a pending throttled write is not scheduled twice');
    unsubscribe();
    h.runs.patch(run.id, { status: 'done', endedAt: 99 });
    assert.equal(seen.length, 2, 'unsubscribed listeners are not called');
    assert.equal(h.runs.get(run.id)?.status, 'done');
  });

  test('status change flushes immediately; listBySession/latest/isSessionBusy; reload marks paused', async () => {
    const h = harness();
    const a = h.runs.create({ graph: validGraph('a'), sessionId: 's1' });
    await h.runs.flush(a.id);
    assert.equal(h.table.get(a.id) !== undefined, true);
    assert.equal(h.runs.isSessionBusy('s1'), true);
    h.runs.patch(a.id, { status: 'stopped' });
    await Promise.resolve();
    assert.equal((h.table.get(a.id) as { run: Run }).run.status, 'stopped', 'status change is written without waiting for the throttle');
    assert.equal(h.runs.isSessionBusy('s1'), false);

    const b = h.runs.create({ graph: validGraph('b'), sessionId: 's2' });
    assert.deepEqual(h.runs.listBySession('s1').map((r) => r.id), [a.id]);
    assert.equal(h.runs.latestBySession('s2')?.id, b.id);
    assert.equal(h.runs.latestBySession('nope'), undefined);

    await h.runs.flushAll();
    const reloaded = RunStore.fromTable({ table: h.table, close: async () => {}, now: () => 0 });
    assert.equal(reloaded.get(b.id)?.status, 'paused', 'a run that was live when the process stopped comes back paused');
    assert.equal(reloaded.get(a.id)?.status, 'stopped');
  });
});

describe('Runner (skeleton) + AiNodeService', () => {
  test('start rejects unknown graph, invalid graph, missing inputs, and a busy session', async () => {
    const h = harness();
    const missing = await h.runner.start('s', 'g_nope');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, 'NOT_FOUND');

    const draft = await h.graphs.save(createGraph('draft', 1));
    const invalid = await h.runner.start('s', draft.id);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.code, 'INVALID_GRAPH');

    const graph = await h.graphs.save(validGraph('v'));
    const noInputs = await h.runner.start('s', graph.id);
    assert.equal(noInputs.ok, false);
    if (!noInputs.ok) assert.equal(noInputs.code, 'MISSING_INPUTS');
  });

  test('busy session is enforced; without the subagent seam start is UNAVAILABLE; stop refuses non-running', async () => {
    const h = harness();
    const graph = await h.graphs.save(validGraph('v'));
    const created = h.runs.create({ graph, sessionId: 's1', inputs: { n1: 'x' } });
    const busy = await h.runner.start('s1', graph.id, { n1: 'x' });
    assert.equal(busy.ok, false);
    if (!busy.ok) assert.equal(busy.code, 'ALREADY_RUNNING');
    h.runs.patch(created.id, { status: 'stopped' });

    // No spawner (the optional `subagents`/`agents` scope is absent): refused before a Run exists.
    const unavailable = await h.runner.start('s1', graph.id, { n1: 'x' });
    assert.equal(unavailable.ok, false);
    if (!unavailable.ok) assert.equal(unavailable.code, 'UNAVAILABLE');
    assert.equal(h.runs.isSessionBusy('s1'), false);

    const stop = h.runner.stop(created.id);
    assert.equal(stop.ok, false);
    if (!stop.ok) assert.equal(stop.code, 'NOT_RUNNING');
    assert.equal((await h.service.runStop({ runId: 'nope' })).ok, false);
  });

  test('Remote service methods wrap store/runner results in the uniform envelope', async () => {
    const h = harness();
    const graph = await h.graphs.save(validGraph('v'));
    const listed = await h.service.graphList({});
    assert.ok(listed.ok);
    assert.equal(listed.ok && listed.data.graphs[0]?.id, graph.id);

    const got = await h.service.graphGet({ graphId: graph.id });
    assert.ok(got.ok);
    assert.equal(got.ok && got.data.graph.id, graph.id);
    assert.equal((await h.service.graphGet({ graphId: 'nope' })).ok, false);
    assert.equal((await h.service.graphSave({ graph: 'nope' as unknown as Graph })).ok, false);

    const noSession = await h.service.runStart({ graphId: graph.id, inputs: { n1: 'x' } });
    assert.equal(noSession.ok, false);
    if (!noSession.ok) assert.equal(noSession.code, 'BAD_REQUEST');

    const started = await h.service.runStart({ graphId: graph.id, inputs: { n1: 'x' }, sessionId: 's9' });
    assert.equal(started.ok, false, 'without the subagent seam the service refuses to start');
    if (!started.ok) assert.equal(started.code, 'UNAVAILABLE');
    // The run list envelope is covered with a record created directly.
    const created = h.runs.create({ graph, sessionId: 's9', inputs: { n1: 'x' } });
    const runs = await h.service.runListBySession({ sessionId: 's9' });
    assert.ok(runs.ok);
    assert.equal(runs.ok && runs.data.runs[0]?.id, created.id);
    const ping = await h.service.ping({ text: 'hi' });
    assert.ok(ping.ok && ping.data.text === 'hi');

    // A graph with a live run cannot be deleted (2026-12-27); once the run is terminal it can.
    const busy = await h.service.graphDelete({ graphId: graph.id });
    assert.ok(!busy.ok && busy.code === 'GRAPH_BUSY', `live run blocks deletion: ${JSON.stringify(busy)}`);
    h.runs.patch(created.id, { status: 'done', endedAt: 1 }, { immediate: true });
    const deleted = await h.service.graphDelete({ graphId: graph.id });
    assert.ok(deleted.ok && deleted.data.ok === true);
    assert.equal((await h.service.graphDelete({ graphId: graph.id })).ok && true, true, 'deleting again is a benign ok:false (already gone)');
  });

  test('watchRun yields the current run, then each change, and ends when the run settles', async () => {
    const h = harness();
    const run = h.runs.create({ graph: validGraph('w'), sessionId: 's1' });
    const controller = new AbortController();
    const seen: string[] = [];
    const iterate = (async () => {
      for await (const r of h.service.watchRun({ runId: run.id }, controller.signal)) seen.push(r.status + ':' + (r.nodes.n2?.status ?? '-'));
    })();
    await new Promise((r) => setTimeout(r, 5));
    h.runs.patchNode(run.id, 'n2', { status: 'running' });
    h.runs.patchNode(run.id, 'n2', { status: 'done' });
    h.runs.patch(run.id, { status: 'done' });
    await iterate;
    assert.deepEqual(seen, ['running:pending', 'running:running', 'running:done', 'done:done']);
    assert.deepEqual(await collect(h.service.watchRun({ runId: 'nope' }, controller.signal)), [], 'unknown run yields nothing');
  });

  test('watchRun honours cancellation', async () => {
    const h = harness();
    const run = h.runs.create({ graph: validGraph('w'), sessionId: 's1' });
    const controller = new AbortController();
    const seen: number[] = [];
    const iterate = (async () => {
      for await (const _r of h.service.watchRun({ runId: run.id }, controller.signal)) seen.push(1);
    })();
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    await iterate;
    assert.equal(seen.length, 1, 'only the initial snapshot was delivered');
  });
});

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}
