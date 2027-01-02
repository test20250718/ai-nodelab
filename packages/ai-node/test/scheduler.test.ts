import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, connect, createGraph, updateNode } from '../../graph-model/src/index.ts';
import type { Graph, Result } from '../../graph-model/src/index.ts';
import { GraphStore } from '../src/host/graph-store.ts';
import { RunStore } from '../src/host/run-store.ts';
import { QueueStore } from '../src/host/queue-store.ts';
import { Scheduler } from '../src/host/scheduler.ts';
import { Runner } from '../src/host/runner.ts';
import type { ChildHandle, ChildObservers, ChildOutcome, ChildSpec, DecisionOutcome, DecisionSpec, Spawner } from '../src/host/spawn.ts';
import { queueActivity, queueCounts, splitItems, itemTitle } from '../src/shared/queue-types.ts';
import type { SchedulerResult } from '../src/host/scheduler.ts';
import { AiNodeService } from '../src/host/remote.ts';

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

class MemoryTable {
  readonly map = new Map<string, unknown>();
  get(key: string) { return this.map.get(key); }
  entries() { return this.map.entries() as IterableIterator<[string, never]>; }
  get size() { return this.map.size; }
  async put(key: string, value: unknown) { this.map.set(key, structuredClone(value)); }
  async delete(key: string) { return this.map.delete(key); }
}

/** input n1 → agent n2 (task uses {{n1}}) → output n3 ({{n2}}). */
function oneAgentGraph(name = 'g'): Graph {
  let g = ok(addNode(createGraph(name, 1), 'input', [0, 0], 1)).graph;
  const agent = ok(addNode(g, 'agent', [220, 0], 1));
  g = updateNode(agent.graph, agent.node.id, { title: '干活', args: { ...agent.node.args, role: 'r', task: '做 {{n1}}' } }, 1);
  const out = ok(addNode(g, 'output', [440, 0], 1));
  g = out.graph;
  g = ok(connect(g, 'n1', 'n2', 1));
  g = ok(connect(g, 'n2', 'n3', 1));
  return g;
}

interface Scripted { spec: ChildSpec; handle: ChildHandle; resolve(outcome: ChildOutcome): void; cancelled(): boolean }

/** A spawner whose children settle only when the test says so (or when `auto` answers). */
function fakeSpawner(): Spawner & { calls: Scripted[]; auto?: (spec: ChildSpec) => ChildOutcome | Promise<ChildOutcome> } {
  const calls: Scripted[] = [];
  return {
    calls,
    async spawn(spec: ChildSpec) {
      let resolveResult!: (outcome: ChildOutcome) => void;
      let cancelled = false;
      const result = new Promise<ChildOutcome>((resolve) => { resolveResult = resolve; });
      const handle: ChildHandle = {
        childId: `child-${spec.name}`,
        result,
        cancel: () => { cancelled = true; resolveResult({ stopReason: 'aborted', text: '' }); },
      };
      calls.push({ spec, handle, resolve: resolveResult, cancelled: () => cancelled });
      const auto = this.auto;
      if (auto !== undefined) void Promise.resolve(auto(spec)).then((outcome) => { if (!cancelled) resolveResult(outcome); });
      return handle;
    },
    async decide(spec: DecisionSpec): Promise<ChildHandle & { decision: Promise<DecisionOutcome> }> {
      const outcome: DecisionOutcome = { stopReason: 'error', diagnostic: 'no supervisor in scheduler tests' };
      return { childId: `sup-${spec.name}`, result: Promise.resolve({ stopReason: 'error', text: '' }), decision: Promise.resolve(outcome), cancel: () => undefined };
    },
  };
}

const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });
const fail = (why: string): ChildOutcome => ({ stopReason: 'error', diagnostic: why, text: '' });

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The refusal code of a failed scheduler call (and a loud failure when it unexpectedly succeeded). */
function codeOf(result: SchedulerResult): string {
  assert.ok(!result.ok, `expected a refusal, got ok (${result.ok ? result.queue.items.map((item) => item.state).join(',') : ''})`);
  return result.code;
}

function harness() {
  let now = 1000;
  const tick = () => (now += 1);
  const runsTable = new MemoryTable();
  const graphs = GraphStore.fromTable({ table: new MemoryTable() as never, close: async () => {}, now: tick });
  const runs = RunStore.fromTable({ table: runsTable, close: async () => {}, now: tick, setTimer: () => 0, clearTimer: () => undefined });
  const queues = QueueStore.fromTable({ table: new MemoryTable() as never, close: async () => {}, now: tick });
  const spawner = fakeSpawner();
  let counter = 0;
  const runner = new Runner({ runs, graphs, spawner, defaultChain: { maxEscalations: 3, layers: [{ kind: 'human' }] }, now: tick, setTimer: () => 0, clearTimer: () => undefined });
  const scheduler = new Scheduler({ queues, runs, runner, graphs, now: tick, random: () => `${(counter++).toString(36).padStart(4, '0')}` });
  return { runs, graphs, queues, runner, scheduler, spawner, runsTable, tick, next: () => counter };
}

