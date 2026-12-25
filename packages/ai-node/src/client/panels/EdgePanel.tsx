/**
 * EdgePanel — the selected edge: "from → to", what it means, and a delete button (the same
 * `removeEdge` path as the Delete key).
 */
import * as React from 'react';

import type { Graph, GraphEdge } from '../../../../graph-model/src/types.ts';
import { Button, Style } from '../ui/index.ts';
import { AN_CSS } from '../ui/an.css.ts';
import type { Translate } from '../locale.ts';

export interface EdgePanelProps {
  graph: Graph;
  edge: GraphEdge;
  onDelete(edgeId: string): void;
  t: Translate;
}

export function EdgePanel({ graph, edge, onDelete, t }: EdgePanelProps): React.ReactElement {
  const from = graph.nodes.find((node) => node.id === edge.from);
  const to = graph.nodes.find((node) => node.id === edge.to);
  return (
    <>
      <Style css={AN_CSS} />
      <div className="an-props-section">{t('props.edge.title')}</div>
      <div className="an-edge-route">
        <span>{from?.title ?? edge.from}</span>
        <span className="an-route-arrow" aria-hidden="true">→</span>
        <span>{to?.title ?? edge.to}</span>
      </div>
      <p className="an-field-hint">{t('props.edge.desc', { ref: `{{${edge.from}}}` })}</p>
      <Button className="an-btn--danger" onClick={() => onDelete(edge.id)}>
        {t('props.edge.delete')}
      </Button>
    </>
  );
}
