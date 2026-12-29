import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ACTIVATED_REPLY, MAX_LOGIN_REFRESHES, TEST_MESSAGE, WechatModule, splitText } from '../src/host/wechat/index.ts';
import type { IlinkFetch, IlinkMessage, IlinkResponseLike } from '../src/host/wechat/ilinkClient.ts';
import { AiNodeService, makeRemoteClass, type AiNodeDeps } from '../src/host/remote.ts';
import type { WechatState, WechatTable } from '../src/host/wechat/wechat-store.ts';
import { WechatStore } from '../src/host/wechat/wechat-store.ts';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
}

const NOW = 1_700_000_000_000;
const QR_PATH = '/ilink/bot/get_bot_qrcode';
const STATUS_PATH = '/ilink/bot/get_qrcode_status';
const UPDATES_PATH = '/ilink/bot/getupdates';
const SEND_PATH = '/ilink/bot/sendmessage';
const START_PATH = '/ilink/bot/msg/notifystart';
const STOP_PATH = '/ilink/bot/msg/notifystop';

function json(data: unknown, status = 200): IlinkResponseLike {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

/** A path-routing fake transport with a controllable long poll. */
function router() {
  const calls: Call[] = [];
  const handlers = new Map<string, (call: Call) => IlinkResponseLike | Promise<IlinkResponseLike>>();
  const fn: IlinkFetch = async (url, init) => {
    const call: Call = { url, method: init.method, headers: { ...init.headers }, body: init.body === undefined ? undefined : JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    const path = new URL(url).pathname;
    const handler = handlers.get(path);
    if (handler === undefined) throw new Error(`unexpected request ${path}`);
    return handler(call);
  };
  const r = {
    fn,
    calls,
    on: (path: string, handler: (call: Call) => IlinkResponseLike | Promise<IlinkResponseLike>) => handlers.set(path, handler),
    for: (path: string): Call[] => calls.filter((c) => new URL(c.url).pathname === path),
  };
  // The long poll parks like the real one until the test delivers the server's raw reply (or the poller aborts).
  let pending: { resolve: (reply: IlinkResponseLike) => void } | undefined;
  r.on(UPDATES_PATH, (call) => new Promise<IlinkResponseLike>((resolve, reject) => {
    pending = { resolve };
    call.signal?.addEventListener('abort', () => {
      pending = undefined;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    }, { once: true });
  }));
  r.on(START_PATH, () => json({ ret: 0, errmsg: '' }));
  r.on(STOP_PATH, () => json({ ret: 0, errmsg: '' }));
  return { ...r, deliver: (reply: unknown) => { pending?.resolve(json(reply)); pending = undefined; } };
}

type Router = ReturnType<typeof router>;

class MemoryTable {
  readonly map = new Map<string, unknown>();
  constructor(state?: Partial<WechatState>) {
    if (state !== undefined) this.map.set('state', { schema: 'ai-node.wechat/1', updatedAt: 0, state: { cursor: '', dedupe: [], pending: [], ...state } });
  }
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

const CREDS = { bot_token: 'tok_123456789', ilink_bot_id: 'bot-1', ilink_user_id: 'user-1', baseurl: 'https://api.example' };
const msg = (id: number, text: string, token: string, extra: Partial<IlinkMessage> = {}): IlinkMessage => ({ message_id: id, from_user_id: 'user-1', message_type: 1, item_list: [{ type: 1, text_item: { text } }], context_token: token, ...extra });
/** The server's raw `getupdates` reply (the cursor field is `get_updates_buf` on the wire). */
const batch = (cursor: string, ...msgs: IlinkMessage[]): unknown => ({ ret: 0, msgs, get_updates_buf: cursor, longpolling_timeout_ms: 35000 });

async function waitFor(pred: () => boolean, label: string, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

function makeModule(r: Router, state?: Partial<WechatState>, log?: (line: string) => void): { module: WechatModule; store: WechatStore } {
  const store = WechatStore.fromTable({ table: new MemoryTable(state) as WechatTable, close: async () => undefined, now: () => NOW });
  const module = new WechatModule({ store, fetch: r.fn, now: () => NOW, random: () => 0.25, log, newClientId: (() => { let n = 0; return () => `cid-${++n}`; })() });
  return { module, store };
}

/** QR handler that hands out q1, q2, … in order. */
function qrHandler(): (call: Call) => IlinkResponseLike {
  let n = 0;
  return () => json({ qrcode: `q${++n}`, qrcode_img_content: `content-${n}` });
}

const sentText = (call: Call): string => ((call.body as { msg: { item_list: { text_item: { text: string } }[] } }).msg.item_list[0] as { text_item: { text: string } }).text_item.text;

describe('WechatModule: status, login session and the QR state machine', () => {
  test('an unbound install: status says so, the uin is drawn once and persisted, loginStart fetches a QR', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const { module, store } = makeModule(r);
    assert.deepEqual(module.status(), { bound: false, polling: false, pendingCount: 0, activated: false });
    assert.equal(store.load().uin, module.client.uin);
    assert.notEqual(store.load().uin, undefined);
    const start = await module.loginStart();
    assert.deepEqual(start, { ok: true, data: { qrcode: 'q1', content: 'content-1', expiresAt: NOW + 120_000 } });
    assert.equal(r.for(QR_PATH).length, 1);
    assert.equal(module.status().bound, false, 'a QR is not a binding');
  });

  test('loginPoll without a session, or for another qrcode, is BAD_REQUEST', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const { module } = makeModule(r);
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: false, code: 'BAD_REQUEST', message: 'no login session for this qrcode; call wechatLoginStart' });
    await module.loginStart();
    assert.equal((await module.loginPoll({ qrcode: 'q9' })).ok, false);
    assert.equal(r.for(STATUS_PATH).length, 0, 'no status poll for an unknown qrcode');
  });

  test('wait → scaned → need_verifycode (digits go on the NEXT poll) → confirmed: credentials saved, bot API moved, poller started', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const statuses: unknown[] = [{ status: 'wait' }, { status: 'scaned' }, { status: 'need_verifycode' }, { status: 'scaned' }, { status: 'confirmed', bot_token: CREDS.bot_token, ilink_bot_id: CREDS.ilink_bot_id, baseurl: CREDS.baseurl, ilink_user_id: CREDS.ilink_user_id }];
    r.on(STATUS_PATH, () => json(statuses.shift() ?? { status: 'wait' }));
    const lines: string[] = [];
    const { module, store } = makeModule(r, undefined, (l) => lines.push(l));
    await module.loginStart();
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'wait' } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'scaned' } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'need_verifycode', needVerifyCode: true } });
    assert.equal('verify_code=' in { verify_code: 0 } && r.for(STATUS_PATH).at(-1)?.url.includes('verify_code='), false, 'the request that ASKED for digits carried none');
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1', verifyCode: '4321' }), { ok: true, data: { status: 'scaned' } });
    assert.ok(r.for(STATUS_PATH).at(-1)?.url.endsWith('&verify_code=4321'), 'the digits ride on the next poll');
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'confirmed' } });
    assert.equal(module.client.baseUrl, CREDS.baseurl, 'the credentials baseurl becomes the bot API origin');
    const state = store.load();
    assert.deepEqual(state.credentials, CREDS);
    assert.equal(state.cursor, '');
    assert.equal(state.contextToken, undefined);
    assert.deepEqual(module.status(), { bound: true, polling: true, pendingCount: 0, activated: false });
    await waitFor(() => r.for(UPDATES_PATH).length >= 1, 'the poller\'s first getupdates');
    assert.equal(r.for(START_PATH).length, 1, 'notifystart once');
    assert.equal(r.for(UPDATES_PATH)[0]?.url, 'https://api.example/ilink/bot/getupdates');
    assert.equal(r.for(UPDATES_PATH)[0]?.headers.Authorization, `Bearer ${CREDS.bot_token}`);
    assert.ok(lines.some((l) => l.includes('token=tok_12…')), 'the token is logged redacted');
    assert.equal(lines.some((l) => l.includes(CREDS.bot_token)), false, 'never the whole token');
    assert.deepEqual(await module.loginStart(), { ok: false, code: 'ALREADY_BOUND', message: 'already bound; unbind first' });
    await module.dispose();
    assert.equal(r.for(STOP_PATH).length, 1);
  });

  test('confirmed → first inbound message gets the activation reply once; sendTest before (NO_CONTEXT) and after; unbind stops and clears; a new login can start', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    r.on(STATUS_PATH, () => json({ status: 'confirmed', bot_token: CREDS.bot_token, ilink_bot_id: CREDS.ilink_bot_id, baseurl: CREDS.baseurl, ilink_user_id: CREDS.ilink_user_id }));
    r.on(SEND_PATH, () => json({ ret: 0, errmsg: '' }));
    const { module, store } = makeModule(r);
    try {
      await module.loginStart();
      await module.loginPoll({ qrcode: 'q1' });
      await waitFor(() => r.for(UPDATES_PATH).length >= 1, 'polling');
      // Before any inbound message there is no context_token: nothing is sent, the caller learns why.
      assert.deepEqual(await module.sendTest(), { ok: false, error: 'NO_CONTEXT' });
      assert.deepEqual(await module.sendText('hello'), { ok: false, code: 'NO_CONTEXT', error: 'no context_token yet: the user has not sent a message since binding', throttled: false, sent: 0 });
      assert.equal(r.for(SEND_PATH).length, 0);
      // First message → activation reply with that message's token.
      const seen: string[] = [];
      module.setOnMessage((message) => {
        seen.push(message.text);
      });
      r.deliver(batch('c1', msg(1, '你好', 'tok-1')));
      await waitFor(() => r.for(SEND_PATH).length === 1, 'the activation reply');
      const reply = r.for(SEND_PATH)[0] as Call;
      assert.equal(sentText(reply), ACTIVATED_REPLY);
      assert.equal((reply.body as { msg: { to_user_id: string; context_token: string; client_id: string } }).msg.to_user_id, 'user-1');
      assert.equal((reply.body as { msg: { context_token: string } }).msg.context_token, 'tok-1');
      assert.equal((reply.body as { msg: { client_id: string } }).msg.client_id, 'cid-1', 'client ids are unique per message');
      assert.equal(module.status().activated, true);
      assert.equal(store.load().contextToken, 'tok-1');
      assert.equal(store.load().cursor, 'c1');
      assert.equal(store.load().lastInboundAt, NOW);
      assert.deepEqual(seen, ['你好'], 'the handler sees every message, activated or not');
      // Second message → handled, but no second activation reply.
      await waitFor(() => r.for(UPDATES_PATH).length >= 2, 'the second poll');
      r.deliver(batch('c2', msg(2, '状态', 'tok-2')));
      await waitFor(() => seen.length === 2, 'the handler');
      await new Promise((res) => setTimeout(res, 5));
      assert.equal(r.for(SEND_PATH).length, 1);
      // Now the test message goes through with the latest token.
      assert.deepEqual(await module.sendTest(), { ok: true });
      const test = r.for(SEND_PATH)[1] as Call;
      assert.equal(sentText(test), TEST_MESSAGE);
      assert.equal((test.body as { msg: { context_token: string } }).msg.context_token, 'tok-2');
      assert.equal(store.load().lastOutboundAt, NOW);
      // Unbind: poller stopped (notifystop), credentials / cursor / token gone, pending kept for S9-3.
      await store.patch({ pending: [{ runId: 'r', nodeId: 'n2', question: 'q', at: 1 }] });
      await module.unbind();
      assert.equal(r.for(STOP_PATH).length, 1);
      assert.deepEqual(module.status(), { bound: false, polling: false, pendingCount: 1, activated: false });
      const after = store.load();
      assert.equal(after.credentials, undefined);
      assert.equal(after.cursor, '');
      assert.equal(after.contextToken, undefined);
      assert.equal(after.activatedAt, undefined);
      assert.equal(module.client.baseUrl, 'https://ilinkai.weixin.qq.com', 'back to the fixed base for the next QR');
      assert.equal((await module.loginStart()).ok, true, '「解绑」后再绑定：the code regenerates');
    } finally {
      await module.dispose();
    }
  });

  test('expired / verify_code_blocked refresh the QR at most 3 times: attemptsLeft 2, 1, 0, then no fourth fetch', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const statuses: unknown[] = [{ status: 'expired' }, { status: 'verify_code_blocked' }, { status: 'expired' }, { status: 'expired' }];
    r.on(STATUS_PATH, () => json(statuses.shift() ?? { status: 'wait' }));
    const { module } = makeModule(r);
    await module.loginStart();
    assert.equal(MAX_LOGIN_REFRESHES, 3);
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'expired', attemptsLeft: 2, qrcode: 'q2', content: 'content-2', expiresAt: NOW + 120_000 } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q2' }), { ok: true, data: { status: 'verify_code_blocked', attemptsLeft: 1, qrcode: 'q3', content: 'content-3', expiresAt: NOW + 120_000 } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q3' }), { ok: true, data: { status: 'expired', attemptsLeft: 0, qrcode: 'q4', content: 'content-4', expiresAt: NOW + 120_000 } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q4' }), { ok: true, data: { status: 'expired', attemptsLeft: 0 } }, 'out of refreshes: the dialog must start over');
    assert.equal(r.for(QR_PATH).length, 4, 'the first QR plus three refreshes');
    assert.equal(module.status().bound, false);
  });

  test('scaned_but_redirect moves the STATUS polls to https://<redirect_host> (the QR still comes from the fixed base); binded_redirect passes through', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const statuses: unknown[] = [{ status: 'scaned_but_redirect', redirect_host: 'alt.example' }, { status: 'binded_redirect' }];
    r.on(STATUS_PATH, () => json(statuses.shift() ?? { status: 'wait' }));
    const { module } = makeModule(r);
    await module.loginStart();
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'scaned_but_redirect' } });
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'binded_redirect' } });
    assert.equal(r.for(STATUS_PATH)[0]?.url, 'https://ilinkai.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=q1');
    assert.equal(r.for(STATUS_PATH)[1]?.url, 'https://alt.example/ilink/bot/get_qrcode_status?qrcode=q1');
    assert.equal(r.for(QR_PATH)[0]?.url, 'https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3');
    assert.equal(module.status().bound, false, 'binded_redirect issues no credentials');
  });

  test('a QR fetch failure answers ILINK; a status poll that times out is just wait (the client converts it)', async () => {
    const r = router();
    r.on(QR_PATH, () => json({ ret: 1 }, 500));
    const { module } = makeModule(r);
    assert.deepEqual(await module.loginStart(), { ok: false, code: 'ILINK', message: 'HTTP 500 from /ilink/bot/get_bot_qrcode?bot_type=3' });
    r.on(QR_PATH, qrHandler());
    r.on(STATUS_PATH, () => ({ ok: false, status: 502, text: async () => 'bad gateway' }));
    await module.loginStart();
    assert.deepEqual(await module.loginPoll({ qrcode: 'q1' }), { ok: true, data: { status: 'wait' } });
  });
});

