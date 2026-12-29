/**
 * bridgeService.ts — the glue between the WeChat poller and the conversation bridge
 * (S9-2 + S9-3 + S9-4; 调研-微信ClawBot接入.md §4.2 / §4.3).
 *
 * `attachBridge()` installs ONE message handler on the `WechatModule`. Every inbound text first
 * runs `beforeMessage` (S9-3: flush the queued pushes with the fresh `context_token`), then meets
 * `reduce()` with the live `listActive(runs)` slice and a `question()` lookup over the RunStore,
 * and the replies go out through `sendText` (with the token of the very message being answered),
 * in order, until one fails. The actions the bridge emits are performed by the `ActionExecutor`;
 * `makeRunnerExecutor()` is the real one (`Runner.answer / pause / resume / stop` with Chinese
 * receipts), tests pass their own.
 *
 * The conversation state is closed over here and exposed through the returned handle:
 * `openAsk(runId, nodeId)` is what a push uses to make free text the answer of the question it
 * just delivered.
 */
import { listActive } from './activeRuns.ts';
import { initialState, mergePushedAsk, reduce, type BridgeAction, type BridgeState, type PendingQuestion } from './bridge.ts';
import { ALREADY_HANDLED, answeredText, answerFailedText, controlFailedText, pausedText, resumedText, stoppedText } from './texts.ts';
import type { InboundMessage } from './poller.ts';
import type { WechatModule } from './index.ts';
import type { Run } from '../../shared/run-types.ts';
import type { RunnerAnswerResult, RunnerControlResult, RunnerStopResult } from '../runner.ts';

/** What the bridge reads: the RunStore's `listAll` / `get` (structural, so tests pass a plain object). */
export interface BridgeRuns {
  listAll(): Run[];
  get(id: string): Run | undefined;
}

export interface BridgeLog {
  (line: string): void;
}

/**
 * The open human question of `nodeId` in `run`, as the bridge shows it: the node is parked on the
 * human layer and its LAST escalation is undecided. `undefined` otherwise (answered, gone, or
 * never asked).
 */
export function pendingQuestionOf(run: Run | undefined, nodeId: string): PendingQuestion | undefined {
  if (run === undefined) return undefined;
  const state = run.nodes[nodeId];
  if (state === undefined || state.status !== 'waiting_human') return undefined;
  const last = state.escalations[state.escalations.length - 1];
  if (last === undefined || last.decision !== undefined || last.packet === undefined) return undefined;
  const packet = last.packet;
  return {
    runId: run.id,
    graphName: run.graphName,
    nodeId,
    nodeTitle: packet.nodeTitle,
    question: packet.question !== undefined && packet.question !== '' ? packet.question : packet.reason,
    ...(packet.recommend === undefined ? {} : { recommend: packet.recommend }),
  };
}

/** Node ids of `run` parked on an undecided human question, in graph order (a resume receipt points at them). */
export function waitingNodeIds(run: Run | undefined): string[] {
  if (run === undefined) return [];
  return run.graphSnapshot.nodes.filter((node) => pendingQuestionOf(run, node.id) !== undefined).map((node) => node.id);
}

/** What an action may do to the conversation besides replying. */
export interface ActionContext {
  message: InboundMessage;
  /** The open question is settled: answered, or handled elsewhere. With ids only that question; otherwise whatever is open. */
  clearAsk(runId?: string, nodeId?: string): void;
  /** Make `nodeId`'s question of `runId` the one free text answers (a push, or a resume receipt). */
  openAsk(runId: string, nodeId: string): void;
}

/** Performs one bridge action; returns the receipt to append to the replies, if any. */
export type ActionExecutor = (action: BridgeAction, ctx: ActionContext) => Promise<string | undefined>;

/** The slice of `Runner` run control needs (structural, so tests pass a fake). */
export interface BridgeRunner {
  answer(runId: string, nodeId: string, text: string): Promise<RunnerAnswerResult>;
  pause(runId: string): RunnerControlResult;
  resume(runId: string): RunnerControlResult;
  stop(runId: string): RunnerStopResult;
}

/** What the caller may do with the installed bridge. */
export interface BridgeHandle {
  /** Uninstall the message handler (the effect's disposer). */
  detach(): void;
  /** Every inbound message goes through here: `beforeMessage` first, then the bridge. */
  messageArrived(message: InboundMessage): Promise<void>;
  /** A push settles the chat on a question: free text is its answer until `0`. */
  openAsk(runId: string, nodeId: string): void;
}

/** Runs before every inbound message is reduced (S9-3: flush queued pushes with the fresh token). */
export type BeforeMessage = (message: InboundMessage) => Promise<void>;

