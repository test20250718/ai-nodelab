import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EMPTY_SELECTION,
  addMany,
  clearSelection,
  isEmptySelection,
  isSelected,
  pressNode,
  removeNode,
  selectEdge,
  selectMany,
  selectNode,
} from '../src/client/view/selection.ts';

test('pressNode: an unselected node becomes a single selection, or joins with Shift', () => {
  const none = pressNode(EMPTY_SELECTION, 'n1', false);
  assert.deepEqual(none, { nodes: ['n1'], primary: 'n1', edge: null });
  assert.deepEqual(pressNode(EMPTY_SELECTION, 'n1', true), none);
  const two = pressNode(none, 'n2', true);
  assert.deepEqual(two, { nodes: ['n1', 'n2'], primary: 'n2', edge: null });
  // without Shift the set is replaced
  assert.deepEqual(pressNode(two, 'n3', false), { nodes: ['n3'], primary: 'n3', edge: null });
  // an edge selection is dropped by a plain press
  assert.deepEqual(pressNode(selectEdge('e1'), 'n1', false), { nodes: ['n1'], primary: 'n1', edge: null });
});

test('pressNode: a selected node keeps the set and becomes primary; Shift removes it', () => {
  const two = { nodes: ['n1', 'n2', 'n3'] as const, primary: 'n3', edge: null };
  assert.deepEqual(pressNode(two, 'n2', false), { nodes: ['n1', 'n2', 'n3'], primary: 'n2', edge: null });
  const removed = pressNode(two, 'n2', true);
  assert.deepEqual(removed, { nodes: ['n1', 'n3'], primary: 'n3', edge: null });
  // removing the primary hands it to the last remaining node
  assert.deepEqual(pressNode(two, 'n3', true), { nodes: ['n1', 'n2'], primary: 'n2', edge: null });
  // removing the last node empties the selection
  const single = selectNode('n1');
  assert.deepEqual(pressNode(single, 'n1', true), { nodes: [], primary: null, edge: null });
  assert.equal(isEmptySelection(pressNode(single, 'n1', true)), true);
});

test('removeNode, selectMany and addMany keep the invariants (primary is a member, last wins)', () => {
  const two = selectMany(['n1', 'n2']);
  assert.equal(two.primary, 'n2');
  assert.deepEqual(removeNode(two, 'n2'), { nodes: ['n1'], primary: 'n1', edge: null });
  assert.deepEqual(removeNode(two, 'zz'), two); // unknown id: primary untouched
  assert.equal(selectMany([]), EMPTY_SELECTION);
  const grown = addMany(two, ['n2', 'n3', 'n4']);
  assert.deepEqual(grown, { nodes: ['n1', 'n2', 'n3', 'n4'], primary: 'n4', edge: null });
  assert.equal(addMany(two, []), two);
  // Shift + marquee on an edge selection drops the edge
  assert.deepEqual(addMany(selectEdge('e1'), ['n1']), { nodes: ['n1'], primary: 'n1', edge: null });
  assert.equal(isSelected(two, 'n1'), true);
  assert.equal(isSelected(two, 'n9'), false);
  assert.equal(clearSelection(), EMPTY_SELECTION);
});