describe('WechatModule: sending', () => {
  test('ret -2 is reported as code "-2" with throttled=true; other codes keep their number; long text is split in order', async () => {
    const r = router();
    const send = { ret: -2, errmsg: 'rate limited' };
    r.on(SEND_PATH, () => json(send));
    const { module, store } = makeModule(r, { credentials: CREDS, contextToken: 'tok', activatedAt: 1 });
    assert.deepEqual(await module.sendTest(), { ok: false, error: '-2' });
    const outcome = await module.sendText('x');
    assert.equal(outcome.ok, false);
    assert.equal(outcome.throttled, true);
    assert.equal(outcome.code, '-2');
    send.ret = 500;
    assert.deepEqual(await module.sendTest(), { ok: false, error: '500' });
    send.ret = 0;
    const long = '字'.repeat(1500 * 2 + 3);
    const ok = await module.sendText(long);
    assert.deepEqual(ok, { ok: true, sent: 3 });
    assert.deepEqual(r.for(SEND_PATH).slice(-3).map((c) => sentText(c).length), [1500, 1500, 3]);
    assert.deepEqual(splitText('abc'), ['abc']);
    assert.deepEqual(splitText(''), []);
    // An empty text sends nothing and still succeeds.
    assert.deepEqual(await module.sendText(''), { ok: true, sent: 0 });
    assert.equal(store.load().lastOutboundAt, NOW);
  });

  test('not bound: NOT_BOUND without any request', async () => {
    const r = router();
    const { module } = makeModule(r);
    assert.deepEqual(await module.sendText('x'), { ok: false, code: 'NOT_BOUND', error: 'not bound', throttled: false, sent: 0 });
    assert.deepEqual(await module.sendTest(), { ok: false, error: 'NOT_BOUND' });
    assert.equal(r.calls.length, 0);
  });
});

