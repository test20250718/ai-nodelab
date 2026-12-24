// asar.mjs — bounded directory listing and text search inside DSH's app.asar.
// Run through tools/asar.ps1 (Electron in Node mode gives ASAR-aware fs).
//
//   node asar.mjs ls <dir>
//   node asar.mjs grep <rootDir> <regex> [--include <glob>] [--max <n>] [--maxlen <n>] [--depth <n>]
//
// Bounds: files > 1 MiB skipped; *.map skipped; nested node_modules skipped; at most --max matches,
// each line truncated to --maxlen characters.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 1024 * 1024;

function parseArgs(argv) {
  const positional = [];
  const opts = { include: null, max: 60, maxlen: 220, depth: 6 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--include') opts.include = argv[++i];
    else if (a === '--max') opts.max = Number(argv[++i]);
    else if (a === '--maxlen') opts.maxlen = Number(argv[++i]);
    else if (a === '--depth') opts.depth = Number(argv[++i]);
    else positional.push(a);
  }
  return { positional, opts };
}

function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

function* walk(dir, depth, maxDepth) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' && depth > 0) continue;
      if (depth < maxDepth) yield* walk(full, depth + 1, maxDepth);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

function ls(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    let size = '';
    if (entry.isFile()) { try { size = String(statSync(full).size); } catch { size = '?'; } }
    console.log(`${entry.isDirectory() ? 'd' : '-'} ${size.padStart(9)} ${entry.name}`);
  }
}

function grep(rootDir, pattern, opts) {
  const re = new RegExp(pattern);
  const include = opts.include ? globToRegExp(opts.include) : null;
  let count = 0;
  for (const file of walk(rootDir, 0, opts.depth)) {
    if (file.endsWith('.map') || (include && !include.test(file.split(/[\\/]/).pop()))) continue;
    let text;
    try {
      if (statSync(file).size > MAX_BYTES) continue;
      text = readFileSync(file, 'utf8');
    } catch { continue; }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        const line = lines[i].length > opts.maxlen ? lines[i].slice(0, opts.maxlen) + ' …' : lines[i];
        console.log(`${file}:${i + 1}: ${line}`);
        if (++count >= opts.max) { console.log(`[truncated at ${opts.max} matches]`); return; }
      }
    }
  }
  console.log(`[${count} match(es)]`);
}

const { positional, opts } = parseArgs(process.argv.slice(2));
const [command, ...rest] = positional;
if (command === 'ls' && rest[0]) ls(rest[0]);
else if (command === 'grep' && rest[0] && rest[1]) grep(rest[0], rest[1], opts);
else { console.error('usage: ls <dir> | grep <rootDir> <regex> [--include g] [--max n] [--maxlen n] [--depth n]'); process.exit(1); }
