import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, createGraph, updateNode } from '../../graph-model/src/index.ts';
import type { NodeOp } from '../../graph-model/src/index.ts';
import { DEFAULT_CHAIN } from '../../graph-model/src/index.ts';
import type { NodeRun, NodeStatus, Run, RunStatus } from '../src/shared/run-types.ts';
import { listActive } from '../src/host/wechat/activeRuns.ts';
import type { ActiveRun } from '../src/host/wechat/activeRuns.ts';
import { CANNOT_PAUSE, CANNOT_RESUME, HELP, NO_MENU, NO_QUESTION, NO_RECOMMEND, NO_RUNS, NOT_ASKING, NOTHING_TO_STOP, SHORT_HELP, answeringHint, clip, listText, overviewText, questionText, stopConfirmText } from '../src/host/wechat/texts.ts';
import { CHUNK_LIMIT, chunk, classify, initialState, mergePushedAsk, reduce } from '../src/host/wechat/bridge.ts';
import type { BridgeAction, BridgeDeps, BridgeState, PendingQuestion } from '../src/host/wechat/bridge.ts';

interface NodeSpec {
  title: string;
  status?: NodeStatus;
  op?: NodeOp;
}

/** A run over `specs.length` nodes (agents unless `op`), each with the given status; no nodes are connected. */
function makeRun(id: string, graphName: string, status: RunStatus, startedAt: number, specs: NodeSpec[] = []): Run {
  let graph = createGraph(graphName, startedAt, () => 0.5);
  const nodes: Record<string, NodeRun> = {};
  for (const spec of specs) {
    const added = addNode(graph, spec.op ?? 'agent', [0, 0], startedAt);
    if (!added.ok) throw added.error;
    graph = updateNode(added.value.graph, added.value.node.id, { title: spec.title }, startedAt);
    if (spec.status !== undefined) nodes[added.value.node.id] = { status: spec.status, steps: 0, escalations: [] };
  }
  return {
    id,
    graphId: graph.id,
    graphName,
    graphSnapshot: graph,
    sessionId: 's1',
    status,
    inputs: {},
    nodes,
    chain: DEFAULT_CHAIN,
    startedAt,
  };
}

/** `done × a + one more + pending × b`: `a/(a+b+1)` finished. */
function progressSpecs(done: number, pending: number, middle: NodeSpec): NodeSpec[] {
  return [
    ...Array.from({ length: done }, (_, i): NodeSpec => ({ title: `步骤${i + 1}`, status: 'done' })),
    middle,
    ...Array.from({ length: pending }, (_, i): NodeSpec => ({ title: `待办${i + 1}`, status: 'pending' })),
  ];
}

const BUG = makeRun('r_bug', 'bug处理', 'running', 20, progressSpecs(3, 3, { title: '实现', status: 'running' }));
const DEV = makeRun('r_dev', 'develop', 'paused', 10, progressSpecs(5, 2, { title: '需求确认', status: 'waiting_human' }));
const FINISHED = makeRun('r_old', '旧图', 'done', 30, [{ title: '收尾', status: 'done' }]);

/** Same order contract as `RunStore.listAll()`: oldest first. */
function fakeStore(runs: Run[]): { listAll(): Run[] } {
  return { listAll: () => [...runs].sort((a, b) => a.startedAt - b.startedAt) };
}

function devQuestion(nodeId: string, extra: Partial<PendingQuestion> = {}): PendingQuestion {
  return { runId: 'r_dev', graphName: 'develop', nodeId, nodeTitle: '需求确认', question: '是否先做需求确认？', recommend: '先确认需求', ...extra };
}

function deps(active: ActiveRun[], questions: PendingQuestion[] = []): BridgeDeps {
  return {
    active,
    question: (runId, nodeId) => questions.find((q) => q.runId === runId && q.nodeId === nodeId),
  };
}

const DEV_LIST = [
  '运行中的图（2）：',
  '1. bug处理 — 运行中 3/7，正在：实现',
  '2. develop — 已暂停 5/8，待你拍板：需求确认',
  '回复数字查看；0 取消。',
].join('\n');

const DEV_OVERVIEW = [
  '「develop」 已暂停 · 完成 5/8',
  '正在：—',
  '待你拍板：需求确认',
  '发「看」查看问题；「继续」「暂停」「停止」控制运行。',
].join('\n');

const DEV_QUESTION = [
  '⚠「develop」需求确认 需要你拍板（完成 5/8）：',
  '是否先做需求确认？',
  '推荐：先确认需求',
  '回复 1 = 按推荐继续；0 = 稍后在电脑上处理；其它文字 = 你的答复。',
].join('\n');

