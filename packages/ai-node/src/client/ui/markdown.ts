/**
 * markdown.ts — the parsing half of the plugin's tiny markdown renderer (S8-3). Pure functions,
 * no React, so the Node test runner can import it (the Client gets `react` from the browser module
 * table, never from node_modules — AGENTS.md). markdown.tsx maps these tokens to elements.
 *
 * Supported: paragraphs, ATX headings, bullet and ordered lists (one level), fenced code, inline
 * `code`, **bold**, *italic**, bare http(s) URLs. Raw HTML is never parsed — it stays text.
 */

export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'hr' };

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'link'; href: string };

const FENCE = /^(\s{0,3})(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d+[.)]\s+(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
// Emphasis must open at a non-space and close at a non-space (CommonMark): a lone `*` or a
// `2 * 3` never starts emphasis. A bold run needs both delimiters on the same line.
const INLINE = /(`[^`\n]+`)|(\*\*(?=\S)[^*\n]*?\S\*\*)|(\*(?=\S)[^*\n]*?\S\*)|(https?:\/\/[^\s<>()"'\]]+)/g;

/** Split source into blocks. Fenced code is the only multi-line construct. */
export function parseBlocks(source: string): Block[] {
  const lines = (source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const lang = (fence[3] ?? '').trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i] as string)) { body.push(lines[i] as string); i += 1; }
      i += 1; // the closing fence (or past the end for an unclosed one)
      // An unclosed fence swallows the trailing blank line the final "\n" produced; drop it.
      blocks.push({ kind: 'code', lang, text: body.join('\n').replace(/\n$/, '') });
      continue;
    }
    if (line.trim() === '') { i += 1; continue; }
    if (RULE.test(line)) { blocks.push({ kind: 'hr' }); i += 1; continue; }
    const heading = HEADING.exec(line);
    if (heading !== null) { blocks.push({ kind: 'h', level: heading[1]!.length, text: heading[2] ?? '' }); i += 1; continue; }
    if (BULLET.test(line) || ORDERED.test(line)) {
      const re = BULLET.test(line) ? BULLET : ORDERED;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i] as string)) { items.push((re.exec(lines[i] as string) ?? [])[1] ?? ''); i += 1; }
      blocks.push({ kind: re === BULLET ? 'ul' : 'ol', items });
      continue;
    }
    // Paragraph: consecutive non-blank lines that start no other block; joined with a soft break.
    const para: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] as string;
      if (next.trim() === '' || FENCE.test(next) || HEADING.test(next) || BULLET.test(next) || ORDERED.test(next) || RULE.test(next)) break;
      para.push(next);
      i += 1;
    }    blocks.push({ kind: 'p', text: para.join('\n') });
  }
  return blocks;
}

/** Tokenize one inline run. Unmatched markers stay literal text. */
export function parseInline(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE.lastIndex = 0;
  while ((m = INLINE.exec(text)) !== null) {
    const start = m.index;
    if (start > last) out.push({ kind: 'text', text: text.slice(last, start) });
    const token = m[0];
    if (m[1] !== undefined) out.push({ kind: 'code', text: token.slice(1, -1) });
    else if (m[2] !== undefined) out.push({ kind: 'strong', text: token.slice(2, -2) });
    else if (m[3] !== undefined) out.push({ kind: 'em', text: token.slice(1, -1) });
    else out.push({ kind: 'link', href: token });
    last = start + token.length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** How a newline inside a paragraph renders: a space (CommonMark) or a line break (chat style). */
export type SoftBreaks = 'space' | 'br';

/**
 * The lines of a paragraph with the break that precedes each: a hard break is forced by two
 * trailing spaces on the previous line (CommonMark), or by `mode === 'br'` for every newline —
 * model-written questions ("D1 …\nD2 …\nD3 …") are chat-style text, not hard-wrapped prose
 * (user feedback 2026-12-29: the items ran together on one line).
 */
export function paragraphLines(text: string, mode: SoftBreaks = 'space'): { text: string; br: boolean }[] {
  const parts = text.split('\n');
  return parts.map((part, index) => ({ text: part, br: index > 0 && (mode === 'br' || / {2}$/.test(parts[index - 1] as string)) }));
}

/**
 * Readability fallback for model-written questions that ignore the "one item per line" rule
 * (seen 2026-12-29: a 716-char question on ONE line, items glued together with ①②③): put a line
 * break before every circled digit that is not already at the start of a line. Only the
 * unambiguous enumerators are touched; everything else is the model's text.
 */
export function breakEnumerations(text: string): string {
  return (text ?? '').replace(/([^\n])(?=[\u2460-\u2473])/g, '$1\n');
}

/** Plain-text form of a markdown source (what a screen reader or a 2-line preview shows). */
export function markdownToText(source: string): string {
  return parseBlocks(source)
    .flatMap((b) => (b.kind === 'p' || b.kind === 'h' ? [b.text] : b.kind === 'ul' || b.kind === 'ol' ? b.items : b.kind === 'code' ? [b.text] : ['']))
    .map((line) => parseInline(line).map((t) => t.kind === 'link' ? t.href : t.text).join(''))
    .join('\n');
}
