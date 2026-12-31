/**
 * bridge.ts — the WeChat conversation as a pure state machine (S9-2 + S9-3 + S9-4; 调研-微信ClawBot接入.md §4.2).
 *
 * `reduce(state, text, deps)` maps ONE incoming message to the next state, the replies to send
 * (each already ≤ CHUNK_LIMIT chars, in order) and the actions the caller must perform. No IO:
 * the caller feeds `active` from `listActive(runs)` and answers `question()` from the RunStore,
 * then sends `replies` and runs `actions`. Commands always win over free text; while a question
 * is open (`state.ask`) every other message — free text OR a number other than 0 — is its answer,
 * so a digit can never be mistaken for a menu pick. Answers and run control are actions whose
 * receipts (success or reason) the caller produces, so they carry no reply of their own.
 */
import {
  CANCELLED,
  CANNOT_PAUSE,
  CANNOT_RESUME,
  HELP,
  LATER,
  NO_MENU,
  NO_QUESTION,
  NOT_ASKING,
  NO_RECOMMEND,
  NOTHING_TO_STOP,
  SHORT_HELP,
  answeringHint,
  listText,
  notInMenu,
  notSupported,
  overviewText,
  questionText,
  runGone,
  stopConfirmText,
} from './texts.ts';
import type { PendingQuestion } from './texts.ts';
import type { ActiveRun } from './activeRuns.ts';

export type { PendingQuestion };

/** Per-chat conversation state. Plain JSON so the caller may persist it in the wechat store. */
export interface BridgeState {
  /** Run ids behind the current numbered menu, in display order. */
  menuIds: string[];
  /** The run the user last picked (or whose question was pushed last); 「看」and 继续 / 暂停 / 停止 act on it. */
  focused: string | null;
  /** Open question (「看」, an S9-3 push or a resume receipt set it). Non-command text is its answer. */
  ask: { runId: string; nodeId: string } | null;
  /** 「停止」asked for a confirmation; the next 「确认停止」stops `focused`, anything else cancels (S9-4). */
  confirmStop: boolean;
}

export type BridgeAction =
  | { kind: 'overview'; runId: string }
  | { kind: 'question'; runId: string; nodeId: string }
  | { kind: 'pause' | 'resume' | 'stop'; runId: string }
  | { kind: 'answer'; runId: string; nodeId: string; text: string };

/** What the bridge needs from the host; both are reads, so `reduce` stays pure. */
export interface BridgeDeps {
  /** `listActive(runs)` taken when the message arrives. */
  active: readonly ActiveRun[];
  /** The open human question of `runId`/`nodeId` from the RunStore; `undefined` when there is none. */
  question: (runId: string, nodeId: string) => PendingQuestion | undefined;
}

export interface ReduceResult {
  state: BridgeState;
  /** Send in order; each is ≤ CHUNK_LIMIT chars. */
  replies: string[];
  actions: BridgeAction[];
}

/** Conservative per-message cap (调研 §4.2); `chunk` is applied to every reply. */
export const CHUNK_LIMIT = 1500;

export type Command =
  | 'status'
  | 'help'
  | 'look'
  | 'cancel'
  | 'recommend'
  | 'resume'
  | 'pause'
  | 'stop'
  | 'confirmStop';

/** Command words, matched after trim + lowercase. Chinese and English are equivalent. */
export const COMMAND_WORDS: Readonly<Record<Command, readonly string[]>> = {
  status: ['状态', '运行', 'status'],
  help: ['帮助', 'help'],
  look: ['看', '问题'],
  cancel: ['0', '取消'],
  recommend: ['推荐'],
  resume: ['继续', 'resume'],
  pause: ['暂停', 'pause'],
  stop: ['停止', 'stop'],
  confirmStop: ['确认停止'],
};

/** Iteration order; exact match only, so it matters just for readability. */
const COMMAND_ORDER: readonly Command[] = ['cancel', 'status', 'help', 'look', 'recommend', 'resume', 'pause', 'stop', 'confirmStop'];

export function initialState(): BridgeState {
  return { menuIds: [], focused: null, ask: null, confirmStop: false };
}

/**
 * Split `text` into pieces of at most `max` chars for sending. Cuts at newlines first; a single
 * line longer than `max` is cut in place. Pieces are exact substrings in order
 * (`pieces.join('') === text`, newlines included), none is empty; `''` yields no pieces.
 */