describe('listActive (S9-2 runListActive)', () => {
  const active = listActive(fakeStore([BUG, DEV, FINISHED]));

  test('only running / paused, newest first', () => {
    assert.deepEqual(active.map((run) => run.runId), ['r_bug', 'r_dev'], 'done runs are left out; startedAt 20 before 10');
  });

  test('progress is done/total over executable nodes; running titles capped at 3; waiting titles with their node ids', () => {
    assert.equal(active[0]?.progress, '3/7');
    assert.deepEqual(active[0]?.runningTitles, ['实现']);
    assert.equal(active[0]?.moreRunning, 0);
    assert.deepEqual(active[1]?.waitingTitles, ['需求确认']);
    assert.equal(active[1]?.waitingNodeIds.length, 1);
    assert.deepEqual(active[1]?.runningTitles, []);
    assert.equal(active[1]?.status, 'paused');
  });

  test('more than 3 running nodes → 3 titles + moreRunning', () => {
    const running: NodeSpec[] = Array.from({ length: 5 }, (_, i) => ({ title: `并行${i + 1}`, status: 'running' as const }));
    const [run] = listActive(fakeStore([makeRun('r_p', '并行图', 'running', 1, [...progressSpecs(1, 0, running[0]!), ...running.slice(1)])]));
    assert.deepEqual(run?.runningTitles, ['并行1', '并行2', '并行3']);
    assert.equal(run?.moreRunning, 2);
  });

  test('titles are trimmed; an untitled node shows its id; note nodes do not count', () => {
    const [run] = listActive(fakeStore([makeRun('r_t', '标题', 'running', 1, [
      { title: '  实现  ', status: 'running' },
      { title: '   ', status: 'waiting_human' },
      { title: '备注', op: 'note', status: 'done' },
      { title: '待办', status: 'pending' },
    ])]));
    assert.deepEqual(run?.runningTitles, ['实现']);
    assert.equal(run?.waitingTitles.length, 1);
    assert.match(run?.waitingTitles[0] ?? '', /^n\d+$/, 'blank title falls back to the node id');
    assert.equal(run?.progress, '0/3', '3 executable nodes (实现, untitled, 待办), none done; the note is not counted');
  });

  test('empty when nothing is in flight', () => {
    assert.deepEqual(listActive(fakeStore([FINISHED])), []);
  });
});

describe('texts (WeChat copy)', () => {
  test('clip: trims, keeps ≤ 20, cuts to 20 + …', () => {
    assert.equal(clip('  develop  '), 'develop');
    assert.equal(clip('一'.repeat(20)), '一'.repeat(20));
    assert.equal(clip('一'.repeat(21)), `${'一'.repeat(20)}…`);
    assert.equal(clip('abcdef', 3), 'abc…');
  });

  test('list: none / one / the card example', () => {
    assert.equal(listText([]), NO_RUNS);
    const [bug, dev] = listActive(fakeStore([BUG, DEV])) as [ActiveRun, ActiveRun];
    assert.equal(listText([bug]), ['运行中的图（1）：', '1. bug处理 — 运行中 3/7，正在：实现', '回复数字查看；0 取消。'].join('\n'));
    assert.equal(listText([bug, dev]), DEV_LIST);
  });

  test('list line: waiting only, nothing running or waiting, long names clipped', () => {
    const [dev] = listActive(fakeStore([DEV]));
    assert.equal(listText([dev!]), ['运行中的图（1）：', '1. develop — 已暂停 5/8，待你拍板：需求确认', '回复数字查看；0 取消。'].join('\n'));
    const quiet = makeRun('r_q', '一'.repeat(25), 'paused', 1, [{ title: '待办', status: 'pending' }]);
    const [run] = listActive(fakeStore([quiet]));
    assert.equal(listText([run!]), ['运行中的图（1）：', `1. ${'一'.repeat(20)}… — 已暂停 0/1`, '回复数字查看；0 取消。'].join('\n'));
  });

  test('overview: the card example; no waiting line when nothing waits', () => {
    const [bug, dev] = listActive(fakeStore([BUG, DEV])) as [ActiveRun, ActiveRun];
    assert.equal(overviewText(dev), DEV_OVERVIEW);
    assert.equal(overviewText(bug), ['「bug处理」 运行中 · 完成 3/7', '正在：实现', '发「看」查看问题；「继续」「暂停」「停止」控制运行。'].join('\n'));
  });

  test('question: with and without a recommendation; without progress', () => {
    const q = devQuestion('n6');
    assert.equal(questionText(q, '5/8'), DEV_QUESTION);
    assert.equal(questionText({ ...q, recommend: undefined }, '5/8'), [
      '⚠「develop」需求确认 需要你拍板（完成 5/8）：',
      '是否先做需求确认？',
      '直接回复文字 = 你的答复；0 = 稍后在电脑上处理。',
    ].join('\n'));
    assert.equal(questionText({ ...q, recommend: '  ' }).split('\n')[0], '⚠「develop」需求确认 需要你拍板：', 'blank recommend = none; no progress = no parenthetical');
  });
});

