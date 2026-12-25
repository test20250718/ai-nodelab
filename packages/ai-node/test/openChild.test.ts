import assert from 'node:assert/strict';
import { test } from 'node:test';

import { catalogMode, childChatAddress, openChildConversation, type SidebarRightLike } from '../src/client/run/openChild.ts';

test('childChatAddress matches the subagent sidebar tab address (parent + mode in the query, child id encoded)', () => {
  assert.equal(
    childChatAddress('session-root', 'session-child', 'continuable'),
    'dsh-resource://subagentchat/session/session-child?parent=session-root&mode=continuable',
  );
  assert.equal(childChatAddress('r', 'c').includes('mode=continuable'), true, 'continuable is the default for local spawn children (F40)');
  assert.equal(childChatAddress('r', 'a/b c'), 'dsh-resource://subagentchat/session/a%2Fb%20c?parent=r&mode=continuable', 'the child id is URI-encoded like subagentChatAddress');
});

test('catalogMode reads the mode off the session-list catalog and ignores unknown shapes', () => {
  const catalog = [{ id: 'a', mode: 'continuable' }, { id: 'b', mode: 'one-shot' }, { id: 'c', mode: 'weird' }];
  assert.equal(catalogMode(catalog, 'a'), 'continuable');
  assert.equal(catalogMode(catalog, 'b'), 'one-shot');
  assert.equal(catalogMode(catalog, 'c'), undefined, 'an unrecognised mode falls back to the default');
  assert.equal(catalogMode(catalog, 'zzz'), undefined);
  assert.equal(catalogMode(undefined, 'a'), undefined);
});

test('openChildConversation opens the address in the sidebar with the subagent chat kind; absent sidebar or ids → false', () => {
  const opened: { address: string; options: unknown }[] = [];
  const sidebar: SidebarRightLike = {
    openResource: (address, options) => {
      opened.push({ address, options });
    },
  };
  assert.equal(openChildConversation(sidebar, 'session-root', 'session-child'), true);
  assert.deepEqual(opened, [{
    address: 'dsh-resource://subagentchat/session/session-child?parent=session-root&mode=continuable',
    options: { preferNewPane: true, kind: 'subagentchat' },
  }]);
  assert.equal(openChildConversation(undefined, 'session-root', 'session-child'), false);
  assert.equal(openChildConversation(sidebar, '', 'session-child'), false);
  assert.equal(openChildConversation(sidebar, 'session-root', ''), false);
  assert.equal(opened.length, 1, 'nothing opened for the refused calls');
  // A throwing sidebar (session gone) is reported, not propagated.
  const broken: SidebarRightLike = { openResource: () => { throw new Error('no session on screen'); } };
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    assert.equal(openChildConversation(broken, 'session-root', 'session-child'), false);
  } finally {
    console.warn = warn;
  }
});
