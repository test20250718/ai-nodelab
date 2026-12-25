/**
 * @local/ai-node-graph-model — pure logic for the ai-node plugin.
 *
 * Zero runtime dependencies; inlined into both halves of `@local/ai-node` by esbuild.
 * Node 24 strips these types natively, so the tests import the sources directly (no build step).
 * Avoid TS syntax that type stripping does not support: `enum`, `namespace`, parameter properties.
 */
export * from './types.ts';
export * from './catalog.ts';
export * from './graph.ts';
export * from './compile.ts';
export * from './validate.ts';
export * from './serialize.ts';
export * from './formatGuide.ts';
export * from './layout.ts';
