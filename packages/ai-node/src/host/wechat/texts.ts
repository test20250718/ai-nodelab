/**
 * texts.ts — WeChat-side Chinese copy (S9-2; 调研-微信ClawBot接入.md §4.2).
 *
 * Host side, so it does NOT go through the Client locale: these strings are read on the phone,
 * not in the desktop UI. Pure formatting — `bridge.ts` decides *what* to say, this file decides
 * how it reads. Nothing here carries task text, tool output or child-session detail.
 */
import type { ActiveRun, ActiveStatus } from './activeRuns.ts';

/** Graph names and node titles are clipped to this many characters on the phone. */
export const NAME_LIMIT = 20;

/** Trim, then cut to `limit` chars with an ellipsis when longer. */
export function clip(text: string, limit = NAME_LIMIT): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
}

export function statusWord(status: ActiveStatus): string {
  return status === 'running' ? '运行中' : '已暂停';
}

export const NO_RUNS = '当前没有运行中的图。';
export const NO_MENU = '先发「状态」查看运行中的图。';
export const NO_QUESTION = '当前没有等你拍板的问题。';
export const CANCELLED = '已取消。';
/** `0` while a question is open: the user chose "later, on the computer". */
export const LATER = '好，稍后在电脑上处理。';
export const SHORT_HELP = '发「状态」看运行中的图；发「帮助」看全部命令。';
export const HELP = [
  '微信遥控 · 命令：',
  '状态 / 运行 / status — 运行中的图，回复数字查看',
  '看 / 问题 — 查看待你拍板的问题',
  '推荐 / 1 — 答复问题时按推荐做法继续（问题带推荐时）',
  '继续 / 暂停 / 停止 — 控制选中的图（停止需再回「确认停止」）',
  '0 / 取消 — 退出当前菜单；答复问题时 = 稍后在电脑上处理',
  '帮助 / help — 本说明',
].join('\n');
export const OVERVIEW_HINT = '发「看」查看问题；「继续」「暂停」「停止」控制运行。';

/* ── S9-3: answering a pushed question ─────────────────────────────────────────────── */

/** 「推荐」outside the answer state, or with nothing open. */
export const NOT_ASKING = '现在没有在答复的问题。发「状态」选一个图，再发「看」查看待拍板的问题。';
export const NO_RECOMMEND = '这个问题没有给出推荐做法，请直接回复你的答复；0 = 稍后在电脑上处理。';
export const ALREADY_HANDLED = '这个问题已经处理过了。';

/** The receipt after `Runner.answer` succeeded; the node is re-run with the text. */
export function answeredText(graphName: string | undefined): string {
  return graphName === undefined ? '已答复，继续运行。' : `已答复，「${clip(graphName)}」继续运行。`;
}

/** The answer did not reach the node; the question stays open, so say how to retry or leave. */
export function answerFailedText(message: string): string {
  return `答复没有送出去：${message}\n请直接回复文字重试；发 0 稍后在电脑上处理。`;
}

/** Header of a merged push (调研 §4.3: "你不在时有 N 条待拍板"). */
export function batchHeader(count: number): string {
  return `你不在时有 ${count} 条待拍板：`;
}

/* ── S9-4: run control ─────────────────────────────────────────────────────────────── */

export const NOTHING_TO_STOP = '没有待确认的停止。发「停止」开始（先发「状态」选一个图）。';
export const CANNOT_PAUSE = '当前状态不能暂停：这个图已经是暂停状态。';
export const CANNOT_RESUME = '当前状态不能继续：这个图正在运行。';

/** 「停止」is destructive, so it asks once (拍板 §7-3: pause / resume do not). */
export function stopConfirmText(graphName: string): string {
  return `停止「${clip(graphName)}」？回复「确认停止」执行，0 取消。`;
}

export function pausedText(graphName: string): string {
  return `已暂停「${clip(graphName)}」`;
}

/** After a resume, a question that survived the pause (S6-3) is pointed out: 「看」shows it. */
export function resumedText(graphName: string, waiting: number): string {
  const lines = [`已继续「${clip(graphName)}」`];
  if (waiting > 0) lines.push(`有 ${waiting} 条待你拍板，发「看」查看。`);
  return lines.join('\n');
}

