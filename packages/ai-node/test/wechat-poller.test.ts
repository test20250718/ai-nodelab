import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { IlinkError, type IlinkMessage, type UpdatesResult } from '../src/host/wechat/ilinkClient.ts';
import { WechatPoller, dedupeKey, isOwnText, textOf, type PollerClient } from '../src/host/wechat/poller.ts';
import { WechatStore, type WechatState, type WechatTable } from '../src/host/wechat/wechat-store.ts';

class MemoryTable {
  readonly map = new Map<string, unknown>();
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
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}

type Scripted = UpdatesResult | Error | 'hang';

/** A client whose `getupdates` answers from a script; an exhausted script parks like a real long poll until aborted. */
class ScriptedClient implements PollerClient {
  readonly script: Scripted[] = [];
  readonly cursors: string[] = [];
  notifyStarts = 0;
  notifyStops = 0;
  failNotify = false;

  async notifyStart(): Promise<void> {
    this.notifyStarts += 1;
    if (this.failNotify) throw new IlinkError('ILINK', 'nope', { ret: 1 });
  }

  async notifyStop(): Promise<void> {
    this.notifyStops += 1;
  }

  getUpdates(cursor: string, signal?: AbortSignal): Promise<UpdatesResult> {
    this.cursors.push(cursor);
    const next = this.script.shift();
    if (next === undefined || next === 'hang') {
      return new Promise<UpdatesResult>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new IlinkError('NETWORK', 'aborted')), { once: true });
      });
    }
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  }
}

const empty = (cursor = ''): UpdatesResult => ({ ret: 0, msgs: [], cursor, timedOut: false });
const msg = (id: number, text: string, extra: Partial<IlinkMessage> = {}): IlinkMessage => ({ message_id: id, from_user_id: 'user-1', message_type: 1, item_list: [{ type: 1, text_item: { text } }], context_token: `tok-${id}`, ...extra });
const batch = (cursor: string, ...msgs: IlinkMessage[]): UpdatesResult => ({ ret: 0, msgs, cursor, timedOut: false });

/** Poll `pred` every ms until it holds (the loop runs in the background). */
async function waitFor(pred: () => boolean, label: string, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

function harness(options: { pauseMs?: number; maxBackoffMs?: number; backoffMs?: number; state?: Partial<WechatState>; autoRelease?: boolean } = {}) {
  const table = new MemoryTable();
  if (options.state !== undefined) table.map.set('state', { schema: 'ai-node.wechat/1', updatedAt: 0, state: { cursor: '', dedupe: [], pending: [], ...options.state } });
  const store = WechatStore.fromTable({ table: table as WechatTable, close: async () => undefined, now: () => clock });
  const client = new ScriptedClient();
  const received: { text: string; contextToken?: string; at: number; fromUserId: string }[] = [];
  const waits: number[] = [];
  const lines: string[] = [];
  let clock = 1_000;
  let parked: (() => void) | undefined;
  const poller = new WechatPoller({
    client,
    store,
    userId: 'user-1',
    onMessage: (message) => {
      received.push({ text: message.text, contextToken: message.contextToken, at: message.at, fromUserId: message.fromUserId });
    },
    now: () => clock,
    wait: (ms, signal) => new Promise<void>((resolve) => {
      waits.push(ms);
      const done = (): void => {
        parked = undefined;
        resolve();
      };
      if (options.autoRelease !== false) {
        clock += ms; // the fake clock advances with every sleep, so backoffs really pass
        done();
        return;
      }
      // A parked sleep: `release()` resolves it WITHOUT advancing the clock (the test moves time itself).
      parked = done;
      signal.addEventListener('abort', done, { once: true });
    }),
    log: (line) => lines.push(line),
    pauseMs: options.pauseMs,
    backoffMs: options.backoffMs,
    maxBackoffMs: options.maxBackoffMs,
  });
  return { poller, client, store, received, waits, lines, advance: (ms: number) => { clock += ms; }, release: () => parked?.() };
}

describe('wechat poller: lifecycle', () => {
  test('start sends notifystart once (a failing one is only logged) and runs one loop; stop aborts the parked request and sends notifystop once', async () => {
    const h = harness();
    h.client.failNotify = true;
    await h.poller.start();
    assert.equal(h.poller.running, true);
    assert.equal(h.client.notifyStarts, 1);
    assert.ok(h.lines.some((l) => l.includes('notifystart failed')));
    await h.poller.start();
    assert.equal(h.client.notifyStarts, 1, 'start is idempotent');
    await waitFor(() => h.client.cursors.length === 1, 'the first getupdates');
    assert.deepEqual(h.client.cursors, [''], 'the first request carries an empty cursor');
    await h.poller.stop();
    assert.equal(h.poller.running, false);
    assert.equal(h.client.notifyStops, 1);
    await h.poller.stop();
    assert.equal(h.client.notifyStops, 1, 'stop is idempotent');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.client.cursors.length, 1, 'no request after stop');
    // Restart: a fresh loop with the stored cursor.
    await h.poller.start();
    await waitFor(() => h.client.cursors.length === 2, 'the restarted loop');
    assert.equal(h.client.notifyStarts, 2);
    await h.poller.stop();
  });
});

