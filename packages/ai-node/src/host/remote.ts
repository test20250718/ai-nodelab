/**
 * AiNodeRemote — the Host Remote the Client calls through `ctx.connection.rpc.call('/api', 'aiNode/<method>', …)`.
 *
 * Typert SRC mode (docs/03 U8): methods take ONE named object parameter, return JSON-safe values,
 * and are marked with the standard `@Remote` method decorator. Because the base class
 * (`TypertRemoteService`) is resolved at runtime from the running installation (F36), the class
 * is built inside `mount()` and the decorator is applied with the compiler's own lowering helpers
 * (`__esDecorate` / `__runInitializers`, copied verbatim from DSH's compiled output — S0-2 probe).
 * esbuild is told to keep this file as-is except for type stripping.
 */
import { getConfig, type AiNodeConfig } from './config.ts';
import { REMOTE_NAMESPACE } from '../shared/protocol.ts';
import type { GraphDeleteRequest, GraphGetRequest, GraphSaveRequest, PingRequest, QueueAddItemRequest, QueueCreateRequest, QueueDecideRequest, QueueIdRequest, QueueItemIdRequest, QueueListRequest, QueueMoveItemRequest, QueueUpdateItemRequest, RunGetRequest, RunAnswerRequest, RunKeepWaitingRequest, RunListBySessionRequest, RunRetryFailedRequest, RunStartRequest, RunStopRequest, RemoteReply, WatchQueuesRequest, WatchRunRequest, WechatLoginPollReply, WechatLoginPollRequest, WechatLoginStartReply, WechatLoginStartRequest, WechatSendTestReply, WechatSendTestRequest, WechatStatusReply, WechatStatusRequest, WechatUnbindReply, WechatUnbindRequest } from '../shared/protocol.ts';
import type { Graph } from '../../../graph-model/src/index.ts';
import type { GraphStore, GraphSummary } from './graph-store.ts';
import type { RunStore } from './run-store.ts';
import type { Runner } from './runner.ts';
import type { WechatModule } from './wechat/index.ts';
import type { Run, RunSummary } from '../shared/run-types.ts';
import type { Queue, QueueFailurePolicy } from '../shared/queue-types.ts';
import type { QueueStore } from './queue-store.ts';
import type { QueueDecision, Scheduler, SchedulerResult } from './scheduler.ts';

type RemoteDecorator = (options: { name?: string; mode?: 'stream'; resources?: unknown }) => (method: unknown, context: unknown) => unknown;
type TypertRemoteServiceBase = new (ctx: unknown, serviceKey: string, options?: unknown) => object;

export interface AiNodeDeps {
  graphs: GraphStore;
  runs: RunStore;
  runner: Runner;
  /** The session a Remote call speaks for. SRC calls carry no identity, so the Client passes `sessionId`; S2-2 records the trust decision. */
  now?: () => number;
  /** WeChat ClawBot channel (S9-1); absent where the storage scope never opened — the methods then answer `UNAVAILABLE`. */
  wechat?: WechatModule;
  /** Requirement queues (S11-1); absent when the stores never opened — the methods then answer `UNAVAILABLE`. */
  queues?: QueueStore;
  scheduler?: Scheduler;
}

const WECHAT_UNAVAILABLE = 'wechat module not mounted';
const QUEUE_UNAVAILABLE = 'queue scheduler not mounted';

function fail<T>(code: string, message: string): RemoteReply<T> {
  return { ok: false, code, message };
}

