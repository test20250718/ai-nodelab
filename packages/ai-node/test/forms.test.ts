import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addNode, connect, createGraph, updateNode } from '../../graph-model/src/index.ts';
import type { Graph, Result } from '../../graph-model/src/index.ts';
import {
  insertAtCursor,
  minutesToMs,
  modelOptions,
  msToMinutes,
  nodeIssues,
  parsePositiveInt,
  presetOptions,
  refToken,
} from '../src/client/panels/formLogic.ts';

const NOW = 1;

function unwrap<T>(result: Result<T>): T {
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

test('refToken / insertAtCursor splice a reference at the caret and replace a selection', () => {
  assert.equal(refToken('n2'), '{{n2}}');
  assert.deepEqual(insertAtCursor('分析 {{n1}}', '{{n2}} ', 3), { text: '分析 {{n2}} {{n1}}', caret: 10 });
  assert.deepEqual(insertAtCursor('abc', 'X', 1, 2), { text: 'aXc', caret: 2 });
  // out-of-range caret clamps; an inverted range normalises to [1,3) and replaces "bc"
  assert.deepEqual(insertAtCursor('abc', 'X', 99), { text: 'abcX', caret: 4 });
  assert.deepEqual(insertAtCursor('abcd', 'X', 3, 1), { text: 'aXd', caret: 2 });
});

test('budget conversions round up to whole minutes and never drop below one', () => {
  assert.equal(msToMinutes(20 * 60000), 20);
  assert.equal(msToMinutes(1), 1);
  assert.equal(msToMinutes(90000), 2);
  assert.equal(minutesToMs(20), 20 * 60000);
  assert.equal(minutesToMs(0), 60000);
  assert.equal(minutesToMs(2.9), 120000);
  assert.equal(parsePositiveInt(' 40 ', 7), 40);
  assert.equal(parsePositiveInt('0', 7), 7);
  assert.equal(parsePositiveInt('abc', 7), 7);
  assert.equal(parsePositiveInt('-3', 7), 7);
  // digits only: decimals, exponents and huge values fall back instead of truncating
  assert.equal(parsePositiveInt('2.5', 7), 7);
  assert.equal(parsePositiveInt('1e3', 7), 7);
  assert.equal(parsePositiveInt('99999999999999999999', 7), 7);
});

test('modelOptions flatten provider groups, one option per model id (first provider wins)', () => {
  const catalog = {
    groups: [
      { id: 'glm', name: 'GLM', models: [{ id: 'glm-5.4', name: 'GLM-5.4' }, { id: 'glm-4', name: 'GLM-4' }] },
      { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'DeepSeek V4' }, { id: 'glm-4', name: 'Duplicate' }] },
      { id: 'solo', name: 'Solo', models: [{ id: 'solo', name: 'Solo Model' }] },
    ],
  };
  assert.deepEqual(modelOptions(catalog), [
    { id: 'glm-5.4', label: 'GLM-5.4 · GLM' },
    { id: 'glm-4', label: 'GLM-4 · GLM' },
    { id: 'deepseek-v4', label: 'DeepSeek V4 · DeepSeek' },
    { id: 'solo', label: 'Solo Model' }, // a group named after its single model needs no suffix
  ]);
  assert.deepEqual(modelOptions(null), []);
});

test('presetOptions skip broken presets and fall back to the id as label', () => {
  const roster = { presets: [{ id: 'standard', name: 'Standard', isDefault: true }, { id: 'broken', broken: 'boom' }, { id: 'minimal' }] };
  assert.deepEqual(presetOptions(roster), [{ id: 'standard', label: 'Standard' }, { id: 'minimal', label: 'minimal' }]);
  assert.deepEqual(presetOptions(null), []);
});

test('nodeIssues lists only the selected node’s problems', () => {
  let g = createGraph('issues', NOW);
  g = unwrap(addNode(g, 'input', [0, 0], NOW)).graph; // n1
  g = unwrap(addNode(g, 'agent', [300, 0], NOW)).graph; // n2 (empty role/task)
  g = unwrap(addNode(g, 'output', [600, 0], NOW)).graph; // n3
  g = unwrap(connect(g, 'n1', 'n2', NOW));
  g = unwrap(connect(g, 'n2', 'n3', NOW));
  const agentIssues = nodeIssues(g, 'n2').map((issue) => issue.code);
  assert.deepEqual(agentIssues, ['EMPTY_ROLE', 'EMPTY_TASK']);
  assert.deepEqual(nodeIssues(g, 'n3'), []);
  // a dangling reference shows up for the node that wrote it
  const n2 = g.nodes.find((n) => n.id === 'n2');
  if (n2?.op === 'agent') g = updateNode(g, 'n2', { args: { ...n2.args, role: 'analyst', task: 'use {{n9}}' } }, NOW);
  assert.deepEqual(nodeIssues(g, 'n2').map((issue) => issue.code), ['BAD_REF']);
  assert.equal(nodeIssues(g, 'n9').length, 0);
});
