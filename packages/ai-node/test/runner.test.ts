import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addNode, connect, createGraph, DEFAULT_AGENT_BUDGET, DEFAULT_CHAIN, disconnect, parseDecision, removeNode, setChain, updateNode, type AgentArgs } from '../../graph-model/src/index.ts';
import type { EscalationChain, EscalationDecision } from '../../graph-model/src/index.ts';
import type { Graph, GraphNodeOf, Result } from '../../graph-model/src/index.ts';
import { GraphStore } from '../src/host/graph-store.ts';
import type { EscalationRecord, NodeRun, Run } from '../src/shared/run-types.ts';
import type { GraphTable } from '../src/host/graph-store.ts';
import { RunStore } from '../src/host/run-store.ts';
import { Runner, isTransientFailure } from '../src/host/runner.ts';
import { DshSpawner, SpawnError, makeLlmModelResolver, type ChildHandle, type ChildOutcome, type ChildSpec, type ChildObservers, type DecisionOutcome, type DecisionSpec, type Spawner } from '../src/host/spawn.ts';
import { childName, nodePrompt } from '../src/host/prompts.ts';
import { describeAgentError } from '../src/host/node-tools.ts';
import { truncate, unansweredHumanRecord } from '../src/host/escalation.ts';
import { runWithCap } from '../src/host/parallel.ts';
import { SUPERVISOR_MAX_TOKENS, briefFailure } from '../src/host/supervisor.ts';
import type { AgentCtxLike, AgentLike, SubagentActivationLike, SubagentResultLike } from '../src/host/cordis-types.ts';

function ok<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw r.error;
}