/** TypeScript 5.x decorator-lowering helpers (verbatim from dsh-subagent's compiled output). */
function runInitializers(thisArg: unknown, initializers: readonly ((this: unknown, value?: unknown) => unknown)[], value?: unknown): unknown {
  const useValue = arguments.length > 2;
  for (let i = 0; i < initializers.length; i++) value = useValue ? initializers[i]!.call(thisArg, value) : initializers[i]!.call(thisArg);
  return useValue ? value : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function esDecorate(ctor: any, decorators: readonly unknown[], context: Record<string, unknown>, extraInitializers: unknown[]): void {
  function accept(f: unknown): unknown {
    if (f !== undefined && typeof f !== 'function') throw new TypeError('Function expected');
    return f;
  }
  const kind = context.kind as string;
  const key = kind === 'getter' ? 'get' : kind === 'setter' ? 'set' : 'value';
  const target = ctor.prototype as Record<string, unknown>;
  const descriptor = Object.getOwnPropertyDescriptor(target, context.name as string) ?? {};
  for (let i = decorators.length - 1; i >= 0; i--) {
    const ctx: Record<string, unknown> = { ...context, access: { ...((context.access as object) ?? {}) } };
    ctx.addInitializer = (f: unknown) => extraInitializers.push(accept(f));
    const result = (decorators[i] as (m: unknown, c: unknown) => unknown)(descriptor[key], ctx);
    if (result !== undefined) descriptor[key] = accept(result);
  }
  Object.defineProperty(target, context.name as string, descriptor);
}

/** Plain data class whose methods the Remote delegates to; keeps the decorated shell tiny. */
export class AiNodeService {
  readonly deps: AiNodeDeps;

  constructor(deps: AiNodeDeps) {
    this.deps = deps;
  }

  async graphList(_request: Record<string, never>): Promise<RemoteReply<{ graphs: GraphSummary[] }>> {
    return { ok: true, data: { graphs: this.deps.graphs.list() } };
  }

  async graphGet(request: GraphGetRequest): Promise<RemoteReply<{ graph: Graph }>> {
    const graph = this.deps.graphs.get(request.graphId);
    return graph === undefined ? fail('NOT_FOUND', `no graph ${request.graphId}`) : { ok: true, data: { graph } };
  }

  async graphSave(request: GraphSaveRequest): Promise<RemoteReply<{ graph: Graph; isNew: boolean }>> {
    const incoming = request.graph;
    if (typeof incoming !== 'object' || incoming === null) return fail('BAD_REQUEST', 'graph must be an object');
    const id = (incoming as { id?: unknown }).id;
    const isNew = typeof id !== 'string' || this.deps.graphs.get(id) === undefined;
    try {
      const graph = await this.deps.graphs.save(incoming as Graph);
      return { ok: true, data: { graph, isNew } };
    } catch (error) {
      return fail('BAD_GRAPH', String((error as Error)?.message ?? error));
    }
  }

  async graphDelete(request: GraphDeleteRequest): Promise<RemoteReply<{ ok: boolean }>> {
    // A graph with a live or paused run keeps its record until that run ends (the run holds its snapshot).
    const busy = this.deps.runs.listAll().some((run) => run.graphId === request.graphId && (run.status === 'running' || run.status === 'paused'));
    if (busy) return fail('GRAPH_BUSY', 'this graph has a running or paused run; stop it first');
    return { ok: true, data: { ok: await this.deps.graphs.delete(request.graphId) } };
  }

  async runStart(request: RunStartRequest & { sessionId?: string }): Promise<RemoteReply<{ run: Run }>> {
    const sessionId = request.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) return fail('BAD_REQUEST', 'sessionId is required');
    const started = await this.deps.runner.start(sessionId, request.graphId, request.inputs ?? {});
    return started.ok ? { ok: true, data: { run: started.run } } : fail(started.code, started.message);
  }

  async runStop(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>> {
    const stopped = this.deps.runner.stop(request.runId);
    return stopped.ok ? { ok: true, data: { run: stopped.run } } : fail(stopped.code, stopped.message);
  }

  /** Pause a running run (S6-3): children cancelled, nodes keep `paused`, `resume` re-enters the loop. */
  async runPause(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>> {
    const paused = this.deps.runner.pause(request.runId);
    return paused.ok ? { ok: true, data: { run: paused.run } } : fail(paused.code, paused.message);
  }

  /** Resume a paused run (S6-3). */
  async runResume(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>> {
    const resumed = this.deps.runner.resume(request.runId);
    return resumed.ok ? { ok: true, data: { run: resumed.run } } : fail(resumed.code, resumed.message);
  }

  /** S11-7: continue a failed run from the node that failed. */
  async runRetryFailed(request: RunRetryFailedRequest): Promise<RemoteReply<{ run: Run }>> {
    const retried = this.deps.runner.retryFailed(request.runId);
    return retried.ok ? { ok: true, data: { run: retried.run } } : fail(retried.code, retried.message);
  }

  /** Human answer for a `waiting_human` node (docs/02 §6, F64): continues the child with it. */
  async runAnswer(request: RunAnswerRequest): Promise<RemoteReply<{ run: Run }>> {
    if (typeof request.answer !== 'string') return fail('BAD_REQUEST', 'answer must be a string');
    const answered = await this.deps.runner.answer(request.runId, request.nodeId, request.answer);
    const run = this.deps.runs.get(request.runId);
    return answered.ok && run !== undefined ? { ok: true, data: { run } } : fail(answered.ok ? 'NOT_FOUND' : answered.code, answered.ok ? `no run ${request.runId}` : answered.message);
  }

  /** S11-4: drop the countdown on a `waiting_human` node; it then waits for a typed answer. */
  async runKeepWaiting(request: RunKeepWaitingRequest): Promise<RemoteReply<{ run: Run }>> {
    const kept = this.deps.runner.keepWaiting(request.runId, request.nodeId);
    const run = this.deps.runs.get(request.runId);
    return kept.ok && run !== undefined ? { ok: true, data: { run } } : fail(kept.ok ? 'NOT_FOUND' : kept.code, kept.ok ? `no run ${request.runId}` : kept.message);
  }

  async runGet(request: RunGetRequest): Promise<RemoteReply<{ run: Run }>> {
    const run = this.deps.runs.get(request.runId);
    return run === undefined ? fail('NOT_FOUND', `no run ${request.runId}`) : { ok: true, data: { run } };
  }

  async runListBySession(request: RunListBySessionRequest): Promise<RemoteReply<{ runs: RunSummary[] }>> {
    return { ok: true, data: { runs: this.deps.runs.listBySession(request.sessionId) } };
  }

  // Requirement queues (S11-2): thin wrappers over the scheduler; every command answers with the queue it changed.

  private queueReply(result: SchedulerResult | Promise<SchedulerResult>): Promise<RemoteReply<{ queue: Queue }>> {
    return Promise.resolve(result).then((settled) => (settled.ok ? { ok: true, data: { queue: settled.queue } } : fail(settled.code, settled.message)));
  }

  private queueGate(): Scheduler | undefined {
    return this.deps.scheduler;
  }

  async queueList(request: QueueListRequest): Promise<RemoteReply<{ queues: Queue[] }>> {
    if (this.deps.queues === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return { ok: true, data: { queues: this.deps.queues.listBySession(request.sessionId) } };
  }

  async queueCreate(request: QueueCreateRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    if (typeof request.sessionId !== 'string' || typeof request.graphId !== 'string') return fail('BAD_REQUEST', 'sessionId and graphId are required');
    const onFailure: QueueFailurePolicy | undefined = request.onFailure === 'ask' || request.onFailure === 'skip' || request.onFailure === 'stop' ? request.onFailure : undefined;
    return this.queueReply(scheduler.createQueue({ ...request, onFailure }));
  }

  async queueAddItem(request: QueueAddItemRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    if (typeof request.text !== 'string') return fail('BAD_REQUEST', 'text must be a string');
    return this.queueReply(scheduler.addItem(request.queueId, request.text, request.position === 'top' ? 'top' : 'bottom'));
  }

  async queueUpdateItem(request: QueueUpdateItemRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    if (request.text !== undefined && typeof request.text !== 'string') return fail('BAD_REQUEST', 'text must be a string');
    if (request.state !== undefined && request.state !== 'queued' && request.state !== 'held') return fail('BAD_REQUEST', 'state must be queued or held');
    return this.queueReply(scheduler.updateItem(request.queueId, request.itemId, { ...(request.text === undefined ? {} : { text: request.text }), ...(request.state === undefined ? {} : { state: request.state }) }));
  }

  async queueMoveItem(request: QueueMoveItemRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    const where = request.where === 'top' || request.where === 'up' || request.where === 'down' || request.where === 'bottom' ? request.where : undefined;
    if (where === undefined) return fail('BAD_REQUEST', 'where must be top, up, down or bottom');
    return this.queueReply(scheduler.moveItem(request.queueId, request.itemId, where));
  }

  async queueRemoveItem(request: QueueItemIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.removeItem(request.queueId, request.itemId));
  }

  async queueRetryItem(request: QueueItemIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.retryItem(request.queueId, request.itemId, request.mode === 'continue' ? 'continue' : 'start'));
  }

  async queuePause(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.pause(request.queueId));
  }

  async queueStop(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.stop(request.queueId));
  }

  async queueStart(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.start(request.queueId));
  }

  async queueDecide(request: QueueDecideRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    const decision: QueueDecision | undefined = request.decision === 'skip' || request.decision === 'retry' || request.decision === 'continue' || request.decision === 'stop' ? request.decision : undefined;
    if (decision === undefined) return fail('BAD_REQUEST', 'decision must be skip, retry, continue or stop');
    return this.queueReply(scheduler.decide(request.queueId, decision));
  }

  async queueDelete(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>> {
    const scheduler = this.queueGate();
    if (scheduler === undefined) return fail('UNAVAILABLE', QUEUE_UNAVAILABLE);
    return this.queueReply(scheduler.removeQueue(request.queueId));
  }

  /** Stream (S11-2): the session's queues now, then every change, until the Client cancels. */
  async *watchQueues(request: WatchQueuesRequest, signal: AbortSignal): AsyncIterable<{ queues: Queue[] }> {
    const queues = this.deps.queues;
    if (queues === undefined) return;
    const snapshot = (): { queues: Queue[] } => ({ queues: queues.listBySession(request.sessionId) });
    const pending: { queues: Queue[] }[] = [];
    let wake: (() => void) | undefined;
    const unsubscribe = queues.subscribe(() => {
      pending.push(snapshot());
      wake?.();
      wake = undefined;
    });
    const aborted = new Promise<undefined>((resolve) => {
      signal.addEventListener('abort', () => {
        resolve(undefined);
        wake?.();
        wake = undefined;
      }, { once: true });
    });
    try {
      yield snapshot();
      for (;;) {
        const next = pending.shift();
        if (next === undefined) {
          const item = await Promise.race([new Promise<{ queues: Queue[] } | undefined>((resolve) => { wake = () => resolve(pending.shift()); }), aborted]);
          if (item === undefined) return;
          yield item;
          continue;
        }
        yield next;
      }
    } finally {
      unsubscribe();
    }
  }

  /** The deployment defaults the Client edits against (S6-2): the default chain and the parallel cap. */
  async configGet(_request: Record<string, never>): Promise<RemoteReply<{ config: AiNodeConfig }>> {
    return { ok: true, data: { config: getConfig() } };
  }

  /** Stream: the current run immediately, then every change until the run settles or the Client cancels. */
  async *watchRun(request: WatchRunRequest, signal: AbortSignal): AsyncIterable<Run> {
    const runs = this.deps.runs;
    let current = runs.get(request.runId);
    if (current === undefined) return;
    const queue: Run[] = [];
    let wake: (() => void) | undefined;
    const unsubscribe = runs.subscribe((run) => {
      if (run.id !== request.runId) return;
      queue.push(run);
      wake?.();
      wake = undefined;
    });
    const aborted = new Promise<undefined>((resolve) => {
      signal.addEventListener('abort', () => {
        resolve(undefined);
        wake?.();
        wake = undefined;
      }, { once: true });
    });
    try {
      yield current;
      while (current.status === 'running' || current.status === 'paused') {
        const next = queue.shift();
        if (next === undefined) {
          const item = await Promise.race([new Promise<Run>((resolve) => { wake = () => resolve(queue.shift() as Run); }), aborted]);
          if (item === undefined) return;
          current = item;
        } else {
          current = next;
        }
        yield current;
      }
    } finally {
      unsubscribe();
    }
  }

  async ping(request: PingRequest): Promise<RemoteReply<{ text: string; at: string }>> {
    return { ok: true, data: { text: request.text ?? 'pong', at: new Date().toISOString() } };
  }

  // WeChat ClawBot (S9-1): the logic lives in `WechatModule`; each method is one delegation.

  async wechatStatus(_request: WechatStatusRequest): Promise<RemoteReply<WechatStatusReply>> {
    return this.deps.wechat === undefined ? fail('UNAVAILABLE', WECHAT_UNAVAILABLE) : { ok: true, data: this.deps.wechat.status() };
  }

  async wechatLoginStart(_request: WechatLoginStartRequest): Promise<RemoteReply<WechatLoginStartReply>> {
    return this.deps.wechat?.loginStart() ?? fail('UNAVAILABLE', WECHAT_UNAVAILABLE);
  }

  async wechatLoginPoll(request: WechatLoginPollRequest): Promise<RemoteReply<WechatLoginPollReply>> {
    return this.deps.wechat?.loginPoll(request) ?? fail('UNAVAILABLE', WECHAT_UNAVAILABLE);
  }

  async wechatUnbind(_request: WechatUnbindRequest): Promise<RemoteReply<WechatUnbindReply>> {
    const wechat = this.deps.wechat;
    if (wechat === undefined) return fail('UNAVAILABLE', WECHAT_UNAVAILABLE);
    await wechat.unbind();
    return { ok: true, data: { ok: true } };
  }

  async wechatSendTest(_request: WechatSendTestRequest): Promise<RemoteReply<WechatSendTestReply>> {
    const wechat = this.deps.wechat;
    if (wechat === undefined) return fail('UNAVAILABLE', WECHAT_UNAVAILABLE);
    try {
      return { ok: true, data: await wechat.sendTest() };
    } catch (error) {
      return fail('WECHAT', String((error as Error)?.message ?? error));
    }
  }
}

