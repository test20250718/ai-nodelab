// Print the conversation of a DSH session digest (.digest.jsonl from session-digest.mjs):
// assistant text, tool calls (name + args), tool results (trimmed), inbox splices, turn ends.
//   node tools/session-show.mjs <digest.jsonl> [maxChars=500]
import { readFileSync } from 'node:fs';

const [, , file, maxArg] = process.argv;
const max = Number(maxArg ?? 500);
const brief = (value, n = max) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? '' : text.length > n ? `${text.slice(0, n)}…` : text;
};
const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === 'string' ? b : (b.text ?? JSON.stringify(b)))).join('\n');
  return JSON.stringify(content);
};
for (const ev of events) {
  const type = String(ev.type ?? '');
  if (type === 'assistant/message') console.log(`\n[assistant] ${brief(textOf(ev.content ?? ev.message?.content ?? ev.text), 700)}`);
  else if (type === 'tool/call') console.log(`  → tool ${ev.name ?? ev.call?.name ?? ev.toolName ?? ''} ${brief(ev.arguments ?? ev.input ?? ev.args ?? ev.call?.arguments ?? ev, 400)}`);
  else if (type === 'tool/result') console.log(`  ← result ${brief(ev.content ?? ev.output ?? ev.result ?? ev, 300)}`);
  else if (type === 'agent/inbox/spliced') console.log(`  [inbox spliced] ${brief(ev, 500)}`);
  else if (type === 'user/message') console.log(`\n[user] ${brief(textOf(ev.content ?? ev.message?.content), 300)}`);
  else if (type === 'turn/end' || type === 'turn/start') console.log(`\n== ${type} ${brief(ev.reason ?? '', 200)}`);
  else if (type === 'step/end') console.log(`  (step end ${brief(ev.reason ?? ev.stopReason ?? '', 120)})`);
}
console.log(`\n--- keys of a tool/call: ${events.find((e) => e.type === 'tool/call') ? Object.keys(events.find((e) => e.type === 'tool/call')).join(',') : 'none'}`);
