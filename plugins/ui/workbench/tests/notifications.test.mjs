import assert from 'node:assert/strict';
import test from 'node:test';
import { readTree } from '../lib/client/workspace/tree.js';
import { acknowledgeNotification, acknowledgeForegroundNotification, reconcileNotifications, markNotificationUnread } from '../lib/client/workspace/notifications.js';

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
  state = acknowledgeForegroundNotification(state, 'b', 38, false);
  state = reconcileNotifications(hydrate(state), [facts('a', 108, -1), facts('b', 38, -1)]);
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
  state = markNotificationUnread(state, 'a');
  check(reconcileNotifications(hydrate(state), [facts('a', 20, 21)]), ['a']);
  state = reconcileNotifications(state, [facts('a', 35, 21)]);
  check(state, ['a']);
  state = reconcileNotifications(state, [facts('a', 35, 55)]);
  check(state, ['a'], ['a']);
  check(reconcileNotifications(acknowledgeNotification(state, 'a'), [facts('a', 35, 55)]), []);
});

test('an active conversation can acknowledge replies while preserving a manual dot in the same activation', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', 4, -1)]);
  state = reconcileNotifications(state, [facts('a', 18, 17)]);
  check(state, ['a'], ['a']);
  state = acknowledgeForegroundNotification(state, 'a', 18, false);
  check(state, []);
  state = markNotificationUnread(state, 'a');
  state = reconcileNotifications(hydrate(state), [facts('a', 27, 17)]);
  check(acknowledgeForegroundNotification(state, 'a', 27, false), ['a']);
  check(acknowledgeForegroundNotification(state, 'a', 27, true), []);
});

test('a first reply committed during observation is unread regardless of signal order', () => {
  const since = 1000;
  const reconcile = (state, observation) => reconcileNotifications(state, [observation], since);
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
  const reconcile = (state, observation) => reconcileNotifications(state, [observation], 1000);
  let state = reconcile(readTree({}), facts('old', 143, -1, false, 500));
  state = reconcile(state, facts('old', 143, -1, true, 500));
  check(state, []);
  check(reconcile(readTree({}), facts('old', 143, -1, true, 500)), []);
  check(reconcile(readTree({}), facts('failed', -1, -1, true)), []);
});

test('an explicit read or an observed foreground cursor suppresses a delayed first reply', () => {
  let state = acknowledgeNotification(readTree({}), 'read-before-frame', 1200);
  state = acknowledgeForegroundNotification(state, 'foreground', 29, false);
  state = reconcileNotifications(hydrate(state), [facts('read-before-frame', 14, -1, true, 1100),
    facts('foreground', 29, -1, true, 1150)], 1000);
  check(state, []);
  check(reconcileNotifications(state, [facts('read-before-frame', 33, -1, true, 1250)], 1000), ['read-before-frame']);
});

test('delayed events for a hidden conversation survive state restoration until foreground confirmation', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', 7, -1)]);
  state = reconcileNotifications(state, [facts('a', 22, 24, false, 1100, 1200)]);
  check(state, ['a'], ['a']);
  state = reconcileNotifications(hydrate(state), [facts('a', 22, 24, false, 1100, 1200)]);
  check(state, ['a'], ['a']);
  // Both causes stay pending until this session is confirmed.
  state = reconcileNotifications(state, [facts('a', 40, 42, false, 1440, 1450)]);
  check(acknowledgeForegroundNotification(state, 'a', 40, false), []);
  check(acknowledgeNotification(state, 'a'), []);
});


test('acknowledging the loaded history covers delayed events below that position', () => {
  let state = acknowledgeForegroundNotification(readTree({}), 'a', 100, false);
  state = reconcileNotifications(hydrate(state), [facts('a', 90, -1)], 0);
  check(state, []);
  state = reconcileNotifications(state, [facts('a', 100, -1)]);
  check(state, []);
  state = reconcileNotifications(state, [facts('a', 110, -1)]);
  check(state, ['a']);
  check(acknowledgeForegroundNotification(state, 'a', 100, false), []);
});

test('foreground confirmation covers the observed Goal independently of the latest reply', () => {
  const baseline = reconcileNotifications(readTree({}), [facts('a', 10, 11)]);
  const pending = reconcileNotifications(baseline, [facts('a', 30, 33)]);
  check(acknowledgeForegroundNotification(pending, 'a', 30, false), []);
  const manual = markNotificationUnread(pending, 'a');
  check(acknowledgeForegroundNotification(manual, 'a', 30, false), ['a']);

  const legacy = readTree({ unread: ['a'], notificationCursors: { a: { reply: 7, goal: 6, goalPending: true, renderedReply: 4 } } });
  assert.equal(legacy.notificationCursors.a.readThrough, 4);
  check(acknowledgeForegroundNotification(legacy, 'a', 4, false), []);
});

test('a newer loaded turn covers the previous automatic dot before its own projection arrives', () => {
  let state = reconcileNotifications(readTree({}), [facts('a', -1, -1)]);
  state = reconcileNotifications(state, [facts('a', 90, -1)]);
  check(state, ['a']);
  state = acknowledgeForegroundNotification(state, 'a', 100, false);
  check(state, []);
  check(reconcileNotifications(hydrate(state), [facts('a', 100, -1)]), []);
});


test('a later Goal stays unread when it arrives after foreground confirmation', () => {
  const baseline = reconcileNotifications(readTree({}), [facts('a', 80, -1)]);
  let state = hydrate(acknowledgeForegroundNotification(baseline, 'a', 100, false));
  state = reconcileNotifications(state, [facts('a', 90, -1)]);
  check(reconcileNotifications(state, [facts('a', 100, 95)]), []);
  check(reconcileNotifications(state, [facts('a', 100, 101)]), ['a'], ['a']);
  check(acknowledgeForegroundNotification(reconcileNotifications(baseline, [facts('a', 100, 95)]), 'a', 100, false), []);
  const empty = reconcileNotifications(readTree({}), [facts('a', -1, -1)]);
  const goalFirst = reconcileNotifications(empty, [facts('a', -1, 95)]);
  check(goalFirst, ['a'], ['a']);
  check(reconcileNotifications(acknowledgeForegroundNotification(goalFirst, 'a', 100, false), [facts('a', 100, 95)]), []);
  const both = reconcileNotifications(baseline, [facts('a', 120, 95)]);
  check(both, ['a'], ['a']);
  const confirmed = acknowledgeForegroundNotification(both, 'a', 100, false);
  check(confirmed, []);
  check(reconcileNotifications(confirmed, [facts('a', 121, 95)]), ['a']);
});

test('explicit menu intents remain idempotent if automatic unread changes while the menu is open', () => {
  const baseline = reconcileNotifications(readTree({}), [facts('a', -1, -1)]);
  const notification = reconcileNotifications(baseline, [facts('a', 10, -1)]);
  const rendered = acknowledgeForegroundNotification(notification, 'a', 10, false);
  check(acknowledgeNotification(rendered, 'a', 12), []);
  const manual = markNotificationUnread(notification, 'a');
  check(acknowledgeForegroundNotification(manual, 'a', 10, false), ['a']);
  assert.equal(markNotificationUnread(manual, 'a'), manual);
});
