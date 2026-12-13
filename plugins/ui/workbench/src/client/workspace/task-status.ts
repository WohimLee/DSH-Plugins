import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client';
import type { SessionId } from './commands.js';

/** Activity propagates along actual subagent edges, not ordinary created chats. */
export function runningTaskSessions(sessions: SessionListState, statuses: SessionStatusSnapshot): ReadonlySet<SessionId> {
  const parents = new Map<SessionId, SessionId>();
  const running = new Set<SessionId>();
  for (const session of Object.values(sessions.byId)) {
    if (session.origin === 'subagent' && session.parentId) parents.set(session.id, session.parentId);
  }
  for (const id of sessions.ids) {
    if (statuses.get(id)?.running ?? sessions.byId[id]?.running) running.add(id);
  }
  for (const [id, status] of statuses) if (status.running) running.add(id);
  // Set iteration visits newly added parents, so nested agents propagate too.
  for (const id of running) {
    const parent = parents.get(id);
    if (parent) running.add(parent);
  }
  return running;
}

export function taskGoal(sessions: SessionListState, id: SessionId): SessionListState['projectionsBySession'][SessionId]['values']['goal'] {
  const projection = sessions.projectionsBySession[id];
  if (projection?.state === 'migration-required' || projection?.state === 'error') return undefined;
  const current = projection?.values.goal;
  return current === undefined ? sessions.byId[id]?.projectionValues?.goal : current;
}

export type GoalMark = 'paused' | 'blocked' | 'complete';

export function goalMark(goal: ReturnType<typeof taskGoal>, completionUnread = false): GoalMark | undefined {
  const phase = goal?.goal.phase;
  return phase === 'paused' || phase === 'blocked' || (phase === 'complete' && completionUnread) ? phase : undefined;
}
