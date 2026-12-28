/**
 * issueText — one graph issue as user-facing text (moved out of StatusBar in S8-3 so the view and
 * the status bar share it). Localised by code; a code without a locale line (a new validator rule)
 * falls back to the validator's own message instead of the `??key??` placeholder.
 */
import type { Graph, GraphIssue } from '../../../../graph-model/src/index.ts';
import { specOf } from '../../../../graph-model/src/index.ts';
import type { Translate } from '../locale.ts';

export function issueText(issue: GraphIssue, graph: Graph, t: Translate): string {
  const node = issue.nodeId === undefined ? undefined : graph.nodes.find((item) => item.id === issue.nodeId);
  const key = `issue.${issue.code}`;
  const label = t(key);
  const text = label === `??${key}??` || label === key ? issue.message : label;
  if (node === undefined) return text;
  const spec = specOf(node.op);
  const custom = node.title.trim();
  const name = custom === '' || custom === spec.label ? t(`op.${node.op}`) : custom;
  return `${t('issue.of', { name })}${text}`;
}
