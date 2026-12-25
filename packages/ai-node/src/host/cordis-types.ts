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

/** `agent.ctx.on(name, listener)` for the agent-scoped events we observe (docs/03 U3/U9). */
export interface AgentCtxLike {
  effect(setup: () => Disposer, label?: string): unknown;
  on(name: string, listener: (...args: unknown[]) => unknown): unknown;
  /** `ctx.systemPrompt.section({ name, order, text, interpolate? })` → disposer (dsh-system-prompt). */
  readonly systemPrompt?: { section(section: { name: string; order: number; text: string; interpolate?: boolean }): () => void };
}

/** The slice of a live Agent the runner needs (`dsh-agent/src/runtime-types.ts`). */
export interface AgentLike {
  readonly id: string;
  readonly ctx: AgentCtxLike;
  /** Route fallback; `provider` tells which provider an inherited model id should be looked up under. */
  readonly options?: { provider?: string; model?: string };
  cancel(cause: { kind: 'user' | 'parent' | 'hook' | 'disposed'; reason?: string }, options?: { keepInbox?: boolean }): void;
}

/** `ctx.agents`: the live-agent registry (`dsh-agent/src/index.ts`, service name `agents`). */
export interface AgentsLike {
  get(id: string): AgentLike | undefined;
}

export interface ContentBlockLike {
  type: 'text';
  text: string;
}

export interface SubagentResultLike {
  readonly output: readonly { type: string; text?: string }[];
  readonly structured?: unknown;
  readonly diagnostic?: string;
  readonly stopReason: 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal' | string;
}

export interface SubagentActivationLike {
  readonly childId: string;
  readonly name: string;
  readonly messageId?: string;
  readonly result: Promise<SubagentResultLike>;
  dispose(): Promise<void>;
}

/** `ctx.subagents` (`dsh-subagent/src/index.ts`): only what the spawner calls. */
export interface SubagentsLike {
  startActivation(spec: {
    provider: string;
    label: string;
    name?: string;
    childId?: string;
    prompt: ContentBlockLike[];
    parent: AgentLike;
    signal: AbortSignal;
    delivery: 'parent' | 'caller';
    agentOptions?: { provider?: string; model?: string; reasoningEffort?: string; maxTokens?: number };
    agentPreset?: string;
    outputSchema?: unknown;
  }): Promise<SubagentActivationLike>;
  interrupt(targetSessionId: string, authority: { kind: 'user' }): void;
}

/** `ctx.llm` (`dsh-llm`, service name `llm`): the live model registry the catalog is built from. */
export interface LlmLike {
  listProviders(): { id: string; name: string }[];
  listModels(providerId: string): Promise<{ id: string; name: string }[]>;
}

export interface HostCtx {
  /** Register a resource; the returned value tears it down with this fiber. */
  effect(setup: () => Disposer, label?: string): unknown;
  /** Run `callback` once every named service is available; its registrations are scoped to it. */
  inject(deps: readonly string[], callback: (ctx: HostCtx) => void): unknown;
  /** Event subscription (emit events return undefined; waterfall listeners receive `next`). */
  on(name: string, listener: (...args: unknown[]) => unknown): unknown;
  /**
   * Optional service lookup: `undefined` when the service is absent or not yet active. Unlike the
   * `ctx.<name>` property access it never throws for a name outside this fiber's `inject` list
   * (docs/03 F55 — that guard applies to Host contexts exactly as to Client ones, F61).
   */
  get(name: string): unknown;
  readonly tools?: ToolsLike;
  readonly storageDomain?: StorageDomainFacilityLike;
  readonly subagents?: SubagentsLike;
  readonly agents?: AgentsLike;
}
