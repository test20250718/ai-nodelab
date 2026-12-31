import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { attachBridge, makeRunnerExecutor, pendingQuestionOf, waitingNodeIds } from '../src/host/wechat/bridgeService.ts';
import type { ActionExecutor } from '../src/host/wechat/bridgeService.ts';
import type { InboundMessage } from '../src/host/wechat/poller.ts';
import type { WechatModule } from '../src/host/wechat/index.ts';
import type { RunnerAnswerResult, RunnerControlResult, RunnerStopResult } from '../src/host/runner.ts';
import type { Run } from '../src/shared/run-types.ts';

/** A run with n1 done, n2 running or parked on a human question, n3 not started. */
function makeRun(id: string, name: string, status: 'running' | 'paused', startedAt: number, waiting?: { question: string; recommend?: string; answered?: boolean }): Run {
  const escalation = waiting === undefined ? undefined : {
    layer: 0,
    at: 1,
    reason: '需要拍板',
    packet: { runId: id, nodeId: 'n2', nodeTitle: '实现', role: '', task: '', upstream: [], attempted: '', reason: '需要拍板', question: waiting.question, layer: 0, ...(waiting.recommend === undefined ? {} : { recommend: waiting.recommend }) },
    ...(waiting.answered ? { decision: { action: 'answer' as const, answer: 'ok' } } : {}),
  };
  return {
    id,
    graphId: 'g',
    graphName: name,
    sessionId: 's',
    status,
    inputs: {},
    chain: { layers: [], maxEscalations: 1 },
    startedAt,
    graphSnapshot: {
      nodes: [
        { id: 'n1', op: 'input', title: '需求', pos: [0, 0], args: { value: '' } },
        { id: 'n2', op: 'agent', title: '实现', pos: [200, 0], args: {} },
        { id: 'n3', op: 'output', title: '结果', pos: [400, 0], args: { template: '' } },
      ],
      edges: [],
    },
    nodes: {
      n1: { status: 'done', steps: 0, escalations: [], output: 'x' },
      n2: waiting === undefined ? { status: 'running', steps: 1, escalations: [] } : { status: waiting.answered ? 'done' : 'waiting_human', steps: 1, escalations: [escalation] },
    },
  } as unknown as Run;
}

const DEV = () => makeRun('r1', '开发', 'paused', 10, { question: '先做 A 还是 B？', recommend: '按推荐：先做 A。' });
const BUG = () => makeRun('r2', '修 bug', 'running', 20);

function fakeWechat() {
  const sent: string[] = [];
  const tokens: (string | undefined)[] = [];
  const calls: (string | undefined)[] = [];
  let handler: ((message: InboundMessage) => Promise<void> | void) | undefined;
  let failCode: string | undefined;
  const mod = {
    setOnMessage(next: ((message: InboundMessage) => Promise<void> | void) | undefined): void {
      calls.push(next === undefined ? 'unset' : 'set');
      handler = next;
    },
    async sendText(text: string, token?: string): Promise<{ ok: boolean; code?: string; error?: string; throttled?: boolean; sent: number }> {
      if (failCode !== undefined) return { ok: false, code: failCode, error: 'boom', throttled: true, sent: 0 };
      sent.push(text);
      tokens.push(token);
      return { ok: true, sent: 1 };
    },
  };
  return {
    sent,
    tokens,
    calls,
    mod: mod as unknown as WechatModule,
    failWith(code: string): void {
      failCode = code;
    },
    async say(text: string, token = 'tok'): Promise<void> {
      assert.ok(handler !== undefined, 'a handler is installed');
      await handler({ text, fromUserId: 'u', contextToken: token, at: 1 });
    },
  };
}

/** A `Runner` double that records calls and mutates the fake runs like the real one would. */
function fakeRunner(runs: Run[]) {
  const find = (id: string): Run | undefined => runs.find((r) => r.id === id);
  const runner = {
    calls: [] as string[],
    /** What the next `answer` returns; tests set it. */
    answerResult: { ok: true } as RunnerAnswerResult,
    async answer(runId: string, nodeId: string, text: string): Promise<RunnerAnswerResult> {
      this.calls.push(`answer:${runId}:${nodeId}:${text}`);
      return this.answerResult;
    },
    pause(runId: string): RunnerControlResult {
      this.calls.push(`pause:${runId}`);
      const run = find(runId);
      if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
      if (run.status !== 'running') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
      run.status = 'paused';
      return { ok: true, run };
    },
    resume(runId: string): RunnerControlResult {
      this.calls.push(`resume:${runId}`);
      const run = find(runId);
      if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
      if (run.status !== 'paused') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
      run.status = 'running';
      return { ok: true, run };
    },
    stop(runId: string): RunnerStopResult {
      this.calls.push(`stop:${runId}`);
      const run = find(runId);
      if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
      if (run.status !== 'running' && run.status !== 'paused') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
      run.status = 'stopped';
      return { ok: true, run };
    },
  };
  return runner;
}

