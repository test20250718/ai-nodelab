/**
 * panels/remoteTypes.ts — the slice of `ctx.remote` (generated Host namespaces mounted by other
 * plugins) the property panel reads. Only what we call is typed; nothing is imported from the Host.
 */

/** Every generated Remote method answers with this envelope. */
export type RemoteResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

export interface ModelCatalogModelWire {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface ModelCatalogWire {
  readonly groups: readonly { readonly id: string; readonly name: string; readonly models: readonly ModelCatalogModelWire[] }[];
}

export interface PresetRowWire {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly order?: number;
  readonly broken?: unknown;
  readonly isDefault?: boolean;
}

export interface PresetListApi {
  list(): Promise<RemoteResult<{ presets: readonly PresetRowWire[] }>>;
}

/** The face the view reads. Built by the entry module from `ctx.remote` plus the optional preset scope. */
export interface RemoteApi {
  session: {
    modelCatalog(): Promise<RemoteResult<ModelCatalogWire>>;
  };
  /** Present once the (optional) `remote.agentPresets` namespace is mounted; absent otherwise. */
  readonly agentPresets?: PresetListApi;
  /** Calls `callback` now when the preset roster is already available, else once it becomes available. Returns an unsubscribe. */
  onPresetsReady?(callback: () => void): () => void;
}
