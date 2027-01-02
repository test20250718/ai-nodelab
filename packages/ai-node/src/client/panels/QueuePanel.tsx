/**
 * QueuePanel — the requirement queue's "project manager" view (S11-2; docs/01 D15).
 *
 * A right-hand column next to the property panel: create a queue for this session (which graph,
 * the common prefix, the failure policy), paste requirements, reorder / edit / hold the ones that
 * have not started, follow the item in flight (elapsed time, the node working now, a way into its
 * run), read the history, and answer the "an item failed — what now?" bar. Everything is commands
 * into the scheduler through `useQueues`; the stream keeps the list current.
 */
import * as React from 'react';

import type { Queue, QueueItem } from '../../shared/queue-types.ts';
import { queueActivity, queueCounts } from '../../shared/queue-types.ts';
import type { Run } from '../../shared/run-types.ts';
import type { GraphSummary } from '../../host/graph-store.ts';
import { AN_CSS } from '../ui/an.css.ts';
import { Style } from '../ui/Style.tsx';
import { Button, Textarea } from '../ui/index.ts';
import type { Translate } from '../locale.ts';
import { decodeRunFrame, formatDuration, isRun } from '../run/runLive.ts';
import type { RpcStreamCall } from '../run/useRun.ts';
import type { QueuesApi } from '../queue/queues.ts';

export interface QueuePanelProps {
  api: QueuesApi;
  sessionId: string;
  graphs: readonly GraphSummary[];
  rpc?: RpcStreamCall;
  /** Open a run: live ones on the canvas, finished ones in the result dialog. */
  onOpenRun(runId: string): void;
  onClose(): void;
  t: Translate;
}

