/**
 * config.ts — the plugin's deployment config (docs/01 D4, S6-2; `cordis.patch.yml` → `config:`).
 *
 * Declared as a Standard-Schema object by hand (`~standard.validate`) so no schema library is
 * imported (docs/03 F36: a linked package cannot resolve `@deepseek-ai/*` or `zod` statically).
 * Cordis calls `Config['~standard'].validate(raw)` before `apply(ctx, config)` (cordis/src/fiber.ts:50).
 */

export interface AiNodeConfig {
  /** Deployment-default escalation chain; a graph's own `chain` overrides it. */
  escalationChain: EscalationChainLike;
  /** Concurrent `parallelSafe` agents per wave. */
  parallelCap: number;
}

export interface EscalationChainLike {
  maxEscalations: number;
  layers: EscalationLayerLike[];
  /** S11-4: minutes the human layer waits before answering with the child's recommend; null = forever. */
  autoAnswerMinutes?: number | null;
}
export type EscalationLayerLike = { kind: 'ai'; model: string; role: string } | { kind: 'human' };

/**
 * The chain's AI layers only run for nodes that opted in (`SupervisorConfig.enabled`, 2026-12-25
 * user decision: supervisors are off by default). A node that did not goes straight to the human.
 */
export const DEFAULT_CONFIG: Readonly<AiNodeConfig> = Object.freeze({
  escalationChain: {
    maxEscalations: 3,
    layers: [
      { kind: 'ai' as const, model: '', role: '你是一名 AI 工作流的监督者。你只拿到下属的上报包，看不到完整对话。你的职责是给出可立即执行的下一步；信息不足时选择 give_up。' },
      { kind: 'human' as const },
    ],
    // S11-4 (user decision 2026-12-31): ask the human, but after 20 minutes go with the child's
    // recommendation. Escalations without a recommendation still wait forever.
    autoAnswerMinutes: 20,
  },
  parallelCap: 3,
});

/** Human-readable problems with a raw config (empty = fine). Values that can be fixed are fixed by `normalizeConfig`. */
export function validateConfig(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'object') return ['config 必须是对象'];
  const problems: string[] = [];
  const record = raw as Record<string, unknown>;
  if (record.escalationChain !== undefined) {
    const chain = record.escalationChain as Partial<EscalationChainLike>;
    if (!Array.isArray(chain.layers) || chain.layers.length === 0) problems.push('escalationChain.layers 至少需要一层');
    (chain.layers ?? []).forEach((layer, index) => {
      if (layer === null || typeof layer !== 'object') {
        problems.push(`escalationChain 第 ${index + 1} 层不是对象`);
        return;
      }
      const kind = (layer as { kind?: unknown }).kind;
      if (kind !== 'ai' && kind !== 'human') problems.push(`escalationChain 第 ${index + 1} 层类型必须是 ai 或 human`);
      if (kind === 'ai' && typeof (layer as { role?: unknown }).role !== 'string') problems.push(`escalationChain 第 ${index + 1} 层（AI）缺少 role`);
    });
    const last = (chain.layers ?? [])[(chain.layers ?? []).length - 1] as { kind?: string } | undefined;
    if (last !== undefined && last.kind !== 'human') problems.push('escalationChain 最后一层必须是 human');
    if (!Number.isInteger(chain.maxEscalations) || (chain.maxEscalations as number) < 1) problems.push('escalationChain.maxEscalations 必须是不小于 1 的整数');
    const minutes = chain.autoAnswerMinutes;
    if (minutes !== undefined && minutes !== null && (!Number.isInteger(minutes) || (minutes as number) < 0)) problems.push('escalationChain.autoAnswerMinutes 必须是不小于 0 的整数（null = 不限时）');
  }
  if (record.parallelCap !== undefined && (!Number.isInteger(record.parallelCap) || (record.parallelCap as number) < 1)) {
    problems.push('parallelCap 必须是不小于 1 的整数');
  }
  for (const key of Object.keys(record)) {
    if (key !== 'escalationChain' && key !== 'parallelCap') problems.push(`未知的配置项：${key}`);
  }
  return problems;
}

/** Fill defaults and coerce known-good values; unknown keys are dropped. */
export function normalizeConfig(raw: unknown): AiNodeConfig {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const chain = (record.escalationChain ?? DEFAULT_CONFIG.escalationChain) as Partial<EscalationChainLike>;
  const rawLayers: unknown[] = Array.isArray(chain.layers) ? chain.layers : [...DEFAULT_CONFIG.escalationChain.layers];
  const layers: EscalationLayerLike[] = rawLayers.flatMap((layer): EscalationLayerLike[] => {
    if (layer === null || typeof layer !== 'object') return [];
    const l = layer as Partial<EscalationLayerLike> & { kind?: unknown };
    if (l.kind === 'human') return [{ kind: 'human' }];
    if (l.kind === 'ai') return [{ kind: 'ai', model: typeof l.model === 'string' ? l.model : '', role: typeof l.role === 'string' ? l.role : '' }];
    return [];
  });
  const cap = record.parallelCap;
  const rawMinutes = chain.autoAnswerMinutes;
  const autoAnswerMinutes = rawMinutes === null ? null : Number.isInteger(rawMinutes) && (rawMinutes as number) >= 0 ? (rawMinutes as number) : DEFAULT_CONFIG.escalationChain.autoAnswerMinutes;
  return {
    escalationChain: {
      maxEscalations: Number.isInteger(chain.maxEscalations) && (chain.maxEscalations as number) >= 1 ? (chain.maxEscalations as number) : DEFAULT_CONFIG.escalationChain.maxEscalations,
      layers,
      autoAnswerMinutes,
    },
    parallelCap: Number.isInteger(cap) && (cap as number) >= 1 ? (cap as number) : DEFAULT_CONFIG.parallelCap,
  };
}

/** The config this activation runs with (set by `apply`); the Remote reads it for the Client (S6-2). */
let currentConfig: AiNodeConfig = normalizeConfig(undefined);
export function getConfig(): AiNodeConfig {
  return currentConfig;
}
export function setConfig(config: AiNodeConfig): void {
  currentConfig = config;
}

/** The Standard-Schema face Cordis validates `config:` with. */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'ai-node' as const,
    validate(value: unknown): { value: AiNodeConfig } | { issues: { message: string; path: string[] }[] } {
      const problems = validateConfig(value);
      if (problems.length > 0) return { issues: problems.map((message) => ({ message, path: [] })) };
      return { value: normalizeConfig(value) };
    },
  },
};

export type { EscalationChain, EscalationLayer } from '../../../graph-model/src/index.ts';
import type { EscalationChain, EscalationLayer } from '../../../graph-model/src/index.ts';
