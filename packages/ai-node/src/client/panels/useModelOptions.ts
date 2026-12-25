/**
 * useModelOptions — the Host model catalog for the agent "model" select (docs/03 U6):
 * `ctx.remote.session.modelCatalog()` → `{ groups: [{ id, name, models: [{ id, name, … }] }] }`,
 * flattened to one option per model id. '' (inherit the orchestrating session's model) is prepended
 * by the caller. When the catalog cannot be read the hook reports `status: 'error'` and the form
 * falls back to a free-text model id.
 */
import * as React from 'react';

import { modelOptions, type Option } from './formLogic.ts';
import type { RemoteApi } from './remoteTypes.ts';

export interface ModelOptionsState {
  status: 'loading' | 'ready' | 'error';
  options: Option[];
  error: string | null;
}

export function useModelOptions(remote: RemoteApi | undefined): ModelOptionsState {
  const [state, setState] = React.useState<ModelOptionsState>({ status: 'loading', options: [], error: null });
  React.useEffect((): (() => void) | undefined => {
    const session = remote?.session;
    if (session === undefined || typeof session.modelCatalog !== 'function') {
      setState({ status: 'error', options: [], error: 'ctx.remote.session is unavailable' });
      return undefined;
    }
    let cancelled = false;
    setState({ status: 'loading', options: [], error: null });
    void (async () => {
      try {
        const response = await session.modelCatalog();
        if (cancelled) return;
        if (!response.ok) {
          setState({ status: 'error', options: [], error: `${response.error.code}: ${response.error.message}` });
          return;
        }
        setState({ status: 'ready', options: modelOptions(response.value), error: null });
      } catch (error) {
        if (cancelled) return;
        setState({ status: 'error', options: [], error: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [remote]);
  return state;
}