describe('wechat bridge service (S9-2 wiring)', () => {
  test('「状态」answers with the numbered list of running / paused runs, newest first; detach uninstalls', async () => {
    const wechat = fakeWechat();
    const runs = [makeRun('r_old', '老图', 'running', 100), makeRun('r_new', '新图', 'paused', 200), makeRun('r_done', '完成的', 'running', 300)];
    const bridge = attachBridge(wechat.mod, { listAll: () => runs, get: (id: string) => runs.find((r) => r.id === id) });
    assert.deepEqual(wechat.calls, ['set']);
    await wechat.say('状态');
    assert.equal(wechat.sent.length, 1);
    assert.deepEqual(wechat.tokens, ['tok'], 'replies use the token of the message being answered');
    assert.match(wechat.sent[0]!, /^运行中的图（3）：\n1\. 完成的 — 运行中 1\/3，正在：实现\n2\. 新图 — 已暂停 1\/3，正在：实现\n3\. 老图 — 运行中 1\/3，正在：实现\n回复数字查看；0 取消。$/);
    bridge.detach();
    assert.deepEqual(wechat.calls, ['set', 'unset'], 'the disposer uninstalls the handler');
    assert.equal(typeof bridge.messageArrived, 'function');
    assert.equal(typeof bridge.openAsk, 'function');
  });

  test('a reply that cannot be sent stops the remaining replies of that message and is logged', async () => {
    const wechat = fakeWechat();
    const long = `第一行\n${'很长的说明。'.repeat(400)}`;
    const runs = [makeRun('r1', '开发', 'paused', 10, { question: long })];
    const logs: string[] = [];
    attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => logs.push(line));
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('看');
    assert.ok(wechat.sent.length >= 2, `the question is split into pieces: ${wechat.sent.length}`);
    wechat.sent.length = 0;
    wechat.failWith('-2');
    await wechat.say('状态');
    await wechat.say('1');
    assert.deepEqual(wechat.sent, [], 'nothing goes out while the channel is throttled');
    assert.ok(logs.some((line) => /reply not sent \(-2\)/.test(line)), logs.join('\n'));
  });

  test('an executor failure is logged; the replies of the message still go out', async () => {
    const wechat = fakeWechat();
    const runs = [makeRun('r1', '开发', 'paused', 10, { question: 'Q' })];
    const logs: string[] = [];
    const throwing: ActionExecutor = async () => {
      throw new Error('answer failed');
    };
    attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => logs.push(line), throwing);
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('看');
    await wechat.say('好');
    assert.deepEqual(wechat.sent.slice(-1), ['⚠「开发」实现 需要你拍板（完成 1/3）：\nQ\n直接回复文字 = 你的答复；0 = 稍后在电脑上处理。'], 'the question went out; the failed answer produced no receipt');
    assert.ok(logs.some((line) => /action answer failed: answer failed/.test(line)), logs.join('\n'));
  });

  test('pendingQuestionOf / waitingNodeIds: only a node parked on an undecided human escalation counts', () => {
    const asked = makeRun('r1', '开发', 'paused', 10, { question: 'Q？', recommend: 'R' });
    assert.deepEqual(pendingQuestionOf(asked, 'n2'), { runId: 'r1', graphName: '开发', nodeId: 'n2', nodeTitle: '实现', question: 'Q？', recommend: 'R' });
    assert.equal(pendingQuestionOf(makeRun('r2', 'x', 'paused', 10, { question: 'Q？', answered: true }), 'n2'), undefined, 'answered → none');
    assert.equal(pendingQuestionOf(makeRun('r3', 'x', 'running', 10), 'n2'), undefined, 'not parked → none');
    assert.equal(pendingQuestionOf(asked, 'n3'), undefined, 'unknown node → none');
    assert.equal(pendingQuestionOf(undefined, 'n2'), undefined, 'no run → none');
    assert.deepEqual(waitingNodeIds(asked), ['n2']);
    assert.deepEqual(waitingNodeIds(BUG()), []);
    assert.deepEqual(waitingNodeIds(undefined), []);
  });
});

