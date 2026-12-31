/**
 * Host half of @local/ai-node.
 *
 * Wires: graph store (ai_node_graphs) → run store (ai_node_runs) → runner → Remote (`aiNode/*`)
 * and the agent tool, all over the same store methods; the WeChat ClawBot channel
 * (ai_node_wechat → WechatModule → poller, S9-1) hangs off the same storage scope and Remote.
 * Optional dependencies (`storageDomain`, `tools`, `subagents` + `agents`) keep the plugin
 * inactive-but-loaded in profiles without them.
 * No static `@deepseek-ai/*` imports (docs/03 F36); DSH modules are resolved at runtime.
 */
import type { AgentLike, Disposer, HostCtx, LlmLike, StorageDomainFacilityLike, SubagentsLike, AgentsLike } from './cordis-types.ts';
import { GraphStore } from './graph-store.ts';
import { makeGraphTool } from './graph-tool.ts';
import { RunStore } from './run-store.ts';
import { Runner } from './runner.ts';
import { Config, getConfig, normalizeConfig, setConfig, type AiNodeConfig } from './config.ts';

/** Plugin config schema (Standard Schema); Cordis validates `cordis.patch.yml`'s `config:` with it. */
export { Config };
export { getConfig };
void (undefined as AiNodeConfig | undefined);
import { makeRemoteClass, type AiNodeDeps } from './remote.ts';
import type { RemoteFace } from './remote.ts';
import { DshSpawner, makeLlmModelResolver } from './spawn.ts';
import { clearGraphStore, getGraphStore, setGraphStore } from './host-registry.ts';
import { diag } from './diagnostics.ts';
import { lastDshResolution, loadDshModule } from './dsh-modules.ts';
import { WechatStore } from './wechat/wechat-store.ts';
import { WechatModule, mountWechat } from './wechat/index.ts';
import { attachBridge, makeRunnerExecutor } from './wechat/bridgeService.ts';
import { WechatNotifier } from './wechat/notify.ts';
import { QueueStore } from './queue-store.ts';
import { Scheduler } from './scheduler.ts';

interface TypertProtocol {
  TypertRemoteService: new (ctx: unknown, key: string, options?: unknown) => object;
  Remote(options: { name?: string; mode?: 'stream'; resources?: unknown }): (method: unknown, context: unknown) => unknown;
}

interface RemoteMount {
  service: RemoteFace;
  dispose(): unknown;
}

let mounted: RemoteMount | undefined;
/** The runner exists once the stores are open; the subagent seam may arrive before or after. */
let currentRunner: Runner | undefined;
let currentSpawner: DshSpawner | undefined;
/** S11-1: the requirement-queue scheduler, once the stores are open. */
let currentScheduler: Scheduler | undefined;

function syncSpawner(): void {
  currentRunner?.setSpawner(currentSpawner);
  // A queue may have been waiting for the seam (runs refuse with UNAVAILABLE until it exists).
  currentScheduler?.kick();
}

/** Test/diagnostic hook: the mounted Remote face, if any. */
export function getRemote(): RemoteFace | undefined {
  return mounted?.service;
}

/** Test/diagnostic hook (S11-1): the scheduler, once the stores are open. */
export function getScheduler(): Scheduler | undefined {
  return currentScheduler;
}

