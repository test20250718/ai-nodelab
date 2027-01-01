/**
 * Requirement queues (S11-1): a persistent, editable list of requirements bound to a session and a
 * graph. A scheduler feeds them to the runner one at a time — a run per requirement, the next one
 * started when the previous settles — so a graph can keep working unattended while the human only
 * adds requirements and reorders the ones not started yet (docs/01 D15).
 */
import type { NodeId } from '../../../graph-model/src/index.ts';

/** `active` = armed (runs when there is something to run); `paused` = starts nothing new. */
export type QueueState = 'active' | 'paused';
export type QueueFailurePolicy = 'ask' | 'skip' | 'stop';
/** Why a queue is paused: the human, a failed item awaiting a decision, or the consecutive-failure fuse. */
export type QueuePauseReason = 'user' | 'item_failed' | 'consecutive_failures';
export type QueueItemState = 'queued' | 'held' | 'running' | 'done' | 'failed' | 'skipped';

/** What the panel shows as the queue's activity (derived, not stored). */
export type QueueActivity = 'running' | 'decision' | 'idle' | 'paused';

export interface QueueItem {
  id: string;
  /** The requirement text handed to the graph's input node (the queue's prefix goes in front). */
  text: string;
  /** First line of `text`, for lists. */
  title: string;
  state: QueueItemState;
  /** Priority: lower runs first. Held items keep their place. */
  order: number;
  /** The run this item started (written at once, so a reload never starts it twice — S11-3). */
  runId?: string;
  /** S11-7: set while the item waits to CONTINUE this failed run from its failed node (「从失败处继续」) instead of starting over. */
  continueRunId?: string;
  /** S11-7: when the item was queued again (a retry); runs started before it belong to an earlier attempt. */
  queuedAt?: number;
  addedAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
}

export interface Queue {
  id: string;
  /** Runs start in this session: its working directory is where the graph works. */
  sessionId: string;
  graphId: string;
  graphName: string;
  /** The graph's input node that receives each item's text. */
  inputNodeId: NodeId;
  /** Fixed values for the graph's other inputs. */
  fixedInputs: Record<NodeId, string>;
  /** Prepended to every item (the source project path, the version, …). */
  prefix: string;
  onFailure: QueueFailurePolicy;
  /** Wait while another run of the same session is live instead of starting the next item. */
  waitWhileOtherRun: boolean;
  state: QueueState;
  pauseReason?: QueuePauseReason;
  /** The failed item a `paused` queue (reason `item_failed`) waits on a decision for. */
  decisionItemId?: string;
  consecutiveFailures: number;
  items: QueueItem[];
  createdAt: number;
  updatedAt: number;
}

export const QUEUE_FAILURE_POLICIES: readonly QueueFailurePolicy[] = ['ask', 'skip', 'stop'];
/** However the policy is set, this many failures in a row pause the queue (a broken environment must not burn the whole list overnight). */
export const CONSECUTIVE_FAILURE_FUSE = 2;
/** Upper bound on one queue's items: the list is read and rewritten as a whole on every change. */
export const MAX_QUEUE_ITEMS = 200;

function defaultRandom(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

export function newQueueId(random: () => string = defaultRandom): string {
  return `q_${random()}`;
}

export function newQueueItemId(random: () => string = defaultRandom): string {
  return `qi_${random()}`;
}

/**
 * Split pasted text into requirements: blank-line separated paragraphs; a single paragraph with
 * several lines is one requirement per line; list markers (`- `, `* `, `1. `) are dropped.
 */
export function splitItems(text: string): string[] {
  const trimmed = text.replace(/\r\n/g, '\n').trim();
  if (trimmed === '') return [];
  const paragraphs = trimmed.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph !== '');
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const parts = paragraph.split('\n');
    // A single paragraph is one requirement per line — or when every one of its lines carries a list marker.
    if (paragraphs.length === 1 || (parts.length > 1 && parts.every((line) => LIST_MARKER.test(line)))) lines.push(...parts);
    else lines.push(paragraph);
  }
  const out: string[] = [];
  for (const line of lines) {
    const cleaned = line.replace(LIST_MARKER, '').trim();
    if (cleaned !== '') out.push(cleaned);
  }
  return out;
}

const LIST_MARKER = /^\s*(?:[-*•]|\d+[.、)])\s+/;

/** First line, whitespace collapsed, cut to 60 characters. */
export function itemTitle(text: string): string {
  const first = text.split('\n').find((line) => line.trim() !== '') ?? '';
  const collapsed = first.replace(/\s+/g, ' ').trim();
  return collapsed.length > 60 ? `${collapsed.slice(0, 60)}…` : collapsed;
}

export function queueActivity(queue: Pick<Queue, 'state' | 'pauseReason' | 'decisionItemId' | 'items'>): QueueActivity {
  if (queue.state === 'paused') return queue.pauseReason === 'item_failed' && queue.decisionItemId !== undefined ? 'decision' : 'paused';
  if (queue.items.some((item) => item.state === 'running')) return 'running';
  return 'idle';
}

export function queueCounts(queue: Pick<Queue, 'items'>): Record<QueueItemState, number> {
  const counts: Record<QueueItemState, number> = { queued: 0, held: 0, running: 0, done: 0, failed: 0, skipped: 0 };
  for (const item of queue.items) counts[item.state] += 1;
  return counts;
}
