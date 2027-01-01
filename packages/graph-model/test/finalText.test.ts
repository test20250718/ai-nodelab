import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseDecisionText, parseFinalText, ESCALATE_OPEN, ESCALATE_CLOSE, DECISION_OPEN, DECISION_CLOSE, OUTPUT_REQUIREMENT } from '../src/index.ts';

describe('final-text protocol (S8-4: structured_output is gone)', () => {
  test('no block → done with the whole text as the output', () => {
    const r = parseFinalText('# 结论\n\n修复已完成，254 passed。\n');
    assert.equal(r.outcome, 'done');
    assert.equal(r.text, '# 结论\n\n修复已完成，254 passed。');
    assert.equal(r.question, '');
    assert.deepEqual(parseFinalText(''), { outcome: 'done', text: '', reason: '', attempted: '', partial: '', question: '' });
  });

  test('a trailing ESCALATE block → escalate with question/attempted/partial/reason; text before it is kept', () => {
    const text = ['已建分支 feat/x，未改代码。', '', ESCALATE_OPEN, JSON.stringify({ question: '是否补测试用例？A/B', attempted: '复核了 HEAD', partial: '', reason: '@ask 要求先确认' }), ESCALATE_CLOSE].join('\n');
    const r = parseFinalText(text);
    assert.equal(r.outcome, 'escalate');
    assert.equal(r.question, '是否补测试用例？A/B');
    assert.equal(r.attempted, '复核了 HEAD');
    assert.equal(r.reason, '@ask 要求先确认');
    assert.equal(r.text, '已建分支 feat/x，未改代码。', 'the block is stripped from the output');
    assert.equal(r.partial, '已建分支 feat/x，未改代码。', 'partial falls back to the text before the block');
    assert.equal(r.malformed, undefined);
  });

  test('lenient: lowercase, fenced JSON, CRLF, extra blank lines; the LAST block wins', () => {
    const fenced = `前言\n\n\`\`\`\n<<<escalate\n\`\`\`json\n{"question": "Q1"}\n\`\`\`\nescalate>>>\n\`\`\`\n\n<<<ESCALATE\n{"question": "Q2", "reason": "R2"}\nESCALATE>>>\n\n`;
    const r = parseFinalText(fenced.replace(/\n/g, '\r\n'));
    assert.equal(r.outcome, 'escalate');
    assert.equal(r.question, 'Q2', 'the last block wins');
    assert.equal(r.reason, 'R2');
    assert.match(r.text, /前言/, 'text before the last block is kept (including the earlier block)');
  });

  test('a block that is not JSON → escalate with a readable reason and the raw body exposed', () => {
    const r = parseFinalText('done so far\n<<<ESCALATE\nquestion: 是否继续？\nESCALATE>>>');
    assert.equal(r.outcome, 'escalate');
    assert.match(r.reason, /无法解析/);
    assert.equal(r.question, '');
    assert.match(r.malformed ?? '', /是否继续/);
    assert.equal(r.partial, 'done so far');
  });

  test('a block missing question/reason still escalates with a default reason; an empty question means "cannot finish"', () => {
    const r = parseFinalText('<<<ESCALATE\n{"attempted": "x"}\nESCALATE>>>');
    assert.equal(r.outcome, 'escalate');
    assert.equal(r.reason, '子代理未给出原因');
    assert.equal(r.attempted, 'x');
  });

  test('an UNCLOSED block (opener + JSON, no ESCALATE>>> — seen 2026-12-28 20:36) still escalates; mangled closers too', () => {
    const text = '已完成读码。\n\n<<<ESCALATE\n' + JSON.stringify({ question: 'D1=A 还是 B？', attempted: '已同步 main', partial: '', reason: '@ask' });
    const r = parseFinalText(text);
    assert.equal(r.outcome, 'escalate');
    assert.equal(r.question, 'D1=A 还是 B？');
    assert.equal(r.attempted, '已同步 main');
    assert.equal(r.text, '已完成读码。', 'the output ends where the opener starts');
    assert.equal(r.malformed, undefined);
    for (const tail of ['\nESCALATE', '\n>>>', '\n escalate >>>', '\nESCALATE>>>\n', '\n\n']) {
      const v = parseFinalText(text + tail);
      assert.equal(v.outcome, 'escalate', `closer variant ${JSON.stringify(tail)}`);
      assert.equal(v.question, 'D1=A 还是 B？', `fields survive ${JSON.stringify(tail)}`);
    }
    // The closer written BEFORE the JSON, or a fenced body without a closer.
    assert.equal(parseFinalText('x\n<<<ESCALATE>>>\n{"question": "Q1"}').question, 'Q1');
    const fenced = parseFinalText('x\n<<<ESCALATE\n```json\n{"question": "Q2"}\n```');
    assert.equal(fenced.outcome, 'escalate');
    assert.equal(fenced.question, 'Q2');
  });

  test('an opener followed by ordinary prose is ignored — done with the whole text', () => {
    const text = '协议文档：上报块以 <<<ESCALATE 单独一行开头，然后是 JSON。';
    const r = parseFinalText(text);
    assert.equal(r.outcome, 'done');
    assert.equal(r.text, text);
    assert.equal(parseFinalText('写完 <<<ESCALATE 这几个字就结束了').outcome, 'done');
  });

  test('an unclosed block whose body is not JSON still escalates; a readable question is salvaged, an unreadable one is exposed raw', () => {
    const salvaged = parseFinalText('x\n<<<ESCALATE\n{"question": "Q?", ');
    assert.equal(salvaged.outcome, 'escalate');
    assert.equal(salvaged.question, 'Q?', 'the one field that is whole is read on its own (2026-12-31: never lose a question to a broken bracket)');
    assert.equal(salvaged.text, 'x');
    const r = parseFinalText('x\n<<<ESCALATE\n{"question": 42, "attempted": [');
    assert.equal(r.outcome, 'escalate');
    assert.match(r.reason, /无法解析/);
    assert.match(r.malformed ?? '', /"question": 42/, 'nothing string-valued to read → the raw body is exposed');
    assert.equal(r.text, 'x');
  });

  test('lenient JSON (2026-12-31 incident): a bold marker after the brace, real newlines in strings, trailing commas, prose around the object', () => {
    const fields = { question: '1. B14 按「参考」本轮不做？\n2. 内核 ABI 是否扩展？', recommend: '1. 同意。2. 单独立项。', attempted: '逐项核对 22 项', partial: '台账已出', reason: '出现只能参考的项' };
    // The real failure: the model closed the block with `}**`.
    const bold = parseFinalText(`台账…\n<<<ESCALATE\n${JSON.stringify(fields, null, 1)}**\nESCALATE>>>`);
    assert.equal(bold.outcome, 'escalate');
    assert.equal(bold.question, fields.question);
    assert.equal(bold.recommend, fields.recommend, 'the recommendation survives too, so 「按推荐继续」 is offered');
    assert.equal(bold.malformed, undefined);
    // Real line breaks and a tab inside the strings (JSON forbids raw control characters).
    const rawNewlines = parseFinalText(`<<<ESCALATE\n{"question": "${fields.question}",\n "recommend": "${fields.recommend}",\t"reason": "x"}\nESCALATE>>>`);
    assert.equal(rawNewlines.question, fields.question);
    assert.equal(rawNewlines.recommend, fields.recommend);
    // Trailing commas, and the object wrapped in a sentence.
    const sloppy = parseFinalText('<<<ESCALATE\n好的，上报如下：\n{"question": "继续吗？", "recommend": "继续",}\n以上。\nESCALATE>>>');
    assert.equal(sloppy.question, '继续吗？');
    assert.equal(sloppy.recommend, '继续');
    // A DECISION block gets the same leniency.
    assert.deepEqual(parseDecisionText('<<<DECISION\n{"action": "guide", "guidance": "先查 x",}**\nDECISION>>>'), { action: 'guide', guidance: '先查 x' });
    // Nothing readable stays unreadable.
    assert.equal(parseFinalText('<<<ESCALATE\n{"question": 42, "recommend": ["a"]}\nESCALATE>>>').question, '', 'non-string fields are not invented');
  });

  test('the output requirement names the block and never mentions structured_output', () => {
    assert.match(OUTPUT_REQUIREMENT, /<<<ESCALATE/);
    assert.match(OUTPUT_REQUIREMENT, /ESCALATE>>>/);
    assert.ok(!OUTPUT_REQUIREMENT.includes('structured_output'), 'the tool no longer exists');
    assert.match(OUTPUT_REQUIREMENT, /最终回复/);
    assert.match(OUTPUT_REQUIREMENT, /不要用 send_message 把产出/, '2027-01-01: review and delivery nodes cc\'d their reports to the root agent by message');
  });

  test('recommend: the optional answer the human can accept in one click (2026-12-29); blank / non-string / absent → no key', () => {
    const mk = (obj: unknown): string => [ESCALATE_OPEN, JSON.stringify(obj), ESCALATE_CLOSE].join('\n');
    const withRec = parseFinalText(mk({ question: 'A 还是 B？', recommend: '按推荐：选 A，只做 8 条。', reason: '@ask' }));
    assert.equal(withRec.outcome, 'escalate');
    assert.equal(withRec.recommend, '按推荐：选 A，只做 8 条。');
    assert.equal(parseFinalText(mk({ question: 'A 还是 B？', recommend: '   ' })).recommend, undefined, 'blank = none');
    assert.equal(parseFinalText(mk({ question: 'A 还是 B？', recommend: 42 })).recommend, undefined, 'non-string = none');
    assert.equal('recommend' in parseFinalText(mk({ question: 'A 还是 B？' })), false, 'absent stays absent (no empty key)');
    assert.match(OUTPUT_REQUIREMENT, /"recommend"/, 'the JSON template names the field');
    assert.match(OUTPUT_REQUIREMENT, /一键采纳/, 'the rule tells the child why to fill it');
  });

  test('parseDecisionText reads a DECISION block; missing/malformed → undefined', () => {
    const mk = (obj: unknown): string => [DECISION_OPEN, JSON.stringify(obj), DECISION_CLOSE].join('\n');
    assert.deepEqual(parseDecisionText(mk({ action: 'give_up', reason: '需要人拍板' })), { action: 'give_up', reason: '需要人拍板' });
    assert.deepEqual(parseDecisionText('思考…\n' + mk({ action: 'guide', guidance: '先看 config.rs:183' })), { action: 'guide', guidance: '先看 config.rs:183' });
    assert.deepEqual(parseDecisionText(mk({ action: 'reassign', model: 'glm-5.4', task: '只做 A1' })), { action: 'reassign', model: 'glm-5.4', task: '只做 A1' });
    assert.equal(parseDecisionText('我决定直接放行。'), undefined, 'no block → undefined (runner gives up)');
    assert.equal(parseDecisionText([DECISION_OPEN, 'not json', DECISION_CLOSE].join('\n')), undefined);
    assert.equal(parseDecisionText(mk({ action: 'guide' })), undefined, 'guide without guidance is unusable');
    assert.deepEqual(parseDecisionText('思考…\n' + DECISION_OPEN + '\n{"action": "give_up", "reason": "R"}'), { action: 'give_up', reason: 'R' }, 'an unclosed DECISION block still parses');
  });
});
