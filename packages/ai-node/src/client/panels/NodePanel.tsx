/**
 * NodePanel — the primary selected node (S8-3b, design §4.8): a 32px icon block + the op eyebrow
 * + the editable node title (a 36px bordered input — the title is the panel's heading, not a form
 * field), the per-op form underneath, and this node's validation problems at the bottom. Keyed by
 * node id by the hosting panel so drafts reset on every switch.
 */
import * as React from 'react';

import type { Graph, GraphNode, NodeArgs } from '../../../../graph-model/src/types.ts';
import type { NodePatch } from '../../../../graph-model/src/graph.ts';
import { NodeIcon } from '../canvas/icons.tsx';
import { AN_CSS } from '../ui/an.css.ts';
import { Style, TextInput } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { AgentNodeForm } from './AgentNodeForm.tsx';
import { InputNodeForm, NoteNodeForm, OutputNodeForm } from './NodeForms.tsx';
import { nodeIssues } from './formLogic.ts';
import type { ModelOptionsState } from './useModelOptions.ts';
import type { PresetOptionsState } from './usePresetOptions.ts';

export interface NodePanelProps {
  graph: Graph;
  node: GraphNode;
  models: ModelOptionsState;
  presets: PresetOptionsState;
  onPatchNode(nodeId: string, patch: NodePatch): void;
  /** Replace this node's args; the updater receives the live node from inside the graph update. */
  onPatchArgs(nodeId: string, updater: (node: GraphNode) => GraphNode['args']): void;
  /** Focused by the view when a not-yet-run node is double-clicked (S4-3). */
  titleInputRef?: React.RefObject<HTMLInputElement>;
  /** What the viewed run actually fed this node (input nodes only); `undefined` when no run is viewed. */
  runInput?: string;
  t: Translate;
}

/** Issue codes that have a locale line (graph-model's own messages are Chinese data). */
const ISSUE_CODES: readonly string[] = ['ORPHAN_AGENT', 'BAD_REF', 'EMPTY_TASK', 'EMPTY_ROLE', 'UNREACHABLE_OUTPUT', 'BAD_BUDGET', 'BAD_ASK'];

export function NodePanel({ graph, node, models, presets, onPatchNode, onPatchArgs, titleInputRef, runInput, t }: NodePanelProps): React.ReactElement {
  const issues = nodeIssues(graph, node.id);
  const nodeId = node.id;
  /** Typed per form: the form narrows `node` and passes its own args type. */
  const onArgs = React.useCallback(
    <A extends NodeArgs>(updater: (current: A) => A): void => onPatchArgs(nodeId, (live) => updater(live.args as A) as GraphNode['args']),
    [nodeId, onPatchArgs],
  );
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={PANEL_CSS} />
      <div className="an-props-head" data-ai-node-props-head={node.op}>
        <span className="an-props-icon" aria-hidden="true"><NodeIcon op={node.op} /></span>
        <div className="an-props-head-text">
          <span className="an-props-eyebrow">{t(`op.${node.op}`)}</span>
          <TextInput className="an-props-title" ariaLabel={t('props.name')} value={node.title} placeholder={t(`op.${node.op}`)} inputRef={titleInputRef} onChange={(title) => onPatchNode(node.id, { title })} />
        </div>
      </div>
      {node.op === 'agent' ? <AgentNodeForm node={node} graph={graph} onArgs={onArgs} models={models} presets={presets} t={t} /> : null}
      {node.op === 'input' ? <InputNodeForm node={node} graph={graph} onArgs={onArgs} runInput={runInput} t={t} /> : null}
      {node.op === 'output' ? <OutputNodeForm node={node} graph={graph} onArgs={onArgs} t={t} /> : null}
      {node.op === 'note' ? <NoteNodeForm node={node} graph={graph} onArgs={onArgs} t={t} /> : null}
      {issues.length === 0 ? null : (
        <>
          <div className="an-props-section">{t('props.issues', { count: issues.length })}</div>
          <ul className="an-issues" data-ai-node-props-issues={issues.length}>
            {issues.map((issue, index) => (
              <li key={index}>{ISSUE_CODES.includes(issue.code) ? t(`issue.${issue.code}`) : issue.message}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const PANEL_CSS = `
.an-props-head { display: flex; align-items: flex-start; gap: 10px; margin: 0 0 12px; }
.an-props-icon { display: inline-flex; flex: none; width: 32px; height: 32px; align-items: center; justify-content: center; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.an-props-icon svg { width: 16px; height: 16px; }
.an-props-head-text { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 0; }
.an-props-eyebrow { font: var(--dsw-font-xxxs-11); line-height: 14px; color: var(--dsw-alias-label-tertiary); }
/* The title is the panel heading: 14/22 500 in a 36px bordered input (design §4.8). */
.an-input.an-props-title { height: 36px; font: var(--dsw-font-s-strong-14); line-height: 22px; padding: 0 10px; border-color: var(--dsw-alias-border-l2); }
/* What THIS run received: read-only, a brand-coloured left rule marks it as a fact, not an editable default. */
.an-props-runinput { box-sizing: border-box; width: 100%; max-height: 160px; margin: 0; padding: 6px 8px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--dsw-alias-brand-primary); border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); line-height: 18px; white-space: pre-wrap; word-break: break-word; }
`;
