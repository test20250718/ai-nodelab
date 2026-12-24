/**
 * Runner — S2-2 skeleton. `start()` validates the graph, creates the Run record and ends it with
 * `failed` ("runner not implemented"). S4-1 replaces `execute()` with real subagent execution;
 * the surrounding contract (store, busy-session rule, stop) stays.
 */
import { validateGraph } from '../../../graph-model/src/index.ts';
import type { Graph, NodeId } from '../../../graph-model/src/index.ts';
import type { Run } from '../shared/run-types.ts';
import type { GraphStore } from './graph-store.ts';
import type { RunStore } from './run-store.ts';

export type RunnerStartResult =
  | { ok: true; run: Run }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_GRAPH' | 'MISSING_INPUTS' | 'ALREADY_RUNNING'; message: string; issues?: unknown[] };

export class Runner {
  private readonly runs: RunStore;
  private readonly graphs: GraphStore;

  constructor(runs: RunStore, graphs: GraphStore) {
    this.runs = runs;
    this.graphs = graphs;
  }

  async start(sessionId: string, graphId: string, inputs: Record<string, string> = {}): Promise<RunnerStartResult> {
    const graph = this.graphs.get(graphId);
    if (graph === undefined) return { ok: false, code: 'NOT_FOUND', message: `no graph ${graphId}` };
    const issues = validateGraph(graph);
    if (issues.length > 0) return { ok: false, code: 'INVALID_GRAPH', message: issues[0]?.message ?? 'graph has issues', issues };
    const inputNodes = graph.nodes.filter((node) => node.op === 'input');
    const missing = inputNodes.filter((node) => (inputs[node.id] ?? '').trim() === '');
    if (missing.length > 0) {
      return { ok: false, code: 'MISSING_INPUTS', message: `输入节点未填写：${missing.map((n) => n.title).join('、')}` };
    }
    if (this.runs.isSessionBusy(sessionId)) {
      return { ok: false, code: 'ALREADY_RUNNING', message: '这个会话已有正在运行的图' };
    }
    const run = this.runs.create({ graph, sessionId, inputs });
    return this.execute(run);
  }

  /** S4-1 replaces this with the topological subagent loop. */
  private async execute(run: Run): Promise<RunnerStartResult> {
    for (const id of Object.keys(run.nodes)) {
      this.runs.patchNode(run.id, id as NodeId, { status: 'skipped' });
    }
    const finished = this.runs.patch(run.id, {
      status: 'failed',
      endedAt: Date.now(),
      error: 'runner not implemented (S4-1)',
    });
    return { ok: true, run: finished ?? run };
  }

  /** S4-1 adds child interruption; here it only transitions the record. */
  stop(runId: string): { ok: true; run: Run } | { ok: false; code: 'NOT_FOUND' | 'NOT_RUNNING'; message: string } {
    const run = this.runs.get(runId);
    if (run === undefined) return { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` };
    if (run.status !== 'running' && run.status !== 'paused') return { ok: false, code: 'NOT_RUNNING', message: `run is ${run.status}` };
    const stopped = this.runs.patch(runId, { status: 'stopped', endedAt: Date.now() });
    return stopped === undefined ? { ok: false, code: 'NOT_FOUND', message: `no run ${runId}` } : { ok: true, run: stopped };
  }
}

export type { Graph };
