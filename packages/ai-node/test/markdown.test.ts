import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { breakEnumerations, markdownToText, paragraphLines, parseBlocks, parseInline } from '../src/client/ui/markdown.ts';

describe('markdown blocks (S8-3)', () => {
  test('paragraphs, headings, lists, fenced code and rules', () => {
    const src = ['# 标题一', '', '第一段', '第二行同段', '', '- 甲', '- 乙', '', '1. 一', '2) 二', '', '```rust', 'fn main() {}', '```', '', '---', '', '尾段'].join('\n');
    const blocks = parseBlocks(src);
    assert.deepEqual(blocks.map((b) => b.kind), ['h', 'p', 'ul', 'ol', 'code', 'hr', 'p']);
    assert.deepEqual(blocks[0], { kind: 'h', level: 1, text: '标题一' });
    assert.deepEqual(blocks[1], { kind: 'p', text: '第一段\n第二行同段' }, 'soft break joins the lines');
    assert.deepEqual((blocks[2] as { items: string[] }).items, ['甲', '乙']);
    assert.deepEqual((blocks[3] as { items: string[] }).items, ['一', '二'], '1. and 2) both count as ordered');
    assert.deepEqual(blocks[4], { kind: 'code', lang: 'rust', text: 'fn main() {}' });
    assert.deepEqual(blocks[5], { kind: 'hr' });
  });

  test('an unclosed fence runs to the end; tildes fence too; a list interrupted by a blank line ends; a list stops at a paragraph', () => {
    assert.deepEqual(parseBlocks('```\nabc'), [{ kind: 'code', lang: '', text: 'abc' }]);
    assert.deepEqual(parseBlocks('~~~txt\nx\n~~~\nafter'), [{ kind: 'code', lang: 'txt', text: 'x' }, { kind: 'p', text: 'after' }]);
    assert.equal(parseBlocks('- a\n\n- b').length, 2, 'two separate bullet lists');
    assert.deepEqual(parseBlocks('- a\nthen text'), [{ kind: 'ul', items: ['a'] }, { kind: 'p', text: 'then text' }]);
    assert.deepEqual(parseBlocks(''), []);
    assert.deepEqual(parseBlocks('\n\n\n'), []);
    assert.deepEqual(parseBlocks('inside a fence: \n```\n- not a list\n# not a heading\n'), [{ kind: 'p', text: 'inside a fence: ' }, { kind: 'code', lang: '', text: '- not a list\n# not a heading' }]);
  });
});

describe('paragraph line breaks (S8-3 feedback 2026-12-29)', () => {
  test("space mode: a newline is a space unless the previous line ends with two spaces; br mode: every newline breaks", () => {
    assert.deepEqual(paragraphLines('D1 范围：A\nD2 base：A\nD3 through：A', 'space').map((l) => l.br), [false, false, false], 'CommonMark joins the items (the bug the user saw)');
    assert.deepEqual(paragraphLines('D1 范围：A\nD2 base：A\nD3 through：A', 'br').map((l) => l.br), [false, true, true], 'chat style: one item per line');
    assert.deepEqual(paragraphLines('a  \nb', 'space').map((l) => l.br), [false, true], 'two trailing spaces are a hard break in both modes');
    assert.deepEqual(paragraphLines('single', 'br'), [{ text: 'single', br: false }]);
  });
});

describe('breakEnumerations (S8-3 feedback 2026-12-29: items glued together with ①②③)', () => {
  test('a line break goes before every circled digit that is not already at the start of a line', () => {
    const q = '请确认需求口径（5 项）：①「零件里的 command」= 其余 9 条，对吗？②范围选哪个：A（推荐）本卡做 8 条；B 只做 5 条。③是否连带改 cc-doc？';
    assert.equal(breakEnumerations(q), '请确认需求口径（5 项）：\n①「零件里的 command」= 其余 9 条，对吗？\n②范围选哪个：A（推荐）本卡做 8 条；B 只做 5 条。\n③是否连带改 cc-doc？');
    assert.equal(breakEnumerations('①已在行首\n②也在行首'), '①已在行首\n②也在行首', 'nothing inserted at a line start');
    assert.equal(breakEnumerations('没有圈号的一句话。'), '没有圈号的一句话。');
    assert.equal(breakEnumerations(''), '');
  });
});

describe('markdown inline (S8-3)', () => {
  test('code, bold, italic and URLs tokenize; text between is preserved verbatim', () => {
    assert.deepEqual(parseInline('a `x<y` **b** *c* https://e.com/p?q'), [
      { kind: 'text', text: 'a ' },
      { kind: 'code', text: 'x<y' },
      { kind: 'text', text: ' ' },
      { kind: 'strong', text: 'b' },
      { kind: 'text', text: ' ' },
      { kind: 'em', text: 'c' },
      { kind: 'text', text: ' ' },
      { kind: 'link', href: 'https://e.com/p?q' },
    ]);
    assert.deepEqual(parseInline('`<img src=x onerror=1>`'), [{ kind: 'code', text: '<img src=x onerror=1>' }], 'raw HTML is a text token, never parsed');
  });

  test('unbalanced markers and non-http schemes stay text', () => {
    assert.deepEqual(parseInline('2 * 3 = 6 and **broken'), [{ kind: 'text', text: '2 * 3 = 6 and **broken' }], 'no stray emphasis from a lone asterisk');
    assert.deepEqual(parseInline('javascript:alert(1) ftp://x'), [{ kind: 'text', text: 'javascript:alert(1) ftp://x' }], 'only http(s) becomes a link');
    assert.deepEqual(parseInline(''), []);
  });

  test('markdownToText flattens for previews and aria', () => {
    assert.equal(markdownToText('# T\n\n- **a**\n- `b`\n\n```\ncode\n```'), 'T\na\nb\ncode');
    assert.equal(markdownToText('x [not a link] y'), 'x [not a link] y');
  });
});