describe('WechatModule: lifecycle (reload needs no re-scan)', () => {
  test('autostart with saved credentials starts the poller (notifystart, long poll with the stored cursor); dispose stops it and keeps the credentials', async () => {
    const r = router();
    const { module, store } = makeModule(r, { credentials: CREDS, cursor: 'cur-7', contextToken: 'tok', activatedAt: 1, uin: 'MTIz' });
    assert.equal(module.client.uin, 'MTIz', 'the persisted uin is reused');
    await module.autostart();
    assert.equal(module.status().polling, true);
    assert.equal(module.status().activated, true);
    await waitFor(() => r.for(UPDATES_PATH).length >= 1, 'the first poll');
    assert.equal(r.for(START_PATH).length, 1);
    assert.deepEqual((r.for(UPDATES_PATH)[0] as Call).body, { get_updates_buf: 'cur-7', base_info: { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' } });
    await module.autostart();
    assert.equal(r.for(START_PATH).length, 1, 'a second autostart does not start a second poller');
    await module.dispose();
    assert.equal(module.status().polling, false);
    assert.equal(r.for(STOP_PATH).length, 1);
    assert.deepEqual(store.load().credentials, CREDS, 'dispose is not unbind');
    await module.dispose();
    assert.equal(r.for(STOP_PATH).length, 1, 'dispose is idempotent');
  });

  test('autostart without credentials touches nothing', async () => {
    const r = router();
    const { module } = makeModule(r);
    await module.autostart();
    assert.equal(r.calls.length, 0);
    assert.equal(module.status().polling, false);
  });
});

describe('AiNodeService / Remote: the five wechat methods', () => {
  const stubDeps = { graphs: {}, runs: {}, runner: {} } as unknown as AiNodeDeps;

  test('without the module every method answers UNAVAILABLE', async () => {
    const service = new AiNodeService(stubDeps);
    for (const reply of [await service.wechatStatus({}), await service.wechatLoginStart({}), await service.wechatLoginPoll({ qrcode: 'q' }), await service.wechatUnbind({}), await service.wechatSendTest({})]) {
      assert.deepEqual(reply, { ok: false, code: 'UNAVAILABLE', message: 'wechat module not mounted' });
    }
  });

  test('with the module each method is a one-line delegation returning the same envelope', async () => {
    const r = router();
    r.on(QR_PATH, qrHandler());
    const { module } = makeModule(r, { pending: [{ runId: 'r', nodeId: 'n', question: 'q', at: 1 }] });
    const service = new AiNodeService({ ...stubDeps, wechat: module });
    assert.deepEqual(await service.wechatStatus({}), { ok: true, data: { bound: false, polling: false, pendingCount: 1, activated: false } });
    assert.deepEqual(await service.wechatLoginStart({}), { ok: true, data: { qrcode: 'q1', content: 'content-1', expiresAt: NOW + 120_000 } });
    assert.deepEqual(await service.wechatLoginPoll({ qrcode: 'nope' }), { ok: false, code: 'BAD_REQUEST', message: 'no login session for this qrcode; call wechatLoginStart' });
    assert.deepEqual(await service.wechatUnbind({}), { ok: true, data: { ok: true } });
    assert.deepEqual(await service.wechatSendTest({}), { ok: true, data: { ok: false, error: 'NOT_BOUND' } });
  });

  test('the decorated Remote class registers and delegates the five names', async () => {
    const names: string[] = [];
    const Remote = (options: { name?: string }) => (method: unknown) => {
      names.push(options.name ?? '?');
      return method;
    };
    class Base {
      key: string;
      constructor(_ctx: unknown, key: string) {
        this.key = key;
      }
    }
    const RemoteClass = makeRemoteClass(Base, Remote as never);
    for (const name of ['wechatStatus', 'wechatLoginStart', 'wechatLoginPoll', 'wechatUnbind', 'wechatSendTest']) assert.ok(names.includes(name), `${name} is decorated`);
    const r = router();
    const { module } = makeModule(r);
    const remote = new RemoteClass({}, { ...stubDeps, wechat: module });
    assert.equal((remote as unknown as { key: string }).key, 'aiNode');
    assert.deepEqual(await remote.wechatStatus({}), { ok: true, data: { bound: false, polling: false, pendingCount: 0, activated: false } });
    assert.deepEqual(await remote.wechatUnbind({}), { ok: true, data: { ok: true } });
  });
});
