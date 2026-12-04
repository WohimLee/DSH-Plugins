import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import SessionStore, { SessionLogOffset } from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import { notificationProjection as projection } from '../lib/notification-projection.js';

const key = 'workbenchNotifications';
const none = { reply: -1, replyAt: -1, goal: -1, goalAt: -1 };
const completed = { kind: 'completed' };
const text = (value) => ({ type: 'text', text: value });
const image = { type: 'image', attachment: {
  attachmentId: '0'.repeat(64), mediaType: 'image/png', bytes: 123, width: 16, height: 16,
} };
const tool = { type: 'tool-call', id: 'fixture-call', name: 'fixture', arguments: '{}' };
const assistant = (turn, step, content, extras = {}) => ({
  turn, step, message: {
    id: `assistant-${turn}-${step}`, role: 'assistant', content,
    source: { kind: 'model', provider: 'fixture', model: 'fixture' },
  }, stream: [], ...extras,
});
const goalChange = (operation, phase, revision = 1) => ({
  kind: 'goal/change', version: 1, operation, roundsStarted: 0, createdAt: 1, updatedAt: revision,
  goal: { id: 'fixture-goal', revision, objective: 'Private objective', phase, maxGoalRounds: 4 },
});
const view = projection.wire.view;
const append = { surfaceOp: 'append' };

function fold(inherited = 0) {
  let state = projection.init(undefined, inherited);
  let seq = 0;
  return {
    get state() { return state; },
    get summary() { return view(state); },
    event(type, data, extra) {
      state = projection.apply(state, { type, seq, time: 0, data, ...extra });
      return seq++;
    },
  };
}

function start(f, turn = 1, step = 1) {
  f.event('turn/start', { turn });
  f.event('step/start', { turn, step });
}

function finish(f, turn = 1, reason = completed, step = 1) {
  f.event('step/end', { turn, step });
  return f.event('turn/end', { turn, reason });
}

test('reply advances at the durable successful turn end, not at start or assistant settlement', () => {
  const f = fold();
  const initial = f.summary;
  assert.deepEqual(initial, none);
  const before = f.state;
  f.event('assistant/message', assistant(7, 1, [text('Out of turn')]), append);
  assert.strictEqual(f.state, before);
  start(f);
  f.event('assistant/message', assistant(1, 1, [text(' visible answer ')]), append);
  assert.strictEqual(f.summary, initial);
  f.event('turn/end', { turn: 7, reason: completed });
  assert.strictEqual(f.summary, initial);
  const reply = finish(f);
  assert.deepEqual(f.summary, { ...none, reply, replyAt: 0 });
  const notified = f.summary;
  f.event('turn/end', { turn: 1, reason: completed });
  assert.strictEqual(f.summary, notified);
  start(f, 2);
  f.event('assistant/message', assistant(2, 1, [image]), append);
  assert.deepEqual(f.summary, notified);
  const second = finish(f, 2);
  assert.deepEqual(f.summary, { ...none, reply: second, replyAt: 0 });
});

test('inherited completed replies and Goals do not notify the fork', () => {
  const f = fold(6);
  start(f);
  f.event('assistant/message', assistant(1, 1, [text('Inherited reply')]), append);
  finish(f);
  f.event('goal/change', goalChange('complete', 'complete'));
  assert.deepEqual(f.summary, none);
  start(f, 2);
  f.event('assistant/message', assistant(2, 1, [text('First reply in the fork')]), append);
  const reply = finish(f, 2);
  assert.deepEqual(f.summary, { ...none, reply, replyAt: 0 });
});

test('only a final-step visible answer counts; tools, thinking, attempts, and rewrites do not', () => {
  const candidates = [
    { content: [] },
    { content: [text('\n  \t'), { type: 'reasoning', text: 'Thoughts' }] },
    { content: [tool] },
    { content: [text('Tool preamble'), tool] },
    { content: [{ type: 'image' }] },
    { content: [text('Visible only as an interruption')], extras: { interrupted: true } },
    { content: [text('Surface rewrite')], op: { surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } } },
  ];
  for (const { content, extras, op = append } of candidates) {
    const f = fold();
    const initial = f.summary;
    start(f);
    f.event('assistant/message', assistant(1, 1, content, extras), op);
    finish(f);
    assert.strictEqual(f.summary, initial, JSON.stringify(content));
  }

  const f = fold();
  start(f);
  f.event('assistant/message', assistant(1, 1, [text('Not the final step')]), append);
  f.event('step/end', { turn: 1, step: 1 });
  f.event('step/start', { turn: 1, step: 2 });
  f.event('assistant/message', assistant(1, 1, [text('Stale step')]), append);
  f.event('assistant/message', assistant(2, 2, [text('Another turn')]), append);
  f.event('assistant/attempt', { turn: 1, step: 2, stream: [[0, { type: 'text-delta', text: 'Failed attempt' }]] });
  f.event('tool/result', { turn: 1, step: 2, message: { role: 'tool', content: [image, text('Tool output')] } }, append);
  finish(f, 1, completed, 2);
  assert.deepEqual(f.summary, none);
});