export function stoppedText(graphName: string): string {
  return `已停止「${clip(graphName)}」`;
}

/** The runner refused (`message` is its own reason, usually `run is <status>`). */
export function controlFailedText(verb: '暂停' | '继续' | '停止', message: string): string {
  return `没能${verb}：${message}`;
}

export function notInMenu(n: number): string {
  return `没有第 ${n} 项。回复列表里的数字；0 取消。`;
}

export function runGone(): string {
  return '这个图已不在运行中。发「状态」刷新列表。';
}

export function notSupported(word: string): string {
  return `「${word}」还没接入，暂时请在电脑上操作。`;
}

/**
 * Appended to the menu while a question is open: numbers are answers then, not menu picks.
 * `nodeTitle` is the open question's node title; `undefined` when the store no longer has it.
 */
export function answeringHint(nodeTitle: string | undefined): string {
  return nodeTitle === undefined
    ? '（你正在答复一个问题：回复文字即作为答复，1 = 按推荐继续；发 0 稍后在电脑上处理并退出）'
    : `（你正在答复「${clip(nodeTitle)}」：回复文字即作为答复，1 = 按推荐继续；发 0 稍后在电脑上处理并退出）`;
}

/** The question a node parked on a human decision; the caller builds it from the RunStore. */
export interface PendingQuestion {
  runId: string;
  graphName: string;
  nodeId: string;
  nodeTitle: string;
  /** `packet.question` in full — the one thing that is sent verbatim, because it needs a decision. */
  question: string;
  /** `packet.recommend`, absent when the child gave none. */
  recommend?: string;
}

function runningText(run: ActiveRun): string {
  if (run.runningTitles.length === 0) return '—';
  return `${run.runningTitles.map((title) => clip(title)).join('、')}${run.moreRunning > 0 ? '…' : ''}`;
}

function waitingText(run: ActiveRun): string {
  return run.waitingTitles.map((title) => clip(title)).join('、');
}

/** The numbered menu. `active` is already newest first; the footer offers `0`. */
export function listText(active: readonly ActiveRun[]): string {
  if (active.length === 0) return NO_RUNS;
  const lines = [`运行中的图（${active.length}）：`];
  active.forEach((run, index) => {
    let line = `${index + 1}. ${clip(run.graphName)} — ${statusWord(run.status)} ${run.progress}`;
    if (run.runningTitles.length > 0) line += `，正在：${runningText(run)}`;
    if (run.waitingTitles.length > 0) line += `，待你拍板：${waitingText(run)}`;
    lines.push(line);
  });
  lines.push('回复数字查看；0 取消。');
  return lines.join('\n');
}

/** One run after the user picked it from the menu. */
export function overviewText(run: ActiveRun): string {
  const lines = [`「${clip(run.graphName)}」 ${statusWord(run.status)} · 完成 ${run.progress}`, `正在：${runningText(run)}`];
  if (run.waitingTitles.length > 0) lines.push(`待你拍板：${waitingText(run)}`);
  lines.push(OVERVIEW_HINT);
  return lines.join('\n');
}

/**
 * The "needs your decision" reminder. The recommendation line and the「推荐」hint appear only when
 * the child gave one. `progress` is the run's `done/total` when known; omitted otherwise.
 */
export function questionText(question: PendingQuestion, progress?: string): string {
  const hasRecommend = question.recommend !== undefined && question.recommend.trim() !== '';
  const lines = [
    `⚠「${clip(question.graphName)}」${clip(question.nodeTitle)} 需要你拍板${progress === undefined ? '' : `（完成 ${progress}）`}：`,
    question.question.trim() !== '' ? question.question.trim() : '（子代理没有写出具体问题，请到电脑上查看。）',
  ];
  if (hasRecommend) lines.push(`推荐：${(question.recommend ?? '').trim()}`);
  lines.push(hasRecommend
    ? '回复 1 = 按推荐继续；0 = 稍后在电脑上处理；其它文字 = 你的答复。'
    : '直接回复文字 = 你的答复；0 = 稍后在电脑上处理。');
  return lines.join('\n');
}
