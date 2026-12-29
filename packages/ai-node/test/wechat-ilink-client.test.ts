import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  IlinkClient,
  IlinkError,
  encodeClientVersion,
  encodeUin,
  isAccountPaused,
  isThrottled,
  randomUint32,
  redactToken,
  type IlinkFetch,
  type IlinkResponseLike,
} from '../src/host/wechat/ilinkClient.ts';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
}

type Responder = (call: Call) => IlinkResponseLike | Promise<IlinkResponseLike>;

/** A fake transport that records every call and answers through `respond` (a later `respond` call replaces the current one). */
function fakeFetch(respond: Responder) {
  const calls: Call[] = [];
  let current = respond;
  const fn: IlinkFetch = async (url, init) => {
    const call: Call = { url, method: init.method, headers: { ...init.headers }, body: init.body === undefined ? undefined : JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    return current(call);
  };
  return { fn, calls, respond: (next: Responder) => { current = next; } };
}

function json(data: unknown, status = 200): IlinkResponseLike {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

const NOW = 1_700_000_000_000;
const CREDS = { bot_token: 'tok_abcdef123456', ilink_bot_id: 'bot-1', ilink_user_id: 'user-1', baseurl: 'https://ilink.example' };

function client(overrides: Partial<ConstructorParameters<typeof IlinkClient>[0]> = {}): IlinkClient {
  return new IlinkClient({ fetch: async () => json({}), now: () => NOW, random: () => 0.5, ...overrides });
}

describe('ilinkClient: headers, base_info and the bind QR (S9-1)', () => {
  test('get_bot_qrcode: POST to the fixed base with the no-auth JSON headers and ONLY local_token_list', async () => {
    const ff = fakeFetch(() => json({ qrcode: 'QR1', qrcode_img_content: 'https://example/bind' }));
    const c = new IlinkClient({ fetch: ff.fn, now: () => NOW, random: () => 0.5, baseUrl: 'https://ilink.test/' });
    const qr = await c.getBotQrcode();
    assert.deepEqual(qr, { qrcode: 'QR1', content: 'https://example/bind', expiresAt: NOW + 120_000 });
    assert.equal(ff.calls.length, 1);
    const call = ff.calls[0] as Call;
    assert.equal(call.url, 'https://ilink.test/ilink/bot/get_bot_qrcode?bot_type=3');
    assert.equal(call.method, 'POST');
    assert.deepEqual(call.body, { local_token_list: [] });
    assert.equal(call.headers['Content-Type'], 'application/json');
    assert.equal(call.headers.AuthorizationType, 'ilink_bot_token');
    assert.equal(call.headers['iLink-App-Id'], 'bot');
    assert.equal(call.headers['iLink-App-ClientVersion'], '196609', '0x00_03_00_01 as a decimal string');
    // random() = 0.5 → uint32 2147483648 → base64 of "2147483648"
    assert.equal(call.headers['X-WECHAT-UIN'], 'MjE0NzQ4MzY0OA==');
    assert.equal('Authorization' in call.headers, false, 'no bot token before binding');
    assert.equal(c.uin, 'MjE0NzQ4MzY0OA==', 'the uin is drawn once and stays stable');
  });

  test('a persisted uin is reused and base_info carries the openclaw-weixin generation + ai-node version', () => {
    const c = new IlinkClient({ fetch: async () => json({}), uin: 'MTIz' });
    assert.equal(c.uin, 'MTIz');
    assert.deepEqual(c.baseInfo(), { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' });
    assert.equal(encodeClientVersion('v3.0.1-rc.1'), '196609');
    assert.equal(encodeClientVersion('3'), '0');
    assert.equal(encodeUin(0), 'MA==');
    assert.equal(randomUint32(() => 0), 0);
    assert.equal(randomUint32(() => 0.5), 2147483648);
  });

  test('a reply without qrcode is BAD_REPLY', async () => {
    const ff = fakeFetch(() => json({ qrcode_img_content: 'x' }));
    await assert.rejects(new IlinkClient({ fetch: ff.fn }).getBotQrcode(), (error: unknown) => error instanceof IlinkError && error.code === 'BAD_REPLY');
  });
});

describe('ilinkClient: get_qrcode_status (GET, app headers only, failures = wait)', () => {
  test('maps the confirmed reply and sends qrcode + verify_code URL-encoded', async () => {
    const ff = fakeFetch(() => json({ status: 'confirmed', bot_token: 'tok', ilink_bot_id: 'b', baseurl: 'https://api.example', ilink_user_id: 'u' }));
    const status = await client({ fetch: ff.fn }).pollQrcodeStatus('QR 1', '12 34');
    assert.deepEqual(status, { status: 'confirmed', needVerifyCode: false, botToken: 'tok', botId: 'b', baseUrl: 'https://api.example', userId: 'u', redirectHost: undefined });
    const call = ff.calls[0] as Call;
    assert.equal(call.url, 'https://ilinkai.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=QR%201&verify_code=12%2034');
    assert.equal(call.method, 'GET');
    assert.deepEqual(Object.keys(call.headers).sort(), ['iLink-App-ClientVersion', 'iLink-App-Id'], 'no AuthorizationType / Authorization / UIN on the status poll');
    assert.equal(call.body, undefined);
  });

  test('without a verify code the query has only qrcode; a host override replaces the origin', async () => {
    const ff = fakeFetch(() => json({ status: 'scaned' }));
    const status = await client({ fetch: ff.fn }).pollQrcodeStatus('Q', undefined, 'https://alt.example');
    assert.equal(status.status, 'scaned');
    assert.equal((ff.calls[0] as Call).url, 'https://alt.example/ilink/bot/get_qrcode_status?qrcode=Q');
  });

  test('any status containing need_verifycode sets needVerifyCode and keeps redirect_host', async () => {
    const ff = fakeFetch(() => json({ status: 'confirmed_but_need_verifycode', redirect_host: 'h.example' }));
    const status = await client({ fetch: ff.fn }).pollQrcodeStatus('Q');
    assert.equal(status.needVerifyCode, true);
    assert.equal(status.redirectHost, 'h.example');
    ff.respond(() => json({ status: 'scaned_but_redirect' }));
    assert.equal((await client({ fetch: ff.fn }).pollQrcodeStatus('Q')).needVerifyCode, false);
  });

  test('timeout, network error and HTTP failure all resolve to wait', async () => {
    const hanging: Responder = (call) => new Promise((_, reject) => {
      call.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    });
    const ff = fakeFetch(hanging);
    const started = Date.now();
    const timedOut = await client({ fetch: ff.fn, timeouts: { qrPoll: 25 } }).pollQrcodeStatus('Q');
    assert.deepEqual(timedOut, { status: 'wait', needVerifyCode: false });
    assert.ok(Date.now() - started >= 20, 'the 8 s cap was applied (25 ms here)');
    ff.respond(() => Promise.reject(new Error('ECONNRESET')));
    assert.deepEqual(await client({ fetch: ff.fn }).pollQrcodeStatus('Q'), { status: 'wait', needVerifyCode: false });
    ff.respond(() => json({ ret: 1 }, 502));
    assert.deepEqual(await client({ fetch: ff.fn }).pollQrcodeStatus('Q'), { status: 'wait', needVerifyCode: false });
    ff.respond(() => ({ ok: true, status: 200, text: async () => '<html>' }));
    assert.deepEqual(await client({ fetch: ff.fn }).pollQrcodeStatus('Q'), { status: 'wait', needVerifyCode: false });
  });
});

describe('ilinkClient: getupdates (cursor, -14, other errors, timeout = empty)', () => {
  const msg = { message_id: 7, from_user_id: 'user-1', message_type: 1, item_list: [{ type: 1, text_item: { text: 'hi' } }], context_token: 'tok-1' };

  test('sends the previous cursor with base_info and the bearer token; maps the reply', async () => {
    const ff = fakeFetch(() => json({ ret: 0, msgs: [msg], get_updates_buf: 'next', longpolling_timeout_ms: 35000 }));
    const c = client({ fetch: ff.fn });
    c.setCredentials(CREDS);
    const result = await c.getUpdates('prev');
    assert.deepEqual(result, { ret: 0, errcode: undefined, errmsg: undefined, msgs: [msg], cursor: 'next', longpollingTimeoutMs: 35000, timedOut: false });
    const call = ff.calls[0] as Call;
    assert.equal(call.url, 'https://ilink.example/ilink/bot/getupdates', 'the credentials baseurl is the bot API origin');
    assert.deepEqual(call.body, { get_updates_buf: 'prev', base_info: { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' } });
    assert.equal(call.headers.Authorization, 'Bearer tok_abcdef123456');
    assert.equal(call.headers.AuthorizationType, 'ilink_bot_token');
    assert.equal(call.headers['X-WECHAT-UIN'], 'MjE0NzQ4MzY0OA==');
  });

  test('ret -14 (or errcode -14) throws an IlinkError that reads as "account paused"', async () => {
    const ff = fakeFetch(() => json({ ret: -14, errmsg: 'session paused' }));
    const c = client({ fetch: ff.fn });
    await assert.rejects(c.getUpdates(''), (error: unknown) => error instanceof IlinkError && error.ret === -14 && error.code === 'ILINK' && isAccountPaused(error) && !isThrottled(error));
    ff.respond(() => json({ ret: 0, errcode: -14 }));
    await assert.rejects(c.getUpdates(''), (error: unknown) => isAccountPaused(error) && error instanceof IlinkError && /errcode -14/.test(error.message));
  });

  test('other non-zero codes throw without the pause flag; HTTP / network failures carry their code', async () => {
    const ff = fakeFetch(() => json({ ret: 500, errmsg: 'boom' }));
    const c = client({ fetch: ff.fn });
    await assert.rejects(c.getUpdates(''), (error: unknown) => error instanceof IlinkError && error.ret === 500 && error.message === 'getupdates: boom' && !isAccountPaused(error));
    ff.respond(() => json({ ret: 0 }, 503));
    await assert.rejects(c.getUpdates(''), (error: unknown) => error instanceof IlinkError && error.code === 'HTTP' && error.status === 503);
    ff.respond(() => Promise.reject(new TypeError('fetch failed')));
    await assert.rejects(c.getUpdates(''), (error: unknown) => error instanceof IlinkError && error.code === 'NETWORK');
  });

  test('a timeout resolves to the EMPTY result (no cursor, timedOut)', async () => {
    const ff = fakeFetch((call) => new Promise((_, reject) => {
      call.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    const result = await client({ fetch: ff.fn, timeouts: { updates: 20 } }).getUpdates('cur');
    assert.deepEqual(result, { ret: 0, errcode: undefined, errmsg: undefined, msgs: [], cursor: '', longpollingTimeoutMs: undefined, timedOut: true });
    assert.equal(Object.keys(result).length, 7, 'the empty result carries every field');
    // An external abort (the poller stopping) is NOT a timeout: it surfaces as a network error the loop reads as "stopped".
    const controller = new AbortController();
    const pending = client({ fetch: ff.fn, timeouts: { updates: 5_000 } }).getUpdates('cur', controller.signal);
    controller.abort();
    await assert.rejects(pending, (error: unknown) => error instanceof IlinkError && error.code === 'NETWORK');
  });

  test('msgs that are not objects are dropped; a missing msgs array is empty', async () => {
    const ff = fakeFetch(() => json({ ret: 0, msgs: [msg, 'junk', null], get_updates_buf: '' }));
    assert.equal((await client({ fetch: ff.fn }).getUpdates('')).msgs.length, 1);
    ff.respond(() => json({ ret: 0 }));
    assert.deepEqual((await client({ fetch: ff.fn }).getUpdates('')).msgs, []);
  });
});

describe('ilinkClient: sendmessage / notifystart / notifystop', () => {
  test('sendmessage body follows the text builder; client_id is unique; context_token only when known', async () => {
    const ff = fakeFetch(() => json({ ret: 0, errmsg: '' }));
    const c = client({ fetch: ff.fn });
    c.setCredentials(CREDS);
    const first = await c.sendMessage({ toUserId: 'user-1', text: '你好', contextToken: 'tok-1' });
    const second = await c.sendMessage({ toUserId: 'user-1', text: 'again' });
    assert.deepEqual(first, { ret: 0, errmsg: '' });
    const body = (call: Call) => call.body as { msg: Record<string, unknown>; base_info: unknown };
    assert.deepEqual(body(ff.calls[0] as Call), {
      msg: { from_user_id: '', to_user_id: 'user-1', client_id: (body(ff.calls[0] as Call).msg.client_id as string), message_type: 2, message_state: 2, item_list: [{ type: 1, text_item: { text: '你好' } }], context_token: 'tok-1' },
      base_info: { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' },
    });
    assert.match(body(ff.calls[0] as Call).msg.client_id as string, /^[0-9a-f-]{36}$/);
    assert.notEqual(body(ff.calls[0] as Call).msg.client_id, body(ff.calls[1] as Call).msg.client_id, 'each message gets its own client_id');
    assert.equal('context_token' in body(ff.calls[1] as Call).msg, false, 'no context_token before the first inbound message');
    assert.equal((ff.calls[0] as Call).url, 'https://ilink.example/ilink/bot/sendmessage');
  });

  test('ret -2 throws as IlinkError and reads as throttled; ret 0 passes', async () => {
    const ff = fakeFetch(() => json({ ret: -2, errmsg: 'rate limited' }));
    const c = client({ fetch: ff.fn });
    c.setCredentials(CREDS);
    await assert.rejects(c.sendMessage({ toUserId: 'u', text: 'x', contextToken: 't' }), (error: unknown) => error instanceof IlinkError && error.ret === -2 && isThrottled(error) && !isAccountPaused(error));
  });

  test('notifystart / notifystop post only base_info; a non-zero ret throws', async () => {
    const ff = fakeFetch(() => json({ ret: 0, errmsg: '' }));
    const c = client({ fetch: ff.fn });
    c.setCredentials(CREDS);
    await c.notifyStart();
    await c.notifyStop();
    assert.equal((ff.calls[0] as Call).url, 'https://ilink.example/ilink/bot/msg/notifystart');
    assert.equal((ff.calls[1] as Call).url, 'https://ilink.example/ilink/bot/msg/notifystop');
    assert.deepEqual((ff.calls[0] as Call).body, { base_info: { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' } });
    ff.respond(() => json({ ret: 1 }));
    await assert.rejects(c.notifyStop(), (error: unknown) => error instanceof IlinkError && error.ret === 1);
  });
});

describe('ilinkClient: credentials move the bot API origin; helpers', () => {
  test('setCredentials uses baseurl when it is an http(s) URL, resets to the fixed base on unbind', async () => {
    const ff = fakeFetch(() => json({ ret: 0 }));
    const c = new IlinkClient({ fetch: ff.fn, baseUrl: 'https://ilink.test' });
    assert.equal(c.baseUrl, 'https://ilink.test');
    c.setCredentials({ ...CREDS, baseurl: 'https://api.example/' });
    assert.equal(c.baseUrl, 'https://api.example');
    assert.equal(c.hasCredentials, true);
    await c.getUpdates('');
    assert.equal((ff.calls[0] as Call).url, 'https://api.example/ilink/bot/getupdates');
    c.setCredentials({ ...CREDS, baseurl: 'not a url' });
    assert.equal(c.baseUrl, 'https://ilink.test', 'a malformed baseurl keeps the fixed base');
    c.setCredentials(undefined);
    assert.equal(c.baseUrl, 'https://ilink.test');
    assert.equal(c.hasCredentials, false);
  });

  test('redactToken keeps only the first 6 characters', () => {
    assert.equal(redactToken('abcdef123456'), 'abcdef…');
    assert.equal(redactToken(undefined), '(none)');
  });
});