async function logOnly(action: BridgeAction, log: BridgeLog): Promise<string | undefined> {
  log(`wechat: action ${action.kind} not wired (no executor)`);
  return undefined;
}

/**
 * Install the bridge on `wechat`. A reply that fails to send (throttled `-2`, network, not bound)
 * stops the remaining replies of that message; the state has already advanced, which is what the
 * user would see on the phone.
 */
export function attachBridge(
  wechat: WechatModule,
  runs: BridgeRuns,
  log: BridgeLog = () => undefined,
  execute: ActionExecutor = (action) => logOnly(action, log),
  beforeMessage?: BeforeMessage,
): BridgeHandle {
  let state: BridgeState = initialState();
  const clearAsk = (runId?: string, nodeId?: string): void => {
    const ask = state.ask;
    if (ask === null) return;
    if (runId !== undefined && ask.runId !== runId) return;
    if (nodeId !== undefined && ask.nodeId !== nodeId) return;
    state = { ...state, ask: null };
  };
  const openAsk = (runId: string, nodeId: string): void => {
    // Like 「看」: no usable menu while answering; the pushed run is the one 控制 acts on.
    state = { ...state, menuIds: [], focused: runId, ask: { runId, nodeId } };
  };
  const messageArrived = async (message: InboundMessage): Promise<void> => {
    // The text was typed before a push that lands now could be seen: reduce against the state as
    // it was, then let the pushed question take over whatever the text left untouched.
    const before = state;
    if (beforeMessage !== undefined) {
      try {
        await beforeMessage(message);
      } catch (error) {
        log(`wechat: beforeMessage failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const pushed = state.ask !== null && state.ask !== before.ask ? state.ask : null;
    const result = reduce(before, message.text, {
      active: listActive(runs),
      question: (runId, nodeId) => pendingQuestionOf(runs.get(runId), nodeId),
    });
    state = mergePushedAsk(before, pushed, result.state);
    let extra: string | undefined;
    for (const action of result.actions) {
      try {
        extra = (await execute(action, { message, clearAsk, openAsk })) ?? extra;
      } catch (error) {
        log(`wechat: action ${action.kind} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const reply of extra === undefined ? result.replies : [...result.replies, extra]) {
      const outcome = await wechat.sendText(reply, message.contextToken);
      if (!outcome.ok) {
        log(`wechat: reply not sent (${outcome.code}): ${outcome.error}`);
        break;
      }
    }
  };
  wechat.setOnMessage(messageArrived);
  return {
    detach: () => wechat.setOnMessage(undefined),
    messageArrived,
    openAsk,
  };
}

const CONTROL_VERB = { pause: '暂停', resume: '继续', stop: '停止' } as const;

/**
 * The real executor: answers and run control through the Runner, with Chinese receipts.
 * - answer: success → 「已答复…」, `ask` cleared; `NOT_WAITING` → 「已经处理过了」, `ask`
 *   cleared (幂等: a replayed message never answers twice); any other failure → the reason, the
 *   question stays open so the next text retries (拍板: an answer is never confirmed twice).
 * - pause / resume / stop: the runner's `message` on failure; after a resume, a question that
 *   survived the pause (S6-3) is pointed out and opened; a stop closes its run's open question.
 */
export function makeRunnerExecutor(runner: BridgeRunner, runs: BridgeRuns): ActionExecutor {
  return async (action, ctx) => {
    switch (action.kind) {
      case 'answer': {
        const result = await runner.answer(action.runId, action.nodeId, action.text);
        if (result.ok) {
          ctx.clearAsk(action.runId, action.nodeId);
          return answeredText(runs.get(action.runId)?.graphName);
        }
        if (result.code === 'NOT_WAITING') {
          ctx.clearAsk(action.runId, action.nodeId);
          return ALREADY_HANDLED;
        }
        return answerFailedText(result.message);
      }
      case 'pause':
      case 'resume':
      case 'stop': {
        const result = runner[action.kind](action.runId);
        if (!result.ok) return controlFailedText(CONTROL_VERB[action.kind], result.message);
        if (action.kind === 'pause') return pausedText(result.run.graphName);
        if (action.kind === 'stop') {
          ctx.clearAsk(action.runId);
          return stoppedText(result.run.graphName);
        }
        const waiting = waitingNodeIds(result.run);
        const first = waiting[0];
        if (first !== undefined) ctx.openAsk(action.runId, first);
        return resumedText(result.run.graphName, waiting.length);
      }
      default:
        // overview / question: the bridge already rendered them.
        return undefined;
    }
  };
}
