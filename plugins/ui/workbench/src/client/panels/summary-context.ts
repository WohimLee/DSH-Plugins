import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '../workspace/commands.js';

export interface CreatedChatRow { id: SessionId; title: string; available: boolean }

/** Creation evidence is independent of cwd and never makes an ordinary chat a subagent. */
export function summaryCreatedChats(state: SessionListState, parent: SessionId,
  archived: readonly string[], createdIds: readonly string[]): CreatedChatRow[] {
  const listed = new Set(state.ids);
  const hidden = new Set(archived);
  const ids = new Set<SessionId>();
  for (const id of state.ids) if (state.byId[id]?.parentId === parent) ids.add(id);
  for (const id of createdIds) ids.add(id as SessionId);
  return [...ids].flatMap(id => {
    const chat = state.byId[id];
    if (id === parent || hidden.has(id) || chat?.origin === 'subagent') return [];
    // Only a completed Host catalog can establish absence. Retained fallbacks do not own membership.
    if (!listed.has(id) && state.phase === 'ready') return [];
    return [{ id, title: chat?.displayTitle ?? id, available: listed.has(id) && !!chat }];
  });
}