/** Simulate a process restart over the same tables: new stores (running → paused), new runner, new scheduler. */
function restart(h: ReturnType<typeof harness>): ReturnType<typeof harness> {
  const tick = h.tick;
  const runs = RunStore.fromTable({ table: h.runsTable, close: async () => {}, now: tick, setTimer: () => 0, clearTimer: () => undefined });
  const spawner = fakeSpawner();
  const runner = new Runner({ runs, graphs: h.graphs, spawner, defaultChain: { maxEscalations: 3, layers: [{ kind: 'human' }] }, now: tick, setTimer: () => 0, clearTimer: () => undefined });
  // Like apply(): the previous process's unsettled nodes are marked paused before anything resumes them.
  runner.recoverInterrupted();
  let counter = 100;
  const scheduler = new Scheduler({ queues: h.queues, runs, runner, graphs: h.graphs, now: tick, random: () => `${(counter++).toString(36).padStart(4, '0')}` });
  return { ...h, runs, runner, scheduler, spawner };
}

async function makeQueue(h: ReturnType<typeof harness>, opts: { onFailure?: 'ask' | 'skip' | 'stop'; prefix?: string } = {}): Promise<string> {
  const graph = await h.graphs.save(oneAgentGraph());
  const created = await h.scheduler.createQueue({ sessionId: 's', graphId: graph.id, onFailure: opts.onFailure, prefix: opts.prefix });
  assert.ok(created.ok, created.ok ? '' : created.message);
  h.scheduler.attach();
  return created.queue.id;
}

describe('requirement helpers (S11-1)', () => {
  test('splitItems: paragraphs, or lines of a single paragraph, with list markers dropped; titles from the first line', () => {
    assert.deepEqual(splitItems('命令 A\n命令 B\n命令 C'), ['命令 A', '命令 B', '命令 C'], 'one paragraph → one per line');
    assert.deepEqual(splitItems('需求一：\n  详细说明第一行\n  第二行\n\n需求二'), ['需求一：\n  详细说明第一行\n  第二行', '需求二'], 'blank-line separated paragraphs stay whole');
    assert.deepEqual(splitItems('- 命令 A\n* 命令 B\n1. 命令 C\n\n- 命令 D'), ['命令 A', '命令 B', '命令 C', '命令 D'], 'markers dropped');
    assert.deepEqual(splitItems('  \n\r\n '), []);
    assert.equal(itemTitle('命令 fillet（src/commands/fillet）\n更多说明'), '命令 fillet（src/commands/fillet）');
    assert.equal(itemTitle(`x${'y'.repeat(80)}`).length, 61);
  });
});

