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

  test('the output requirement names the block and never mentions structured_output', () => {
    assert.match(OUTPUT_REQUIREMENT, /<<<ESCALATE/);
    assert.match(OUTPUT_REQUIREMENT, /ESCALATE>>>/);
    assert.ok(!OUTPUT_REQUIREMENT.includes('structured_output'), 'the tool no longer exists');
    assert.match(OUTPUT_REQUIREMENT, /最终回复/);
  });

  test('parseDecisionText reads a DECISION block; missing/malformed → undefined', () => {
    const mk = (obj: unknown): string => [DECISION_OPEN, JSON.stringify(obj), DECISION_CLOSE].join('\n');
    assert.deepEqual(parseDecisionText(mk({ action: 'give_up', reason: '需要人拍板' })), { action: 'give_up', reason: '需要人拍板' });
    assert.deepEqual(parseDecisionText('思考…\n' + mk({ action: 'guide', guidance: '先看 config.rs:183' })), { action: 'guide', guidance: '先看 config.rs:183' });
    assert.deepEqual(parseDecisionText(mk({ action: 'reassign', model: 'glm-5.4', task: '只做 A1' })), { action: 'reassign', model: 'glm-5.4', task: '只做 A1' });
    assert.equal(parseDecisionText('我决定直接放行。'), undefined, 'no block → undefined (runner gives up)');
    assert.equal(parseDecisionText([DECISION_OPEN, 'not json', DECISION_CLOSE].join('\n')), undefined);
    assert.equal(parseDecisionText(mk({ action: 'guide' })), undefined, 'guide without guidance is unusable');
  });
});
