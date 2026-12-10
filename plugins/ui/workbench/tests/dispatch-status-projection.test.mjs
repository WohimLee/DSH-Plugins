import assert from 'node:assert/strict';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import SessionStore from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import {
  dispatchStatusHistoryLimit, dispatchStatusKey, dispatchStatusProjection as projection,
} from '../lib/dispatch-status-projection.js';

const relay = (id, source = 'session-bridge') => ({
  id, role: 'user', content: [{ type: 'text', text: 'Synthetic dispatch' }],
  source: { kind: source, form: 'relay', sessionId: 'source' },
});
const splice = (inserted, { start = 0, removedCount = 0, target = 'next-turn', outcome } = {}) => ({
  type: 'agent/inbox/spliced', data: { target, start, inserted,
    ...(removedCount > 0 ? { removedCount } : {}), ...(outcome ? { outcome } : {}) },
});
const start = turn => ({ type: 'turn/start', data: { turn } });
const input = (message, surfaceOp = 'append') => ({ type: 'user/message', data: message, surfaceOp });
const end = (turn, kind) => ({ type: 'turn/end', data: { turn, reason: { kind } } });

function fold(inheritedEventCount = 0) {
  let state = projection.init({ id: 'target' }, inheritedEventCount);
  let seq = 0;
  return {
    get state() { return state; },
    get view() { return projection.wire.view(state); },
    event(event) {
      const previous = JSON.stringify(state);
      const oldState = state;
      const frame = { ...event, seq, time: seq++ };
      state = projection.apply(state, frame);
      assert.equal(JSON.stringify(oldState), previous, 'projection inputs are immutable');
      return frame;
    },
    status(id) { return projection.wire.view(state).statuses[dispatchStatusKey(id)]; },
  };
}

test('specific inbox claims bind to their turns and later ordinary work cannot change an old result', () => {
  const f = fold();
  const human = relay('unrelated', 'user');
  const a = relay('a');
  const b = relay('b');
  f.event(splice([human, a, b]));
  assert.equal(f.status('unrelated'), undefined);
  assert.equal(f.status('a'), 'dispatched');
  assert.equal(f.status('b'), 'dispatched');
  f.event(start(1));
  f.event(splice([], { removedCount: 1 }));
  f.event(input(human));
  f.event(end(1, 'completed'));
  assert.equal(f.status('a'), 'dispatched');
  f.event(start(2));
  f.event(splice([], { removedCount: 1 }));
  assert.equal(f.status('a'), 'running');
  assert.equal(f.status('b'), 'dispatched');
  f.event(input(a));
  f.event(end(2, 'completed'));
  f.event(start(3));
  f.event(splice([], { removedCount: 1 }));
  f.event(end(3, 'blocked'));
  assert.equal(f.status('a'), 'completed');
  assert.equal(f.status('b'), 'failed', 'a pre-step block still belongs to the claimed message');
  f.event(start(4));
  assert.equal(f.status('a'), 'completed');
  assert.equal(f.status('b'), 'failed');
});

test('only results from the same durable inbox identity settle a dispatch', () => {
  for (const [reason, expected] of [
    ['error', 'failed'], ['blocked', 'failed'], ['max-tokens', 'failed'], ['interrupted', 'failed'],
    ['aborted', 'cancelled'], ['forked', 'unknown'], ['completed', 'unknown'],
  ]) {
    const f = fold();
    const a = relay('a');
    f.event(splice([a], { target: 'next-step' }));
    f.event(start(1));
    f.event(splice([], { removedCount: 1, target: 'next-step' }));
    f.event(input(relay('different-id')));
    f.event(end(2, 'completed'));
    assert.equal(f.status('a'), 'running');
    f.event(end(1, reason));
    assert.equal(f.status('a'), expected);
  }
});

test('discard before startup is cancelled, while moving the same message between inboxes keeps it actionable', () => {
  const f = fold();
  const a = relay('__proto__');
  const b = relay('constructor');
  f.event(splice([a, b]));
  f.event(splice([], { removedCount: 1, outcome: 'canceled' }));
  assert.equal(f.status(a.id), 'cancelled');
  f.event(splice([], { removedCount: 1, outcome: 'canceled' }));
  f.event(splice([b], { target: 'next-step' }));
  assert.equal(f.status(b.id), 'dispatched');
  f.event(start(1));
  f.event(splice([], { removedCount: 1, target: 'next-step' }));
  const checkpoint = projection.stateSchema.parse(JSON.parse(JSON.stringify(f.state)));
  const event = f.event(input(b));
  assert.deepEqual(projection.apply(checkpoint, event), f.state);
  f.event(end(1, 'completed'));
  assert.equal(f.status(a.id), 'cancelled');
  assert.equal(f.status(b.id), 'completed');
});

