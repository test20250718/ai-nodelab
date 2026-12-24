/** Module-level registry: the one GraphStore instance shared by the tool now and the Remote in S2-2. */
import type { GraphStore } from './graph-store.ts';

let current: GraphStore | undefined;

export function setGraphStore(store: GraphStore | undefined): void {
  current = store;
}

export function getGraphStore(): GraphStore | undefined {
  return current;
}

export function clearGraphStore(): void {
  current = undefined;
}
