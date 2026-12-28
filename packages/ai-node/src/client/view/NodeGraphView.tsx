/**
 * NodeGraphView — the "节点图" conversation view: toolbar (graph name · picker · save · save as · run)
 * over the three columns Palette | Canvas | PropertyPanel, with the status bar underneath
 * (docs/01 §4.1, docs/02 §7).
 *
 * Owns the state every column shares — the graph (`useGraphState`, incl. saving and drafts), the
 * camera (`useCamera`), the selection (`useSelection`), the pending placement (`usePendingNode`),
 * the pulled wire (`useLinkDrag`) and the leave confirmations (`useConfirm`) — so the columns stay
 * presentational and receive callbacks.
 *
 * `data-conversation-composer-overlay` opts into the conversation's overlay layout: the view
 * fills the column (`flex: 1 1 0; overflow: hidden`) and the composer overlays its bottom edge,
 * so the view reserves the composer height the conversation publishes (`--dsh-composer-height`).
 */
import * as React from 'react';

import type { EscalationChain, Graph, GraphNode, NodeId, NodeOp } from '../../../../graph-model/src/index.ts';
import { setChain, layoutGraph, toBundle, toJSON } from '../../../../graph-model/src/index.ts';
import type { Run } from '../../shared/run-types.ts';
import { specOf } from '../../../../graph-model/src/catalog.ts';
import { updateNode } from '../../../../graph-model/src/graph.ts';
import { renameGraph } from '../../../../graph-model/src/graph.ts';
import type { NodePatch } from '../../../../graph-model/src/graph.ts';
import { validateGraph } from '../../../../graph-model/src/validate.ts';
import type { Translate } from '../locale.ts';
import type { Pt } from '../canvas/geometry.ts';
import { usePendingNode } from '../canvas/usePendingNode.ts';
import { useLinkDrag } from '../canvas/useLinkDrag.ts';
import { useSelection } from '../canvas/useSelection.ts';
import type { RemoteApi } from '../panels/remoteTypes.ts';
import { configApi, graphApi, runApi, waitingNodes, type AiNodeConfigView, type RpcCall } from '../run/remote.ts';
import { useRun, type RpcStreamCall } from '../run/useRun.ts';
import { isRun } from '../run/runLive.ts';
import { useChildLive, type SessionListLike } from '../run/useChildLive.ts';
import { catalogMode, openChildConversation, type SidebarRightLike } from '../run/openChild.ts';
import { AN_CSS, Button, Modal, Style, TextInput, Tooltip } from '../ui/index.ts';
import { GraphPicker } from '../panels/GraphPicker.tsx';
import { Palette } from '../panels/Palette.tsx';
import { PropertyPanel } from '../panels/PropertyPanel.tsx';
import { RunDialog } from '../panels/RunDialog.tsx';
import { ChainEditor } from '../panels/ChainEditor.tsx';
import { ImportDialog } from '../panels/ImportDialog.tsx';
import { useModelOptions } from '../panels/useModelOptions.ts';
import { RunResultDialog } from '../panels/RunResultDialog.tsx';
import { DecisionDialog } from '../panels/DecisionDialog.tsx';
import { StatusBar, issueText } from '../panels/StatusBar.tsx';
import { GraphCanvas } from '../canvas/GraphCanvas.tsx';
import { useCamera } from '../canvas/useCamera.ts';
import { moveNodes, placeNode, removeSelected, resolveLink, unplugEdge, type LinkAttempt } from './edits.ts';
import { selectNode as selectSingleNode } from './selection.ts';
import { useConfirm } from './useConfirm.tsx';
import { useGraphState } from './useGraphState.ts';

export const VIEW_CSS = `
.an-view {
  box-sizing: border-box;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  padding-bottom: calc(var(--dsh-composer-height, 152px) + 8px);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-12);
}
.an-toolbar {
  box-sizing: border-box;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.an-body {
  display: flex;
  flex: 1 1 0;
  min-height: 0;
}
`;

/** Build marker for the root element: confirms a reload took effect without reading the bundle. */
export const VIEW_REV = 's3-6';

/** `GraphErrorCode` values that have their own locale line (graph-model's message is Chinese data). */
const LINK_ERROR_CODES = ['SELF_LOOP', 'NODE_NOT_FOUND', 'BAD_TYPE', 'DUPLICATE', 'CYCLE'] as const;

/** A node keeps the catalog label as its data title until renamed; that one is shown localized. */
function displayTitle(node: GraphNode, t: Translate): string {
  const custom = node.title.trim();
  return custom === '' || custom === specOf(node.op).label ? t(`op.${node.op}`) : custom;
}

