import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Graph, Result } from '../src/index.ts';
import {
  MAX_STEPS_LIMIT,
  SAFE_MAX_TOKENS,
  addNode,
  connect,
  createGraph,
  removeEdge,
  updateNode,
  validateGraph,
} from '../src/index.ts';

function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

const FIXED_NOW = 1_700_000_000_000;

interface Build {
  g: Graph;
  ids: string[];
}

/** Adds ops (connected in a chain when `link` is true) and gives agent nodes a role/task. */
function build(ops: readonly ('input' | 'agent' | 'output' | 'note')[], link = true): Build {
  let g = createGraph('t', FIXED_NOW);
  const ids: string[] = [];
  for (const op of ops) {
    const added = unwrap(addNode(g, op, [0, 0], FIXED_NOW));
    g = added.graph;
    ids.push(added.node.id);
    if (op === 'agent') {
      g = updateNode(g, added.node.id, { args: { ...added.node.args, role: 'worker', task: 'do it' } }, FIXED_NOW);
    }
  }
  if (link) {
    for (let i = 1; i < ids.length; i++) g = unwrap(connect(g, ids[i - 1] as string, ids[i] as string, FIXED_NOW));
  }
  return { g, ids };
}

function codes(g: Graph): string[] {
  return validateGraph(g).map((issue) => issue.code);
}

describe('validateGraph', () => {
  test('chain input → agent → output is clean; input value may stay empty', () => {
    const { g } = build(['input', 'agent', 'output']);
    assert.deepEqual(validateGraph(g), []);
  });

  test('BAD_BUDGET: a maxTokens over the safe cap, a negative maxSteps, or a negative timeout is reported before a run; 0 steps / 0 timeout mean no limit', () => {
    const { g, ids } = build(['input', 'agent', 'output']);
    const agentId = ids[1] as string;
    const withBudget = (budget: Record<string, unknown>) => updateNode(g, agentId, { args: { ...g.nodes.find((n) => n.id === agentId)!.args, budget: { maxSteps: 40, maxTokens: SAFE_MAX_TOKENS, timeoutMs: 60_000, ...budget } } as never }, FIXED_NOW);
    assert.deepEqual(validateGraph(withBudget({})), [], 'the defaults pass');
    assert.equal(codes(withBudget({ maxTokens: 200_000 })).filter((c) => c === 'BAD_BUDGET').length, 1, 'an over-cap maxTokens is a run error (F67)');
    assert.equal(codes(withBudget({ maxTokens: 0 })).includes('BAD_BUDGET'), false, '0 (inherit) is allowed');
    assert.equal(codes(withBudget({ maxSteps: 0 })).includes('BAD_BUDGET'), false, '0 = no step limit (2027-01-02: hard problems run for hours or days)');
    assert.equal(codes(withBudget({ maxSteps: -1 })).includes('BAD_BUDGET'), true);
    assert.equal(codes(withBudget({ maxSteps: 2.5 })).includes('BAD_BUDGET'), true);
    assert.equal(codes(withBudget({ maxSteps: MAX_STEPS_LIMIT })).includes('BAD_BUDGET'), false, `${MAX_STEPS_LIMIT} is the ceiling (2026-12-27)`);
    assert.equal(codes(withBudget({ maxSteps: MAX_STEPS_LIMIT + 1 })).includes('BAD_BUDGET'), true, 'one over the ceiling is rejected');
    assert.equal(codes(withBudget({ maxSteps: 4000 })).includes('BAD_BUDGET'), false, '4000 (user request) is fine');
    assert.equal(codes(withBudget({ timeoutMs: -1 })).includes('BAD_BUDGET'), true);
    assert.equal(codes(withBudget({ timeoutMs: 0 })).includes('BAD_BUDGET'), false, '0 = no timeout is allowed');
  });

  test('reports missing output, cycle, orphan agent, empty role/task — all at once', () => {
    const orphan = build(['agent'], false);
    const noRoleTask = updateNode(orphan.g, 'n1', { args: { ...unwrap(addNode(createGraph('x', FIXED_NOW), 'agent', [0, 0], FIXED_NOW)).node.args } }, FIXED_NOW);
    assert.deepEqual(codes(noRoleTask).sort(), ['EMPTY_ROLE', 'EMPTY_TASK', 'NO_OUTPUT', 'ORPHAN_AGENT']);

    // A cycle cannot be created through connect(); inject one by hand (as a bad import would).
    const { g } = build(['agent', 'output']);
    const cyclic: Graph = { ...g, edges: [...g.edges, { id: 'e9', from: 'n2', to: 'n1' }] };
    assert.ok(codes(cyclic).includes('CYCLE'));
  });

  test('BAD_REF when a task references a node that is not upstream; whitespace and .output allowed', () => {
    const { g, ids } = build(['input', 'agent', 'output']);
    const bad = updateNode(g, ids[1] as string, { args: { ...g.nodes[1]!.args, task: 'use {{n9}}' } as never, title: 'A' }, FIXED_NOW);
    const issues = validateGraph(bad);
    assert.equal(issues.filter((i) => i.code === 'BAD_REF').length, 1);
    assert.equal(issues[0]?.nodeId, ids[1]);

    // Reference the *downstream* output node: exists, but not upstream → still BAD_REF.
    const downstreamRef = updateNode(g, ids[1] as string, { args: { ...g.nodes[1]!.args, task: 'see {{ n3.output }}' } as never }, FIXED_NOW);
    assert.ok(codes(downstreamRef).includes('BAD_REF'));

    // Reference the upstream input with whitespace: fine.
    const good = updateNode(g, ids[1] as string, { args: { ...g.nodes[1]!.args, task: 'see {{ n1 }} and {{n1.output}}' } as never }, FIXED_NOW);
    assert.deepEqual(validateGraph(good), []);
  });

  test('two reachable outputs are fine; an output fed only by a detached agent is unreachable', () => {
    const a = build(['input', 'agent', 'output']);
    let g = a.g;
    g = unwrap(addNode(g, 'output', [0, 0], FIXED_NOW)).graph;
    g = unwrap(connect(g, a.ids[1] as string, 'n4', FIXED_NOW));
    assert.deepEqual(codes(g), []);

    const detached = build(['agent'], false); // a second, detached agent n5… build separately instead
    void detached;
    let h = createGraph('x', FIXED_NOW);
    h = unwrap(addNode(h, 'input', [0, 0], FIXED_NOW)).graph;     // n1
    h = unwrap(addNode(h, 'output', [0, 0], FIXED_NOW)).graph;    // n2
    h = unwrap(addNode(h, 'agent', [0, 0], FIXED_NOW)).graph;     // n3
    h = updateNode(h, 'n3', { args: { ...h.nodes[2]!.args, role: 'r', task: 't' } }, FIXED_NOW);
    h = unwrap(connect(h, 'n1', 'n2', FIXED_NOW));
    h = unwrap(connect(h, 'n3', 'n2', FIXED_NOW));
    assert.deepEqual(validateGraph(h), [], 'graph has an input and output n2 is reachable from it');
    const cut = removeEdge(h, 'e1', FIXED_NOW);
    const issues = validateGraph(cut);
    assert.deepEqual(issues.map((i) => i.code), ['UNREACHABLE_OUTPUT']);
    assert.equal(issues[0]?.nodeId, 'n2');
  });

  test('agent-only graph (no input nodes) is valid; an output with no upstream is not', () => {
    const { g } = build(['agent', 'output']);
    assert.deepEqual(validateGraph(g), []);
    const noUpstream = build(['output'], false);
    assert.deepEqual(codes(noUpstream.g), ['UNREACHABLE_OUTPUT']);
  });
});
