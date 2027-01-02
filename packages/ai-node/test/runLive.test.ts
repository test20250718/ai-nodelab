import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addNode, connect, createGraph, updateNode, type AgentArgs } from '../../graph-model/src/index.ts';
import type { Graph, Result } from '../../graph-model/src/index.ts';
import type { Run } from '../src/shared/run-types.ts';
import { initialNodes } from '../src/shared/run-types.ts';
import {
  activityDuration,
  cardBadge,
  cardRunState,
  childLiveFrom,
  decodeRunFrame,
  edgeRunClass,
  formatDuration,
  formatTokens,
  isRun,
  isRunSummary,
  nodeElapsedMs,
  pickRun,
  resultNodes,
  runProgress,
  runningRows,
  tokenTotal,
} from '../src/client/run/runLive.ts';

const NOW = 1;

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

function graph(): Graph {
  let g = createGraph('live', NOW);
  g = ok(addNode(g, 'input', [0, 0], NOW)).graph;
  const a = ok(addNode(g, 'agent', [220, 0], NOW));
  g = updateNode(a.graph, a.node.id, { title: 'A', args: { ...a.node.args, role: 'r', task: 't {{n1}}' } }, NOW);
  const b = ok(addNode(g, 'agent', [440, 0], NOW));
  g = updateNode(b.graph, b.node.id, { title: 'B', args: { ...b.node.args, role: 'r', task: 't {{n2}}' } }, NOW);
  const out = ok(addNode(g, 'output', [660, 0], NOW));
  g = out.graph;
  g = ok(addNode(g, 'note', [0, 200], NOW)).graph; // n5: never in a run
  g = ok(connect(g, 'n1', 'n2', NOW));
  g = ok(connect(g, 'n2', 'n3', NOW));
  g = ok(connect(g, 'n3', 'n4', NOW));
  return g;
}

function run(overrides: Partial<Run> = {}): Run {
  const g = graph();
  return {
    id: 'r_x',
    graphId: g.id,
    graphName: g.name,
    graphSnapshot: g,
    sessionId: 's',
    status: 'running',
    inputs: { n1: 'x' },
    nodes: initialNodes(g),
    chain: { maxEscalations: 3, layers: [] },
    startedAt: 1000,
    ...overrides,
  };
}

test('cardRunState / cardBadge follow the docs/01 §4.2 table', () => {
  const g = graph();
  const r = run();
  const node = (id: string) => g.nodes.find((n) => n.id === id)!;
  assert.equal(cardRunState(node('n5'), r), null, 'notes are not part of a run');
  assert.equal(cardRunState(node('n1'), r), 'pending');
  assert.equal(cardBadge(node('n1'), r), null);
  assert.equal(cardRunState(node('n1'), null), null, 'no run attached → design time');

  r.nodes.n2 = { status: 'running', steps: 2, escalations: [], startedAt: 1000 };
  assert.equal(cardRunState(node('n2'), r), 'running');
  assert.equal(cardBadge(node('n2'), r), null);
  r.nodes.n2 = { status: 'done', steps: 2, escalations: [], output: 'o' };
  assert.equal(cardRunState(node('n2'), r), 'done');
  r.nodes.n2 = { status: 'escalated', steps: 2, escalations: [{ layer: 0, at: 1, reason: 'x' }, { layer: 1, at: 2, reason: 'y' }] };
  assert.deepEqual(cardBadge(node('n2'), r), { kind: 'escalated', layer: 2 });
  r.nodes.n2 = { status: 'waiting_human', steps: 2, escalations: [{ layer: 1, at: 2, reason: 'y' }] };
  assert.deepEqual(cardBadge(node('n2'), r), { kind: 'waiting' });
  r.nodes.n2 = { status: 'paused', steps: 2, escalations: [] };
  assert.deepEqual(cardBadge(node('n2'), r), { kind: 'paused' });
  r.nodes.n2 = { status: 'failed', steps: 2, escalations: [], error: 'CHILD_error: boom' };
  assert.deepEqual(cardBadge(node('n2'), r), { kind: 'failed' });
  r.nodes.n2 = { status: 'skipped', steps: 0, escalations: [] };
  assert.deepEqual(cardBadge(node('n2'), r), { kind: 'skipped' });
});

