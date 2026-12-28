/**
 * spawn.ts — the seam between the Runner and DSH's subagent service.
 *
 * `Spawner` is the port the runner depends on (the unit tests script a fake); `DshSpawner` is the
 * real one over `ctx.subagents` (docs/03 U1/U2/U3, F38): it reserves the child id, starts the
 * activation (the final assistant text is the result — S8-4: DSH v0.3.0-rc.4 has no structured_output),
 * and hands the child agent's context to
 * `installChildObservers` the moment `agent/created` announces that exact id (serial, before the
 * first step). No `@deepseek-ai/*` import (F36): everything goes through the ctx services.
 */
import { randomUUID } from 'node:crypto';

import { parseDecisionText, parseFinalText } from '../../../graph-model/src/compile.ts';
import type { FinalTextResult } from '../../../graph-model/src/compile.ts';
import type { NodeOutput } from '../../../graph-model/src/compile.ts';
import type { WorkEntry } from '../shared/run-types.ts';
import { SAFE_MAX_TOKENS } from '../../../graph-model/src/catalog.ts';
import type { NodeId } from '../../../graph-model/src/index.ts';
import type { EscalationDecision } from '../shared/run-types.ts';
import type { AgentLike, Disposer, LlmLike, SubagentActivationLike, SubagentResultLike, SubagentsLike, AgentsLike } from './cordis-types.ts';
import { installChildObservers, newChildState, type ChildObservers, type ChildState } from './node-tools.ts';

export type { ChildObservers };

export interface ChildSpec {
  /** Orchestrating session; its live agent is the subagent tree root (parent). */
  sessionId: string;
  nodeId: NodeId;
  /** Catalog label (tab/card title). */
  title: string;
  /** Model-facing child name (`node-<id>`). */
  name: string;
  system: string;
  user: string;
  /** `''` means inherit; only non-empty overrides are forwarded. */
  model: string;
  maxTokens: number;
  preset: string;
  maxSteps: number;
  /** The run's work log snapshot at spawn time and who is recording (S8-2); absent = no worklog tool. */
  worklog?: { soFar: readonly WorkEntry[]; by: { nodeId: string; nodeTitle: string } };
}

export type ChildStopReason = 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal' | 'budget' | 'start-failed';

/** What a budget guard recorded when it cancelled the child (docs/01 D5, S5-3). */
export interface BudgetHit {
  kind: 'steps' | 'repeat' | 'timeout';
  detail: string;
  steps: number;
  elapsedMs: number;
}

export interface ChildOutcome {
  stopReason: ChildStopReason;
  /** The final text under the final-text protocol (S8-4): done, or escalate with the block's fields. */
  final?: FinalTextResult;
  /** Final assistant text (last non-empty assistant message); empty when the child produced none. */
  text?: string;
  /** Provider-authored failure detail, if any. */
  diagnostic?: string;
  /** Set when a budget guard cancelled the child; the runner escalates instead of failing. */
  budget?: BudgetHit;
}

export interface ChildHandle {
  childId: string;
  result: Promise<ChildOutcome>;
  /** Cancel the child (interrupt + release); the result then settles with `aborted`. */
  cancel(): void;
}

/** A supervisor's answer to an escalation packet (docs/02 §3 `Decision`); `undefined` = it did not decide. */
export interface DecisionOutcome {
  stopReason: ChildStopReason;
  decision?: EscalationDecision;
  diagnostic?: string;
}

export interface DecisionSpec {
  sessionId: string;
  /** Catalog label for the supervisor's child session (e.g. 「监督 n2」). */
  title: string;
  name: string;
  system: string;
  user: string;
  /** `''` inherits the session's model route. */
  model: string;
  maxTokens: number;
  maxSteps: number;
}

export interface Spawner {
  spawn(spec: ChildSpec, observers: ChildObservers): Promise<ChildHandle>;
  /**
   * Run a one-shot supervisor over an escalation packet (docs/02 §6, S5-2): a schema child whose
   * text must end in a DECISION block (S8-4). No node observers are installed — the
   * supervisor is not the node's child.
   */
  decide(spec: DecisionSpec): Promise<ChildHandle & { decision: Promise<DecisionOutcome> }>;
}

export class SpawnError extends Error {
  readonly code: 'PARENT_OFFLINE' | 'START_FAILED' | 'UNKNOWN_MODEL';
  constructor(code: 'PARENT_OFFLINE' | 'START_FAILED' | 'UNKNOWN_MODEL', message: string) {
    super(message);
    this.name = 'SpawnError';
    this.code = code;
  }
}

export interface ModelRoute {
  provider: string;
  model: string;
}

