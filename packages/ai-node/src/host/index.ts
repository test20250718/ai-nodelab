/**
 * Host half of @local/ai-node.
 *
 * S0-1: probe only. `apply` appends one line to a marker file so a Host module
 * replacement can be observed from the shell without restart (U10). No services
 * are injected, so the plugin activates in any profile.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { HOST_REV, PROBE_MARKER_PATH } from '../shared/protocol';

/** Minimal shape of the Cordis context passed to `apply`; widened in later cards after inspection. */
export interface HostCtx {
  effect?: (setup: () => () => void) => () => void;
}

export function apply(_ctx: HostCtx): void {
  // PROBE (S0-1 only): remove when S2-1 replaces this file with real services.
  try {
    mkdirSync(dirname(PROBE_MARKER_PATH), { recursive: true });
    appendFileSync(PROBE_MARKER_PATH, `${new Date().toISOString()} rev=${HOST_REV} pid=${process.pid}\n`);
  } catch {
    // A probe must never block activation.
  }
}
