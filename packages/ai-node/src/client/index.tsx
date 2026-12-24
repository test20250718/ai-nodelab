/**
 * Client half of @local/ai-node — entry module.
 *
 * esbuild bundles this to CJS with `react` external; build.mjs wraps the bundle in the
 * `window.__ModuleLoader__.load({ id, factory(require) })` envelope and returns
 * `module.exports.default`, i.e. the object exported here.
 *
 * S0-1/S2-2: a probe under the composer that exercises the Host Remote through the low-level
 * `ctx.connection.rpc.call` (third-party Clients cannot `$mount` generated contributions).
 */
import * as React from 'react';

import { CLIENT_REV, PROBE_SLOT, REMOTE_NAMESPACE } from '../shared/protocol.ts';

const h = React.createElement;

/** Minimal shape of `ctx.slots`; widened in S3-1. */
export interface SlotsApi {
  inject: (owner: string, setup: () => unknown) => void;
  register: (options: { name: string; id: string; order: number }, component: unknown) => unknown;
}

/** Minimal shape of `ctx.connection.rpc` (docs/03 U8). */
export interface ConnectionRpc {
  call<T = unknown>(channel: string, endpoint: string, payload: { args: Record<string, unknown> }, signal: AbortSignal): Promise<{ ok: true; value: T } | { ok: false; error: unknown }>;
}

export interface ClientCtx {
  slots: SlotsApi;
  connection?: { rpc: ConnectionRpc };
}

/** Call one `aiNode/<method>`; the Host method receives a single named `request` object (SRC mode). */
export async function callRemote<T>(rpc: ConnectionRpc, method: string, request: Record<string, unknown> = {}, signal = new AbortController().signal): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return rpc.call<T>('/api', `${REMOTE_NAMESPACE}/${method}`, { args: { request } }, signal);
}

export function Probe(): React.ReactElement {
  const [text, setText] = React.useState('probe: aiNode/ping + graphList');
  const onClick = async () => {
    setText('calling…');
    const rpc = (window as unknown as { __aiNodeRpc?: ConnectionRpc }).__aiNodeRpc;
    if (rpc === undefined) {
      setText('err: no rpc handle (apply not run)');
      return;
    }
    try {
      // Print the RAW envelopes: this run decides how the Gateway wraps a Host method's own
      // `{ ok, data }` return (S2-2 acceptance item).
      const ping = await callRemote(rpc, 'ping', { text: 'hello' });
      const graphs = await callRemote(rpc, 'graphList', {});
      setText(`ping=${JSON.stringify(ping).slice(0, 160)} · graphs=${JSON.stringify(graphs).slice(0, 260)}`);
    } catch (error) {
      setText('err: ' + String((error as Error)?.message ?? error).slice(0, 200));
    }
  };
  return h('button', { type: 'button', onClick: onClick, 'data-ai-node-probe': 'rpc', 'data-ai-node-rev': CLIENT_REV, title: 'ai-node S2-2 probe', style: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' } }, text);
}

const clientModule = {
  inject: ['slots', 'connection'],
  apply(ctx: ClientCtx): void {
    // Expose the rpc handle to the probe button without threading ctx through slots (probe only).
    if (ctx.connection?.rpc) (window as unknown as { __aiNodeRpc?: ConnectionRpc }).__aiNodeRpc = ctx.connection.rpc;
    ctx.slots.inject(PROBE_SLOT, () =>
      ctx.slots.register({ name: PROBE_SLOT, id: 'ai-node-probe', order: 60 }, Probe),
    );
  },
};

export default clientModule;
