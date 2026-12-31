// apply-smoke.mjs — run the REAL built Host bundle's `apply()` against a Cordis-like context that
// enforces the same inject guard as the real one (docs/03 F55/F61): reading `ctx.<service>` for a
// name outside the accessing fiber's inject list throws, while `ctx.get(name)` is an optional lookup.
// Then drive the subagent seam end to end with a scripted subagent double.
//
//   node tools/apply-smoke.mjs            (from the workspace root)
//
// It proves module evaluation + apply wiring + the serial loop do not throw; it does not run DSH.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = resolve(root, 'packages/ai-node/index.js');
const bundleText = readFileSync(bundle, 'utf8');

// ---- the bundle is ESM and resolves DSH modules through dsh-modules.ts' anchors; none exist in
// plain Node, so give it an anchor: a fake install dir with a node_modules tree holding stand-ins.
const installDir = resolve(root, '.spike/apply-smoke-install');
const fakePkg = resolve(installDir, 'node_modules/@deepseek-ai/x');
const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
rmSync(installDir, { recursive: true, force: true });
mkdirSync(fakePkg, { recursive: true });
writeFileSync(resolve(fakePkg, 'package.json'), '{ "name": "@deepseek-ai/x" }');
const standIns = {
  '@deepseek-ai/dsh-storage-domain': `
    export function defineDomain(spec) { return spec; }
    export function domainTable(schema) { return { schema }; }
  `,
  '@deepseek-ai/dsh-typert-protocol': `
    export class TypertRemoteService { constructor(ctx, key, options) { this.ctx = ctx; this.key = key; this.options = options; } }
    export function Remote() { return () => undefined; }
  `,
};
for (const [name, code] of Object.entries(standIns)) {
  const dir = resolve(installDir, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js', exports: './index.js' }));
  writeFileSync(resolve(dir, 'index.js'), code);
}
// dsh-modules.ts reads process.argv[2] (the install root) and requires it to end with "dsh".
const dshRoot = resolve(installDir, 'dsh');
mkdirSync(resolve(dshRoot, 'node_modules'), { recursive: true });
// symlink the stand-ins under the dsh root's node_modules via junction-free copy
const { cpSync } = await import('node:fs');
mkdirSync(resolve(dshRoot, 'node_modules'), { recursive: true });
cpSync(resolve(installDir, 'node_modules'), resolve(dshRoot, 'node_modules'), { recursive: true });
mkdirSync(resolve(dshRoot, 'node_modules/zod'), { recursive: true });
writeFileSync(resolve(dshRoot, 'node_modules/zod/package.json'), JSON.stringify({ name: 'zod', type: 'module', main: 'index.js' }));
writeFileSync(resolve(dshRoot, 'node_modules/zod/index.js'), `
  // Minimal chainable zod stand-in: enough for z.object/z.string/z.number/z.record/z.literal(...).
  const make = (kind) => {
    const api = { _kind: kind, optional: () => api, _prop: undefined };
    return new Proxy(api, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string') return undefined;
        // z.string() / z.object({...}) / z.number() / z.record(k, v) / z.literal(v)
        return (...args) => make(prop, args);
      },
    });
  };
  export const z = make('z');
`);
process.argv[2] = dshRoot;

// ---- Cordis-like context with the inject guard -------------------------------------
class Ctx {
  constructor(services, injectList, bus, parent) {
    this.services = services;
    this.injectList = injectList;
    this.bus = bus;
    this.parent = parent;
    this.disposers = [];
  }
  makeProxy() {
    const ctx = this;
    return new Proxy(ctx, {
      get(target, prop) {
        if (typeof prop !== 'string' || prop in target) return Reflect.get(target, prop, target);
        if (!target.injectList.includes(prop)) throw new Error(`cannot get property "${prop}" without inject`);
        return target.services[prop];
      },
    });
  }
  effect(setup, label) {
    const dispose = setup();
    this.disposers.push({ dispose, label });
    return dispose;
  }
  inject(deps, callback) {
    if (deps.some((name) => this.services[name] === undefined)) return { state: 'pending' };
    const child = new Ctx(this.services, [...this.injectList, ...deps], this.bus, this);
    try {
      callback(child.makeProxy());
    } catch (error) {
      console.error(`[smoke] inject scope ${JSON.stringify(deps)} threw: ${error.message}`);
      threw.push(`${deps.join(',')}: ${error.message}`);
      throw error;
    }
    this.disposers.push({ dispose: () => child.disposeAll(), label: `inject ${deps.join(',')}` });
    return { state: 'active', ctx: child };
  }
  on(name, listener) {
    const set = this.bus.get(name) ?? new Set();
    set.add(listener);
    this.bus.set(name, set);
    return () => set.delete(listener);
  }
  get(name) {
    return this.services[name];
  }
  plugin(Plugin, config) {
    // Same shape as the real mount: `ctx.plugin(RemoteClass, deps)` — the class takes (ctx, deps).
    const instance = new Plugin(this.makeProxy(), config);
    this.disposers.push({ dispose: () => instance.dispose?.(), label: 'plugin' });
    // Cordis returns a fiber that is also promise-like (`then` settles after loading).
    const fiber = { service: instance, then: (onFulfilled) => Promise.resolve(fiber).then(onFulfilled) };
    return fiber;
  }
  disposeAll() {
    for (const { dispose } of this.disposers.splice(0).reverse()) void dispose?.();
  }
}
const threw = [];

// ---- services: a scripted subagent seam ----------------------------------------------
const bus = new Map();
const spawned = [];
/** S11-3: the next activation hangs until cancelled (a run in flight when the plugin unloads). */
let hangNext = false;
const subagents = {
  async startActivation(spec) {
    // S11-5: whether this child's prompt carries the queue's batch context block.
    spawned.push({ name: spec.name, label: spec.label, agentOptions: spec.agentOptions, batch: JSON.stringify(spec.prompt ?? spec.user ?? '').includes('# 批量上下文') });
    const hang = hangNext;
    hangNext = false;
    const agent = {
      id: spec.childId,
      options: { provider: 'glmxx', model: 'glm-5.4' },
      cancel: () => undefined,
    };
    agent.ctx = new Ctx({ tools: {}, systemPrompt: { section: () => () => undefined } }, ['tools', 'systemPrompt'], bus, null);
    for (const listener of bus.get('agent/created') ?? []) await listener({ agent });
    return {
      childId: spec.childId,
      name: spec.name,
      result: hang ? new Promise(() => undefined) : new Promise((resolveResult) => setTimeout(() => resolveResult({
        output: [{ type: 'text', text: 'final' }],
        structured: { outcome: 'done', text: `out:${spec.label}`, reason: '', attempted: '', partial: '' },
        stopReason: 'completed',
      }), 5)),
      dispose: async () => undefined,
    };
  },
  interrupt: () => undefined,
};
const llm = {
  listProviders: () => [{ id: 'glmxx', name: 'glmxx' }, { id: 'longcat', name: 'LongCat2.5' }],
  listModels: async (providerId) => (providerId === 'longcat' ? [{ id: 'LongCat-2.6-Flash-Preview', name: 'LongCat' }] : [{ id: 'glm-5.4', name: 'glm-5.4' }]),
};
const memoryTables = new Map();
const storageDomain = {
  open: async (spec) => ({
    table: (name) => {
      const key = `${spec.name}.${name}`;
      if (!memoryTables.has(key)) memoryTables.set(key, new Map());
      const map = memoryTables.get(key);
      return { get: (k) => map.get(k), entries: () => map.entries(), size: map.size, put: async (k, v) => void map.set(k, v), delete: async (k) => map.delete(k) };
    },
    close: async () => undefined,
  }),
};
const parentAgent = { id: 'session-orch', options: { provider: 'glmxx', model: 'glm-5.4' }, cancel: () => undefined, ctx: new Ctx({}, [], bus, null) };
const services = { storageDomain, subagents, agents: { get: (id) => (id === parentAgent.id ? parentAgent : undefined) }, llm, tools: { register: () => () => undefined } };

// ---- S9-1: a BOUND WeChat ClawBot state in `ai_node_wechat` + a fake global fetch -------------
// The poller must start with the plugin (notifystart, then a parked getupdates like the real long
// poll) and send notifystop when the storage scope is disposed. Nothing here reaches the network.
memoryTables.set('ai_node_wechat.state', new Map([['state', {
  schema: 'ai-node.wechat/1', updatedAt: 0,
  state: { credentials: { bot_token: 'tok_applysmoke', ilink_bot_id: 'bot-smoke', ilink_user_id: 'user-smoke', baseurl: 'https://ilink.example' }, uin: 'MTIz', cursor: '', dedupe: [], pending: [] },
}]]));
const wechatCalls = [];
globalThis.fetch = async (url, init = {}) => {
  const path = new URL(String(url)).pathname;
  wechatCalls.push(`${init.method ?? 'GET'} ${path}${init.headers?.Authorization ? ' [auth]' : ''}`);
  if (path.endsWith('/getupdates')) {
    return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
  }
  return new Response(JSON.stringify({ ret: 0, errmsg: '' }), { status: 200 });
};

// ---- load the real Host bundle and apply ---------------------------------------------
const mod = await import(pathToFileURL(bundle).href + `?smoke=${Date.now()}`);
const rootCtx = new Ctx(services, [], bus, null);
mod.apply(rootCtx.makeProxy());
// let the async storage scope settle
for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
console.log(`scopes: ${rootCtx.disposers.map((d) => d.label).join(' | ')}`);
const remote = mod.getRemote();
if (remote === undefined) throw new Error('Remote was not mounted');

// WeChat (S9-1): the poller started with the plugin, the Remote answers, and a test send without a
// context token is refused with a code (never a crash).
for (let i = 0; i < 60 && !wechatCalls.some((c) => c.endsWith('/getupdates')); i++) await new Promise((r) => setTimeout(r, 5));
console.log(`wechat: ${wechatCalls.join(' → ') || '(no calls)'}`);
if (!wechatCalls.includes('POST /ilink/bot/msg/notifystart [auth]')) throw new Error('the wechat poller did not start with the plugin (notifystart missing)');
if (!wechatCalls.some((c) => c.endsWith('/getupdates [auth]'))) throw new Error('the wechat poller did not long-poll getupdates');
const wechatStatus = await remote.wechatStatus({});
if (!wechatStatus.ok || !wechatStatus.data.bound || !wechatStatus.data.polling) throw new Error(`wechatStatus should report bound + polling: ${JSON.stringify(wechatStatus)}`);
const wechatTest = await remote.wechatSendTest({});
if (!wechatTest.ok || wechatTest.data.ok !== false || wechatTest.data.error !== 'NO_CONTEXT') throw new Error(`wechatSendTest before any inbound message should answer NO_CONTEXT: ${JSON.stringify(wechatTest)}`);
const wechatLogin = await remote.wechatLoginStart({});
if (wechatLogin.ok || wechatLogin.code !== 'ALREADY_BOUND') throw new Error(`wechatLoginStart while bound must be ALREADY_BOUND: ${JSON.stringify(wechatLogin)}`);
console.log(`wechat remote: status=${JSON.stringify(wechatStatus.data)} sendTest=${JSON.stringify(wechatTest.data)} loginStart=${wechatLogin.code}`);

// Run the seed graph end to end through the Remote face (what the Client's runStart reaches).
const graphs = await remote.graphList({});
const graphId = graphs.ok ? graphs.data.graphs[0]?.id : undefined;
if (graphId === undefined) throw new Error('seed graph missing');
const graph = await remote.graphGet({ graphId });
const inputId = graph.ok ? graph.data.graph.nodes.find((node) => node.op === 'input')?.id : undefined;
const started = await remote.runStart({ graphId, inputs: inputId === undefined ? {} : { [inputId]: 'a poem about autumn' }, sessionId: parentAgent.id });
if (!started.ok) throw new Error(`runStart refused: ${started.code} ${started.message}`);
for (let i = 0; i < 60 && spawned.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
for (let i = 0; i < 40; i++) {
  const current = await remote.runGet({ runId: started.data.run.id });
  if (current.ok && current.data.run.status !== 'running') break;
  await new Promise((r) => setTimeout(r, 5));
}
const run = await remote.runGet({ runId: started.data.run.id });
const nodes = run.ok ? Object.fromEntries(Object.entries(run.data.run.nodes).map(([id, n]) => [id, `${n.status}${n.output ? `:${n.output.slice(0, 40)}` : ''}${n.error ? `!${n.error}` : ''}`])) : {};
console.log(`run ${run.ok ? `${run.data.run.status} ${JSON.stringify(nodes)}` : run.code} · spawned=${JSON.stringify(spawned.map((s) => ({ name: s.name, agentOptions: s.agentOptions })))}`);

// ---- S11-3: a requirement queue's run in flight when the plugin unloads is resumed by the scheduler ----
// Create a queue through the Remote, make its first item hang, unload the plugin (the run is paused
// `by the system`), apply again on a fresh root over the same storage, and watch the scheduler resume
// that very run (same run id, fresh child) and carry on with the second item — nobody pressed 继续.
const queueCreated = await remote.queueCreate({ sessionId: parentAgent.id, graphId, onFailure: 'skip', prefix: '源项目：smoke' });
if (!queueCreated.ok) throw new Error(`queueCreate refused: ${queueCreated.code} ${queueCreated.message}`);
const queueId = queueCreated.data.queue.id;
hangNext = true;
const added = await remote.queueAddItem({ queueId, text: '需求 A\n需求 B' });
if (!added.ok || added.data.queue.items.length !== 2) throw new Error(`queueAddItem: ${JSON.stringify(added)}`);
let interrupted;
for (let i = 0; i < 60; i++) {
  const listed = await remote.queueList({ sessionId: parentAgent.id });
  interrupted = listed.ok ? listed.data.queues[0]?.items.find((item) => item.state === 'running') : undefined;
  if (interrupted !== undefined) break;
  await new Promise((r) => setTimeout(r, 5));
}
if (interrupted?.runId === undefined) throw new Error('the first requirement never started a run');
const spawnedBefore = spawned.length;
const inputEcho = (await remote.runGet({ runId: interrupted.runId }));
if (!inputEcho.ok || inputEcho.data.run.inputs[inputId] !== '源项目：smoke\n\n需求 A' || inputEcho.data.run.origin?.queueId !== queueId) throw new Error(`the queue run must carry prefix + item and its origin: ${JSON.stringify(inputEcho.ok ? inputEcho.data.run.inputs : inputEcho)}`);
rootCtx.disposeAll();
for (let i = 0; i < 60 && !wechatCalls.includes('POST /ilink/bot/msg/notifystop [auth]'); i++) await new Promise((r) => setTimeout(r, 5));
const rootCtx2 = new Ctx(services, [], bus, null);
mod.apply(rootCtx2.makeProxy());
for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
const remote2 = mod.getRemote();
if (remote2 === undefined) throw new Error('Remote was not mounted after the reload');
let afterReload;
for (let i = 0; i < 80; i++) {
  const listed = await remote2.queueList({ sessionId: parentAgent.id });
  afterReload = listed.ok ? listed.data.queues[0] : undefined;
  if (afterReload !== undefined && afterReload.items.every((item) => item.state === 'done')) break;
  await new Promise((r) => setTimeout(r, 10));
}
const states = (afterReload?.items ?? []).map((item) => `${item.title}:${item.state}`).join(' ');
console.log(`queue after reload: ${states} · resumed run ${afterReload?.items[0]?.runId === interrupted.runId ? 'kept' : 'CHANGED'} · new children ${spawned.length - spawnedBefore}`);
if (!afterReload || afterReload.items[0]?.state !== 'done' || afterReload.items[1]?.state !== 'done') throw new Error(`the queue did not finish both requirements after the reload: ${states}`);
if (afterReload.items[0]?.runId !== interrupted.runId) throw new Error('the interrupted requirement must keep its run (resumed), not start a second one');
// The seed graph has two agent nodes: A's resumed run re-runs its interrupted node then the second one, B's run runs both → four children.
if (spawned.length - spawnedBefore !== 4) throw new Error(`expected four fresh children after the reload (A's two nodes + B's two), got ${spawned.length - spawnedBefore}`);
if (spawned.slice(0, 2).some((s) => s.batch)) throw new Error('a hand-started run must not carry the batch context block');
if (!spawned.slice(spawnedBefore).every((s) => s.batch)) throw new Error(`every child of a queue's run must carry the batch context block: ${JSON.stringify(spawned.slice(spawnedBefore).map((s) => [s.name, s.batch]))}`);
const secondRunChild = spawned[spawnedBefore + 2];
if (!secondRunChild || !String(secondRunChild.name).includes('n2')) throw new Error(`expected B's first node at ${spawnedBefore + 2}, got ${JSON.stringify(spawned.slice(spawnedBefore).map((s) => s.name))}`);
const runsAfter = await remote2.runListBySession({ sessionId: parentAgent.id });
if (!runsAfter.ok || runsAfter.data.runs.length !== 3) throw new Error(`expected three runs (manual, A, B), got ${runsAfter.ok ? runsAfter.data.runs.length : runsAfter.code}`);
rootCtx2.disposeAll();
console.log(`threw: ${JSON.stringify(threw)}`);
// The wechat disposer is async: the parked getupdates is aborted, the loop settles, notifystop goes out.
for (let i = 0; i < 60 && !wechatCalls.includes('POST /ilink/bot/msg/notifystop [auth]'); i++) await new Promise((r) => setTimeout(r, 5));
if (!wechatCalls.includes('POST /ilink/bot/msg/notifystop [auth]')) throw new Error('disposing the storage scope did not stop the wechat poller (notifystop missing)');
console.log(`wechat after dispose: ${wechatCalls.join(' → ')}`);
rmSync(installDir, { recursive: true, force: true });
if (threw.length > 0) process.exit(1);
if (!run.ok || run.data.run.status !== 'done') {
  console.error('apply smoke: run did not finish done');
  process.exit(1);
}
console.log('apply smoke: done');