class MemoryTable {
  readonly map = new Map<string, unknown>();
  get(key: string) {
    return this.map.get(key);
  }
  entries() {
    return this.map.entries() as IterableIterator<[string, never]>;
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

/** input(n1) → agent A(n2, task uses {{n1}}) → agent B(n3, task uses {{n2}}) → output(n4); role/task set. */
function seedLikeGraph(): Graph {
  let g = createGraph('seed-like', 1);
  g = ok(addNode(g, 'input', [0, 0], 1)).graph;
  const a = ok(addNode(g, 'agent', [220, 0], 1));
  g = updateNode(a.graph, a.node.id, { title: 'A', args: { ...a.node.args, role: 'role A', task: 'A task {{n1}}' } }, 1);
  const b = ok(addNode(g, 'agent', [440, 0], 1));
  g = updateNode(b.graph, b.node.id, { title: 'B', args: { ...b.node.args, role: 'role B', task: 'B task {{n2}}', model: 'm-b', preset: 'standard' } }, 1);
  const out = ok(addNode(g, 'output', [660, 0], 1));
  g = out.graph;
  g = ok(connect(g, 'n1', 'n2', 1));
  g = ok(connect(g, 'n2', 'n3', 1));
  g = ok(connect(g, 'n3', 'n4', 1));
  return g;
}

interface Scripted {
  spec: ChildSpec;
  observers: ChildObservers;
  handle: ChildHandle;
  resolve(outcome: ChildOutcome): void;
  cancelled: () => boolean;
}

/**
 * A spawner whose children settle only when the test says so (or when cancelled → aborted).
 * Like DSH (`DUPLICATE_AGENT_NAME`), it refuses a name already used by a sibling of the same
 * parent — the fake is process-wide so a resume across "processes" (a re-entered loop) collides
 * like the real thing did on 2026-12-27.
 */
const usedNames = new Map<string, string>();
function fakeSpawner(): Spawner & { calls: Scripted[]; decisions: DecisionSpec[]; scriptedDecision?: (spec: DecisionSpec) => DecisionOutcome | Promise<DecisionOutcome>; auto?: (spec: ChildSpec) => ChildOutcome | Promise<ChildOutcome> } {
  const calls: Scripted[] = [];
  const decisions: DecisionSpec[] = [];
  return {
    calls,
    decisions,
    async spawn(spec, observers) {
      const parent = spec.sessionId || '(none)';
      const owner = usedNames.get(spec.name);
      if (owner !== undefined && owner === parent) throw new Error(`DUPLICATE_AGENT_NAME: agent name "${spec.name}" is already used by another subagent you created; choose another name`);
      usedNames.set(spec.name, parent);
      let resolveResult!: (outcome: ChildOutcome) => void;
      let cancelled = false;
      const result = new Promise<ChildOutcome>((resolve) => {
        resolveResult = (outcome) => resolve(outcome);
      });
      const handle: ChildHandle = {
        childId: `child-${spec.name}`,
        result,
        cancel: () => {
          cancelled = true;
          resolveResult({ stopReason: 'aborted', text: '' });
        },
      };
      calls.push({ spec, observers, handle, resolve: resolveResult, cancelled: () => cancelled });
      const auto = this.auto;
      if (auto !== undefined) {
        // Resolve the outcome in the background so a never-settling `auto` (a child that hangs until
        // cancelled) does not hold up `spawn` returning the handle.
        void Promise.resolve(auto(spec)).then((outcome) => {
          if (!cancelled) resolveResult(outcome);
        });
      }
      return handle;
    },
    // A supervisor: settles at once with the scripted decision (default: an error → give_up).
    async decide(spec) {
      decisions.push(spec);
      const outcome: DecisionOutcome = this.scriptedDecision === undefined ? { stopReason: 'error', diagnostic: 'no supervisor scripted' } : await this.scriptedDecision(spec);
      return {
        childId: `sup-${spec.name}`,
        result: Promise.resolve({ stopReason: outcome.stopReason, text: '', diagnostic: outcome.diagnostic }),
        decision: Promise.resolve(outcome),
        cancel: () => undefined,
      };
    },
  };
}

function harness(spawner: Spawner | undefined, opts: { parallelCap?: number; defaultChain?: EscalationChain; supervise?: boolean } = {}) {
  let now = 1000;
  const timers: { fn: () => void; ms: number }[] = [];
  // Most runner tests exercise the supervisor path; supervisors are opt-in per node (2026-12-25),
  // so the harness turns them on for every agent unless a test says otherwise.
  const supervise = opts.supervise ?? true;
  const graphs = GraphStore.fromTable({ table: new MemoryTable() as unknown as GraphTable, close: async () => {}, now: () => (now += 1) });
  const save = graphs.save.bind(graphs);
  graphs.save = (graph: Graph) => save(supervise ? enableSupervisors(graph) : graph);
  const runs = RunStore.fromTable({
    table: new MemoryTable(),
    close: async () => {},
    now: () => (now += 1),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
  });
  const runner = new Runner({ runs, graphs, spawner, parallelCap: opts.parallelCap, defaultChain: opts.defaultChain, now: () => now, setTimer: (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  }, clearTimer: () => {} });
  return { graphs, runs, runner, timers, fire: () => { while (timers.length) timers.shift()!.fn(); } };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

/** A completed child whose final text is `text` (the S8-4 final-text protocol). */
const doneOutcome = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' }, text });

/** Flip `supervisor.enabled` on for every agent of a graph (the harness default for supervisor-path tests). */
function enableSupervisors(graph: Graph): Graph {
  let out = graph;
  for (const node of graph.nodes) {
    if (node.op !== 'agent' || node.args.supervisor.enabled) continue;
    out = updateNode(out, node.id, { args: { ...node.args, supervisor: { ...node.args.supervisor, enabled: true } } });
  }
  return out;
}

async function* collectFrames(h: { runs: RunStore; graphs: GraphStore; runner: Runner }, runId: string, signal: AbortSignal): AsyncIterable<Run> {
  // Mirrors the Remote's watchRun: the current run, then every change, ending on the first non-running frame.
  let current = h.runs.get(runId);
  if (current === undefined) return;
  const queue: Run[] = [];
  let wake: (() => void) | undefined;
  const unsubscribe = h.runs.subscribe((run) => {
    if (run.id !== runId) return;
    queue.push(run);
    wake?.();
    wake = undefined;
  });
  const aborted = new Promise<undefined>((resolve) => signal.addEventListener('abort', () => { resolve(undefined); wake?.(); }, { once: true }));
  try {
    yield current;
    while (current.status === 'running' || current.status === 'paused') {
      const next = queue.shift();
      if (next === undefined) {
        const item = await Promise.race([new Promise<Run>((resolve) => { wake = () => resolve(queue.shift() as Run); }), aborted]);
        if (item === undefined) return;
        current = item;
      } else {
        current = next;
      }
      yield current;
    }
  } finally {
    unsubscribe();
  }
}

describe('Runner (serial subagent loop)', () => {
  test('a re-run after pause/resume gets a fresh child name (DUPLICATE_AGENT_NAME incident, 2026-12-27)', async () => {
    const spawner = fakeSpawner();
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('sess-dup', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const firstName = spawner.calls[0]!.spec.name;
    assert.match(firstName, /^node-n2-[0-9a-z]{1,4}$/, 'first attempt: plain name');
    assert.ok(h.runner.pause(started.run.id).ok);
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    assert.ok(h.runner.resume(started.run.id).ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done', `no DUPLICATE_AGENT_NAME from the fake spawner: ${h.runs.get(started.run.id)?.error}`);
    const names = spawner.calls.map((c) => c.spec.name);
    assert.equal(names.length, 3);
    assert.notEqual(names[1], names[0], 'the resumed child is a new sibling');
    assert.match(names[1]!, /^node-n2-2-[0-9a-z]{1,4}$/, 'attempt 2 is part of the name');
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.attempts, 2, 'the attempt counter is persisted on the record');
  });

  test('D13: every child is told its upstream and downstream; a read-only child is told not to write', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => doneOutcome(`out:${spec.nodeId}`);
    const h = harness(spawner, { supervise: false });
    let graph = seedLikeGraph();
    graph = updateNode(graph, 'n2', { args: { ...(graph.nodes[1] as GraphNodeOf<'agent'>).args, readOnly: true } }, 1);
    graph = await h.graphs.save(graph);
    const started = await h.runner.start('sess-flow', graph.id, { n1: 'the input' });
    assert.ok(started.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
    const [a, b] = spawner.calls;
    assert.ok(a && b);
    assert.match(a.spec.user, /# 你在这条流程里的位置\n上游（它们的产出已经提供给你）：「输入」。\n下游（它们会接手你的产出）：\n- 「B」：B task\n/, 'A learns that B takes its output over');
    assert.match(a.spec.user, /不要替它做/);
    assert.ok(a.spec.user.includes('# 只读节点'), 'the read-only guard is in the prompt the child got');
    assert.match(b.spec.user, /上游（它们的产出已经提供给你）：「A」。\n你是这条流程的最后一个节点/, 'B only feeds an output node, so it is the last one');
    assert.ok(!b.spec.user.includes('# 只读节点'), 'B is an implementer');
  });

  test('seed-shaped graph runs node by node: outputs flow down the edges, child ids are recorded, run is done', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('sess-1', graph.id, { n1: 'the input' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.ok ? started.run.id : '')!;
    assert.equal(run.status, 'done', run.error);
    assert.deepEqual(spawner.calls.map((c) => c.spec.nodeId), ['n2', 'n3'], 'topological order, one node at a time');
    assert.deepEqual(spawner.calls.map((c) => c.spec.name).map((n) => n.replace(/-[0-9a-z]{1,4}$/, '')), ['node-n2', 'node-n3'], 'run-unique suffix');
    const [a, b] = spawner.calls;
    assert.ok(a && b);
    assert.ok(!a.spec.user.includes('the input') === false, 'A has no upstream section but its task template is resolved');
    assert.match(a.spec.user, /A task the input/);
    assert.equal(a.spec.system, 'role A');
    assert.match(b.spec.user, /# 上游输入[\s\S]*## A[\s\S]*out:n2/, 'B receives A’s output');
    assert.match(b.spec.user, /B task out:n2/);
    assert.equal(b.spec.model, 'm-b');
    assert.equal(b.spec.preset, 'standard');
    assert.equal(run.nodes.n1?.output, 'the input');
    assert.equal(run.nodes.n2?.output, 'out:n2');
    assert.equal(run.nodes.n3?.output, 'out:n3');
    assert.equal(run.nodes.n2?.childSessionId, `child-${a.spec.name}`, 'the child id is the unique name');
    assert.equal(run.nodes.n3?.childSessionId, `child-${b.spec.name}`);
    assert.equal(run.nodes.n2?.attempts, 1, 'first attempt');
    assert.match(run.nodes.n4?.output ?? '', /out:n3/, 'output node renders its upstream');
    assert.ok(Object.values(run.nodes).every((n) => n.status === 'done'));
    assert.equal(h.runs.isSessionBusy('sess-1'), false);
  });

  test('S8-4: a completed child whose text is plain (no ESCALATE block) is simply done — the text is the output, no warning', async () => {
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'completed', final: { outcome: 'done', text: 'plain answer', reason: '', attempted: '', partial: '', question: '' }, text: 'plain answer' });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.equal(run.nodes.n2?.warning, undefined, 'no NO_SUBMIT any more: the final text IS the result');
    assert.equal(run.nodes.n2?.output, 'plain answer');
  });

  test('an escalation goes through the chain: a supervisor that gives up bubbles to the human layer, which parks the node', async () => {
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'no data', attempted: 'tried', partial: 'half', question: '' } });
    // No decision scripted → the supervisor "did not decide" → give_up → next layer (human).
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'running', 'the run waits for the human');
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal(spawner.decisions.length, 1, 'one supervisor call');
    assert.match(spawner.decisions[0]!.user, /它停下来的原因\nno data/, 'the supervisor got the packet');
    assert.match(spawner.decisions[0]!.user, /它目前的部分产出\nhalf/);
    assert.match(spawner.decisions[0]!.system, /监督者/, 'the default supervisor role');
    assert.match(spawner.decisions[0]!.title, /监督者 · /, 'the catalog label marks the supervisor');
    assert.match(spawner.decisions[0]!.name, /^node-supervisor-n2-/, 'the child name marks the supervisor');
    assert.equal(spawner.decisions[0]!.maxTokens, SUPERVISOR_MAX_TOKENS, 'a supervisor never inherits a node’s output budget (F67)');
    assert.ok(spawner.decisions[0]!.maxTokens <= 65_536, 'and stays under the lowest provider cap');
    const escalations = run.nodes.n2!.escalations;
    assert.equal(escalations.length, 2, 'AI layer record + human layer record');
    assert.equal(escalations[0]?.layer, 0);
    assert.deepEqual(escalations[0]?.decision, { action: 'give_up', reason: '监督者未完成（error：no supervisor scripted）' }, 'an undecided supervisor is a give_up carrying the cause');
    assert.equal(escalations[0]?.supervisorSessionId, `sup-${spawner.decisions[0]!.name}`);
    assert.equal(escalations[1]?.layer, 1);
    assert.equal(escalations[1]?.decision, undefined, 'waiting for the human');
    assert.equal(run.nodes.n3?.status, 'pending');
  });
  test('a child error (stopReason error) fails the node with a readable code', async () => {
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'error', text: '', diagnostic: 'provider down' });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'failed');
    assert.equal(run.nodes.n2?.error, 'CHILD_error: provider down');
    assert.equal(run.error, 'CHILD_error@n2');
  });

  test('S5-3 budget exhaustion is an automatic escalation, not a failure: steps / repeat / timeout carry a [预算] reason into the chain', async () => {
    // Chain [ai] only, the supervisor guides once → the node re-runs and completes.
    const chain = { maxEscalations: 3, layers: [{ kind: 'ai' as const, model: '', role: '' }] };
    let guides = 0;
    const scripted = (): DecisionOutcome => ({ stopReason: 'completed', decision: { action: 'guide', guidance: `budget advice ${++guides}` } });

    // (1) step budget: the child is cancelled by the pre-step guard; the spawner reports a budget outcome.
    const steps = fakeSpawner();
    steps.auto = (spec) => spec.nodeId === 'n2' && guides === 0
      ? { stopReason: 'budget', text: 'partial after 3 steps', budget: { kind: 'steps', detail: '步数达到上限 3', steps: 4, elapsedMs: 1200 } }
      : { stopReason: 'completed', final: { outcome: 'done', text: 'done after guidance', reason: '', attempted: '', partial: '', question: '' } };
    steps.scriptedDecision = scripted;
    const hs = harness(steps);
    const gs = await hs.graphs.save(seedLikeGraph());
    const ss = await hs.runner.start('s', gs.id, { n1: 'x' }, { chain });
    assert.ok(ss.ok);
    await settle();
    const runS = hs.runs.get(ss.run.id)!;
    assert.equal(runS.status, 'done', 'the guided re-run completed the node');
    assert.equal(runS.nodes.n2?.escalations.length, 1);
    assert.match(runS.nodes.n2?.escalations[0]?.reason ?? '', /^\[预算\] 步数达到上限 3$/);
    assert.match(runS.nodes.n2?.escalations[0]?.packet?.attempted ?? '', /由系统上报/);
    assert.match(runS.nodes.n2?.escalations[0]?.packet?.partialOutput ?? '', /partial after 3 steps/, 'what the child had so far travels as the partial output');
    assert.deepEqual(runS.nodes.n2?.budgetUsage, { steps: 4, elapsedMs: 1200 });
    assert.match(steps.decisions[0]!.user, /\[预算\] 步数达到上限 3/, 'the supervisor sees it was a budget cut-off');
    assert.match(steps.calls[1]!.spec.user, /budget advice 1/);

    // (2) repeat guard: same tool + same arguments three times in a row.
    const repeat = fakeSpawner();
    repeat.auto = (spec) => spec.nodeId === 'n2' && guides === 1
      ? { stopReason: 'budget', text: '', budget: { kind: 'repeat', detail: '重复调用 read 3 次（参数相同）', steps: 3, elapsedMs: 900 } }
      : { stopReason: 'completed', final: { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' } };
    repeat.scriptedDecision = scripted;
    const hr = harness(repeat);
    const gr = await hr.graphs.save(seedLikeGraph());
    const sr = await hr.runner.start('s', gr.id, { n1: 'x' }, { chain });
    assert.ok(sr.ok);
    await settle();
    assert.match(hr.runs.get(sr.run.id)?.nodes.n2?.escalations[0]?.reason ?? '', /^\[预算\] 重复调用 read 3 次/);
    assert.equal(hr.runs.get(sr.run.id)?.status, 'done');

    // (3) timeout: the runner's own timer cancels the child (aborted), which becomes a timeout escalation.
    const slow = fakeSpawner(); // the first child hangs until cancelled; the re-run completes at once
    let slowCalls = 0;
    slow.auto = (spec) => {
      if (spec.nodeId === 'n2' && slowCalls++ === 0) return new Promise<ChildOutcome>(() => undefined);
      return { stopReason: 'completed', final: { outcome: 'done', text: 'fast this time', reason: '', attempted: '', partial: '', question: '' } };
    };
    slow.scriptedDecision = scripted;
    const ht = harness(slow);
    const base = seedLikeGraph();
    const g3 = updateNode(base, 'n2', { args: { ...base.nodes.find((n) => n.id === 'n2')!.args, budget: { maxSteps: 40, maxTokens: 4096, timeoutMs: 50 } } });
    const gt = await ht.graphs.save(g3);
    const st = await ht.runner.start('s', gt.id, { n1: 'x' }, { chain });
    assert.ok(st.ok);
    await settle();
    assert.equal(ht.timers[0]?.ms, 50, 'the deadline is the node budget’s timeout');
    ht.fire();
    await settle();
    const runT = ht.runs.get(st.run.id)!;
    assert.equal(runT.nodes.n2?.escalations.length, 1, 'the timed-out attempt escalated');
    assert.match(runT.nodes.n2?.escalations[0]?.reason ?? '', /^\[预算\] 超过时长上限 0 秒/, 'a 50 ms budget reads as 0 whole seconds');
    assert.equal(slow.calls[0]!.cancelled(), true, 'the child was cancelled by the timer');
    assert.equal(runT.status, 'done', 'the re-run completed under the same budget');
    assert.equal(runT.nodes.n2?.output, 'fast this time');
    assert.equal(guides, 3, 'three escalations, three guides');
  });

  test('S5-3: with the chain exhausted a budget escalation fails the node with the [预算] reason; a budget hit parks on the human layer like any escalation', async () => {
    // No AI layer: a budget escalation parks on the human.
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'budget', text: 'partial', budget: { kind: 'steps', detail: '步数达到上限 40', steps: 41, elapsedMs: 5 } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.nodes.n2?.status, 'waiting_human', 'the human decides what to do with a budget cut-off');
    assert.match(run.nodes.n2?.escalations[0]?.reason ?? '', /^\[预算\] 步数达到上限 40$/);
    assert.deepEqual(run.nodes.n2?.budgetUsage, { steps: 41, elapsedMs: 5 });
    // Chain with no layers at all: exhaustion → failed, reason preserved.
    const bare = fakeSpawner();
    bare.auto = () => ({ stopReason: 'budget', text: '', budget: { kind: 'timeout', detail: '超过时长上限 1 秒', steps: 2, elapsedMs: 1000 } });
    const h2 = harness(bare);
    const g2 = await h2.graphs.save(seedLikeGraph());
    const s2 = await h2.runner.start('s', g2.id, { n1: 'x' }, { chain: { maxEscalations: 0, layers: [] } });
    assert.ok(s2.ok);
    await settle();
    const run2 = h2.runs.get(s2.run.id)!;
    assert.equal(run2.status, 'failed');
    assert.equal(run2.nodes.n2?.status, 'failed');
    assert.match(run2.nodes.n2?.error ?? '', /^ESCALATE: 冒泡链耗尽：\[预算\] 超过时长上限 1 秒$/);
    assert.deepEqual(run2.nodes.n2?.budgetUsage, { steps: 2, elapsedMs: 1000 });
  });

  test('stop mid-run cancels the live child, marks it stopped, and skips everything after it', async () => {
    const spawner = fakeSpawner(); // children hang until cancelled
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(spawner.calls.length, 1, 'A is running, B has not started');
    const stopped = h.runner.stop(started.run.id);
    assert.ok(stopped.ok);
    assert.equal(stopped.run.status, 'stopped');
    assert.equal(spawner.calls[0]?.cancelled(), true, 'the live child was cancelled');
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'stopped');
    assert.equal(run.nodes.n2?.status, 'failed');
    assert.equal(run.nodes.n2?.error, 'STOPPED');
    assert.equal(run.nodes.n3?.status, 'skipped');
    assert.equal(run.nodes.n4?.status, 'skipped');
    assert.equal(spawner.calls.length, 1, 'no further child is spawned after a stop');
  });

  test('a node with no timeout (the default since 2026-01-02) arms no timer; one that exceeds its explicit timeout is cancelled by the timer and escalates with a [预算] reason (S5-3)', async () => {
    // Defaults: no step / time limit → the runner arms nothing (a slow node must not park at night).
    assert.equal(DEFAULT_AGENT_BUDGET.timeoutMs, 0);
    assert.equal(DEFAULT_AGENT_BUDGET.maxSteps, 0);
    const h0 = harness(fakeSpawner());
    const plain = await h0.runner.start('s', (await h0.graphs.save(seedLikeGraph())).id, { n1: 'x' });
    assert.ok(plain.ok);
    await settle();
    assert.equal(h0.timers.length, 0, 'no timer is armed without a limit');
    h0.runner.stop(plain.run.id);
    await settle();
    // An explicit timeout arms the deadline.
    const spawner = fakeSpawner();
    const h = harness(spawner);
    const base = seedLikeGraph();
    const withTimeout = ['n2', 'n3'].reduce((g, id) => {
      const node = g.nodes.find((n) => n.id === id)!;
      const args = node.args as AgentArgs;
      return updateNode(g, id, { args: { ...args, budget: { ...args.budget, timeoutMs: 7_200_000 } } }, 1);
    }, base);
    const graph = await h.graphs.save(withTimeout);
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(h.timers[0]?.ms, 7_200_000, 'the deadline is the node budget’s explicit timeout');
    h.fire(); // drains the pending timers
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(spawner.calls[0]?.cancelled(), true);
    assert.equal(run.status, 'running', 'the chain parks the node on the human layer');
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal(run.nodes.n2?.escalations[0]?.reason, '[预算] 超过时长上限 7200 秒');
    assert.equal(h.timers.length, 0, 'no deadline timer is armed while the node is parked');
  });
  test('S5-4 parallel waves: parallelSafe siblings of one wave run together; non-safe ones stay sequential; the join waits for both', async () => {
    // input(n1) → b(n2) , c(n3) → output(n4); b and c are both fed by n1 and both feed n4.
    const diamond = (): Graph => {
      let g = createGraph('diamond', 1);
      g = ok(addNode(g, 'input', [0, 0], 1)).graph;
      const b = ok(addNode(g, 'agent', [220, -80], 1));
      g = updateNode(b.graph, b.node.id, { title: 'B', args: { ...b.node.args, role: 'rb', task: 'B {{n1}}', parallelSafe: true } }, 1);
      const c = ok(addNode(g, 'agent', [220, 80], 1));
      g = updateNode(c.graph, c.node.id, { title: 'C', args: { ...c.node.args, role: 'rc', task: 'C {{n1}}', parallelSafe: true } }, 1);
      const out = ok(addNode(g, 'output', [440, 0], 1));
      g = out.graph;
      g = ok(connect(g, 'n1', 'n2', 1));
      g = ok(connect(g, 'n1', 'n3', 1));
      g = ok(connect(g, 'n2', 'n4', 1));
      g = ok(connect(g, 'n3', 'n4', 1));
      return g;
    };
    const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });
    const releaseAll = (spawner: ReturnType<typeof fakeSpawner>) => { for (const c of spawner.calls) c.resolve(done(`out:${c.spec.nodeId}`)); };

    // (1) parallel: both children exist (running) before either is released.
    const par = fakeSpawner(); // children hang until the test releases them
    const hp = harness(par);
    const gp = await hp.graphs.save(diamond());
    const sp = await hp.runner.start('s', gp.id, { n1: 'x' });
    assert.ok(sp.ok);
    await settle();
    assert.deepEqual(par.calls.map((c) => c.spec.nodeId), ['n2', 'n3'], 'both siblings started before either finished');
    const running = hp.runs.get(sp.run.id)!;
    assert.equal(running.nodes.n2?.status, 'running');
    assert.equal(running.nodes.n3?.status, 'running');
    assert.equal(running.nodes.n4?.status, 'pending', 'the join waits');
    assert.match(par.calls[0]!.spec.user, /并行运行[\s\S]*只读取文件/, 'a parallelSafe node is told it shares the workspace');
    releaseAll(par);
    await settle();
    const doneRun = hp.runs.get(sp.run.id)!;
    assert.equal(doneRun.status, 'done');
    assert.match(doneRun.nodes.n4?.output ?? '', /out:n2[\s\S]*out:n3/, 'the output node saw both branches');

    // (2) sequential: without parallelSafe the second child starts only after the first completes.
    const seq = fakeSpawner();
    const hs = harness(seq);
    const gs = await hs.graphs.save(updateNode(diamond(), 'n2', { args: { ...diamond().nodes.find((n) => n.id === 'n2')!.args, parallelSafe: false } }));
    const ss = await hs.runner.start('s', gs.id, { n1: 'x' });
    assert.ok(ss.ok);
    await settle();
    assert.deepEqual(seq.calls.map((c) => c.spec.nodeId), ['n2'], 'n3 waits for n2');
    seq.calls[0]!.resolve(done('b'));
    await settle();
    assert.deepEqual(seq.calls.map((c) => c.spec.nodeId), ['n2', 'n3']);
    releaseAll(seq);
    await settle();
    assert.equal(hs.runs.get(ss.run.id)?.status, 'done');
    assert.ok(!seq.calls[0]!.spec.user.includes('并行运行'), 'a sequential node gets no parallel reminder');
  });

  test('S5-4: one branch failing does not cancel its sibling; the join is skipped and the run fails; cap 1 degrades to sequential; stop cancels all', async () => {
    const diamond = (): Graph => {
      let g = createGraph('diamond', 1);
      g = ok(addNode(g, 'input', [0, 0], 1)).graph;
      const b = ok(addNode(g, 'agent', [220, -80], 1));
      g = updateNode(b.graph, b.node.id, { title: 'B', args: { ...b.node.args, role: 'rb', task: 'B {{n1}}', parallelSafe: true } }, 1);
      const c = ok(addNode(g, 'agent', [220, 80], 1));
      g = updateNode(c.graph, c.node.id, { title: 'C', args: { ...c.node.args, role: 'rc', task: 'C {{n1}}', parallelSafe: true } }, 1);
      const out = ok(addNode(g, 'output', [440, 0], 1));
      g = out.graph;
      g = ok(connect(g, 'n1', 'n2', 1));
      g = ok(connect(g, 'n1', 'n3', 1));
      g = ok(connect(g, 'n2', 'n4', 1));
      g = ok(connect(g, 'n3', 'n4', 1));
      return g;
    };
    const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });

    // (1) b fails, c still finishes
    const fail = fakeSpawner();
    const hf = harness(fail);
    const gf = await hf.graphs.save(diamond());
    const sf = await hf.runner.start('s', gf.id, { n1: 'x' });
    assert.ok(sf.ok);
    await settle();
    fail.calls[0]!.resolve({ stopReason: 'error', text: '', diagnostic: 'boom' });
    await settle();
    assert.equal(fail.calls[1]!.cancelled(), false, 'the sibling was not cancelled');
    fail.calls[1]!.resolve(done('c fine'));
    await settle();
    const run = hf.runs.get(sf.run.id)!;
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'CHILD_error@n2');
    assert.equal(run.nodes.n3?.status, 'done', 'the sibling completed on its own');
    assert.equal(run.nodes.n3?.output, 'c fine');
    assert.equal(run.nodes.n4?.status, 'skipped', 'the join never ran');

    // (2) cap 1 → sequential
    const cap1 = fakeSpawner();
    cap1.auto = (spec) => done(`o:${spec.nodeId}`);
    const h1 = harness(cap1, { parallelCap: 1 });
    const g1 = await h1.graphs.save(diamond());
    const s1 = await h1.runner.start('s', g1.id, { n1: 'x' });
    assert.ok(s1.ok);
    await settle();
    assert.equal(h1.runs.get(s1.run.id)?.status, 'done');
    const order = cap1.calls.map((c) => c.spec.nodeId);
    assert.deepEqual(order, ['n2', 'n3'], 'still both run, just not at the same time');

    // (3) stop while both run → both cancelled
    const stop = fakeSpawner();
    const hst = harness(stop);
    const gst = await hst.graphs.save(diamond());
    const sst = await hst.runner.start('s', gst.id, { n1: 'x' });
    assert.ok(sst.ok);
    await settle();
    assert.equal(stop.calls.length, 2);
    assert.ok(hst.runner.stop(sst.run.id).ok);
    await settle();
    assert.deepEqual(stop.calls.map((c) => c.cancelled()), [true, true], 'every running child is interrupted');
    assert.equal(hst.runs.get(sst.run.id)?.status, 'stopped');
  });

  test('runWithCap respects the cap, keeps order, and never leaves a task behind on rejection', async () => {
    let inFlight = 0;
    let peak = 0;
    const task = (id: number, ms: number) => async (): Promise<string> => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, ms));
      inFlight--;
      return `t${id}`;
    };
    const out = await runWithCap([task(1, 10), task(2, 5), task(3, 1), task(4, 1)], 2);
    assert.deepEqual(out, ['t1', 't2', 't3', 't4'], 'results in task order');
    assert.ok(peak <= 2, `cap honoured (peak ${peak})`);
    const failing = [async () => 'a', async () => { throw new Error('x'); }, async () => 'c'];
    await assert.rejects(runWithCap(failing, 3), /x/);
    assert.deepEqual(await runWithCap([], 3), []);
    assert.deepEqual(await runWithCap([async () => 1], 0), [1], 'cap < 1 is treated as 1');
  });

  test('recommend (2026-12-29): the ESCALATE block\u2019s recommend reaches the packet for the dialog button, and answering with it re-runs the node to completion', async () => {
    const rec = '按推荐：选 A，本卡只做 8 条纯面/线族。';
    let asked = 0;
    const spawner = fakeSpawner();
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && asked === 0) {
        asked += 1;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: '@ask 要求先确认', attempted: '', partial: '', question: 'A 还是 B？', recommend: rec } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'done', reason: '', attempted: '', partial: '', question: '' } };
    };
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const parked = h.runs.get(started.run.id)!;
    assert.equal(parked.nodes.n2?.status, 'waiting_human');
    assert.equal(parked.nodes.n2?.escalations[0]?.packet?.recommend, rec, 'the recommendation is on the packet for the dialog button');
    const answered = await h.runner.answer(started.run.id, 'n2', rec);
    assert.ok(answered.ok);
    await settle();
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.escalations[0]?.decision?.action, 'answer');
    assert.equal(h.runs.get(started.run.id)?.status, 'done', 'the node re-ran with the recommendation as its answer and the run finished');
  });

  test('supervisors are opt-in per node (2026-12-25): a node that did not enable one skips every AI layer and escalates straight to the human', async () => {
    const escalate = (spec: ChildSpec): ChildOutcome => spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'needs you', attempted: '', partial: '', question: '确认这份需求？' } }
      : { stopReason: 'completed', final: { outcome: 'done', text: 'o', reason: '', attempted: '', partial: '', question: '' } };
    const spawner = fakeSpawner();
    let asked = false;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return escalate(spec);
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'confirmed', reason: '', attempted: '', partial: '', question: '' } };
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'should never be reached' } });
    const h = harness(spawner, { supervise: false }); // default chain [ai, human], but the node opted out
    const graph = await h.graphs.save(seedLikeGraph());
    const n2 = graph.nodes.find((n) => n.id === 'n2')!;
    assert.equal(n2.op === 'agent' && n2.args.supervisor.enabled, false, 'off by default');
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal(spawner.decisions.length, 0, 'no supervisor was ever started');
    assert.equal(run.nodes.n2?.escalations.length, 1, 'one record: the human layer');
    assert.equal(run.nodes.n2?.escalations[0]?.layer, 1, 'the AI layer (0) was skipped');
    assert.equal(run.nodes.n2?.escalations[0]?.packet?.question, '确认这份需求？');
    assert.ok((await h.runner.answer(started.run.id, 'n2', 'A')).ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
    assert.equal(spawner.decisions.length, 0);
  });

  test('S8-5: a node edited and saved while an earlier node runs executes with the new definition; its record is flagged edited', async () => {
    const spawner = fakeSpawner(); // children hang until released
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.deepEqual(spawner.calls.map((c) => c.spec.nodeId), ['n2'], 'n2 is running, n3 has not started');
    // Edit n3 (title + task) and save while n2 is still running.
    const saved = h.graphs.get(graph.id)!;
    const n3 = saved.nodes.find((n) => n.id === 'n3')!;
    await h.graphs.save(updateNode(saved, 'n3', { title: 'B edited', args: { ...n3.args, task: 'NEW TASK {{n2}}' } }, 1));
    spawner.calls[0]!.resolve(doneOutcome('out:n2'));
    await settle();
    const n3Call = spawner.calls.find((c) => c.spec.nodeId === 'n3');
    assert.ok(n3Call, 'n3 started once n2 finished');
    assert.match(n3Call.spec.user, /NEW TASK/);
    assert.doesNotMatch(n3Call.spec.user, /B task/);
    assert.equal(n3Call.spec.title, 'B edited', 'the child is named after the new title');
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.nodes.n3?.edited, true);
    assert.equal(run.nodes.n3?.nodeSnapshot?.title, 'B edited');
    assert.equal((run.nodes.n3?.nodeSnapshot as { args: { task: string } }).args.task, 'NEW TASK {{n2}}');
    assert.equal(run.nodes.n2?.edited, undefined, 'a node that ran before the edit is not flagged');
    assert.equal(run.graphSnapshot.nodes.find((n) => n.id === 'n3')?.title, 'B', 'the start snapshot itself is untouched');
    n3Call.resolve(doneOutcome('out:n3'));
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
  });

  test('S8-5: moving a card is not an edit; a changed edge never changes the plan (topology is the start snapshot)', async () => {
    const spawner = fakeSpawner();
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    // While n2 runs: move n3 and rewire the output node to read n2 instead of n3.
    const saved = h.graphs.get(graph.id)!;
    await h.graphs.save(ok(connect(disconnect(updateNode(saved, 'n3', { pos: [440, 300] }, 1), 'n3', 'n4', 1), 'n2', 'n4', 1)));
    spawner.calls[0]!.resolve(doneOutcome('out:n2'));
    await settle();
    const n3Call = spawner.calls.find((c) => c.spec.nodeId === 'n3');
    assert.ok(n3Call, 'n3 still runs: the plan is the start snapshot');
    n3Call.resolve(doneOutcome('out:n3'));
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n3?.edited, undefined, 'a move is not an edit');
    assert.match(run.nodes.n4?.output ?? '', /## B\nout:n3/, 'n4 still renders its snapshot upstream n3');
  });

  test('S8-5: an edit the saved graph cannot back is ignored — the snapshot definition runs and the node warns EDIT_IGNORED', async () => {
    // (a) the saved graph is invalid (n3's task emptied).
    const a = fakeSpawner();
    const ha = harness(a, { supervise: false });
    const ga = await ha.graphs.save(seedLikeGraph());
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' });
    assert.ok(sa.ok);
    await settle();
    const savedA = ha.graphs.get(ga.id)!;
    const n3a = savedA.nodes.find((n) => n.id === 'n3')!;
    await ha.graphs.save(updateNode(savedA, 'n3', { args: { ...n3a.args, task: '' } }, 1));
    a.calls[0]!.resolve(doneOutcome('out:n2'));
    await settle();
    const n3A = a.calls.find((c) => c.spec.nodeId === 'n3')!;
    assert.ok(n3A, 'n3 still runs');
    assert.match(n3A.spec.user, /B task/, 'the snapshot task ran, not the broken edit');
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n3?.edited, undefined);
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n3?.warning, 'EDIT_IGNORED');
    n3A.resolve(doneOutcome('out:n3'));
    await settle();
    // (b) the node was deleted from the saved graph.
    const b = fakeSpawner();
    const hb = harness(b, { supervise: false });
    const gb = await hb.graphs.save(seedLikeGraph());
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' });
    assert.ok(sb.ok);
    await settle();
    await hb.graphs.save(removeNode(hb.graphs.get(gb.id)!, 'n3', 1));
    b.calls[0]!.resolve(doneOutcome('out:n2'));
    await settle();
    const n3B = b.calls.find((c) => c.spec.nodeId === 'n3')!;
    assert.ok(n3B, 'a deleted node still runs from the snapshot');
    assert.equal(hb.runs.get(sb.run.id)?.nodes.n3?.warning, 'EDIT_IGNORED');
    n3B.resolve(doneOutcome('out:n3'));
    await settle();
    assert.equal(hb.runs.get(sb.run.id)?.status, 'done');
  });

  test('S8-5: a re-run after the human answer uses the definition saved while the node waited', async () => {
    let asked = false;
    const spawner = fakeSpawner();
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'need confirmation', attempted: 'drafted', partial: 'draft v1', question: '确认这份需求？' } };
      }
      return doneOutcome(spec.nodeId === 'n2' ? 'confirmed output' : `out:${spec.nodeId}`);
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: '需求确认需由人拍板' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.status, 'waiting_human');
    // The user edits n2's task while it waits, then answers.
    const saved = h.graphs.get(graph.id)!;
    const n2 = saved.nodes.find((n) => n.id === 'n2')!;
    await h.graphs.save(updateNode(saved, 'n2', { args: { ...n2.args, task: 'A task v2 {{n1}}' } }, 1));
    assert.ok((await h.runner.answer(started.run.id, 'n2', '按方案 A')).ok);
    await settle();
    const rerun = spawner.calls.filter((c) => c.spec.nodeId === 'n2')[1];
    assert.ok(rerun, 'n2 was re-run');
    assert.match(rerun.spec.user, /A task v2/);
    assert.doesNotMatch(rerun.spec.user, /A task \{\{n1\}\}/, 'the old task is gone');
    assert.match(rerun.spec.user, /按方案 A/, 'the answer is still carried');
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.edited, true);
    assert.equal((run.nodes.n2?.nodeSnapshot as { args: { task: string } }).args.task, 'A task v2 {{n1}}');
  });

  test('S6-2 chain precedence: caller override > graph.chain > Runner default; run.chain records what was used; three AI layers then a human', async () => {
    const escalate = (spec: ChildSpec): ChildOutcome => spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'stuck', attempted: '', partial: '', question: '' } }
      : { stopReason: 'completed', final: { outcome: 'done', text: 'o', reason: '', attempted: '', partial: '', question: '' } };
    const defaultChain = { maxEscalations: 9, layers: [{ kind: 'ai' as const, model: '', role: 'default-role' }, { kind: 'human' as const }] };
    const graphChain = { maxEscalations: 7, layers: [{ kind: 'ai' as const, model: '', role: 'graph-role' }, { kind: 'human' as const }] };
    const callerChain = { maxEscalations: 5, layers: [{ kind: 'human' as const }] };

    // (1) default
    const a = fakeSpawner();
    a.auto = escalate;
    a.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'up' } });
    const ha = harness(a, { defaultChain });
    const ga = await ha.graphs.save(seedLikeGraph());
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' });
    assert.ok(sa.ok);
    await settle();
    assert.deepEqual(ha.runs.get(sa.run.id)?.chain, defaultChain, 'the Runner default is frozen into the run');
    assert.match(a.decisions[0]!.system, /graph-role|default-role/, 'supervisor reads the chain');
    assert.match(a.decisions[0]!.system, /default-role/);
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n2?.status, 'waiting_human');

    // (2) graph.chain beats the Runner default
    const b = fakeSpawner();
    b.auto = escalate;
    b.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'up' } });
    const hb = harness(b, { defaultChain });
    const base = seedLikeGraph();
    const gb = await hb.graphs.save(setChain(base, graphChain));
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' });
    assert.ok(sb.ok);
    await settle();
    assert.deepEqual(hb.runs.get(sb.run.id)?.chain, graphChain);
    assert.match(b.decisions[0]!.system, /graph-role/);
    assert.ok(!b.decisions[0]!.system.includes('default-role'));

    // (3) caller override beats graph.chain (and with no AI layers the escalation goes straight to the human)
    const c = fakeSpawner();
    c.auto = escalate;
    const hc = harness(c, { defaultChain });
    const gc = await hc.graphs.save(setChain(base, graphChain));
    const sc = await hc.runner.start('s', gc.id, { n1: 'x' }, { chain: callerChain });
    assert.ok(sc.ok);
    await settle();
    assert.deepEqual(hc.runs.get(sc.run.id)?.chain, callerChain);
    assert.equal(c.decisions.length, 0, 'no AI layer → no supervisor');
    assert.equal(hc.runs.get(sc.run.id)?.nodes.n2?.status, 'waiting_human');

    // (4) three AI layers then the human: give_up, give_up, guide → done; each record carries its packet.
    const d = fakeSpawner();
    let asked = false;
    d.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return escalate(spec);
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'finally', reason: '', attempted: '', partial: '', question: '' } };
    };
    const answers: EscalationDecision[] = [
      { action: 'give_up', reason: 'layer 0 passes' },
      { action: 'give_up', reason: 'layer 1 passes' },
      { action: 'guide', guidance: 'layer 2: do this' },
    ];
    d.scriptedDecision = (spec) => {
      const decision = answers.shift() ?? { action: 'give_up', reason: 'out of script' };
      // Each AI layer gets its own supervisor name/role from its chain layer.
      void spec;
      return { stopReason: 'completed', decision };
    };
    const three = { maxEscalations: 5, layers: [{ kind: 'ai' as const, model: '', role: 'L0' }, { kind: 'ai' as const, model: '', role: 'L1' }, { kind: 'ai' as const, model: '', role: 'L2' }, { kind: 'human' as const }] };
    const hd = harness(d, { defaultChain: three });
    const gd = await hd.graphs.save(seedLikeGraph());
    const sd = await hd.runner.start('s', gd.id, { n1: 'x' });
    assert.ok(sd.ok);
    await settle();
    const run = hd.runs.get(sd.run.id)!;
    assert.equal(run.status, 'done', 'guided at the third layer');
    assert.equal(run.nodes.n2?.output, 'finally');
    assert.equal(run.nodes.n2?.escalations.length, 3);
    assert.deepEqual(run.nodes.n2?.escalations.map((e) => e.layer), [0, 1, 2]);
    assert.deepEqual(run.nodes.n2?.escalations.map((e) => e.decision?.action), ['give_up', 'give_up', 'guide']);
    for (const record of run.nodes.n2!.escalations) {
      assert.ok(record.packet, 'every record carries its packet');
      assert.equal(record.packet?.layer, record.layer);
    }
    // The give_up reasons bubble down: layer 1 and 2 packets carry the previous layer's reason.
    assert.equal(run.nodes.n2?.escalations[1]?.packet?.reason, 'layer 0 passes');
    assert.equal(run.nodes.n2?.escalations[2]?.packet?.reason, 'layer 1 passes');
    assert.match(d.decisions.map((x) => x.system).join('\n'), /L0[\s\S]*L1[\s\S]*L2/, 'each supervisor got its own layer role');
    assert.match(d.calls[1]!.spec.user, /【上级指导】\nlayer 2: do this/);
  });

  test('S6-3 pause: children cancelled, their nodes keep `paused`, the run is `paused`, session stays busy; resume re-runs only the paused node and finishes', async () => {
    const spawner = fakeSpawner(); // children hang until released
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(spawner.calls.length, 1, 'n2 is running');
    const paused = h.runner.pause(started.run.id);
    assert.ok(paused.ok);
    assert.equal(paused.run.status, 'paused');
    assert.equal(spawner.calls[0]!.cancelled(), true, 'the live child was cancelled');
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.status, 'paused', 'not failed — resume will re-run it');
    assert.equal(h.runs.get(started.run.id)?.nodes.n3?.status, 'pending', 'untouched downstream stays pending');
    assert.equal(h.runs.isSessionBusy('s'), true, 'a paused run still owns the session');
    assert.equal((await h.runner.start('s', graph.id, { n1: 'x' })).ok, false, 'no second run while paused');
    assert.equal(h.runner.pause(started.run.id).ok, false, 'cannot pause twice');
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n3?.status, 'pending', 'the loop left quietly without skipping');

    // Resume: paused → pending → re-entered loop re-runs n2 (fresh child), then n3, n4.
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const resumed = h.runner.resume(started.run.id);
    assert.ok(resumed.ok);
    assert.equal(resumed.run.status, 'running');
    assert.equal(resumed.run.nodes.n2?.status, 'pending');
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.equal(run.nodes.n2?.output, 'o:n2');
    assert.equal(run.nodes.n3?.output, 'o:n3');
    assert.equal(spawner.calls.length, 3, 'n2 (first, paused) + n2 (re-run) + n3; n4 is an output node');
    assert.equal(h.runs.isSessionBusy('s'), false);
    assert.equal(h.runner.resume(started.run.id).ok, false, 'nothing to resume once done');
  });

  test('S6-3 (revised 2026-12-29): a node that had already produced output keeps it as context; a parked human decision comes back ASKING — the same question, no re-run', async () => {
    // n2 escalates → parks on the human (default chain [ai, human] but node opted out of supervisors).
    const spawner = fakeSpawner();
    let asked = false;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'confirm', attempted: '', partial: 'draft v1', question: 'Q?' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.status, 'waiting_human');
    assert.ok(h.runner.pause(started.run.id).ok);
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.status, 'paused', 'a parked decision becomes paused too');
    const whilePaused = await h.runner.answer(started.run.id, 'n2', 'A');
    assert.ok(!whilePaused.ok);
    assert.equal(whilePaused.code, 'NOT_WAITING', 'cannot answer while paused');
    assert.ok(h.runner.resume(started.run.id).ok);
    await settle();
    // The question comes back exactly as it was; the child is NOT asked again. (Until 2026-12-29 the
    // node was re-run here, and a re-run child could decide its own question was "non-blocking".)
    const back = h.runs.get(started.run.id)!;
    assert.equal(back.status, 'running');
    assert.equal(back.nodes.n2?.status, 'waiting_human');
    assert.equal(spawner.calls.length, 1, 'no child was started for the re-parked node');
    assert.equal(back.nodes.n2?.escalations.length, 1, 'the original escalation record is reused, not duplicated');
    assert.equal(back.nodes.n2?.escalations[0]?.decision, undefined);
    assert.equal((await h.runner.answer(started.run.id, 'n2', '选 A 方案')).ok, true, 'the re-parked node accepts the answer');
    await settle();
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.nodes.n2?.status, 'done', `run ${run.status} ${run.error ?? ''} node error ${run.nodes.n2?.error ?? ''} escalations ${JSON.stringify(run.nodes.n2?.escalations.map((e) => [e.layer, e.decision?.action]))} calls ${spawner.calls.map((c) => c.spec.nodeId).join(',')}`);
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.escalations.length, 1, 'answering the re-parked question does not add a record');
    assert.equal(run.nodes.n2?.escalations[0]?.decision?.action, 'answer');
    const rerun = spawner.calls[1]!.spec.user;
    assert.match(rerun, /draft v1/, 'the re-run prompt carries what the parked attempt had produced');
    assert.match(rerun, /选 A 方案/, 'and the human answer to the original question');
  });

  test('S6-3 fix (2026-12-29): the same through a reload — dispose, recoverInterrupted, resume on a new Runner', async () => {
    const spawner = fakeSpawner();
    let asked = 0;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && asked === 0) {
        asked += 1;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '草稿 v1', reason: '@ask 要求先确认', attempted: '', partial: '', question: 'Q1：做 A 还是 B？' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    h.runner.dispose();
    assert.equal(h.runs.get(started.run.id)?.status, 'paused');
    // The new process opens its OWN store over the same table (the old loop keeps the old one and
    // just sees `paused`); a runner sharing the old store would race the unwinding old loop.
    const table = (h.runs as unknown as { deps: { table: MemoryTable } }).deps.table;
    const reopened = RunStore.fromTable({ table, close: async () => {}, now: () => 5, setTimer: () => 0, clearTimer: () => undefined });
    const runner2 = new Runner({ runs: reopened, graphs: h.graphs, spawner });
    assert.deepEqual(runner2.recoverInterrupted(), [started.run.id]);
    assert.equal(reopened.get(started.run.id)?.nodes.n2?.status, 'paused', 'recovery marks the parked node paused');
    assert.ok(runner2.resume(started.run.id).ok);
    await settle();
    assert.equal(reopened.get(started.run.id)?.nodes.n2?.status, 'waiting_human', 'resume brings the question back');
    assert.equal((await runner2.answer(started.run.id, 'n2', '做 B')).ok, true);
    await settle();
    await settle();
    const afterReload = reopened.get(started.run.id)!;
    assert.equal(afterReload.status, 'done', `run ${afterReload.status} ${afterReload.error ?? ''} | ${Object.entries(afterReload.nodes).map(([id, n]) => `${id}:${n.status}${n.error ? `(${n.error})` : ''}`).join(' ')} | calls ${spawner.calls.map((c) => `${c.spec.nodeId}:${c.cancelled() ? 'cancelled' : 'ok'}`).join(',')}`);
    assert.match(spawner.calls[1]!.spec.user, /做 B/, 'the re-run prompt carries the answer');
  });

  test('unansweredHumanRecord: only the LAST record, undecided, on a human layer counts', () => {
    const rec = (layer: number, decision?: EscalationRecord['decision']): EscalationRecord => ({ layer, at: 0, reason: 'r', packet: { runId: 'r', nodeId: 'n', nodeTitle: 't', role: '', task: '', upstream: [], attempted: '', reason: 'r', layer }, ...(decision === undefined ? {} : { decision }) });
    const base: NodeRun = { status: 'paused', steps: 0, escalations: [] };
    assert.equal(unansweredHumanRecord(undefined, DEFAULT_CHAIN), undefined);
    assert.equal(unansweredHumanRecord(base, DEFAULT_CHAIN), undefined, 'no escalation at all');
    const human = DEFAULT_CHAIN.layers.findIndex((layer) => layer.kind === 'human');
    const ai = DEFAULT_CHAIN.layers.findIndex((layer) => layer.kind === 'ai');
    assert.equal(unansweredHumanRecord({ ...base, escalations: [rec(human)] }, DEFAULT_CHAIN)?.layer, human, 'parked on the human layer');
    assert.equal(unansweredHumanRecord({ ...base, escalations: [rec(human, { action: 'answer', answer: 'y' })] }, DEFAULT_CHAIN), undefined, 'already answered');
    assert.equal(unansweredHumanRecord({ ...base, escalations: [rec(ai), rec(human)] }, DEFAULT_CHAIN)?.layer, human, 'earlier AI layers do not matter');
    assert.ok(ai >= 0 && unansweredHumanRecord({ ...base, escalations: [rec(human, { action: 'answer', answer: 'y' }), rec(ai)] }, DEFAULT_CHAIN) === undefined, 'an undecided AI layer is a supervisor cut short, not a human question');
  });

  test('dispose() mid-run parks the run as `paused` (not failed), so recovery can resume it (2026-12-27 reload incident)', async () => {
    const spawner = fakeSpawner(); // children hang until released → a live run at dispose time
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(spawner.calls.length, 1, 'n2 is live');
    h.runner.dispose();
    assert.equal(spawner.calls[0]!.cancelled(), true, 'the child was cancelled');
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'paused', 'NOT failed/UNAVAILABLE');
    assert.equal(run.nodes.n2?.status, 'paused');
    assert.equal(run.nodes.n2?.error, undefined, 'no error text on the node');
    // The new process's runner finds nothing to recover (the old one already parked it) but can resume.
    const h2 = harness(spawner);
    assert.deepEqual(h2.runner.recoverInterrupted(), [], 'already paused by dispose; recovery is a no-op');
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const resumed = await (async () => {
      // Resume on the SAME runner (same store): paused nodes re-run, finished ones are skipped.
      return h.runner.resume(started.run.id);
    })();
    assert.ok(resumed.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
    assert.equal(h.runs.get(started.run.id)?.nodes.n3?.status, 'done');
  });

  test('recoverInterrupted also brings back nodes an OLDER build marked failed with a system reason (UNAVAILABLE/STOPPED/PAUSED); real child errors stay failed', async () => {
    const spawner = fakeSpawner();
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    // Simulate the 2026-12-27 incident: the previous process cut n2 off and marked it failed/UNAVAILABLE,
    // left the run `running`; loadAll then flips the run to paused.
    h.runs.patchNode(started.run.id, 'n2', { status: 'failed', error: 'UNAVAILABLE', endedAt: 5 }, { immediate: true });
    h.runs.patch(started.run.id, { status: 'running' }, { immediate: true });
    const table = (h.runs as unknown as { deps: { table: MemoryTable } }).deps.table;
    const reopened = RunStore.fromTable({ table, close: async () => {}, now: () => 5, setTimer: () => 0, clearTimer: () => undefined });
    const runner2 = new Runner({ runs: reopened, graphs: h.graphs, spawner });
    assert.deepEqual(runner2.recoverInterrupted(), [started.run.id]);
    const n2 = reopened.get(started.run.id)?.nodes.n2;
    assert.equal(n2?.status, 'paused', 'the system-interrupted node is parked, not failed');
    assert.equal(n2?.error, undefined);
    // A node that failed on its own (CHILD_*) is NOT resurrected.
    h.runs.patchNode(started.run.id, 'n2', { status: 'failed', error: 'CHILD_error: bad tool' }, { immediate: true });
    const reopened2 = RunStore.fromTable({ table, close: async () => {}, now: () => 6, setTimer: () => 0, clearTimer: () => undefined });
    const runner3 = new Runner({ runs: reopened2, graphs: h.graphs, spawner });
    assert.deepEqual(runner3.recoverInterrupted(), [], 'a genuine failure stays failed');
    assert.equal(reopened2.get(started.run.id)?.nodes.n2?.status, 'failed');
    // And the recovered one can be resumed on the fresh runner: n2 re-runs, then n3.
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    assert.ok(runner2.resume(started.run.id).ok, 'resume on the runner that recovered it');
    await settle();
    assert.equal(reopened.get(started.run.id)?.status, 'done');
    assert.equal(reopened.get(started.run.id)?.nodes.n3?.status, 'done');
  });

  test('S8-2 worklog: a node records entries through the tool → appended to the run → the next node sees them in its prompt', async () => {
    const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });
    // Children hang until the test resolves them, so the entries are recorded BEFORE n2 settles.
    const spawner = fakeSpawner();
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const n2 = spawner.calls[0]!;
    assert.equal(n2.spec.nodeId, 'n2');
    assert.ok(n2.spec.worklog !== undefined, 'the child spec carries the worklog seat');
    assert.deepEqual(n2.spec.worklog!.soFar, [], 'first node: empty log');
    assert.deepEqual(n2.spec.worklog!.by, { nodeId: 'n2', nodeTitle: 'A' });
    assert.match(n2.spec.user, /# 工作记录/, 'the prompt carries the rules');
    assert.ok(!n2.spec.user.includes('\n- ['), 'no entries yet');
    n2.observers.onWorklog?.({ at: 1, by: 'n2', byTitle: 'A', kind: 'test', summary: 'cargo test — 42 passed', detail: 'FULL OUTPUT' });
    n2.observers.onWorklog?.({ at: 2, by: 'n2', byTitle: 'A', kind: 'branch', summary: 'feat/x @ abc' });
    assert.deepEqual(h.runs.get(started.run.id)?.worklog?.map((e) => e.summary), ['cargo test — 42 passed', 'feat/x @ abc'], 'persisted at once');
    n2.resolve(done('o:n2'));
    await settle();
    const n3 = spawner.calls.find((c) => c.spec.nodeId === 'n3');
    assert.ok(n3 !== undefined, 'n3 started');
    assert.match(n3.spec.user, /- \[test\] A：cargo test — 42 passed/, 'n3 sees n2\'s test');
    assert.match(n3.spec.user, /- \[branch\] A：feat\/x @ abc/);
    assert.ok(!n3.spec.user.includes('FULL OUTPUT'), 'detail stays out of prompts');
    assert.ok(n3.spec.user.indexOf('# 工作记录') > n3.spec.user.indexOf('# 产出要求'), 'the log follows the output requirement');
    n3.resolve(done('o:n3'));
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
  });

  test('@ask audit: a node whose task has @ask gets HUMAN_BYPASSED only if it finished without asking; asking clears it', async () => {
    const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });
    // (1) Never asked → warned.
    const a = fakeSpawner();
    a.auto = (spec) => done(`o:${spec.nodeId}`);
    const ha = harness(a, { supervise: false });
    const base = seedLikeGraph();
    const n2 = base.nodes.find((n) => n.id === 'n2')!;
    assert.ok(n2.op === 'agent');
    const ga = await ha.graphs.save(updateNode(base, 'n2', { args: { ...n2.args, task: `${n2.args.task}\n@ask 是否需要补一个测试用例？` } }));
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' });
    assert.ok(sa.ok);
    await settle();
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n2?.status, 'done');
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n2?.warning, 'HUMAN_BYPASSED');
    assert.match(a.calls[0]!.spec.user, /# 必须先问人的事项\n[^\n]*\n1\. 是否需要补一个测试用例？/, 'the child was given the checklist');
    // (2) Asked (escalate + question), answered, then done → no warning.
    const b = fakeSpawner();
    let asked = false;
    b.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: '需要确认', attempted: '', partial: '', question: '是否需要补一个测试用例？（我倾向要）' } };
      }
      return done(`o:${spec.nodeId}`);
    };
    const hb = harness(b, { supervise: false });
    const gb = await hb.graphs.save(updateNode(base, 'n2', { args: { ...n2.args, task: `${n2.args.task}\n@ask 是否需要补一个测试用例？` } }));
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' });
    assert.ok(sb.ok);
    await settle();
    assert.equal(hb.runs.get(sb.run.id)?.nodes.n2?.status, 'waiting_human');
    assert.ok((await hb.runner.answer(sb.run.id, 'n2', '要')).ok);
    await settle();
    assert.equal(hb.runs.get(sb.run.id)?.nodes.n2?.status, 'done');
    assert.equal(hb.runs.get(sb.run.id)?.nodes.n2?.warning, undefined, 'asked and answered → no bypass warning');
    // (3) A task without @ask never gets the warning even though it asked nothing.
    const c = fakeSpawner();
    c.auto = (spec) => done(`o:${spec.nodeId}`);
    const hc = harness(c);
    const sc = await hc.runner.start('s', (await hc.graphs.save(seedLikeGraph())).id, { n1: 'x' });
    assert.ok(sc.ok);
    await settle();
    assert.equal(hc.runs.get(sc.run.id)?.nodes.n2?.warning, undefined);
  });

  test('S6-3 transient failure: a 5xx/429 error re-runs the node once with a system note; a second failure is final; non-transient errors never retry', async () => {
    const done = (text: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'done', text, reason: '', attempted: '', partial: '', question: '' } });
    // (1) 503 then success
    const a = fakeSpawner();
    let n = 0;
    a.auto = (spec) => spec.nodeId === 'n2' && n++ === 0 ? { stopReason: 'error', text: 'partial work', diagnostic: '503 status code (no body) (SERVER)' } : done(`o:${spec.nodeId}`);
    const ha = harness(a);
    const ga = await ha.graphs.save(seedLikeGraph());
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' });
    assert.ok(sa.ok);
    await settle();
    const runA = ha.runs.get(sa.run.id)!;
    assert.equal(runA.status, 'done', 'the retry succeeded');
    assert.equal(a.calls.length, 3, 'n2 twice, n3 once');
    assert.match(a.calls[1]!.spec.user, /模型服务临时错误中断[\s\S]*503 status code/, 'the retry is told what happened');
    assert.match(a.calls[1]!.spec.user, /从头继续完成原任务/);
    assert.equal(isTransientFailure({ stopReason: 'error', diagnostic: '503 status code (no body) (SERVER)' }), true);
    assert.equal(isTransientFailure({ stopReason: 'error', diagnostic: '429 rate_limit_error' }), true);
    assert.equal(isTransientFailure({ stopReason: 'error', diagnostic: 'UNKNOWN_MODEL: no such model' }), false, 'a config error is not transient');
    assert.equal(isTransientFailure({ stopReason: 'error', diagnostic: 'CHILD_error: bad tool args' }), false);
    assert.equal(isTransientFailure({ stopReason: 'budget', budget: { kind: 'timeout', detail: '', steps: 0, elapsedMs: 0 } }), false, 'budget outcomes are not errors');

    // (2) 503 twice → final
    const b = fakeSpawner();
    b.auto = (spec) => spec.nodeId === 'n2' ? { stopReason: 'error', text: '', diagnostic: '503 (SERVER)' } : done('o');
    const hb = harness(b);
    const gb = await hb.graphs.save(seedLikeGraph());
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' });
    assert.ok(sb.ok);
    await settle();
    assert.equal(hb.runs.get(sb.run.id)?.status, 'failed');
    assert.equal(b.calls.filter((c) => c.spec.nodeId === 'n2').length, 2, 'exactly one retry');
    assert.match(hb.runs.get(sb.run.id)?.nodes.n2?.error ?? '', /^CHILD_error/);
  });

  test('S6-3 recoverInterrupted: runs left running by a previous process (loadAll → paused) get their unsettled nodes paused once', async () => {
    const spawner = fakeSpawner();
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    // Simulate the reload: a fresh store over the same table, `loadAll` flips running → paused, the node stays `running`.
    const table = (h.runs as unknown as { deps: { table: MemoryTable } }).deps.table;
    const reopened = RunStore.fromTable({ table, close: async () => {}, now: () => 5, setTimer: () => 0, clearTimer: () => undefined });
    const stale = reopened.listAll()[0]!;
    assert.equal(stale.status, 'paused', 'loadAll marks the orphaned run paused');
    assert.equal(stale.nodes.n2?.status, 'running', 'but its node record is still stale');
    const runner2 = new Runner({ runs: reopened, graphs: h.graphs, spawner });
    const recovered = runner2.recoverInterrupted();
    assert.deepEqual(recovered, [started.run.id]);
    assert.equal(reopened.get(started.run.id)?.nodes.n2?.status, 'paused');
    assert.deepEqual(runner2.recoverInterrupted(), [], 'idempotent');
    // And the recovered run can be resumed on the new runner.
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    assert.ok(runner2.resume(started.run.id).ok);
    await settle();
    assert.equal(reopened.get(started.run.id)?.status, 'done');
  });

  test('step and tool observers update the node record while the child runs', async () => {
    const spawner = fakeSpawner();
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    spawner.calls[0]!.observers.onStep(1);
    spawner.calls[0]!.observers.onTool('read');
    spawner.calls[0]!.observers.onStep(2);
    const node = h.runs.get(started.run.id)!.nodes.n2!;
    assert.equal(node.steps, 2);
    assert.equal(node.lastTool, 'read');
    spawner.calls[0]!.resolve({ stopReason: 'completed', final: { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' } });
    await settle();
    assert.equal(spawner.calls.length, 2, 'B starts once A is done');
    spawner.calls[1]!.resolve({ stopReason: 'completed', final: { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' } });
    await settle();
    assert.equal(h.runs.get(started.run.id)?.status, 'done');
  });

  test('a spawn failure (parent offline) fails the node without ever recording a child id', async () => {
    const spawner: Spawner = {
      async spawn() {
        throw new SpawnError('PARENT_OFFLINE', 'orchestrating session s has no live agent');
      },
      async decide() {
        throw new SpawnError('PARENT_OFFLINE', 'orchestrating session s has no live agent');
      },
    };
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'failed');
    assert.equal(run.nodes.n2?.status, 'failed');
    assert.match(run.nodes.n2?.error ?? '', /^PARENT_OFFLINE/);
    assert.equal(run.nodes.n2?.childSessionId, undefined);
  });

  test('an input node’s default value is used when the run supplies none', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => ({ stopReason: 'completed', final: { outcome: 'done', text: `o:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const h = harness(spawner);
    let g = seedLikeGraph();
    const input = g.nodes.find((n) => n.id === 'n1')!;
    if (input.op === 'input') g = updateNode(g, 'n1', { args: { ...input.args, value: 'default value' } }, 1);
    const graph = await h.graphs.save(g);
    const started = await h.runner.start('s', graph.id, {});
    assert.ok(started.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n1?.output, 'default value');
  });

  test('S8-4: an errored child fails the node (no more "unsubmitted schema child" special case — a completed turn is the only good end); a real error still fails', async () => {
    const errored = fakeSpawner();
    errored.auto = () => ({ stopReason: 'error', text: 'here is my answer anyway' });
    const h = harness(errored);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'failed');
    assert.equal(run.nodes.n2?.status, 'failed');
    assert.match(run.nodes.n2?.error ?? '', /^CHILD_error/);

    const realError = fakeSpawner();
    realError.auto = () => ({ stopReason: 'error', text: 'partial text', diagnostic: 'provider down' });
    const h2 = harness(realError);
    const g2 = await h2.graphs.save(seedLikeGraph());
    const s2 = await h2.runner.start('s', g2.id, { n1: 'x' });
    assert.ok(s2.ok);
    await settle();
    assert.equal(h2.runs.get(s2.run.id)?.nodes.n2?.status, 'failed');
    assert.equal(h2.runs.get(s2.run.id)?.nodes.n2?.error, 'CHILD_error: provider down');
  });

  test('the terminal frame already carries every node’s final state (watchRun ends on the first non-running frame)', async () => {
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'nope', attempted: '', partial: '', question: '' } });
    // A chain with no human layer: the give_up exhausts it at once.
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' }, { chain: { maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: '' }] } });
    assert.ok(started.ok);
    await settle();
    const frames: Run[] = [];
    const controller = new AbortController();
    for await (const frame of collectFrames(h, started.run.id, controller.signal)) frames.push(frame);
    const last = frames[frames.length - 1]!;
    assert.equal(last.status, 'failed');
    assert.equal(last.nodes.n2?.status, 'failed');
    assert.match(last.nodes.n2?.error ?? '', /^ESCALATE: 冒泡链耗尽/);
    assert.equal(last.nodes.n3?.status, 'skipped', 'downstream nodes are skipped in the terminal frame');
    assert.equal(last.nodes.n4?.status, 'skipped');
  });

  test('AI layer: a guide decision re-runs the node with the supervisor’s guidance and it completes', async () => {
    const spawner = fakeSpawner();
    let asked = false;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'missing input format', attempted: 'tried json', partial: '', question: '' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: spec.nodeId === 'n2' ? 'guided output' : `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'guide', guidance: '输入是 Markdown，按 ## 标题分段解析。' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.equal(run.nodes.n2?.output, 'guided output');
    assert.equal(run.nodes.n2?.escalations.length, 1, 'one escalation, decided by the AI layer');
    assert.deepEqual(run.nodes.n2?.escalations[0]?.decision, { action: 'guide', guidance: '输入是 Markdown，按 ## 标题分段解析。' });
    assert.equal(spawner.decisions.length, 1);
    assert.equal(spawner.calls.length, 3, 'n2 asked, n2 re-ran with the guidance, n3 ran');
    const rerun = spawner.calls[1]!.spec;
    assert.equal(rerun.nodeId, 'n2');
    assert.match(rerun.user, /【上级指导】\n输入是 Markdown/, 'the guidance is handed to the re-run');
    assert.match(rerun.user, /missing input format/, 'so is what went wrong');
    assert.equal(h.runs.isSessionBusy('s'), false);
  });

  test('AI layer: a reassign decision re-runs the node with the new role/task (and model), keeping the old child id in the record', async () => {
    const spawner = fakeSpawner();
    let asked = false;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'cannot write poetry', attempted: '', partial: '', question: '' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: `by ${spec.model || 'inherited'}: ${spec.system.slice(0, 12)}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'reassign', model: 'poet-model', role: 'You are a poet.', task: 'Write a haiku about {{n1}}.' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'done');
    const firstChild = run.nodes.n2?.escalations[0]?.packet?.nodeId;
    void firstChild;
    assert.deepEqual(run.nodes.n2?.escalations[0]?.decision, { action: 'reassign', model: 'poet-model', role: 'You are a poet.', task: 'Write a haiku about {{n1}}.' });
    const rerun = spawner.calls[1]!.spec;
    assert.equal(rerun.model, 'poet-model', 'the model override reaches the spawner');
    assert.equal(rerun.system, 'You are a poet.');
    assert.match(rerun.user, /Write a haiku about x\./, 'the new task is template-resolved against the upstream outputs');
    assert.match(run.nodes.n2?.output ?? '', /^by poet-model/, 'downstream got the reassigned child’s output');
    assert.equal(run.nodes.n3?.status, 'done');
  });

  test('AI layer: a supervisor that fails to start, errors, or answers off-schema is a give_up with the cause; a guide with empty guidance is no decision', async () => {
    const escalate = (spec: ChildSpec) => spec.nodeId === 'n2'
      ? { stopReason: 'completed' as const, final: { outcome: 'escalate' as const, text: '', reason: 'stuck', attempted: '', partial: '', question: '' } }
      : { stopReason: 'completed' as const, final: { outcome: 'done' as const, text: 'o', reason: '', attempted: '', partial: '', question: '' } };
    // (1) off-schema answer
    const a = fakeSpawner();
    a.auto = escalate;
    a.scriptedDecision = () => ({ stopReason: 'completed' });
    const ha = harness(a);
    const ga = await ha.graphs.save(seedLikeGraph());
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' }, { chain: { maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: '' }] } });
    assert.ok(sa.ok);
    await settle();
    assert.equal(ha.runs.get(sa.run.id)?.nodes.n2?.status, 'failed');
    assert.match(ha.runs.get(sa.run.id)?.nodes.n2?.error ?? '', /监督者未给出有效决定/);
    // (2) errored supervisor
    const b = fakeSpawner();
    b.auto = escalate;
    b.scriptedDecision = () => ({ stopReason: 'error', diagnostic: 'provider down' });
    const hb = harness(b);
    const gb = await hb.graphs.save(seedLikeGraph());
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' }, { chain: { maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: '' }] } });
    assert.ok(sb.ok);
    await settle();
    assert.match(hb.runs.get(sb.run.id)?.nodes.n2?.error ?? '', /监督者未完成（error：provider down）/);
    // (3) supervisor cannot start (spawner throws)
    const c = fakeSpawner();
    c.auto = escalate;
    c.decide = async () => { throw new SpawnError('START_FAILED', 'no live root'); };
    const hc = harness(c);
    const gc = await hc.graphs.save(seedLikeGraph());
    const sc = await hc.runner.start('s', gc.id, { n1: 'x' }, { chain: { maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: '' }] } });
    assert.ok(sc.ok);
    await settle();
    assert.match(hc.runs.get(sc.run.id)?.nodes.n2?.error ?? '', /监督者无法启动（START_FAILED: no live root）/);
    // (4) guide with blank guidance is not a decision
    assert.equal(parseDecision({ action: 'guide', guidance: '   ' }), undefined);
    assert.equal(parseDecision('nope'), undefined);
    assert.equal(parseDecision({ action: 'give_up' })?.action, 'give_up');
  });

  test('per-node supervisor config (S5-2): the node’s model beats the chain layer’s, and its notes are appended to the built-in role', async () => {
    const chain = { maxEscalations: 3, layers: [{ kind: 'ai' as const, model: 'chain-model', role: 'chain role' }, { kind: 'human' as const }] };
    const escalate = (spec: ChildSpec): ChildOutcome => spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'stuck', attempted: '', partial: '', question: 'q' } }
      : { stopReason: 'completed', final: { outcome: 'done', text: 'o', reason: '', attempted: '', partial: '', question: '' } };
    const giveUp = () => ({ stopReason: 'completed' as const, decision: { action: 'give_up' as const, reason: 'to the human' } });

    // (1) No node override: the chain layer's model and role are used, no notes block.
    const a = fakeSpawner();
    a.auto = escalate;
    a.scriptedDecision = giveUp;
    const ha = harness(a);
    const ga = await ha.graphs.save(seedLikeGraph());
    const sa = await ha.runner.start('s', ga.id, { n1: 'x' }, { chain });
    assert.ok(sa.ok);
    await settle();
    assert.equal(a.decisions[0]!.model, 'chain-model');
    assert.match(a.decisions[0]!.system, /^你是一名 AI 工作流的监督者/, 'the built-in role always leads');
    assert.match(a.decisions[0]!.system, /# 冒泡链对这个监督者的要求\nchain role/, 'the chain role is layered on top');
    assert.ok(!a.decisions[0]!.system.includes('关于这个节点的注意事项'), 'no notes block when the node has none');

    // (2) The node pins its own supervisor model and writes notes.
    const b = fakeSpawner();
    b.auto = escalate;
    b.scriptedDecision = giveUp;
    const hb = harness(b);
    const base = seedLikeGraph();
    const g2 = updateNode(base, 'n2', { args: { ...base.nodes.find((n) => n.id === 'n2')!.args, supervisor: { enabled: true, model: 'node-sup-model', notes: '涉及需求取舍一律上冒' } } });
    const gb = await hb.graphs.save(g2);
    const sb = await hb.runner.start('s', gb.id, { n1: 'x' }, { chain });
    assert.ok(sb.ok);
    await settle();
    const decided = b.decisions[0]!;
    assert.equal(decided.model, 'node-sup-model', 'the node’s supervisor model wins over the chain layer’s');
    assert.match(decided.system, /^你是一名 AI 工作流的监督者/, 'the built-in role still leads');
    assert.match(decided.system, /# 冒泡链对这个监督者的要求\nchain role/, 'the chain role is still layered on top');
    assert.match(decided.system, /关于这个节点的注意事项[^\n]*\n涉及需求取舍一律上冒/, 'the node notes are appended');
    assert.match(decided.system, /信息不足时选择 give_up/, 'the built-in rule survives — no layer can drop it');
    // The stored graph round-trips the config (fromJSON fills it for graphs saved before it existed).
    const stored = hb.graphs.get(gb.id)!.nodes.find((n) => n.id === 'n2')!;
    assert.deepEqual((stored.op === 'agent' ? stored.args.supervisor : undefined), { enabled: true, model: 'node-sup-model', notes: '涉及需求取舍一律上冒' });
    const storedA = ha.graphs.get(ga.id)!.nodes.find((n) => n.id === 'n2')!;
    assert.deepEqual((storedA.op === 'agent' ? storedA.args.supervisor : undefined), { enabled: true, model: '', notes: '' }, 'the harness turned the supervisor on; no per-node model/notes');
  });

  test('past maxEscalations the node asks the human again instead of failing (2026-01-01: a quota is not a failure)', async () => {
    const spawner = fakeSpawner();
    let n = 0;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && n < 3) {
        n += 1;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: `stuck #${n}`, attempted: '', partial: '', question: `Q${n}` } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'o', reason: '', attempted: '', partial: '', question: '' } };
    };
    // The supervisor guides once. Chain [ai, human], max 2: #1 → layer 0 (guide) → #2 → layer 1 (human,
    // park) → answer → #3 → layer 2 ≥ max → the LAST HUMAN layer again (park), never a failure → answer → done.
    let guides = 0;
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'guide', guidance: `try again ${++guides}` } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' }, { chain: { maxEscalations: 2, layers: [{ kind: 'ai', model: '', role: '' }, { kind: 'human' }] } });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'the second escalation reached the human layer');
    assert.equal(guides, 1, 'one guide before the human layer');
    assert.ok((await h.runner.answer(runId, 'n2', 'go on')).ok);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'past the quota the human is asked again');
    assert.equal(guides, 1, 'no supervisor once past maxEscalations');
    assert.ok((await h.runner.answer(runId, 'n2', 'once more')).ok);
    await settle();
    const run = h.runs.get(runId)!;
    assert.equal(run.status, 'done', 'a quota never fails the node');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.equal(run.nodes.n2?.escalations.length, 3, 'records: ai(0), human(1), human(1) — the layer clamps to the last human');
    assert.deepEqual(run.nodes.n2?.escalations.map((record) => record.layer), [0, 1, 1]);
    assert.equal(run.nodes.n3?.status, 'done');
  });

  test('human layer: an escalation with a question parks the node (after the AI layer gives up); answer() re-runs it with the decision; the node completes', async () => {
    const spawner = fakeSpawner();
    // The first child of n2 asks; the supervisor defers to the human; every re-run of n2 completes.
    let asked = false;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'need confirmation', attempted: 'drafted', partial: 'draft v1', question: '确认这份需求？' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: spec.nodeId === 'n2' ? 'confirmed output' : `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: '需求确认需由人拍板' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    let run = h.runs.get(runId)!;
    assert.equal(run.status, 'running');
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal(run.nodes.n2?.escalations.length, 2, 'AI layer (give_up) then human layer');
    assert.equal(run.nodes.n2?.escalations[1]?.layer, 1, 'the default chain puts the human at layer 1');
    assert.equal(run.nodes.n2?.escalations[1]?.packet?.question, '确认这份需求？');
    assert.deepEqual(run.nodes.n2?.escalations[1]?.packet?.upstream.map((u) => u.nodeId), ['n1']);
    assert.equal(run.nodes.n3?.status, 'pending', 'downstream waits');
    assert.equal(spawner.calls.length, 1, 'no re-run before the answer');

    // Refusals before answering.
    assert.equal((await h.runner.answer(runId, 'n2', '   ')).ok, false, 'blank answer refused');
    const notParked = await h.runner.answer(runId, 'n3', 'x');
    assert.ok(!notParked.ok);
    assert.equal(notParked.code, 'NOT_WAITING', 'a node that is not parked');
    const noRun = await h.runner.answer('r_nope', 'n2', 'x');
    assert.ok(!noRun.ok);
    assert.equal(noRun.code, 'NOT_FOUND');

    // Answer → the node is re-run as a NEW child whose prompt carries the question and the answer.
    const answered = await h.runner.answer(runId, 'n2', '确认，按方案 A。');
    assert.ok(answered.ok);
    await settle();
    run = h.runs.get(runId)!;
    assert.deepEqual(run.nodes.n2?.escalations[1]?.decision, { action: 'answer', answer: '确认，按方案 A。', by: 'human' }, 'S11-4: the record says the human answered');
    assert.equal(run.status, 'done');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.equal(run.nodes.n2?.output, 'confirmed output');
    assert.equal(run.nodes.n3?.status, 'done', 'downstream received the confirmed output');
    assert.equal(spawner.calls.length, 3, 'n2 asked once, n2 re-ran once, n3 ran once');
    const rerun = spawner.calls[1]!.spec;
    assert.equal(rerun.nodeId, 'n2');
    assert.match(rerun.user, /确认这份需求？/, 'the re-run prompt carries the question');
    assert.match(rerun.user, /确认，按方案 A。/, 'the re-run prompt carries the answer');
    assert.match(rerun.user, /draft v1/, 'the re-run prompt carries the partial output');
    assert.match(rerun.user, /不要再问同一个问题/);
    assert.notEqual(rerun.name, spawner.calls[0]!.spec.name, 'a re-run takes a fresh, unique child name');
    assert.match(spawner.calls[2]!.spec.user, /confirmed output/);
    assert.equal(h.runs.isSessionBusy('s'), false);
  });

  /** S11-4 tests: fire only the countdown timers (ms 0), never the budget ones. */
  const fireCountdowns = (h: ReturnType<typeof harness>, ms = 0): void => {
    for (let i = 0; i < h.timers.length;) {
      const timer = h.timers[i]!;
      if (timer.ms === ms) { h.timers.splice(i, 1); timer.fn(); } else i++;
    }
  };

  test('S11-4: a parked question with a recommendation is answered by the countdown; one without waits; a human answer still works', async () => {
    const spawner = fakeSpawner();
    let asked = 0;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && asked === 0) {
        asked++;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'choose', attempted: '', partial: 'p1', question: 'A or B?', recommend: 'Go with A' } };
      }
      if (spec.nodeId === 'n2' && asked === 1) {
        asked++;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'choose again', attempted: '', partial: 'p2', question: 'C or D?', recommend: '' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: spec.nodeId === 'n2' ? 'confirmed' : `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } };
    };
    const chain = { maxEscalations: 4, layers: [{ kind: 'human' as const }, { kind: 'human' as const }, { kind: 'human' as const }, { kind: 'human' as const }], autoAnswerMinutes: 0 };
    const h = harness(spawner, { supervise: false, defaultChain: chain });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    let run = h.runs.get(runId)!;
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal(typeof run.nodes.n2?.escalations[0]?.autoAnswerAt, 'number', 'the countdown is on the record');
    fireCountdowns(h);
    await settle();
    run = h.runs.get(runId)!;
    assert.deepEqual(run.nodes.n2?.escalations[0]?.decision, { action: 'answer', answer: 'Go with A', by: 'timeout' });
    assert.equal('autoAnswerAt' in (run.nodes.n2?.escalations[0] ?? {}), false, 'the spent countdown leaves the record');
    assert.match(spawner.calls[1]!.spec.user, /Go with A/, 'the re-run prompt carries the recommendation as the answer');
    assert.ok((run.worklog ?? []).some((entry) => entry.kind === 'decision' && entry.summary.includes('超时按推荐继续')), 'the worklog says what happened');
    // The second question has no recommendation: no countdown, the human answers.
    assert.equal(run.nodes.n2?.status, 'waiting_human');
    assert.equal('autoAnswerAt' in (run.nodes.n2?.escalations[1] ?? {}), false, 'nothing to auto-answer with');
    fireCountdowns(h);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'still waiting');
    assert.ok((await h.runner.answer(runId, 'n2', 'C')).ok);
    await settle();
    run = h.runs.get(runId)!;
    assert.deepEqual(run.nodes.n2?.escalations[1]?.decision, { action: 'answer', answer: 'C', by: 'human' });
    assert.equal(run.status, 'done');
  });

  test('S11-4: pausing freezes the countdown where it stands, resuming re-arms it, 「再等等」 turns it off for that question', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => (spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'choose', attempted: '', partial: '', question: 'A or B?', recommend: 'Go with A' } }
      : { stopReason: 'completed', final: { outcome: 'done', text: `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const chain = { maxEscalations: 3, layers: [{ kind: 'human' as const }], autoAnswerMinutes: 20 };
    const h = harness(spawner, { supervise: false, defaultChain: chain });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    const first = h.runs.get(runId)!.nodes.n2!.escalations[0]!;
    assert.ok(first.autoAnswerAt !== undefined && first.autoAnswerAt - h.runs.get(runId)!.startedAt < 1_300_000, 'about 20 minutes out');
    assert.equal(h.timers.filter((timer) => timer.ms === 20 * 60_000).length, 1, 'one countdown timer');
    // Pause: the time left goes onto the record, the timer is gone.
    assert.ok(h.runner.pause(runId).ok);
    await settle();
    const paused = h.runs.get(runId)!.nodes.n2!;
    assert.equal(paused.status, 'paused');
    const frozen = paused.escalations[0]!;
    assert.equal('autoAnswerAt' in frozen, false);
    assert.ok((frozen.autoAnswerRemainingMs ?? 0) > 1_100_000, `remaining time kept (${frozen.autoAnswerRemainingMs})`);
     // A timer that still fires (the harness cannot cancel it) must find the node paused and do nothing.
    fireCountdowns(h, 20 * 60_000);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'paused');
    assert.equal(h.runs.get(runId)?.nodes.n2?.escalations[0]?.decision, undefined, 'a late timer never answers a paused node');
    // Resume: re-parked on the same question, countdown re-armed from the time left.
    assert.ok(h.runner.resume(runId).ok);
    await settle();
    const resumed = h.runs.get(runId)!.nodes.n2!;
    assert.equal(resumed.status, 'waiting_human');
    assert.equal(typeof resumed.escalations[0]?.autoAnswerAt, 'number', 'countdown back on the record');
    assert.equal('autoAnswerRemainingMs' in (resumed.escalations[0] ?? {}), false);
    assert.equal(h.timers.filter((timer) => timer.ms > 1_100_000 && timer.ms <= 20 * 60_000).length, 1, 'one live countdown again, from the time left');
    // 「再等等」: this question never auto-answers.
    assert.ok(h.runner.keepWaiting(runId, 'n2').ok);
    const notParked = h.runner.keepWaiting(runId, 'n3');
    assert.ok(!notParked.ok && notParked.code === 'NOT_WAITING');
    const kept = h.runs.get(runId)!.nodes.n2!.escalations[0]!;
    assert.equal(kept.autoAnswerOff, true);
    assert.equal('autoAnswerAt' in kept, false);
    fireCountdowns(h);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human');
    assert.equal(h.runs.get(runId)?.nodes.n2?.escalations[0]?.decision, undefined, 'nothing was sent on its behalf');
  });

  test('S11-5: a run started with a context block carries it into every agent prompt and keeps it across a pause / resume', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => doneOutcome(`out:${spec.nodeId}`);
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const block = '# 批量上下文\n这是需求队列「g」的第 2 条。';
    const started = await h.runner.start('s', graph.id, { n1: 'x' }, { context: block });
    assert.ok(started.ok);
    assert.equal(h.runs.get(started.run.id)?.context, block, 'frozen on the run');
    await settle();
    assert.equal(spawner.calls.length, 2);
    for (const call of spawner.calls) {
      const at = call.spec.user.indexOf(block);
      assert.ok(at > 0, 'every agent node sees the block');
      assert.ok(at > call.spec.user.indexOf('# 你在这条流程里的位置') && at < call.spec.user.indexOf('# 产出要求'), 'between the position and the output requirement');
    }
    // A pause cuts the child; the resume re-runs the node with the same block, read from the record.
    const spawner2 = fakeSpawner();
    spawner2.auto = (spec) => (spec.nodeId === 'n3' ? doneOutcome('out:n3') : new Promise<ChildOutcome>(() => undefined));
    const h2 = harness(spawner2, { supervise: false });
    const second = await h2.runner.start('s', (await h2.graphs.save(seedLikeGraph())).id, { n1: 'x' }, { context: block });
    assert.ok(second.ok);
    await settle();
    assert.ok(h2.runner.pause(second.run.id).ok);
    assert.ok(h2.runner.resume(second.run.id).ok);
    await settle();
    spawner2.calls[1]!.resolve(doneOutcome('out:n2'));
    await settle();
    assert.ok(spawner2.calls[1]!.spec.user.includes(block), 'the re-run after resume still has it');
    assert.equal(h2.runs.get(second.run.id)?.status, 'done');
    // A hand-started run has no block at all.
    const plain = await h2.runner.start('s', second.run.graphId, { n1: 'x' });
    assert.ok(plain.ok);
    await settle();
    assert.equal('context' in (h2.runs.get(plain.run.id) ?? {}), false);
    assert.ok(!spawner2.calls[3]!.spec.user.includes('# 批量上下文'));
  });

  test('S11-4: a node spends at most AUTO_ANSWER_CAP auto-answers per run, then waits for the human', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => (spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'again', attempted: '', partial: '', question: 'A or B?', recommend: 'Go with A' } }
      : { stopReason: 'completed', final: { outcome: 'done', text: `out:${spec.nodeId}`, reason: '', attempted: '', partial: '', question: '' } });
    const chain = { maxEscalations: 6, layers: Array.from({ length: 6 }, () => ({ kind: 'human' as const })), autoAnswerMinutes: 0 };
    const h = harness(spawner, { supervise: false, defaultChain: chain });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    for (let round = 0; round < 3; round++) {
      fireCountdowns(h);
      await settle();
    }
    const node = h.runs.get(runId)!.nodes.n2!;
    assert.equal(node.status, 'waiting_human');
    assert.equal(node.escalations.length, 4, 'asked, auto-answered ×3, asked a fourth time');
    assert.equal(node.escalations.filter((record) => record.decision?.action === 'answer' && record.decision.by === 'timeout').length, 3);
    assert.equal('autoAnswerAt' in node.escalations[3]!, false, 'the fourth question gets no countdown');
    fireCountdowns(h);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'the cap holds');
  });

  test('human layer: a re-run that asks again parks again, layer after layer, and stays with the human past the last one', async () => {
    const spawner = fakeSpawner();
    let escalations = 0;
    spawner.auto = (spec) => {
      if (spec.nodeId === 'n2' && escalations < 4) {
        escalations += 1;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'again', attempted: '', partial: '', question: `再确认一次？#${escalations}` } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' } };
    };
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'needs a human' } });
    // Chain [ai, human, human, human] with maxEscalations 4. The layer index is the escalation count:
    // #1 records ai(0)+human(1) → #2 starts at 2 → human(2) → #3 at 3 → human(3) → #4 at 4 → past the
    // last layer: human(3) again, never a failure (2026-01-01).
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' }, { chain: { maxEscalations: 4, layers: [{ kind: 'ai', model: '', role: '' }, { kind: 'human' }, { kind: 'human' }, { kind: 'human' }] } });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human');
    assert.ok((await h.runner.answer(runId, 'n2', 'a1')).ok);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'parked again at the next human layer');
    assert.equal(h.runs.get(runId)?.nodes.n2?.escalations.length, 3, 'ai(0)+human(1), then human(2)');
    assert.ok((await h.runner.answer(runId, 'n2', 'a2')).ok);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human');
    assert.ok((await h.runner.answer(runId, 'n2', 'a3')).ok);
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n2?.status, 'waiting_human', 'past the last layer the human is asked again');
    assert.equal(h.runs.get(runId)?.nodes.n2?.escalations.length, 5, '…at the last human layer (3) again');
    assert.ok((await h.runner.answer(runId, 'n2', 'a4')).ok);
    await settle();
    const run = h.runs.get(runId)!;
    assert.equal(run.status, 'done', 'a quota never fails the node');
    assert.equal(run.nodes.n2?.status, 'done');
    assert.deepEqual(run.nodes.n2?.escalations.map((record) => record.layer), [0, 1, 2, 3, 3]);
    assert.equal(run.nodes.n3?.status, 'done');
    assert.equal(escalations, 4);
  });

  test('S11-7: retryFailed continues a failed run from the failed node — finished nodes keep their outputs, the skipped output node runs, the failed node gets a fresh escalation budget and is told its earlier rounds', async () => {
    const spawner = fakeSpawner();
    const ask = (question: string, partial: string): ChildOutcome => ({ stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'need a decision', attempted: '', partial, question, recommend: 'my recommendation' } });
    let n3Calls = 0;
    spawner.auto = (spec) => {
      if (spec.nodeId !== 'n3') return doneOutcome(`out:${spec.nodeId}`);
      n3Calls += 1;
      if (n3Calls === 1) return ask('Q1：先做哪一个？', 'draft v1');
      if (n3Calls === 2) return { stopReason: 'error', diagnostic: 'boom', text: '' };
      if (n3Calls === 3) return ask('Q2：乙怎么办？', '');
      return doneOutcome('out:n3');
    };
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    assert.equal(h.runs.get(runId)?.nodes.n3?.status, 'waiting_human');
    assert.ok((await h.runner.answer(runId, 'n3', 'A1：先做甲')).ok);
    await settle();
    const failed = h.runs.get(runId)!;
    assert.equal(failed.status, 'failed', 'the second attempt blew up after the answered round');
    assert.equal(failed.nodes.n3?.escalations.length, 1);
    assert.equal(failed.nodes.n4?.status, 'skipped');
    const callsBefore = spawner.calls.length;
    const retried = h.runner.retryFailed(runId);
    assert.ok(retried.ok);
    assert.equal(retried.run.status, 'running');
    await settle();
    assert.equal(h.runs.get(runId)?.nodes.n3?.status, 'waiting_human', 'the re-run asks its new question and parks on a FRESH budget');
    assert.equal(h.runs.get(runId)?.nodes.n3?.escalations.length, 1);
    assert.equal(h.runs.get(runId)?.nodes.n3?.escalations[0]?.layer, failed.nodes.n3?.escalations[0]?.layer, 'the budget restarts at the chain\'s first human layer, like the very first round');
    const rerun = spawner.calls[callsBefore]!.spec.user;
    assert.ok(rerun.includes('第 1 轮：Q1：先做哪一个？') && rerun.includes('第 1 轮答复：A1：先做甲'), 'the re-run is told every earlier round of question + answer');
    assert.ok(!spawner.calls.slice(callsBefore).some((call) => call.spec.nodeId === 'n2'), 'finished nodes are not re-run');
    assert.ok((await h.runner.answer(runId, 'n3', 'A2：乙不做')).ok);
    await settle();
    const doneRun = h.runs.get(runId)!;
    assert.equal(doneRun.status, 'done');
    assert.equal(doneRun.nodes.n1?.output, 'x');
    assert.equal(doneRun.nodes.n2?.output, 'out:n2', 'finished nodes keep their outputs');
    assert.equal(doneRun.nodes.n3?.output, 'out:n3');
    assert.equal(doneRun.nodes.n4?.status, 'done', 'the skipped output node ran');
    assert.equal(doneRun.nodes.n3?.escalations.length, 1, 'the record is the new round only');
    assert.equal(n3Calls, 4);
    assert.equal(h.runner.retryFailed(runId).ok, false, 'a done run cannot be continued');
  });

  test('S11-7: retryFailed refuses a run that is not failed and re-runs a failed node without rounds as a plain fresh attempt (repeatable)', async () => {
    const spawner = fakeSpawner();
    spawner.auto = (spec) => (spec.nodeId === 'n3' ? { stopReason: 'error', diagnostic: 'boom', text: 'partial text' } : doneOutcome(`out:${spec.nodeId}`));
    const h = harness(spawner, { supervise: false });
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const runId = started.run.id;
    assert.equal(h.runs.get(runId)?.status, 'failed');
    // A running run is refused with NOT_FAILED (the control is for failed runs only).
    const spawner2 = fakeSpawner();
    spawner2.auto = (spec) => (spec.nodeId === 'n3' ? new Promise<ChildOutcome>(() => undefined) : doneOutcome(`out:${spec.nodeId}`));
    const h2 = harness(spawner2, { supervise: false });
    const other = await h2.runner.start('s', (await h2.graphs.save(seedLikeGraph())).id, { n1: 'y' });
    assert.ok(other.ok);
    await settle();
    const refused = h2.runner.retryFailed(other.run.id);
    assert.ok(!refused.ok);
    assert.equal(refused.code, 'NOT_FAILED');
    // No rounds on the record → the re-run carries no continuation block; a second failure is retryable again.
    const callsBefore = spawner.calls.length;
    assert.ok(h.runner.retryFailed(runId).ok);
    assert.equal(spawner.calls.length, callsBefore, 'the spawner is called only after a settle');
    await settle();
    assert.equal(spawner.calls.length, callsBefore + 1, 'only n3 (n4 is an output node: no child)');
    assert.ok(!spawner.calls[callsBefore]!.spec.user.includes('# 上一轮请示与人的答复'), 'a plain fresh attempt');
    assert.equal(h.runs.get(runId)?.status, 'failed', 'n3 fails again the same way');
    assert.equal(h.runs.get(runId)?.nodes.n4?.status, 'skipped');
    assert.ok(h.runner.retryFailed(runId).ok, 'repeatable');
    await settle();
    assert.equal(h.runs.get(runId)?.status, 'failed');
  });

  test('human layer: stop() while parked marks the node stopped; a re-run that cannot start fails the node', async () => {
    // stop while parked
    const spawner = fakeSpawner();
    spawner.auto = () => ({ stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'r', attempted: '', partial: '', question: 'q' } });
    spawner.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'for the human' } });
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    assert.equal(h.runs.get(started.run.id)?.nodes.n2?.status, 'waiting_human');
    assert.ok(h.runner.stop(started.run.id).ok);
    await settle();
    const stopped = h.runs.get(started.run.id)!;
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.nodes.n2?.status, 'failed');
    assert.equal(stopped.nodes.n2?.error, 'STOPPED');
    const late = await h.runner.answer(started.run.id, 'n2', 'late');
    assert.ok(!late.ok);
    assert.equal(late.code, 'NOT_WAITING');

    // the re-run cannot be spawned
    const broken = fakeSpawner();
    let asked = false;
    broken.auto = (spec) => {
      if (spec.nodeId === 'n2' && !asked) {
        asked = true;
        return { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'r', attempted: '', partial: '', question: 'q' } };
      }
      return { stopReason: 'completed', final: { outcome: 'done', text: 'ok', reason: '', attempted: '', partial: '', question: '' } };
    };
    broken.scriptedDecision = () => ({ stopReason: 'completed', decision: { action: 'give_up', reason: 'human' } });
    const inner = broken.spawn.bind(broken);
    let spawns = 0;
    broken.spawn = async (spec, observers) => {
      spawns += 1;
      if (spawns === 2) throw new SpawnError('START_FAILED', 'model route gone');
      return inner(spec, observers);
    };
    const h3 = harness(broken);
    const g3 = await h3.graphs.save(seedLikeGraph());
    const s3 = await h3.runner.start('s', g3.id, { n1: 'x' });
    assert.ok(s3.ok);
    await settle();
    assert.equal(h3.runs.get(s3.run.id)?.nodes.n2?.status, 'waiting_human');
    assert.ok((await h3.runner.answer(s3.run.id, 'n2', 'yes')).ok);
    await settle();
    assert.equal(h3.runs.get(s3.run.id)?.nodes.n2?.status, 'failed');
    assert.match(h3.runs.get(s3.run.id)?.nodes.n2?.error ?? '', /^START_FAILED: model route gone/);
  });
  test('escalation packets are bounded: long upstream/partial text is truncated head+tail', async () => {
    const spawner = fakeSpawner();
    const long = 'a'.repeat(5000);
    spawner.auto = (spec) => spec.nodeId === 'n2'
      ? { stopReason: 'completed', final: { outcome: 'done', text: long, reason: '', attempted: '', partial: '', question: '' } }
      : { stopReason: 'completed', final: { outcome: 'escalate', text: '', reason: 'r', attempted: '', partial: long, question: 'q' } };
    const h = harness(spawner);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const packet = h.runs.get(started.run.id)?.nodes.n3?.escalations[0]?.packet;
    assert.ok(packet);
    assert.ok(packet.upstream[0]!.output.length < 5000);
    assert.match(packet.upstream[0]!.output, /已截断/);
    assert.ok((packet.partialOutput ?? '').length < 5000);
    assert.equal(truncate('short'), 'short');
  });

  test('stop() while a child is still starting cancels it the moment it appears', async () => {
    const spawner = fakeSpawner();
    // The spawn itself hangs until the test releases it (the "stop during spawn" window).
    let releaseSpawn!: () => void;
    const gate = new Promise<void>((resolve) => { releaseSpawn = resolve; });
    const slow: Spawner = {
      async spawn(spec, observers) {
        await gate;
        return spawner.spawn(spec, observers);
      },
      decide: (spec) => spawner.decide(spec),
    };
    const h = harness(slow);
    const graph = await h.graphs.save(seedLikeGraph());
    const started = await h.runner.start('s', graph.id, { n1: 'x' });
    assert.ok(started.ok);
    await settle();
    const stopped = h.runner.stop(started.run.id);
    assert.ok(stopped.ok);
    releaseSpawn();
    await settle();
    assert.equal(spawner.calls.length, 1);
    assert.equal(spawner.calls[0]?.cancelled(), true, 'the late child is cancelled, not left running');
    const run = h.runs.get(started.run.id)!;
    assert.equal(run.status, 'stopped');
    assert.equal(run.nodes.n2?.status, 'failed');
    assert.equal(run.nodes.n2?.error, 'STOPPED');
    assert.equal(run.nodes.n3?.status, 'skipped');
  });

  test('childName and nodePrompt follow the Host’s naming and prompt rules', () => {
    assert.equal(childName('n12', 'ab'), 'node-n12-ab');
    assert.equal(childName('My Node!', 'ab'), 'node-my-node-ab');
    assert.equal(childName('n1', 'ab', new Set(['node-n1-ab'])), 'node-n1-ab-2');
    assert.equal(childName('x'.repeat(40), 'zzzz').length <= 32, true);
    assert.match(childName('n1', 'zzzz'), /^[a-z][a-z0-9-]{0,31}$/);
    const graph = seedLikeGraph();
    const agentB = graph.nodes.find((n) => n.id === 'n3')!;
    if (agentB.op !== 'agent') throw new Error('n3 must be an agent');
    const prompt = nodePrompt(graph, agentB, { n2: 'A OUTPUT' });
    assert.equal(prompt.system, 'role B');
    assert.match(prompt.user, /B task A OUTPUT/);
    assert.match(prompt.user, /# 上游输入\n## A\nA OUTPUT/);
    assert.match(prompt.user, /# 产出要求/);
  });
});

