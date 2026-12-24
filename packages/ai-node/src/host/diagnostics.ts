/** PROBE diagnostics: append one line to a workspace-local log so Host activity is observable from the shell. */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DIAG_PATH } from '../shared/protocol.ts';

export function diag(line: string): void {
  try {
    mkdirSync(dirname(DIAG_PATH), { recursive: true });
    appendFileSync(DIAG_PATH, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Diagnostics must never block activation.
  }
}