describe('bridge.reduce (status → number → 看)', () => {
  function fresh(runs: Run[] = [BUG, DEV], questions: PendingQuestion[] = []) {
    const d = deps(listActive(fakeStore(runs)), questions);
    return { d, s: initialState() };
  }

  test('no run in flight → hint, empty menu', () => {
    const { d, s } = fresh([FINISHED]);
    const r = reduce(s, '状态', d);
    assert.deepEqual(r.replies, [NO_RUNS]);
    assert.deepEqual(r.state.menuIds, []);
    assert.deepEqual(r.actions, []);
  });

  test('「状态」lists the numbered menu, newest first, and remembers the ids', () => {
    const { d, s } = fresh();
    const r = reduce(s, '状态', d);
    assert.deepEqual(r.replies, [DEV_LIST]);
    assert.deepEqual(r.state.menuIds, ['r_bug', 'r_dev']);
    assert.equal(r.state.focused, null);
    assert.deepEqual(r.actions, []);
  });

  test('number → overview of that run + overview action + focused; the menu stays', () => {
    const { d, s } = fresh();
    const menu = reduce(s, '状态', d).state;
    const r = reduce(menu, '2', d);
    assert.deepEqual(r.replies, [DEV_OVERVIEW]);
    assert.deepEqual(r.actions, [{ kind: 'overview', runId: 'r_dev' }]);
    assert.equal(r.state.focused, 'r_dev');
    assert.deepEqual(r.state.menuIds, ['r_bug', 'r_dev']);
    assert.equal(reduce(menu, '1', d).state.focused, 'r_bug', 'leading entries work too');
  });

  test('out of range / no menu / non-numeric keep the state and say what to do', () => {
    const { d, s } = fresh();
    const noMenu = reduce(s, '1', d);
    assert.equal(noMenu.replies[0], '先发「状态」查看运行中的图。');
    assert.deepEqual(noMenu.state, s);
    const menu = reduce(s, '状态', d).state;
    const over = reduce(menu, '3', d);
    assert.equal(over.replies[0], '没有第 3 项。回复列表里的数字；0 取消。');
    assert.deepEqual(over.state, menu);
    assert.deepEqual(over.actions, []);
  });

  test('stale menu: the run ended since → say so, drop the menu', () => {
    const { d, s } = fresh();
    const menu = reduce(s, '状态', d).state;
    const r = reduce(menu, '1', deps([], []));
    assert.equal(r.replies[0], '这个图已不在运行中。发「状态」刷新列表。');
    assert.deepEqual(r.state.menuIds, []);
    assert.equal(r.state.focused, null);
  });

  test('0 / 取消 leaves the menu; 0 with an open question says "later"', () => {
    const { d, s } = fresh();
    const focused = reduce(reduce(s, '状态', d).state, '2', d).state;
    const cancelled = reduce(focused, '0', d);
    assert.deepEqual(cancelled.replies, ['已取消。']);
    assert.deepEqual(cancelled.state, initialState());
    const asking: BridgeState = { ...focused, ask: { runId: 'r_dev', nodeId: 'n6' } };
    const later = reduce(asking, '取消', d);
    assert.deepEqual(later.replies, ['好，稍后在电脑上处理。']);
    assert.deepEqual(later.state, initialState());
  });

  test('「看」after picking a run → the reminder, the question action, and the answer state', () => {
    const { d, s } = fresh([BUG, DEV], [devQuestion('n6')]);
    const focused = reduce(reduce(s, '状态', d).state, '2', d).state;
    for (const word of ['看', '问题']) {
      const r = reduce(focused, word, d);
      assert.deepEqual(r.replies, [DEV_QUESTION]);
      assert.deepEqual(r.actions, [{ kind: 'question', runId: 'r_dev', nodeId: 'n6' }]);
      assert.deepEqual(r.state.ask, { runId: 'r_dev', nodeId: 'n6' });
      assert.equal(r.state.focused, 'r_dev', 'focus is kept');
    }
  });

  test('「看」again while asking re-shows the same question', () => {
    const { d, s } = fresh([BUG, DEV], [devQuestion('n6')]);
    const asking = reduce(reduce(reduce(s, '状态', d).state, '2', d).state, '看', d).state;
    assert.deepEqual(reduce(asking, '看', d).replies, [DEV_QUESTION]);
  });

  test('nothing to decide → hint; without a focus or when the store has no question, and ask is cleared', () => {
    const { d, s } = fresh();
    assert.deepEqual(reduce(s, '看', d).replies, [NO_QUESTION], 'no focus yet');
    const focused = reduce(reduce(s, '状态', d).state, '1', d).state;
    assert.deepEqual(reduce(focused, '看', d).replies, [NO_QUESTION], 'bug处理 has no waiting node');
    const devFocused = reduce(reduce(s, '状态', d).state, '2', d).state;
    assert.deepEqual(reduce(devFocused, '看', d).replies, [NO_QUESTION], 'store has no open question for the waiting node');
    const asking: BridgeState = { ...devFocused, ask: { runId: 'r_dev', nodeId: 'n6' } };
    const r = reduce(asking, '看', d);
    assert.deepEqual(r.replies, [NO_QUESTION]);
    assert.equal(r.state.ask, null, 'answered elsewhere → no longer asking');
    assert.deepEqual(r.actions, []);
  });

  test('a long question is split into ≤ CHUNK_LIMIT replies, in order', () => {
    const question = '问'.repeat(CHUNK_LIMIT + 10);
    const { d, s } = fresh([BUG, DEV], [devQuestion('n6', { question })]);
    const r = reduce(reduce(reduce(s, '状态', d).state, '2', d).state, '看', d);
    assert.equal(r.replies.length, 2);
    assert.ok(r.replies.every((piece) => piece.length <= CHUNK_LIMIT));
    assert.ok(r.replies.join('').includes(question), 'sent in order, the pieces rebuild the text');
  });

  test('command words: case-insensitive, trimmed, Chinese = English; S9-3 / S9-4 commands are commands, not free text', () => {
    const { d, s } = fresh();
    for (const word of ['状态', '运行', 'status', ' Status ', 'STATUS']) {
      assert.deepEqual(reduce(s, word, d).replies, [DEV_LIST], word);
    }
    for (const word of ['帮助', 'help', 'Help']) {
      assert.deepEqual(reduce(s, word, d).replies, [HELP], word);
    }
    // Out of place (no focus, no open question) they explain themselves; none is free text.
    const expected: Record<string, string> = { 推荐: NOT_ASKING, 继续: NO_MENU, resume: NO_MENU, 暂停: NO_MENU, pause: NO_MENU, 停止: NO_MENU, stop: NO_MENU, 确认停止: NOTHING_TO_STOP };
    for (const [word, reply] of Object.entries(expected)) {
      const r = reduce(s, word, d);
      assert.equal(r.actions.length, 0, `${word} does nothing out of place`);
      assert.deepEqual(r.state, s, `${word} leaves the state alone`);
      assert.deepEqual(r.replies, [reply], `${word} is a command, not free text`);
    }
    assert.equal(classify('确认停止'), 'confirmStop');
    assert.equal(classify('0'), 'cancel', 'the command wins over "number"');
    assert.equal(classify('2'), 'number');
    assert.equal(classify('看看'), 'other');
    assert.equal(classify(''), 'other');
    assert.match(HELP, /推荐/);
    assert.match(HELP, /继续 \/ 暂停 \/ 停止/);
  });

  test('non-command text → short help, no error, state untouched', () => {
    const { d, s } = fresh();
    for (const word of ['在吗', 'hello', '2a', '-1', '1.5', '', '   ']) {
      const r = reduce(s, word, d);
      assert.deepEqual(r.replies, [SHORT_HELP], JSON.stringify(word));
      assert.deepEqual(r.state, s);
      assert.deepEqual(r.actions, []);
    }
  });

  test('answer state (S9-3): free text → answer action with the text as typed; commands still win', () => {
    const { d } = fresh([BUG, DEV], [devQuestion('n6')]);
    const asking: BridgeState = { menuIds: ['r_bug', 'r_dev'], focused: 'r_dev', ask: { runId: 'r_dev', nodeId: 'n6' }, confirmStop: false };
    const r = reduce(asking, '  用方案 A，别动测试  ', d);
    assert.deepEqual(r.actions, [{ kind: 'answer', runId: 'r_dev', nodeId: 'n6', text: '用方案 A，别动测试' }]);
    assert.deepEqual(r.replies, [], 'the receipt (S9-3 executor) is the reply');
    assert.deepEqual(r.state, asking, 'the answer action is the caller\'s to apply; the bridge keeps asking until it is settled');
    const status = reduce(asking, '状态', d);
    assert.deepEqual(reduce(asking, '', d).actions, [], 'empty text is never an answer');
    assert.equal(status.replies[0]?.startsWith(DEV_LIST), true, 'a command is still a command while asking');
    assert.deepEqual(status.state.ask, asking.ask);
  });

  test('answer state: 「推荐」answers with packet.recommend; no recommendation / no open question → explained, nothing sent to the runner', () => {
    const { d } = fresh([BUG, DEV], [devQuestion('n6', { recommend: '先确认需求' })]);
    const asking: BridgeState = { menuIds: [], focused: 'r_dev', ask: { runId: 'r_dev', nodeId: 'n6' }, confirmStop: false };
    const r = reduce(asking, ' 推荐 ', d);
    assert.deepEqual(r.actions, [{ kind: 'answer', runId: 'r_dev', nodeId: 'n6', text: '先确认需求' }], 'the recommendation IS the answer');
    assert.deepEqual(r.replies, []);
    assert.deepEqual(r.state, asking);

    const plain = deps(listActive(fakeStore([BUG, DEV])), [devQuestion('n6', { recommend: undefined })]);
    const none = reduce(asking, '推荐', plain);
    assert.deepEqual(none.replies, [NO_RECOMMEND]);
    assert.deepEqual(none.actions, []);
    assert.deepEqual(none.state, asking, 'still asking for the user\'s own words');
    const blank = reduce(asking, '推荐', deps(listActive(fakeStore([BUG, DEV])), [devQuestion('n6', { recommend: '   ' })]));
    assert.deepEqual(blank.replies, [NO_RECOMMEND], 'a blank recommendation is none');

    const gone = reduce(asking, '推荐', deps(listActive(fakeStore([BUG, DEV])), []));
    assert.deepEqual(gone.replies, [NO_QUESTION], 'the store lost the question');
    assert.equal(gone.state.ask, null);
    const idle = reduce(initialState(), '推荐', d);
    assert.deepEqual(idle.replies, [NOT_ASKING]);
    assert.deepEqual(idle.actions, []);
  });

  test('「看」drops the menu; afterwards 1 = the recommendation, 0 = later, other numbers are the answer (not menu picks)', () => {
    const { d, s } = fresh([BUG, DEV], [devQuestion('n6')]);
    const menu = reduce(s, '状态', d).state;
    assert.deepEqual(menu.menuIds, ['r_bug', 'r_dev']);
    const asking = reduce(reduce(menu, '2', d).state, '看', d).state;
    assert.deepEqual(asking.menuIds, [], 'no menu while answering');
    const one = reduce(asking, '1', d);
    assert.deepEqual(one.actions, [{ kind: 'answer', runId: 'r_dev', nodeId: 'n6', text: '先确认需求' }], '1 goes with the recommendation (2026-12-31 user request)');
    assert.deepEqual(one.state, asking);
    for (const digit of ['2', '3']) {
      const r = reduce(asking, digit, d);
      assert.deepEqual(r.actions, [{ kind: 'answer', runId: 'r_dev', nodeId: 'n6', text: digit }], `"${digit}" is a choice among the question's options`);
      assert.deepEqual(r.replies, []);
      assert.deepEqual(r.state, asking, 'ask is kept; nothing switches to another run');
    }
    // No recommendation on the question: 1 cannot go with anything, so the user is asked for words.
    const plain = reduce(asking, '1', deps(listActive(fakeStore([BUG, DEV])), [devQuestion('n6', { recommend: undefined })]));
    assert.deepEqual(plain.replies, [NO_RECOMMEND]);
    assert.deepEqual(plain.actions, []);
  });

  test('answer state: 0 leaves it; 「状态」keeps it and appends the hint line', () => {
    const { d } = fresh([BUG, DEV], [devQuestion('n6')]);
    const asking: BridgeState = { menuIds: [], focused: 'r_dev', ask: { runId: 'r_dev', nodeId: 'n6' }, confirmStop: false };
    const hint = '（你正在答复「需求确认」：回复文字即作为答复，1 = 按推荐继续；发 0 稍后在电脑上处理并退出）';

    const status = reduce(asking, '状态', d);
    assert.deepEqual(status.replies, [`${DEV_LIST}\n${hint}`]);
    assert.deepEqual(status.replies[0]?.split('\n').at(-1), hint, 'the hint is the last line');
    assert.equal(status.replies[0]?.startsWith(DEV_LIST), true);
    assert.deepEqual(status.state.ask, asking.ask, 'still answering');
    assert.deepEqual(status.state.menuIds, [], 'no usable menu while answering');
    assert.deepEqual(status.actions, []);

    const generic = reduce(asking, '状态', deps(listActive(fakeStore([BUG, DEV])), []));
    assert.deepEqual(generic.replies, [`${DEV_LIST}\n${answeringHint(undefined)}`], 'the store lost the question → generic wording');
    assert.match(generic.replies[0] ?? '', /你正在答复一个问题/);
    assert.deepEqual(generic.state.ask, asking.ask);

    for (const zero of ['0', '00']) {
      const left = reduce(asking, zero, d);
      assert.deepEqual(left.replies, ['好，稍后在电脑上处理。'], zero);
      assert.deepEqual(left.state, initialState(), `${zero} leaves the answer state`);
    }
    // Once out, the menu is a menu again.
    const back = reduce(reduce(reduce(asking, '0', d).state, '状态', d).state, '2', d);
    assert.deepEqual(back.actions, [{ kind: 'overview', runId: 'r_dev' }]);
    assert.equal(back.replies[0], DEV_OVERVIEW);
  });
});