test('cancelled, failed, blocked, truncated and synthetic turn ends cannot replace an earlier reply', () => {
  const f = fold();
  start(f);
  f.event('assistant/message', assistant(1, 1, [text('Reply')]), append);
  finish(f);
  const previous = f.summary;
  const reasons = [
    { kind: 'aborted', reason: { kind: 'user' } }, { kind: 'error', error: { code: 'UNKNOWN', message: 'fixture' } },
    { kind: 'blocked' }, { kind: 'max-tokens' }, { kind: 'interrupted' }, { kind: 'forked' },
  ];
  for (const [index, reason] of reasons.entries()) {
    const turn = index + 2;
    start(f, turn);
    f.event('assistant/message', assistant(turn, 1, [text('Not a completed reply')]), append);
    finish(f, turn, reason);
    assert.strictEqual(f.summary, previous, reason.kind);
  }
});

test('goal advances only at a durable complete mutation and does not regress on clear or later edits', () => {
  const f = fold();
  const initial = f.state;
  f.event('goal/changed', goalChange('complete', 'complete'));
  f.event('goal/change', goalChange('complete', 'active'));
  f.event('goal/change', { ...goalChange('complete', 'complete'), version: 2 });
  f.event('goal/change', goalChange('edit', 'complete'));
  assert.strictEqual(f.state, initial);
  f.event('goal/change', goalChange('create', 'active'));
  const goal = f.event('goal/change', goalChange('complete', 'complete', 2));
  assert.deepEqual(f.summary, { ...none, goal, goalAt: 0 });
  const notified = f.state;
  f.event('goal/change', goalChange('pause', 'paused', 3));
  f.event('goal/change', { kind: 'goal/change', version: 1, operation: 'clear', clearedAt: 4,
    cleared: { id: 'fixture-goal', revision: 4 } });
  assert.strictEqual(f.state, notified);
  assert.strictEqual(projection.apply(f.state, {
    type: 'goal/change', seq: goal - 1, data: goalChange('complete', 'complete', 5),
  }), notified);
  const later = f.event('goal/change', { ...goalChange('complete', 'complete', 2), goal: {
    ...goalChange('complete', 'complete', 2).goal, id: 'another-goal',
  } });
  assert.deepEqual(f.summary, { ...none, goal: later, goalAt: 0 });
});

test('rc.5 registry registers lazily, restores checkpoints, and unloads with the plugin fiber', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  const session = ctx.sessions.create('notification-fixture');
  session.append('turn/start', { turn: 1 });
  let initializations = 0;
  const plugin = ctx.plugin({
    inject: ['sessionProjections'],
    async apply(child) {
      await child.sessionProjections.register({ ...projection, init() {
        initializations++;
        return projection.init();
      } });
    },
  });
  await plugin;
  const registry = ctx.sessionProjections;
  assert.equal(initializations, 0, 'registration did not materialize an already-open session');
  assert.ok(registry.summaryKeys().has(key));
  const changes = [];
  registry.onEventChanged((source, values, seq) => {
    if (source === session) changes.push({ values, seq });
  });
  assert.deepEqual(registry.snapshot(session, registry.summaryKeys()).values, { [key]: none });
  const { seq: bootstrap } = session.append('step/start', { turn: 1, step: 1 });
  // A snapshot does not seed rc.5's live-drive reference cache. The first observed
  // state transition announces the current wire value, even though it did not advance.
  assert.deepEqual(changes.splice(0), [{ seq: bootstrap, values: [{ key, val: none }] }]);
  session.append('assistant/message', assistant(1, 1, [text('Private reply')]), append);
  session.append('step/end', { turn: 1, step: 1 });
  session.append('goal/change', goalChange('create', 'active'));
  assert.deepEqual(changes, []);

  const checkpoint = JSON.parse(JSON.stringify(registry.checkpoint(session)));
  assert.deepEqual(registry.viewCheckpoint({}, registry.summaryKeys()), {});
  assert.deepEqual(registry.viewCheckpoint(checkpoint, registry.summaryKeys()), { [key]: none });
  const { seq: goal, time: goalAt } = session.append('goal/change', goalChange('complete', 'complete', 2));
  const { seq: reply, time: replyAt } = session.append('turn/end', { turn: 1, reason: completed });
  assert.deepEqual(changes, [
    { seq: goal, values: [{ key, val: { ...none, goal, goalAt } }] },
    { seq: reply, values: [{ key, val: { reply, replyAt, goal, goalAt } }] },
  ]);
  const events = session.snapshotEvents();
  const base = registry.restoreFloor(checkpoint);
  const restore = (rows, offset) => registry.restore(rows, events.slice(offset), offset, session.header, session.inheritedEventCount);
  assert.deepEqual(restore(checkpoint, base), restore({}, SessionLogOffset(0)));
  assert.deepEqual(restore(checkpoint, base).snapshot.values, { [key]: { reply, replyAt, goal, goalAt } });
  assert.doesNotMatch(JSON.stringify(restore(checkpoint, base)), /Private reply|Private objective/);

  await plugin.dispose();
  assert.ok(!registry.summaryKeys().has(key));
  assert.deepEqual(registry.snapshot(session).values, {});
  assert.deepEqual(registry.viewCheckpoint(checkpoint), {});
  session.append('goal/change', goalChange('complete', 'complete', 3));
  assert.equal(changes.length, 2, 'disposed registration stopped observing events');
});