/** Follow one run through the Host stream; null when there is nothing to follow. */
function useWatchedRun(rpc: RpcStreamCall | undefined, runId: string | null): Run | null {
  const [run, setRun] = React.useState<Run | null>(null);
  React.useEffect((): (() => void) | undefined => {
    setRun(null);
    if (rpc === undefined || runId === null || typeof rpc.open !== 'function') return undefined;
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      try {
        for await (const frame of rpc.open<unknown>('/api', 'aiNode/watchRun', { args: { request: { runId } } }, controller.signal)) {
          if (cancelled) return;
          const decoded = decodeRunFrame(frame);
          if (decoded === null || 'failure' in decoded) continue;
          setRun(decoded.run);
          if (decoded.run.status !== 'running' && decoded.run.status !== 'paused') return;
        }
      } catch {
        // The stream is best effort here: the queue list itself still says what is running.
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [rpc, runId]);
  return run;
}

/** The node working right now (running / escalated / waiting), else undefined. */
function currentNodes(run: Run): string[] {
  return run.graphSnapshot.nodes
    .filter((node) => node.op !== 'note' && ['running', 'escalated', 'waiting_human'].includes(run.nodes[node.id]?.status ?? ''))
    .map((node) => node.title.trim() || node.id);
}

function progress(run: Run): string {
  const executable = run.graphSnapshot.nodes.filter((node) => node.op !== 'note');
  const done = executable.filter((node) => run.nodes[node.id]?.status === 'done').length;
  return `${done}/${executable.length}`;
}

/** A 1 s clock while something is in flight, so elapsed times move. */
function useClock(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function StateChip({ state, t }: { state: QueueItem['state']; t: Translate }): React.ReactElement {
  return <span className={`an-queue-state an-queue-state--${state}`}>{t(`queue.state.${state}`)}</span>;
}

function CreateQueue({ api, sessionId, graphs, t }: { api: QueuesApi; sessionId: string; graphs: readonly GraphSummary[]; t: Translate }): React.ReactElement {
  const [graphId, setGraphId] = React.useState(graphs[0]?.id ?? '');
  const [prefix, setPrefix] = React.useState('');
  const [onFailure, setOnFailure] = React.useState<'ask' | 'skip' | 'stop'>('ask');
  const [busy, setBusy] = React.useState(false);
  const submit = (): void => {
    if (graphId === '' || busy) return;
    setBusy(true);
    void api.create({ sessionId, graphId, prefix, onFailure }).finally(() => setBusy(false));
  };
  return (
    <section className="an-queue-create" data-ai-node-queue-create="">
      <p className="an-field-hint">{t('queue.create.hint')}</p>
      <label className="an-field">
        <span className="an-field-label">{t('queue.create.graph')}</span>
        <select className="an-input an-select" aria-label={t('queue.create.graph')} value={graphId} onChange={(event) => setGraphId(event.target.value)} data-ai-node-queue-graph="">
          {graphs.length === 0 ? <option value="">—</option> : null}
          {graphs.map((graph) => <option key={graph.id} value={graph.id}>{graph.name}</option>)}
        </select>
      </label>
      <label className="an-field">
        <span className="an-field-label">{t('queue.create.prefix')}</span>
        <Textarea ariaLabel={t('queue.create.prefix')} rows={3} value={prefix} placeholder={t('queue.create.prefixPlaceholder')} onChange={setPrefix} />
      </label>
      <p className="an-field-hint" data-ai-node-queue-prefix-hint="">{t('queue.create.prefixHint')}</p>
      <label className="an-field">
        <span className="an-field-label">{t('queue.create.onFailure')}</span>
        <select className="an-input an-select" aria-label={t('queue.create.onFailure')} value={onFailure} onChange={(event) => setOnFailure(event.target.value as 'ask' | 'skip' | 'stop')} data-ai-node-queue-onfailure="">
          <option value="ask">{t('queue.create.ask')}</option>
          <option value="skip">{t('queue.create.skip')}</option>
          <option value="stop">{t('queue.create.stop')}</option>
        </select>
      </label>
      <Button className="an-btn--primary" disabled={graphId === '' || busy} onClick={submit} data={{ 'data-ai-node-queue-create-submit': '' }}>{busy ? t('queue.working') : t('queue.create.submit')}</Button>
    </section>
  );
}

function ItemRow({ item, index, total, running, onMove, onUpdate, onRemove, onRetry, onContinue, onOpenRun, t }: {
  item: QueueItem;
  index: number;
  total: number;
  running: string | null;
  onMove(where: 'top' | 'up' | 'down' | 'bottom'): void;
  onUpdate(patch: { text?: string; state?: 'queued' | 'held' }): void;
  onRemove(): void;
  onRetry(): void;
  /** S11-7: continue the item's latest failed run from its failed node. */
  onContinue(): void;
  onOpenRun(runId: string): void;
  t: Translate;
}): React.ReactElement {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(item.text);
  const pending = item.state === 'queued' || item.state === 'held';
  return (
    <li className={`an-queue-item an-queue-item--${item.state}`} data-ai-node-queue-item={item.id} data-ai-node-queue-item-state={item.state}>
      <div className="an-queue-item-head">
        <span className="an-queue-item-order">{pending ? item.order : '·'}</span>
        <span className="an-queue-item-title" title={item.text}>{item.title}</span>
        <StateChip state={item.state} t={t} />
      </div>
      {editing ? (
        <div className="an-queue-item-edit">
          <Textarea ariaLabel={t('queue.item.edit')} rows={3} value={draft} onChange={setDraft} />
          <div className="an-queue-item-actions">
            <Button className="an-btn--ghost an-btn--sm" onClick={() => setEditing(false)}>{t('queue.item.cancel')}</Button>
            <Button className="an-btn--sm" disabled={draft.trim() === ''} onClick={() => { onUpdate({ text: draft }); setEditing(false); }} data-ai-node-queue-save={item.id}>{t('queue.item.save')}</Button>
          </div>
        </div>
      ) : null}
      {item.state === 'running' ? (
        <div className="an-queue-item-progress">
          <span className="an-queue-item-live">{running ?? t('queue.state.running')}</span>
          {item.runId !== undefined ? <button type="button" className="an-link" data-ai-node-queue-open-run={item.runId} onClick={() => onOpenRun(item.runId as string)}>{t('queue.item.open')}</button> : null}
        </div>
      ) : null}
      {item.error !== undefined && item.state === 'failed' ? <div className="an-queue-item-error" title={item.error}>{item.error}</div> : null}
      {pending || item.state === 'failed' || item.state === 'skipped' ? (
        <div className="an-queue-item-actions">
          {pending ? (
            <>
              <button type="button" className="an-link" disabled={index === 0} onClick={() => onMove('top')} data-ai-node-queue-move="top">{t('queue.item.top')}</button>
              <button type="button" className="an-link" disabled={index === 0} onClick={() => onMove('up')} data-ai-node-queue-move="up">{t('queue.item.up')}</button>
              <button type="button" className="an-link" disabled={index === total - 1} onClick={() => onMove('down')} data-ai-node-queue-move="down">{t('queue.item.down')}</button>
              <button type="button" className="an-link" onClick={() => { setDraft(item.text); setEditing(true); }} data-ai-node-queue-edit={item.id}>{t('queue.item.edit')}</button>
              <button type="button" className="an-link" onClick={() => onUpdate({ state: item.state === 'held' ? 'queued' : 'held' })} data-ai-node-queue-hold={item.id}>{item.state === 'held' ? t('queue.item.release') : t('queue.item.hold')}</button>
              <button type="button" className="an-link an-queue-item-remove" onClick={onRemove} data-ai-node-queue-remove={item.id}>{t('queue.item.remove')}</button>
            </>
          ) : (
            <>
              <button type="button" className="an-link" onClick={onContinue} title={t('queue.decide.hint')} data-ai-node-queue-continue={item.id}>{t('queue.item.continue')}</button>
              <button type="button" className="an-link" onClick={onRetry} data-ai-node-queue-retry={item.id}>{t('queue.item.retry')}</button>
              {item.runId !== undefined ? <button type="button" className="an-link" onClick={() => onOpenRun(item.runId as string)}>{t('queue.item.open')}</button> : null}
            </>
          )}
        </div>
      ) : item.runId !== undefined ? (
        <div className="an-queue-item-actions">
          <button type="button" className="an-link" data-ai-node-queue-open-run={item.runId} onClick={() => onOpenRun(item.runId as string)}>{t('queue.item.open')}</button>
        </div>
      ) : null}
    </li>
  );
}

/** A refused queue action in the user's words (known codes), else the Host's message. */
function describeQueueError(code: string | undefined, message: string | undefined, t: Translate): string {
  const key = code === undefined ? '' : `queue.error.${code}`;
  const label = key === '' ? '' : t(key);
  return label !== '' && label !== key && !label.startsWith('??') ? label : (message ?? code ?? '');
}

function QueueCard({ queue, api, rpc, now, onOpenRun, t }: { queue: Queue; api: QueuesApi; rpc?: RpcStreamCall; now: number; onOpenRun(runId: string): void; t: Translate }): React.ReactElement {
  const [text, setText] = React.useState('');
  const [toTop, setToTop] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  /** Why the last action was refused (2026-01-02: a refused 「从失败处继续」 used to look like a dead button). */
  const [actionError, setActionError] = React.useState<string | undefined>();
  const activity = queueActivity(queue);
  const counts = queueCounts(queue);
  const pending = queue.items.filter((item) => item.state === 'queued' || item.state === 'held');
  const runningItem = queue.items.find((item) => item.state === 'running') ?? null;
  const history = queue.items.filter((item) => item.state === 'done' || item.state === 'failed' || item.state === 'skipped');
  const run = useWatchedRun(rpc, runningItem?.runId ?? null);
  const live = run === null ? null : currentNodes(run).join(' · ');
  const liveText = run === null
    ? (runningItem?.startedAt !== undefined ? formatDuration(Math.max(0, now - runningItem.startedAt)) ?? '' : '')
    : `${progress(run)}${live !== '' ? ` · ${live}` : ''}${runningItem?.startedAt !== undefined ? ` · ${formatDuration(Math.max(0, now - runningItem.startedAt)) ?? ''}` : ''}`;
  const failed = queue.decisionItemId !== undefined ? queue.items.find((item) => item.id === queue.decisionItemId) : undefined;
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      const result = (await work()) as { ok?: boolean; code?: string; message?: string } | undefined;
      setActionError(result !== undefined && result.ok === false ? describeQueueError(result.code, result.message, t) : undefined);
    } finally {
      setBusy(false);
    }
  };
  const add = (): void => {
    if (text.trim() === '') return;
    const position = toTop ? 'top' : 'bottom';
    setText('');
    void act(() => api.addItem(queue.id, text, position));
  };
  return (
    <section className="an-queue-card" data-ai-node-queue={queue.id} data-ai-node-queue-activity={activity}>
      <header className="an-queue-head">
        <div className="an-queue-head-row">
          <span className="an-queue-name" title={queue.graphName}>{queue.graphName}</span>
          <span className={`an-queue-activity an-queue-activity--${activity}`} data-ai-node-queue-activity-chip="">
            <span className="an-queue-activity-dot" aria-hidden="true" />{t(`queue.activity.${activity}`)}
          </span>
        </div>
        <div className="an-queue-counts" data-ai-node-queue-counts={counts.done}>
          {t('queue.counts', { done: counts.done, failed: counts.failed, queued: counts.queued + counts.held })}
          {queue.consecutiveFailures > 0 ? <span className="an-queue-fuse" data-ai-node-queue-fuse={queue.consecutiveFailures}> · {t('queue.fuse', { count: queue.consecutiveFailures })}</span> : null}
        </div>
        {queue.pauseReason === 'consecutive_failures' ? <div className="an-queue-notice" role="status">{t('queue.paused.consecutive_failures', { count: queue.consecutiveFailures })}</div> : null}
        {queue.pauseReason === 'item_failed' && failed === undefined ? <div className="an-queue-notice" role="status">{t('queue.paused.item_failed')}</div> : null}
        {actionError !== undefined ? <div className="an-queue-notice" role="alert" data-ai-node-queue-action-error="">{actionError}</div> : null}
        <div className="an-queue-controls">
          {activity === 'paused' || activity === 'decision' ? (
            <Button className="an-btn--primary an-btn--sm" disabled={busy || activity === 'decision'} onClick={() => void act(() => api.start(queue.id))} title={activity === 'decision' ? t('queue.decisionFirst') : undefined} data={{ 'data-ai-node-queue-start': busy || activity === 'decision' ? 'disabled' : '' }}>{t('queue.controls.start')}</Button>
          ) : (
            <Button className="an-btn--ghost an-btn--sm" disabled={busy} onClick={() => void act(() => api.pause(queue.id))} title={t('queue.pauseHint')} data={{ 'data-ai-node-queue-pause': '' }}>{t('queue.controls.pause')}</Button>
          )}
          {runningItem !== null ? <Button className="an-btn--ghost an-btn--sm" disabled={busy} onClick={() => void act(() => api.stop(queue.id))} data={{ 'data-ai-node-queue-stop': '' }}>{t('queue.controls.stop')}</Button> : null}
          {runningItem === null ? <Button className="an-btn--ghost an-btn--sm" disabled={busy} onClick={() => void act(() => api.remove(queue.id))} data={{ 'data-ai-node-queue-delete': '' }}>{t('queue.controls.delete')}</Button> : null}
        </div>
      </header>
      {activity === 'decision' && failed !== undefined ? (
        <div className="an-queue-decision" role="alert" data-ai-node-queue-decision={failed.id}>
          <div className="an-queue-decision-text">{t('queue.decision.text', { title: failed.title })}{failed.error !== undefined ? <span className="an-queue-item-error" title={failed.error}> {failed.error}</span> : null}</div>
          <div className="an-field-hint">{t('queue.decide.hint')}</div>
          <div className="an-queue-item-actions">
            <Button className="an-btn--primary an-btn--sm" disabled={busy} onClick={() => void act(() => api.decide(queue.id, 'continue'))} data={{ 'data-ai-node-queue-decide': 'continue' }}>{t('queue.decide.continue')}</Button>
            <Button className="an-btn--sm" disabled={busy} onClick={() => void act(() => api.decide(queue.id, 'skip'))} data={{ 'data-ai-node-queue-decide': 'skip' }}>{t('queue.decide.skip')}</Button>
            <Button className="an-btn--sm" disabled={busy} onClick={() => void act(() => api.decide(queue.id, 'retry'))} data={{ 'data-ai-node-queue-decide': 'retry' }}>{t('queue.decide.retry')}</Button>
            <Button className="an-btn--ghost an-btn--sm" disabled={busy} onClick={() => void act(() => api.decide(queue.id, 'stop'))} data={{ 'data-ai-node-queue-decide': 'stop' }}>{t('queue.decide.stop')}</Button>
          </div>
        </div>
      ) : null}
      <div className="an-queue-add">
        <Textarea ariaLabel={t('queue.add.placeholder')} rows={3} value={text} placeholder={t('queue.add.placeholder')} onChange={setText} />
        <div className="an-queue-add-row">
          <label className="an-queue-add-top"><input type="checkbox" checked={toTop} onChange={(event) => setToTop(event.target.checked)} data-ai-node-queue-add-top="" />{t('queue.add.top')}</label>
          <Button className="an-btn--primary an-btn--sm" disabled={busy || text.trim() === ''} onClick={add} data={{ 'data-ai-node-queue-add': '' }}>{t('queue.add.submit')}</Button>
        </div>
      </div>
      <h4 className="an-panel-title">{t('queue.section.pending')}</h4>
      {pending.length === 0 ? <p className="an-field-hint" data-ai-node-queue-empty="pending">{t('queue.empty.pending')}</p> : (
        <ol className="an-queue-list" data-ai-node-queue-list="pending">
          {pending.map((item, index) => (
            <ItemRow key={item.id} item={item} index={index} total={pending.length} running={null}
              onMove={(where) => void act(() => api.moveItem(queue.id, item.id, where))}
              onUpdate={(patch) => void act(() => api.updateItem(queue.id, item.id, patch))}
              onRemove={() => void act(() => api.removeItem(queue.id, item.id))}
              onRetry={() => undefined}
              onContinue={() => undefined}
              onOpenRun={onOpenRun} t={t} />
            ))}
        </ol>
      )}
      <h4 className="an-panel-title">{t('queue.section.running')}</h4>
      {runningItem === null ? <p className="an-field-hint" data-ai-node-queue-empty="running">{t('queue.empty.running')}</p> : (
        <ul className="an-queue-list" data-ai-node-queue-list="running">
          <ItemRow key={runningItem.id} item={runningItem} index={0} total={1} running={liveText}
            onMove={() => undefined} onUpdate={() => undefined} onRemove={() => undefined} onRetry={() => undefined}
            onContinue={() => undefined}
            onOpenRun={onOpenRun} t={t} />
        </ul>
      )}
      <h4 className="an-panel-title">{t('queue.section.history')}</h4>
      {history.length === 0 ? <p className="an-field-hint" data-ai-node-queue-empty="history">{t('queue.empty.history')}</p> : (
        <ul className="an-queue-list" data-ai-node-queue-list="history">
          {history.map((item) => (
            <ItemRow key={item.id} item={item} index={0} total={1} running={null}
              onMove={() => undefined} onUpdate={() => undefined} onRemove={() => undefined}
              onRetry={() => void act(() => api.retryItem(queue.id, item.id))}
              onContinue={() => void act(() => api.retryItem(queue.id, item.id, 'continue'))}
              onOpenRun={onOpenRun} t={t} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function QueuePanel({ api, sessionId, graphs, rpc, onOpenRun, onClose, t }: QueuePanelProps): React.ReactElement {
  const anyRunning = api.queues.some((queue) => queue.items.some((item) => item.state === 'running'));
  const now = useClock(anyRunning);
  return (
    <>
      <Style css={AN_CSS} />
      <Style css={QUEUE_CSS} />
      <aside className="an-queue" data-ai-node-queue-panel="" aria-label={t('queue.title')}>
        <header className="an-queue-bar">
          <h3 className="an-queue-title">{t('queue.title')}</h3>
          {api.loading ? <span className="an-field-hint">{t('queue.loading')}</span> : null}
          <button type="button" className="an-modal-x" onClick={onClose} aria-label={t('queue.close')} title={t('queue.close')} data-ai-node-queue-close="">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
          </button>
        </header>
        {api.error !== undefined ? <p className="an-queue-error" role="alert" data-ai-node-queue-error="">{api.error}</p> : null}
        {api.queues.length === 0 && !api.loading ? <CreateQueue api={api} sessionId={sessionId} graphs={graphs} t={t} /> : null}
        {api.queues.map((queue) => (
          <QueueCard key={queue.id} queue={queue} api={api} rpc={rpc} now={now} onOpenRun={onOpenRun} t={t} />
        ))}
      </aside>
    </>
  );
}

const QUEUE_CSS = `
.an-queue { box-sizing: border-box; flex: none; width: 380px; min-height: 0; overflow: auto; padding: 8px 10px; border-left: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); display: flex; flex-direction: column; gap: 10px; }
.an-queue-bar { display: flex; align-items: center; gap: 8px; }
.an-queue-title { flex: 1 1 auto; margin: 0; font: var(--dsw-font-s-strong-14); color: var(--dsw-alias-label-primary); }
.an-queue-create, .an-queue-card { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); }
.an-queue-create .an-field { margin: 0; }
.an-queue-head { display: flex; flex-direction: column; gap: 6px; padding-bottom: 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.an-queue-head-row { display: flex; align-items: center; gap: 8px; }
.an-queue-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xs-strong-13); color: var(--dsw-alias-label-primary); }
.an-queue-activity { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 1px 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-primary); }
.an-queue-activity-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.an-queue-activity--running .an-queue-activity-dot { background: var(--dsw-alias-state-success-primary); animation: an-queue-pulse 1.2s ease-in-out infinite; }
.an-queue-activity--decision .an-queue-activity-dot, .an-queue-activity--paused .an-queue-activity-dot { background: var(--dsw-alias-state-warn-primary); }
@keyframes an-queue-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.an-queue-counts { font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-queue-fuse { color: var(--dsw-alias-state-warn-primary); }
.an-queue-notice { padding: 6px 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-primary); }
.an-queue-controls { display: flex; flex-wrap: wrap; gap: 6px; }
.an-queue-decision { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border-radius: var(--dsw-radius-sm); border-left: 3px solid var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-tertiary); }
.an-queue-decision-text { font: var(--dsw-font-xxs-12); line-height: 18px; color: var(--dsw-alias-label-primary); word-break: break-word; }
.an-queue-add { display: flex; flex-direction: column; gap: 6px; }
.an-queue-add textarea { min-height: 64px; height: 64px; resize: vertical; font: var(--dsw-font-xs-13); }
.an-queue-add-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.an-queue-add-top { display: inline-flex; align-items: center; gap: 4px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-queue-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
.an-queue-item { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.an-queue-item--running { border-color: var(--dsw-alias-state-success-primary); }
.an-queue-item--failed { border-color: var(--dsw-alias-state-error-primary); }
.an-queue-item--held { opacity: 0.75; }
.an-queue-item-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.an-queue-item-order { flex: none; width: 18px; text-align: right; font: var(--dsw-font-xxs-strong-12); color: var(--dsw-alias-label-secondary); }
.an-queue-item-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xs-13); color: var(--dsw-alias-label-primary); }
.an-queue-state { flex: none; padding: 0 6px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-layer-3); font: var(--dsw-font-xxxs-11); color: var(--dsw-alias-label-secondary); }
.an-queue-state--running { color: var(--dsw-alias-state-success-primary); }
.an-queue-state--done { color: var(--dsw-alias-state-success-primary); }
.an-queue-state--failed { color: var(--dsw-alias-state-error-primary); }
.an-queue-state--held { color: var(--dsw-alias-state-warn-primary); }
.an-queue-item-edit { display: flex; flex-direction: column; gap: 4px; }
.an-queue-item-progress { display: flex; align-items: center; gap: 8px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
.an-queue-item-live { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.an-queue-item-error { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-state-error-primary); }
.an-queue-item-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.an-queue-item-actions .an-link:disabled { color: var(--dsw-alias-state-idle-primary); cursor: default; text-decoration: none; }
.an-queue-item-remove { color: var(--dsw-alias-state-error-primary); }
.an-queue-error { margin: 0; padding: 6px 8px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-error-tertiary); font: var(--dsw-font-xxs-12); color: var(--dsw-alias-state-error-primary); word-break: break-word; }
@media (prefers-reduced-motion: reduce) { .an-queue-activity--running .an-queue-activity-dot { animation: none; } }
`;
