/**
 * Agent-facing face of the GraphStore (docs/03 F23: one operation, two callers). The UI will
 * call the same store methods through the S2-2 Remote; nothing here bypasses the store.
 */
import type { Graph } from '../../../graph-model/src/index.ts';
import { validateGraph } from '../../../graph-model/src/index.ts';
import type { GraphStore } from './graph-store.ts';

export const GRAPH_TOOL_NAME = 'ai_node_graph';

export type GraphToolAction = 'list' | 'get' | 'save' | 'delete';

export interface GraphToolArgs {
  action: GraphToolAction | string;
  graphId?: string;
  graph?: Graph;
}

/** Minimal ToolDefinition shape (dsh-tools contracts.ts); `render` projects the canonical value for the model. */
export interface ToolDefinitionLike {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: { schema: Record<string, unknown>; render(args: unknown, value: unknown): unknown[] };
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

/** The store is read at call time so the tool can be registered before the domain finishes opening. */
export function makeGraphTool(getStore: () => GraphStore | undefined): ToolDefinitionLike {
  return {
    name: GRAPH_TOOL_NAME,
    description:
      'Manage saved AI node graphs (workflow definitions of AI agents wired as a DAG). '
      + 'action "list" returns summaries; "get" returns one graph by graphId; "save" creates or updates the graph object '
      + '(schema ai-node.graph/1, leniently normalized) and returns it; "delete" removes it by graphId. '
      + 'Saving never runs the graph.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'save', 'delete'], description: 'Operation to perform.' },
        graphId: { type: 'string', description: 'Graph id; required for get and delete.' },
        graph: { type: 'object', description: 'Full graph object; required for save.' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', properties: { json: { type: 'string' } }, required: ['json'] },
      render: (_args, value) => {
        const json = (value as { json?: string }).json ?? '{}';
        return [{ type: 'text', text: json }];
      },
    },
    async execute(rawArgs) {
      const args = rawArgs as GraphToolArgs;
      const store = getStore();
      if (store === undefined) return { json: JSON.stringify({ ok: false, error: 'STORE_UNAVAILABLE', message: 'graph store is not open yet' }) };
      let outcome: unknown;
      try {
        switch (args.action) {
          case 'list':
            outcome = { ok: true, graphs: store.list() };
            break;
          case 'get': {
            const graph = store.get(String(args.graphId ?? ''));
            outcome = graph === undefined
              ? { ok: false, error: 'NOT_FOUND', message: `no graph ${args.graphId}` }
              : { ok: true, graph };
            break;
          }
          case 'save': {
            if (args.graph === undefined) {
              outcome = { ok: false, error: 'BAD_REQUEST', message: 'save requires a graph object' };
              break;
            }
            const saved = await store.save(args.graph);
            outcome = { ok: true, graph: saved, issues: validateGraph(saved) };
            break;
          }
          case 'delete':
            outcome = (await store.delete(String(args.graphId ?? '')))
              ? { ok: true }
              : { ok: false, error: 'NOT_FOUND', message: `no graph ${args.graphId}` };
            break;
          default:
            outcome = { ok: false, error: 'BAD_REQUEST', message: `unknown action ${String(args.action)}` };
        }
      } catch (error) {
        outcome = { ok: false, error: 'STORE_ERROR', message: String((error as Error)?.message ?? error) };
      }
      return { json: JSON.stringify(outcome) };
    },
  };
}