export function apply(ctx: HostCtx, config?: unknown): void {
  const currentConfig = normalizeConfig(config);
  setConfig(currentConfig);
  diag(`apply pid=${process.pid} config.parallelCap=${currentConfig.parallelCap} chain.layers=${currentConfig.escalationChain.layers.length}`);

  ctx.inject(['storageDomain'], (scoped) => {
    // The stores open asynchronously; if the scope goes away meanwhile, close what was opened
    // and never register anything on a disposed scope.
    let alive = true;
    scoped.effect(() => () => {
      alive = false;
    }, 'ai-node: storage scope alive');
    void (async () => {
      try {
        const [graphs, runs, wechatStore, queues] = await Promise.all([
          GraphStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
          RunStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
          WechatStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
          QueueStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
        ]);
        if (!alive) {
          await queues.close();
          await wechatStore.close();
          await runs.close();
          await graphs.close();
          return;
        }
        const seeded = await graphs.ensureSeed();
        if (!alive) {
          await queues.close();
          await wechatStore.close();
          await runs.close();
          await graphs.close();
          return;
        }
        setGraphStore(graphs);
        const runner = new Runner({ runs, graphs, spawner: undefined, parallelCap: currentConfig.parallelCap, defaultChain: currentConfig.escalationChain });
        currentRunner = runner;
        syncSpawner();
        // Runs left `running` by a previous process (reload, crash) are paused with their unsettled
        // nodes marked `paused`, so the user can resume them (docs/02 §9, S6-3).
        try {
          const recovered = runner.recoverInterrupted();
          diag(`recovered interrupted runs: ${recovered.length === 0 ? 'none' : recovered.join(', ')}`);
        } catch (error) {
          diag(`recovery failed: ${String((error as Error)?.message ?? error)}`);
        }
        // S11-1: the requirement queues' scheduler. It re-attaches to runs that outlived the previous
        // process and starts whatever queue can start; runs it starts are ordinary runs.
        const scheduler = new Scheduler({ queues, runs, runner, graphs, log: (line) => diag(line) });
        currentScheduler = scheduler;
        scheduler.attach();
        diag(`stores ready graphs=${graphs.size} seeded=${seeded ?? 'no'} runs=${runs.size} queues=${queues.size} resolution=${JSON.stringify(lastDshResolution())}`);

        scoped.effect(() => () => {
          currentScheduler = undefined;
          scheduler.detach();
          currentRunner = undefined;
          runner.dispose();
          clearGraphStore();
          // Return the promise: Cordis awaits a disposer's promise before the fiber is gone, so the
          // storage domains are really released before a re-enable opens them again (2026-12-28:
          // a quick off→on hit `already-open` because these were fire-and-forget).
          return (async () => {
            await runs.flushAll();
            await Promise.all([runs.close(), graphs.close(), wechatStore.close(), queues.close()]);
          })();
        }, 'ai-node: stores');

        // WeChat ClawBot (S9-1): the poller starts by itself when the store holds credentials and
        // stops with this scope. Registered AFTER the stores' disposer so it runs BEFORE it on
        // teardown (disposers run in reverse): the poller is stopped before its domain closes.
        const wechat = new WechatModule({ store: wechatStore, log: (line) => diag(line) });
        mountWechat(scoped, wechat);
        diag(`wechat ready bound=${wechat.status().bound}`);
        // S9-2: every inbound text meets the conversation bridge (「状态」→ numbered list → number →
        // overview, 「看」→ the open question); S9-3: a question that parks on the human layer is
        // pushed (`WechatNotifier`), and what could not be pushed is flushed before the next
        // inbound text is read — free text after a push is its answer; S9-4: 继续 / 暂停 / 停止 on
        // the focused run through the same executor as answers.
        let notifier: WechatNotifier | undefined;
        const bridge = attachBridge(wechat, runs, (line) => diag(line), makeRunnerExecutor(runner, runs), async () => {
          await notifier?.flush();
        });
        const notify = new WechatNotifier({ store: wechatStore, runs, send: (text) => wechat.sendText(text), log: (line) => diag(line) });
        notifier = notify;
        notify.setOpenAsk(bridge.openAsk);
        scoped.effect(() => {
          const unwatch = notify.start();
          return () => {
            unwatch();
            bridge.detach();
          };
        }, 'ai-node: wechat bridge');

        // Remote: needs the Typert protocol module and Cordis `ctx.plugin(Plugin, config)`; the
        // config argument is the deps object the Remote constructor receives as its 2nd parameter.
        const pluginMount = (scoped as unknown as { plugin?: (plugin: unknown, config?: unknown) => unknown }).plugin;
        if (typeof pluginMount === 'function') {
          try {
            const protocol = await loadDshModule<TypertProtocol>('@deepseek-ai/dsh-typert-protocol');
            if (!alive) return;
            const deps: AiNodeDeps = { graphs, runs, runner, wechat, queues, scheduler };
            const RemoteClass = makeRemoteClass(protocol.TypertRemoteService, protocol.Remote);
            const fiber = pluginMount.call(scoped, RemoteClass, deps) as RemoteMount;
            const service = (fiber as { service?: RemoteFace }).service ?? (fiber as unknown as RemoteFace);
            mounted = { service, dispose: () => undefined };
            diag(`remote mounted namespace=aiNode fiberKeys=${Object.keys(fiber as object).slice(0, 8).join(',')}`);
          } catch (error) {
            diag(`remote mount failed: ${String((error as Error)?.message ?? error)}`);
          }
        } else {
          diag('remote not mounted: ctx.plugin unavailable');
        }
      } catch (error) {
        diag(`stores open failed: ${String((error as Error)?.message ?? error)}`);
      }
    })();
  });

  // The subagent seam (docs/03 U1/U3): a reserved child id is recognised in `agent/created`
  // (serial, before the first step) and gets its observers installed on `agent.ctx`. Every
  // registration is unwound when this scope goes away (F14) and children are cancelled.
  ctx.inject(['subagents', 'agents'], (scoped) => {
    // `llm` is OPTIONAL: a property read of an undeclared service throws on Host contexts too
    // (`cannot get property "llm" without inject`, F55/F61), so look it up through `ctx.get`.
    const llm = scoped.get('llm') as LlmLike | undefined;
    const spawner = new DshSpawner({
      subagents: scoped.subagents as SubagentsLike,
      agents: scoped.agents as AgentsLike,
      // Node model ids are resolved to provider+model through the live registry when `ctx.llm`
      // exists; without it a node-level model is refused with UNKNOWN_MODEL rather than looked
      // up under the wrong provider (docs/03 F60).
      resolveModel: llm === undefined ? undefined : makeLlmModelResolver(llm),
      log: (line) => diag(line),
    });
    currentSpawner = spawner;
    const offCreated = scoped.on('agent/created', (...args: unknown[]) => {
      const payload = args[0] as { agent: AgentLike } | undefined;
      if (payload === undefined) return undefined;
      try {
        spawner.onAgentCreated(payload.agent);
      } catch (error) {
        diag(`child observer install failed: ${String((error as Error)?.message ?? error)}`);
      }
      return undefined;
    }) as Disposer;
    const offDisposed = scoped.on('agent/disposed', (...args: unknown[]) => {
      const payload = args[0] as { agent: AgentLike } | undefined;
      if (payload !== undefined) spawner.onAgentDisposed(payload.agent);
    }) as Disposer;
    syncSpawner();
    diag(`subagent seam ready (model resolver: ${llm === undefined ? 'no ctx.llm' : 'live'})`);
    scoped.effect(() => () => {
      offCreated();
      offDisposed();
      currentSpawner = undefined;
      syncSpawner();
      spawner.disposeAll();
      diag(`subagent seam gone; child disposers left=${spawner.observed}`);
    }, 'ai-node: subagent seam');
  });

  ctx.inject(['tools'], (scoped) => {
    const tools = scoped.tools;
    if (tools === undefined) return;
    scoped.effect(() => tools.register(makeGraphTool(getGraphStore)), 'ai-node: graph tool');
  });
}