describe('bridge.reduce (S9-4 run control: 继续 / 暂停 / 停止)', () => {
  function fresh(runs: Run[] = [BUG, DEV], questions: PendingQuestion[] = []) {
    return { d: deps(listActive(fakeStore(runs)), questions) };
  }

  /** menu → picked: `DEV` is paused with a waiting node, `BUG` is running. */
  function picked(runId: 'r_dev' | 'r_bug') {
    const { d } = fresh([BUG, DEV], [devQuestion('n6')]);
    const menu = reduce(initialState(), '状态', d).state;
    const state = reduce(menu, runId === 'r_dev' ? '2' : '1', d).state;
    assert.equal(state.focused, runId);
    return { d, state };
  }

  test('table: verb × focused run → action or a Chinese reason; the state is untouched', () => {
    const dev = picked('r_dev');
    const bug = picked('r_bug');
    const cases: [text: string, state: BridgeState, action: BridgeAction | null, reply: string][] = [
      ['继续', dev.state, { kind: 'resume', runId: 'r_dev' }, ''],
      [' resume ', dev.state, { kind: 'resume', runId: 'r_dev' }, ''],
      ['暂停', bug.state, { kind: 'pause', runId: 'r_bug' }, ''],
      ['pause', bug.state, { kind: 'pause', runId: 'r_bug' }, ''],
      ['resume', bug.state, null, CANNOT_RESUME],
      ['暂停', dev.state, null, CANNOT_PAUSE],
      ['继续', initialState(), null, NO_MENU],
      ['暂停', initialState(), null, NO_MENU],
      ['停止', initialState(), null, NO_MENU],
    ];
    for (const [text, state, action, reply] of cases) {
      const r = reduce(state, text, dev.d);
      assert.deepEqual(r.actions, action === null ? [] : [action], `${text} on ${state.focused}`);
      assert.deepEqual(r.replies, reply === '' ? [] : [reply], `${text} on ${state.focused}`);
      assert.deepEqual(r.state, state, `${text} leaves the state alone (the receipt is the executor's)`);
    }
  });

  test('table: the English words too', () => {
    const dev = picked('r_dev');
    const bug = picked('r_bug');
    for (const word of ['resume', 'RESUME']) assert.deepEqual(reduce(dev.state, word, dev.d).actions, [{ kind: 'resume', runId: 'r_dev' }], word);
    for (const word of ['pause', 'Pause']) assert.deepEqual(reduce(bug.state, word, dev.d).actions, [{ kind: 'pause', runId: 'r_bug' }], word);
    for (const word of ['stop', 'STOP']) assert.equal(reduce(dev.state, word, dev.d).state.confirmStop, true, word);
  });

  test('the focused run ended since → say so, drop the focus, no action (all three verbs + a pending confirmation)', () => {
    const dev = picked('r_dev');
    const ended = deps([], []);
    for (const word of ['继续', '暂停', '停止']) {
      const r = reduce(dev.state, word, ended);
      assert.deepEqual(r.actions, [], word);
      assert.match(r.replies[0] ?? '', /已不在运行中/, word);
      assert.equal(r.state.focused, null, word);
      assert.equal(r.state.confirmStop, false, word);
    }
    // 「停止」asked while the run was alive, then it ended before 「确认停止」.
    const asked = reduce(dev.state, '停止', dev.d).state;
    const late = reduce(asked, '确认停止', ended);
    assert.deepEqual(late.actions, [], 'nothing to stop any more');
    assert.match(late.replies[0] ?? '', /已不在运行中/);
    assert.equal(late.state.focused, null);
    assert.equal(late.state.confirmStop, false, 'the confirmation is dropped with the run');
  });

  test('stop needs a confirmation: 「停止」asks, 「确认停止」stops, 0 / any other command cancels', () => {
    const dev = picked('r_dev');
    const asked = reduce(dev.state, '停止', dev.d);
    assert.deepEqual(asked.actions, [], 'nothing stops on the first 「停止」');
    assert.deepEqual(asked.replies, [stopConfirmText('develop')]);
    assert.equal(asked.state.confirmStop, true);
    assert.equal(asked.state.focused, 'r_dev');
    assert.equal(asked.replies[0], '停止「develop」？回复「确认停止」执行，0 取消。');
    assert.deepEqual(reduce(asked.state, '停止', dev.d).replies, [stopConfirmText('develop')], 'asking again repeats the question');
    assert.equal(reduce(asked.state, '停止', dev.d).state.confirmStop, true);

    const confirmed = reduce(asked.state, '确认停止', dev.d);
    assert.deepEqual(confirmed.actions, [{ kind: 'stop', runId: 'r_dev' }]);
    assert.deepEqual(confirmed.replies, [], 'the receipt is the executor\'s');
    assert.equal(confirmed.state.confirmStop, false, 'the confirmation is spent');
    assert.equal(confirmed.state.focused, 'r_dev', 'the focus stays for the receipt');

    for (const cancel of ['0', '取消', '状态', '帮助', '推荐', '暂停']) {
      const r = reduce(asked.state, cancel, dev.d);
      assert.equal(r.state.confirmStop, false, `${cancel} cancels the confirmation`);
      assert.deepEqual(r.actions, [], `${cancel} performs nothing`);
    }
    assert.deepEqual(reduce(asked.state, '0', dev.d).replies, ['已取消。']);
    const looked = reduce(asked.state, '看', dev.d);
    assert.equal(looked.state.confirmStop, false, '看 cancels too (and does its own job)');
    assert.deepEqual(looked.actions, [{ kind: 'question', runId: 'r_dev', nodeId: 'n6' }]);
    // A verb after 「停止」 cancels the confirmation and runs: 暂停 on the running BUG.
    const bug = picked('r_bug');
    const pausedAfterStop = reduce(reduce(bug.state, '停止', bug.d).state, '暂停', bug.d);
    assert.deepEqual(pausedAfterStop.actions, [{ kind: 'pause', runId: 'r_bug' }]);
    assert.equal(pausedAfterStop.state.confirmStop, false);

    // 「确认停止」 out of the blue does nothing.
    const cold = reduce(initialState(), '确认停止', dev.d);
    assert.deepEqual(cold.replies, [NOTHING_TO_STOP]);
    assert.deepEqual(cold.actions, []);
    assert.deepEqual(cold.state, initialState());
  });

  test('commands win over the answer state: 停止 → 确认停止 works while a question is open', () => {
    const dev = picked('r_dev');
    const asking: BridgeState = { ...dev.state, menuIds: [], ask: { runId: 'r_dev', nodeId: 'n6' } };
    const asked = reduce(asking, '停止', dev.d);
    assert.equal(asked.state.confirmStop, true);
    assert.deepEqual(asked.state.ask, asking.ask, 'the open question is kept: a stop may still be refused');
    const confirmed = reduce(asked.state, '确认停止', dev.d);
    assert.deepEqual(confirmed.actions, [{ kind: 'stop', runId: 'r_dev' }]);
    assert.deepEqual(confirmed.state.ask, asking.ask, 'closing the question is the executor\'s call (it knows the stop succeeded)');
    // Free text is still the answer, not a confirmation.
    assert.deepEqual(reduce(asked.state, '确认', dev.d).actions, [{ kind: 'answer', runId: 'r_dev', nodeId: 'n6', text: '确认' }]);
  });
});