/**
 * Build the decorated Remote class. Each public method is a one-line delegation to the plain
 * `AiNodeService` (the logic lives there and is unit-tested); `Remote` is a standard method
 * decorator that also registers an instance initializer, so the class is shaped the way the
 * compiler emits decorated classes (static block + leading field).
 */
export function makeRemoteClass(Base: TypertRemoteServiceBase, Remote: RemoteDecorator): new (ctx: unknown, deps: AiNodeDeps) => RemoteFace {
  const extra: unknown[] = [];
  const dec = (name: string, mode?: 'stream') => [Remote({ name, ...(mode ? { mode } : {}) })];
  const decorate = (ctor: unknown, name: string, mode?: 'stream') => {
    esDecorate(ctor, dec(name, mode), {
      kind: 'method', name, static: false, private: false,
      access: { has: (o: unknown) => name in (o as object), get: (o: unknown) => (o as Record<string, unknown>)[name] },
    }, extra);
  };

  // IIFE so the static block can name its own class through the `_classSuper`-style binding the
  // compiler emits: a class expression's `static {}` runs before the outer `const` is initialized,
  // so referencing the class by its outer name there is a TDZ error (seen in DSH: "Cannot access
  // 'AiNodeRemote' before initialization"). `this` inside `static {}` IS the constructor.
  const AiNodeRemote = class AiNodeRemote extends (Base as TypertRemoteServiceBase) {
    static {
      for (const name of ['graphList', 'graphGet', 'graphSave', 'graphDelete', 'runStart', 'runStop', 'runPause', 'runResume', 'runRetryFailed', 'runAnswer', 'runKeepWaiting', 'queueList', 'queueCreate', 'queueAddItem', 'queueUpdateItem', 'queueMoveItem', 'queueRemoveItem', 'queueRetryItem', 'queuePause', 'queueStop', 'queueStart', 'queueDecide', 'queueDelete', 'runGet', 'runListBySession', 'configGet', 'ping', 'wechatStatus', 'wechatLoginStart', 'wechatLoginPoll', 'wechatUnbind', 'wechatSendTest'] as const) {
        decorate(this, name);
      }
      decorate(this, 'watchRun', 'stream');
      decorate(this, 'watchQueues', 'stream');
    }
    private readonly __initializers: unknown;
    private readonly service: AiNodeService;

    constructor(ctx: unknown, deps: AiNodeDeps) {
      super(ctx, REMOTE_NAMESPACE);
      this.__initializers = runInitializers(this, extra as ((this: unknown, value?: unknown) => unknown)[]);
      this.service = new AiNodeService(deps);
    }

    graphList(request: Record<string, never>) { return this.service.graphList(request); }
    graphGet(request: GraphGetRequest) { return this.service.graphGet(request); }
    graphSave(request: GraphSaveRequest) { return this.service.graphSave(request); }
    graphDelete(request: GraphDeleteRequest) { return this.service.graphDelete(request); }
    runStart(request: RunStartRequest & { sessionId?: string }) { return this.service.runStart(request); }
    runStop(request: RunStopRequest) { return this.service.runStop(request); }
    runPause(request: RunStopRequest) { return this.service.runPause(request); }
    runResume(request: RunStopRequest) { return this.service.runResume(request); }
    runRetryFailed(request: RunRetryFailedRequest) { return this.service.runRetryFailed(request); }
    runAnswer(request: RunAnswerRequest) { return this.service.runAnswer(request); }
    runKeepWaiting(request: RunKeepWaitingRequest) { return this.service.runKeepWaiting(request); }
    runGet(request: RunGetRequest) { return this.service.runGet(request); }
    runListBySession(request: RunListBySessionRequest) { return this.service.runListBySession(request); }
    queueList(request: QueueListRequest) { return this.service.queueList(request); }
    queueCreate(request: QueueCreateRequest) { return this.service.queueCreate(request); }
    queueAddItem(request: QueueAddItemRequest) { return this.service.queueAddItem(request); }
    queueUpdateItem(request: QueueUpdateItemRequest) { return this.service.queueUpdateItem(request); }
    queueMoveItem(request: QueueMoveItemRequest) { return this.service.queueMoveItem(request); }
    queueRemoveItem(request: QueueItemIdRequest) { return this.service.queueRemoveItem(request); }
    queueRetryItem(request: QueueItemIdRequest) { return this.service.queueRetryItem(request); }
    queuePause(request: QueueIdRequest) { return this.service.queuePause(request); }
    queueStop(request: QueueIdRequest) { return this.service.queueStop(request); }
    queueStart(request: QueueIdRequest) { return this.service.queueStart(request); }
    queueDecide(request: QueueDecideRequest) { return this.service.queueDecide(request); }
    queueDelete(request: QueueIdRequest) { return this.service.queueDelete(request); }
    configGet(request: Record<string, never>) { return this.service.configGet(request); }
    watchRun(request: WatchRunRequest, signal: AbortSignal) { return this.service.watchRun(request, signal); }
    watchQueues(request: WatchQueuesRequest, signal: AbortSignal) { return this.service.watchQueues(request, signal); }
    ping(request: PingRequest) { return this.service.ping(request); }
    wechatStatus(request: WechatStatusRequest) { return this.service.wechatStatus(request); }
    wechatLoginStart(request: WechatLoginStartRequest) { return this.service.wechatLoginStart(request); }
    wechatLoginPoll(request: WechatLoginPollRequest) { return this.service.wechatLoginPoll(request); }
    wechatUnbind(request: WechatUnbindRequest) { return this.service.wechatUnbind(request); }
    wechatSendTest(request: WechatSendTestRequest) { return this.service.wechatSendTest(request); }
  };
  return AiNodeRemote;
}

