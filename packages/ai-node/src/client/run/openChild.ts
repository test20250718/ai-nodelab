/**
 * openChild — open a node's child session in the right sidebar (docs/01 §4.3, D2; docs/03 U4b/F40).
 *
 * The address is the one `dsh-client-ui-subagent` registers its sidebar chat tab under
 * (`sidebar-chat/index.tsx subagentChatAddress`):
 *   dsh-resource://subagentchat/session/<child>?parent=<parent>&mode=<mode>
 * A local spawn child is `continuable` (F40). Pure address building lives here so it is testable;
 * `openChildConversation` is the side-effecting call.
 */

/** `ctx.sidebarRight` slice (dsh-client-ui-sidebar-right/src/client/service.ts:380). */
export interface SidebarRightLike {
  openResource(address: string, options?: { preferNewPane?: boolean; kind?: string }): void;
}

export type ChildMode = 'continuable' | 'one-shot' | 'external' | 'unknown';

/** Mode recorded in the session-list catalog for a child session, if the projection has it. */
export function catalogMode(catalog: readonly { id: string; mode?: string }[] | undefined, childSessionId: string): ChildMode | undefined {
  const entry = catalog?.find((item) => item.id === childSessionId);
  const mode = entry?.mode;
  return mode === 'continuable' || mode === 'one-shot' || mode === 'external' || mode === 'unknown' ? mode : undefined;
}

/** Canonical sidebar address of a child conversation (same encoding as `subagentChatAddress`). */
export function childChatAddress(parentSessionId: string, childSessionId: string, mode: ChildMode = 'continuable'): string {
  const query = new URLSearchParams({ parent: parentSessionId, mode });
  return `dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}?${query}`;
}

/**
 * Open the child's conversation in the right sidebar of the orchestrating session. Returns false
 * (and throws nothing) when the sidebar service is absent or the session is gone — the caller
 * shows a notice. The graph view stays where it is.
 */
export function openChildConversation(sidebar: SidebarRightLike | undefined, parentSessionId: string, childSessionId: string, mode: ChildMode = 'continuable'): boolean {
  if (sidebar === undefined || childSessionId === '' || parentSessionId === '') return false;
  try {
    // Like the subagent header's "open aside": a separate pane when the column has room, else the
    // active pane (host behaviour). Already-open copies are revealed, never duplicated.
    sidebar.openResource(childChatAddress(parentSessionId, childSessionId, mode), { preferNewPane: true, kind: 'subagentchat' });
    return true;
  } catch (error) {
    console.warn('[ai-node] could not open the child conversation', error);
    return false;
  }
}
