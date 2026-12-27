// Pre-reload check (2026-12-27 lesson): refuse to suggest a reload while a run is live.
//   node tools/pre-reload.mjs      → exit 0 = safe, exit 2 = live runs, print them
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const file = join(homedir(), '.dsh', 'storages', 'ai_node_runs.json');
let raw;
try {
  raw = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.log(`pre-reload: cannot read ${file} (${error.message}); assuming no runs`);
  process.exit(0);
}
const records = Object.values(raw?.tables?.runs ?? {});
const fmt = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
const live = [];
for (const record of records) {
  const run = record?.run;
  if (!run || (run.status !== 'running' && run.status !== 'paused')) continue;
  const active = Object.values(run.nodes ?? {}).filter((n) => ['running', 'escalated', 'waiting_human', 'paused'].includes(n.status)).map((n) => `${n.status}`);
  live.push(`${run.id} ${run.status} "${run.graphSnapshot?.name ?? run.graphId}" since ${fmt(run.startedAt)} — nodes: ${active.join(', ') || '-'}`);
}
if (live.length === 0) {
  console.log(`pre-reload: no live runs (${records.length} records checked) — safe to reload`);
  process.exit(0);
}
console.log(`pre-reload: ${live.length} LIVE run(s) — a reload would interrupt them (they would be paused, children cancelled):`);
for (const line of live) console.log(`  ${line}`);
process.exit(2);
