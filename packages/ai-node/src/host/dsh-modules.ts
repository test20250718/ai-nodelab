/**
 * Resolve modules of the running DSH installation from a linked plugin (docs/03 F36).
 *
 * A linked package resolves bare `@deepseek-ai/*` (and `zod`) from ITS OWN directory and fails
 * with ERR_MODULE_NOT_FOUND. The Host is launched as `electron <desktop-host>/lib/index.js
 * <installRoot>`, so `process.argv[2]` names `...\app.asar\dsh`, whose `node_modules` holds every
 * shipped package. Resolving from there yields the SAME module instances DSH already loaded
 * (`ctx.subagents instanceof TypertRemoteService` was verified true in S0-2).
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export interface DshModuleResolution {
  specifier: string;
  anchor: string;
  resolved: string;
}

const cache = new Map<string, Promise<Record<string, unknown>>>();
let lastResolution: DshModuleResolution | undefined;

/** The anchor used for the most recent successful resolution (diagnostics). */
export function lastDshResolution(): DshModuleResolution | undefined {
  return lastResolution;
}

/** Candidate `createRequire` anchors, most reliable first. */
function anchors(): { key: string; anchor: string }[] {
  const list: { key: string; anchor: string }[] = [];
  const installRoot = process.argv[2];
  if (installRoot && /[\\/]dsh$/.test(installRoot)) {
    list.push({ key: 'argv[2]', anchor: `${installRoot}/node_modules/@deepseek-ai/x/package.json` });
  }
  if (process.env.DSH_INSTALL_DIR) list.push({ key: 'env:DSH_INSTALL_DIR', anchor: `${process.env.DSH_INSTALL_DIR}/package.json` });
  if (process.env.DSH_PROFILE_DIR) list.push({ key: 'env:DSH_PROFILE_DIR', anchor: `${process.env.DSH_PROFILE_DIR}/package.json` });
  const frame = (new Error().stack ?? '').split('\n').find((line) => /app\.asar|node_modules[\\/]@deepseek-ai/.test(line));
  const match = frame?.match(/\((file:\/\/[^)]+?)[\\/]node_modules[\\/]@deepseek-ai[\\/][^\\/]+[\\/]/);
  if (match) list.push({ key: 'stack-frame', anchor: `${match[1]}/node_modules/@deepseek-ai/x/package.json` });
  return list;
}

/**
 * `import()` a module of the running installation and return the same instance DSH uses.
 * Results are cached per specifier; a failed attempt is not cached so a later call can retry.
 */
export function loadDshModule<T = Record<string, unknown>>(specifier: string): Promise<T> {
  const hit = cache.get(specifier);
  if (hit) return hit as Promise<T>;
  const attempt = (async (): Promise<T> => {
    const errors: string[] = [];
    for (const candidate of anchors()) {
      try {
        const resolved = createRequire(candidate.anchor).resolve(specifier);
        const mod = (await import(pathToFileURL(resolved).href)) as Record<string, unknown>;
        // CJS interop: a module whose only key is `default` is a transpiled namespace.
        const namespace = (mod.default !== undefined && Object.keys(mod).length === 1 ? mod.default : mod) as unknown as T;
        lastResolution = { specifier, anchor: candidate.anchor, resolved };
        return namespace;
      } catch (error) {
        errors.push(`${candidate.key}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
    }
    throw new Error(`cannot resolve '${specifier}' from the DSH installation: ${errors.join(' | ')}`);
  })();
  cache.set(specifier, attempt as unknown as Promise<Record<string, unknown>>);
  attempt.catch(() => cache.delete(specifier));
  return attempt;
}
