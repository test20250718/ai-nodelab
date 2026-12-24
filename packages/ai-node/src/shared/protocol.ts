/**
 * Values shared by the Host half (index.js) and the Client half (client.js).
 * Inlined into both bundles by esbuild — never a runtime import.
 */

/** Client module id; must equal the package name (the loader keys factories by it). */
export const CLIENT_ID = '@local/ai-node';

/**
 * Build revision markers for the S0-1 probes (U10: HMR without restart / page refresh).
 * Bump, rebuild, reinstall, then observe: Host → `.spike/host-apply.log`; Client → `data-ai-node-rev`.
 */
export const HOST_REV = 's0-1-c';
export const CLIENT_REV = 's0-1-c';

/** PROBE (S0-1 only): absolute path of the Host apply-marker log inside the workspace. */
export const PROBE_MARKER_PATH = 'D:/works2/ai-node/.spike/host-apply.log';

/** Slot used by the S0-1 client probe (allocated space under the composer). */
export const PROBE_SLOT = 'conversation.composer.dock';
