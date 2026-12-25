import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_CHAIN, fromJSON, GRAPH_SCHEMA, setChain, toJSON, validateChain } from '../src/index.ts';

describe('escalation chain (S6-2)', () => {
  test('the default chain is valid: one AI layer then the human', () => {
    assert.deepEqual(validateChain(DEFAULT_CHAIN), []);
    assert.equal(DEFAULT_CHAIN.layers.length, 2);
    assert.equal(DEFAULT_CHAIN.layers[0]?.kind, 'ai');
    assert.equal(DEFAULT_CHAIN.layers[1]?.kind, 'human');
  });

  test('validateChain reports empty layers, bad max, blank AI role, unknown kind, and a non-human last layer', () => {
    assert.ok(validateChain({ maxEscalations: 3, layers: [] }).includes('至少需要一层'));
    assert.ok(validateChain({ maxEscalations: 0, layers: [{ kind: 'human' }] }).some((p) => p.includes('最大冒泡次数')));
    assert.ok(validateChain({ maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: '  ' }, { kind: 'human' }] }).some((p) => p.includes('第 1 层')));
    assert.ok(validateChain({ maxEscalations: 3, layers: [{ kind: 'robot' } as never, { kind: 'human' }] }).some((p) => p.includes('类型未知')));
    assert.ok(validateChain({ maxEscalations: 3, layers: [{ kind: 'ai', model: '', role: 'r' }] }).some((p) => p.includes('最后一层')));
    // Three AI layers then a human is fine.
    assert.deepEqual(validateChain({ maxEscalations: 5, layers: [{ kind: 'ai', model: '', role: 'a' }, { kind: 'ai', model: 'm', role: 'b' }, { kind: 'ai', model: '', role: 'c' }, { kind: 'human' }] }), []);
  });

  test('fromJSON reads a chain override, drops a malformed one, and omits the key for old graphs', () => {
    const base = { schema: GRAPH_SCHEMA, name: 'g', nodes: [], edges: [] };
    const withChain = fromJSON({ ...base, chain: { maxEscalations: 2, layers: [{ kind: 'ai', model: 'm', role: 'r' }, { kind: 'human' }] } });
    assert.deepEqual(withChain.chain, { maxEscalations: 2, layers: [{ kind: 'ai', model: 'm', role: 'r' }, { kind: 'human' }] });
    assert.equal('chain' in fromJSON(base), false, 'no override → no key');
    // Ending on an AI layer is invalid → the override is dropped rather than poisoning the graph.
    const bad = fromJSON({ ...base, chain: { maxEscalations: 2, layers: [{ kind: 'ai', model: '', role: 'r' }] } });
    assert.equal('chain' in bad, false);
    // Unknown layer kinds are skipped; garbage max falls back to the default.
    const lenient = fromJSON({ ...base, chain: { maxEscalations: 'x', layers: [{ kind: 'robot' }, { kind: 'human' }] } });
    assert.deepEqual(lenient.chain, { maxEscalations: DEFAULT_CHAIN.maxEscalations, layers: [{ kind: 'human' }] });
    assert.deepEqual((toJSON(withChain) as { chain: unknown }).chain, withChain.chain, 'round-trips through toJSON');
  });

  test('setChain sets, replaces, and clears the override; an identical chain is a no-op', () => {
    const g0 = fromJSON({ schema: GRAPH_SCHEMA, name: 'g', nodes: [], edges: [] });
    const chain = { maxEscalations: 4, layers: [{ kind: 'human' as const }] };
    const g1 = setChain(g0, chain, 5);
    assert.deepEqual(g1.chain, chain);
    assert.equal(g1.updatedAt, 5);
    assert.equal(setChain(g1, { ...chain }, 9), g1, 'structurally identical → same object, no touch');
    const g2 = setChain(g1, { maxEscalations: 1, layers: [{ kind: 'human' }] }, 9);
    assert.equal(g2.chain?.maxEscalations, 1);
    const g3 = setChain(g2, undefined, 11);
    assert.equal('chain' in g3, false, 'cleared');
    assert.equal(setChain(g3, undefined, 12), g3, 'clearing an absent override is a no-op');
  });
});