describe('wechat poller: cursor, filtering, de-dupe, contextToken', () => {
  test('the cursor is saved only when the server returns a non-empty buffer; messages are dispatched with text + token', async () => {
    const h = harness();
    h.client.script.push(batch('c1', msg(1, '你好')), empty(''), { ret: 0, msgs: [], cursor: 'c2', timedOut: false });
    await h.poller.start();
    await waitFor(() => h.client.cursors.length >= 3, 'three rounds');
    assert.deepEqual(h.client.cursors.slice(0, 3), ['', 'c1', 'c1'], 'an empty buffer keeps the previous cursor');
    assert.ok(h.client.cursors[3] === undefined || h.client.cursors[3] === 'c2', 'the non-empty buffer is used by the next round');
    const state = h.store.load();
    assert.equal(state.cursor, 'c2');
    assert.deepEqual(state.dedupe, [1]);
    assert.equal(state.contextToken, 'tok-1');
    assert.equal(state.lastInboundAt, 1_000);
    assert.deepEqual(h.received, [{ text: '你好', contextToken: 'tok-1', at: 1_000, fromUserId: 'user-1' }]);
    assert.equal(h.store.persisted().cursor, 'c2', 'the cursor is on disk');
    await h.poller.stop();
  });

  test('timeouts are the empty result: no error, no backoff, the loop simply goes round', async () => {
    const h = harness();
    h.client.script.push({ ret: 0, msgs: [], cursor: '', timedOut: true }, { ret: 0, msgs: [], cursor: '', timedOut: true }, batch('c9', msg(3, 'x')));
    await h.poller.start();
    await waitFor(() => h.received.length === 1, 'the message after two timeouts');
    assert.deepEqual(h.waits, []);
    assert.equal(h.store.load().lastError, undefined);
    await h.poller.stop();
  });

  test('only the bound user\'s own text (message_type 1) is processed; everything else is logged redacted', async () => {
    const h = harness();
    h.client.script.push(batch('c1',
      msg(1, 'mine'),
      msg(2, 'someone else', { from_user_id: 'user-2' }),
      msg(3, 'bot echo', { message_type: 2 }),
      msg(4, ''),
    ));
    await h.poller.start();
    await waitFor(() => h.received.length === 2, 'the two own texts');
    assert.deepEqual(h.received.map((m) => m.text), ['mine', '']);
    assert.deepEqual(h.store.load().dedupe, [1, 4], 'ignored senders never enter the de-dupe window');
    assert.ok(h.lines.some((l) => l.includes('from=user…') && l.includes('type=1')), 'the foreign sender is logged with a redacted id');
    assert.ok(h.lines.some((l) => l.includes('type=2')));
    assert.equal(h.store.load().contextToken, 'tok-4', 'the latest ACCEPTED message wins');
    assert.equal(isOwnText(msg(9, 'x', { from_user_id: 'other' }), 'user-1'), false);
    assert.equal(isOwnText(msg(9, 'x', { message_type: 2 }), 'user-1'), false);
    assert.equal(isOwnText(msg(9, 'x'), 'user-1'), true);
    await h.poller.stop();
  });

  test('text joins the type-1 items only; the de-dupe key is message_id (or numeric string / seq)', () => {
    assert.equal(textOf({ item_list: [{ type: 1, text_item: { text: 'a' } }, { type: 2 }, { type: 1, text_item: { text: 'b' } }] }), 'ab');
    assert.equal(textOf({ item_list: [{ type: 3 }] }), '');
    assert.equal(textOf({}), '');
    assert.equal(dedupeKey({ message_id: 5 }), 5);
    assert.equal(dedupeKey({ message_id: '5' } as unknown as IlinkMessage), 5, 'some servers send numeric strings');
    assert.equal(dedupeKey({ message_id: 'x', seq: 9 } as unknown as IlinkMessage), 9);
    assert.equal(dedupeKey({}), undefined);
  });

  test('a message_id seen before (same batch or a later replay) is skipped; the window keeps the last 1000', async () => {
    const dedupe = Array.from({ length: 1000 }, (_, i) => i + 1);
    const h = harness({ state: { dedupe } });
    h.client.script.push(batch('c1', msg(1, 'again'), msg(1, 'again'), msg(5000, 'new')));
    await h.poller.start();
    await waitFor(() => h.received.length === 1, 'only the new message');
    assert.deepEqual(h.received.map((m) => m.text), ['new']);
    const window = h.store.load().dedupe;
    assert.equal(window.length, 1000);
    assert.equal(window.includes(1), false, 'the oldest id fell off');
    assert.equal(window[999], 5000);
    h.client.script.push(batch('c2', msg(5000, 'replayed')));
    await waitFor(() => h.client.cursors.length >= 2, 'the replay round');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.received.length, 1, 'a later replay of the same id is skipped too');
    await h.poller.stop();
  });

  test('a handler that throws is logged and does not stop the loop', async () => {
    const table = new MemoryTable();
    const store = WechatStore.fromTable({ table: table as WechatTable, close: async () => undefined });
    const client = new ScriptedClient();
    const lines: string[] = [];
    let calls = 0;
    const poller = new WechatPoller({ client, store, userId: 'user-1', onMessage: () => { calls += 1; throw new Error('bridge down'); }, log: (l) => lines.push(l) });
    client.script.push(batch('c1', msg(1, 'a')), batch('c2', msg(2, 'b')));
    await poller.start();
    await waitFor(() => calls === 2, 'both messages');
    assert.equal(lines.filter((l) => l.includes('onMessage failed: bridge down')).length, 2);
    assert.equal(poller.running, true);
    await poller.stop();
  });
});

