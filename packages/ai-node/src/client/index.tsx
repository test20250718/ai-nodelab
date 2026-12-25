/**
 * Client half of @local/ai-node — entry module.
 *
 * esbuild bundles this to CJS with `react` external; build.mjs wraps the bundle in the
 * `window.__ModuleLoader__.load({ id, factory(require) })` envelope and returns
 * `module.exports.default`, i.e. the object exported here.
 *
 * S3-1: registers the UI dictionaries and contributes the "节点图" conversation view
 * (`conversation.view` slot, docs/03 U4a / docs/02 §7). The S0-1/S2-2 composer probe is gone.
 */
import { NS, en, zh, type Translate } from './locale.ts';
import type { RpcCall } from './run/remote.ts';
import type { RpcStreamCall } from './run/useRun.ts';
import type { PresetListApi, RemoteApi } from './panels/remoteTypes.ts';
import type { SessionListLike } from './run/useChildLive.ts';
import type { SidebarRightLike } from './run/openChild.ts';
import { NodeGraphView } from './view/NodeGraphView.tsx';

/** `conversation.view` entry id; also the tab id the conversation stores as the view preference. */
export const VIEW_ID = 'ai-node-graph';

/** Tab order: Chat (0) … Stats (40) → node graph 45 → Trajectory (developer tools). */
export const VIEW_ORDER = 45;

/**
 * Required Client services; the module stays inactive in a profile that lacks any of them.
 *
 * `ctx.remote.<namespace>` is guarded per nested path: reading `remote.session` throws
 * `cannot get property "remote.session" without inject` unless that exact path is declared here
 * (docs/03 F55). The preset roster is optional, so it is NOT declared; it is picked up through a
 * `ctx.inject(['remote.agentPresets'], …)` child scope below and simply stays absent where the
 * preset registry is not mounted.
 */
export const inject = ['slots', 'connection', 'locale', 'remote', 'remote.session', 'sessions'];

/** Minimal shape of `ctx.slots` (dsh-client-ui-renderer); widened as later cards need more. */
export interface SlotsApi {
  inject(owner: string, setup: () => unknown): unknown;
  register(
    options: {
      name: string;
      id: string;
      order?: number;
      locale?: string;
      label?: () => string;
      inject?: (sessionId: string) => Record<string, unknown>;
    },
    component: unknown,
  ): unknown;
}

/** Minimal shape of `ctx.locale` (dsh-client-locale): dictionaries + the bound translate. */
export interface LocaleApi {
  register(ns: string, dicts: Record<string, Record<string, string>>): unknown;
  bind(ns: string): Translate;
}

/** `ctx.inject(deps, callback)`: runs once every dep service exists, inside a scope that is torn down with the plugin. */
export interface InjectScope {
  effect(setup: () => unknown, label?: string): unknown;
}

export interface ClientCtx {
  slots: SlotsApi;
  connection?: { rpc?: RpcCall & Partial<RpcStreamCall> };
  locale: LocaleApi;
  remote?: { session: { modelCatalog(): Promise<unknown> } };
  /** `ctx.sessions` (dsh-api-session-controller): `list` is a property of the service object (no nested inject needed). */
  sessions?: { list?: SessionListLike };
  /** `ctx.sidebarRight` is optional (declared through a child scope below, like the preset roster). */
  sidebarRight?: SidebarRightLike;
  inject(deps: readonly string[], callback: (scope: InjectScope & { remote?: { agentPresets?: PresetListApi }; sidebarRight?: SidebarRightLike }) => void): unknown;
  effect(setup: () => unknown, label?: string): unknown;
}

export function apply(ctx: ClientCtx): void {
  // Dictionaries ride the plugin's own effect: unloading removes them with it.
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ai-node: dictionaries');
  const t = ctx.locale.bind(NS);

  // The session namespace is a declared dependency, so it is there whenever `apply` runs.
  const session = ctx.remote?.session;
  // The preset roster is optional: a child scope hands it over once it exists, and takes it back
  // when that scope goes away. Consumers subscribe instead of polling.
  let agentPresets: PresetListApi | undefined;
  // The right sidebar is optional the same way (S4-3): without it, opening a child conversation
  // reports "unavailable" instead of taking the whole view down.
  let sidebarRight: SidebarRightLike | undefined;
  const waiters = new Set<() => void>();
  const announce = (): void => {
    for (const waiter of [...waiters]) waiter();
    waiters.clear();
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['remote.agentPresets'], (scope) => {
      agentPresets = scope.remote?.agentPresets;
      announce();
      scope.effect(() => () => {
        agentPresets = undefined;
      }, 'ai-node: preset roster');
    });
    ctx.inject(['sidebarRight'], (scope) => {
      sidebarRight = scope.sidebarRight;
      scope.effect(() => () => {
        sidebarRight = undefined;
      }, 'ai-node: sidebar right');
    });
  }
  const remote: RemoteApi | undefined = session === undefined ? undefined : {
    session: session as RemoteApi['session'],
    get agentPresets() {
      return agentPresets;
    },
    onPresetsReady(callback: () => void): () => void {
      if (agentPresets !== undefined) {
        callback();
        return () => undefined;
      }
      waiters.add(callback);
      return () => {
        waiters.delete(callback);
      };
    },
  };

  ctx.slots.inject('conversation.view', () =>
    ctx.slots.register(
      {
        name: 'conversation.view',
        id: VIEW_ID,
        order: VIEW_ORDER,
        locale: NS,
        label: () => t('view.graph'),
        inject: (sessionId: string) => ({
          sessionId,
          rpc: ctx.connection?.rpc,
          remote,
          sessionsList: ctx.sessions?.list,
          get sidebarRight(): SidebarRightLike | undefined {
            return sidebarRight;
          },
        }),
      },
      NodeGraphView,
    ),
  );
}

const clientModule = { inject, apply };

export default clientModule;
