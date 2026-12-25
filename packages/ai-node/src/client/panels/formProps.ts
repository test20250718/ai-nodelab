/**
 * formProps — the props every per-op form receives: the narrowed node, its graph (for upstream
 * lookups) and `onArgs` to replace the node's args immutably.
 */
import type { Graph, NodeArgs, NodeArgsMap, NodeOp } from '../../../../graph-model/src/types.ts';
import type { GraphNodeOf } from '../../../../graph-model/src/types.ts';
import type { Translate } from '../locale.ts';

export interface GraphNodeFormProps<Op extends NodeOp, A extends NodeArgs = NodeArgsMap[Op]> {
  node: GraphNodeOf<Op>;
  graph: Graph;
  onArgs(updater: (args: A) => A): void;
  t: Translate;
}
