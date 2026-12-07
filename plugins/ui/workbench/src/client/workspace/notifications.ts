import type { TreeState } from './tree.js';
import type { WorkbenchNotifications } from '../../notification-types.js';

export interface NotificationCursor {
  reply?: number;
  goal?: number;
  goalPending?: true;
  replyPending?: true;
  unreadOrigin?: 'automatic' | 'manual';
  renderedReply?: number;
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
    if (validWatermark(cursor.renderedReply) && cursor.renderedReply >= 0) next.renderedReply = cursor.renderedReply;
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

const coversReply = (cursor: NotificationCursor | undefined, seq: number) =>
  cursor?.replyPending === true && (cursor.reply ?? Infinity) <= seq;
const coversGoal = (cursor: NotificationCursor | undefined, seq: number) =>
  cursor?.goalPending === true && (cursor.goal ?? Infinity) <= seq;

export function pendingAtRenderedReply(state: TreeState, id: string, seq: number): boolean {
  const cursor = state.notificationCursors?.[id];
  return coversReply(cursor, seq) || coversGoal(cursor, seq);
}

/** Consume only automatically raised notices actually covered by a rendered reply. */
export function acknowledgeRenderedReply(state: TreeState, id: string, seq: number): TreeState {
  const cursor = state.notificationCursors?.[id];
  const replyCovered = coversReply(cursor, seq);
  const goalCovered = coversGoal(cursor, seq);
  const renderedReply = Math.max(cursor?.renderedReply ?? -1, seq);
  if (!replyCovered && !goalCovered && renderedReply === cursor?.renderedReply) return state;
  const goalPending = goalCovered ? undefined : cursor?.goalPending;
  const replyPending = replyCovered ? undefined : cursor?.replyPending;
  const clearBlue = (replyCovered || goalCovered) && cursor?.unreadOrigin === 'automatic' && !goalPending && !replyPending;
  return { ...state,
    unread: clearBlue ? state.unread?.filter(entry => entry !== id) : state.unread,
    notificationCursors: { ...state.notificationCursors, [id]: {
      ...cursor, renderedReply, goalPending, replyPending, unreadOrigin: clearBlue ? undefined : cursor?.unreadOrigin,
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
    // Selection does not mean the reader saw the update: they can be up in
    // history. Only explicit read or a painted tail can cover it.
    const unseen = (seq: number, at: number) => seq > (previous?.renderedReply ?? -1) && at > (previous?.readAt ?? -1);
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
    // A pre-upgrade blue dot has no reliable source, even when its Goal bit
    // is known. Never erase that blue dot just because an automatic cue joins.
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