/** A fake child agent context: records listeners and sections, runs effect disposers. */
function fakeAgent(id: string): { agent: AgentLike; ctx: AgentCtxLike; listeners: Map<string, (...args: unknown[]) => unknown>; sections: unknown[]; cancels: unknown[]; dispose: () => void } {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const sections: unknown[] = [];
  const cancels: unknown[] = [];
  const effectDisposers: Array<() => void> = [];
  const ctx: AgentCtxLike = {
    effect: (setup) => {
      const dispose = setup();
      effectDisposers.push(() => void dispose());
      return dispose;
    },
    on: (name, listener) => {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
    systemPrompt: {
      section: (section) => {
        sections.push(section);
        return () => sections.splice(sections.indexOf(section), 1);
      },
    },
  };
  const agent: AgentLike = {
    id,
    ctx,
    options: { provider: 'glmxx', model: 'glm-5.4' },
    cancel: (cause) => {
      cancels.push(cause);
    },
  };
  return { agent, ctx, listeners, sections, cancels, dispose: () => { for (const d of effectDisposers.splice(0)) d(); } };
}

describe('DshSpawner + child observers', () => {
  /** `ctx.subagents` double: announces the reserved child id like `agent/created` would (before start resolves). */
  function subagentsDouble(makeAgent: (childId: string) => AgentLike, result: Promise<SubagentResultLike>) {
    const calls: unknown[] = [];
    const messages: { target: string; text: string }[] = [];
    const ref: { spawner?: DshSpawner; agents: Record<string, ReturnType<typeof fakeAgent>> } = { agents: {} };
    let lastSignal: AbortSignal | undefined;
    let disposed = 0;
    const subagents = {
      async startActivation(spec: unknown) {
        calls.push(spec);
        const s = spec as { childId: string; signal: AbortSignal };
        lastSignal = s.signal;
        const agent = makeAgent(s.childId);
        ref.agents[agent.id] = fakeAgent(s.childId);
        ref.spawner?.onAgentCreated(ref.agents[agent.id]!.agent);
        return { childId: s.childId, name: 'node-n2', result, dispose: async () => { disposed += 1; } } as SubagentActivationLike;
      },
      interrupt: () => undefined,
      // The manager resumes a continuable child with a NEW agent for the same id (F65): announce it.
      async sendMessage(_sender: AgentLike, targetId: string, content: { type: string; text?: string }[]) {
        messages.push({ target: targetId, text: content.map((b) => b.text ?? '').join('') });
        ref.agents[targetId] = fakeAgent(targetId);
        ref.spawner?.onAgentCreated(ref.agents[targetId]!.agent);
        return 'm1';
      },
    };
    return { calls, subagents, ref, messages, aborted: () => lastSignal?.aborted ?? false, disposedCount: () => disposed };
  }

  const SPEC = { sessionId: 's', nodeId: 'n2', title: 'A', name: 'node-n2', system: 'role A', user: 'do it', model: 'm', maxTokens: 400, preset: 'standard', maxSteps: 3 };
  const NOOP = { onStep: () => undefined, onTool: () => undefined, onError: () => undefined, onStructured: () => undefined, onBudget: () => undefined };

  test('a reserved child id gets observers installed on agent/created; the outcome parses the final text; cancel aborts and disposes', async () => {
    let settle!: (value: SubagentResultLike) => void;
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>((resolve) => { settle = resolve; }));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => fakeAgent('session-parent').agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    assert.equal(spawner.onAgentCreated(fakeAgent('session-other').agent), false, 'unknown agents are ignored');
    const steps: number[] = [];
    const tools: string[] = [];
    const errors: string[] = [];
    const budgets: [string, string][] = [];
    const handle = await spawner.spawn(SPEC, { onStep: (n) => steps.push(n), onTool: (t) => tools.push(t), onError: (e) => errors.push(e), onStructured: () => undefined, onBudget: (k, d) => budgets.push([k, d]) });
    const fake = double.ref.agents[handle.childId]!;
    assert.ok(fake, 'the child agent was announced with the reserved id');
    assert.equal(spawner.observed, 1);
    const spec = double.calls[0] as { provider: string; childId: string; delivery: string; agentOptions: unknown; agentPreset: string; outputSchema: unknown; prompt: unknown };
    assert.equal(spec.provider, 'spawn');
    assert.equal(spec.delivery, 'caller');
    assert.equal(spec.childId, handle.childId);
    assert.deepEqual(spec.agentOptions, { provider: 'glmxx', model: 'm', maxTokens: 400 }, 'model id resolved to provider+model');
    assert.equal(spec.agentPreset, 'standard');
    assert.equal(spec.outputSchema, undefined, 'S8-4: no outputSchema any more — the final text is the result');
    assert.deepEqual(spec.prompt, [{ type: 'text', text: 'do it' }]);

    // role section without interpolation
    const section = fake.sections[0] as { name: string; text: string; interpolate: boolean };
    assert.equal(section.name, 'ai-node:role');
    assert.equal(section.text, 'role A');
    assert.equal(section.interpolate, false);

    // pre-step waterfall: counts, reports, passes the decision through, cancels past the budget
    const preStep = fake.listeners.get('agent/pre-step')!;
    const decision = { kind: 'enter', messages: [] };
    assert.equal(await preStep({}, () => Promise.resolve(decision)), decision, 'must return next()');
    assert.equal(await preStep({}, () => Promise.resolve(decision)), decision);
    assert.deepEqual(steps, [1, 2]);
    await preStep({}, () => Promise.resolve(decision)); // 3 = budget
    await preStep({}, () => Promise.resolve(decision)); // 4 > budget → cancel once
    await preStep({}, () => Promise.resolve(decision)); // 5 → still one cancel
    assert.deepEqual(steps, [1, 2, 3, 4, 5]);
    assert.equal(fake.cancels.length, 1);
    assert.equal((fake.cancels[0] as { kind: string }).kind, 'hook');
    assert.deepEqual(budgets, [['steps', '步数达到上限 3']], 'the runner is told why');

    const toolResult = fake.listeners.get('tools/result')!;
    toolResult({ name: 'read' });
    toolResult(undefined);
    // The repeat guard never fires once a budget already cut this child off.
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    assert.equal(fake.cancels.length, 1, 'no second cancel');
    assert.deepEqual(tools, ['read', 'read', 'read', 'read']);

    // agent/error (an LlmError-like payload) is captured as the diagnostic the local provider omits
    const agentError = fake.listeners.get('agent/error')!;
    agentError({ turn: 1, step: 1, error: { failure: { message: 'pi-ai provider has no configured model', code: 'UNKNOWN_MODEL' } } });
    assert.deepEqual(errors, ['pi-ai provider has no configured model (UNKNOWN_MODEL)']);
    agentError({ turn: 1, step: 2, error: new Error('second failure') });
    assert.equal(errors[1], 'second failure');
    assert.equal(describeAgentError('plain'), 'plain');
    assert.equal(describeAgentError({ code: 'X' }), 'X');
    // The settled result carries the error text as its diagnostic when DSH gives none
    settle({ output: [], stopReason: 'error' });
    const errored = await handle.result;
    assert.equal(errored.stopReason, 'budget', 'the budget cancellation wins over the raw stop reason');
    assert.equal(errored.diagnostic, 'pi-ai provider has no configured model (UNKNOWN_MODEL); second failure');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(double.disposedCount(), 1, 'the activation is released after settlement');

    assert.equal(spawner.onAgentDisposed(fake.agent), true);
    assert.equal(spawner.observed, 0);
    fake.dispose();
    assert.equal(fake.listeners.size, 0, 'agent.ctx.effect disposal unwinds the listeners');
    assert.equal(fake.sections.length, 0);
  });

  test('maxSteps 0 = no step limit: the pre-step counter keeps counting and reporting but never cancels (2026-01-02)', async () => {
    const parent = fakeAgent('session-parent');
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>(() => undefined));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    const budgets: [string, string][] = [];
    const steps: number[] = [];
    const handle = await spawner.spawn({ ...SPEC, maxSteps: 0 }, { onStep: (count) => steps.push(count), onTool: () => undefined, onError: () => undefined, onStructured: () => undefined, onBudget: (kind, detail) => budgets.push([kind, detail]) });
    const fake = double.ref.agents[handle.childId]!;
    const preStep = fake.listeners.get('agent/pre-step')!;
    const decision = { kind: 'enter', messages: [] };
    for (let i = 0; i < 50; i++) await preStep({}, () => Promise.resolve(decision));
    assert.equal(steps.length, 50, 'every step is still counted and reported');
    assert.equal(steps[49], 50);
    assert.equal(fake.cancels.length, 0, 'no cancel without a limit');
    assert.deepEqual(budgets, []);
  });

  test('repeat guard: three identical tool calls in a row cancel the child; a different tool or different arguments resets the count', async () => {
    const parent = fakeAgent('session-parent');
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>(() => undefined));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    const budgets: [string, string][] = [];
    const handle = await spawner.spawn({ ...SPEC, maxSteps: 40 }, { onStep: () => undefined, onTool: () => undefined, onError: () => undefined, onStructured: () => undefined, onBudget: (k, d) => budgets.push([k, d]) });
    const fake = double.ref.agents[handle.childId]!;
    const toolResult = fake.listeners.get('tools/result')!;
    // Different arguments each time: a loop that is making progress is not a repeat.
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'b' } });
    toolResult({ name: 'read', arguments: { path: 'c' } });
    // A different tool in between resets the run.
    toolResult({ name: 'grep', arguments: { q: 'x' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'grep', arguments: { q: 'x' } });
    assert.equal(fake.cancels.length, 0, 'no three-in-a-row yet');
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    toolResult({ name: 'read', arguments: { path: 'a' } });
    assert.equal(fake.cancels.length, 1, 'three identical calls cancel once');
    assert.deepEqual(budgets, [['repeat', '重复调用 read 3 次（参数相同）']]);
    assert.equal((fake.cancels[0] as { kind: string }).kind, 'hook');
    toolResult({ name: 'read', arguments: { path: 'a' } });
    assert.equal(fake.cancels.length, 1, 'no second cancel');
  });

  test('cancel aborts the start signal and disposes; a rejecting activation.result becomes an error outcome; spawn failures wrap', async () => {
    const parent = fakeAgent('session-parent');
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>(() => undefined));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => undefined }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    await assert.rejects(spawner.spawn(SPEC, NOOP), (error: unknown) => error instanceof SpawnError && error.code === 'PARENT_OFFLINE');

    const spawner2 = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner2;
    const handle = await spawner2.spawn(SPEC, NOOP);
    assert.equal(spawner2.observed, 1, 'announced during startActivation');
    handle.cancel();
    assert.equal(double.aborted(), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(double.disposedCount() >= 1);

    const rejecting = new DshSpawner({
      subagents: { ...double.subagents, startActivation: async () => ({ childId: 'session-r', name: 'node-n1', result: Promise.reject(new Error('infra')), dispose: async () => undefined }) as unknown as SubagentActivationLike },
      agents: { get: () => parent.agent },
      resolveModel: async (id) => ({ provider: 'glmxx', model: id }),
    });
    const h3 = await rejecting.spawn(SPEC, NOOP);
    const outcome = await h3.result;
    assert.equal(outcome.stopReason, 'error');
    assert.equal(outcome.diagnostic, 'infra');

    const failing = new DshSpawner({ subagents: { ...double.subagents, startActivation: async () => { throw new Error('UNAUTHORIZED'); } }, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    await assert.rejects(spawner.spawn(SPEC, NOOP), SpawnError);
    await assert.rejects(
      failing.spawn(SPEC, NOOP),
      (error: unknown) => error instanceof SpawnError && error.code === 'START_FAILED',
    );
  });

  test('a node-level model id is resolved to provider+model through the registry; an unknown id fails with UNKNOWN_MODEL', async () => {
    const parent = fakeAgent('session-parent');
    const seen: { agentOptions?: { provider?: string; model?: string; maxTokens?: number } }[] = [];
    const llm = {
      listProviders: () => [{ id: 'glmxx', name: 'GLM' }, { id: 'longcat', name: 'LongCat' }],
      listModels: async (providerId: string) => (providerId === 'glmxx' ? [{ id: 'glm-5.4', name: 'glm-5.4' }] : [{ id: 'LongCat-2.6-Flash-Preview', name: 'LongCat' }]),
    };
    // Existing spawner tests pass a bare `model`; give them a registry that knows it.
    const resolver = makeLlmModelResolver(llm);
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>(() => undefined));
    double.subagents.startActivation = async (spec) => {
      seen.push(spec as { agentOptions?: { provider?: string; model?: string } });
      const s = spec as { childId: string };
      double.ref.spawner?.onAgentCreated((double.ref.agents[s.childId] ??= fakeAgent(s.childId)).agent);
      return { childId: s.childId, name: 'node-n1', result: new Promise<SubagentResultLike>(() => undefined), dispose: async () => undefined } as SubagentActivationLike;
    };
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: makeLlmModelResolver(llm) });
    double.ref.spawner = spawner;
    await spawner.spawn({ ...SPEC, model: 'LongCat-2.6-Flash-Preview' }, NOOP);
    assert.deepEqual(seen[0]?.agentOptions, { provider: 'longcat', model: 'LongCat-2.6-Flash-Preview', maxTokens: 400 }, 'the model is looked up under ITS provider, not the parent’s');
    await spawner.spawn({ ...SPEC, model: 'glm-5.4', maxTokens: 0 }, NOOP);
    assert.deepEqual(seen[1]?.agentOptions, { provider: 'glmxx', model: 'glm-5.4' }, 'an id offered by several providers prefers the parent’s provider');
    await spawner.spawn({ ...SPEC, model: '', maxTokens: 0 }, NOOP);
    assert.equal(seen[2]?.agentOptions, undefined, 'no model → inherit the session route entirely');
    await assert.rejects(
      spawner.spawn({ ...SPEC, model: 'no-such-model', maxTokens: 0 }, NOOP),
      (error: unknown) => error instanceof SpawnError && error.code === 'UNKNOWN_MODEL',
    );
    // Without a registry (no ctx.llm) a node-level model is refused rather than mis-routed.
    const bare = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent } });
    double.ref.spawner = bare;
    await assert.rejects(bare.spawn({ ...SPEC, model: 'LongCat-2.6-Flash-Preview', maxTokens: 0 }, NOOP), (error: unknown) => error instanceof SpawnError && error.code === 'UNKNOWN_MODEL');
  });

  test('disposeAll unwinds every child the spawner still observes (plugin unload)', async () => {
    const parent = fakeAgent('session-parent');
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>(() => undefined));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    const handle = await spawner.spawn(SPEC, NOOP);
    assert.equal(spawner.observed, 1);
    spawner.disposeAll();
    assert.equal(spawner.observed, 0);
    assert.equal(double.ref.agents[handle.childId]?.listeners.size, 0);
  });

  test('S8-4 final-text protocol through the real DshSpawner mapping: an ESCALATE block → escalate, plain text → done, non-completed → no final; a DECISION block → a decision', async () => {
    const parent = fakeAgent('session-parent');
    const mk = (): { spawner: DshSpawner; settle: (value: SubagentResultLike) => void } => {
      let settle!: (value: SubagentResultLike) => void;
      const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>((resolve) => { settle = resolve; }));
      const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
      double.ref.spawner = spawner;
      return { spawner, settle };
    };
    // (1) The child ends its turn with a trailing ESCALATE block — the only way to escalate since DSH v0.3.0-rc.4.
    const a = mk();
    const handleA = await a.spawner.spawn(SPEC, NOOP);
    const withBlock = ['已建分支 feat/x，未改代码。', '', '<<<ESCALATE', JSON.stringify({ question: '是否补测试用例？A/B', attempted: '复核了 HEAD', reason: '@ask 要求先确认' }), 'ESCALATE>>>'].join('\n');
    a.settle({ output: [{ type: 'text', text: withBlock }], stopReason: 'completed' });
    const escalated = await handleA.result;
    assert.equal(escalated.stopReason, 'completed');
    assert.equal(escalated.final?.outcome, 'escalate');
    assert.equal(escalated.final?.question, '是否补测试用例？A/B');
    assert.equal(escalated.final?.attempted, '复核了 HEAD');
    assert.equal(escalated.final?.text, '已建分支 feat/x，未改代码。', 'the block is stripped from the output text');
    assert.equal(escalated.text, withBlock, 'the raw final text is kept for the transcript');
    // (2) Plain final text is simply the output.
    const b = mk();
    const handleB = await b.spawner.spawn(SPEC, NOOP);
    b.settle({ output: [{ type: 'text', text: 'plain answer' }], stopReason: 'completed' });
    const done = await handleB.result;
    assert.deepEqual(done.final, { outcome: 'done', text: 'plain answer', reason: '', attempted: '', partial: '', question: '' });
    // (3) A turn that did not complete carries no final result (the runner fails the node on the stop reason).
    const c = mk();
    const handleC = await c.spawner.spawn(SPEC, NOOP);
    c.settle({ output: [{ type: 'text', text: 'half way' }], stopReason: 'aborted' });
    const aborted = await handleC.result;
    assert.equal(aborted.stopReason, 'aborted');
    assert.equal(aborted.final, undefined);
    assert.equal(aborted.text, 'half way');
    // (4) A supervisor answers with a DECISION block; prose before it is ignored.
    const d = mk();
    const handleD = await d.spawner.decide({ sessionId: 's', title: '🔍 监督者 · D', name: 'node-supervisor-n2-abcd', system: '监督者角色', user: '上报包', model: '', maxTokens: 8192, maxSteps: 6 });
    d.settle({ output: [{ type: 'text', text: '判断：先看 config.rs。\n<<<DECISION\n{"action": "guide", "guidance": "看 config.rs:183"}\nDECISION>>>' }], stopReason: 'completed' });
    assert.deepEqual((await handleD.decision).decision, { action: 'guide', guidance: '看 config.rs:183' });
    // (5) A supervisor that answers in prose only gives no decision (the runner then bubbles to the human).
    const e = mk();
    const handleE = await e.spawner.decide({ sessionId: 's', title: '🔍 监督者 · E', name: 'node-supervisor-n3-abcd', system: '监督者角色', user: '上报包', model: '', maxTokens: 8192, maxSteps: 6 });
    e.settle({ output: [{ type: 'text', text: '我觉得可以直接放行。' }], stopReason: 'completed' });
    assert.equal((await handleE.decision).decision, undefined);
  });

  test('decide(): the supervisor gets its role section only, answers through a DECISION block, and its model errors are captured (F59/F67)', async () => {
    const parent = fakeAgent('session-parent');
    let settle!: (value: SubagentResultLike) => void;
    const double = subagentsDouble((childId) => fakeAgent(childId).agent, new Promise<SubagentResultLike>((resolve) => { settle = resolve; }));
    const spawner = new DshSpawner({ subagents: double.subagents, agents: { get: () => parent.agent }, resolveModel: async (id) => ({ provider: 'glmxx', model: id }) });
    double.ref.spawner = spawner;
    const handle = await spawner.decide({ sessionId: 's', title: '🔍 监督者 · A', name: 'node-supervisor-n2-abcd', system: '监督者角色', user: '上报包', model: '', maxTokens: 8192, maxSteps: 6 });
    const spec = double.calls[0] as { outputSchema: unknown; agentOptions?: unknown; label: string; name: string };
    assert.equal(spec.outputSchema, undefined, 'S8-4: the supervisor answers with a DECISION block in its final text');
    assert.deepEqual(spec.agentOptions, { maxTokens: 8192 }, 'a blank model inherits the route; the modest maxTokens is still sent (F67)');
    assert.equal(spec.label, '🔍 监督者 · A');
    const fake = double.ref.agents[handle.childId]!;
    assert.ok(fake, 'the supervisor agent got the error listener');
    assert.equal(fake.sections.length, 1, 'the supervisor gets its role as the prompt section, like any child');
    assert.equal((fake.sections[0] as { text: string }).text, '监督者角色');
    // A quota failure surfaces as a bare stopReason:'error' (F59) — the listener supplies the text.
    fake.listeners.get('agent/error')!({ turn: 1, step: 1, error: { failure: { message: '429 {"type":"error","error":{"type":"rate_limit_error","code":"1308","message":"[1308][已达到 5 小时的使用上限。]"}, "request_id":"x"}', code: 'RATE_LIMIT' } } });
    settle({ output: [], stopReason: 'error' });
    const outcome = await handle.decision;
    assert.equal(outcome.decision, undefined, 'no structured answer → no decision');
    assert.equal(outcome.stopReason, 'error');
    assert.match(outcome.diagnostic ?? '', /429 .*1308/);
    assert.equal(briefFailure(outcome.diagnostic ?? ''), '429 rate_limit_error(1308) [1308][已达到 5 小时的使用上限。] (RATE_LIMIT)');
    assert.equal(briefFailure('plain text'), 'plain text');
    assert.equal(briefFailure('400 not json {"x":'), '400 not json {"x":');
    // A real glm quota failure (seen 2026-12-25 15:36).
    assert.equal(
      briefFailure('429 {"type":"error","error":{"type":"rate_limit_error","code":"1308","message":"[1308][已达到 5 小时的使用上限。您的限额将在 2026-12-25 19:20:12 重置。][202612251536293d40907b55e34bef]"},"request_id":"202612251536293d40907b55e34bef"} (UNKNOWN_MODEL)'),
      '429 rate_limit_error(1308) [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-25 19:20:12 重置。] (UNKNOWN_MODEL)',
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(double.disposedCount(), 1, 'the supervisor activation is released');
  });
});
