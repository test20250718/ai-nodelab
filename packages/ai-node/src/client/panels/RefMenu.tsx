/**
 * RefMenu — "insert reference ▾": lists a node's upstream nodes and inserts `{{nX}}` on pick.
 * Shared by the agent task and the output template. The list opens under the button inside the
 * field's label row; Escape or an outside press closes it. Styled by `AN_CSS`.
 */
import * as React from 'react';

import type { GraphNode } from '../../../../graph-model/src/types.ts';
import type { Translate } from '../locale.ts';

export interface RefMenuProps {
  upstream: readonly GraphNode[];
  onPick(nodeId: string): void;
  t: Translate;
}

export function RefMenu({ upstream, onPick, t }: RefMenuProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLSpanElement>(null);

  React.useEffect((): (() => void) | undefined => {
    if (!open) return undefined;
    const onDown = (event: PointerEvent): void => {
      if (rootRef.current !== null && event.target instanceof Node && rootRef.current.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (upstream.length === 0) return <span className="an-field-hint">{t('props.agent.noUpstream')}</span>;
  return (
    <span ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className="an-btn an-btn--ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('props.agent.insertRef')}
        onClick={() => setOpen((current) => !current)}
      >
        {t('props.agent.insertRef')} ▾
      </button>
      {open ? (
        <ul className="an-pop" role="menu">
          {upstream.map((node) => (
            <li key={node.id} role="none">
              <button
                type="button"
                role="menuitem"
                className="an-pop-item"
                onClick={() => {
                  setOpen(false);
                  onPick(node.id);
                }}
              >
                <code>{`{{${node.id}}}`}</code> {node.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}
