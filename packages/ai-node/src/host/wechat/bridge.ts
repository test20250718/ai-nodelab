/**
 * bridge.ts — the WeChat conversation as a pure state machine (S9-2; 调研-微信ClawBot接入.md §4.2).
 *
 * `reduce(state, text, deps)` maps ONE incoming message to the next state, the replies to send
 * (each already ≤ CHUNK_LIMIT chars, in order) and the actions the caller must perform. No IO:
 * the caller feeds `active` from `listActive(runs)` and answers `question()` from the RunStore,
 * then sends `replies` and runs `actions`. Commands always win over free text; while a question
 * is open (`state.ask`) every other message — free text OR a number other than 0 — is its answer,
 * so a digit can never be mistaken for a menu pick.
 */
import {
  ANSWER_PENDING,
  CANCELLED,
  HELP,
  LATER,
  NO_MENU,
  NO_QUESTION,
  SHORT_HELP,
  answeringHint,
  listText,
  notInMenu,
  notSupported,
  overviewText,
  questionText,
  runGone,
} from './texts.ts';
import type { PendingQuestion } from './texts.ts';
import type { ActiveRun } from './activeRuns.ts';

export type { PendingQuestion };

/** Per-chat conversation state. Plain JSON so the caller may persist it in the wechat store. */
export interface BridgeState {
  /** Run ids behind the current numbered menu, in display order. */
  menuIds: string[];
  /** The run the user last picked;「看」looks here for a pending question. */
  focused: string | null;
  /** Open question (S9-3 pushes set this; here only「看」does). Non-command text is its answer. */
  ask: { runId: string; nodeId: string } | null;
  /** S9-4 (stop needs a confirmation); this card never sets it. */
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
  switch (kind) {
    case 'status': {
      const list = listText(deps.active);
      // While answering there is no usable menu (numbers are answers); say so under the list.
      if (state.ask !== null) {
        const title = deps.question(state.ask.runId, state.ask.nodeId)?.nodeTitle;
        return finish({ ...state, menuIds: [] }, [`${list}\n${answeringHint(title)}`], []);
      }
      return finish({ ...state, menuIds: deps.active.map((run) => run.runId) }, [list], []);
    }
    case 'help':
      return finish(state, [HELP], []);
    case 'cancel':
      return cancel(state);
    case 'look':
      return look(state, deps);
    case 'number':
      // "1" is usually the user's choice among the question's options, not a menu pick.
      if (state.ask !== null) return Number(raw) === 0 ? cancel(state) : answer(state, raw);
      return pick(state, Number(raw), deps);
    case 'other':
      if (state.ask !== null && raw !== '') return answer(state, raw);
      return finish(state, [SHORT_HELP], []);
    default:
      return finish(state, [notSupported(raw)], []);
  }
}

/** Free text (or a number) while a question is open: the answer action carries it unmodified. */
function answer(state: BridgeState, text: string): ReduceResult {
  const ask = state.ask;
  if (ask === null) return finish(state, [SHORT_HELP], []);
  return finish(state, [ANSWER_PENDING], [{ kind: 'answer', runId: ask.runId, nodeId: ask.nodeId, text }]);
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
