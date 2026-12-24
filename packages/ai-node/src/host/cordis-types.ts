/**
 * Minimal structural types for the Cordis context our Host half uses. Deliberately tiny and
 * `unknown`-heavy: the real signatures live in the vendored `@deepseek-ai/cordis` which a linked
 * package must not import (docs/03 F36); widen these only after reading the source.
 */

export type Disposer = () => void | Promise<void>;

export interface ToolsLike {
  register(definition: unknown): () => void;
}

export interface StorageDomainFacilityLike {
  open(spec: unknown): Promise<unknown>;
}

export interface HostCtx {
  /** Register a resource; the returned value tears it down with this fiber. */
  effect(setup: () => Disposer, label?: string): unknown;
  /** Run `callback` once every named service is available; its registrations are scoped to it. */
  inject(deps: readonly string[], callback: (ctx: HostCtx) => void): unknown;
  /** Event subscription (emit events return undefined; waterfall listeners receive `next`). */
  on(name: string, listener: (...args: unknown[]) => unknown): unknown;
  readonly tools?: ToolsLike;
  readonly storageDomain?: StorageDomainFacilityLike;
  readonly subagents?: unknown;
  readonly agents?: unknown;
}
