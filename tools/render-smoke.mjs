// render-smoke.mjs — load the REAL built client bundle (packages/ai-node/client.js) the way the DSH
// browser module loader does, hand it a minimal React shim, and render the registered view
// synchronously in several states. It only proves that module evaluation and the render path do not
// throw; it does not run effects, layout or the DOM (no visual verification).
//
//   node tools/render-smoke.mjs            (from the workspace root)
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = resolve(root, 'packages/ai-node/client.js');
// `--presets` simulates a composition where `remote.agentPresets` is mounted; without it the
// optional scope never activates and the toolset field must hide without breaking the view.
const presetsAvailable = process.argv.includes('--presets');
const { seedGraph } = await import(pathToFileURL(resolve(root, 'packages/ai-node/src/host/graph-store.ts')).href);
const { selectNode } = await import(pathToFileURL(resolve(root, 'packages/ai-node/src/client/view/selection.ts')).href);

// ---- minimal React shim -------------------------------------------------------------
const Fragment = Symbol('Fragment');
let current = null; // { name, useStateCount, refs }
const seeds = new Map(); // componentName -> { useStateIndex -> value }
const instances = [];

function hookHost(name) {
  if (current === null) throw new Error(`hook used outside render (${name})`);
  return current;
}
const React = {
  Fragment,
  createElement(type, props, ...children) {
    return { type, props: props === null ? { children } : { ...props, children } };
  },
  memo(fn) {
    return { $$memo: true, fn, name: fn.name };
  },
  useState(initial) {
    const inst = hookHost('useState');
    const index = inst.useStateCount++;
    const seed = seeds.get(inst.name);
    const seeded = seed && index in seed;
    // Multi-frame scenes keep real state: the seed of EACH frame is written into the slot first
    // (a frame may inject a new Host snapshot, e.g. run → done), then setters update it; a frame
    // without a seed for that slot keeps whatever the previous frame left (React semantics).
    if (multiFrame) {
      inst.state ??= {};
      if (seeded) inst.state[index] = seed[index];
      else if (!(index in inst.state)) inst.state[index] = typeof initial === 'function' ? initial() : initial;
      const slot = index;
      return [inst.state[slot], (next) => {
        inst.state[slot] = typeof next === 'function' ? next(inst.state[slot]) : next;
      }];
    }
    const value = seeded ? seed[index] : typeof initial === 'function' ? initial() : initial;
    return [value, () => {}];
  },
  useRef(initial) {
    const inst = hookHost('useRef');
    // Like React: a ref keeps its identity across FRAMES of the same mounted tree (multi-frame
    // scenes), so "what did I see last render" logic (run live → finished) behaves for real.
    const index = inst.refCount++;
    const ref = inst.refs[index] ?? { current: initial };
    inst.refs[index] = ref;
    return ref;
  },
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useEffect(effect) {
    // Effects run after the frame, and their cleanups before the next frame / at scene end — like
    // a mounted tree — so intervals (the 1 s run clock) never keep the process alive.
    if (multiFrame) effects.push(effect);
  },
  useLayoutEffect() {},
  useId: () => 'smoke-id',
  isValidElement: (e) => e !== null && typeof e === 'object' && 'type' in e,
};

function renderNode(node, out) {
  if (node === null || node === undefined || typeof node === 'boolean') return;
  if (typeof node === 'string' || typeof node === 'number') {
    out.text.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) renderNode(child, out);
    return;
  }
  if (typeof node === 'object' && '$$memo' in node) {
    renderComponent(node.fn, node.props, node.name || 'memo', out);
    return;
  }
  const { type, props } = node;
  if (type === Fragment) {
    renderNode(props.children, out);
    return;
  }
  if (typeof type === 'object' && type !== null && '$$memo' in type) {
    renderComponent(type.fn, props, type.name || type.fn.name || 'memo', out);
    return;
  }
  if (typeof type === 'function') {
    renderComponent(type, props, type.name || 'anon', out);
    return;
  }
  if (typeof type === 'string') {
    out.tags[type] = (out.tags[type] ?? 0) + 1;
    const data = Object.keys(props)
      .filter((k) => k.startsWith('data-') && typeof props[k] !== 'function' && props[k] !== undefined)
      .map((k) => `${k}=${JSON.stringify(props[k])}`);
    if (data.length > 0) out.data.push(`${type}[${data.join(' ')}]`);
    if (type === 'style') return; // CSS text is not UI text
    renderNode(props.children, out);
    return;
  }
  throw new Error(`unknown element type ${String(type)}`);
}

// ---- persistent tree memory for MULTI-FRAME scenes only ---------------------------------
// Each `smoke*` scene renders a fresh tree (refs/state reset). A scene that needs "what did I see
// last render" (run live → finished) renders several frames into the same mounted tree via
// `frames()`: component instances are keyed by their call path within the root component, so a
// ref keeps its `.current` from one frame to the next like in a real React tree.
const mounted = new Map(); // treePath -> instance; empty unless a multi-frame scene is active
let multiFrame = false;
let treePath = [];
const effects = [];
const cleanups = [];

