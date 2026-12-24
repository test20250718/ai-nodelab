/**
 * @local/ai-node-graph-model — pure logic for the ai-node plugin.
 *
 * This package has zero runtime dependencies and is inlined into both halves of
 * the `@local/ai-node` bundle by esbuild. Node 24 strips types natively, so the
 * tests import these sources directly (no build step). Avoid TS syntax that type
 * stripping does not support: `enum`, `namespace`, parameter properties.
 */

/** Schema identifier written into every serialized graph. */
export const GRAPH_SCHEMA = 'ai-node.graph/1' as const;

/** Node operations available in the MVP. */
export type NodeOp = 'input' | 'agent' | 'output' | 'note';

export const NODE_OPS: readonly NodeOp[] = ['input', 'agent', 'output', 'note'] as const;