export function chunk(text: string, max = CHUNK_LIMIT): string[] {
  if (text === '') return [];
  const limit = Math.max(1, Math.floor(max));
  const out: string[] = [];
  let current = '';
  for (const token of text.split(/(?<=\n)/)) {
    // A line (with its newline) is never split when it fits in a piece of its own.
    if (token.length <= limit) {
      if (current !== '' && current.length + token.length > limit) {
        out.push(current);
        current = '';
      }
      current += token;
      continue;
    }
    // An overlong line: top up the open piece, then emit whole pieces of exactly `limit`.
    let rest = token;
    while (rest.length > limit) {
      const room = limit - current.length;
      if (room > 0) {
        current += rest.slice(0, room);
        rest = rest.slice(room);
      }
      if (current !== '') {
        out.push(current);
        current = '';
      }
    }
    // The short tail opens a piece that the following lines may join.
    current = rest;
  }
  if (current !== '') out.push(current);
  return out;
}

/** `text` is a command word, a plain number, or free text. */
export function classify(text: string): Command | 'number' | 'other' {
  const input = text.trim().toLowerCase();
  for (const name of COMMAND_ORDER) {
    if (COMMAND_WORDS[name].includes(input)) return name;
  }
  return /^\d+$/.test(input) ? 'number' : 'other';
}

function finish(state: BridgeState, replies: string[], actions: BridgeAction[]): ReduceResult {
  return { state, replies: replies.flatMap((reply) => chunk(reply)), actions };
}

export function reduce(state: BridgeState, text: string, deps: BridgeDeps): ReduceResult {
  const raw = text.trim();
  const kind = classify(raw);
  // Any message other than 「确认停止」 (or 「停止」 again, which re-asks) cancels a pending stop confirmation.
  const base: BridgeState = state.confirmStop && kind !== 'confirmStop' && kind !== 'stop' ? { ...state, confirmStop: false } : state;
  switch (kind) {
    case 'status': {
      const list = listText(deps.active);
      // While answering there is no usable menu (numbers are answers); say so under the list.
      if (base.ask !== null) {
        const title = deps.question(base.ask.runId, base.ask.nodeId)?.nodeTitle;
        return finish({ ...base, menuIds: [] }, [`${list}\n${answeringHint(title)}`], []);
      }
      return finish({ ...base, menuIds: deps.active.map((run) => run.runId) }, [list], []);
    }
    case 'help':
      return finish(base, [HELP], []);
    case 'cancel':
      return cancel(base);
    case 'look':
      return look(base, deps);
    case 'recommend':
      return recommend(base, deps);
    case 'resume':
      return control(base, deps, 'resume');
    case 'pause':
      return control(base, deps, 'pause');
    case 'stop':
      return stop(base, deps);
    case 'confirmStop':
      return confirmStop(base, deps);
    case 'number':
      // While answering (user request 2026-12-31): 1 = go with the recommendation, 0 = later on the
      // desktop; any other number is the user's own answer (a choice among the question's options).
      if (base.ask !== null) return Number(raw) === 0 ? cancel(base) : Number(raw) === 1 ? recommend(base, deps) : answer(base, raw);
      return pick(base, Number(raw), deps);
    case 'other':
      if (base.ask !== null && raw !== '') return answer(base, raw);
      return finish(base, [SHORT_HELP], []);
    default:
      return finish(base, [notSupported(raw)], []);
  }
}

/**
 * Free text (or a number) while a question is open: the answer action carries it unmodified.
 * No reply here — the caller's receipt (S9-3: answered / already handled / why not) is the reply.
 */
function answer(state: BridgeState, text: string): ReduceResult {
  const ask = state.ask;
  if (ask === null) return finish(state, [SHORT_HELP], []);
  return finish(state, [], [{ kind: 'answer', runId: ask.runId, nodeId: ask.nodeId, text }]);
}

/**
 * 「推荐」(S9-3): the recommendation IS the answer (same field and semantics as the desktop
 * 「按推荐继续」button). Without a recommendation the user is asked for their own words; with no
 * open question at all it is just a command out of place.
 */
function recommend(state: BridgeState, deps: BridgeDeps): ReduceResult {
  const ask = state.ask;
  if (ask === null) return finish(state, [NOT_ASKING], []);
  const question = deps.question(ask.runId, ask.nodeId);
  if (question === undefined) return finish({ ...state, ask: null }, [NO_QUESTION], []);
  if (question.recommend === undefined || question.recommend.trim() === '') return finish(state, [NO_RECOMMEND], []);
  return finish(state, [], [{ kind: 'answer', runId: ask.runId, nodeId: ask.nodeId, text: question.recommend }]);
}

/**
 * 继续 / 暂停 (S9-4) act on the focused run. The state is checked here so the phone gets a
 * Chinese reason, not the runner's `run is paused`; a stale focus is dropped like a stale menu.
 */