describe('Scheduler (S11-1)', () => {
  test('takes queued items in order, one run each; an empty queue waits and a new item starts by itself', async () => {
    const h = harness();
    const queueId = await makeQueue(h, { prefix: '源项目：solidcraft v0.68' });
    const added = h.scheduler.addItem(queueId, '命令 A\n命令 B\n命令 C');
    assert.ok(added.ok);
    assert.equal(added.queue.items.length, 3);
    assert.deepEqual(added.queue.items.map((item) => item.order), [1, 2, 3]);
    await settle();
    let queue = h.queues.get(queueId)!;
    assert.equal(queue.items.find((item) => item.title === '命令 A')?.state, 'running', 'the first item started at once');
    assert.equal(h.spawner.calls.length, 1, 'one run at a time');
    assert.match(h.spawner.calls[0]!.spec.user, /源项目：solidcraft v0\.68\n\n命令 A/, 'the run got prefix + item');
    h.spawner.calls[0]!.resolve(done('A done'));
    await settle();
    assert.equal(h.queues.get(queueId)?.items.find((item) => item.title === '命令 B')?.state, 'running', 'the second starts when the first settles');
    h.spawner.calls[1]!.resolve(done('B done'));
    await settle();
    h.spawner.calls[2]!.resolve(done('C done'));
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.state), ['done', 'done', 'done']);
    const runs = h.runs.listAll();
    assert.equal(runs.length, 3, 'one run per item');
    assert.deepEqual(runs.map((run) => run.inputs.n1), ['源项目：solidcraft v0.68\n\n命令 A', '源项目：solidcraft v0.68\n\n命令 B', '源项目：solidcraft v0.68\n\n命令 C'], 'prefix + item, in order');
    assert.ok(runs.every((run) => run.origin?.queueId === queueId), 'each run remembers its queue');
    assert.equal(queueActivity(queue), 'idle', 'nothing left → waiting for requirements');
    assert.deepEqual(queueCounts(queue), { queued: 0, held: 0, running: 0, done: 3, failed: 0, skipped: 0 });
    assert.equal(h.scheduler.addItem(queueId, '   ').ok, false);
    // A new requirement later: starts without any command.
    h.scheduler.addItem(queueId, '命令 D');
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.title), ['命令 D', '命令 A', '命令 B', '命令 C'], 'what is still to do comes first, then the history');
    assert.equal(queue.items[0]?.state, 'running');
    h.spawner.calls[3]!.resolve(done('D done'));
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.state), ['done', 'done', 'done', 'done'], 'history in the order it happened');
    assert.equal(queue.items[3]?.title, '命令 D');
    assert.equal(h.runs.listAll().length, 4);
    assert.equal(h.queues.size, 1);
  });

  test('priority and edits apply to items that have not started; started or finished ones are refused', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.scheduler.pause(queueId);
    h.scheduler.addItem(queueId, 'A\nB\nC');
    let queue = h.queues.get(queueId)!;
    const a = queue.items[0]!;
    const b = queue.items[1]!;
    const c = queue.items[2]!;
    assert.ok(h.scheduler.moveItem(queueId, c!.id, 'top').ok);
    assert.ok(h.scheduler.updateItem(queueId, b!.id, { text: 'B 改过了' }).ok);
    assert.ok(h.scheduler.updateItem(queueId, a!.id, { state: 'held' }).ok);
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.title), ['C', 'B 改过了', 'A'], 'moved to the top, text edited, A held in place');
    assert.deepEqual(queue.items.map((item) => item.order), [1, 2, 3]);
    assert.equal(queue.items[2]?.state, 'held');
    assert.equal(h.scheduler.moveItem(queueId, c!.id, 'up').ok && h.queues.get(queueId)!.items[0]?.id, c!.id, 'already first: a no-op');
    // Missing / started items.
    assert.equal(codeOf(h.scheduler.updateItem(queueId, 'nope', { text: 'x' })), 'ITEM_NOT_FOUND');
    assert.equal(codeOf(h.scheduler.updateItem(queueId, b!.id, { text: '   ' })), 'BAD_REQUEST');
    assert.equal(codeOf(h.scheduler.updateItem(queueId, b!.id, {})), 'BAD_REQUEST');
    assert.equal(codeOf(h.scheduler.moveItem(queueId, 'nope', 'down')), 'ITEM_NOT_FOUND');
    // Start: C runs (held A is skipped), then B.
    h.spawner.auto = (spec) => done(`out:${spec.nodeId}`);
    h.scheduler.start(queueId);
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.state), ['held', 'done', 'done'], 'the held item stays on top as still to do, then the history in order');
    assert.deepEqual(queue.items.map((item) => item.title), ['A', 'C', 'B 改过了']);
    assert.deepEqual(h.runs.listAll().map((run) => run.inputs.n1), ['C', 'B 改过了'], 'held items keep their place and are skipped');
    assert.equal(codeOf(h.scheduler.updateItem(queueId, c!.id, { text: 'late edit' })), 'NOT_EDITABLE', 'a finished item is history');
    assert.equal(codeOf(h.scheduler.removeItem(queueId, c!.id)), 'NOT_EDITABLE');
    assert.equal(codeOf(h.scheduler.retryItem(queueId, c!.id)), 'NOT_EDITABLE');
    assert.equal(codeOf(h.scheduler.removeItem(queueId, 'nope')), 'ITEM_NOT_FOUND');
    assert.equal(codeOf(h.scheduler.pause('nope')), 'NOT_FOUND');
    assert.equal(codeOf(h.scheduler.start('nope')), 'NOT_FOUND');
    assert.equal(codeOf(h.scheduler.addItem('nope', 'x')), 'NOT_FOUND');
    assert.equal((await h.scheduler.createQueue({ sessionId: 's', graphId: 'missing' })).ok ? '' : 'NOT_FOUND', 'NOT_FOUND');
    const badInput = await h.scheduler.createQueue({ sessionId: 's', graphId: h.queues.get(queueId)!.graphId, inputNodeId: 'n2' });
    assert.equal(badInput.ok ? '' : 'BAD_REQUEST', 'BAD_REQUEST', 'the item must go to an input node');
  });

  test('onFailure = ask: a failed run pauses the queue on a decision; skip continues, retry re-queues at the top, stop stays paused', async () => {
    const h = harness();
    const queueId = await makeQueue(h, { onFailure: 'ask' });
    let n = 0;
    h.spawner.auto = (spec) => (n++ === 0 ? fail('boom') : done(`out:${spec.nodeId}`));
    h.scheduler.addItem(queueId, 'A\nB');
    await settle();
    let queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['B', 'queued'], ['A', 'failed']], 'B did not start');
    assert.equal(queue.state, 'paused');
    assert.equal(queue.pauseReason, 'item_failed');
    assert.equal(queue.decisionItemId, queue.items.find((item) => item.title === 'A')?.id);
    assert.equal(queue.items.find((item) => item.title === 'A')?.error !== undefined, true);
    assert.equal(queueActivity(queue), 'decision');
    assert.equal(codeOf(h.scheduler.start(queueId)), 'DECISION_PENDING', 'the decision cannot be skipped by pressing start');
    assert.equal(h.scheduler.decide(queueId, 'skip').ok, true);
    queue = h.queues.get(queueId)!;
    assert.equal(queue.state, 'active');
    assert.equal(queue.decisionItemId, undefined);
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['A', 'failed'], ['B', 'done']]);
    assert.equal(queue.consecutiveFailures, 0, 'a success resets the fuse');
    // Retry: the failed item goes back to the top as a fresh run.
    const failedA = queue.items.find((item) => item.title === 'A')!;
    const retried = h.scheduler.retryItem(queueId, failedA.id);
    assert.ok(retried.ok);
    assert.deepEqual(retried.queue.items.map((item) => [item.title, item.state]), [['A', 'queued'], ['B', 'done']], 'back to the top, ahead of the history');
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['B', 'done'], ['A', 'done']]);
    assert.notEqual(queue.items[1]?.runId, h.runs.listAll()[0]?.id, 'a retry is a new run');
    assert.equal(h.runs.listAll().length, 3, 'A (failed), B, A again');
  });

  test('onFailure = skip keeps going but two failures in a row trip the fuse; onFailure = stop pauses without a decision', async () => {
    const h = harness();
    const queueId = await makeQueue(h, { onFailure: 'skip' });
    let n = 0;
    h.spawner.auto = () => (n++ < 2 ? fail('boom') : done('ok'));
    h.scheduler.addItem(queueId, 'A\nB\nC');
    await settle();
    let queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['C', 'queued'], ['A', 'failed'], ['B', 'failed']], 'C was not started');
    assert.equal(queue.state, 'paused');
    assert.equal(queue.pauseReason, 'consecutive_failures');
    assert.equal(queue.decisionItemId, undefined, 'the fuse is not a decision bar');
    assert.equal(queueActivity(queue), 'paused');
    assert.equal(codeOf(h.scheduler.decide(queueId, 'skip')), 'NO_DECISION');
    assert.ok(h.scheduler.start(queueId).ok, 'the human can start it again');
    await settle();
    queue = h.queues.get(queueId)!;
    assert.equal(queue.items.find((item) => item.title === 'C')?.state, 'done');
    assert.equal(queue.consecutiveFailures, 0);

    const h2 = harness();
    const q2 = await makeQueue(h2, { onFailure: 'stop' });
    h2.spawner.auto = () => fail('boom');
    h2.scheduler.addItem(q2, 'A\nB');
    await settle();
    const stopped = h2.queues.get(q2)!;
    assert.equal(stopped.state, 'paused');
    assert.equal(stopped.pauseReason, 'item_failed');
    assert.equal(stopped.decisionItemId, undefined, 'stop needs no decision');
    assert.equal(stopped.items.find((item) => item.title === 'B')?.state, 'queued');
  });

  test('pause is soft (the run in flight finishes, nothing new starts); stop cancels it and the item is skipped', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.scheduler.addItem(queueId, 'A\nB');
    await settle();
    let queue = h.queues.get(queueId)!;
    const byTitle = (q: typeof queue) => Object.fromEntries(q.items.map((item) => [item.title, item]));
    assert.equal(byTitle(queue).A?.state, 'running', 'A is in flight (the child has not settled)');
    assert.equal(h.spawner.calls.length, 1);
    assert.ok(h.scheduler.pause(queueId).ok);
    h.spawner.calls[0]!.resolve(done('A done'));
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['B', 'queued'], ['A', 'done']], 'B waits while paused');
    assert.equal(queue.pauseReason, 'user');
    assert.equal(h.spawner.calls.length, 1);
    assert.ok(h.scheduler.start(queueId).ok);
    await settle();
    assert.equal(h.spawner.calls.length, 2, 'B started after start()');
    // Stop while B is in flight: the run is cancelled, the item is skipped, the queue is paused.
    assert.ok(h.scheduler.stop(queueId).ok);
    await settle();
    queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => [item.title, item.state]), [['A', 'done'], ['B', 'skipped']]);
    assert.equal(queue.state, 'paused');
    assert.equal(h.runs.get(byTitle(queue).B?.runId ?? '')?.status, 'stopped');
    assert.equal(h.spawner.calls[1]!.cancelled(), true);
    assert.equal((await h.scheduler.removeQueue(queueId)).ok, true, 'nothing running → deletable');
  });

  test('a busy session (a manual run in flight) holds the item until that run settles; a deleted graph fails the item', async () => {
    const h = harness();
    const graph = await h.graphs.save(oneAgentGraph());
    const manual = await h.runner.start('s', graph.id, { n1: 'manual' });
    assert.ok(manual.ok);
    const created = await h.scheduler.createQueue({ sessionId: 's', graphId: graph.id, waitWhileOtherRun: true });
    h.scheduler.attach();
    h.scheduler.addItem(created.ok ? created.queue.id : '', 'A');
    await settle();
    let queue = h.queues.get(created.ok ? created.queue.id : '')!;
    assert.equal(queue.items[0]?.state, 'queued', 'the session is busy: the item waits');
    assert.equal(h.spawner.calls.length, 1, 'only the manual run has a child');
    h.spawner.calls[0]!.resolve(done('manual done'));
    await settle(8);
    queue = h.queues.get(queue.id)!;
    assert.equal(queue.items[0]?.state, 'running', 'started by itself once the session freed up');
    h.spawner.calls[1]!.resolve(done('A done'));
    await settle();
    assert.equal(h.queues.get(queue.id)?.items[0]?.state, 'done');

    const h2 = harness();
    const queueId = await makeQueue(h2);
    const graphId = h2.queues.get(queueId)!.graphId;
    await h2.graphs.delete(graphId);
    h2.scheduler.addItem(queueId, 'A');
    await settle();
    const broken = h2.queues.get(queueId)!;
    assert.equal(broken.items[0]?.state, 'failed');
    assert.match(broken.items[0]?.error ?? '', /GRAPH_MISSING/);
    assert.equal(broken.state, 'paused', 'the default policy asks');
  });

  test('S11-3: after a crash the interrupted run is found by its id, resumed by the scheduler itself, and the queue moves on — never started twice', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.scheduler.addItem(queueId, 'A\nB');
    await settle();
    assert.equal(h.spawner.calls.length, 1);
    const firstRun = h.runs.listAll()[0]!;
    h.scheduler.detach();
    // "New process": the run store loads the run as paused (by the system); a fresh scheduler re-attaches.
    const r = restart(h);
    r.scheduler.attach();
    await settle();
    assert.equal(r.runs.get(firstRun.id)?.pausedBy, undefined, 'resuming clears the marker');
    assert.equal('pausedBy' in (r.runs.get(firstRun.id) ?? {}), false);
    assert.equal(r.runs.get(firstRun.id)?.status, 'running', 'resumed without anyone pressing 继续');
    let queue = r.queues.get(queueId)!;
    const a = queue.items.find((item) => item.title === 'A')!;
    const b = queue.items.find((item) => item.title === 'B')!;
    assert.equal(a.state, 'running', 'A still owns its run');
    assert.equal(a.runId, firstRun.id);
    assert.equal(r.spawner.calls.length, 1, 'the interrupted node is re-run as a fresh child — once');
    assert.equal(b.state, 'queued');
    r.spawner.calls[0]!.resolve(done('A done'));
    await settle();
    queue = r.queues.get(queueId)!;
    assert.equal(queue.items.find((item) => item.title === 'A')?.state, 'done');
    assert.equal(queue.items.find((item) => item.title === 'B')?.state, 'running');
    assert.equal(r.spawner.calls.length, 2);
    r.spawner.calls[1]!.resolve(done('B done'));
    await settle();
    assert.equal(r.queues.get(queueId)?.items.find((item) => item.title === 'B')?.state, 'done');
    assert.equal(r.runs.listAll().length, 2, 'two runs in total');
  });

  test('S11-3: a run the USER paused before the restart is left alone; an interrupted run waiting for the human is re-parked, not re-run', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.scheduler.addItem(queueId, 'A\nB');
    await settle();
    const firstRun = h.runs.listAll()[0]!;
    assert.ok(h.runner.pause(firstRun.id).ok, 'the human paused the run');
    assert.equal(h.runs.get(firstRun.id)?.pausedBy, 'user');
    h.scheduler.detach();
    const r = restart(h);
    r.scheduler.attach();
    await settle();
    assert.equal(r.runs.get(firstRun.id)?.status, 'paused', 'not resumed by the scheduler');
    assert.equal(r.spawner.calls.length, 0);
    assert.equal(r.queues.get(queueId)?.items.find((item) => item.title === 'A')?.state, 'running', 'the item keeps waiting on its paused run');
    // A run the previous process left waiting for the human: resume re-parks it on the same question.
    const h2 = harness();
    const q2 = await makeQueue(h2);
    h2.spawner.auto = () => ({ stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'choose', attempted: '', partial: '', question: 'A or B?', recommend: '' } });
    h2.scheduler.addItem(q2, 'A');
    await settle();
    const askRun = h2.runs.listAll()[0]!;
    assert.equal(h2.runs.get(askRun.id)?.nodes.n2?.status, 'waiting_human');
    assert.equal(h2.spawner.calls.length, 1);
    h2.scheduler.detach();
    const r2 = restart(h2);
    r2.scheduler.attach();
    await settle();
    const rerun = r2.runs.get(askRun.id)!;
    assert.equal(rerun.status, 'running', 'the run itself was resumed');
    assert.equal(rerun.nodes.n2?.status, 'waiting_human', 'and the node is parked on its original question again');
    assert.equal(rerun.nodes.n2?.escalations.length, 1, 'no new escalation, no re-run child');
    assert.equal(r2.spawner.calls.length, 0, 'the child is not re-run while the question is pending');
  });

  test('S11-3: a plugin unload marks the run paused by the system; a seam that is not ready yet makes the scheduler retry the resume', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.scheduler.addItem(queueId, 'A');
    await settle();
    const run = h.runs.listAll()[0]!;
    h.scheduler.detach();
    h.runner.dispose();
    assert.equal(h.runs.get(run.id)?.status, 'paused');
    assert.equal(h.runs.get(run.id)?.pausedBy, 'system', 'the unload, not the human, paused it');
    const r = restart(h);
    r.runner.setSpawner(undefined); // the subagent seam has not arrived in the new process yet
    r.scheduler.attach();
    await settle();
    assert.equal(r.runs.get(run.id)?.status, 'paused', 'nothing to resume with yet');
    assert.equal(r.spawner.calls.length, 0);
    r.runner.setSpawner(r.spawner); // the seam arrives: syncSpawner() kicks
    r.scheduler.kick();
    await settle();
    assert.equal(r.runs.get(run.id)?.status, 'running', 'resumed once the seam exists');
    assert.equal(r.spawner.calls.length, 1);
  });

  test('S11-5: the second requirement runs with the batch context — its place on the list, how the first ended, and the first one\'s delivery summary', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    h.spawner.auto = (spec) => done(spec.nodeId === 'n2' ? 'A 的交付摘要\n分支 feat/a · PR https://github.com/x/y/pull/45' : '');
    h.scheduler.addItem(queueId, '命令 A\n命令 B\n命令 C');
    await settle(10);
    const queue = h.queues.get(queueId)!;
    assert.deepEqual(queue.items.map((item) => item.state), ['done', 'done', 'done']);
    const first = h.spawner.calls[0]!.spec.user;
    assert.match(first, /# 批量上下文\n这是需求队列「g」的第 1 条（开始时共 3 条；前面完成 0、失败或中止 0）。/, 'the first one is told it is first');
    assert.ok(!first.includes('上一条的交付摘要'));
    const second = h.spawner.calls[1]!.spec.user;
    assert.match(second, /第 2 条（开始时共 3 条；前面完成 1、失败或中止 0）。/);
    assert.match(second, /- 「命令 A」— 完成 · https:\/\/github\.com\/x\/y\/pull\/45/, 'the PR link from the first output stands for it');
    assert.match(second, /上一条的交付摘要（可能已截断）：\n## 干活\nA 的交付摘要\n分支 feat\/a · PR https:\/\/github\.com\/x\/y\/pull\/45/, 'the previous summary (the output node text, headings and all) is carried in full');
    const position = second.indexOf('# 你在这条流程里的位置');
    const batch = second.indexOf('# 批量上下文');
    const output = second.indexOf('# 产出要求');
    assert.ok(position >= 0 && position < batch && batch < output, 'after the position, before the output requirement');
    const third = h.spawner.calls[2]!.spec.user;
    assert.match(third, /第 3 条（开始时共 3 条；前面完成 2、失败或中止 0）。/);
    assert.match(third, /- 「命令 B」— 完成 · https:\/\/github\.com\/x\/y\/pull\/45/, 'B\'s output (the fake child repeats itself) gives its line');
    const runs = h.runs.listAll();
    assert.equal(runs.length, 3);
    assert.ok(runs.every((run) => typeof run.context === 'string' && run.context.startsWith('# 批量上下文')), 'the block is frozen on each run');
  });

  test('S11-7: 「从失败处继续」 continues the item\'s latest FAILED run from its failed node — a later stopped retry never hijacks it', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    let n2Calls = 0;
    h.spawner.auto = (spec) => {
      if (spec.nodeId !== 'n2') return done('');
      n2Calls += 1;
      if (n2Calls === 1) return fail('boom');
      if (n2Calls === 2) return new Promise<ChildOutcome>(() => undefined);
      return done('ok on continue');
    };
    h.scheduler.addItem(queueId, '需求 A');
    await settle(10);
    const failedRun = h.runs.listAll()[0]!;
    assert.equal(failedRun.status, 'failed');
    let item = h.queues.get(queueId)!.items[0]!;
    assert.equal(item.state, 'failed');
    // The user retries from scratch: a NEW run starts, then they stop it → the item is `skipped`, its runId the STOPPED run.
    assert.ok(h.scheduler.retryItem(queueId, item.id).ok);
    await settle(10);
    assert.equal(h.runs.listAll().length, 2);
    const stoppedRun = h.runs.listAll().find((run) => run.id !== failedRun.id)!;
    assert.ok(h.scheduler.stop(queueId).ok);
    await settle(10);
    assert.equal(h.runs.get(stoppedRun.id)?.status, 'stopped');
    item = h.queues.get(queueId)!.items[0]!;
    assert.equal(item.state, 'skipped');
    assert.equal(item.runId, stoppedRun.id);
    // Continue: the FAILED run is found by origin (not the stopped one); the item waits in the queue, then continues when the queue starts.
    const continued = h.scheduler.retryItem(queueId, item.id, 'continue');
    assert.ok(continued.ok, continued.ok ? '' : continued.message);
    assert.equal(continued.ok ? continued.queue.items[0]?.continueRunId : '', failedRun.id);
    assert.equal(continued.ok ? continued.queue.items[0]?.state : '', 'queued');
    assert.equal(h.runs.get(failedRun.id)?.status, 'failed', 'nothing happens until the queue starts the item');
    h.scheduler.start(queueId);
    await settle(10);
    assert.equal(h.runs.get(failedRun.id)?.status, 'done', 'the failed run continued to completion');
    assert.equal(h.runs.get(stoppedRun.id)?.status, 'stopped', 'the stopped retry is untouched');
    item = h.queues.get(queueId)!.items[0]!;
    assert.equal(item.state, 'done');
    assert.equal(item.runId, failedRun.id);
    assert.equal(item.continueRunId, undefined);
    assert.equal(n2Calls, 3, 'n2 ran: fail, fresh retry, continue');
    assert.equal(h.runs.get(failedRun.id)?.nodes.n1?.output, '需求 A', 'finished nodes keep their outputs');
    assert.equal(h.runs.get(failedRun.id)?.nodes.n3?.status, 'done', 'the skipped output node ran');
  });

  test('S11-7: continue takes the latest FAILED run, else the latest STOPPED one; without either it is NOT_RETRYABLE; a run no longer failed or stopped falls back to a fresh start', async () => {
    const h = harness();
    const queueId = await makeQueue(h, { onFailure: 'skip' });
    let n2Calls = 0;
    h.spawner.auto = (spec) => {
      if (spec.nodeId !== 'n2') return done('');
      n2Calls += 1;
      return n2Calls === 1 ? new Promise<ChildOutcome>(() => undefined) : n2Calls === 2 ? fail('boom') : done('ok');
    };
    h.scheduler.addItem(queueId, '需求 A\n需求 B');
    await settle(10);
    // `addItem` puts each line on top, so the array runs newest first: look items up by title.
    const byTitle = (title: string) => h.queues.get(queueId)!.items.find((candidate) => candidate.title === title)!;
    let a = byTitle('需求 A');
    assert.equal(a.state, 'running');
    const stoppedRun = h.runs.listAll()[0]!;
    assert.ok(h.scheduler.stop(queueId).ok);
    await settle(10);
    a = byTitle('需求 A');
    assert.equal(a.state, 'skipped');
    assert.equal(h.runs.get(stoppedRun.id)?.status, 'stopped');
    // Nothing to continue once the stopped run is gone as such.
    h.runs.patch(stoppedRun.id, { status: 'done' });
    assert.equal(codeOf(h.scheduler.retryItem(queueId, a.id, 'continue')), 'NOT_RETRYABLE');
    h.runs.patch(stoppedRun.id, { status: 'stopped' });
    // A stopped run IS continuable (2026-01-02: the user stopped 「圆角」 mid-way and expected exactly this).
    const continued = h.scheduler.retryItem(queueId, a.id, 'continue');
    assert.ok(continued.ok, continued.ok ? '' : continued.message);
    a = byTitle('需求 A');
    assert.equal(a.state, 'queued');
    assert.equal(a.continueRunId, stoppedRun.id);
    assert.ok(h.scheduler.updateItem(queueId, a.id, { state: 'held' }).ok, 'hold A so B can go first');
    // B runs and fails; with `skip` the queue keeps going (B stays `failed`) and its failed run remains.
    h.scheduler.start(queueId);
    await settle(10);
    let b = byTitle('需求 B');
    assert.equal(b.state, 'failed');
    const failedRun = h.runs.listAll().find((run) => run.status === 'failed')!;
    // Paused queue: the continue stays queued; then the run is made "no longer failed" before it starts.
    h.scheduler.pause(queueId);
    const queued = h.scheduler.retryItem(queueId, b.id, 'continue');
    assert.ok(queued.ok);
    b = byTitle('需求 B');
    assert.equal(b.continueRunId, failedRun.id);
    assert.equal(b.state, 'queued');
    h.runs.patch(failedRun.id, { status: 'done' });
    h.scheduler.start(queueId);
    await settle(10);
    b = byTitle('需求 B');
    assert.equal(b.state, 'done', 'fell back to a fresh run');
    assert.notEqual(b.runId, failedRun.id);
    assert.equal(h.runs.listAll().length, 3, 'stopped, failed, fresh');
    assert.equal(n2Calls, 3);
  });

  test('S11-7: continuing a run the user STOPPED while paused re-runs the paused nodes and keeps the finished ones', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    let n2Calls = 0;
    h.spawner.auto = (spec) => {
      if (spec.nodeId !== 'n2') return done('');
      n2Calls += 1;
      return n2Calls === 1 ? new Promise<ChildOutcome>(() => undefined) : done('ok after continue');
    };
    h.scheduler.addItem(queueId, '需求 A');
    await settle(10);
    const runId = h.runs.listAll()[0]!.id;
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'running');
    assert.ok(h.runner.pause(runId).ok, 'the user pressed pause on the RUN (the queue itself only pauses softly)');
    await settle(10);
    assert.equal(h.runs.get(runId)?.status, 'paused');
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'paused');
    assert.ok(h.scheduler.stop(queueId).ok);
    await settle(10);
    assert.equal(h.runs.get(runId)?.status, 'stopped');
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'paused', 'a stop leaves the paused node paused (no live child to mark)');
    const continued = h.scheduler.retryItem(queueId, h.queues.get(queueId)!.items[0]!.id, 'continue');
    assert.ok(continued.ok, continued.ok ? '' : continued.message);
    h.scheduler.start(queueId);
    await settle(10);
    assert.equal(h.runs.get(runId)?.status, 'done', 'the stopped run continued from its paused node');
    assert.equal(h.runs.get(runId)?.nodes.n2?.output, 'ok after continue');
    assert.equal(h.runs.get(runId)?.nodes.n3?.status, 'done');
    assert.equal(h.queues.get(queueId)!.items[0]?.state, 'done');
    assert.equal(h.queues.get(queueId)!.items[0]?.runId, runId, 'the same run id');
    assert.equal(h.runs.listAll().length, 1, 'no fresh run');
    assert.equal(n2Calls, 2);
  });

  test('S11-7: after a reload a retried item is not settled by its earlier failed run (reattach ignores runs older than the re-queue)', async () => {
    const h = harness();
    const queueId = await makeQueue(h, { onFailure: 'skip' });
    let n2Calls = 0;
    h.spawner.auto = (spec) => { if (spec.nodeId !== 'n2') return done(''); n2Calls += 1; return n2Calls === 1 ? fail('boom') : done('ok'); };
    h.scheduler.addItem(queueId, '需求 A');
    await settle(10);
    const failedRun = h.runs.listAll()[0]!;
    assert.equal(failedRun.status, 'failed');
    assert.equal(h.queues.get(queueId)!.items[0]?.state, 'failed', 'with `skip` the queue went on; the item itself stays failed');
    // A fresh retry on a paused queue waits in the queue — the state a reload catches it in.
    h.scheduler.pause(queueId);
    assert.ok(h.scheduler.retryItem(queueId, h.queues.get(queueId)!.items[0]!.id).ok);
    assert.equal(h.queues.get(queueId)!.items[0]?.state, 'queued');
    const h2 = restart(h);
    h2.scheduler.attach();
    assert.equal(h2.queues.get(queueId)!.items[0]?.state, 'queued', 'the old failed run must not settle the retried item');
    h2.spawner.auto = (spec) => done('ok');
    h2.scheduler.start(queueId);
    await settle(10);
    const doneItem = h2.queues.get(queueId)!.items[0]!;
    assert.equal(doneItem.state, 'done');
    assert.notEqual(doneItem.runId, failedRun.id, 'a fresh run');
  });

  test('after a crash between start() and the write, the run is adopted by its origin; a running item with no run goes back to queued', async () => {
    const h = harness();
    const queueId = await makeQueue(h);
    const graphId = h.queues.get(queueId)!.graphId;
    h.scheduler.pause(queueId);
    h.scheduler.addItem(queueId, 'A\nB');
    // A run that exists for A (origin set) while the item still says queued.
    const graph = h.graphs.get(graphId)!;
    const stray = h.runs.create({ graph, sessionId: 's', inputs: { n1: 'A' }, origin: { queueId, itemId: h.queues.get(queueId)!.items[0]!.id } });
    // B is marked running with a run id that does not exist (the process died before the run was created).
    const storeQueue = h.queues.get(queueId)!;
    await h.queues.put({ ...storeQueue, state: 'active', items: storeQueue.items.map((item, index) => (index === 1 ? { ...item, state: 'running', runId: 'r_gone' } : item)) });
    const r = restart(h);
    r.scheduler.attach();
    const queue = r.queues.get(queueId)!;
    assert.equal(queue.items.find((item) => item.title === 'A')?.state, 'running', 'A adopted the stray run');
    assert.equal(queue.items.find((item) => item.title === 'A')?.runId, stray.id);
    assert.equal(queue.items.find((item) => item.title === 'B')?.state, 'queued', 'B has no run → not started yet');
    assert.equal(queue.items.find((item) => item.title === 'B')?.runId, undefined);
    assert.equal(r.spawner.calls.length, 0, 'B waits behind the (paused) adopted run');
    // Mark the stray run done: A settles, B starts.
    r.runs.patch(stray.id, { status: 'done', endedAt: 1 });
    await settle();
    assert.equal(r.queues.get(queueId)?.items.find((item) => item.title === 'A')?.state, 'done');
    assert.equal(r.queues.get(queueId)?.items.find((item) => item.title === 'B')?.state, 'running');
  });

  test('the Remote face (S11-2): commands answer with the queue, refuse malformed requests, and the stream yields the list then every change', async () => {
    const h = harness();
    const service = new AiNodeService({ graphs: h.graphs, runs: h.runs, runner: h.runner, queues: h.queues, scheduler: h.scheduler });
    const graph = await h.graphs.save(oneAgentGraph());
    const created = await service.queueCreate({ sessionId: 's', graphId: graph.id, onFailure: 'skip', prefix: 'P' });
    assert.ok(created.ok);
    const queueId = created.ok ? created.data.queue.id : '';
    assert.equal(created.ok && created.data.queue.onFailure, 'skip');
    const bad = await service.queueCreate({ sessionId: 's', graphId: 'missing' });
    assert.ok(!bad.ok && bad.code === 'NOT_FOUND');
    const badText = await service.queueAddItem({ queueId, text: 42 as never });
    assert.ok(!badText.ok && badText.code === 'BAD_REQUEST');
    const badMove = await service.queueMoveItem({ queueId, itemId: 'x', where: 'sideways' as never });
    assert.ok(!badMove.ok && badMove.code === 'BAD_REQUEST');
    const badDecide = await service.queueDecide({ queueId, decision: 'maybe' as never });
    assert.ok(!badDecide.ok && badDecide.code === 'BAD_REQUEST');
    const listed = await service.queueList({ sessionId: 's' });
    assert.ok(listed.ok && listed.data.queues.length === 1);
    const other = await service.queueList({ sessionId: 'elsewhere' });
    assert.ok(other.ok && other.data.queues.length === 0, 'queues are per session');
    const without = new AiNodeService({ graphs: h.graphs, runs: h.runs, runner: h.runner });
    const unavailable = await without.queueList({ sessionId: 's' });
    assert.ok(!unavailable.ok && unavailable.code === 'UNAVAILABLE', 'no stores → UNAVAILABLE, never a crash');
    // The stream: the current list first, then a frame per change.
    h.scheduler.pause(queueId);
    const controller = new AbortController();
    const frames: string[] = [];
    const consume = (async () => {
      for await (const frame of service.watchQueues({ sessionId: 's' }, controller.signal)) frames.push(frame.queues[0]?.items.map((item) => item.title).join(',') ?? '');
    })();
    await settle(2);
    const added = await service.queueAddItem({ queueId, text: 'A\nB' });
    assert.ok(added.ok);
    assert.deepEqual(added.ok ? added.data.queue.items.map((item) => item.title) : [], ['A', 'B'], 'the reply carries the whole queue');
    await settle(2);
    controller.abort();
    await consume;
    assert.ok(frames.length >= 2, `snapshot + the change(s) (${frames.join(' | ')})`);
    assert.equal(frames[0], '', 'the snapshot comes first');
    assert.equal(frames[frames.length - 1], 'A,B');
  });
});
