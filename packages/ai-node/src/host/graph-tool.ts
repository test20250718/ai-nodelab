/**
 * graph-tool.ts — the `ai_node_graph` tool an orchestrating (or any) session's agent calls to
 * read and write saved graphs (docs/03 F23: one store, two callers — the UI goes through the
 * Remote, the model through this tool). S6-4 adds `describe` (the format guide, generated from
 * the catalog) and auto-layouts a graph whose positions are missing or stacked on save.
 */
import type { Graph } from '../../../graph-model/src/index.ts';
import { layoutGraph, needsLayout, validateGraph, formatGuide } from '../../../graph-model/src/index.ts';
import type { GraphStore } from './graph-store.ts';

export const GRAPH_TOOL_NAME = 'ai_node_graph';

export type GraphToolAction = 'list' | 'get' | 'save' | 'delete' | 'describe';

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

/** The model-facing description: enough to call `save` correctly without reading `describe` first. */
export const GRAPH_TOOL_DESCRIPTION = [
  'Manage saved AI node graphs: workflows of AI agents wired as a DAG that the user runs from the node-graph view.',
  'action "describe" returns the graph format (node types, args fields, rules) and a minimal runnable example — call it once before designing a graph.',
  'action "list" returns summaries; "get" returns one graph by graphId;',
  'action "save" creates or updates a graph object (schema ai-node.graph/1; unknown fields are normalised) and returns it with validation issues — fix the issues and save again until `issues` is empty. Node positions may be left as [0,0]: they are laid out automatically.',
  'action "delete" removes a graph by graphId. Saving never runs the graph: the user runs it.',
].join(' ');

/** The store is read at call time so the tool can be registered before the domain finishes opening. */
export function makeGraphTool(getStore: () => GraphStore | undefined): ToolDefinitionLike {
  return {
    name: GRAPH_TOOL_NAME,
    description: GRAPH_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['describe', 'list', 'get', 'save', 'delete'], description: 'Operation to perform. Call "describe" first.' },
        graphId: { type: 'string', description: 'Graph id; required for get and delete.' },
        graph: { type: 'object', description: 'The graph object to save; required for save. Shape: see action "describe".' },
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
      const reply = (value: unknown): { json: string } => ({ json: JSON.stringify(value) });
      if (args.action === 'describe') return reply({ ok: true, format: formatGuide() });
      if (store === undefined) return reply({ ok: false, error: 'STORE_UNAVAILABLE', message: 'graph store is not open yet' });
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
              outcome = { ok: false, error: 'BAD_REQUEST', message: 'save requires a graph object (call action "describe" for its shape)' };
              break;
            }
            // A model rarely places nodes: give a stacked or origin-only graph a readable layout so the
            // user finds a proper diagram when they open it (S6-4). Hand-placed graphs are kept as-is.
            const toSave = needsLayout(args.graph.nodes ?? []) ? layoutGraph(args.graph) : args.graph;
            const saved = await store.save(toSave);
            const issues = validateGraph(saved);
            outcome = {
              ok: true,
              graph: saved,
              issues,
              ...(issues.length > 0 ? { hint: 'Fix the issues and save again; the graph is stored but cannot run until `issues` is empty.' } : {}),
            };
            break;
          }
          case 'delete':
            outcome = (await store.delete(String(args.graphId ?? '')))
              ? { ok: true }
              : { ok: false, error: 'NOT_FOUND', message: `no graph ${args.graphId}` };
            break;
          default:
            outcome = { ok: false, error: 'BAD_REQUEST', message: `unknown action ${String(args.action)}; call action "describe" for the format` };
        }
      } catch (error) {
        outcome = { ok: false, error: 'STORE_ERROR', message: String((error as Error)?.message ?? error) };
      }
      return reply(outcome);
    },
  };
}