/** Resolves a bare model id (what a node stores) to `provider + model` through the live model registry. */
export type ModelResolver = (modelId: string, preferredProvider?: string) => Promise<ModelRoute | undefined>;

/**
 * `ctx.llm`-backed resolver: the same registry the browser catalog is built from
 * (dsh-api-session-controller/src/catalog.ts buildModelCatalog). When several providers offer the
 * same model id, the parent's provider wins (the child would inherit it anyway), else the first.
 */
export function makeLlmModelResolver(llm: LlmLike): ModelResolver {
  return async (modelId: string, preferredProvider?: string): Promise<ModelRoute | undefined> => {
    const providers = llm.listProviders();
    const ordered = [...providers].sort((a, b) => (a.id === preferredProvider ? -1 : b.id === preferredProvider ? 1 : 0));
    for (const provider of ordered) {
      let models: { id: string }[];
      try {
        models = await llm.listModels(provider.id);
      } catch {
        continue; // a failing provider is skipped, like the catalog's isolated failures
      }
      if (models.some((model) => model.id === modelId)) return { provider: provider.id, model: modelId };
    }
    return undefined;
  };
}

interface Prepared {
  spec: ChildSpec;
  observers: ChildObservers;
  state: ChildState;
}

function textOf(output: readonly { type: string; text?: string }[]): string {
  return output
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n');
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export class DshSpawner implements Spawner {
  private readonly deps: { subagents: SubagentsLike; agents: AgentsLike; resolveModel?: ModelResolver; log?: (line: string) => void };
  /** Reserved child ids whose agent has not been created yet. */
  private readonly pending = new Map<string, Prepared>();
  /** Per-agent disposers kept by the plugin itself (F14): agent id → disposer. */
  private readonly disposers = new Map<string, Disposer>();

  constructor(deps: { subagents: SubagentsLike; agents: AgentsLike; resolveModel?: ModelResolver; log?: (line: string) => void }) {
    this.deps = deps;
  }

  /** Number of live child agents this spawner still observes (0 after `disposeAll`). */
  get observed(): number {
    return this.disposers.size;
  }

  /** Call from the root `agent/created` listener; true when the agent is one of ours. */
  onAgentCreated(agent: AgentLike): boolean {
    const prepared = this.pending.get(agent.id);
    if (prepared === undefined) return false;
    this.pending.delete(agent.id);
    const dispose = installChildObservers(agent, {
      system: prepared.spec.system,
      maxSteps: prepared.spec.maxSteps,
      ...(prepared.spec.worklog !== undefined ? { worklogSoFar: prepared.spec.worklog.soFar, worklogBy: prepared.spec.worklog.by } : {}),
    }, prepared.observers, prepared.state);
    this.disposers.set(agent.id, dispose);
    this.deps.log?.(`child ${agent.id} (node ${prepared.spec.nodeId}) observers installed`);
    return true;
  }

  /** Call from the root `agent/disposed` listener; true when it was ours. */
  onAgentDisposed(agent: AgentLike): boolean {
    const dispose = this.disposers.get(agent.id);
    if (dispose === undefined) return false;
    this.disposers.delete(agent.id);
    void dispose();
    return true;
  }

  /** Plugin unload: unwind every child registration this spawner still owns. */
  disposeAll(): void {
    for (const [id, dispose] of [...this.disposers]) {
      this.disposers.delete(id);
      void dispose();
    }
    this.pending.clear();
  }

  async spawn(spec: ChildSpec, observers: ChildObservers): Promise<ChildHandle> {
    const childId = `session-${randomUUID()}`;
    const prepared: Prepared = { spec, observers, state: newChildState() };
    this.pending.set(childId, prepared);
    const activation = await this.activate(spec, childId);
    // `agent/created` has already run for a reserved local id (serial, before creation resolves):
    // the observers now close over `prepared`; dropping the map entry only ends the reservation.
    this.pending.delete(childId);
    const state = prepared.state;
    // An infrastructure fault rejects `activation.result`; surface it as an `error` outcome so the
    // runner never sees a rejection. Disposal after settlement releases the activation only — the
    // child session stays in the parent's catalog (S4-3 opens it).
    const startedAt = Date.now();
    const result = activation.result.then(
      (result: SubagentResultLike): ChildOutcome => {
        try {
          const text = textOf(result.output);
          return {
            stopReason: state.budgetHit !== null ? 'budget' : (result.stopReason as ChildStopReason),
            // The child's last assistant text IS its result (no structured_output since DSH v0.3.0-rc.4).
            final: result.stopReason === 'completed' && state.budgetHit === null ? parseFinalText(text) : undefined,
            text,
            diagnostic: result.diagnostic ?? state.error ?? undefined,
            ...(state.budgetHit === null ? {} : { budget: { ...state.budgetHit, steps: state.steps, elapsedMs: Date.now() - startedAt } }),
          };
        } catch (error) {
          return { stopReason: 'error', text: '', diagnostic: messageOf(error) };
        }
      },
      (error: unknown): ChildOutcome => ({ stopReason: 'error', text: '', diagnostic: messageOf(error) }),
    );
    const settled = result.finally(() => void activation.dispose().catch(() => undefined));
    return {
      childId: activation.childId,
      result: settled,
      cancel: () => {
        activation.abort();
        void activation.dispose().catch(() => undefined);
      },
    };
  }

  async decide(spec: DecisionSpec): Promise<ChildHandle & { decision: Promise<DecisionOutcome> }> {
    const childId = `session-${randomUUID()}`;
    // Listen for the supervisor's own errors only (F59): a failed model request (quota, 400…) is
    // otherwise invisible — the local spawn provider reports a bare `stopReason:'error'`.
    const state = newChildState();
    const observers: ChildObservers = { onStep: () => undefined, onTool: () => undefined, onError: () => undefined, onStructured: () => undefined, onBudget: () => undefined };
    this.pending.set(childId, { spec: { ...spec, nodeId: `supervisor:${spec.name}`, preset: '' }, observers, state });
    const activation = await this.activate(spec, childId);
    this.pending.delete(childId);
    const decision: Promise<DecisionOutcome> = activation.result.then(
      (result: SubagentResultLike): DecisionOutcome => {
        const stopReason = (state.budgetHit ? 'budget' : result.stopReason) as ChildStopReason;
        // Only a completed turn ending in a well-formed DECISION block counts; anything else is
        // "no decision" (the runner treats it as `give_up` with the diagnostic as the reason).
        const parsed = stopReason === 'completed' ? parseDecisionText(textOf(result.output)) : undefined;
        return { stopReason, decision: parsed, diagnostic: result.diagnostic ?? state.error ?? undefined };
      },
      (error: unknown): DecisionOutcome => ({ stopReason: 'error', diagnostic: messageOf(error) }),
    );
    const settled = decision.finally(() => void activation.dispose().catch(() => undefined));
    return {
      childId: activation.childId,
      result: settled.then((outcome) => ({ stopReason: outcome.stopReason, text: '', diagnostic: outcome.diagnostic })),
      decision: settled,
      cancel: () => {
        activation.abort();
        void activation.dispose().catch(() => undefined);
      },
    };
  }

  /**
   * Start one local spawn activation under the orchestrating session's tree. A node model id is
   * resolved to provider+model through the registry first (docs/03 F60): `agentOptions.model` alone
   * would be looked up under the parent's provider.
   */
  private async activate(spec: { sessionId: string; title: string; name: string; system: string; user: string; model: string; maxTokens: number; preset?: string }, childId: string): Promise<SubagentActivationLike & { abort(): void }> {
    const parent = this.deps.agents.get(spec.sessionId);
    if (parent === undefined) {
      throw new SpawnError('PARENT_OFFLINE', `orchestrating session ${spec.sessionId} has no live agent`);
    }
    const controller = new AbortController();
    const agentOptions: { provider?: string; model?: string; maxTokens?: number } = {};
    if (spec.model !== '') {
      const route = this.deps.resolveModel === undefined ? undefined : await this.deps.resolveModel(spec.model, parent.options?.provider);
      if (route === undefined) {
        throw new SpawnError('UNKNOWN_MODEL', `model "${spec.model}" is not offered by any configured provider; pick a model from the catalog or clear the node's model to inherit`);
      }
      agentOptions.provider = route.provider;
      agentOptions.model = route.model;
    }
    // Belt and braces over the graph-model clamp (F67): a provider rejects an over-cap
    // `max_tokens` with a 400 before the model runs, and a graph may reach us without `fromJSON`.
    const maxTokens = Math.min(spec.maxTokens, SAFE_MAX_TOKENS);
    if (maxTokens > 0) agentOptions.maxTokens = maxTokens;
    try {
      const activation = await this.deps.subagents.startActivation({
        provider: 'spawn',
        label: spec.title,
        name: spec.name,
        childId,
        prompt: [{ type: 'text', text: spec.user }],
        parent,
        signal: controller.signal,
        delivery: 'caller',
        ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {}),
        ...(spec.preset !== undefined && spec.preset !== '' ? { agentPreset: spec.preset } : {}),
      });
      return Object.assign(activation, { abort: (): void => controller.abort() });
    } catch (error) {
      throw new SpawnError('START_FAILED', messageOf(error));
    }
  }
}
