/**
 * useChildLive — live facts about a node's child session that the run record does not carry:
 * total tokens and exact active-turn duration. Source (docs/03 F18): the Client `sessions.list`
 * snapshot — `projectionsBySession[parentId].values.subagentCatalog` lists the children,
 * `projectionsBySession[childId].values.tokenUsage` / `.subagentTiming` give the numbers
 * (dsh-client-ui-subagent/src/client/SubagentHeaderLineage.tsx tokenTotal / activityDuration).
 * Subscribes to the store; polls nothing. The derivation is `childLiveFrom` in runLive.ts (tested).
 */
import * as React from 'react';

import type { NodeId } from '../../../../graph-model/src/index.ts';
import type { NodeRun } from '../../shared/run-types.ts';
import { childLiveFrom, type ChildLive, type SessionListSnapshotLike } from './runLive.ts';

/** The slice of `ctx.sessions.list` we read (`dsh-api-session-controller/src/client/sessions/manager.ts`). */
export interface SessionListLike {
  getSnapshot(): SessionListSnapshotLike;
  subscribe(listener: () => void): () => void;
}

export function useChildLive(list: SessionListLike | undefined, sessionId: string, nodes: Readonly<Record<NodeId, NodeRun>> | null, now: number): Record<NodeId, ChildLive> {
  const [snapshot, setSnapshot] = React.useState(() => list?.getSnapshot());
  React.useEffect((): (() => void) | undefined => {
    if (list === undefined) return undefined;
    setSnapshot(list.getSnapshot());
    return list.subscribe(() => setSnapshot(list.getSnapshot()));
  }, [list]);
  return React.useMemo(
    () => (snapshot === undefined || nodes === null ? {} : childLiveFrom(snapshot, sessionId, nodes, now)),
    [snapshot, sessionId, nodes, now],
  );
}
