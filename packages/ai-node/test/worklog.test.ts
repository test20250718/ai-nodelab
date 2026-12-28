import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { WORKLOG_PROMPT_LIMIT, WORKLOG_SUMMARY_LIMIT, makeWorklogTool, renderWorklog } from '../src/host/worklog.ts';
import type { WorkEntry } from '../src/shared/run-types.ts';

const entry = (over: Partial<WorkEntry> = {}): WorkEntry => ({ at: 1, by: 'n5', byTitle: '执行', kind: 'test', summary: 'cargo test — 42 passed', ...over });

describe('worklog tool (S8-2)', () => {
  test('registers on a ctx with tools.register; returns null without one (the tool is simply not offered)', () => {
    let registered: { name: string; execute(args: unknown): Promise<unknown> } | undefined;
    const ctx = { tools: { register: (def: unknown) => { registered = def as typeof registered; return () => undefined; } } } as unknown as Parameters<typeof makeWorklogTool>[0];
    const got: WorkEntry[] = [];
    const off = makeWorklogTool(ctx, { nodeId: 'n5', nodeTitle: '执行', onEntry: (e) => got.push(e) });
    assert.ok(off !== null && typeof off === 'function');
    assert.equal(registered?.name, 'worklog');
    return (registered as unknown as { execute(args: unknown): Promise<{ ok: true }> }).execute({ kind: 'test', summary: 'cargo test — 42 passed', detail: '  full output  ' }).then((result) => {
      assert.deepEqual(result, { ok: true, count: 1 });
      const rendered = (registered as unknown as { output: { render(args: unknown, value: unknown): unknown[] } }).output.render({}, result);
      assert.match(JSON.stringify(rendered), /structured_output/, 'the tool result reminds the model to submit');
      assert.equal(got.length, 1);
      assert.equal(got[0]!.by, 'n5');
      assert.equal(got[0]!.byTitle, '执行');
      assert.equal(got[0]!.detail, 'full output', 'detail is trimmed');
    }).then(() => {
      // Malformed args are an argument error the model can retry; nothing is recorded.
      const bad = (registered as unknown as { execute(args: unknown): Promise<unknown> });
      assert.throws(() => bad.execute({ kind: 'nope', summary: 'x' }), /kind must be one of/);
      assert.throws(() => bad.execute({ kind: 'test' }), /summary is required/);
      assert.equal(got.length, 1, 'nothing appended for malformed calls');
      // Long summaries are truncated with an ellipsis.
      return bad.execute({ kind: 'note', summary: 'x'.repeat(WORKLOG_SUMMARY_LIMIT + 50) }).then(() => {
        assert.equal(Array.from(got[1]!.summary).length, WORKLOG_SUMMARY_LIMIT + 1, 'limit + the ellipsis');
      });
    }).then(() => {
      assert.equal(makeWorklogTool({} as unknown as Parameters<typeof makeWorklogTool>[0], { nodeId: 'n5', nodeTitle: '执行', onEntry: () => undefined }), null);
    });
  });

  test('renderWorklog: rules only for an empty log; newest entries listed with kind and author; capped', () => {
    const empty = renderWorklog([]);
    assert.match(empty, /工作记录/);
    assert.match(empty, /不要重做/);
    assert.match(empty, /worklog/);
    assert.match(empty, /structured_output 之前/, 'log before submitting — tools are blocked after');
    assert.ok(!empty.includes('\n- '), 'no list when empty');
    const many = Array.from({ length: WORKLOG_PROMPT_LIMIT + 5 }, (_, i) => entry({ summary: `s${i}` }));
    const text = renderWorklog(many);
    assert.match(text, /更早的 5 条略/);
    assert.ok(!text.includes('s0\n') && !text.includes('s0：'), 'the oldest entries are the ones skipped');
    assert.match(text, /s44/, 'the newest is present');
    assert.match(text, /- \[test\] 执行：s44/, 'kind and author in the line');
    const detailKept = entry({ detail: 'LOTS OF OUTPUT' });
    assert.ok(!renderWorklog([detailKept]).includes('LOTS OF OUTPUT'), 'detail never enters the prompt');
    assert.equal(renderWorklog(undefined).length, empty.length, 'undefined log == empty log');
  });
});
