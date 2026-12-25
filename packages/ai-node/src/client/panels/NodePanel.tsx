/**
 * NodePanel — the primary selected node: title field on top, the per-op form underneath, and this
 * node's validation problems at the bottom (docs/01 §4.1, S3-5 item 8). Keyed by node id by the
 * hosting panel so drafts reset on every switch.
 */
import * as React from 'react';

import type { Graph, GraphNode, NodeArgs } from '../../../../graph-model/src/types.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';
import type { NodePatch } from '../../../../graph-model/src/graph.ts';
import { NodeIcon } from '../canvas/icons.tsx';
import { AN_CSS } from '../ui/an.css.ts';
import { Field, Style, TextInput } from '../ui/index.ts';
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
  t: Translate;
}

/** Issue codes that have a locale line (graph-model's own messages are Chinese data). */
const ISSUE_CODES: readonly string[] = ['ORPHAN_AGENT', 'BAD_REF', 'EMPTY_TASK', 'EMPTY_ROLE', 'UNREACHABLE_OUTPUT'];

export function NodePanel({ graph, node, models, presets, onPatchNode, onPatchArgs, titleInputRef, t }: NodePanelProps): React.ReactElement {
  const spec = specOf(node.op);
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
      <div className="an-props-head">
        <span className="an-props-icon">
          <NodeIcon op={node.op} />
        </span>
        <Field label={t('props.title')}>
          <TextInput ariaLabel={t('props.title')} value={node.title} placeholder={spec.label} inputRef={titleInputRef} onChange={(title) => onPatchNode(node.id, { title })} />
        </Field>
      </div>
      {node.op === 'agent' ? <AgentNodeForm node={node} graph={graph} onArgs={onArgs} models={models} presets={presets} t={t} /> : null}
      {node.op === 'input' ? <InputNodeForm node={node} graph={graph} onArgs={onArgs} t={t} /> : null}
      {node.op === 'output' ? <OutputNodeForm node={node} graph={graph} onArgs={onArgs} t={t} /> : null}
      {node.op === 'note' ? <NoteNodeForm node={node} graph={graph} onArgs={onArgs} t={t} /> : null}
      {issues.length === 0 ? null : (
        <>
          <div className="an-props-section">{t('props.issues', { count: issues.length })}</div>
          <ul className="an-issues">
            {issues.map((issue, index) => (
              <li key={index}>{ISSUE_CODES.includes(issue.code) ? t(`issue.${issue.code}`) : issue.message}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
