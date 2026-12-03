import assert from 'node:assert/strict';
import test from 'node:test';
import { readTree } from '../lib/client/workspace/tree.js';
import { acknowledgeNotification, reconcileNotifications, toggleNotificationUnread } from '../lib/client/workspace/notifications.js';

const facts = (id, reply, goal, nativeUnread, replyAt = reply, goalAt = goal) => ({ id, watermarks: { reply, replyAt, goal, goalAt }, nativeUnread });
const hydrate = state => readTree(JSON.parse(JSON.stringify(state)));

const check = (state, unread, pending = []) => {
  assert.deepEqual((state.unread ?? []).toSorted(), unread.toSorted());
  assert.deepEqual(Object.entries(state.notificationCursors ?? {}).filter(([, value]) => value.goalPending).map(([id]) => id).toSorted(), pending.toSorted());
};

test('upgrading accepts legacy unread and establishes historic projections without fresh alerts', () => {
  const old = readTree({ unread: ['legacy'] });
  const result = reconcileNotifications(old, [facts('earlier-goal', 300, 310), facts('legacy', 40, 30), facts('new', -1, -1)]);
  check(result, ['legacy']);
  assert.equal(result.notificationCursors['earlier-goal'].goal, 310);
  assert.equal(reconcileNotifications(result, [facts('earlier-goal', 100, 80)]), result, 'a stale snapshot cannot roll back a durable watermark');
});

test('a background series survives a missed whole run and reopening, and marking read only acknowledges observed events', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', 5, -1), facts('b', -1, -1)]);
  state = reconcileNotifications(hydrate(state), [facts('a', 108, -1), facts('b', 38, -1)], 'b');
  check(state, ['a']);
  state = acknowledgeNotification(state, 'a');
  check(state, []);
  assert.equal(reconcileNotifications(state, [facts('a', 108, -1, true)]).unread.length, 0, 'late native signal cannot relight a previously acknowledged reply');
  state = reconcileNotifications(state, [facts('a', 123, -1)]);
  check(hydrate(state), ['a']);
});

test('Goal completion has its own once-only pending mark even when a blue dot is already present', () => {
  let state = reconcileNotifications(readTree({ unread: ['a'] }), [facts('a', 10, -1)]);
  state = reconcileNotifications(state, [facts('a', 20, 21)]);
  check(hydrate(state), ['a'], ['a']);
  state = acknowledgeNotification(state, 'a');
  check(state, []);
  state = toggleNotificationUnread(state, 'a');
  check(reconcileNotifications(hydrate(state), [facts('a', 20, 21)]), ['a']);
  state = reconcileNotifications(state, [facts('a', 35, 21)]);
  check(state, ['a']);
  state = reconcileNotifications(state, [facts('a', 35, 55)]);
  check(state, ['a'], ['a']);
  check(reconcileNotifications(acknowledgeNotification(state, 'a'), [facts('a', 35, 55)], 'a'), []);
});

test('new activity in a visible conversation does not alert, and a manual unread survives ordinary snapshots', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', 4, -1)], 'a');
  state = reconcileNotifications(state, [facts('a', 18, 19)], 'a');
  check(state, []);
  state = toggleNotificationUnread(state, 'a');
  check(reconcileNotifications(state, [facts('a', 18, 19)], 'a'), ['a']);
});

test('late native notification initializes once without replaying a previous acknowledgement', () => {
  const missing = { id: 'a', nativeUnread: true };
  const noEvidence = reconcileNotifications(readTree({}), [missing]);
  check(noEvidence, []);
  const state = reconcileNotifications(noEvidence, [facts('a', 29, -1, true)]);
  check(state, ['a']);
  check(reconcileNotifications(hydrate(acknowledgeNotification(state, 'a')), [missing]), []);
  check(reconcileNotifications(readTree({}), [facts('a', -1, -1, true)]), []);
  check(reconcileNotifications(readTree({}), [facts('a', 29, -1, true)]), ['a']);
});


test('delayed frames from a hidden conversation survive returning Home and passive restore', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', 7, -1)]);
  state = reconcileNotifications(state, [facts('a', 22, 24, false, 1100, 1200)], 'a', 1300);
  check(state, ['a'], ['a']);
  state = reconcileNotifications(hydrate(state), [facts('a', 22, 24, false, 1100, 1200)], 'a', 1400);
  check(state, ['a'], ['a']);
  // New Goal completes in a visible interval; it cannot borrow the previous
  // Goal's unacknowledged green icon. Ordinary unread remains until opened.
  state = reconcileNotifications(state, [facts('a', 40, 42, false, 1440, 1450)], 'a', 1400);
  check(state, ['a']);
  check(acknowledgeNotification(state, 'a'), []);
});
