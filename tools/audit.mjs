// Red-line audit (S7-1): the hard rules from AGENTS.md, checked by grep over the source.
//   node tools/audit.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const walk = (dir, exts) => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  const s = statSync(p);
  if (s.isDirectory()) return p.includes('node_modules') ? [] : walk(p, exts);
  return exts.some((e) => p.endsWith(e)) ? [p] : [];
});
const read = (files) => files.map((f) => ({ f, text: readFileSync(f, 'utf8') }));
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const count = (files, re, strip = true) => files.reduce((n, { text }) => n + ((strip ? stripComments(text) : text).match(re) ?? []).length, 0);
const list = (files, re) => files.flatMap(({ f, text }) => [...stripComments(text).matchAll(re)].map((m) => `${f.slice(root.length + 1)}: ${m[0].slice(0, 80)}`));

const client = read(walk(join(root, 'packages/ai-node/src/client'), ['.ts', '.tsx']));
const host = read(walk(join(root, 'packages/ai-node/src/host'), ['.ts']));
const shared = read(walk(join(root, 'packages/ai-node/src/shared'), ['.ts']));
const builtHost = readFileSync(join(root, 'packages/ai-node/index.js'), 'utf8');
const builtClient = readFileSync(join(root, 'packages/ai-node/client.js'), 'utf8');

const results = [];
const check = (label, n, ok, detail = '') => results.push({ label, n, ok, detail });

// --- Client red lines
check('Client: literal colours (#hex / rgb() / hsl())', count(client, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/), true);
check('Client: imports of @deepseek-ai/dsh-client-*', count(client, /from\s+['"]@deepseek-ai\/dsh-client/), true);
check('Client: <iframe>', count(client, /<iframe|createElement\(['"]iframe/), true);
check('Client: document.body.append*', count(client, /document\.body\.(append|appendChild|prepend)/), true);
check('built client.js: literal colours', (builtClient.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) ?? []).length, true);
// --- Host red lines
check('Host: session.append / custom session events', count([...host, ...shared], /session\.append\(/), true);
check('Host+Client: agent/status polling', count([...host, ...client, ...shared], /agent\/status/), true);
check('Host: static imports of @deepseek-ai/* or zod', count(host, /^import\s+.*from\s+['"](@deepseek-ai\/|zod['"])/m), true);
check('built index.js: static imports of @deepseek-ai/*', (builtHost.match(/from\s+['"]@deepseek-ai\//g) ?? []).length, true);
check('Host: setInterval (polling) — allowed only in none', count(host, /setInterval\(/), true);
// --- Locale parity
const locale = readFileSync(join(root, 'packages/ai-node/src/client/locale.ts'), 'utf8');
const zhStart = locale.indexOf('const zh');
const enStart = locale.indexOf('const en');
const keyset = (s) => new Set([...s.matchAll(/^\s+(?:'([^']+)'|"([^"]+)")\s*:/gm)].map((m) => m[1] ?? m[2]));
const zk = keyset(locale.slice(zhStart, enStart));
const ek = keyset(locale.slice(enStart));
const onlyZh = [...zk].filter((k) => !ek.has(k));
const onlyEn = [...ek].filter((k) => !zk.has(k));
check(`Locale parity: zh ${zk.size} / en ${ek.size}`, onlyZh.length + onlyEn.length, onlyZh.length + onlyEn.length === 0, JSON.stringify({ onlyZh, onlyEn }));
// --- Dynamic t() keys all exist (the families the Client indexes by a runtime value)
const dynamic = ['running', 'paused', 'done', 'stopped', 'failed'].every((k) => zk.has(`run.status.${k}`))
  && ['escalated', 'waiting', 'paused', 'failed', 'skipped'].every((k) => zk.has(`run.badge.${k}`))
  && ['guide', 'reassign', 'give_up', 'answer', 'pending'].every((k) => zk.has(`escalation.action.${k}`))
  && ['input', 'agent', 'output', 'note'].every((k) => zk.has(`op.${k}`))
  && ['NOT_FOUND', 'INVALID_GRAPH', 'MISSING_INPUTS', 'ALREADY_RUNNING', 'UNAVAILABLE', 'NOT_WAITING', 'generic', 'badReply'].every((k) => zk.has(`run.error.${k}`))
  && ['failed', 'stopped'].every((k) => zk.has(`run.result.note.${k}`)); // the dialog only asks for these two
check('Locale: dynamic key families complete', dynamic ? 0 : 1, dynamic);
// --- ctx.effect registrations have cleanups: every `ctx.effect(() =>` body must return a function
const effectBodies = [...host, ...client].flatMap(({ f, text }) => [...stripComments(text).matchAll(/(?:ctx|scoped|agent\.ctx|scope)\.effect\(\(\)\s*=>\s*\{([^}]*)\}/g)].map((m) => ({ f: f.slice(root.length + 1), body: m[1] })));
const noReturn = effectBodies.filter(({ body }) => !/\breturn\b/.test(body));
check('ctx.effect(() => {…}) bodies that never return a disposer', noReturn.length, noReturn.length === 0, noReturn.map((e) => e.f).join(', '));

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.label}: ${r.n}${r.detail ? ` — ${r.detail}` : ''}`);
}
console.log(failed === 0 ? '\naudit: all red lines pass' : `\naudit: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
