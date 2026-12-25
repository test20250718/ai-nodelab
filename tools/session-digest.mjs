// Summarize a DSH session log (zstd multi-frame jsonl) for diagnosis: event types, tool calls, and
// where the assistant mentions question/escalation tools.  node tools/session-digest.mjs <log> [n]
import { readFileSync, writeFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

const [, , file, limitArg] = process.argv;
const limit = Number(limitArg ?? 40);
const bytes = readFileSync(file);
const starts = [];
for (let i = 0; i <= bytes.length - 4; i++) {
  if (bytes[i] === 0x28 && bytes[i + 1] === 0xb5 && bytes[i + 2] === 0x2f && bytes[i + 3] === 0xfd) starts.push(i);
}
const lines = [];
for (let k = 0; k < starts.length; k++) {
  const s = starts[k];
  const e = k + 1 < starts.length ? starts[k + 1] : bytes.length;
  try {
    lines.push(zstdDecompressSync(bytes.subarray(s, e)).toString('utf8'));
  } catch (error) {
    lines.push(`{"type":"__frame_error__","message":"${error.message}"}`);
  }
}
const events = lines.flatMap((text) => text.split('\n')).filter((l) => l.trim() !== '').map((l) => {
  try { return JSON.parse(l); } catch { return { type: '__parse_error__', raw: l.slice(0, 80) }; }
});
const counts = new Map();
for (const ev of events) {
  const key = ev.type ?? '?';
  counts.set(key, (counts.get(key) ?? 0) + 1);
}
console.log(`frames=${starts.length} events=${events.length}`);
for (const [type, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${type}`);

// Tool calls: name + args (trimmed), and tool results (first 200 chars).
const brief = (value, n = 220) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? '' : text.length > n ? `${text.slice(0, n)}…` : text;
};
console.log('\n--- tool calls / results / turn ends');
let shown = 0;
for (const ev of events) {
  const type = String(ev.type ?? '');
  if (!/tool|turn\/end|agent\/error|ask|question|interrupt/i.test(type)) continue;
  if (shown++ >= limit) { console.log('  …'); break; }
  const name = ev.call?.name ?? ev.name ?? ev.tool ?? '';
  const args = ev.call?.arguments ?? ev.call?.input ?? ev.arguments ?? ev.input ?? ev.args;
  const result = ev.result?.content ?? ev.result?.output ?? ev.result ?? ev.output ?? ev.content;
  const extra = name !== '' ? ` name=${name}` : '';
  const a = args !== undefined ? ` args=${brief(args)}` : '';
  const r = result !== undefined ? ` result=${brief(result)}` : '';
  const reason = ev.reason !== undefined ? ` reason=${brief(ev.reason, 300)}` : '';
  console.log(`  ${type}${extra}${a}${r}${reason}`);
}
writeFileSync(`${file}.digest.jsonl`, events.map((e) => JSON.stringify(e)).join('\n'));
console.log(`\nfull digest: ${file}.digest.jsonl`);
