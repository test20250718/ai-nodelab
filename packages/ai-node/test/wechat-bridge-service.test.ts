import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { attachBridge, pendingQuestionOf } from '../src/host/wechat/bridgeService.ts';
import type { InboundMessage } from '../src/host/wechat/poller.ts';
import type { WechatModule } from '../src/host/wechat/index.ts';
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

function fakeWechat() {
  const sent: string[] = [];
  const calls: (string | undefined)[] = [];
  let handler: ((message: InboundMessage) => Promise<void> | void) | undefined;
  let failCode: string | undefined;
  const mod = {
    setOnMessage(next: ((message: InboundMessage) => Promise<void> | void) | undefined): void {
      calls.push(next === undefined ? 'unset' : 'set');
      handler = next;
    },
    async sendText(text: string): Promise<{ ok: boolean; code?: string; error?: string; throttled?: boolean; sent: number }> {
      if (failCode !== undefined) return { ok: false, code: failCode, error: 'boom', throttled: true, sent: 0 };
      sent.push(text);
      return { ok: true, sent: 1 };
    },
  };
  return {
    sent,
    calls,
    mod: mod as unknown as WechatModule,
    failWith(code: string): void {
      failCode = code;
    },
    async say(text: string): Promise<void> {
      assert.ok(handler !== undefined, 'a handler is installed');
      await handler({ text, fromUserId: 'u', contextToken: 'tok', at: 1 });
    },
  };
}

describe('wechat bridge service (S9-2 wiring)', () => {
  test('「状态」answers with the numbered list of running / paused runs, newest first', async () => {
    const wechat = fakeWechat();
    const runs = { listAll: () => [makeRun('r_old', '老图', 'running', 100), makeRun('r_new', '新图', 'paused', 200), makeRun('r_done', '完成的', 'running', 300)], get: (id: string) => undefined };
    const detach = attachBridge(wechat.mod, { listAll: () => runs.listAll().filter((r) => r.id !== 'r_done'), get: runs.get });
    assert.deepEqual(wechat.calls, ['set']);
    await wechat.say('状态');
    assert.equal(wechat.sent.length, 1);
    assert.match(wechat.sent[0]!, /^运行中的图（2）：\n1\. 新图 — 已暂停 1\/3，正在：实现\n2\. 老图 — 运行中 1\/3，正在：实现\n回复数字查看；0 取消。$/);
    detach();
    assert.deepEqual(wechat.calls, ['set', 'unset'], 'the disposer uninstalls the handler');
  });

  test('number → overview of that run; 「看」 → the open question with its recommendation; a free text is an answer action', async () => {
    const wechat = fakeWechat();
    const runs = [makeRun('r1', '开发', 'paused', 10, { question: '先做 A 还是 B？', recommend: '按推荐：先做 A。' }), makeRun('r2', '修 bug', 'running', 20)];
    const actions: string[] = [];
    attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => actions.push(line), async (action) => (action.kind === 'answer' ? 'executed:answer' : undefined));
    await wechat.say('状态');
    await wechat.say('2'); // the list is newest first: 1 = 修 bug, 2 = 开发
    assert.match(wechat.sent[1]!, /^「开发」 已暂停 · 完成 1\/3/);
    await wechat.say('看');
    const question = wechat.sent[2]!;
    assert.match(question, /^⚠「开发」实现 需要你拍板（完成 1\/3）：\n先做 A 还是 B？\n推荐：按推荐：先做 A。/);
    await wechat.say('推荐');
    // S9-2 only recognises 「推荐」 as a command (not wired yet); S9-3 turns it into the answer.
    assert.match(wechat.sent[3]!, /还没接入/);
    await wechat.say('就按 A 做');
    assert.deepEqual(wechat.sent.slice(4), ['（答复功能下一卡接入）', 'executed:answer'], 'the answer action goes through the executor and its text is appended');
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

  test('an executor failure is logged and the replies still go out', async () => {
    const wechat = fakeWechat();
    const runs = [makeRun('r1', '开发', 'paused', 10, { question: 'Q' })];
    const logs: string[] = [];
    attachBridge(wechat.mod, { listAll: () => runs, get: (id) => runs.find((r) => r.id === id) }, (line) => logs.push(line), async () => { throw new Error('answer failed'); });
    await wechat.say('状态');
    await wechat.say('1');
    await wechat.say('看');
    await wechat.say('好');
    assert.deepEqual(wechat.sent.slice(-1), ['（答复功能下一卡接入）']);
    assert.ok(logs.some((line) => /action answer failed: answer failed/.test(line)), logs.join('\n'));
  });

  test('pendingQuestionOf: only a node parked on an undecided human escalation counts', () => {
    const asked = makeRun('r1', '开发', 'paused', 10, { question: 'Q？', recommend: 'R' });
    assert.deepEqual(pendingQuestionOf(asked, 'n2'), { runId: 'r1', graphName: '开发', nodeId: 'n2', nodeTitle: '实现', question: 'Q？', recommend: 'R' });
    assert.equal(pendingQuestionOf(makeRun('r2', 'x', 'paused', 10, { question: 'Q？', answered: true }), 'n2'), undefined, 'answered → none');
    assert.equal(pendingQuestionOf(makeRun('r3', 'x', 'running', 10), 'n2'), undefined, 'not parked → none');
    assert.equal(pendingQuestionOf(asked, 'n3'), undefined, 'unknown node → none');
    assert.equal(pendingQuestionOf(undefined, 'n2'), undefined, 'no run → none');
  });
});
