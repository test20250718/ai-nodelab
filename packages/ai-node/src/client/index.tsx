/**
 * Client half of @local/ai-node — entry module.
 *
 * esbuild bundles this to CJS with `react` external; build.mjs wraps the bundle in the
 * `window.__ModuleLoader__.load({ id, factory(require) })` envelope and returns
 * `module.exports.default`, i.e. the object exported here.
 *
 * S0-1: registers a small SVG probe into `conversation.composer.dock`.
 */
import * as React from 'react';

import { CLIENT_REV, PROBE_SLOT } from '../shared/protocol';

const h = React.createElement;

/** Minimal shape of `ctx.slots`; widened in S3-1 after `cordis_inspect_query`. */
export interface SlotsApi {
  inject: (owner: string, setup: () => unknown) => void;
  register: (options: { name: string; id: string; order: number }, component: unknown) => unknown;
}

export interface ClientCtx {
  slots: SlotsApi;
}

export function Probe(): React.ReactElement {
  return h(
    'svg',
    {
      viewBox: '0 0 64 64',
      width: 56,
      height: 56,
      'aria-hidden': true,
      'data-ai-node-rev': CLIENT_REV,
      style: { display: 'block', pointerEvents: 'none' },
    },
    h('path', {
      d: 'M20 20 H44 V44 H20 Z',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 3,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
    h('circle', { cx: 20, cy: 20, r: 6, fill: 'currentColor' }),
    h('circle', { cx: 44, cy: 20, r: 6, fill: 'currentColor' }),
    h('circle', { cx: 44, cy: 44, r: 6, fill: 'currentColor' }),
    h('circle', { cx: 20, cy: 44, r: 6, fill: 'currentColor' }),
  );
}

const clientModule = {
  inject: ['slots'],
  apply(ctx: ClientCtx): void {
    ctx.slots.inject(PROBE_SLOT, () =>
      ctx.slots.register({ name: PROBE_SLOT, id: 'ai-node-probe', order: 50 }, Probe),
    );
  },
};

export default clientModule;
