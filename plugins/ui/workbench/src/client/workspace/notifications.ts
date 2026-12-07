import type { TreeState } from './tree.js';
import type { WorkbenchNotifications } from '../../notification-types.js';

export interface NotificationCursor {
  reply?: number;
  goal?: number;
  goalPending?: true;
  replyPending?: true;
  unreadOrigin?: 'automatic' | 'manual';
  readThrough?: number;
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
    if (cursor.replyPending === true && next.reply !== undefined && next.reply >= 0) next.replyPending = true;
    if (cursor.unreadOrigin === 'manual' || cursor.unreadOrigin === 'automatic') next.unreadOrigin = cursor.unreadOrigin;
    const readThrough = validWatermark(cursor.readThrough) ? cursor.readThrough : cursor.renderedReply;
    if (validWatermark(readThrough) && readThrough >= 0) next.readThrough = readThrough;
    if (validWatermark(cursor.readAt) && cursor.readAt >= 0) next.readAt = cursor.readAt;
    return Object.keys(next).length ? [[id, next]] : [];
  }));
}

export function acknowledgeNotification(state: TreeState, id: string, at = Date.now()): TreeState {
  const cursors = state.notificationCursors;
  const cursor = cursors?.[id];
  const unread = state.unread;
  const readAt = Math.max(cursor?.readAt ?? -1, at);
  if (cursor?.readAt === readAt && !cursor.goalPending && !cursor.replyPending && !cursor.unreadOrigin && !unread?.includes(id)) return state;
  const { goalPending: _goal, replyPending: _reply, unreadOrigin: _origin, ...seen } = cursor ?? {};
  return { ...state,
    ...(unread?.includes(id) ? { unread: unread.filter(value => value !== id) } : {}),
    notificationCursors: { ...cursors, [id]: { ...seen, readAt } },
  };
}

export function markNotificationUnread(state: TreeState, id: string): TreeState {
  const cursor = state.notificationCursors?.[id];
  const alreadyUnread = state.unread?.includes(id);
  if (alreadyUnread && cursor?.unreadOrigin === 'manual') return state;
  return { ...state, unread: alreadyUnread ? state.unread : [...(state.unread ?? []), id], notificationCursors: {
    ...state.notificationCursors, [id]: { ...cursor, unreadOrigin: 'manual' },
  } };
}

/**
 * Confirm the foreground view and the notification cursors already observed
 * by this client. A later event beyond these positions can still raise a dot.
 */
export function acknowledgeForegroundNotification(state: TreeState, id: string, seq: number, allowManual: boolean): TreeState {
  const cursor = state.notificationCursors?.[id];
  const readThrough = Math.max(cursor?.readThrough ?? -1, cursor?.reply ?? -1, cursor?.goal ?? -1, seq);
  const keepManual = cursor?.unreadOrigin === 'manual' && !allowManual;
  const clearBlue = !keepManual && state.unread?.includes(id);
  if (!clearBlue && !cursor?.replyPending && !cursor?.goalPending && readThrough === (cursor?.readThrough ?? -1)) return state;
  const { replyPending: _reply, goalPending: _goal, unreadOrigin: _origin, ...seen } = cursor ?? {};
  return { ...state,
    ...(clearBlue ? { unread: state.unread?.filter(entry => entry !== id) } : {}),
    notificationCursors: { ...state.notificationCursors, [id]: {
      ...seen, ...(readThrough >= 0 ? { readThrough } : {}), ...(keepManual ? { unreadOrigin: 'manual' } : {}),
    } },
  };
}

export function reconcileNotifications(state: TreeState, observations: Iterable<NotificationObservation>,
  observedSince = Infinity): TreeState {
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
      && watermarks.replyAt >= observedSince;
    const newReply = firstReply || (previous?.reply !== undefined && reply > previous.reply);
    const newGoal = previous?.goal !== undefined && goal > previous.goal;
    const unseen = (seq: number, at: number) => seq > (previous?.readThrough ?? -1) && at > (previous?.readAt ?? -1);
    const newUnreadGoal = newGoal && unseen(goal, watermarks.goalAt);
    const newUnreadReply = newReply && unseen(reply, watermarks.replyAt);
    const newUnread = newUnreadGoal || newUnreadReply;
    const wasUnread = unread.has(id);
    if (newUnread && !wasUnread) {
      unread.add(id);
      unreadChanged = true;
    }
    const goalPending = newGoal ? newUnreadGoal || undefined : previous?.goalPending;
    const replyPending = newUnreadReply ? true : previous?.replyPending;
    // Adding an automatic reminder preserves the original source of an existing dot.
    const unreadOrigin = newUnread ? wasUnread ? previous?.unreadOrigin : 'automatic' : previous?.unreadOrigin;
    if (reply !== previous?.reply || goal !== previous?.goal || goalPending !== previous?.goalPending || replyPending !== previous?.replyPending
      || unreadOrigin !== previous?.unreadOrigin) {
      nextCursors ??= { ...state.notificationCursors };
      nextCursors[id] = { ...previous, reply, goal, goalPending, replyPending, unreadOrigin };
    }
  }
  if (!nextCursors && !unreadChanged) return state;
  return { ...state,
    ...(unreadChanged ? { unread: [...unread] } : {}),
    ...(nextCursors ? { notificationCursors: nextCursors } : {}),
  };
}