describe('mergePushedAsk (a push lands while the message is on its way)', () => {
  const pushed = { runId: 'r_bug', nodeId: 'n2' };
  const askingDev = (): BridgeState => ({ menuIds: [], focused: 'r_dev', ask: { runId: 'r_dev', nodeId: 'n6' }, confirmStop: false });

  test('no push → next as is', () => {
    const before = initialState();
    assert.equal(mergePushedAsk(before, null, before), before);
  });

  test('free text / 0 / 状态 / 停止 left ask and focus as before → the pushed question is what the next text answers', () => {
    const asking = askingDev();
    const cases: [before: BridgeState, next: BridgeState][] = [
      [initialState(), initialState()],                                     // 「在吗」→ short help, nothing changed
      [initialState(), { menuIds: ['r_bug', 'r_dev'], focused: null, ask: null, confirmStop: false }], // 「状态」built a menu
      [asking, { ...asking, menuIds: [] }],                                 // 「状态」while asking the old one: ask untouched
      [asking, initialState()],                                             // 0 left the old question
      [asking, { ...asking, confirmStop: true }],                           // 停止 while asking: ask untouched
    ];
    for (const [before, next] of cases) {
      const merged = mergePushedAsk(before, pushed, next);
      assert.deepEqual(merged.ask, pushed);
      assert.equal(merged.focused, 'r_bug', 'the pushed run is the one 控制 acts on');
      assert.deepEqual(merged.menuIds, [], 'no usable menu while answering');
    }
  });

  test('a question the message opened itself (「看」) wins; a focus it picked stays', () => {
    const before: BridgeState = { menuIds: [], focused: 'r_dev', ask: null, confirmStop: false };
    const looked: BridgeState = { menuIds: [], focused: 'r_dev', ask: { runId: 'r_dev', nodeId: 'n6' }, confirmStop: false };
    assert.deepEqual(mergePushedAsk(before, pushed, looked), looked, '「看」wins, focus untouched');

    const idle: BridgeState = { menuIds: ['r_bug', 'r_dev'], focused: null, ask: null, confirmStop: false };
    const pickedBug: BridgeState = { menuIds: ['r_bug', 'r_dev'], focused: 'r_bug', ask: null, confirmStop: false };
    const merged = mergePushedAsk(idle, { runId: 'r_dev', nodeId: 'n6' }, pickedBug);
    assert.deepEqual(merged.ask, { runId: 'r_dev', nodeId: 'n6' });
    assert.equal(merged.focused, 'r_bug', 'the pick is the user\'s own choice');
    assert.deepEqual(merged.menuIds, []);
  });

  test('before.ask kept by reduce (object identity) means "reduce did not touch it"', () => {
    const ask = { runId: 'r_dev', nodeId: 'n6' };
    const before: BridgeState = { menuIds: [], focused: 'r_dev', ask, confirmStop: false };
    const next: BridgeState = { ...before, menuIds: [] };
    assert.deepEqual(mergePushedAsk(before, pushed, next).ask, pushed, 'a status list keeps asking the pushed one next');
  });
});