function control(state: BridgeState, deps: BridgeDeps, verb: 'pause' | 'resume'): ReduceResult {
  const run = focusedRun(state, deps);
  if (run === 'no-focus') return finish(state, [NO_MENU], []);
  if (run === 'gone') return finish({ ...state, focused: null }, [runGone()], []);
  if (verb === 'pause' && run.status !== 'running') return finish(state, [CANNOT_PAUSE], []);
  if (verb === 'resume' && run.status !== 'paused') return finish(state, [CANNOT_RESUME], []);
  return finish(state, [], [{ kind: verb, runId: run.runId }]);
}

/** 「停止」: destructive, so the first time it only asks for 「确认停止」 (S9-4). */
function stop(state: BridgeState, deps: BridgeDeps): ReduceResult {
  const run = focusedRun(state, deps);
  if (run === 'no-focus') return finish(state, [NO_MENU], []);
  if (run === 'gone') return finish({ ...state, focused: null }, [runGone()], []);
  return finish({ ...state, confirmStop: true }, [stopConfirmText(run.graphName)], []);
}

/** 「确认停止」: stops the focused run only right after 「停止」 asked for it. */
function confirmStop(state: BridgeState, deps: BridgeDeps): ReduceResult {
  if (!state.confirmStop || state.focused === null) return finish(state, [NOTHING_TO_STOP], []);
  const run = focusedRun(state, deps);
  if (run === 'no-focus' || run === 'gone') return finish({ ...state, focused: null, confirmStop: false }, [runGone()], []);
  return finish({ ...state, confirmStop: false }, [], [{ kind: 'stop', runId: run.runId }]);
}

type Focus = ActiveRun | 'no-focus' | 'gone';

function focusedRun(state: BridgeState, deps: BridgeDeps): Focus {
  if (state.focused === null) return 'no-focus';
  return deps.active.find((run) => run.runId === state.focused) ?? 'gone';
}

/** `0` / 「取消」: leave the menu and the open question. */
function cancel(state: BridgeState): ReduceResult {
  return finish(initialState(), [state.ask === null ? CANCELLED : LATER], []);
}

/** A number: pick from the menu. Out of range or no menu keeps the state as it is. */
function pick(state: BridgeState, n: number, deps: BridgeDeps): ReduceResult {
  if (n === 0) return cancel(state);
  if (state.menuIds.length === 0) return finish(state, [NO_MENU], []);
  const runId = state.menuIds[n - 1];
  if (runId === undefined) return finish(state, [notInMenu(n)], []);
  const run = deps.active.find((item) => item.runId === runId);
  if (run === undefined) {
    // The menu is stale (the run ended since); make the user refresh rather than keep missing.
    return finish({ ...state, menuIds: [], focused: null }, [runGone()], []);
  }
  return finish(
    { ...state, focused: runId, ask: null },
    [overviewText(run)],
    [{ kind: 'overview', runId }],
  );
}

/**
 * 「看」: the open question if there is one, else the first waiting node of the focused run.
 * Enters the answer state only when the RunStore still has the question, and drops the menu on
 * the way in: while answering, numbers are answers.
 */
function look(state: BridgeState, deps: BridgeDeps): ReduceResult {
  const focusedId = state.ask?.runId ?? state.focused;
  const nodeId = state.ask?.nodeId ?? deps.active.find((run) => run.runId === focusedId)?.waitingNodeIds[0];
  const question = focusedId === null || nodeId === undefined ? undefined : deps.question(focusedId, nodeId);
  if (question === undefined) return finish({ ...state, ask: null }, [NO_QUESTION], []);
  const progress = deps.active.find((run) => run.runId === question.runId)?.progress;
  return finish(
    { ...state, menuIds: [], ask: { runId: question.runId, nodeId: question.nodeId } },
    [questionText(question, progress)],
    [{ kind: 'question', runId: question.runId, nodeId: question.nodeId }],
  );
}

/**
 * A push (S9-3) may open a question while the user's message is already on its way: that text
 * was typed against `before`, so it answers — or commands — what the user had seen. The pushed
 * question is what the NEXT free text answers: whatever `next` left as `before` had it (ask,
 * focus) takes the push's value; a question the message opened itself (「看」) wins over it.
 */
export function mergePushedAsk(before: BridgeState, pushed: { runId: string; nodeId: string } | null, next: BridgeState): BridgeState {
  if (pushed === null) return next;
  const adopt = next.ask === before.ask || next.ask === null;
  const ask = adopt ? { runId: pushed.runId, nodeId: pushed.nodeId } : next.ask;
  // The focus the message left alone — or cleared with `0` — follows the push; a run the user
  // picked on purpose stays.
  const focused = adopt && (next.focused === before.focused || next.focused === null) ? pushed.runId : next.focused;
  if (ask === next.ask && focused === next.focused) return next;
  return { ...next, ask, focused, menuIds: ask === null ? next.menuIds : [] };
}
