import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { GraphNodeOf, NodeOp, Result } from '../src/index.ts';
import {
  DEFAULT_AGENT_BUDGET,
  GRAPH_SCHEMA,
  GraphError,
  MAX_STEPS_LIMIT,
  MIGRATIONS,
  SAFE_MAX_TOKENS,
  addNode,
  connect,
  createGraph,
  fromJSON,
  parse,
  serialize,
  toJSON,
} from '../src/index.ts';

function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw result.error;
}

/** Narrows a parsed node to the expected op or fails the test. */
function asNode<Op extends NodeOp>(node: unknown, op: Op): GraphNodeOf<Op> {
  assert.ok(typeof node === 'object' && node !== null && 'op' in node);
  assert.equal((node as { op: string }).op, op);
  return node as GraphNodeOf<Op>;
}

const FIXED_NOW = 1_700_000_000_000;

function sample() {
  let g = createGraph('demo', FIXED_NOW);
  for (const op of ['input', 'agent', 'output'] as const) g = unwrap(addNode(g, op, [0, 0], FIXED_NOW)).graph;
  g = unwrap(connect(g, 'n1', 'n2', FIXED_NOW));
  g = unwrap(connect(g, 'n2', 'n3', FIXED_NOW));
  return g;
}

describe('serialize', () => {
  test('fromJSON(toJSON(g)) deep-equals g and is JSON-safe', () => {
    const g = sample();
    assert.equal(g.edges.length, 2);
    const round = fromJSON(JSON.parse(serialize(g)));
    assert.deepEqual(round, g);
    assert.notEqual(round, g);
    assert.equal((toJSON(g) as { schema: string }).schema, GRAPH_SCHEMA);
  });

  test('missing or unknown schema throws BAD_SCHEMA', () => {
    assert.throws(() => fromJSON({ name: 'x' }), (error: unknown) => error instanceof GraphError && error.code === 'BAD_SCHEMA');
    assert.throws(() => fromJSON({ schema: 'ai-node.graph/999' }), /未知的图 schema/);
    assert.throws(() => fromJSON(null), /BAD_SCHEMA/);
    assert.throws(() => parse('{not json'), /不是合法的 JSON/);
  });

  test('lenient parsing: missing arg fields fall back to defaults, bad nodes and dangling edges are dropped', () => {
    const g = fromJSON({
      schema: GRAPH_SCHEMA,
      id: 'g_keep',
      name: 'lenient',
      nodes: [
        { id: 'n1', op: 'agent', pos: [1, 2], title: '', args: { role: 'writer' } },
        { id: 'n2', op: 'input', pos: 'bad', args: {} },
        { id: 'n3', op: 'spaceship', pos: [0, 0], args: {} },
        'garbage',
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2' }, { id: 'e2', from: 'n1', to: 'n3' }, { from: 1 }],
    });
    assert.equal(g.id, 'g_keep');
    assert.deepEqual(g.nodes.map((n) => n.id), ['n1', 'n2']);
    const agent = asNode(g.nodes[0], 'agent');
    assert.equal(agent.title, 'AI 代理', 'blank title falls back to the catalog label');
    assert.deepEqual(agent.args.budget, { maxSteps: DEFAULT_AGENT_BUDGET.maxSteps, maxTokens: SAFE_MAX_TOKENS, timeoutMs: DEFAULT_AGENT_BUDGET.timeoutMs }, 'defaults: no step / time limit (2026-01-02), 65536 tokens');
    assert.equal(DEFAULT_AGENT_BUDGET.maxSteps, 0);
    assert.equal(DEFAULT_AGENT_BUDGET.timeoutMs, 0);
    // A step budget above the hard cap (an extra zero) is clamped on load like maxTokens is.
    const clamped = fromJSON({ schema: GRAPH_SCHEMA, name: 'c', nodes: [{ id: 'n1', op: 'agent', pos: [0, 0], args: { budget: { maxSteps: 100_000, maxTokens: 10, timeoutMs: 1000 } } }], edges: [] });
    assert.equal((clamped.nodes[0]!.args as { budget: { maxSteps: number } }).budget.maxSteps, MAX_STEPS_LIMIT);
    assert.equal(agent.args.role, 'writer');
    const input = asNode(g.nodes[1], 'input');
    assert.deepEqual(input.pos, [0, 0]);
    assert.equal(input.args.placeholder, '描述这项输入…');
    assert.deepEqual(g.edges.map((e) => e.id), ['e1'], 'edge to a dropped node is dropped');
  });

  test('agent budget merges partially supplied budgets and rejects wrong types', () => {
    const g = fromJSON({
      schema: GRAPH_SCHEMA,
      nodes: [{ id: 'n1', op: 'agent', pos: [0, 0], args: { budget: { maxSteps: 3 }, parallelSafe: 'yes' } }],
      edges: [],
    });
    const agent = asNode(g.nodes[0], 'agent');
    assert.deepEqual(agent.args.budget, { maxSteps: 3, maxTokens: SAFE_MAX_TOKENS, timeoutMs: DEFAULT_AGENT_BUDGET.timeoutMs }, 'partial budget: the other fields fall back to the defaults');
    assert.equal(agent.args.parallelSafe, false, 'wrong-typed field keeps the default');
  });

  test('a maxTokens above the safe cap (graphs saved before F67) is clamped on load, so the graph keeps running', () => {
    const g = fromJSON({ schema: GRAPH_SCHEMA, nodes: [{ id: 'n1', op: 'agent', pos: [0, 0], args: { budget: { maxTokens: 200_000 } } }], edges: [] });
    assert.equal(asNode(g.nodes[0], 'agent').args.budget.maxTokens, SAFE_MAX_TOKENS);
    const ok = fromJSON({ schema: GRAPH_SCHEMA, nodes: [{ id: 'n1', op: 'agent', pos: [0, 0], args: { budget: { maxTokens: 8_192 } } }], edges: [] });
    assert.equal(asNode(ok.nodes[0], 'agent').args.budget.maxTokens, 8_192, 'a value under the cap is kept');
  });

  test('migration hook is consulted before validation; unknown older schemas are rejected', () => {
    assert.equal(Object.prototype.hasOwnProperty.call(MIGRATIONS, 'ai-node.graph/0'), false);
    assert.throws(() => fromJSON({ schema: 'ai-node.graph/0' }), /未知的图 schema/);
  });
});
