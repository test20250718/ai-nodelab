/**
 * S0-2 capability probe (disposable). Host-only, zero dependencies, plain ESM.
 *
 * On activation it runs ONE child spawn under the configured parent session's live Agent and
 * records every observable fact into `config.resultsPath` (incrementally, so a crash still
 * leaves partial evidence):
 *   U1  does a Host-initiated local child enter the parent catalog?  → listDescendants(parent)
 *   U2  agentOptions / child model settings                                   → child agent.options
 *   U3  register a tool on the child in `agent/created` (serial, before first step) → probe_ping
 *   U9  agent/pre-step count, tools/result observation, subagent/start|end payloads
 *   +   outputSchema → result.structured
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const inject = ['subagents', 'agents'];

/**
 * RESOLUTION PROBE (S0-2 finding): a linked package resolves bare `@deepseek-ai/*` imports from
 * ITS OWN directory (plugin-manager README: "Linked packages use that checkout's dependencies and
 * peers"), so `import '@deepseek-ai/dsh-typert-protocol'` fails with ERR_MODULE_NOT_FOUND. We must
 * locate the running installation and import the SAME module instances DSH already loaded.
 * Candidates, tried in order; the first that works is recorded.
 */
async function loadTypertProtocol(log) {
  const candidates = [];
  // Preferred anchor: the Host is launched as `electron <desktop-host>/lib/index.js <installRoot>`
  // so argv[2] names `...\app.asar\dsh`, whose node_modules/@deepseek-ai holds every shipped package.
  const installRoot = process.argv[2];
  if (installRoot && /[\\/]dsh$/.test(installRoot)) candidates.push({ key: 'argv[2]', anchor: `${installRoot}/node_modules/@deepseek-ai/x/package.json` });
  const install = process.env.DSH_INSTALL_DIR;
  if (install) candidates.push({ key: 'env:DSH_INSTALL_DIR', anchor: `${install}/package.json` });
  if (process.env.DSH_PROFILE_DIR) candidates.push({ key: 'env:DSH_PROFILE_DIR', anchor: `${process.env.DSH_PROFILE_DIR}/package.json` });
  // Fallback: a stack frame from inside a DSH module names its file under app.asar.
  const frame = (new Error().stack ?? '').split('\n').find((line) => /app\.asar|node_modules[\\/]@deepseek-ai/.test(line));
  if (frame) {
    const match = frame.match(/\((file:\/\/[^)]+?)[\\/]node_modules[\\/]@deepseek-ai[\\/][^\\/]+[\\/]/);
    if (match) candidates.push({ key: 'stack-frame', anchor: `${match[1]}/node_modules/@deepseek-ai/x/package.json` });
  }
  for (const candidate of candidates) {
    try {
      const req = createRequire(candidate.anchor);
      const resolved = req.resolve('@deepseek-ai/dsh-typert-protocol');
      const mod = await import(pathToFileURL(resolved).href);
      log({ key: candidate.key, anchor: candidate.anchor, resolved, ok: typeof mod.TypertRemoteService === 'function' && typeof mod.Remote === 'function' });
      return mod;
    } catch (error) {
      log({ key: candidate.key, anchor: candidate.anchor, error: String(error?.message ?? error).slice(0, 300) });
    }
  }
  return undefined;
}

/**
 * U8: a Host Remote that third-party code can call without generated Typert artifacts (SRC mode).
 * Wire endpoint = `<namespace>/<method>` = `aiNodeProbe/ping`.
 *
 * `Remote` is a standard (TC39) METHOD decorator: `decorator(method, context)` with
 * `context = { kind: 'method', name, static, private, access }` (confirmed in dsh-subagent's
 * compiled `__esDecorate(..., { kind: "method", ... })`). Node does not parse `@` syntax, so the
 * probe applies it by hand; the TypeScript plugin will let esbuild lower the decorator instead.
 */
