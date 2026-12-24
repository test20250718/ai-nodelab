/**
 * Values shared by the Host half (index.js) and the Client half (client.js).
 * Inlined into both bundles by esbuild — never a runtime import.
 */

/** Client module id; must equal the package name (the loader keys factories by it). */
export const CLIENT_ID = '@local/ai-node';

/** Client build marker for the S0-1 probe (`data-ai-node-rev`); harmless to keep. */
export const CLIENT_REV = 's0-1-c';

/** PROBE (S0-1/S2-1): absolute path of the Host diagnostics log inside the workspace. */
export const DIAG_PATH = 'D:/works2/ai-node/.spike/host-diag.log';

/** Slot used by the S0-1 client probe; S3-1 replaces it with the conversation view. */
export const PROBE_SLOT = 'conversation.composer.dock';