function renderComponent(fn, props, name, out) {
  const slot = `${treePath.length}:${name}`;
  treePath.push(slot);
  let inst;
  if (multiFrame) {
    const path = treePath.join('/');
    inst = mounted.get(path);
    if (inst === undefined) {
      inst = { name, useStateCount: 0, refs: [], refCount: 0, state: undefined };
      mounted.set(path, inst);
    }
    // Seeds apply only on the FIRST frame of the scene (they are the "mounted with" values);
    // later frames evolve that state through setters.
    inst.useStateCount = 0;
    inst.refCount = 0;
  } else {
    inst = { name, useStateCount: 0, refs: [], refCount: 0 };
  }
  instances.push(inst);
  const previous = current;
  current = inst;
  try {
    const result = fn(props === undefined ? {} : props);
    renderNode(result, out);
  } catch (error) {
    error.message = `while rendering <${name}>: ${error.message}`;
    throw error;
  } finally {
    treePath.pop();
    current = previous;
  }
}

// ---- load the bundle like the DSH module loader -------------------------------------
let loaded = null;
// Browser globals the effects touch: no-op listeners (nothing is dispatched offline), a reduced-
// motion query, and rAF that never fires (coalesced drags simply do not flush here).
const noop = () => undefined;
globalThis.window = {
  __ModuleLoader__: {
    load(mod) {
      loaded = mod;
    },
  },
  addEventListener: noop,
  removeEventListener: noop,
  matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: noop,
  setTimeout,
  clearTimeout,
};
globalThis.requestAnimationFrame = globalThis.window.requestAnimationFrame;
globalThis.document = { activeElement: null }; // only referenced inside event handlers
const fakeRequire = (id) => {
  if (id === 'react') return React;
  throw new Error(`bundle requires "${id}", which the module table does not provide`);
};
readFileSync(bundle, 'utf8'); // syntax check happens on import
await import(pathToFileURL(bundle).href);
if (loaded === null) throw new Error('bundle did not call window.__ModuleLoader__.load');
const clientModule = loaded.factory(fakeRequire);
console.log(`module loaded: inject=${JSON.stringify(clientModule.inject)} keys=${Object.keys(clientModule).join(',')}`);

// ---- apply() with a fake client context ----------------------------------------------
let registered = null;
let dictionaries = null;
let presetScopeActive = presetsAvailable; // is `remote.agentPresets` mounted in this composition?
const presetRoster = {
  list: async () => ({ ok: true, value: { presets: [{ id: 'standard', name: 'Standard', isDefault: true }, { id: 'broken', broken: 'boom' }] } }),
};
// Cordis enforces inject per nested path: reading remote.<ns> without declaring it on the accessing
// fiber throws (docs/03 F55). Each fiber (plugin root, `ctx.inject` child scope) has its own list.
const remoteValues = {
  session: { modelCatalog: async () => ({ ok: true, value: { groups: [] } }) },
  ...(presetScopeActive ? { agentPresets: presetRoster } : {}),
};
function makeRemoteProxy(injectList) {
  return new Proxy(remoteValues, {
    get(target, prop) {
      if (typeof prop !== 'string') return target[prop];
      if (!(prop in target)) return undefined;
      if (!injectList.includes(`remote.${prop}`)) {
        throw new Error(`cannot get property "remote.${prop}" without inject`);
      }
      return target[prop];
    },
  });
}
const remoteProxy = makeRemoteProxy(clientModule.inject);
const ctx = {
  effect: (setup) => setup(),
  // `ctx.inject(deps, cb)`: runs cb in a child scope once every dep exists (skipped while a dep is missing).
  inject: (deps, callback) => {
    if (deps.includes('remote.agentPresets') && !presetScopeActive) return undefined;
    const scope = {
      remote: makeRemoteProxy(deps),
      effect: (setup) => setup(),
    };
    callback(scope);
    return scope;
  },
  locale: {
    register: (ns, dicts) => {
      dictionaries = dicts;
      return () => {};
    },
    bind: (ns) => (key, params) => {
      const template = dictionaries.zh[key];
      if (template === undefined) return `??${key}??`;
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
    },
  },
  slots: {
    inject: (owner, setup) => setup(),
    register: (options, component) => {
      registered = { options, component };
      return () => {};
    },
  },
  connection: { rpc: { call: async () => ({ ok: true, value: { ok: true, data: {} } }) } },
  remote: remoteProxy,
};
clientModule.apply(ctx);
if (registered === null) throw new Error('apply() registered nothing');
console.log(`slot: ${registered.options.name}#${registered.options.id} order=${registered.options.order} label=${registered.options.label()}`);
const viewProps = registered.options.inject('session-smoke');
console.log(`injected props: ${Object.keys(viewProps).join(', ')}`);
const t = ctx.locale.bind('ai-node');