test('runningRows shows tool, steps/budget, duration and tokens, omitting what is unknown', () => {
  const g = graph();
  const agent = g.nodes.find((n) => n.id === 'n2')!;
  assert.deepEqual(runningRows(agent, undefined, undefined), []);
  assert.deepEqual(runningRows(agent, { status: 'running', steps: 0, escalations: [] }, undefined), ['…']);
  assert.deepEqual(
    runningRows(agent, { status: 'running', steps: 3, escalations: [], lastTool: 'read' }, { elapsedMs: 65_000, tokens: 12_340 }),
    ['read', '3 · 1:05 · 12.3K'],
    'no step limit by default (2026-01-02): just the count',
  );
  // an explicit step budget is shown as count/limit
  const capped = { ...agent, args: { ...(agent.args as AgentArgs), budget: { ...(agent.args as AgentArgs).budget, maxSteps: 40 } } } as typeof agent;
  assert.deepEqual(
    runningRows(capped, { status: 'running', steps: 3, escalations: [], lastTool: 'read' }, { elapsedMs: 65_000, tokens: 12_340 }),
    ['read', '3/40 · 1:05 · 12.3K'],
  );
  // an input node has no step budget
  const input = g.nodes.find((n) => n.id === 'n1')!;
  assert.deepEqual(runningRows(input, { status: 'running', steps: 0, escalations: [] }, { elapsedMs: 2_000 }), ['…', '0:02']);
});

test('formatDuration / formatTokens / nodeElapsedMs', () => {
  assert.equal(formatDuration(undefined), undefined);
  assert.equal(formatDuration(Number.NaN), undefined);
  assert.equal(formatDuration(-5), '0:00');
  assert.equal(formatDuration(999), '0:00');
  assert.equal(formatDuration(61_000), '1:01');
  assert.equal(formatDuration(3_661_000), '1:01:01');
  assert.equal(formatTokens(undefined), undefined);
  assert.equal(formatTokens(-1), undefined);
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(12_340), '12.3K');
  assert.equal(formatTokens(999_999), '1000K');  assert.equal(formatTokens(1_234_567), '1.2M');
  assert.equal(nodeElapsedMs(undefined, 10, true), undefined);
  assert.equal(nodeElapsedMs({ status: 'running', steps: 0, escalations: [] }, 10, true), undefined);
  assert.equal(nodeElapsedMs({ status: 'running', steps: 0, escalations: [], startedAt: 5 }, 15, true), 10);
  assert.equal(nodeElapsedMs({ status: 'done', steps: 0, escalations: [], startedAt: 5, endedAt: 8 }, 15, false), 3);
});

test('runProgress counts done/total, waiting/escalated/failed and surfaces the first problem', () => {
  const r = run();
  r.nodes.n1 = { status: 'done', steps: 0, escalations: [], output: 'x' };
  r.nodes.n2 = { status: 'failed', steps: 1, escalations: [], error: 'CHILD_error: provider down' };
  r.nodes.n3 = { status: 'skipped', steps: 0, escalations: [] };
  r.nodes.n4 = { status: 'skipped', steps: 0, escalations: [] };
  r.status = 'failed';
  const p = runProgress(r);
  assert.deepEqual(p, { status: 'failed', done: 1, total: 4, waiting: 0, escalated: 0, failed: 1, problem: { nodeId: 'n2', text: 'CHILD_error: provider down' } });
  // waiting and escalated counts
  r.nodes.n3 = { status: 'waiting_human', steps: 1, escalations: [] };
  r.nodes.n4 = { status: 'escalated', steps: 1, escalations: [{ layer: 0, at: 1, reason: 'r' }] };
  const q = runProgress(r);
  assert.equal(q.waiting, 1);
  assert.equal(q.escalated, 1);
  // a warning on a done node shows up when nothing failed
  r.nodes.n2 = { status: 'done', steps: 1, escalations: [], output: 'o', warning: 'NO_SUBMIT' };
  assert.deepEqual(runProgress(r).problem, { nodeId: 'n2', text: 'NO_SUBMIT' });
});

test('resultNodes lists executable nodes in graph order; pickRun prefers live, else the latest', () => {
  const g = graph();
  const r = run();
  assert.deepEqual(resultNodes(r).map((n) => n.id), ['n1', 'n2', 'n3', 'n4']);
  assert.equal(pickRun([]), undefined);
  const a = { status: 'done' as const, startedAt: 1 };
  const b = { status: 'stopped' as const, startedAt: 5 };
  const c = { status: 'running' as const, startedAt: 3 };
  assert.equal(pickRun([a, b]), b);
  assert.equal(pickRun([a, b, c]), c);
  assert.equal(pickRun([a]), a);
});

