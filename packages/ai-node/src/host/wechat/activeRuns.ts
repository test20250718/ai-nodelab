/**
 * activeRuns.ts — the high-level "what is running" slice shown on the phone (S9-2; 调研-微信ClawBot接入.md §1).
 *
 * Only names, status, progress and node titles: never task text, tool output or child-session
 * detail. Pure over `RunStore.listAll()` (structural: anything with `listAll(): Run[]`), so it is
 * unit-tested without a DSH host.
 */
import type { GraphNode } from '../../../../graph-model/src/index.ts';
import { summarizeRun } from '../../shared/run-types.ts';
import type { Run } from '../../shared/run-types.ts';

/** A run the phone can show: still in flight, not finished. */
export type ActiveStatus = 'running' | 'paused';

/** How many "currently running" node titles a run carries; the rest is counted in `moreRunning`. */
export const RUNNING_TITLE_LIMIT = 3;

export interface ActiveRun {
  runId: string;
  graphName: string;
  status: ActiveStatus;
  /** `${done}/${total}` over executable nodes — the same number as the desktop list. */
  progress: string;
  /** Titles of nodes whose status is `running`, in graph order, at most RUNNING_TITLE_LIMIT. */
  runningTitles: string[];
  /** Running nodes beyond the first RUNNING_TITLE_LIMIT (0 when they all fit). */
  moreRunning: number;
  /** Titles of nodes parked on a HUMAN decision (`waiting_human`), in graph order. */
  waitingTitles: string[];
  /** Node ids aligned with `waitingTitles`; what the bridge hands to `deps.question(runId, nodeId)`. */
  waitingNodeIds: string[];
}

/** Snapshot title, whitespace-trimmed; an untitled node shows its id. */
export function nodeTitle(node: GraphNode): string {
  const title = node.title.trim();
  return title === '' ? node.id : title;
}

function isActive(run: Run): run is Run & { status: ActiveStatus } {
  return run.status === 'running' || run.status === 'paused';
}

/** Project one running/paused run (callers go through `listActive`, which filters). */
export function toActiveRun(run: Run & { status: ActiveStatus }): ActiveRun {
  const running: string[] = [];
  const waitingTitles: string[] = [];
  const waitingNodeIds: string[] = [];
  for (const node of run.graphSnapshot.nodes) {
    const status = run.nodes[node.id]?.status;
    if (status === 'running') running.push(nodeTitle(node));
    else if (status === 'waiting_human') {
      waitingTitles.push(nodeTitle(node));
      waitingNodeIds.push(node.id);
    }
  }
  return {
    runId: run.id,
    graphName: run.graphName,
    status: run.status,
    progress: summarizeRun(run).progress,
    runningTitles: running.slice(0, RUNNING_TITLE_LIMIT),
    moreRunning: Math.max(0, running.length - RUNNING_TITLE_LIMIT),
    waitingTitles,
    waitingNodeIds,
  };
}

/** Every `running` / `paused` run, newest first (`startedAt` descending). */
export function listActive(runs: { listAll(): Run[] }): ActiveRun[] {
  return runs
    .listAll()
    .filter(isActive)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(toActiveRun);
}
