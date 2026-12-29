import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { WECHAT_DEDUPE_LIMIT, WECHAT_RECORD_SCHEMA, WECHAT_STATE_KEY, WechatStore, emptyWechatState, normalizeWechatState, type WechatTable } from '../src/host/wechat/wechat-store.ts';

class MemoryTable {
  readonly map = new Map<string, unknown>();
  readonly puts: unknown[] = [];
  get(key: string) {
    return this.map.get(key);
  }
  entries() {
    return this.map.entries() as IterableIterator<[string, unknown]>;
  }
  get size() {
    return this.map.size;
  }
  async put(key: string, value: unknown) {
    this.puts.push(value);
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}

function store(table = new MemoryTable(), now = () => 5): WechatStore {
  return WechatStore.fromTable({ table: table as WechatTable, close: async () => undefined, now });
}

const CREDS = { bot_token: 'tok', ilink_bot_id: 'b', ilink_user_id: 'u', baseurl: 'https://api' };

describe('wechat store (ai_node_wechat v1): defaults, round trip, bad data', () => {
  test('an empty domain loads the defaults; nothing is written until the first patch', () => {
    const table = new MemoryTable();
    const s = store(table);
    assert.deepEqual(s.load(), emptyWechatState());
    assert.equal(table.size, 0);
  });

  test('patch merges shallowly, persists { schema, updatedAt, state } under the single key, and survives a reload', async () => {
    const table = new MemoryTable();
    const s = store(table);
    await s.patch({ credentials: CREDS, uin: 'MTIz', cursor: 'c1', contextToken: 'tok', dedupe: [1, 2], pending: [{ runId: 'r', nodeId: 'n2', question: 'q', recommend: 'yes', at: 9 }] });
    await s.patch({ activatedAt: 10, lastInboundAt: 11, lastError: '-14' });
    const record = table.map.get(WECHAT_STATE_KEY) as { schema: string; updatedAt: number; state: unknown };
    assert.equal(record.schema, WECHAT_RECORD_SCHEMA);
    assert.equal(record.updatedAt, 5);
    assert.deepEqual(record.state, {
      credentials: CREDS, uin: 'MTIz', cursor: 'c1', contextToken: 'tok', activatedAt: 10, lastInboundAt: 11,
      dedupe: [1, 2], pending: [{ runId: 'r', nodeId: 'n2', question: 'q', at: 9, recommend: 'yes' }], lastError: '-14',
    });
    const reloaded = store(table).load();
    assert.equal(reloaded.credentials?.bot_token, 'tok');
    assert.equal(reloaded.pending[0]?.recommend, 'yes');
    assert.equal(reloaded.lastError, '-14');
    // load() hands out a copy: mutating it never reaches the store.
    reloaded.dedupe.push(99);
    assert.deepEqual(s.load().dedupe, [1, 2]);
  });

  test('an undefined field in the patch clears it (unbind), save() replaces everything', async () => {
    const s = store();
    await s.patch({ credentials: CREDS, cursor: 'c1', lastError: '-14', dedupe: [1] });
    await s.patch({ credentials: undefined, cursor: '', lastError: undefined, dedupe: [] });
    const state = s.load();
    assert.equal(state.credentials, undefined);
    assert.equal(state.cursor, '');
    assert.equal(state.lastError, undefined);
    await s.save({ cursor: 'only', dedupe: [], pending: [] });
    assert.deepEqual(s.load(), { cursor: 'only', dedupe: [], pending: [] });
  });

  test('bad data falls back field by field instead of throwing', () => {
    assert.deepEqual(normalizeWechatState('junk'), emptyWechatState());
    assert.deepEqual(normalizeWechatState(undefined), emptyWechatState());
    assert.deepEqual(normalizeWechatState([1, 2]), emptyWechatState());
    const state = normalizeWechatState({
      credentials: { bot_token: 'tok', ilink_bot_id: 'b' },
      uin: 42,
      cursor: 7,
      contextToken: '',
      activatedAt: 'yesterday',
      lastInboundAt: NaN,
      dedupe: [1, 'a', 2.5, null, 3],
      pending: [{ runId: 'r', nodeId: 'n', question: 'q', at: 1 }, { runId: 'x' }, 'junk', { runId: 'r2', nodeId: 'n', question: 'q2', at: 2, recommend: 5 }],
      lastError: -14,
    });
    assert.deepEqual(state, { cursor: '', dedupe: [1, 2.5, 3], pending: [{ runId: 'r', nodeId: 'n', question: 'q', at: 1 }, { runId: 'r2', nodeId: 'n', question: 'q2', at: 2 }] });
    assert.equal(normalizeWechatState({ credentials: { ...CREDS, baseurl: 3 } }).credentials?.baseurl, '', 'a missing baseurl is kept as an empty string, not a rejection');
  });

  test('writes run in call order even when patches are fired without awaiting', async () => {
    const table = new MemoryTable();
    const s = store(table);
    const one = s.patch({ cursor: 'a' });
    const two = s.patch({ cursor: 'b' });
    const three = s.patch({ cursor: 'c' });
    await Promise.all([one, two, three]);
    assert.equal((table.map.get(WECHAT_STATE_KEY) as { state: { cursor: string } }).state.cursor, 'c');
    assert.equal(table.puts.length, 3);
  });

  test('clear() removes the record', async () => {
    const table = new MemoryTable();
    const s = store(table);
    await s.patch({ cursor: 'x' });
    await s.clear();
    assert.equal(table.size, 0);
    assert.deepEqual(s.load(), emptyWechatState());
  });

  test('the de-dupe window constant is the card\'s 1000', () => {
    assert.equal(WECHAT_DEDUPE_LIMIT, 1000);
  });
});