describe('wechat poller: -14 pause and backoff', () => {
  test('ret -14 pauses for one hour: no requests meanwhile, lastError -14 persisted, resumes and clears afterwards', async () => {
    const h = harness({ pauseMs: 3_600_000, autoRelease: false });
    h.client.script.push(Object.assign(new IlinkError('ILINK', 'session paused', { ret: -14 })), batch('c1', msg(1, 'after the pause')));
    await h.poller.start();
    await waitFor(() => h.waits.length === 1, 'the pause sleep');
    assert.equal(h.poller.pausedUntil, 1_000 + 3_600_000);
    assert.equal(h.store.load().lastError, '-14');
    assert.ok(h.lines.some((l) => l.includes('account session paused (-14)')));
    // Half an hour later nothing has been requested; the loop is parked in the pause sleep.
    h.advance(1_800_000);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.client.cursors.length, 1);
    // The pause elapses: the parked sleep ends, the clock is past pausedUntil → polling resumes.
    h.advance(1_800_000);
    h.release();
    await waitFor(() => h.received.length === 1, 'the message after the pause');
    assert.equal(h.poller.pausedUntil, undefined);
    assert.equal(h.store.load().lastError, undefined, 'a success clears the error');
    assert.deepEqual(h.client.cursors.slice(0, 2), ['', ''], 'the second request came after the pause, with the unchanged cursor');
    await h.poller.stop();
  });

  test('while paused the loop re-waits instead of polling; stop during the pause resolves at once', async () => {
    const h = harness({ pauseMs: 1_000, autoRelease: false });
    h.client.script.push(Object.assign(new IlinkError('ILINK', 'paused', { errcode: -14 })));
    await h.poller.start();
    await waitFor(() => h.waits.length === 1, 'the pause sleep');
    // The sleep ends but the clock has NOT passed pausedUntil → the loop sleeps again rather than polling.
    h.advance(100);
    h.release();
    await waitFor(() => h.waits.length === 2, 'the second pause sleep');
    assert.equal(h.waits[1], 900, 'only the remaining pause is slept');
    assert.equal(h.client.cursors.length, 1);
    await h.poller.stop();
    assert.equal(h.poller.pausedUntil, undefined);
    assert.equal(h.poller.running, false);
    assert.equal(h.client.notifyStops, 1);
  });

  test('other failures back off 1s → 2s → 4s … capped at max, reset by a success', async () => {
    const h = harness({ backoffMs: 1_000, maxBackoffMs: 5_000, autoRelease: false });
    const boom = () => Object.assign(new IlinkError('NETWORK', 'fetch failed'));
    for (let i = 0; i < 5; i += 1) h.client.script.push(boom());
    h.client.script.push(batch('c1', msg(1, 'ok')));
    h.client.script.push(boom());
    h.client.script.push(batch('c2', msg(2, 'ok')));
    await h.poller.start();
    // Five failures: each one parks in its backoff sleep until released here.
    for (let n = 1; n <= 5; n += 1) {
      await waitFor(() => h.waits.length === n, `backoff sleep ${n}`);
      assert.equal(h.store.load().lastError, 'NETWORK', 'the failure code is persisted for the dialog');
      h.release();
    }
    await waitFor(() => h.received.length === 1, 'the first success');
    assert.deepEqual(h.waits.slice(0, 5), [1_000, 2_000, 4_000, 5_000, 5_000], 'doubling up to the cap');
    // The next failure starts over at 1 s.
    await waitFor(() => h.waits.length === 6, 'the sixth backoff sleep');
    assert.equal(h.waits[5], 1_000, 'reset by a success');
    h.release();
    await waitFor(() => h.received.length === 2, 'the second success');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.store.load().lastError, undefined, 'the second success cleared the code and the script is exhausted');
    assert.equal(h.lines.filter((l) => l.includes('getupdates failed: fetch failed')).length, 6);
    await h.poller.stop();
  });

  test('an HTTP failure is reported with its code and treated like any other error', async () => {
    const h = harness({ backoffMs: 10, maxBackoffMs: 20 });
    h.client.script.push(Object.assign(new IlinkError('HTTP', 'HTTP 503', { status: 503 })), batch('c1', msg(1, 'x')));
    await h.poller.start();
    await waitFor(() => h.received.length === 1, 'the message after the retry');
    assert.deepEqual(h.waits, [10]);
    assert.ok(h.lines.some((l) => l.includes('HTTP 503')));
    await h.poller.stop();
  });
});
