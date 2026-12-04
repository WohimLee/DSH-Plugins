import type { TreeState } from './tree.js';
import type { WorkbenchNotifications } from '../../notification-types.js';

export interface NotificationCursor {
  reply?: number;
  goal?: number;
  goalPending?: true;
  readAt?: number;
}
export interface NotificationObservation {
  id: string;
  watermarks?: WorkbenchNotifications;
}

export function validWatermark(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= -1;
}

export function readNotificationCursors(value: unknown): Record<string, NotificationCursor> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([id, cursor]) => {
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) return [];
    const next: NotificationCursor = {};
    if (validWatermark(cursor.reply)) next.reply = cursor.reply;
    if (validWatermark(cursor.goal)) next.goal = cursor.goal;
    if (cursor.goalPending === true && next.goal !== undefined && next.goal >= 0) next.goalPending = true;
    if (validWatermark(cursor.readAt) && cursor.readAt >= 0) next.readAt = cursor.readAt;
    return Object.keys(next).length ? [[id, next]] : [];
  }));
}

export function acknowledgeNotification(state: TreeState, id: string, at = Date.now()): TreeState {
  const cursors = state.notificationCursors;
  const cursor = cursors?.[id];
  const unread = state.unread;
  const readAt = Math.max(cursor?.readAt ?? -1, at);
  if (cursor?.readAt === readAt && !cursor.goalPending && !unread?.includes(id)) return state;
  const { goalPending: _discard, ...seen } = cursor ?? {};
  return { ...state,
    ...(unread?.includes(id) ? { unread: unread.filter(value => value !== id) } : {}),
    notificationCursors: { ...cursors, [id]: { ...seen, readAt } },
  };
}

export function toggleNotificationUnread(state: TreeState, id: string): TreeState {
  return state.unread?.includes(id) ? acknowledgeNotification(state, id) : { ...state, unread: [...(state.unread ?? []), id] };
}

interface NotificationTiming {
  observedSince: number;
  wasVisible?(id: string, at: number): boolean;
}

export function reconcileNotifications(state: TreeState, observations: Iterable<NotificationObservation>,
  visibleSession?: string, visibleSince?: number, timing?: NotificationTiming): TreeState {
  const unread = new Set(state.unread);
  let nextCursors: Record<string, NotificationCursor> | undefined;
  let unreadChanged = false;
  for (const { id, watermarks } of observations) {
    if (!watermarks) continue;
    const previous = state.notificationCursors?.[id];
    const reply = Math.max(watermarks.reply, previous?.reply ?? -1);
    const goal = Math.max(watermarks.goal, previous?.goal ?? -1);
    // The unsequenced native running edge may arrive separately, be absent,
    // or refer to a failed run. A first successful commit made during this
    // observer's lifetime is itself evidence; older first values are baselines.
    const firstReply = previous?.reply === undefined && reply >= 0
      && timing !== undefined && watermarks.replyAt >= timing.observedSince;
    const newReply = firstReply || (previous?.reply !== undefined && reply > previous.reply);
    const newGoal = previous?.goal !== undefined && goal > previous.goal;
    const shouldNotify = (at: number) => at > (previous?.readAt ?? -1)
      && !timing?.wasVisible?.(id, at)
      && (id !== visibleSession || (visibleSince !== undefined && at < visibleSince));
    const newUnreadGoal = newGoal && shouldNotify(watermarks.goalAt);
    if ((newUnreadGoal || (newReply && shouldNotify(watermarks.replyAt))) && !unread.has(id)) {
      unread.add(id);
      unreadChanged = true;
    }
    const goalPending = newGoal ? newUnreadGoal || undefined : previous?.goalPending;
    if (reply !== previous?.reply || goal !== previous?.goal || goalPending !== previous?.goalPending) {
      nextCursors ??= { ...state.notificationCursors };
      nextCursors[id] = { ...previous, reply, goal, goalPending };
    }
  }
  if (!nextCursors && !unreadChanged) return state;
  return { ...state,
    ...(unreadChanged ? { unread: [...unread] } : {}),
    ...(nextCursors ? { notificationCursors: nextCursors } : {}),
  };
}