export interface NodeGraphViewProps {
  /** Session whose conversation hosts the view (injected; S4 uses it for `runStart`). */
  sessionId: string;
  /** Low-level rpc handle (`ctx.connection.rpc`), injected by the slot registration. */
  rpc?: RpcStreamCall;
  /** Generated Host namespaces (`ctx.remote`), injected by the slot registration; the property panel reads them. */
  remote?: RemoteApi;
  /** `ctx.sessions.list` (injected): live subagent catalog, token usage and timing for the running nodes (S4-2). */
  sessionsList?: SessionListLike;
  /** `ctx.sidebarRight` (optional service scope): opens a node's child conversation (S4-3). */
  sidebarRight?: SidebarRightLike;
  /** Locale seat the renderer synthesizes from the registration's `locale: NS`. */
  t: Translate;
}

export function NodeGraphView({ sessionId, rpc, remote, sessionsList, sidebarRight, t }: NodeGraphViewProps): React.ReactElement {
  const state = useGraphState(rpc, sessionId, { untitledName: t('graph.untitled') });
  const camera = useCamera();
  const pending = usePendingNode();
  const link = useLinkDrag();
  const finishLinkDrag = link.finish;
  const confirmDialog = useConfirm();
  const graphId = state.graph?.id ?? null;
  const selection = useSelection(graphId);
  const current = selection.selection;
  // Mirror for handlers that must not read a selection captured by an older render (e.g. mid-drag).
  const currentRef = React.useRef(current);
  currentRef.current = current;
  // A freshly opened graph starts from the default camera, and a wire mid-gesture belongs to
  // the graph it was pulled from (node ids repeat): end it without touching the new graph.
  const resetCamera = camera.reset;
  React.useEffect(() => {
    resetCamera();
    void finishLinkDrag();
  }, [graphId, resetCamera, finishLinkDrag]);

  // Closing the tab / window with unsaved changes: the browser's own leave prompt (docs: S3-6 item 3).
  const dirty = state.dirty;
  React.useEffect((): (() => void) | undefined => {
    if (!dirty) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Transient status-bar notice (refused connection, failed save…). Stays until the next gesture starts.
  const [notice, setNotice] = React.useState<string | null>(null);
  const [noticeTone, setNoticeTone] = React.useState<'error' | 'ok'>('error');
  /** True while a run is being started (the Run button waits for the Host's answer). */
  const [starting, setStarting] = React.useState(false);
  const startingRef = React.useRef(false);
  // The run attached to this session's view (S4-2): latest on open, then the Host stream.
  const runState = useRun(rpc, sessionId, graphId);
  const childLive = useChildLive(sessionsList, sessionId, runState.run?.nodes ?? null, runState.now);
  /** Show a line in the status bar until the next gesture starts.
   * */
  const notify = (text: string, tone: 'error' | 'ok' = 'error'): void => {
    setNoticeTone(tone);
    setNotice(text);
  };
  // The toolbar's graph-name field; focused with its text selected right after "New".
  const nameInputRef = React.useRef<HTMLInputElement>(null);
  /** The property panel's node-title field: focused when a not-yet-run node is double-clicked (S4-3). */
  const titleFieldRef = React.useRef<HTMLInputElement>(null);
  // The graph as it was before the current wire gesture, put back untouched when nothing changes.
  const gestureStart = React.useRef<Graph | null>(null);

  /** Palette pick toggles the pending placement; the graph is only created on the first placement.
   *  Keyboard activation (Enter/Space, no pointer) places the node at the canvas centre at once (S7-1). */
  const canvasSizeRef = React.useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const pickNode = (op: NodeOp, byKeyboard = false): void => {
    setNotice(null);
    if (byKeyboard) {
      const size = canvasSizeRef.current;
      const world = camera.toWorld({ x: size.w / 2, y: size.h / 2 });
      placeNodeAt(op, world);
      return;
    }
    if (pending.op === op) pending.cancel();
    else pending.begin(op);
  };

  const placeNodeAt = (op: NodeOp, world: Pt): void => {
    const base = state.current() ?? state.createNew(t('graph.untitled'));
    const placed = placeNode(base, op, world);
    if (!placed.ok) return;
    state.setGraph(() => placed.value.graph);
    selection.replace(selectSingleNode(placed.value.node.id));
  };

  const deleteSelection = (): void => {
    if (state.current() === null) return;
    state.setGraph((g) => removeSelected(g, current));
    selection.clear();
  };

  /** Property panel "delete edge": same path as the Delete key, selection cleared afterwards. */
  const removeEdgeById = (edgeId: string): void => {
    if (state.current() === null) return;
    state.setGraph((g) => unplugEdge(g, edgeId));
    selection.clear();
  };

  /** Property panel args edits: computed against the live node inside the update, so two edits batched together never revert each other. */
  const patchArgs = (nodeId: NodeId, updater: (node: GraphNode) => GraphNode['args']): void => {
    if (state.current() === null) return;
    state.setGraph((g) => {
      const live = g.nodes.find((node) => node.id === nodeId);
      return live === undefined ? g : updateNode(g, nodeId, { args: updater(live) });
    });
  };

  /** Property panel edits: an immutable patch of one node's title. */
  const patchNode = (nodeId: NodeId, patch: NodePatch): void => {
    if (state.current() === null) return;
    state.setGraph((g) => updateNode(g, nodeId, patch));
  };

  /** §5.3: the primary follows the pointer; every selected node shifts by the same delta. */
  const moveSelected = (primaryId: NodeId, desired: Pt): void => {
    if (state.current() === null) return;
    const ids = currentRef.current.nodes;
    state.setGraph((g) => moveNodes(g, ids, primaryId, desired));
  };

  const linkStart = (): void => {
    setNotice(null);
    gestureStart.current = state.current();
  };

  /** Pressing an occupied input socket unplugs its edge at once; the wire being dragged stands in for it. */
  const unplug = (edgeId: string): void => {
    if (state.current() === null) return;
    state.setGraph((g) => unplugEdge(g, edgeId));
  };

  /** §5.4: connect, or put the pre-gesture graph back and say why the drop was refused. */
  const finishLink = (attempt: LinkAttempt): void => {
    const graph = state.current();
    if (graph === null) return;
    const outcome = resolveLink(graph, attempt);
    const sameSocket = attempt.pickup !== null && attempt.pickup.from === attempt.from && attempt.pickup.to === attempt.target;
    const changed = outcome.error === null && attempt.target !== null && !sameSocket;
    if (changed) {
      state.setGraph(() => outcome.graph);
      return;
    }
    // Pure restore: prefer the very graph object from before the gesture (no dirty flag, no new ids).
    const before = gestureStart.current;
    if (before !== null && before !== graph && before.id === graph.id) state.restoreGraph(before);
    else if (outcome.graph !== graph) state.restoreGraph(outcome.graph);
    if (outcome.error !== null) {
      const known = (LINK_ERROR_CODES as readonly string[]).includes(outcome.error.code);
      notify(t('link.failed', { reason: known ? t(`link.error.${outcome.error.code}`) : outcome.error.message }));
    }
  };

  /** Open any child session of this run in the sidebar (an escalation layer's supervisor). */
  const openSession = (childSessionId: string): void => {
    const mode = catalogMode(sessionsList?.getSnapshot().projectionsBySession[sessionId]?.values?.subagentCatalog, childSessionId);
    if (!openChildConversation(sidebarRight, sessionId, childSessionId, mode)) notify(t('openChild.failed'));
  };
  /** Card that just opened its conversation: a short highlight so the click visibly landed. */
  const [flash, setFlash] = React.useState<NodeId | null>(null);
  const flashTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => { if (flashTimer.current !== undefined) clearTimeout(flashTimer.current); }, []);
  const flashOnce = (nodeId: NodeId): void => {
    setFlash(nodeId);
    if (flashTimer.current !== undefined) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 300);
  };
  /**
   * Double-click (docs/01 §4.3, S4-3): a node with a child session opens that conversation in the
   * right sidebar (the graph stays put); a node that has not run yet just gets selected, and its
   * property panel focuses the title field. Also the ResultPanel's 「打开对话」 action.
   */
  const openNode = (nodeId: NodeId): void => {
    selection.replace(selectSingleNode(nodeId));
    const childSessionId = liveRun?.nodes[nodeId]?.childSessionId;
    if (childSessionId === undefined) {
      requestAnimationFrame(() => titleFieldRef.current?.focus());
      return;
    }
    const mode = catalogMode(sessionsList?.getSnapshot().projectionsBySession[sessionId]?.values?.subagentCatalog, childSessionId);
    if (!openChildConversation(sidebarRight, sessionId, childSessionId, mode)) {
      notify(t('openChild.failed'));
      return;
    }
    flashOnce(nodeId);
  };

  /** Leave the current graph (new / open another) only after the user confirms when there are unsaved changes; "discard" also drops its draft. */
  const mayLeave = async (): Promise<boolean> => {
    if (!state.dirty) return true;
    const leave = await confirmDialog.confirm({
      title: t('confirm.leave.title'),
      body: t('confirm.leave.body'),
      confirmLabel: t('confirm.leave.confirm'),
      cancelLabel: t('confirm.cancel'),
      danger: true,
    });
    if (leave) state.discardCurrentDraft();
    return leave;
  };

  const newGraph = async (): Promise<void> => {
    if (!(await mayLeave())) return;
    setNotice(null);
    state.createNew(t('graph.untitled'));
    // A fresh graph is untitled: put the caret in the name field so typing names it right away.
    requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
  };

  /** Delete the open saved graph (2026-12-27): confirmed; a live run blocks it. */
  const deleteGraph = async (): Promise<void> => {
    const current = state.current();
    if (current === null || !state.summaries.some((item) => item.id === current.id)) return;
    const yes = await confirmDialog.confirm({
      title: t('confirm.deleteGraph.title', { name: current.name }),
      body: t('confirm.deleteGraph.body', { nodes: current.nodes.length }),
      confirmLabel: t('confirm.deleteGraph.confirm'),
      cancelLabel: t('confirm.cancel'),
      danger: true,
    });
    if (!yes) return;
    const result = await state.remove(current.id);
    if (result.ok) notify(t('picker.deleted', { name: current.name }), 'ok');
    else notify(t('picker.deleteFailed', { message: result.message }));
  };

  const openGraph = async (id: string): Promise<void> => {
    if (!(await mayLeave())) return;
    setNotice(null);
    await state.open(id);
  };

  // Import (S6-4): the dialog parses and lays out; here the graph is persisted through the same
  // Remote the editor uses, then opened like any other saved graph.
  const [importDialog, setImportDialog] = React.useState(false);
  // 2026-12-28: a bundle saves every graph, then the last one is opened.
  const saveImport = async (graphs: Graph[]): Promise<{ ok: true; graphs: Graph[] } | { ok: false; message: string }> => {
    if (rpc === undefined) return { ok: false, message: t('error.load', { message: 'rpc' }) };
    const saved: Graph[] = [];
    for (const graph of graphs) {
      const result = await graphApi.save(rpc, graph);
      if (!result.ok) return { ok: false, message: result.message };
      saved.push(result.value.graph);
    }
    setImportDialog(false);
    await state.reload();
    setNotice(null);
    const last = saved[saved.length - 1];
    if (last !== undefined) await state.open(last.id);
    notify(saved.length === 1 ? t('import.done', { name: saved[0]!.name }) : t('import.doneBundle', { count: saved.length }), 'ok');
    return { ok: true, graphs: saved };
  };

  // Export (2026-12-28): the open graph, or the whole library as a bundle — a file on disk, so a
  // deleted graph is never lost for good. Uses a detached <a download>; nothing is appended to the DOM.
  const downloadJson = (name: string, data: unknown): void => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const safeName = (name: string): string => name.trim().replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'graph';
  const exportGraph = (): void => {
    const current = state.current();
    if (current === null) return;
    downloadJson(`${safeName(current.name)}.ai-node.json`, toJSON(current));
    notify(t('export.done', { name: current.name }), 'ok');
  };
  const exportAll = async (): Promise<void> => {
    if (rpc === undefined) return;
    // Fetch every saved graph in full (the list only carries summaries).
    const full: Graph[] = [];
    for (const summary of state.summaries) {
      const got = await graphApi.get(rpc, summary.id);
      if (got.ok) full.push(got.value.graph);
    }
    const open = state.current();
    if (open !== null && !full.some((g) => g.id === open.id)) full.push(open);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson(`ai-node-graphs-${stamp}.json`, toBundle(full));
    notify(t('export.doneBundle', { count: full.length }), 'ok');
  };

  // 「整理布局」(S6-5): re-lay the graph in place (undoable like any edit) and frame it.
  const [fitRequest, setFitRequest] = React.useState(0);
  const tidyLayout = (): void => {
    if (state.graph === null) return;
    let moved = false;
    state.setGraph((g) => {
      const laid = layoutGraph(g);
      if (laid !== g) moved = true;
      return laid;
    });
    setFitRequest((n) => n + 1);
    notify(moved ? t('layout.done') : t('layout.unchanged'), 'ok');
  };
  /** A save that was superseded (the user moved on, or edited meanwhile) is not an error to show. */
  const reportSave = (outcome: Awaited<ReturnType<typeof state.save>>): void => {
    if (!outcome.ok && !('superseded' in outcome && outcome.superseded)) notify(t('save.failed', { message: outcome.message }));
  };

  /**
   * Ask for a name when a graph still carries the untitled placeholder. Resolves `null` when the
   * user cancelled, else the graph to save: the rename is applied with `setGraph` AND returned,
   * because the concurrent root may not have re-rendered when `save()` reads the current graph.
   */
  const ensureNamed = async (base?: Graph): Promise<Graph | null> => {
    const g = base ?? state.current();
    if (g === null) return null;
    const untitled = t('graph.untitled');
    if (g.name.trim() !== '' && g.name.trim() !== untitled) return g;
    let value = '';
    const picked = await confirmDialog.confirm({
      title: t('rename.title'),
      body: <NamePrompt initial="" placeholder={untitled} ariaLabel={t('graph.name')} onValue={(next) => { value = next; }} />,
      confirmLabel: t('rename.confirm'),
      cancelLabel: t('confirm.cancel'),
    });
    if (!picked) return null;
    const name = value.trim() || untitled;
    if (name === g.name) return g;
    const renamed = renameGraph(g, name);
    state.setGraph((x) => (x.id === g.id ? renamed : renameGraph(x, name)));
    return renamed;
  };

  const save = async (): Promise<void> => {
    const named = await ensureNamed();
    if (named === null) return;
    reportSave(await state.save(named));
  };

  const saveAs = async (): Promise<void> => {
    const named = await ensureNamed();
    if (named === null) return;
    reportSave(await state.saveAs(named));
  };

  const rename = (name: string): void => {
    if (state.current() === null) return;
    state.setGraph((g) => renameGraph(g, name));
  };

  const issues = state.graph === null ? [] : validateGraph(state.graph);
  // Node ids repeat across graphs (n1, n2…): a run is only painted on the graph it ran. The Run
  // button and Stop still follow the session's live run, which belongs to this session alone.
  const sessionRun = runState.run;
  const liveRun = sessionRun !== null && state.graph !== null && sessionRun.graphId === state.graph.id ? sessionRun : null;
  const sessionLive = sessionRun !== null && sessionRun.status === 'running';
  // A paused run owns the session until resumed or stopped (S6-3): two runs of one session would
  // race on the same child names and catalog.
  const runLive = liveRun !== null && (liveRun.status === 'running' || liveRun.status === 'paused');
  const sessionActive = sessionRun !== null && (sessionRun.status === 'running' || sessionRun.status === 'paused');
  const runDisabledReason = state.graph === null
    ? t('run.disabled.noGraph')
    : issues.length > 0
      ? t('run.disabled.issues', { reason: issueText(issues[0] as (typeof issues)[number], state.graph, t) })
      : starting
        ? t('run.starting')
        : sessionActive
          ? sessionRun.status === 'paused' ? t('run.disabled.paused') : t('run.disabled.running')
          : null;
  /** Run: the Host executes the SAVED graph, so unsaved work is saved first; input nodes ask for their values (docs/01 §4.4). */
  const [runDialog, setRunDialog] = React.useState(false);
  /** A start failure is shown INSIDE the Run dialog (S7-1 review): a one-line status notice read as "nothing happened". */
  const [runDialogError, setRunDialogError] = React.useState<string | undefined>(undefined);
  const run = (): void => {
    if (runDisabledReason !== null || state.current() === null) return;
    setRunDialogError(undefined);
    setRunDialog(true);
  };
  // Escalation-chain editor (S6-2): the deployment default is fetched once when first opened.
  const toolbarModels = useModelOptions(remote);
  const [chainDialog, setChainDialog] = React.useState(false);
  const [defaultChain, setDefaultChain] = React.useState<AiNodeConfigView['escalationChain'] | null>(null);
  const openChainEditor = async (): Promise<void> => {
    if (state.graph === null) return;
    if (rpc === undefined) {
      notify(t('chain.loadFailed', { message: t('error.load', { message: 'rpc' }) }));
      return;
    }
    setChainDialog(true);
    if (defaultChain === null) {
      const result = await configApi.get(rpc);
      if (result.ok) setDefaultChain(result.value.config.escalationChain);
      else {
        // Never leave the user clicking a button that opens nothing (S7-1 review).
        setChainDialog(false);
        notify(t('chain.loadFailed', { message: result.message }));
      }
    }
  };
  const saveChain = (chain: EscalationChain): void => {
    if (state.graph === null) return;
    state.setGraph((g) => setChain(g, chain));
    setChainDialog(false);
    notify(t('chain.saved'), 'ok');
  };
  const resetChain = (): void => {
    if (state.graph === null) return;
    state.setGraph((g) => setChain(g, undefined));
    setChainDialog(false);
    notify(t('chain.resetDone'), 'ok');
  };
  /** Run the user stopped themselves: its end is no surprise, so no result dialog. */
  const stoppedId = React.useRef<string | null>(null);
  const startRun = async (inputs: Record<string, string>): Promise<void> => {
    const g = state.current();
    if (g === null || rpc === undefined) return;
    if (startingRef.current) return;
    setRunDialogError(undefined);
    startingRef.current = true;
    setStarting(true);
    try {
      // Input values typed in the dialog belong to the graph: store them as the nodes' default values.
      const applyInputs = (acc: Graph, values: Record<string, string>): Graph => Object.entries(values).reduce((cur, [id, value]) => {
        const node = cur.nodes.find((n) => n.id === id);
        return node === undefined || node.op !== 'input' || node.args.value === value ? cur : updateNode(cur, id, { args: { ...node.args, value } });
      }, acc);
      const withInputs = applyInputs(g, inputs);
      if (withInputs !== g) state.setGraph((x) => applyInputs(x, inputs));
      const saved = state.summaries.some((item) => item.id === g.id) ? state.dirty || withInputs !== g : true;
      // Save the exact object we are about to run (inputs applied, name applied) — never a stale render.
      const named = saved ? await ensureNamed(withInputs) : null;
      if (saved && named === null) return;
      if (saved && named !== null) {
        const outcome = await state.save(named);
        if (!outcome.ok && !('superseded' in outcome && outcome.superseded)) {
          setRunDialogError(t('save.failed', { message: outcome.message }));
          return;
        }
      }
      const result = await runApi.start(rpc, { graphId: g.id, inputs, sessionId });
      if (!result.ok || !isRun(result.value?.run)) {
        if (result.ok) {
          setRunDialogError(t('run.failed', { reason: t('run.error.badReply') }));
          return;
        }
        setRunDialogError(describeStartFailure(result.code, result.message, t));
        return;
      }
      setRunDialog(false);
      runState.track(result.value.run);
      notify(t('run.started'), 'ok');
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  const stopRun = async (): Promise<void> => {
    const current = runState.run;
    if (current !== null) stoppedId.current = current.id;
    const outcome = await runState.stop();
    if (!outcome.ok) notify(t('run.stop.failed', { reason: outcome.message }));
    else if (!isRun(outcome.value?.run)) notify(t('run.stop.failed', { reason: t('run.error.badReply') }));
  };
  const pauseRun = async (): Promise<void> => {
    const outcome = await runState.pause();
    if (!outcome.ok) notify(t('run.pause.failed', { reason: outcome.message }));
  };
  const resumeRun = async (): Promise<void> => {
    const outcome = await runState.resume();
    if (!outcome.ok) notify(t('run.resume.failed', { reason: outcome.message }));
  };

  const primary = state.graph?.nodes.find((node) => node.id === current.primary) ?? null;
  const announcement = current.edge !== null
    ? t('status.selectedEdge')
    : current.nodes.length > 1
      ? t('status.selectedMany', { count: current.nodes.length })
      : primary === null
        ? undefined
        : t('status.selected', { name: displayTitle(primary, t) });
  const linkPickup = link.link?.pickup ?? null;
  const runHint = sessionActive
    ? liveRun === null
      ? t('run.hint.otherGraph')
      : liveRun.status === 'paused'
        ? t('run.hint.paused')
        : t('run.hint.running')
    : liveRun === null
      ? undefined
      : t('run.hint.finished');
  const hint = runLive ? undefined : link.active
    ? t(linkPickup === null ? 'status.hintLink' : 'status.hintRelink')
    : pending.op === null
      ? current.edge !== null
        ? t('status.selectedEdge')
        : undefined
      : t('status.hintPending', { name: t(`op.${pending.op}`) });

  const draft = state.pendingDraft;

  // The result dialog pops once for a run this view watched finish (live → terminal), never for a
  // run restored on open (that one stays in the right-hand panel) and never for a stop the user
  // pressed (they already know how it ended). Pure derivation + one effect: `lastLiveId` is the run
  // that was live on the previous render; when that same run is now terminal, it just finished.
  const [resultRun, setResultRun] = React.useState<Run | null>(null);
  // Nodes parked on the human layer (docs/01 §4.5, F64): the dialog shows the ones not dismissed;
  // Every node parked on the human layer (its card shows a clickable 💬 「待决策」badge).
  const waiting = waitingNodes(liveRun, state.graph);
  // The dialog is opened BY THE USER (2026-12-27 user request: no more pop-ups fighting for focus):
  // from a card's badge (that node) or the status bar (all of them, paged). Null = closed.
  const [decisionTarget, setDecisionTarget] = React.useState<NodeId | 'all' | null>(null);
  // Which nodes the open dialog pages through: the one requested, or every waiting node.
  const decisionItems = decisionTarget === null
    ? []
    : waiting.filter((item) => decisionTarget === 'all' || item.nodeId === decisionTarget);
  // A target whose node is no longer waiting (answered elsewhere, or the run moved on) closes itself.
  const effectiveDecisionTarget = decisionTarget !== null && decisionTarget !== 'all' && decisionItems.length === 0 ? null : decisionTarget;
  const [answerBusy, setAnswerBusy] = React.useState(false);
  const [answerError, setAnswerError] = React.useState<string | undefined>(undefined);
  const answerDecision = async (nodeId: NodeId, answer: string): Promise<void> => {
    if (rpc === undefined || liveRun === null) return;
    setAnswerBusy(true);
    setAnswerError(undefined);
    try {
      const result = await runApi.answer(rpc, { runId: liveRun.id, nodeId, answer });
      if (!result.ok) {
        setAnswerError(describeStartFailure(result.code, '', t));
        return;
      }
      if (isRun(result.value?.run)) runState.track(result.value.run);
      // Answered: close when this was the only node in the dialog; otherwise page on.
      if (decisionTarget !== 'all' || waiting.length <= 1) setDecisionTarget(null);
    } finally {
      setAnswerBusy(false);
    }
  };
  const closeDecisions = (): void => setDecisionTarget(null);
  // The run that was live on the previous render; when that same run is now terminal it "just
  // finished". `announced` remembers every run whose dialog was already shown, so dismissing it
  // (or any later re-render) never pops it again for the same run.
  const lastLiveId = React.useRef<string | null>(null);
  const [announced, setAnnounced] = React.useState<ReadonlySet<string>>(() => new Set());
  const previousLiveId = lastLiveId.current;
  if (runLive && liveRun !== null) lastLiveId.current = liveRun.id;
  const justFinished = !runLive && liveRun !== null && liveRun.id === previousLiveId && liveRun.id !== stoppedId.current && !announced.has(liveRun.id) ? liveRun : null;
  React.useEffect((): void => {
    if (justFinished !== null) {
      lastLiveId.current = null;
      setAnnounced((all) => new Set(all).add(justFinished.id));
      setResultRun(justFinished);
    }
  }, [justFinished]);

  return (
    <>
      <Style css={VIEW_CSS} />
      <Style css={AN_CSS} />
      <div className="an-view" data-conversation-composer-overlay="" data-ai-node-view={VIEW_REV}>
        <div className="an-toolbar">
          <TextInput
            ariaLabel={t('graph.name')}
            title={t('graph.nameTitle')}
            inputRef={nameInputRef}
            value={state.graph?.name ?? ''}
            placeholder={t('graph.untitled')}
            disabled={state.graph === null}
            onChange={rename}
            trailing={<span className="an-name-flag">{t('graph.name')}</span>}
          />
          <GraphPicker
            summaries={state.summaries}
            graph={state.graph}
            openingId={state.openingId}
            loading={state.loading}
            dirty={state.dirty}
            error={state.error}
            onOpen={(id) => void openGraph(id)}
            onCreate={() => void newGraph()}
            onImport={() => setImportDialog(true)}
            onExport={exportGraph}
            onExportAll={() => void exportAll()}
            onDelete={() => void deleteGraph()}
            deleteBlockedReason={liveRun !== null && (liveRun.status === 'running' || liveRun.status === 'paused') ? t('picker.deleteBlockedLive') : undefined}
            onRetry={() => void state.reload()}
            t={t}
          />
          <span className="an-toolbar-spacer" />
          <Button disabled={!state.dirty || state.graph === null || state.saving} onClick={() => void save()}>
            {state.saving ? t('picker.loading') : t('save.label')}
          </Button>
          <Button disabled={state.graph === null || state.saving} onClick={() => void saveAs()}>
            {t('saveAs.label')}
          </Button>
          <Button className="an-btn--ghost" disabled={state.graph === null} onClick={() => void openChainEditor()} data={{ 'data-ai-node-open-chain': state.graph?.chain === undefined ? 'default' : 'custom' }}>
            {t('chain.title')}{state.graph?.chain === undefined ? '' : ' •'}
          </Button>
          <Button className="an-btn--ghost" disabled={state.graph === null || state.graph.nodes.length === 0} onClick={tidyLayout} data={{ 'data-ai-node-tidy': '' }}>
            {t('layout.tidy')}
          </Button>
          <Tooltip text={runDisabledReason ?? ''}>
            <Button className="an-btn--run" disabled={runDisabledReason !== null} onClick={run} title={runDisabledReason ?? t('run.label')} data={{ 'data-run-state': liveRun?.status ?? (sessionActive ? 'other-graph' : 'idle') }}>
              {starting ? t('run.starting') : liveRun === null ? t('run.label') : liveRun.status === 'done' || liveRun.status === 'failed' || liveRun.status === 'stopped' ? t('run.again') : t('run.label')}
            </Button>
          </Tooltip>
        </div>
        <div className="an-body">
          <Palette pendingOp={pending.op} onPick={pickNode} t={t} />
          <GraphCanvas
            graph={state.graph}
            loading={state.loading}
            camera={camera}
            selection={selection}
            pending={pending}
            link={link}
            onSize={(size) => { canvasSizeRef.current = size; }}
            onPlaceNode={placeNodeAt}
            onLinkStart={linkStart}
            onUnplugEdge={unplug}
            onLinkFinish={finishLink}
            onMoveNodes={moveSelected}
            onNodeOpen={openNode}
            onDeleteSelection={deleteSelection}
            run={liveRun}
            flash={flash}
            fitRequest={fitRequest}
            onOpenDecision={(nodeId) => setDecisionTarget(nodeId)}
            childLive={childLive}
            now={runState.now}
            t={t}
          />
          <PropertyPanel graph={state.graph} selection={current} remote={remote} run={liveRun} titleInputRef={titleFieldRef} onOpenChild={openNode} onOpenSession={openSession} onPatchNode={patchNode} onPatchArgs={patchArgs} onRemoveEdge={removeEdgeById} t={t} />
        </div>
        <StatusBar
          graph={state.graph}
          loading={state.loading}
          issues={issues}
          dirty={state.dirty}
          zoom={camera.zoom}
          hint={hint}
          notice={notice ?? undefined}
          noticeTone={noticeTone}
          announcement={announcement}
          run={liveRun}
          runHint={runHint}
          onStop={sessionActive ? () => void stopRun() : undefined}
          onPause={liveRun?.status === 'running' ? () => void pauseRun() : undefined}
          onResume={liveRun?.status === 'paused' ? () => void resumeRun() : undefined}
          onOpenDecisions={waiting.length > 0 ? () => setDecisionTarget('all') : undefined}
          t={t}
        />
        {confirmDialog.dialog}
        {importDialog ? <ImportDialog onSave={saveImport} onClose={() => setImportDialog(false)} t={t} /> : null}
        {chainDialog && state.graph !== null && defaultChain !== null ? (
          <ChainEditor
            key={state.graph.id}
            chain={state.graph.chain}
            defaultChain={defaultChain}
            models={toolbarModels}
            onSave={saveChain}
            onReset={resetChain}
            onClose={() => setChainDialog(false)}
            t={t}
          />
        ) : null}
        {runDialog && state.graph !== null ? (
          <RunDialog graph={state.graph} error={runDialogError} busy={starting} onStart={(inputs) => void startRun(inputs)} onCancel={() => setRunDialog(false)} t={t} />
        ) : null}
        {resultRun !== null && state.graph !== null ? (
          <RunResultDialog key={resultRun.id} graph={state.graph} run={resultRun} onClose={() => setResultRun(null)} t={t} />
        ) : null}
        {effectiveDecisionTarget !== null && decisionItems.length > 0 && !runDialog ? (
          <DecisionDialog
            key={`${effectiveDecisionTarget}:${liveRun?.id ?? ''}`}
            items={decisionItems.map((item) => ({ nodeId: item.nodeId, nodeTitle: item.node.title.trim() || t(`op.${item.node.op}`), record: item.record }))}
            onAnswer={answerDecision}
            busy={answerBusy}
            error={answerError}
            onOpenSession={openSession}
            onClose={closeDecisions}
            t={t}
          />
        ) : null}
        {draft === null ? null : (
          <Modal
            title={t('draft.restore.title')}
            body={draft.graph === null
              ? t('draft.restore.bodyNew', { name: draft.draft.graph.name, time: new Date(draft.draft.at).toLocaleString() })
              : t('draft.restore.body', { time: new Date(draft.draft.at).toLocaleString() })}
            confirmLabel={t('draft.restore.confirm')}
            cancelLabel={t('draft.restore.cancel')}
            cancelDanger
            onConfirm={state.restorePendingDraft}
            onCancel={state.discardPendingDraft}
          />
        )}
      </div>
    </>
  );
}

/**
 * A start failure as user-facing text (S7-1 review): known codes get a localized line, and the
 * Host's own English message is never shown raw. `MISSING_INPUTS` carries the node titles.
 */
export function describeStartFailure(code: string, message: string, t: Translate): string {
  const known = new Set(['NOT_FOUND', 'INVALID_GRAPH', 'MISSING_INPUTS', 'ALREADY_RUNNING', 'UNAVAILABLE']);
  if (!known.has(code)) return t('run.failed', { reason: t('run.error.generic') });
  const label = t(`run.error.${code}`);
  if (code !== 'MISSING_INPUTS' || message === '') return label;
  const titles = message.replace(/^[^：:]*[：:]/, '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
  return titles.length > 0 ? `${label}：${titles.join('、')}` : label;
}

/** Body of the rename prompt: one text field that reports every keystroke to the caller. */
function NamePrompt({ initial, placeholder, ariaLabel, onValue }: { initial: string; placeholder: string; ariaLabel: string; onValue(value: string): void }): React.ReactElement {
  const [value, setValue] = React.useState(initial);
  return (
    <input
      type="text"
      className="an-input"
      data-autofocus=""
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      autoFocus
      onChange={(event) => {
        setValue(event.target.value);
        onValue(event.target.value);
      }}
    />
  );
}