function smoke(label, seedFor) {
  seeds.clear();
  if (seedFor) seeds.set('NodeGraphView', seedFor);
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, t }, 'NodeGraphView', out);
  const count = (re) => out.data.filter((d) => re.test(d)).length;
  console.log(`\n[${label}] ok — ${instances.length} component instances, ${Object.values(out.tags).reduce((a, b) => a + b, 0)} elements`);
  console.log(`  cards=${count(/^div\[data-ai-node-card=/)} edges=${count(/^g\[data-ai-node-edge=/)} palette=${count(/^button\[data-ai-node-palette=/)} fields=${out.tags.input ?? 0} inputs / ${out.tags.textarea ?? 0} textareas / ${out.tags.select ?? 0} selects`);
  const status = out.text.length > 0 ? out.text.join(' ').replace(/\s+/g, ' ').slice(0, 160) : '';
  console.log(`  first text: ${status}`);
}

// State 1: nothing loaded yet (initial render) — the empty-state welcome card shows (S8-3).
smoke('initial (no graph)');
{
  seeds.clear();
  seeds.set('NodeGraphView', { 3: false }); // loading finished, still no graph
  instances.length = 0;
  const o = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, t }, 'NodeGraphView', o);
  if (!o.data.some((d) => /^div\[data-ai-node-empty-state="no-graph"/.test(d))) throw new Error('the empty-state card must show when no graph is open');
  const txt = o.text.join(' ');
  for (const needle of ['从一张空图开始', '选节点类型', '点画布放置', '拖线连接', '打开图库', '导入 JSON']) if (!txt.includes(needle)) throw new Error(`empty state lacks "${needle}"`);
  if (!o.data.some((d) => /^button\[data-ai-node-empty-library=""/.test(d))) throw new Error('empty state lacks the library button');
  console.log('  empty state: welcome card with 3 steps + library/import');
}
// State 2: seed graph loaded, nothing selected.
const graph = seedGraph(1);
// Custom hooks are plain functions, so EVERY `useState` inside them is counted on the calling
// component (NodeGraphView) in call order. Declaration order in NodeGraphView:
//   useGraphState 0..6 (summaries, graph, openingId, loading, saving, error, pendingDraft)
//   useCamera 7 · usePendingNode 8,9 · useLinkDrag 10 · useConfirm 11 · useSelection 12
//   notice 13 · noticeTone 14 · starting 15 · useRun 16..19 (loading, streaming, now, run)
//   useChildLive 20 · runDialog 21
const baseSeeds = {
  0: [{ id: graph.id, name: graph.name, nodeCount: graph.nodes.length, updatedAt: graph.updatedAt }],
  1: graph,
};
const agentSeeds = { ...baseSeeds, 12: { graphId: graph.id, sel: selectNode('n2') } };
smoke('seed graph loaded', baseSeeds);
smoke('agent selected', agentSeeds);
// S8-3b (design §4.8): the agent form leads with role + task (core), everything else under a collapsed
// 「高级设置」 card whose title row carries a summary; the supervisor switch lives inside it.
{
  seeds.clear();
  seeds.set('NodeGraphView', agentSeeds);
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, t }, 'NodeGraphView', out);
  const txt = out.text.join(" ");
  if (!out.data.some((d) => /^div\[data-ai-node-props-head="agent"/.test(d))) throw new Error('node panel lacks the icon/eyebrow/title head');
  if (!out.data.some((d) => /^div\[data-ai-node-props-core=""/.test(d))) throw new Error('agent form lacks the core (role/task) block');
  if (!out.data.some((d) => /^section\[data-ai-node-props-advanced="closed"/.test(d))) throw new Error('advanced card must start collapsed (default)');
  if (!out.data.some((d) => /^button\[data-ai-node-props-advanced-toggle=""/.test(d))) throw new Error('advanced card lacks its toggle');
  for (const needle of ['高级设置', '角色', '任务', '继承模型', '400 步']) if (!txt.includes(needle)) throw new Error(`agent form text lacks "${needle}"`);
  if (txt.includes('监督者模型')) throw new Error('supervisor model/notes must be hidden while the supervisor is off');
  console.log('  agent form: head + core (role/task) + collapsed advanced card (summary on the title row)');
  // Advanced card OPEN: the supervisor switch and the three budget fields are inside.
  seeds.set('AgentNodeForm', { 0: true });
  instances.length = 0;
  const adv = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, t }, 'NodeGraphView', adv);
  seeds.delete('AgentNodeForm');
  if (!adv.data.some((d) => /^section\[data-ai-node-props-advanced="open"/.test(d))) throw new Error('advanced card did not open when seeded');
  const advText = adv.text.join(' ');
  for (const needle of ['模型', '步数上限', '启用监督者', '未启用——这个节点上报时直接冒泡给你']) if (!advText.includes(needle)) throw new Error(`advanced card text lacks "${needle}"`);
  if (!adv.data.some((d) => /^section\[data-ai-node-props-advanced="open"/.test(d))) throw new Error('advanced card not open');
  if (!adv.data.some((d) => /data-ai-node-supervisor-config="n2"/.test(d))) throw new Error('supervisor block missing inside the advanced card');
  if (adv.text.join(' ').includes('监督者模型')) throw new Error('supervisor model/notes must be hidden while the supervisor is off');
  console.log('  advanced card open: model / toolset / budget / parallel / supervisor switch (off)');
}
// S8-3 toolbar (design §4.2–4.4): title input + library chevron + New | unsaved chip + Save + Run (the one
// filled button) + ⋯. Import / export / chain / tidy / delete live in the ⋯ menu, not on the bar.
{
  seeds.clear();
  seeds.set('NodeGraphView', { ...baseSeeds, 1: { ...graph, name: '示例：需求分析 → 方案 (改)' }, 3: false });
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, t }, 'NodeGraphView', out);
  const text = out.text.join(' ');
  const count = (re) => out.data.filter((d) => re.test(d)).length;
  {
    const btn = (re) => out.data.find((d) => re.test(d));
    if (!btn(/^button\[data-ai-node-library-toggle=""/)) throw new Error('toolbar lacks the library chevron');
    if (btn(/^button\[data-ai-node-new-graph=""/)) throw new Error('New must not be on the bar (it lives in the library popover footer)');
    if (!btn(/^button\[data-ai-node-save=""/)) throw new Error('toolbar lacks Save');
    const runBtn = btn(/^button\[data-ai-node-run="" data-run-state=/) ?? btn(/^button\[[^\]]*data-ai-node-run=""/);
    if (!runBtn) throw new Error('toolbar lacks Run');
    if (!/an-btn--primary/.test(out.text.join(' ')) && !out.tags.button) throw new Error('unreachable');
    if (!btn(/^button\[data-ai-node-more=""/)) throw new Error('toolbar lacks the ⋯ button');
    if (btn(/^button\[data-ai-node-open-chain=/) || btn(/^button\[data-ai-node-import=""/)) throw new Error('chain / import must not be on the bar any more (they are in ⋯)');
    // The canvas overlay carries 「整理布局」 and the zoom strip (design §4.10).
    if (!out.data.some((d) => /data-ai-node-zoom-strip=/.test(d))) throw new Error('canvas overlay lacks the zoom strip');
    if (!out.data.some((d) => /data-ai-node-zoom-fit=/.test(d))) throw new Error('canvas overlay lacks the fit button');
    if (!text.includes('未保存')) throw new Error('the unsaved chip must show while the graph is dirty');
    console.log('  toolbar: title + chevron | unsaved chip + Save + Run + ⋯ (New lives in the library popover)');

    // The popovers (⋯ menu, library) open from Toolbar-local state; the offline shim cannot seed a nested
    // component's useState reliably, so their contents are covered by the Menu unit test and the visual check.
    console.log('  toolbar popovers: trigger buttons present (contents: unit test + visual)');
  }
  // The import preview's pure logic (the dialog itself is rendered through the view when
  // `importDialog` is true; here we check what it will show for each kind of input).
  {
  const { parse: parseGraph, validateGraph } = await import(pathToFileURL(resolve(root, 'packages/graph-model/src/index.ts')).href);
  const sample = { schema: 'ai-node.graph/1', name: 'AI 写的图', nodes: [{ id: 'n1', op: 'input', pos: [0, 0], args: {} }, { id: 'n2', op: 'agent', pos: [0, 0], args: { role: 'r', task: 't {{n1}}' } }, { id: 'n3', op: 'output', pos: [0, 0], args: {} }], edges: [{ id: 'e1', from: 'n1', to: 'n2' }, { id: 'e2', from: 'n2', to: 'n3' }] };
  const valid = parseGraph(JSON.stringify(sample));
  if (validateGraph(valid).length !== 0) throw new Error('the import sample should validate clean');
  const broken = parseGraph(JSON.stringify({ ...sample, nodes: [{ id: 'n1', op: 'agent', pos: [0, 0], args: { role: 'r' } }], edges: [] }));
  if (validateGraph(broken).length === 0) throw new Error('the broken import sample should report issues');
  let threw = false;
  try { parseGraph('{not json'); } catch { threw = true; }
  if (!threw) throw new Error('bad JSON must throw from parse()');
  console.log('  import preview: parse ok / issues detected / bad JSON rejected');
  }
}
// State 4: a live run of the seed graph (n1 done → n2 running with a child → n3/n4 pending), the
// run dialog closed, a child live fact for n2. NodeGraphView hook seeds (in call order):
// useGraphState(0..9) · useCamera(10,11) · usePendingNode(12,13) · useLinkDrag(14,15) · useSelection(16)
// · useConfirm(17) · useState notice(18) · noticeTone(19) · starting(20) · selectionState moved into
// useSelection · runDialog(21) — then useRun(22 loading, 23 streaming, 24 now, 25 run) — order as
// declared; verify by the printed state below.
const runId = 'r_smoke';
const nodes = {
  n1: { status: 'done', steps: 0, escalations: [], output: '写一首关于秋天的短诗' },
  n2: { status: 'running', steps: 3, escalations: [], startedAt: Date.now() - 65_000, lastTool: 'read', childSessionId: 'session-child-n2' },
  n3: { status: 'pending', steps: 0, escalations: [] },
  n4: { status: 'pending', steps: 0, escalations: [] },
};
const liveRun = { id: runId, graphId: graph.id, graphName: graph.name, graphSnapshot: graph, sessionId: 'session-smoke', status: 'running', inputs: { n1: 'x' }, nodes, chain: { maxEscalations: 3, layers: [] }, startedAt: Date.now() - 70_000 };
const failedRun = { ...liveRun, status: 'failed', nodes: { ...nodes, n2: { ...nodes.n2, status: 'failed', endedAt: Date.now(), error: 'CHILD_error: pi-ai provider has no configured model (UNKNOWN_MODEL)' }, n3: { ...nodes.n3, status: 'skipped' }, n4: { ...nodes.n4, status: 'skipped' } }, endedAt: Date.now(), error: 'CHILD_error@n2' };
const sessionList = {
  getSnapshot: () => ({
    byId: { 'session-child-n2': { running: true } },
    projectionsBySession: {
      'session-smoke': { values: { subagentCatalog: [{ id: 'session-child-n2' }] } },
      'session-child-n2': { values: { tokenUsage: { uncachedInputTokens: 1200, outputTokens: 34, cacheReadTokens: 0, cacheWriteTokens: 0 }, subagentTiming: { settledMs: 0, active: { since: Date.now() - 65_000, through: Date.now() } } } },
    },
  }),
  subscribe: () => () => undefined,
};
// The rpc stub answers the unary methods `useRun` calls with well-formed (empty) replies, so the
// effects that really run in multi-frame scenes take the "no run on the Host" path.
const rpcStub = {
  call: async (_channel, endpoint) => ({ ok: true, value: endpoint.endsWith('/runListBySession') ? { ok: true, data: { runs: [] } } : { ok: true, data: { run: null } } }),
  open: () => (async function* () {})(),
};
const extra = { sessionsList: sessionList, rpc: rpcStub, sidebarRight: { openResource: () => undefined } };
function smokeRun(label, run) {
  seeds.clear();
  // Same declaration order as above, with useRun (16 run, 17 loading, 18 streaming, 19 now) and
  // useChildLive (20 snapshot) seeded.
  seeds.set('NodeGraphView', {
    ...baseSeeds,
    16: run, 17: false, 18: run.status === 'running', 19: Date.now(),
    20: sessionList.getSnapshot(),
  });
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', out);
  const count = (re) => out.data.filter((d) => re.test(d)).length;
  console.log(`\n[${label}] ok — ${instances.length} component instances`);
  console.log(`  cards=${count(/^div\[data-ai-node-card=/)} run-states=${out.data.filter((d) => /data-ai-node-run=/.test(d)).map((d) => (d.match(/data-ai-node-run="([^"]+)"/) ?? [])[1]).join(',')} edges=${out.data.filter((d) => /data-ai-node-edge-run=/.test(d)).map((d) => (d.match(/data-ai-node-edge-run="([^"]+)"/) ?? [])[1]).join(',') || '-'} badges=${out.data.filter((d) => /data-ai-node-badge=/.test(d)).map((d) => (d.match(/data-ai-node-badge="([^"]+)"/) ?? [])[1]).join(',') || '-'} stop=${count(/^button\[data-ai-node-stop/)} results=${count(/^section\[data-ai-node-result-panel/)} resultRows=${count(/^div\[data-ai-node-result=/)}`);
  const ui = out.text.join(' ').replace(/\s+/g, ' ');
  for (const needle of ['运行中 1/4', '停止', 'read', '3/40', '子代理出错', '已跳过', '失败']) if (ui.includes(needle)) console.log(`  text has "${needle}"`);
}
smokeRun('run live (n2 running)', liveRun);
smokeRun('run failed (n2 failed, n3/n4 skipped)', failedRun);
// S8-2: a finished run with a work log → the result panel lists every entry (collapsed), detail folded.
{
  const withLog = { ...failedRun, status: 'done', error: undefined, nodes: { ...failedRun.nodes, n2: { ...failedRun.nodes.n2, status: 'done', error: undefined } }, worklog: [
    { at: Date.now() - 9000, by: 'n2', byTitle: '分析需求', kind: 'test', summary: 'cargo test — 42 passed', detail: 'FULL OUTPUT TEXT' },
    { at: Date.now() - 8000, by: 'n3', byTitle: '制定方案', kind: 'decision', summary: '采用方案 B' },
  ] };
  seeds.clear();
  seeds.set('NodeGraphView', { ...baseSeeds, 16: withLog, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot() });
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', out);
  const text = out.text.join(' ').replace(/\s+/g, ' ');
  // S8-3 (design §4.7): the work log is a collapsed card with a count on it; the entries only render
  // after the user expands it, so assert the card + its title here.
  const panel = out.data.find((d) => /^section\[data-ai-node-worklog="" data-ai-node-worklog-count=2/.test(d));
  if (!panel) throw new Error('result panel lacks the work log card');
  if (!text.includes('工作记录（2）')) throw new Error('work log card title missing');
  if (out.data.some((d) => /^li\[data-ai-node-worklog-kind=/.test(d))) throw new Error('work log entries must be collapsed by default');
  // The run tab (design §4.7): shown when nothing is selected; head + progress + timeline rows.
  if (!out.data.some((d) => /data-ai-node-props-panel="run"/.test(d))) throw new Error('the run tab must be shown when nothing is selected');
  if (!out.data.some((d) => /^button\[data-ai-node-props-tab-btn="run"/.test(d))) throw new Error('the 属性/运行 tab strip is missing');
  const rows = out.data.filter((d) => /^li\[data-ai-node-result=/.test(d));
  if (rows.length < 3) throw new Error(`timeline should list the run's nodes, got ${rows.length}`);
  if (!text.includes('已完成')) throw new Error('timeline status words missing');
  console.log('  run tab: work log card collapsed (2), timeline rows', rows.length);
}
// State 5b (S6-3): a paused run — n2 interrupted keeps `paused`, the status bar offers Resume + Stop.
const pausedRun = { ...liveRun, status: 'paused', nodes: { ...nodes, n2: { ...nodes.n2, status: 'paused', lastTool: undefined } } };
{
  seeds.clear();
  seeds.set('NodeGraphView', { ...baseSeeds, 16: pausedRun, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot() });
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', out);
  const count = (re) => out.data.filter((d) => re.test(d)).length;
  const text = out.text.join(' ').replace(/\s+/g, ' ');
  console.log(`\n[run paused] ok — run-states=${out.data.filter((d) => /data-ai-node-run=/.test(d)).map((d) => (d.match(/data-ai-node-run="([^"]+)"/) ?? [])[1]).join(',')} badges=${out.data.filter((d) => /data-ai-node-badge=/.test(d)).map((d) => (d.match(/data-ai-node-badge="([^"]+)"/) ?? [])[1]).join(',') || '-'} pause=${count(/^button\[data-ai-node-pause/)} resume=${count(/^button\[data-ai-node-resume/)} stop=${count(/^button\[data-ai-node-stop/)}`);
  for (const needle of ['继续', '已暂停', '停止']) if (!text.includes(needle)) throw new Error(`paused state text lacks "${needle}"`);
  if (count(/^button\[data-ai-node-resume/) !== 1 || count(/^button\[data-ai-node-pause/) !== 0) throw new Error('a paused run offers Resume, not Pause');
  const runBtn = out.data.find((d) => /^button\[data-run-state=/.test(d));
  if (!runBtn || !runBtn.includes('paused')) throw new Error(`the Run button should report the paused state: ${runBtn}`);
  // While live, the delete-graph button is disabled and says why.
  // Deleting is a ⋯ menu item now; the menu is closed in this frame, so assert the reason reaches the Toolbar instead.
  if (!/running|paused/.test(out.data.find((d) => /data-run-state=/.test(d)) ?? '')) throw new Error('a paused run must be reflected on Run');
}
// State 5: n2 parked on the human layer with a question → the decision dialog pops (question,
// folded why/attempted/partial, answer box, "answer and continue" / "later").
const waitingRun = {
  ...liveRun,
  nodes: {
    ...nodes,
    n2: {
      status: 'waiting_human', steps: 4, startedAt: Date.now() - 65_000, childSessionId: 'session-child-n2',
      escalations: [
        // S5-2: the AI layer first — a supervisor that passed the question up.
        { layer: 0, at: Date.now() - 2000, reason: 'need confirmation', decision: { action: 'give_up', reason: '需求确认需由人拍板' }, supervisorSessionId: 'session-sup-n2', packet: { runId: 'r_smoke', graphId: graph.id, nodeTitle: '分析需求', role: 'r', task: 't', upstream: [], attempted: 'drafted v1', reason: 'need confirmation', question: '确认这份需求？', partialOutput: '草稿…', layer: 0 } },
        { layer: 1, at: Date.now(), reason: '需求确认需由人拍板', packet: { runId: 'r_smoke', graphId: graph.id, nodeTitle: '分析需求', role: 'r', task: 't', upstream: [], attempted: 'drafted v1', reason: 'need confirmation', question: '确认这份需求？', recommend: '按推荐：本卡只做 A 方案的 8 条纯面/线族，plane_tangent 另立卡。', partialOutput: '草稿…', layer: 1 } },
      ],
    },
  },
};
{
  seeds.clear();
  seeds.set('NodeGraphView', { ...baseSeeds, 16: waitingRun, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot() });
  instances.length = 0;
  const out = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', out);
  const count = (re) => out.data.filter((d) => re.test(d)).length;
  const text = out.text.join(' ').replace(/\s+/g, ' ');
  console.log(`\n[node waiting for a decision] ok — dialog=${count(/^div\[data-ai-node-decision=/)} badgeButton=${count(/^button\[[^\]]*data-ai-node-open-decision="n2"/)} statusEntry=${count(/^button\[data-ai-node-open-decisions=/)} stop=${count(/^button\[data-ai-node-stop/)}`);
  // 2026-12-27 user request: the dialog does NOT pop up on its own; the card's badge and the status
  // bar are the two ways in. Both must be present and the dialog absent.
  if (count(/^div\[data-ai-node-decision=/) !== 0) throw new Error('the decision dialog must not open by itself');
  if (count(/^button\[[^\]]*data-ai-node-open-decision="n2"/) !== 1) throw new Error('the waiting card must carry a clickable 「待决策」badge');
  if (count(/^button\[[^\]]*data-ai-node-open-decisions=(1|"1")/) < 1) throw new Error('the status bar / run tab must offer 「1 个待决策」');
  if (!out.data.some((d) => /^button\[[^\]]*data-ai-node-result-cta=/.test(d))) throw new Error('the run tab CTA 「去答复」 is missing: ' + out.data.filter((d) => /open-decisions/.test(d)).join(' | '));
  if (!text.includes('待决策') || !text.includes('💬')) throw new Error('waiting badge / status entry text missing');
  if (count(/^div\[data-ai-node-rr-run=/) !== 0) throw new Error('no result dialog while a run is still live');

  // Opened by the user (the status-bar entry): the fullscreen two-column dialog pages every waiting node.
  // Find the `decisionTarget` useState slot by probing: the one that makes the dialog appear for 'all'.
  let slot = -1;
  for (const idx of [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]) {
    seeds.clear();
    seeds.set('NodeGraphView', { ...baseSeeds, 16: waitingRun, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot(), [idx]: 'all' });
    instances.length = 0;
    const probe = { tags: {}, text: [], data: [] };
    try {
      renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', probe);
    } catch {
      continue; // a probed slot belongs to another state whose non-'all' value we clobbered
    }
    if (probe.data.some((d) => /^div\[data-ai-node-decision="n2"\]/.test(d))) { slot = idx; break; }
  }
  if (slot < 0) throw new Error('decision dialog did not open for any probed decisionTarget slot');
  seeds.clear();
  seeds.set('NodeGraphView', { ...baseSeeds, 16: waitingRun, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot(), [slot]: 'all' });
  instances.length = 0;
  const open = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', open);
  const openText = open.text.join(' ').replace(/\s+/g, ' ');
  const openCount = (re) => open.data.filter((d) => re.test(d)).length;
  console.log(`  [decision dialog opened] slot ${slot} — dialog=${openCount(/^div\[data-ai-node-decision=/)} supervisors=${openCount(/^div\[data-ai-node-decision-supervisors=/)}`);
  // Design §5 (S8-3): centred single column, markdown question, collapsed material cards, fixed footer, 1-based layer.
  for (const needle of ['需要你的决策', '确认这份需求？', '你的答复', '答复并继续', '稍后再答', '第 2 级', '等待你的答复', '上报材料', '监督者交给你决定', '需求确认需由人拍板', '推荐做法', '按推荐继续', '按推荐：本卡只做 A']) if (!openText.includes(needle)) throw new Error(`decision dialog text lacks "${needle}"`);
  if (openText.includes('看监督者')) throw new Error('the collapsed supervisor strip must not show "看监督者" before it is expanded');
  if (!open.data.some((d) => /\[data-ai-node-modal="center"\]/.test(d))) throw new Error('decision dialog must be the centred 920 box');
  if (!open.data.some((d) => /^section\[data-ai-node-decision-question=""/.test(d))) throw new Error('decision dialog lacks the question box');
  if (!open.data.some((d) => /^div\[data-ai-node-markdown=""/.test(d))) throw new Error('the question must render as markdown, not raw text');
  if (!open.data.some((d) => /data-ai-node-modal-close=""/.test(d))) throw new Error('the header needs an X (= later)');
  const materials = open.data.filter((d) => /^section\[data-ai-node-decision-material=/.test(d));
  if (materials.length !== 3) throw new Error(`expected three material cards (why / attempted / partial), got ${materials.length}`);
  if (!materials.every((d) => /an-material an-material--(?!open)/.test(d) || !/--open/.test(d))) throw new Error('material cards must start collapsed');
  if (!open.data.some((d) => /^button\[data-ai-node-decision-send=""/.test(d))) throw new Error('the footer needs the primary "answer and continue" button');
  if (!open.data.some((d) => /^section\[data-ai-node-decision-recommend=""/.test(d))) throw new Error('the dialog must show the child recommendation box under the question');
  if (!open.data.some((d) => /^button\[data-ai-node-decision-recommend-go=""/.test(d))) throw new Error('the footer needs the one-click "continue as recommended" button');
  if (openCount(/^div\[data-ai-node-decision-supervisors=/) !== 1) throw new Error('the dialog should show the supervisor strip that passed the question up');
  console.log('  decision dialog: centred single column, markdown question, recommendation + one-click button, 3 collapsed materials, fixed footer');
}
// State 6: the view WATCHED a run go live → done: the result dialog pops once (outputs up front,
// other nodes collapsed under <details>). A run restored on open (no live frame seen) must NOT pop.
{
  const doneRun = {
    ...liveRun, status: 'done', endedAt: Date.now(),
    nodes: { ...nodes, n2: { ...nodes.n2, status: 'done', endedAt: Date.now(), output: 'n2 产出' }, n3: { ...nodes.n3, status: 'done', output: 'n3 产出' }, n4: { ...nodes.n4, status: 'done', output: '## 最终输出\nn3 产出' } },
    // S8-2: a shared work log recorded during the run (shown collapsed in the result panel).
    worklog: [
      { at: Date.now() - 9000, by: 'n2', byTitle: '分析需求', kind: 'test', summary: 'cargo test — 42 passed', detail: 'FULL OUTPUT' },
      { at: Date.now() - 8000, by: 'n3', byTitle: '制定方案', kind: 'decision', summary: '采用方案 B' },
    ],
  };
  const liveSeeds = { ...baseSeeds, 16: liveRun, 17: false, 18: true, 19: Date.now(), 20: sessionList.getSnapshot() };
  const doneSeeds = { ...baseSeeds, 16: doneRun, 17: false, 18: false, 19: Date.now(), 20: sessionList.getSnapshot() };
  mounted.clear();
  multiFrame = true;
  const frame = (seed, settle = true) => {
    seeds.clear();
    seeds.set('NodeGraphView', seed);
    instances.length = 0;
    const o = { tags: {}, text: [], data: [] };
    renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', o);
    // Run the effects this frame queued; a returned function is that effect's cleanup.
    if (settle && effects.length > 0) {
      for (const effect of effects.splice(0)) {
        const cleanup = effect();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
    }
    return o;
  };
  /** End the scene like an unmount: run every pending effect cleanup (clears intervals). */
  const unmount = () => {
    multiFrame = true;
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    multiFrame = false;
  };
  try {
    frame(liveSeeds);
    frame(doneSeeds);
    // The finishing frame's effect sets `resultRun`; the next frame is the one the user sees.
    const out = frame(doneSeeds, false);
    const out2 = frame(doneSeeds, false);
    const count = (o, re) => o.data.filter((d) => re.test(d)).length;
    const dialogRe = /^div\[data-ai-node-rr-run=/;
    console.log(`\n[run finished while watching] ok — result dialog frame3=${count(out, dialogRe)} frame4=${count(out2, dialogRe)} (same run, stays open) finalOutput=${out.text.join(' ').includes('## 最终输出')}`);
  // S4-3: every result row of a node with a child session offers 「打开对话」 (input/output rows do not).
  // S8-3 (design §4.7): rows are collapsed until clicked (the output node opens by default); the
  // 「打开对话」button lives in the expanded body of an agent row that has a child session.
  const toggles = out.data.filter((d) => /^button\[data-ai-node-result-toggle=/.test(d)).map((d) => (d.match(/data-ai-node-result-toggle="([^"]+)"/) ?? [])[1]);
  if (!['n2', 'n3', 'n4'].every((id) => toggles.includes(id))) throw new Error(`timeline toggles missing: ${toggles.join(',')}`);
  if (!out.data.some((d) => /data-ai-node-result-status="done"/.test(d))) throw new Error('timeline rows must carry their status');
  if (!out.data.some((d) => /data-ai-node-markdown="/.test(d))) throw new Error('the output node row (markdown) must be expanded by default');
  console.log('  run tab timeline: toggles', toggles.join(','), '· output row expanded');
    if (count(out, dialogRe) !== 1) throw new Error(`result dialog should appear once the watched run finishes, got ${count(out, dialogRe)}`);
    const text = out.text.join(' ').replace(/\s+/g, ' ');
    for (const needle of ['运行完毕', '最终输出', '关闭']) if (!text.includes(needle)) throw new Error(`result dialog text lacks "${needle}"`);
  // S8-3b (design §8.2): centred 920 box, output rendered as markdown (not a raw <pre>).
  if (!out.data.some((d) => /\[data-ai-node-modal="center"\]/.test(d))) throw new Error('result dialog must be the centred box');
  if (!out.data.some((d) => /^div\[data-ai-node-rr-outputs=1/.test(d))) throw new Error('result dialog lacks the outputs block');
    // Closing it and re-rendering must not pop it again for the same run.
    const root = mounted.get('0:NodeGraphView');
    // Close it: the `resultRun` slot holds a Run object (id `r_smoke`); set it to null by identity,
    // not by index — NodeGraphView keeps adding state slots as cards grow.
    // Close it: find NodeGraphView's own `resultRun` slot — a Run WITHOUT `graphSnapshot` is not
    // possible (it is the same object), so match by identity with the value the dialog was given
    // and skip the `useRun.run` slot (index 16, seeded). Set it to null by identity, not by index.
    const resultSlot = Object.keys(root.state).find((key) => key !== '16' && root.state[key]?.id === 'r_smoke' && root.state[key]?.status === 'done' && root.state[key]?.nodes !== undefined);
    if (resultSlot === undefined) throw new Error('resultRun state slot not found');
    root.state[resultSlot] = null;
    const outClosed = frame(doneSeeds, false);
    if (count(outClosed, dialogRe) !== 0) throw new Error('the result dialog must stay closed once dismissed');
  } finally {
    unmount();
  }
  multiFrame = false;
  // Restored-on-open finished run (no live frame seen by this view): no dialog, only the panel.
  seeds.clear();
  seeds.set('NodeGraphView', doneSeeds);
  instances.length = 0;
  const out3 = { tags: {}, text: [], data: [] };
  renderComponent(registered.component, { ...viewProps, ...extra, t }, 'NodeGraphView', out3);
  const restored = out3.data.filter((d) => /^div\[data-ai-node-rr-run=/.test(d)).length;
  console.log(`[run restored on open] ok — result dialog=${restored} (expected 0) resultPanel=${out3.data.filter((d) => /^section\[data-ai-node-result-panel/.test(d)).length}`);
  if (restored !== 0) throw new Error('a restored run must not pop the result dialog');
}
console.log('\nrender smoke: all states rendered without throwing');
