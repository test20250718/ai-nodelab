/**
 * bridgeService.ts — the glue between the WeChat poller and the S9-2 conversation bridge
 * (调研-微信ClawBot接入.md §4.2). `attachBridge()` installs ONE message handler on the
 * `WechatModule`: every inbound text meets `reduce()` with the live `listActive(runs)` slice and a
 * `question()` lookup over the RunStore; the replies go out through `sendText` (with the token of
 * the very message being answered), in order, until one fails. Actions the bridge emits are
 * executed here as later cards land: S9-3 answers, S9-4 run control. Until then they are logged.
 */
import { listActive } from './activeRuns.ts';
import { initialState, reduce, type BridgeAction, type BridgeState, type PendingQuestion } from './bridge.ts';
import type { InboundMessage } from './poller.ts';
import type { WechatModule } from './index.ts';
import type { Run } from '../../shared/run-types.ts';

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

/** Actions the bridge asks for. S9-2 only renders; answer / pause / resume / stop arrive with S9-3 / S9-4. */
export type ActionExecutor = (action: BridgeAction, message: InboundMessage) => Promise<string | undefined>;

async function logOnly(action: BridgeAction, log: BridgeLog): Promise<string | undefined> {
  log(`wechat: action ${action.kind} not wired yet (S9-3 / S9-4)`);
  return undefined;
}

/**
 * Install the bridge on `wechat`. Returns the function that uninstalls it (the effect's disposer).
 * A reply that fails to send (throttled `-2`, network, not bound) stops the remaining replies of
 * that message; the state has already advanced, which is what the user would see on the phone.
 */
export function attachBridge(wechat: WechatModule, runs: BridgeRuns, log: BridgeLog = () => undefined, execute: ActionExecutor = (action) => logOnly(action, log)): () => void {
  let state: BridgeState = initialState();
  const handler = async (message: InboundMessage): Promise<void> => {
    const result = reduce(state, message.text, {
      active: listActive(runs),
      question: (runId, nodeId) => pendingQuestionOf(runs.get(runId), nodeId),
    });
    state = result.state;
    let extra: string | undefined;
    for (const action of result.actions) {
      try {
        extra = (await execute(action, message)) ?? extra;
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
  wechat.setOnMessage(handler);
  return () => wechat.setOnMessage(undefined);
}
