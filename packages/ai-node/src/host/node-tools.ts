/**
 * node-tools.ts — what the runner installs on a node's child agent (docs/02 §5).
 *
 * 前提变更（S0-2 / S8-4）：不自造 `submit_output`；DSH v0.3.0-rc.4 起运行时也没有 `structured_output` 了，
 * 子代理的最终文本就是产出。本文件因此只负责**观察与预算**：
 *   - 角色作为子代理的系统提示段（`agent.ctx.systemPrompt.section`，不插值）；
 *   - `agent/pre-step`（waterfall，**必须 `return next()`**）计步，超过 `maxSteps` 取消子代理；
 *   - `tools/result` 取最近工具名（卡片摘要）。
 * 所有注册包在 `agent.ctx.effect()` 里，disposer 同时留在插件的 Map（F14）；`agent/disposed` 时回收。
 * S5-1 在这里追加 `makeEscalate`。
 */
import type { AgentCtxLike, AgentLike, Disposer } from './cordis-types.ts';
import type { WorkEntry } from '../shared/run-types.ts';
import { makeWorklogTool } from './worklog.ts';

export interface ChildObserverSpec {
  /** System prompt section text (the node's role). */
  system: string;
  /** Step budget; the child is cancelled once it has entered more steps than this. */
  maxSteps: number;
  /** The run's work log when this child starts (S8-2): rendered into the prompt so it sees prior work. */
  worklogSoFar?: readonly WorkEntry[];
  /** The node's id/title, stamped on every work-log entry this child records. */
  worklogBy?: { nodeId: string; nodeTitle: string };
}

export interface ChildObservers {
  onStep(step: number): void;
  onTool(name: string): void;
  /** The child's turn/step errored (`agent/error`): the raw failure text, used as the diagnostic DSH omits. */
  onError(detail: string): void;
  /**
   * The child called the runtime's `structured_output` tool: `submission` is its parsed arguments.
   * Kept for diagnostics; the node's result comes from `activation.result` (a schema child submits
   * exactly once — F66 — so there is no "continued" submission to catch).
   */
  onStructured(submission: unknown): void;
  /**
   * A budget guard fired and the child was cancelled (docs/01 D5, S5-3): `kind` is `steps` or
   * `repeat`. The runner turns it into an automatic escalation.
   */
  onBudget(kind: BudgetKind, detail: string): void;
  /** The child recorded an entry in the run's shared work log through the `worklog` tool (S8-2). */
  onWorklog?(entry: WorkEntry): void;
}

export type BudgetKind = 'steps' | 'repeat' | 'timeout';

/** Per-child mutable state the installed listeners close over. */
export interface ChildState {
  steps: number;
  /** The budget guard that cancelled this child, with its human-readable detail; null while none did. */
  budgetHit: { kind: BudgetKind; detail: string } | null;
  /** Last `agent/error` message (the local spawn provider reports turn errors without a diagnostic). */
  error: string | null;
  /** Number of `structured_output` calls seen (one per schema child; F66). */
  submissions: number;
  /** Repeat-call guard: the last tool call's `name + JSON(arguments)` and how many times in a row. */
  lastCall: { key: string; count: number } | null;
}

export function newChildState(): ChildState {
  return { steps: 0, budgetHit: null, error: null, submissions: 0, lastCall: null };
}

/** Consecutive identical tool calls (same name AND same arguments) that trip the repeat guard. */
export const REPEAT_CALL_LIMIT = 3;

/** The tool a schema child used to submit before DSH v0.3.0-rc.4 (gone); kept so the repeat guard still skips it on old logs. */
export const STRUCTURED_OUTPUT_TOOL = 'structured_output';

/** Text of an `agent/error` payload: an `LlmError` carries `failure.{message,code}`; anything else its message. */
export function describeAgentError(error: unknown): string {
  if (error === null || typeof error !== 'object') return String(error);
  const e = error as { message?: unknown; code?: unknown; failure?: { message?: unknown; code?: unknown } };
  const message = typeof e.failure?.message === 'string' ? e.failure.message : typeof e.message === 'string' ? e.message : '';
  const code = typeof e.failure?.code === 'string' ? e.failure.code : typeof e.code === 'string' ? e.code : '';
  if (message === '') return code !== '' ? code : String(error);
  return code !== '' ? `${message} (${code})` : message;
}

/** System-prompt section order: right after the deployment persona prefix (order 0). */
export const ROLE_SECTION_ORDER = 1;
export const ROLE_SECTION_NAME = 'ai-node:role';

/**
 * Install the observers on one child agent. Returns the combined disposer; the caller keeps it
 * in the plugin's own registry as well (unloading the plugin does not unwind `agent.ctx` by itself).
 */
