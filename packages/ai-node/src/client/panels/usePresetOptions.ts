/**
 * usePresetOptions — the agent "toolset" select from the Host preset roster:
 * `ctx.remote.agentPresets.list()` → `{ presets: [{ id, name?, broken?, isDefault? }] }` (mounted by
 * `@deepseek-ai/dsh-agent-preset-registry`, the same read `dsh-client-ui-agent-preset` uses).
 * Presets whose activation failed are skipped.
 *
 * The namespace is optional: the entry module hands it over through a `ctx.inject` child scope
 * (docs/03 F55), so it may be absent (`'unavailable'`, field hidden) or arrive after mount
 * (`'loading'` until `onPresetsReady` fires). Nothing polls.
 */
import * as React from 'react';

import { presetOptions, type Option } from './formLogic.ts';
import type { PresetListApi, RemoteApi } from './remoteTypes.ts';

export interface PresetOptionsState {
  status: 'loading' | 'ready' | 'error' | 'unavailable';
  options: Option[];
  error: string | null;
}

export function usePresetOptions(remote: RemoteApi | undefined): PresetOptionsState {
  const [state, setState] = React.useState<PresetOptionsState>({ status: 'loading', options: [], error: null });
  React.useEffect((): (() => void) | undefined => {
    /** Read the roster once; returns the cancellation for an in-flight read. */
    const load = (agentPresets: PresetListApi): (() => void) => {
      let cancelled = false;
      setState({ status: 'loading', options: [], error: null });
      void (async () => {
        try {
          const response = await agentPresets.list();
          if (cancelled) return;
          if (!response.ok) {
            setState({ status: 'error', options: [], error: `${response.error.code}: ${response.error.message}` });
            return;
          }
          setState({ status: 'ready', options: presetOptions(response.value), error: null });
        } catch (error) {
          if (cancelled) return;
          setState({ status: 'error', options: [], error: error instanceof Error ? error.message : String(error) });
        }
      })();
      return () => {
        cancelled = true;
      };
    };

    const ready = remote?.agentPresets;
    if (ready !== undefined) return load(ready);
    const subscribe = remote?.onPresetsReady;
    if (remote === undefined || subscribe === undefined) {
      setState({ status: 'unavailable', options: [], error: null });
      return undefined;
    }
    // The optional scope has not activated yet: wait for it.
    setState({ status: 'loading', options: [], error: null });
    let cancel: (() => void) | undefined;
    const unsubscribe = subscribe(() => {
      const agentPresets = remote.agentPresets;
      if (agentPresets !== undefined) cancel = load(agentPresets);
    });
    return () => {
      unsubscribe();
      cancel?.();
    };
  }, [remote]);
  return state;
}