test('decodeRunFrame accepts a bare Run (what the stream really yields), the method reply, reports failures, and flags malformed frames', () => {
  const sample = run();
  assert.deepEqual(decodeRunFrame(sample), { run: sample }, 'bare Run: the stream item shape');
  assert.deepEqual(decodeRunFrame({ ok: true, data: { run: sample } }), { run: sample }, 'enveloped reply tolerated');
  assert.deepEqual(decodeRunFrame({ ok: false, error: 'boom' }), { failure: 'boom' });
  assert.deepEqual(decodeRunFrame({ ok: false, message: { code: 'X' } }), { failure: JSON.stringify({ code: 'X' }) });
  assert.equal(decodeRunFrame(null), null);
  assert.equal(decodeRunFrame('nope'), null);
  assert.equal(decodeRunFrame({ ok: true, data: {} }), null);
  assert.equal(decodeRunFrame({ ok: 'yes' }), null);
  assert.equal(decodeRunFrame({ id: 'r', nodes: null }), null, 'a run needs a nodes record');
  // Anything that is structurally a Run is accepted bare — that IS the stream frame shape.
  assert.deepEqual(decodeRunFrame({ id: 'r', graphId: 'g', status: 'running', nodes: {} }), { run: { id: 'r', graphId: 'g', status: 'running', nodes: {} } });
  assert.equal(decodeRunFrame({ ok: 'yes', data: { run: sample } }), null, 'an envelope with a non-true ok is not trusted');
  // Structural guards: malformed Host data never reaches the view as a "run".
  assert.equal(isRun(sample), true);
  assert.equal(isRun({ id: 'r' }), false);
  assert.equal(isRun({ ...sample, nodes: null }), false);
  assert.equal(isRun(undefined), false);
  assert.equal(isRunSummary({ id: 'r', status: 'done', startedAt: 1 }), true);
  assert.equal(isRunSummary({ id: 'r', status: 'done' }), false);
  assert.equal(isRunSummary(null), false);
});

test('edgeRunClass flows from a done source into a running target and marks delivered edges done', () => {
  assert.equal(edgeRunClass('n1', 'n2', undefined), '');
  assert.equal(edgeRunClass('n1', 'n2', {}), '');
  assert.equal(edgeRunClass('n1', 'n2', { n1: { status: 'done' }, n2: { status: 'running' } }), 'flow');
  assert.equal(edgeRunClass('n1', 'n2', { n1: { status: 'done' }, n2: { status: 'done' } }), 'done');
  assert.equal(edgeRunClass('n1', 'n2', { n1: { status: 'done' }, n2: { status: 'skipped' } }), 'done');
  assert.equal(edgeRunClass('n1', 'n2', { n1: { status: 'running' }, n2: { status: 'pending' } }), '');
});

test('childLiveFrom reads tokens, duration and running state from the session list snapshot', () => {
  assert.equal(tokenTotal(undefined), undefined);
  assert.equal(tokenTotal({ uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }), 10);
  assert.equal(activityDuration(undefined, true, 10), undefined);
  assert.equal(activityDuration({ settledMs: 100 }, true, 10), 100);
  assert.equal(activityDuration({ settledMs: 100, active: { since: 50, through: 70 } }, true, 90), 140, 'running → until now');
  assert.equal(activityDuration({ settledMs: 100, active: { since: 50, through: 70 } }, false, 90), 120, 'inactive → until the last folded event');

  const snapshot = {
    byId: { 'child-a': { running: true }, 'child-b': { running: false } },
    projectionsBySession: {
      'session-root': { values: { subagentCatalog: [{ id: 'child-a' }, { id: 'child-b' }] } },
      'child-a': { values: { tokenUsage: { uncachedInputTokens: 1000, outputTokens: 234, cacheReadTokens: 0, cacheWriteTokens: 0 }, subagentTiming: { settledMs: 100, active: { since: 1000, through: 1500 } } } },
      'child-b': { values: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, subagentTiming: { settledMs: 500 } } },
    },
  };
  const nodes = {
    n2: { status: 'running' as const, steps: 1, escalations: [], childSessionId: 'child-a' },
    n3: { status: 'done' as const, steps: 1, escalations: [], childSessionId: 'child-b' },
    n4: { status: 'running' as const, steps: 0, escalations: [], childSessionId: 'child-zzz' }, // not in the catalog (yet)
  };
  const live = childLiveFrom(snapshot, 'session-root', nodes, 2000);
  assert.deepEqual(live, {
    n2: { running: true, tokens: 1234, elapsedMs: 1100 },
    n3: { running: false, tokens: 10, elapsedMs: 500 },
  });
});
