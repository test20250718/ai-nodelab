import assert from 'node:assert/strict';
import { test } from 'node:test';

import { connect, createGraph } from '../../graph-model/src/index.ts';
import type { Graph, Result } from '../../graph-model/src/index.ts';
import { copyName, duplicateGraph, placeNode } from '../src/client/view/edits.ts';
import {
  browserDraftStorage, clearDraft, draftKey, isDraftNewer, readDraft, readLast, rememberLast, writeDraft, type DraftStorage,
} from '../src/client/view/drafts.ts';

const NOW = 1;

function unwrap<T>(result: Result<T>): T {
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function twoNodes(): Graph {
  let g = createGraph('drafts', NOW);
  g = unwrap(placeNode(g, 'input', { x: 0, y: 0 }, NOW)).graph;
  g = unwrap(placeNode(g, 'agent', { x: 300, y: 0 }, NOW)).graph;
  return unwrap(connect(g, 'n1', 'n2', NOW));
}

test('drafts round-trip through storage, keyed per session AND graph', () => {
  const storage = memoryStorage();
  const g = twoNodes();
  const record = writeDraft(storage, 's1', g, 1234);
  assert.equal(record.at, 1234);
  assert.ok(storage.map.has(draftKey('s1', g.id)));
  assert.equal(readDraft(storage, 's2', g.id), null); // another session does not see s1's draft
  const back = readDraft(storage, 's1', g.id);
  assert.ok(back !== null);
  assert.equal(back.at, 1234);
  assert.deepEqual(back.graph.edges, g.edges);
  clearDraft(storage, 's1', g.id);
  assert.equal(readDraft(storage, 's1', g.id), null);
  assert.equal(storage.map.size, 0);
});

test('readDraft ignores absent, corrupt and malformed records instead of throwing', () => {
  const storage = memoryStorage();
  assert.equal(readDraft(storage, 's1', 'g_none'), null);
  storage.setItem(draftKey('s1', 'g_bad'), '{not json');
  assert.equal(readDraft(storage, 's1', 'g_bad'), null);
  storage.setItem(draftKey('s1', 'g_shape'), JSON.stringify({ graph: { id: 'g_shape' }, at: 5 })); // no schema → not a graph
  assert.equal(readDraft(storage, 's1', 'g_shape'), null);
  const g = twoNodes();
  storage.setItem(draftKey('s1', 'g_other'), JSON.stringify({ graph: g, at: 5 })); // stored under a foreign key
  assert.equal(readDraft(storage, 's1', 'g_other'), null);
  storage.setItem(draftKey('s1', g.id), JSON.stringify({ graph: g, at: 'x' })); // at not a number → 0
  const ok = readDraft(storage, 's1', g.id);
  assert.equal(ok?.at, 0);
  assert.equal(ok?.graph.id, g.id);
  // a draft from an older build with drifted args is normalized, not thrown
  const drifted = JSON.parse(JSON.stringify(g)) as { nodes: { args: unknown }[] };
  drifted.nodes[1]!.args = { role: 'x' }; // agent args missing task/model/budget
  storage.setItem(draftKey('s1', g.id), JSON.stringify({ graph: drifted, at: 9 }));
  const normalized = readDraft(storage, 's1', g.id);
  assert.equal(normalized?.at, 9);
  assert.equal(normalized?.graph.nodes.length, 2);
});

test('isDraftNewer compares the draft time with the Host-stored updatedAt', () => {
  const g = { ...twoNodes(), updatedAt: 100 };
  assert.equal(isDraftNewer({ graph: g, at: 101 }, g), true);
  assert.equal(isDraftNewer({ graph: g, at: 100 }, g), false);
  assert.equal(isDraftNewer({ graph: g, at: 99 }, g), false);
});

test('rememberLast / readLast persist the open graph per session', () => {
  const storage = memoryStorage();
  assert.equal(readLast(storage, 's1'), null);
  rememberLast(storage, 's1', 'g_a');
  rememberLast(storage, 's2', 'g_b');
  assert.equal(readLast(storage, 's1'), 'g_a');
  assert.equal(readLast(storage, 's2'), 'g_b');
  assert.equal(readLast(storage, 's3'), null);
  storage.setItem('an-last:s1', '');
  assert.equal(readLast(storage, 's1'), null); // blank → nothing remembered
});

test('browserDraftStorage is null outside a browser', () => {
  // Node has no `window`; the helper must degrade rather than throw.
  assert.equal(browserDraftStorage(), null);
});

test('duplicateGraph keeps nodes, edges and their ids under a new graph id and name', () => {
  const g = twoNodes();
  const copy = duplicateGraph(g, '副本', NOW + 5, () => 0);
  assert.notEqual(copy.id, g.id);
  assert.equal(copy.name, '副本');
  assert.equal(copy.createdAt, NOW + 5);
  assert.deepEqual(copy.nodes, g.nodes); // same ids → {{nX}} references stay valid
  assert.deepEqual(copy.edges, g.edges);
  // deterministic id with a fixed random
  assert.equal(duplicateGraph(g, 'x', 7, () => 0).id, duplicateGraph(g, 'y', 7, () => 0).id);
});

test('copyName appends the suffix and a counter only when the name is taken', () => {
  assert.equal(copyName('示例', '副本', []), '示例 副本');
  assert.equal(copyName('示例', '副本', ['示例 副本']), '示例 副本 2');
  assert.equal(copyName('示例', '副本', ['示例 副本', '示例 副本 2']), '示例 副本 3');
  assert.equal(copyName('   ', '副本', []), '副本');
});
