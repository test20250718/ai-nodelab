// List subagent catalog entries recorded in a parent session log: the dsh-subagent catalog is
// appended as durable events; this prints every child id / name / label / mode it knows.
//   node tools/session-catalog.mjs <parent session.v4.jsonl.zstd>
import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

const file = process.argv[2];
const bytes = readFileSync(file);
const starts = [];
for (let i = 0; i <= bytes.length - 4; i++) {
  if (bytes[i] === 0x28 && bytes[i + 1] === 0xb5 && bytes[i + 2] === 0x2f && bytes[i + 3] === 0xfd) starts.push(i);
}
const events = [];
for (let k = 0; k < starts.length; k++) {
  const s = starts[k];
  const e = k + 1 < starts.length ? starts[k + 1] : bytes.length;
  try {
    for (const line of zstdDecompressSync(bytes.subarray(s, e)).toString('utf8').split('\n')) {
      if (line.trim() !== '') events.push(JSON.parse(line));
    }
  } catch { /* frame boundary noise */ }
}
const types = new Map();
for (const ev of events) types.set(ev.type, (types.get(ev.type) ?? 0) + 1);
console.log(`events=${events.length} types: ${[...types].filter(([t]) => /subagent|catalog/i.test(t)).map(([t, n]) => `${t}×${n}`).join(' ') || '(no subagent events)'}`);
for (const ev of events) {
  if (!/subagent|catalog/i.test(String(ev.type))) continue;
  const d = ev.data ?? {};
  const brief = JSON.stringify(d);
  console.log(`#${ev.seq} ${ev.type} ${brief.length > 400 ? brief.slice(0, 400) + '…' : brief}`);
}
