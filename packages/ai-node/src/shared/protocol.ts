/**
 * Wire contract between the Client and the Host Remote (Typert SRC mode, docs/03 U8).
 * SRC mode requires one named object parameter per method; the Client sends `{ args: { request } }`.
 */

/** Client module id; must equal the package name (the loader keys factories by it). */
export const CLIENT_ID = '@local/ai-node';

/** Client build marker (`data-ai-node-rev` on the probe); bump to see a reload take effect. */
export const CLIENT_REV = 's2-2-b';

/** PROBE: absolute path of the Host diagnostics log inside the workspace (tools/ probe convention). */
export const DIAG_PATH = 'D:/works2/ai-node/.spike/host-diag.log';

/** Slot used by the S0-1 client probe; S3-1 replaces it with the conversation view. */
export const PROBE_SLOT = 'conversation.composer.dock';

export const REMOTE_NAMESPACE = 'aiNode' as const;

export type RemoteMethodName =
  | 'graphList'
  | 'graphGet'
  | 'graphSave'
  | 'graphDelete'
  | 'runStart'
  | 'runStop'
  | 'runPause'
  | 'runResume'
  | 'runAnswer'
  | 'runGet'
  | 'runListBySession'
  | 'configGet'
  | 'watchRun'
  | 'ping';

/** Uniform envelope for unary methods; streams yield plain values. */
export type RemoteReply<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

export interface GraphListRequest { }
export interface GraphGetRequest { graphId: string }
export interface GraphSaveRequest { graph: unknown }
export interface GraphDeleteRequest { graphId: string }
export interface RunStartRequest { graphId: string; inputs: Record<string, string> }
export interface RunStopRequest { runId: string }
/** Human answer for a `waiting_human` node (docs/02 §6, F64). */
export interface RunAnswerRequest { runId: string; nodeId: string; answer: string }
export interface RunGetRequest { runId: string }
export interface RunListBySessionRequest { sessionId: string }
export interface WatchRunRequest { runId: string }
export interface PingRequest { text?: string }