export function installChildObservers(agent: AgentLike, spec: ChildObserverSpec, observers: ChildObservers, state: ChildState): Disposer {
  const ctx: AgentCtxLike = agent.ctx;
  const disposers: Disposer[] = [];
  if (ctx.systemPrompt !== undefined && spec.system.trim() !== '') {
    disposers.push(ctx.systemPrompt.section({ name: ROLE_SECTION_NAME, order: ROLE_SECTION_ORDER, text: spec.system, interpolate: false }));
  }
  const offPreStep = ctx.on('agent/pre-step', (...args: unknown[]) => {
    // Observers run inside the child's own step waterfall: a bug on our side must never fail
    // the child's step, and the decision must always pass through (`return next()`).
    try {
      state.steps += 1;
      observers.onStep(state.steps);
      if (spec.maxSteps > 0 && state.steps > spec.maxSteps && state.budgetHit === null) {
        state.budgetHit = { kind: 'steps', detail: `步数达到上限 ${spec.maxSteps}` };
        observers.onBudget('steps', state.budgetHit.detail);
        agent.cancel({ kind: 'hook', reason: `ai-node: step budget (${spec.maxSteps}) exceeded` });
      }
    } catch (error) {
      console.error('[ai-node] child observer failed', error);
    }
    const next = args[args.length - 1];
    return typeof next === 'function' ? (next as () => unknown)() : undefined;
  }) as Disposer;
  const offTool = ctx.on('tools/result', (...args: unknown[]) => {
    try {
      const exec = args[0] as { name?: unknown; arguments?: unknown } | undefined;
      if (exec !== null && typeof exec === 'object' && typeof exec.name === 'string') {
        observers.onTool(exec.name);
        // The schema child's submission, read off the tool call itself (diagnostics; the result
        // itself comes from `activation.result`).
        if (exec.name === STRUCTURED_OUTPUT_TOOL && state.submissions === 0) {
          state.submissions += 1;
          observers.onStructured(exec.arguments);
        }
        // Repeat guard (docs/01 D5): the same tool with the same arguments over and over means the
        // child is stuck in a loop; cancel it and let the chain decide (S5-3).
        if (state.budgetHit === null && exec.name !== STRUCTURED_OUTPUT_TOOL) {
          let key = exec.name;
          try {
            key = `${exec.name}:${JSON.stringify(exec.arguments ?? null)}`;
          } catch {
            key = `${exec.name}:<unserializable>`;
          }
          const count = state.lastCall?.key === key ? state.lastCall.count + 1 : 1;
          state.lastCall = { key, count };
          if (count >= REPEAT_CALL_LIMIT) {
            state.budgetHit = { kind: 'repeat', detail: `重复调用 ${exec.name} ${count} 次（参数相同）` };
            observers.onBudget('repeat', state.budgetHit.detail);
            agent.cancel({ kind: 'hook', reason: `ai-node: repeat guard (${exec.name} ×${count})` });
          }
        }
      }
    } catch (error) {
      console.error('[ai-node] child observer failed', error);
    }
  }) as Disposer;
  // The local spawn provider ends an errored turn as `stopReason:'error'` WITHOUT a diagnostic
  // (dsh-subagent/src/activation.ts captureLocalResult); the cause is only in `agent/error`
  // (dsh-agent-loop/src/agent.ts throwError) — keep it so the node record can say what happened.
  const offError = ctx.on('agent/error', (...args: unknown[]) => {
    try {
      const payload = args[0] as { error?: unknown } | undefined;
      const detail = describeAgentError(payload?.error);
      state.error = state.error === null ? detail : `${state.error}; ${detail}`;
      observers.onError(detail);
    } catch (error) {
      console.error('[ai-node] child observer failed', error);
    }
  }) as Disposer;
  const unwind = (): void => {
    offPreStep();
    offTool();
    offError();
    for (const dispose of disposers.splice(0)) void dispose();
  };
  // The shared work log tool (S8-2): offered when the caller says who is recording.
  if (spec.worklogBy !== undefined && observers.onWorklog !== undefined) {
    const offWorklog = makeWorklogTool(ctx as AgentCtxLike & { tools?: { register(definition: unknown): () => void } }, {
      nodeId: spec.worklogBy.nodeId,
      nodeTitle: spec.worklogBy.nodeTitle,
      onEntry: (entry) => observers.onWorklog?.(entry),
    });
    if (offWorklog !== null) disposers.push(offWorklog);
  }
  ctx.effect(() => unwind, 'ai-node: child observers');
  return unwind;
}