/** The mounted instance as the Host sees it. */
export interface RemoteFace {
  graphList(request: Record<string, never>): Promise<RemoteReply<{ graphs: GraphSummary[] }>>;
  graphGet(request: GraphGetRequest): Promise<RemoteReply<{ graph: Graph }>>;
  graphSave(request: GraphSaveRequest): Promise<RemoteReply<{ graph: Graph; isNew: boolean }>>;
  graphDelete(request: GraphDeleteRequest): Promise<RemoteReply<{ ok: boolean }>>;
  runStart(request: RunStartRequest & { sessionId?: string }): Promise<RemoteReply<{ run: Run }>>;
  runStop(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>>;
  runPause(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>>;
  runResume(request: RunStopRequest): Promise<RemoteReply<{ run: Run }>>;
  runRetryFailed(request: RunRetryFailedRequest): Promise<RemoteReply<{ run: Run }>>;
  runAnswer(request: RunAnswerRequest): Promise<RemoteReply<{ run: Run }>>;
  runKeepWaiting(request: RunKeepWaitingRequest): Promise<RemoteReply<{ run: Run }>>;
  runGet(request: RunGetRequest): Promise<RemoteReply<{ run: Run }>>;
  runListBySession(request: RunListBySessionRequest): Promise<RemoteReply<{ runs: RunSummary[] }>>;
  queueList(request: QueueListRequest): Promise<RemoteReply<{ queues: Queue[] }>>;
  queueCreate(request: QueueCreateRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueAddItem(request: QueueAddItemRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueUpdateItem(request: QueueUpdateItemRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueMoveItem(request: QueueMoveItemRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueRemoveItem(request: QueueItemIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueRetryItem(request: QueueItemIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queuePause(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueStop(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueStart(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueDecide(request: QueueDecideRequest): Promise<RemoteReply<{ queue: Queue }>>;
  queueDelete(request: QueueIdRequest): Promise<RemoteReply<{ queue: Queue }>>;
  configGet(request: Record<string, never>): Promise<RemoteReply<{ config: AiNodeConfig }>>;
  watchRun(request: WatchRunRequest, signal: AbortSignal): AsyncIterable<Run>;
  watchQueues(request: WatchQueuesRequest, signal: AbortSignal): AsyncIterable<{ queues: Queue[] }>;
  ping(request: PingRequest): Promise<RemoteReply<{ text: string; at: string }>>;
  wechatStatus(request: WechatStatusRequest): Promise<RemoteReply<WechatStatusReply>>;
  wechatLoginStart(request: WechatLoginStartRequest): Promise<RemoteReply<WechatLoginStartReply>>;
  wechatLoginPoll(request: WechatLoginPollRequest): Promise<RemoteReply<WechatLoginPollReply>>;
  wechatUnbind(request: WechatUnbindRequest): Promise<RemoteReply<WechatUnbindReply>>;
  wechatSendTest(request: WechatSendTestRequest): Promise<RemoteReply<WechatSendTestReply>>;
}
