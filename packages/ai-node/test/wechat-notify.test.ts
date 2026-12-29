import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { WechatNotifier, notifyKey, packBatches, pendingText, pushText } from '../src/host/wechat/notify.ts';
import { WECHAT_NOTIFIED_LIMIT, WechatStore, type WechatPending, type WechatTable } from '../src/host/wechat/wechat-store.ts';
import type { SendOutcome } from '../src/host/wechat/index.ts';
import { questionText } from '../src/host/wechat/texts.ts';
import type { NodeRun, NodeStatus, Run, RunStatus } from '../src/shared/run-types.ts';

class MemoryTable {
  readonly map = new Map<string, unknown>();
  get(key: string) {
    return this.map.get(key);
  }
  entries() {
    return this.map.entries() as IterableIterator<[string, unknown]>;
  }
  get size() {
    return this.map.size;
  }
  async put(key: string, value: unknown) {
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}

function openStore(table = new MemoryTable()): WechatStore {
  return WechatStore.fromTable({ table: table as WechatTable, close: async () => undefined, now: () => 5 });
}

interface NodeSpec {
  id: string;
  title: string;
  status: NodeStatus;
  /** The question of the LAST escalation (the node asked `escalations` times). */
  question?: string;
  recommend?: string;
  /** The last escalation already carries a decision (answered elsewhere). */
  decided?: boolean;
  escalations?: number;
}

/** A run whose node states are built from `specs` (every earlier escalation is answered). */
function makeRun(id: string, graphName: string, status: RunStatus, startedAt: number, specs: NodeSpec[]): Run {
  const nodes: Record<string, NodeRun> = {};
  const snapshotNodes = specs.map((spec, index) => ({ id: spec.id, op: 'agent' as const, title: spec.title, pos: [index * 200, 0], args: {} }));
  for (const spec of specs) {
    const count = spec.escalations ?? (spec.question === undefined ? 0 : 1);
    const escalations = Array.from({ length: count }, (_, index) => {
      const last = index === count - 1;
      const question = last ? spec.question ?? '需要拍板' : `早先的问题 ${index + 1}`;
      return {
        layer: 0,
        at: 1,
        reason: question,
        ...(last ? { packet: { runId: id, nodeId: spec.id, nodeTitle: spec.title, role: '', task: '', upstream: [], attempted: '', reason: question, question, layer: 0, ...(spec.recommend === undefined ? {} : { recommend: spec.recommend }) } } : {}),
        ...(!last || spec.decided ? { decision: { action: 'answer' as const, answer: `答复 ${index + 1}` } } : {}),
      };
    });
    nodes[spec.id] = { status: spec.status, steps: 1, escalations };
  }
  return {
    id,
    graphId: 'g',
    graphName,
    sessionId: 's',
    status,
    inputs: {},
    chain: { layers: [], maxEscalations: 1 },
    startedAt,
    graphSnapshot: { nodes: snapshotNodes, edges: [] },
    nodes,
  } as unknown as Run;
}

function fakeRuns(list: Run[]) {
  const listeners = new Set<(run: Run) => void>();
  return {
    list,
    subscribe(listener: (run: Run) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: (id: string) => list.find((run) => run.id === id),
    listAll: () => [...list].sort((a, b) => a.startedAt - b.startedAt),
    emit(run: Run): void {
      for (const listener of listeners) listener(run);
    },
    listenerCount: () => listeners.size,
  };
}

function fakeSend() {
  const sent: string[] = [];
  let outcome: SendOutcome = { ok: true, sent: 1 };
  let gate: Promise<void> | undefined;
  return {
    sent,
    async send(text: string): Promise<SendOutcome> {
      if (gate !== undefined) await gate;
      if (outcome.ok) sent.push(text);
      return outcome;
    },
    failWith(code: string): void {
      outcome = { ok: false, code, error: 'boom', throttled: code === '-2', sent: 0 };
    },
    succeed(): void {
      outcome = { ok: true, sent: 1 };
    },
    gateWith(promise: Promise<void>): void {
      gate = promise;
    },
  };
}

/** A run with n1 done and n2 parked on a question (n3 pending): progress 1/3. */
const ASKING = (): Run => makeRun('r1', 'develop', 'running', 10, [
  { id: 'n1', title: '需求', status: 'done' },
  { id: 'n2', title: '需求确认', status: 'waiting_human', question: '是否先做需求确认？', recommend: '先确认需求' },
  { id: 'n3', title: '结果', status: 'pending' },
]);

const ASKING_TEXT = questionText({ runId: 'r1', graphName: 'develop', nodeId: 'n2', nodeTitle: '需求确认', question: '是否先做需求确认？', recommend: '先确认需求' }, '1/3');

function setup(runsSource = fakeRuns([ASKING()])) {
  const store = openStore();
  const send = fakeSend();
  const logs: string[] = [];
  const opened: [string, string][] = [];
  const notifier = new WechatNotifier({ store, runs: runsSource, send: send.send, log: (line) => logs.push(line), now: () => 1000 });
  notifier.setOpenAsk((runId, nodeId) => opened.push([runId, nodeId]));
  return { store, send, logs, opened, notifier, runsSource };
}

describe('wechat notify: detection (S9-3)', () => {
  test('a node parking on the human layer is queued (persisted with everything the push needs) and pushed once; the bridge opens on it', async () => {
    const { store, send, opened, notifier } = setup();
    await store.patch({ contextToken: 'tok' });
    const unwatch = notifier.start();
    await notifier.flush();
    assert.deepEqual(send.sent, [ASKING_TEXT], 'one message, the 「看」format with the recommendation');
    assert.deepEqual(opened, [['r1', 'n2']], 'the last pushed question is what free text answers');
    assert.deepEqual(store.load().pending, [], 'dequeued after the send');
    assert.deepEqual(store.load().notified, ['r1:n2:1'], 'the key is remembered');
    unwatch();
  });

  test('the queue record carries question / recommend / at / graph name / node title / progress', () => {
    const { store, notifier } = setup();
    notifier.scan(ASKING());
    const item = store.load().pending[0];
    assert.deepEqual(item, { runId: 'r1', nodeId: 'n2', question: '是否先做需求确认？', recommend: '先确认需求', at: 1000, graphName: 'develop', nodeTitle: '需求确认', progress: '1/3' });
    assert.equal(pendingText(item!), ASKING_TEXT);
    assert.deepEqual(notifier.pending, [item]);
  });

  test('not queued: a running node, an answered question, a run that ended, a packet-less escalation', () => {
    const { store, send, notifier } = setup(fakeRuns([]));
    notifier.scan(makeRun('r_run', 'x', 'running', 1, [{ id: 'n1', title: '实现', status: 'running' }]));
    notifier.scan(makeRun('r_done', 'x', 'paused', 1, [{ id: 'n1', title: '实现', status: 'waiting_human', question: 'Q？', decided: true }]));
    notifier.scan(makeRun('r_end', 'x', 'done', 1, [{ id: 'n1', title: '实现', status: 'waiting_human', question: 'Q？' }]));
    notifier.scan(makeRun('r_no', 'x', 'paused', 1, [{ id: 'n1', title: '实现', status: 'waiting_human', escalations: 0 }]));
    assert.deepEqual(store.load().pending, []);
    assert.deepEqual(send.sent, []);
    assert.deepEqual(store.load().notified, undefined, 'nothing pushed → nothing remembered');
  });

  test('frames: the same question in many frames is pushed once; asked again after an answer → pushed again under a new key', async () => {
    const { store, send, notifier, runsSource } = setup();
    await store.patch({ contextToken: 'tok' });
    notifier.start();
    await notifier.flush();
    const run = runsSource.list[0]!;
    runsSource.emit(run);
    runsSource.emit({ ...run, status: 'paused' });
    await notifier.flush();
    assert.equal(send.sent.length, 1, 're-subscribing frames do not re-push');
    assert.deepEqual(store.load().notified, ['r1:n2:1']);

    // Answered (the node runs again), then it asks a second question.
    const nodes = { ...run.nodes, n2: { ...run.nodes.n2!, status: 'running' as const, escalations: [{ ...run.nodes.n2!.escalations[0]!, decision: { action: 'answer' as const, answer: '好' } }] } };
    runsSource.emit({ ...run, nodes });
    await notifier.flush();
    assert.equal(send.sent.length, 1, 'an answered question is not a new one');

    const second = makeRun('r1', 'develop', 'running', 10, [{ id: 'n1', title: '需求', status: 'done' }, { id: 'n2', title: '需求确认', status: 'waiting_human', question: '那 B 呢？', escalations: 2 }, { id: 'n3', title: '结果', status: 'pending' }]);
    runsSource.emit(second);
    await notifier.flush();
    assert.equal(send.sent.length, 2, 'a second question is a new key');
    assert.match(send.sent[1]!, /那 B 呢？/);
    assert.deepEqual(store.load().notified, ['r1:n2:1', 'r1:n2:2']);
    assert.equal(notifyKey('r1', 'n2', 2), 'r1:n2:2');
  });

  test('a question decided elsewhere (desktop) or whose run ended is dropped from the queue before it is pushed', async () => {
    const { store, send, notifier, runsSource } = setup(fakeRuns([ASKING(), makeRun('r9', '另一个', 'running', 20, [{ id: 'n1', title: '实现', status: 'waiting_human', question: 'Q9？' }])]));
    notifier.start(); // no token yet → everything stays queued
    assert.deepEqual(store.load().pending.map((item) => item.runId), ['r1', 'r9']);

    const [r1, r9] = runsSource.list as [Run, Run];
    runsSource.emit({ ...r9, status: 'stopped' });
    runsSource.emit({ ...r1, nodes: { ...r1.nodes, n2: { ...r1.nodes.n2!, status: 'running', escalations: [{ ...r1.nodes.n2!.escalations[0]!, decision: { action: 'answer' as const, answer: 'ok' } }] } } });
    await store.patch({ contextToken: 'tok' });
    await notifier.flush();
    assert.deepEqual(store.load().pending, []);
    assert.deepEqual(send.sent, [], 'nothing stale reaches the phone');
    assert.deepEqual(store.load().notified, ['r1:n2:1', 'r9:n1:1'], 'pushed keys are kept (they were queued, not re-asked)');
  });

  test('a reload does not push the same question twice; what was queued is still queued', async () => {
    const table = new MemoryTable();
    const store = openStore(table);
    const send = fakeSend();
    const runsSource = fakeRuns([ASKING()]);
    // No token at first: the sweep queues the question and nothing goes out.
    const first = new WechatNotifier({ store, runs: runsSource, send: send.send, now: () => 1000 });
    const unwatchFirst = first.start();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(send.sent, []);
    assert.equal(store.load().pending.length, 1);

    // "Reload": a new notifier over the same table. The question is still parked and would be
    // swept again — but its key was remembered, so it is not queued twice. The old one is unwound
    // first and stays quiet for good.
    unwatchFirst();
    const second = new WechatNotifier({ store, runs: runsSource, send: send.send, now: () => 2000 });
    const unwatch = second.start();
    assert.equal(second.pending.length, 1, 'the persisted queue is reloaded, not doubled');
    assert.deepEqual(send.sent, [], 'still no token → still queued');
    await store.patch({ contextToken: 'tok' });
    await second.flush();
    assert.deepEqual(send.sent, [ASKING_TEXT]);
    unwatch();
    assert.equal(runsSource.listenerCount(), 0, 'start() returns the unsubscribe');
    runsSource.emit({ ...runsSource.list[0]!, status: 'paused' });
    assert.deepEqual(store.load().pending, []);
    // The replaced notifier neither scans nor pushes any more.
    assert.equal(first.scan(ASKING()), false);
    assert.equal(await first.flush(), 0);
  });

  test('remembered keys are capped at the most recent 500', async () => {
    const { store, notifier } = setup(fakeRuns([]));
    for (let i = 1; i <= WECHAT_NOTIFIED_LIMIT + 2; i++) {
      notifier.scan(makeRun('r', 'x', 'running', 1, [{ id: 'n1', title: '实现', status: 'waiting_human', question: `问题 ${i}`, escalations: i }]));
    }
    await store.patch({ contextToken: 'tok' });
    await notifier.flush();
    const notified = store.load().notified!;
    assert.equal(notified.length, WECHAT_NOTIFIED_LIMIT);
    assert.equal(notified[0], notifyKey('r', 'n1', 3), 'the oldest two fell off');
    assert.equal(notified.at(-1), notifyKey('r', 'n1', WECHAT_NOTIFIED_LIMIT + 2));
  });
});

describe('wechat notify: flushing (S9-3, 调研 §4.3)', () => {
  test('no context_token → nothing sent, everything kept, logged; a token later → flushed', async () => {
    const { store, send, logs, opened, notifier } = setup();
    notifier.start();
    await notifier.flush();
    assert.equal(send.sent.length, 0);
    assert.equal(store.load().pending.length, 1);
    assert.ok(logs.some((line) => /1 push\(es\) queued, no context_token yet/.test(line)), logs.join('\n'));
    assert.deepEqual(opened, []);
    await store.patch({ contextToken: 'tok' });
    await notifier.flush();
    assert.deepEqual(send.sent, [ASKING_TEXT]);
    assert.deepEqual(opened, [['r1', 'n2']]);
  });

  test('a failed send (-2 / network) keeps the queue and the order, logs, and opens nothing; the next flush delivers', async () => {
    const runsSource = fakeRuns([ASKING(), makeRun('r2', 'bug处理', 'paused', 20, [{ id: 'n1', title: '实现', status: 'waiting_human', question: 'Q2？' }])]);
    const { store, send, logs, opened, notifier } = setup(runsSource);
    await store.patch({ contextToken: 'tok' });
    send.failWith('-2');
    notifier.start();
    await notifier.flush();
    assert.equal(send.sent.length, 0, 'nothing went out');
    assert.deepEqual(store.load().pending.map((item) => item.runId), ['r1', 'r2']);
    assert.ok(logs.some((line) => /push not sent \(-2\): boom; 2 kept/.test(line)), logs.join('\n'));
    assert.deepEqual(opened, [], 'nothing was delivered, so nothing is opened');

    send.failWith('NETWORK');
    await notifier.flush();
    assert.equal(store.load().pending.length, 2);
    assert.ok(logs.some((line) => /push not sent \(NETWORK\)/.test(line)));

    send.succeed();
    await notifier.flush();
    assert.equal(send.sent.length, 1, 'both fit in one message');
    assert.ok(send.sent[0]!.startsWith('你不在时有 2 条待拍板：\n'), send.sent[0]!);
    assert.ok(send.sent[0]!.indexOf('是否先做需求确认？') < send.sent[0]!.indexOf('Q2？'), 'in queue order');
    assert.deepEqual(opened, [['r2', 'n1']], 'the last delivered question is the open one');
    assert.deepEqual(store.load().pending, []);
  });

  test('the first failure stops the round: what was sent before it is dequeued, the rest stays', async () => {
    const runsSource = fakeRuns(['r1', 'r2', 'r3'].map((id, i) => makeRun(id, `图${i}`, 'running', i, [{ id: 'n1', title: `节点${i}`, status: 'waiting_human', question: `${'问'.repeat(1000)}${i}` }])));
    const { store, send, opened, notifier } = setup(runsSource);
    await store.patch({ contextToken: 'tok' });
    // Three overlong questions cannot share a message: three sends, the second fails.
    let calls = 0;
    const failing = { send: async (text: string): Promise<SendOutcome> => { calls += 1; return calls === 2 ? { ok: false, code: '-2', error: 'boom', throttled: true, sent: 0 } : send.send(text); } };
    const notifier2 = new WechatNotifier({ store, runs: runsSource, send: failing.send, now: () => 1000 });
    notifier2.setOpenAsk((runId, nodeId) => opened.push([runId, nodeId]));
    notifier2.start();
    await notifier2.flush();
    assert.equal(calls, 2, 'stopped at the failure');
    assert.equal(send.sent.length, 1, 'only the first went out');
    assert.ok(send.sent[0]!.includes(`${'问'.repeat(1000)}0`), '…and it is r1\'s');
    assert.deepEqual(store.load().pending.map((item) => item.runId), ['r2', 'r3']);
    assert.deepEqual(opened, [['r1', 'n1']]);
  });

  test('a frame that lands while a flush is in flight is pushed in the same round (re-entrant flush folds)', async () => {
    const runsSource = fakeRuns([ASKING()]);
    const { store, send, notifier } = setup(runsSource);
    await store.patch({ contextToken: 'tok' });
    let release!: () => void;
    send.gateWith(new Promise<void>((resolve) => { release = resolve; }));
    notifier.start();
    await new Promise<void>((resolve) => setTimeout(resolve, 0)); // the round starts: r1 is packed and its send waits at the gate
    assert.equal(send.sent.length, 0);
    runsSource.emit(makeRun('r7', '新图', 'running', 30, [{ id: 'n1', title: '实现', status: 'waiting_human', question: 'Q7？' }]));
    const round = notifier.flush();
    assert.equal(send.sent.length, 0, 'still at the gate; the joiner does not start a second round');
    release();
    await round;
    assert.deepEqual(send.sent, [ASKING_TEXT, expectText('r7', '新图', 'n1', '实现', 'Q7？', '0/1')]);
    assert.deepEqual(store.load().pending, []);
    assert.equal(await notifier.flush(), 0, 'nothing left');
  });

  test('a send that throws is logged and keeps the queue', async () => {
    const { store, notifier } = setup();
    await store.patch({ contextToken: 'tok' });
    const logs: string[] = [];
    const throwingSend = async (): Promise<SendOutcome> => {
      throw new Error('socket hang up');
    };
    assert.equal(await new WechatNotifier({ store, runs: fakeRuns([]), send: throwingSend, log: (line) => logs.push(line), now: () => 1 }).flush(), 0, 'an empty queue is a no-op');
    // Queue one item (same store), then flush through a sender that throws.
    notifier.scan(ASKING());
    const second = new WechatNotifier({ store, runs: fakeRuns([]), send: throwingSend, log: (line) => logs.push(line), now: () => 1 });
    assert.equal(await second.flush(), 0);
    assert.equal(second.pending.length, 1);
    assert.ok(logs.some((line) => /notify flush failed: socket hang up/.test(line)), logs.join('\n'));
  });
});

describe('wechat notify: pure helpers', () => {
  const item = (runId: string, n: number): WechatPending => ({ runId, nodeId: 'n1', question: '问'.repeat(n), at: 1, graphName: runId, nodeTitle: '节点' });

  test('packBatches: neighbours share a message while the whole fits; an overlong one sits alone; order kept, nothing lost', () => {
    const items = [item('a', 100), item('b', 100), item('c', 2000), item('d', 50), item('e', 50)];
    const batches = packBatches(items, 1000);
    assert.equal(batches.length, 3);
    assert.deepEqual(batches.map((batch) => batch.map((entry) => entry.runId)), [['a', 'b'], ['c'], ['d', 'e']]);
    assert.deepEqual(batches.flat(), items, 'every item exactly once, in order');
    assert.deepEqual(packBatches([], 10), []);
    assert.deepEqual(packBatches([item('x', 10)], 5).map((batch) => batch.length), [1], 'an item over the limit is still sent (the sender splits it)');
    const many = Array.from({ length: 30 }, (_, i) => item(`r${i}`, 100));
    const packed = packBatches(many, 1000);
    const size = (batch: WechatPending[]): number => batch.reduce((sum, entry) => sum + pendingText(entry).length + 2, -2);
    assert.ok(packed.length > 1 && packed.length < 6, `${packed.length} messages for 30 questions`);
    for (const [index, batch] of packed.entries()) {
      assert.ok(size(batch) <= 1000, `batch ${index} fits`);
      const next = packed[index + 1];
      if (next !== undefined) assert.ok(size([...batch, ...next.slice(0, 1)]) > 1000, `batch ${index} is full: the next question would not have fit`);
    }
    assert.deepEqual(packed.flat(), many, 'maximal packing loses nothing');
  });

  test('pushText: one question → the 「看」text; several → the 「你不在时」header on the first message only', () => {
    const one = [item('a', 10)];
    assert.equal(pushText(1, one, false), pendingText(one[0]!));
    const batches = packBatches([item('a', 10), item('b', 2000)], 1000);
    assert.equal(pushText(2, batches[0]!, true), `你不在时有 2 条待拍板：\n${pendingText(item('a', 10))}`);
    assert.equal(pushText(2, batches[1]!, false), pendingText(item('b', 2000)), 'no header on later messages');
    assert.equal(pushText(1, batches[0]!, true), pendingText(item('a', 10)), 'a single queued question has no header even if first');
    const two = packBatches([item('a', 10), item('b', 10)], 1000)[0]!;
    assert.equal(pushText(2, two, true), `你不在时有 2 条待拍板：\n${pendingText(item('a', 10))}\n\n${pendingText(item('b', 10))}`);
  });

  test('pendingText: the same format as 「看」; missing names fall back to the ids', () => {
    assert.equal(pendingText({ runId: 'r1', nodeId: 'n2', question: 'Q？', recommend: 'R', at: 1, graphName: 'develop', nodeTitle: '需求确认', progress: '5/8' }), questionText({ runId: 'r1', graphName: 'develop', nodeId: 'n2', nodeTitle: '需求确认', question: 'Q？', recommend: 'R' }, '5/8'));
    assert.equal(pendingText({ runId: 'r1', nodeId: 'n2', question: 'Q？', at: 1 }), questionText({ runId: 'r1', graphName: 'r1', nodeId: 'n2', nodeTitle: 'n2', question: 'Q？' }));
  });
});

function expectText(runId: string, graphName: string, nodeId: string, nodeTitle: string, question: string, progress: string): string {
  return questionText({ runId, graphName, nodeId, nodeTitle, question }, progress);
}