/**
 * Standard TypeScript 5.x decorator-lowering helpers (verbatim from DSH's compiled output,
 * e.g. dsh-subagent/lib/index.js). `Remote` is a standard METHOD decorator that also adds an
 * INSTANCE initializer (`addMarkerInitializer` reads `Object.getPrototypeOf(this)`), so the class
 * must be built the way the compiler emits it: `static {}` block + a leading field that runs the
 * collected initializers with `this` bound to the instance. In the TypeScript plugin, esbuild
 * lowers `@Remote` into exactly this shape automatically.
 */
function __runInitializers(thisArg, initializers, value) {
  const useValue = arguments.length > 2;
  for (let i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
  return useValue ? value : void 0;
}

function __esDecorate(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
  function accept(f) {
    if (f !== void 0 && typeof f !== 'function') throw new TypeError('Function expected');
    return f;
  }
  const kind = contextIn.kind, key = kind === 'getter' ? 'get' : kind === 'setter' ? 'set' : 'value';
  const target = !descriptorIn && ctor ? contextIn['static'] ? ctor : ctor.prototype : null;
  const descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
  let _, done = false;
  for (let i = decorators.length - 1; i >= 0; i--) {
    const context = {};
    for (const p in contextIn) context[p] = p === 'access' ? {} : contextIn[p];
    for (const p in contextIn.access) context.access[p] = contextIn.access[p];
    context.addInitializer = function (f) {
      if (done) throw new TypeError('Cannot add initializers after decoration has completed');
      extraInitializers.push(accept(f || null));
    };
    const result = (0, decorators[i])(kind === 'accessor' ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
    if (kind === 'accessor') {
      if (result === void 0) continue;
      if (result === null || typeof result !== 'object') throw new TypeError('Object expected');
      if (_ = accept(result.get)) descriptor.get = _;
      if (_ = accept(result.set)) descriptor.set = _;
      if (_ = accept(result.init)) initializers.unshift(_);
    } else if (_ = accept(result)) if (kind === 'field') initializers.unshift(_);
    else descriptor[key] = _;
  }
  if (target) Object.defineProperty(target, contextIn.name, descriptor);
  done = true;
}

/** Build the Remote service class the way the compiler emits a decorated class. */
function makeProbeRemote(TypertRemoteService, Remote) {
  const _instanceExtraInitializers = [];
  let _ping_decorators;
  return class ProbeRemote extends TypertRemoteService {
    static {
      _ping_decorators = [Remote({ name: 'ping' })];
      __esDecorate(this, null, _ping_decorators, {
        kind: 'method', name: 'ping', static: false, private: false,
        access: { has: (obj) => 'ping' in obj, get: (obj) => obj.ping },
      }, null, _instanceExtraInitializers);
    }
    __initializers = __runInitializers(this, _instanceExtraInitializers);
    constructor(ctx) { super(ctx, 'aiNodeProbe'); }
    async ping(text) { return { ok: true, echo: text, at: new Date().toISOString(), pid: process.pid }; }
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const brief = (value) => {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text.length > 1500 ? text.slice(0, 1500) + '…' : text;
  } catch (error) {
    return `<unserializable: ${String(error)}>`;
  }
};

export function apply(ctx, config) {
  const results = { startedAt: new Date().toISOString(), pid: process.pid, steps: [] };
  const flush = () => {
    try {
      mkdirSync(dirname(config.resultsPath), { recursive: true });
      writeFileSync(config.resultsPath, JSON.stringify(results, null, 2));
    } catch (error) {
      console.error('[ai-node-probe] cannot write results', error);
    }
  };
  const step = (name, data = {}) => {
    const entry = { at: new Date().toISOString(), name, ...data };
    results.steps.push(entry);
    flush();
    console.log(`[ai-node-probe] ${name} ${brief(data)}`);
    return entry;
  };

  const disposers = [];
  ctx.effect(() => () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose(); } catch (error) { console.error('[ai-node-probe] disposer threw', error); }
    }
    step('unloaded', {});
  });

  // Identities reserved for the probe's children, so `agent/created` can recognise each one
  // before any step runs. Filled by the main sequence below (listeners only fire later).
  const probeChildIds = new Set();
  const perChild = new Map();

  // ---- U3 / U9: per-agent hooks installed from the serial `agent/created` listener ----
  ctx.on('agent/created', async ({ agent, source }) => {
    if (!probeChildIds.has(agent.id)) return;
    const child = { preSteps: 0, toolResults: 0, lastTool: undefined };
    perChild.set(agent.id, child);
    const facts = {
      id: agent.id,
      source: typeof source === 'object' ? Object.keys(source) : source,
      status: agent.status,
      options: agent.options,                                   // U2: effective child model settings
      hasCtxTools: typeof agent.ctx?.tools?.register === 'function',
      hasCtxOn: typeof agent.ctx?.on === 'function',
    };
    step('agent/created(child)', facts);
    try {
      // U9: step counter on the child's own context. `agent/pre-step` is a WATERFALL:
      // a listener that does not own the decision must `return next()` (practices.md #16),
      // otherwise the loop reads `.kind` of undefined and the child errors on its first step.
      agent.ctx.on('agent/pre-step', (payload, next) => {
        child.preSteps += 1;
        if (child.preSteps <= 3 || child.preSteps % 10 === 0) step('agent/pre-step(child)', { id: agent.id.slice(-6), stepIndex: payload.step, turn: payload.turn });
        return next();
      });
      agent.ctx.on('tools/result', (exec, result) => {
        child.toolResults += 1;
        child.lastTool = exec?.name;
        step('tools/result(child)', { id: agent.id.slice(-6), name: exec?.name, resultKeys: result ? Object.keys(result) : null, isError: result?.isError ?? null });
      });
      // U3: a tool that exists only for this child, registered before its first step.
      const dispose = agent.ctx.tools.register({
        name: 'probe_ping',
        description: 'Probe tool. Call it exactly once with the text you were given, then finish.',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string', description: 'The text to echo back.' } },
          required: ['text'],
        },
        output: {
          schema: { type: 'object', properties: { echo: { type: 'string' } }, required: ['echo'] },
          render: (_args, value) => [{ type: 'text', text: value.echo }],
        },
        async execute(args) {
          step('probe_ping(called)', { id: agent.id.slice(-6), args });
          return { echo: args.text };
        },
      });
      disposers.push(dispose);
      step('probe_ping(registered)', { id: agent.id.slice(-6), disposer: typeof dispose });
    } catch (error) {
      step('child-hooks(error)', { message: String(error?.message ?? error), code: error?.code });
    }
  });

  // ---- lifecycle observation (root-scoped listeners see the whole tree) ----
  ctx.on('subagent/start', (info) => step('subagent/start', { info }));
  ctx.on('subagent/end', (info) => step('subagent/end', { info: { ...info, lastAssistantMessage: brief(info.lastAssistantMessage) } }));
  // Failure detail: agent-scoped events reach a root listener; keep only the probe's own children.
  const isProbeChild = (agent) => typeof agent?.id === 'string' && probeChildIds.has(agent.id);
  ctx.on('agent/error', ({ agent, turn, step: stepIndex, error }) => {
    if (!isProbeChild(agent)) return;
    step('agent/error(child)', { turn, stepIndex, message: String(error?.message ?? error), code: error?.code, errorName: error?.name, data: brief(error?.data ?? error?.details ?? null) });
  });
  ctx.on('agent/request-error', ({ agent, turn, step: stepIndex, provider, failure, retryPolicy }) => {
    if (!isProbeChild(agent)) return;
    step('agent/request-error(child)', { turn, stepIndex, provider, failure: brief(failure), retryPolicy: brief(retryPolicy) });
  });
  ctx.on('agent/status', ({ agent, status }) => {
    if (!isProbeChild(agent)) return;
    step('agent/status(child)', { status: typeof status === 'object' ? status : String(status) });
  });

  // ---- U8: mount the Remote service; the Client half calls `aiNodeProbe/ping` through ctx.connection.rpc ----
  void (async () => {
    try {
      step('process-facts', {
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('DSH_'))),
        cwd: process.cwd(),
        argv: process.argv.slice(0, 3),
        stack: (new Error().stack ?? '').split('\n').slice(0, 5),
        node: process.versions.node,
        electron: process.versions.electron,
      });
      const protocol = await loadTypertProtocol((data) => step('resolve(typert-protocol)', data));
      if (protocol === undefined) { step('remote(unavailable)', { reason: 'no resolution anchor worked' }); return; }
      const ProbeRemote = makeProbeRemote(protocol.TypertRemoteService, protocol.Remote);
      const mounted = ctx.plugin(ProbeRemote);
      step('remote(mounted)', { via: 'ctx.plugin', typeofMounted: typeof mounted, sameBaseAsSubagents: ctx.subagents instanceof protocol.TypertRemoteService });
      disposers.push(() => { try { mounted?.dispose?.(); } catch { /* plugin disposal owns it */ } });
    } catch (error) {
      step('remote(mount-error)', { message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 600) });
    }
  })();

  // ---- main: three variants, each a fresh child, to isolate what breaks ----
  const variants = [
    { key: 'A-plain' },
    { key: 'B-outputSchema', outputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    { key: 'C-maxTokens400', agentOptions: { maxTokens: 400 } },
  ];
  void (async () => {
    try {
      if (config.spawn === false) { step('spawn(skipped)', { reason: 'config.spawn=false' }); return; }
      await sleep(1500);
      const parent = ctx.agents.get(config.sessionId);
      const roster = ctx.agents.list().map((agent) => ({ id: agent.id, status: agent.status }));
      step('parent-lookup', { sessionId: config.sessionId, found: parent !== undefined, status: parent?.status, options: parent?.options, rosterSize: roster.length });
      if (parent === undefined) { step('abort', { reason: 'parent agent not found' }); return; }

      for (const variant of variants) {
        const id = `session-${randomUUID()}`;
        probeChildIds.add(id);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 240_000);
        try {
          const activation = await ctx.subagents.startActivation({
            provider: 'spawn',
            label: `ai-node S0-2 probe ${variant.key}`,
            childId: id,
            prompt: [{
              type: 'text',
              text: variant.outputSchema
                ? 'You are a probe. Do exactly this: 1) call the tool `probe_ping` once with text "ping-from-probe"; 2) then submit your final structured result with text set to "probe-complete". Do not use any other tool.'
                : 'You are a probe. Do exactly this: 1) call the tool `probe_ping` once with text "ping-from-probe"; 2) then reply with the single word DONE. Do not use any other tool.',
            }],
            parent,
            signal: controller.signal,
            delivery: 'caller',
            ...(variant.agentOptions ? { agentOptions: variant.agentOptions } : {}),
            ...(variant.outputSchema ? { outputSchema: variant.outputSchema } : {}),
          });
          step(`${variant.key}: startActivation`, { childId: activation.childId, name: activation.name, messageId: activation.messageId, childIdMatches: activation.childId === id });
          const result = await activation.result;
          clearTimeout(timer);
          const state = perChild.get(id) ?? { preSteps: null, toolResults: null, lastTool: undefined };
          step(`${variant.key}: result`, {
            stopReason: result.stopReason,
            output: brief(result.output),
            structured: brief(result.structured),
            diagnostic: result.diagnostic ?? null,
            preSteps: state.preSteps,
            toolResults: state.toolResults,
            lastTool: state.lastTool,
          });
        } catch (error) {
          clearTimeout(timer);
          step(`${variant.key}: error`, { message: String(error?.message ?? error), code: error?.code, name: error?.name });
        }
      }

      // ---- U1: are the children in the parent's catalog? ----
      try {
        const rows = await ctx.subagents.listDescendants(parent.id);
        step('listDescendants', { count: rows.length, rows: brief(rows) });
      } catch (error) {
        step('listDescendants(error)', { message: String(error?.message ?? error), code: error?.code });
      }
      step('done', { elapsedMs: Date.now() - Date.parse(results.startedAt) });
    } catch (error) {
      step('fatal', { message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 800) });
    }
  })();
}
