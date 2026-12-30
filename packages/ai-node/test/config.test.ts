import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Config, DEFAULT_CONFIG, getConfig, normalizeConfig, setConfig, validateConfig, type AiNodeConfig } from '../src/host/config.ts';

describe('plugin Config (S6-2)', () => {
  test('validateConfig accepts the empty config and the full shape; reports each kind of mistake', () => {
    assert.deepEqual(validateConfig(undefined), []);
    assert.deepEqual(validateConfig({}), []);
    assert.deepEqual(validateConfig({ escalationChain: { maxEscalations: 2, layers: [{ kind: 'ai', model: 'm', role: 'r' }, { kind: 'human' }] }, parallelCap: 1 }), []);
    assert.deepEqual(validateConfig('nope'), ['config 必须是对象']);
    assert.ok(validateConfig({ escalationChain: { maxEscalations: 3, layers: [] } }).includes('escalationChain.layers 至少需要一层'));
    assert.ok(validateConfig({ escalationChain: { maxEscalations: 3, layers: [{ kind: 'robot' }, { kind: 'human' }] } }).some((p) => p.includes('ai 或 human')));
    assert.ok(validateConfig({ escalationChain: { maxEscalations: 3, layers: [{ kind: 'ai', model: '' }, { kind: 'human' }] } }).some((p) => p.includes('缺少 role')));
    assert.ok(validateConfig({ escalationChain: { maxEscalations: 3, layers: [{ kind: 'human' }, { kind: 'ai', model: '', role: 'r' }] } }).some((p) => p.includes('最后一层')));
    assert.ok(validateConfig({ escalationChain: { maxEscalations: 0, layers: [{ kind: 'human' }] } }).some((p) => p.includes('maxEscalations')));
    assert.ok(validateConfig({ parallelCap: 0 }).includes('parallelCap 必须是不小于 1 的整数'));
    assert.ok(validateConfig({ somethingElse: 1 }).includes('未知的配置项：somethingElse'));
  });

  test("Config['~standard'].validate fills defaults, rejects with issues, and yields the config apply() stores", () => {
    const empty = Config['~standard'].validate(undefined);
    assert.ok('value' in empty);
    assert.deepEqual(empty.value, DEFAULT_CONFIG);
    const full = Config['~standard'].validate({ escalationChain: { maxEscalations: 1, layers: [{ kind: 'human' }] }, parallelCap: 2 });
    assert.ok('value' in full);
    assert.deepEqual(full.value, { escalationChain: { maxEscalations: 1, layers: [{ kind: 'human' }], autoAnswerMinutes: 20 }, parallelCap: 2 }, 'S11-4: the deployment default waits 20 minutes before answering with the recommendation');
    const never = Config['~standard'].validate({ escalationChain: { maxEscalations: 1, layers: [{ kind: 'human' }], autoAnswerMinutes: null }, parallelCap: 2 });
    assert.equal((never as { value: AiNodeConfig }).value.escalationChain.autoAnswerMinutes, null, 'null = wait for the human forever');
    assert.ok(!Array.isArray(Config['~standard'].validate({ escalationChain: { maxEscalations: 1, layers: [{ kind: 'human' }], autoAnswerMinutes: -1 } })), 'a negative wait is rejected');
    const bad = Config['~standard'].validate({ parallelCap: -1 });
    assert.ok('issues' in bad);
    assert.equal(bad.issues[0]?.message, 'parallelCap 必须是不小于 1 的整数');
    // Unknown keys and fixable values are normalised away.
    assert.deepEqual(normalizeConfig({ parallelCap: 'x', extra: true }).parallelCap, DEFAULT_CONFIG.parallelCap);
    setConfig(full.value);
    assert.deepEqual(getConfig(), full.value);
    setConfig(DEFAULT_CONFIG);
  });
});