test('inherited inbox coordinates remain usable but inherited dispatches are invisible', () => {
  const f = fold(2);
  const inherited = relay('old');
  const own = relay('fresh');
  f.event(splice([inherited]));
  f.event(start(1));
  f.event(end(1, 'forked'));
  f.event(splice([own], { start: 1 }));
  f.event(start(2));
  f.event(splice([], { removedCount: 2 }));
  f.event(input(inherited));
  f.event(input(own));
  f.event(end(2, 'completed'));
  assert.equal(f.status(inherited.id), undefined);
  assert.equal(f.status(own.id), 'completed');
});

test('the retained history is bounded without converting an absent receipt into success', () => {
  const f = fold();
  for (let index = 0; index <= dispatchStatusHistoryLimit; index++) {
    f.event(splice([relay(`id-${index}`)]));
    f.event(splice([], { removedCount: 1, outcome: 'canceled' }));
  }
  assert.equal(f.status('id-0'), undefined);
  assert.equal(f.view.truncated, true);
  assert.equal(Object.keys(f.view.statuses).length, dispatchStatusHistoryLimit);
  assert.equal(f.status(`id-${dispatchStatusHistoryLimit}`), 'cancelled');
  assert.ok(projection.stateSchema.safeParse(f.state).success);
});

test('only the final readable reply of a completed dispatch contributes a history cursor', () => {
  const f = fold();
  const startStep = (turn, step) => f.event({ type: 'step/start', data: { turn, step } });
  const answer = (turn, step, content) => f.event({
    type: 'assistant/message', surfaceOp: 'append', data: { turn, step, message: { content } },
  });
  const text = value => ({ type: 'text', text: value });
  const a = relay('a');
  f.event(splice([a]));
  f.event(start(1));
  f.event(splice([], { removedCount: 1 }));
  startStep(1, 1);
  f.event(input(a));
  answer(1, 1, [text('Checking.'), { type: 'tool-call' }]);
  startStep(1, 2);
  const reply = answer(1, 2, [text('Actual result.')]);
  assert.deepEqual(f.view.replySeqs, {});
  f.event(end(1, 'completed'));
  assert.deepEqual(f.view.replySeqs, { [dispatchStatusKey('a')]: reply.seq });

  const b = relay('b');
  f.event(splice([b]));
  f.event(start(2));
  f.event(splice([], { removedCount: 1 }));
  startStep(2, 1);
  f.event(input(b));
  answer(2, 1, [text('Failed attempt.')]);
  f.event(end(2, 'error'));
  f.event(start(3));
  startStep(3, 1);
  answer(3, 1, [text('Later unrelated answer.')]);
  f.event(end(3, 'completed'));
  assert.deepEqual(f.view.replySeqs, { [dispatchStatusKey('a')]: reply.seq });
  assert.doesNotMatch(JSON.stringify(f.view), /Actual result|Failed attempt|Later unrelated/);
});

test('the rc.5 registry emits exact target changes for shared control and releases them on unload', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  const target = ctx.sessions.create('dispatch-status-target');
  const registration = ctx.plugin({ inject: ['sessionProjections'], async apply(child) {
    await child.sessionProjections.register(projection);
  } });
  await registration;
  const registry = ctx.sessionProjections;
  const { key } = projection;
  const id = dispatchStatusKey('receipt');
  const changes = [];
  registry.onEventChanged((session, values) => {
    if (session !== target) return;
    const phase = values.find(change => change.key === key)?.val.statuses[id];
    if (phase) changes.push(phase);
  });

  const message = relay('receipt');
  target.append('agent/inbox/spliced', splice([message]).data);
  target.append('turn/start', { turn: 1 });
  target.append('agent/inbox/spliced', splice([], { removedCount: 1 }).data);
  target.append('step/start', { turn: 1, step: 1 });
  target.append('user/message', message, { surfaceOp: 'append' });
  target.append('step/end', { turn: 1, step: 1 });
  target.append('turn/end', end(1, 'completed').data);
  assert.deepEqual(changes, ['dispatched', 'running', 'completed']);
  assert.equal(registry.snapshot(target).values[key].statuses[id], 'completed');
  assert.equal(registry.summaryKeys().has(key), false);
  await registration.dispose();
  assert.equal(registry.snapshot(target).values[key], undefined);
});