describe('bridge service + Runner executor (S9-3 answers)', () => {
  function setup(runs: Run[], beforeMessage?: (message: InboundMessage) => Promise<void>) {
    const wechat = fakeWechat();
    const runner = fakeRunner(runs);
    const logs: string[] = [];
    const bridge = attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => logs.push(line), makeRunnerExecutor(runner, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }), beforeMessage);
    return { wechat, runner, logs, bridge };
  }

  test('状态 → 2 → 看 → 推荐: the recommendation is the answer, the receipt names the graph, the answer state closes', async () => {
    const runs = [BUG(), DEV()];
    const { wechat, runner } = setup(runs);
    await wechat.say('状态');
    await wechat.say('2'); // newest first: 1 = 修 bug, 2 = 开发
    assert.match(wechat.sent[1]!, /^「开发」 已暂停 · 完成 1\/3/);
    await wechat.say('看');
    assert.match(wechat.sent[2]!, /^⚠「开发」实现 需要你拍板（完成 1\/3）：\n先做 A 还是 B？\n推荐：按推荐：先做 A。/);
    wechat.sent.length = 0;
    await wechat.say('推荐');
    assert.deepEqual(runner.calls, ['answer:r1:n2:按推荐：先做 A。'], 'Runner.answer receives packet.recommend verbatim');
    assert.deepEqual(wechat.sent, ['已答复，「开发」继续运行。']);
    await wechat.say('那继续吧');
    assert.deepEqual(wechat.sent.slice(-1), ['发「状态」看运行中的图；发「帮助」看全部命令。'], 'the question is settled: free text is free text again');
    assert.equal(runner.calls.length, 1, 'no second answer');
  });

  test('free text is the answer as typed; NOT_WAITING → 「已经处理过了」 and the state closes; another failure keeps asking', async () => {
    const runs = [BUG(), makeRun('r1', '开发', 'paused', 10, { question: '先做 A 还是 B？' })];
    const { wechat, runner } = setup(runs);
    await wechat.say('状态');
    await wechat.say('2');
    await wechat.say('看');
    wechat.sent.length = 0;

    runner.answerResult = { ok: false, code: 'NOT_WAITING', message: 'node n2 is not waiting for a decision' };
    await wechat.say('就按 A 做');
    assert.deepEqual(runner.calls, ['answer:r1:n2:就按 A 做']);
    assert.deepEqual(wechat.sent, ['这个问题已经处理过了。'], 'idempotent: no error text for a replayed / already-handled question');
    await wechat.say('再想想');
    assert.deepEqual(wechat.sent.slice(-1), ['发「状态」看运行中的图；发「帮助」看全部命令。'], 'the answer state was left');

    // Re-open and fail differently: the question stays open so the next text retries.
    await wechat.say('看');
    runner.answerResult = { ok: false, code: 'START_FAILED', message: 'subagent service unavailable' };
    wechat.sent.length = 0;
    await wechat.say('按 B');
    assert.deepEqual(wechat.sent, ['答复没有送出去：subagent service unavailable\n请直接回复文字重试；发 0 稍后在电脑上处理。']);
    runner.answerResult = { ok: true };
    await wechat.say('按 B');
    assert.deepEqual(runner.calls.slice(-1), ['answer:r1:n2:按 B'], 'still asking → the retry is the answer');
    assert.deepEqual(wechat.sent.slice(-1), ['已答复，「开发」继续运行。']);
  });

  test('「推荐」without a recommendation asks for the user\'s own words; nothing reaches the runner', async () => {
    const runs = [makeRun('r1', '开发', 'paused', 10, { question: 'Q？' })];
    const { wechat, runner } = setup(runs);
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('看');
    wechat.sent.length = 0;
    await wechat.say('推荐');
    assert.deepEqual(wechat.sent, ['这个问题没有给出推荐做法，请直接回复你的答复；0 = 稍后在电脑上处理。']);
    assert.deepEqual(runner.calls, []);
    await wechat.say('0');
    assert.deepEqual(wechat.sent.slice(-1), ['好，稍后在电脑上处理。']);
    await wechat.say('推荐');
    assert.deepEqual(wechat.sent.slice(-1), ['现在没有在答复的问题。发「状态」选一个图，再发「看」查看待拍板的问题。']);
  });

  test('a push that lands in beforeMessage is NOT answered by the text already on its way; the next text is', async () => {
    const runs = [BUG(), DEV()];
    const { wechat, runner, bridge } = setup(runs, async () => {
      bridge.openAsk('r1', 'n2');
    });
    await wechat.say('在吗');
    assert.deepEqual(wechat.sent, ['发「状态」看运行中的图；发「帮助」看全部命令。'], 'typed before the push was seen');
    assert.deepEqual(runner.calls, []);
    await wechat.say('好，按推荐来');
    assert.deepEqual(runner.calls, ['answer:r1:n2:好，按推荐来'], 'the pushed question is what the next free text answers');
    // And the pushed run is the focused one: 暂停 acts on it (it is paused already → the Chinese reason).
    await wechat.say('暂停');
    assert.deepEqual(wechat.sent.slice(-1), ['当前状态不能暂停：这个图已经是暂停状态。']);
  });

  test('beforeMessage failures are logged and never block the bridge', async () => {
    const runs = [BUG()];
    const { wechat, logs } = setup(runs, async () => {
      throw new Error('flush exploded');
    });
    await wechat.say('状态');
    assert.match(wechat.sent[0]!, /^运行中的图（1）：/);
    assert.ok(logs.some((line) => /beforeMessage failed: flush exploded/.test(line)), logs.join('\n'));
  });
});

