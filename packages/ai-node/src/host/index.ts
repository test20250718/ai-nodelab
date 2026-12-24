/**
 * Host half of @local/ai-node.
 *
 * Wires: graph store (ai_node_graphs) → run store (ai_node_runs) → runner → Remote (`aiNode/*`)
 * and the agent tool, all over the same store methods. Optional dependencies (`storageDomain`,
 * `tools`) keep the plugin inactive-but-loaded in profiles without them. No static
 * `@deepseek-ai/*` imports (docs/03 F36); DSH modules are resolved at runtime.
 */
import type { HostCtx, StorageDomainFacilityLike } from './cordis-types.ts';
import { GraphStore } from './graph-store.ts';
import { makeGraphTool } from './graph-tool.ts';
import { RunStore } from './run-store.ts';
import { Runner } from './runner.ts';
import { makeRemoteClass, type AiNodeDeps } from './remote.ts';
import type { RemoteFace } from './remote.ts';
import { clearGraphStore, getGraphStore, setGraphStore } from './host-registry.ts';
import { diag } from './diagnostics.ts';
import { lastDshResolution, loadDshModule } from './dsh-modules.ts';

interface TypertProtocol {
  TypertRemoteService: new (ctx: unknown, key: string, options?: unknown) => object;
  Remote(options: { name?: string; mode?: 'stream'; resources?: unknown }): (method: unknown, context: unknown) => unknown;
}

interface RemoteMount {
  service: RemoteFace;
  dispose(): unknown;
}

let mounted: RemoteMount | undefined;

/** Test/diagnostic hook: the mounted Remote face, if any. */
export function getRemote(): RemoteFace | undefined {
  return mounted?.service;
}

export function apply(ctx: HostCtx): void {
  diag(`apply pid=${process.pid}`);

  ctx.inject(['storageDomain'], (scoped) => {
    void (async () => {
      try {
        const [graphs, runs] = await Promise.all([
          GraphStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
          RunStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line)),
        ]);
        const seeded = await graphs.ensureSeed();
        setGraphStore(graphs);
        const runner = new Runner(runs, graphs);
        diag(`stores ready graphs=${graphs.size} seeded=${seeded ?? 'no'} runs=${runs.size} resolution=${JSON.stringify(lastDshResolution())}`);

        scoped.effect(() => () => {
          clearGraphStore();
          void runs.flushAll().finally(() => void runs.close());
          void graphs.close();
        }, 'ai-node: stores');

        // Remote: needs the Typert protocol module and Cordis `ctx.plugin(Plugin, config)`; the
        // config argument is the deps object the Remote constructor receives as its 2nd parameter.
        const pluginMount = (scoped as unknown as { plugin?: (plugin: unknown, config?: unknown) => unknown }).plugin;
        if (typeof pluginMount === 'function') {
          try {
            const protocol = await loadDshModule<TypertProtocol>('@deepseek-ai/dsh-typert-protocol');
            const deps: AiNodeDeps = { graphs, runs, runner };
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

  ctx.inject(['tools'], (scoped) => {
    const tools = scoped.tools;
    if (tools === undefined) return;
    scoped.effect(() => tools.register(makeGraphTool(getGraphStore)), 'ai-node: graph tool');
  });
}
