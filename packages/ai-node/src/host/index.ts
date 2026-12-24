/**
 * Host half of @local/ai-node.
 *
 * S2-1: opens the `aiNodeGraphs` storage domain (optional dependency: stays inactive in
 * profiles without `storageDomain`), seeds a sample graph, and registers the agent-facing
 * `ai_node_graph` tool over the same store methods the S2-2 Remote will expose to the UI.
 * No static `@deepseek-ai/*` imports (docs/03 F36); everything DSH-specific is resolved at runtime.
 */
import type { HostCtx, StorageDomainFacilityLike } from './cordis-types.ts';
import { GraphStore } from './graph-store.ts';
import { makeGraphTool } from './graph-tool.ts';
import { clearGraphStore, getGraphStore, setGraphStore } from './host-registry.ts';
import { diag } from './diagnostics.ts';
import { lastDshResolution } from './dsh-modules.ts';

export function apply(ctx: HostCtx): void {
  diag(`apply pid=${process.pid}`);

  ctx.inject(['storageDomain'], (scoped) => {
    void (async () => {
      try {
        const store = await GraphStore.open(scoped.storageDomain as StorageDomainFacilityLike, (line) => diag(line));
        const seeded = await store.ensureSeed();
        setGraphStore(store);
        diag(`graph store ready size=${store.size} seeded=${seeded ?? 'no'} resolution=${JSON.stringify(lastDshResolution())}`);
        scoped.effect(
          () => () => {
            clearGraphStore();
            void store.close();
          },
          'ai-node: graph store',
        );
      } catch (error) {
        diag(`graph store open failed: ${String((error as Error)?.message ?? error)}`);
      }
    })();
  });

  ctx.inject(['tools'], (scoped) => {
    const tools = scoped.tools;
    if (tools === undefined) return;
    scoped.effect(() => tools.register(makeGraphTool(getGraphStore)), 'ai-node: graph tool');
  });
}
