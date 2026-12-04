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
  state = acknowledgeNotification(state, 'a', 108);
  check(state, []);
  assert.equal(reconcileNotifications(state, [facts('a', 108, -1, true)]).unread.length, 0, 'late native signal cannot relight a previously acknowledged reply');
  state = reconcileNotifications(state, [facts('a', 123, -1)]);
  check(hydrate(state), ['a']);
});

test('Goal completion has its own once-only pending mark even when a blue dot is already present', () => {
  let state = reconcileNotifications(readTree({ unread: ['a'] }), [facts('a', 10, -1)]);
  state = reconcileNotifications(state, [facts('a', 20, 21)]);
  check(hydrate(state), ['a'], ['a']);
  state = acknowledgeNotification(state, 'a', 21);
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

test('a first reply committed during observation is unread regardless of signal order', () => {
  const since = 1000;
  const reconcile = (state, observation) => reconcileNotifications(state, [observation], 'other', since, { observedSince: since });
  for (const order of [
    [facts('first', 143, -1, false, 1100), facts('first', 143, -1, true, 1100)],
    [{ id: 'first', nativeUnread: true }, facts('first', 143, -1, true, 1100)],
    [facts('first', 143, -1, undefined, 1100)],
  ]) {
    let state = order.reduce(reconcile, readTree({}));
    check(state, ['first']);
    state = acknowledgeNotification(state, 'first');
    check(reconcile(hydrate(state), facts('first', 143, -1, true, 1100)), []);
  }
});

test('a native transition alone cannot turn a baseline history or failed run into a new reply', () => {
  const reconcile = (state, observation) => reconcileNotifications(state, [observation], 'other', 1000, { observedSince: 1000 });
  let state = reconcile(readTree({}), facts('old', 143, -1, false, 500));
  state = reconcile(state, facts('old', 143, -1, true, 500));
  check(state, []);
  check(reconcile(readTree({}), facts('old', 143, -1, true, 500)), []);
  check(reconcile(readTree({}), facts('failed', -1, -1, true)), []);
});

test('an explicit read or a known foreground interval suppresses a delayed first reply', () => {
  const evidence = { observedSince: 1000, wasVisible: (id, at) => id === 'foreground' && at >= 1050 && at < 1200 };
  let state = acknowledgeNotification(readTree({}), 'read-before-frame', 1200);
  state = reconcileNotifications(hydrate(state), [facts('read-before-frame', 14, -1, true, 1100),
    facts('foreground', 29, -1, true, 1150)], 'other', 1200, evidence);
  check(state, []);
  check(reconcileNotifications(state, [facts('read-before-frame', 33, -1, true, 1250)], 'other', 1200, evidence), ['read-before-frame']);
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
