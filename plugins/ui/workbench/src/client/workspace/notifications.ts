import type { TreeState } from './tree.js';
import type { WorkbenchNotifications } from '../../notification-types.js';

export interface NotificationCursor {
  reply?: number;
  goal?: number;
  goalPending?: true;
  nativeSeen?: true;
}
export interface NotificationObservation {
  id: string;
  watermarks?: WorkbenchNotifications;
  nativeUnread?: boolean;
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
    if (cursor.nativeSeen === true) next.nativeSeen = true;
    return Object.keys(next).length ? [[id, next]] : [];
  }));
}

export function acknowledgeNotification(state: TreeState, id: string): TreeState {
  const cursors = state.notificationCursors;
  const cursor = cursors?.[id];
  const unread = state.unread;
  if (!cursor?.goalPending && !unread?.includes(id)) return state;
  const { goalPending: _discard, ...seen } = cursor ?? {};
  return { ...state,
    unread: unread?.filter(value => value !== id),
    ...(cursor?.goalPending ? { notificationCursors: { ...cursors, [id]: seen } } : {}),
  };
}

export function toggleNotificationUnread(state: TreeState, id: string): TreeState {
  return state.unread?.includes(id) ? acknowledgeNotification(state, id) : { ...state, unread: [...(state.unread ?? []), id] };
}

export function reconcileNotifications(state: TreeState, observations: Iterable<NotificationObservation>,
  visibleSession?: string, visibleSince?: number): TreeState {
  const unread = new Set(state.unread);
  let nextCursors: Record<string, NotificationCursor> | undefined;
  let unreadChanged = false;
  for (const { id, watermarks, nativeUnread } of observations) {
    const previous = state.notificationCursors?.[id];
    const reply = watermarks ? Math.max(watermarks.reply, previous?.reply ?? -1) : previous?.reply;
    const goal = watermarks ? Math.max(watermarks.goal, previous?.goal ?? -1) : previous?.goal;
    const nativeSeen = nativeUnread === undefined || (nativeUnread && watermarks === undefined)
      ? previous?.nativeSeen : nativeUnread ? true : undefined;
    const newReply = reply !== undefined && previous?.reply !== undefined && reply > previous.reply;
    const newGoal = goal !== undefined && previous?.goal !== undefined && goal > previous.goal;
    // Bootstrap a native notice only when the Host can confirm a committed
    // reply. In particular, a running edge without any history is not a reply.
    const nativeBootstrap = nativeUnread && !previous?.nativeSeen
      && previous?.reply === undefined && reply !== undefined && reply >= 0;
    // A commit made behind another panel is still unread even if its frame or
    // delayed recovery snapshot arrives after the user has returned to Home.
    const wasBackground = (at: number | undefined) => id !== visibleSession
      || (visibleSince !== undefined && at !== undefined && at >= 0 && at < visibleSince);
    const newUnreadGoal = newGoal && wasBackground(watermarks?.goalAt);
    if ((newUnreadGoal || ((newReply || nativeBootstrap) && wasBackground(watermarks?.replyAt))) && !unread.has(id)) {
      unread.add(id);
      unreadChanged = true;
    }
    const goalPending = newGoal ? newUnreadGoal || undefined : previous?.goalPending;
    if (reply !== previous?.reply || goal !== previous?.goal || nativeSeen !== previous?.nativeSeen || goalPending !== previous?.goalPending) {
      nextCursors ??= { ...state.notificationCursors };
      const next: NotificationCursor = { reply, goal, nativeSeen, goalPending };
      if (reply === undefined && goal === undefined && !nativeSeen && !goalPending) delete nextCursors[id];
      else nextCursors[id] = next;
    }
  }
  if (!nextCursors && !unreadChanged) return state;
  return { ...state,
    ...(unreadChanged ? { unread: [...unread] } : {}),
    ...(nextCursors ? { notificationCursors: nextCursors } : {}),
  };
}
