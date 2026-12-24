import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GRAPH_SCHEMA, NODE_OPS } from '../src/index.ts';

test('schema constant is versioned', () => {
  assert.equal(GRAPH_SCHEMA, 'ai-node.graph/1');
});

test('MVP node operations are the four agreed kinds', () => {
  assert.deepEqual([...NODE_OPS], ['input', 'agent', 'output', 'note']);
});