describe('bridge service + Runner executor (S9-4 run control)', () => {
  function setup(runs: Run[]) {
    const wechat = fakeWechat();
    const runner = fakeRunner(runs);
    const logs: string[] = [];
    attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => logs.push(line), makeRunnerExecutor(runner, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }));
    return { wechat, runner, logs };
  }

  test('no focus → 先发「状态」; pause → resume → stop with receipts; the resume points at the surviving question', async () => {
    const dev = DEV();
    const bug = BUG();
    const { wechat, runner } = setup([bug, dev]);
    await wechat.say('继续');
    assert.deepEqual(wechat.sent, ['先发「状态」查看运行中的图。']);
    await wechat.say('暂停');
    assert.deepEqual(wechat.sent.slice(-1), ['先发「状态」查看运行中的图。']);
    await wechat.say('停止');
    assert.deepEqual(runner.calls, [], 'nothing reaches the runner without a focus');

    await wechat.say('状态'); // 1 = 修 bug (running), 2 = 开发 (paused, waiting)
    await wechat.say('1');
    await wechat.say('暂停');
    assert.deepEqual(runner.calls, ['pause:r2']);
    assert.deepEqual(wechat.sent.slice(-1), ['已暂停「修 bug」']);
    assert.equal(bug.status, 'paused');
    await wechat.say('暂停');
    assert.deepEqual(wechat.sent.slice(-1), ['当前状态不能暂停：这个图已经是暂停状态。'], 'checked before the runner is called');
    await wechat.say('继续');
    assert.deepEqual(runner.calls.slice(-1), ['resume:r2']);
    assert.deepEqual(wechat.sent.slice(-1), ['已继续「修 bug」'], 'no waiting question → no extra line');

    await wechat.say('状态');
    await wechat.say('2');
    await wechat.say('继续');
    assert.deepEqual(runner.calls.slice(-1), ['resume:r1']);
    assert.deepEqual(wechat.sent.slice(-1), ['已继续「开发」\n有 1 条待你拍板，发「看」查看。']);
    assert.equal(dev.status, 'running');
    wechat.sent.length = 0;
    await wechat.say('先做 A');
    assert.deepEqual(runner.calls.slice(-1), ['answer:r1:n2:先做 A'], 'the surviving question was opened by the receipt: free text answers it');
    assert.deepEqual(wechat.sent, ['已答复，「开发」继续运行。']);
  });

  test('stop asks once, 「确认停止」 stops, 0 cancels; a runner refusal is reported with its reason', async () => {
    const bug = BUG();
    const { wechat, runner } = setup([bug]);
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('停止');
    assert.deepEqual(runner.calls, [], 'the first 「停止」 only asks');
    assert.deepEqual(wechat.sent.slice(-1), ['停止「修 bug」？回复「确认停止」执行，0 取消。']);
    await wechat.say('0');
    assert.deepEqual(wechat.sent.slice(-1), ['已取消。']);
    assert.deepEqual(runner.calls, []);

    // 0 also left the focus: pick the run again, then stop for real.
    await wechat.say('停止');
    assert.deepEqual(wechat.sent.slice(-1), ['先发「状态」查看运行中的图。'], 'no focus after 0');
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('停止');
    await wechat.say('确认停止');
    assert.deepEqual(runner.calls, ['stop:r2']);
    assert.deepEqual(wechat.sent.slice(-1), ['已停止「修 bug」']);
    assert.equal(bug.status, 'stopped');

    // The runner itself refusing (a race the bridge's pre-check cannot see) is phrased, not raw.
    const dev = DEV();
    const second = setup([dev]);
    second.runner.pause = () => ({ ok: false, code: 'UNAVAILABLE', message: 'subagent service unavailable' });
    await second.wechat.say('状态');
    await second.wechat.say('1');
    second.runner.resume = () => ({ ok: false, code: 'UNAVAILABLE', message: 'subagent service unavailable' });
    await second.wechat.say('继续');
    assert.deepEqual(second.wechat.sent.slice(-1), ['没能继续：subagent service unavailable']);
  });

  test('a stop closes its run\'s open question (free text afterwards is not an answer)', async () => {
    const dev = DEV();
    const { wechat, runner } = setup([dev]);
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('看');
    await wechat.say('停止');
    await wechat.say('确认停止');
    assert.deepEqual(runner.calls, ['stop:r1']);
    await wechat.say('好的');
    assert.deepEqual(runner.calls, ['stop:r1'], 'no answer for a stopped run');
    assert.deepEqual(wechat.sent.slice(-1), ['发「状态」看运行中的图；发「帮助」看全部命令。']);
  });
});