describe('chunk (≤ 1500 per message)', () => {
  test('short text is one piece; empty text is none; pieces keep their newline', () => {
    assert.deepEqual(chunk('abc'), ['abc']);
    assert.deepEqual(chunk(''), []);
    assert.deepEqual(chunk('\n'), ['\n']);
    assert.deepEqual(chunk('\na'), ['\na']);
  });

  test('cuts at newlines first and never inside a line that fits', () => {
    assert.deepEqual(chunk('ab\ncd\nef', 4), ['ab\n', 'cd\n', 'ef'], 'two lines never fit in 4; each line is kept whole');
    assert.deepEqual(chunk('ab\ncd\nef', 5), ['ab\n', 'cd\nef'], '"ab\\ncd\\ne" would need a mid-line cut');
    assert.deepEqual(chunk('ab\ncd\nef', 8), ['ab\ncd\nef']);
    assert.deepEqual(chunk('a\n\nb', 3), ['a\n\n', 'b'], 'a blank line stays on the previous piece');
  });

  test('a single overlong line is cut in place; the tail may absorb the next lines', () => {
    assert.deepEqual(chunk('abcdef', 2), ['ab', 'cd', 'ef']);
    assert.deepEqual(chunk('abcd\nef', 3), ['abc', 'd\n', 'ef'], '"d\\nef" is 4 > 3, so ef gets its own piece');
    assert.deepEqual(chunk('abcd\ne', 3), ['abc', 'd\ne'], 'the short tail absorbs the next line');
    assert.deepEqual(chunk('x'.repeat(5), 10), ['xxxxx']);
  });

  test('round-trips and respects the cap for a long realistic text', () => {
    const text = Array.from({ length: 400 }, (_, i) => (i % 7 === 0 ? '长'.repeat(200) : `第 ${i} 行：短`)).join('\n');
    const pieces = chunk(text);
    assert.equal(pieces.join(''), text, 'nothing lost, nothing added');
    assert.ok(pieces.length > 1);
    for (const piece of pieces) {
      assert.ok(piece.length <= 1500);
      assert.notEqual(piece, '');
    }
    assert.deepEqual(chunk('abc', 0), ['a', 'b', 'c'], 'a non-positive cap degrades to 1');
  });

  test('pathological input: every piece stays short and non-empty, text is rebuilt exactly', () => {
    for (const text of ['\n\n\n', 'a\n\n\nb', 'ab\ncd\n\nef', '\n' + 'x'.repeat(7) + '\n\n' + 'y'.repeat(3), ' ']) {
      for (const max of [1, 2, 3, 5]) {
        const pieces = chunk(text, max);
        assert.equal(pieces.join(''), text, JSON.stringify([text, max]));
        for (const piece of pieces) {
          assert.ok(piece.length <= max, JSON.stringify([text, max, piece]));
          assert.notEqual(piece, '', JSON.stringify([text, max]));
        }
      }
    }
  });
});
