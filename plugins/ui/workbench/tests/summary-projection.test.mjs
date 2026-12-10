import assert from 'node:assert/strict';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import SessionStore from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import {
  createdChatsProjection as projection, createdChatsLimit, createdCallsLimit, createdResultTextLimit,
} from '../lib/created-chats-projection.js';

const key = 'workbenchCreatedChats';
const none = { ids: [], truncated: false };
const output = (sessionId, extra = {}) => ({ sessionId, named: true, title: 'Synthetic title',
  workspaceAttached: false, sidebarPlacementStored: true, notice: null, ...extra });
const text = value => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) });
const call = (callId, extra = {}) => ({ type: 'tool/call', data: {
  turn: 1, step: 1, callId, name: 'session_bridge_create', arguments: '{}', ...extra,
} });
const result = (callId, value, extra = {}) => ({ type: 'tool/result', data: {
  turn: 1, step: 1, message: { id: `result-${callId}`, role: 'tool', toolCallId: callId,
    source: { kind: 'tool', callId }, content: [text(value)], ...extra },
} });
const view = state => projection.wire.view(state);
function fold(inheritedEventCount = 0, self = 'parent') {
  let state = projection.init({ id: self }, inheritedEventCount);
  let seq = 0;
  const events = [];
  return {
    get state() { return state; },
    get value() { return view(state); },
    get events() { return events; },
    event(event) {
      const owned = { time: seq, ...event, seq: seq++ };
      const before = JSON.stringify(state);
      const previous = state;
      state = projection.apply(state, owned);
      assert.equal(JSON.stringify(previous), before, 'the fold never mutates a checkpoint value');
      events.push(owned);
      return owned;
    },
  };
}

test('creation evidence pairs precise native calls and results, including independent parallel results', () => {
  const f = fold();
  const initial = f.value;
  f.event(call('create-a'));
  f.event(call('create-b'));
  assert.strictEqual(f.value, initial, 'call activity is not creation evidence');
  f.event(result('create-b', output('b')));
  f.event(result('create-a', output('a')));
  assert.deepEqual(f.value, { ids: ['a', 'b'], truncated: false });
  f.event(call('repeat-b'));
  f.event(result('repeat-b', output('b')));
  assert.deepEqual(f.value, { ids: ['b', 'a'], truncated: false }, 'IDs are unique, most recent evidence first');
  f.event(result('create-a', output('forged-duplicate')));
  assert.deepEqual(f.value.ids, ['b', 'a'], 'a settled call cannot be consumed again');
});

test('only actual successful Bridge returns create a link, never user text, another tool, or wrapper text', () => {
  const f = fold();
  f.event({ type: 'user/message', data: { content: [text(output('user-injected'))] } });
  f.event({ type: 'assistant/message', data: { message: { content: [text(output('assistant-injected'))] } } });
  f.event(result('orphan', output('orphan')));
  f.event(call('other', { name: 'session_send' }));
  f.event(result('other', output('wrong-tool')));
  f.event(call('wrapper', { name: 'multi_tool_use.parallel', arguments: JSON.stringify({ tool_uses: [
    { recipient_name: 'functions.session_bridge_create', parameters: { title: 'Not independently committed' } },
  ] }) }));
  f.event(result('wrapper', { results: [{ result: output('nested') }] }));
  for (const [id, value, extra] of [
    ['error', output('error-id'), { isError: true }],
    ['minimal', { sessionId: 'only-a-quoted-id' }, {}],
    ['bad-json', '{', {}],
    ['wrong-shape', { result: output('nested-id') }, {}],
    ['self', output('parent'), {}],
    ['huge', ' '.repeat(createdResultTextLimit + 1), {}],
    ['invalid-id', output('bad\nidentity'), {}],
  ]) {
    f.event(call(id));
    f.event(result(id, value, extra));
  }
  assert.deepEqual(f.value, none);
  assert.equal(Object.keys(f.state.pending).length, 0, 'rejected results release pending correlation state');
});

test('created but unnamed ordinary roots remain discoverable without changing identity or requiring a first turn', () => {
  const f = fold();
  f.event(call('unnamed'));
  f.event(result('unnamed', output('blank-created', { named: false, title: null,
    notice: 'Session created; title not confirmed.' })));
  assert.deepEqual(f.value.ids, ['blank-created']);
  assert.equal('title' in f.value, false);
  assert.equal('cwd' in f.value, false);
  assert.equal('parentId' in f.value, false);
});

test('each accepted dispatch keeps its source turn and retries do not insert a second row', () => {
  const f = fold();
  const dispatch = (callId, target, messageId, turn, accepted = true, handoffTarget = target) => {
    f.event(call(callId, { turn }));
    const settled = result(callId, output(target, { handoff: { sessionId: handoffTarget, messageId, accepted } }));
    f.event({ ...settled, data: { ...settled.data, turn } });
  };
  dispatch('first', 'a', 'dispatch-a', 1);
  dispatch('parallel', 'b', 'dispatch-b', 1);
  dispatch('retry', 'a', 'dispatch-a', 2);
  dispatch('rejected', 'c', 'dispatch-c', 2, false);
  dispatch('wrong-target', 'd', 'dispatch-d', 2, true, 'b');
  dispatch('other', 'e', 'dispatch-e', 2);
  assert.deepEqual(f.value.dispatches, [
    { turn: 1, sessionId: 'a', messageId: 'dispatch-a', title: 'Synthetic title' },
    { turn: 1, sessionId: 'b', messageId: 'dispatch-b', title: 'Synthetic title' },
    { turn: 2, sessionId: 'e', messageId: 'dispatch-e', title: 'Synthetic title' },
  ]);
  assert.deepEqual(projection.stateSchema.parse(JSON.parse(JSON.stringify(f.state))), f.state);
});

test('step and turn boundaries discard unmatched calls and cannot attribute mismatched settlements', () => {
  const f = fold();
  f.event(call('mismatch'));
  f.event({ ...result('mismatch', output('wrong-step')), data: {
    ...result('mismatch', output('wrong-step')).data, step: 2,
  } });
  f.event(call('before-next-step'));
  f.event({ type: 'step/start', data: { turn: 1, step: 2 } });
  f.event(result('before-next-step', output('late-step')));
  f.event(call('before-end'));
  f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  f.event(result('before-end', output('late-turn')));
  assert.deepEqual(f.value, none);
});

test('fork inheritance is never treated as creation by the fork and a checkpoint preserves pending correlation', () => {
  const original = fold();
  original.event(call('old'));
  original.event(result('old', output('original-child')));
  const fork = fold(2, 'fork');
  for (const event of original.events) fork.event(event);
  assert.deepEqual(fork.value, none);
  fork.event(call('new'));
  fork.event(result('new', output('fork-child')));
  assert.deepEqual(fork.value.ids, ['fork-child']);

  const f = fold();
  f.event(call('split'));
  const checkpoint = projection.stateSchema.parse(JSON.parse(JSON.stringify(f.state)));
  const event = f.event(result('split', output('after-checkpoint')));
  assert.deepEqual(projection.apply(checkpoint, event), f.state);
  let replay = projection.init({ id: 'parent' }, 0);
  for (const event of f.events) replay = projection.apply(replay, event);
  assert.deepEqual(replay, f.state, 'full historical replay and checkpoint suffix are equivalent');
});

test('special raw call IDs retain identical correlation across JSON and schema checkpoints', () => {
  for (const id of ['__proto__', 'constructor', 'toString', '', 'call:already-prefixed', '中文-call']) {
    const f = fold();
    f.event(call(id));
    const checkpoint = projection.stateSchema.parse(JSON.parse(JSON.stringify(f.state)));
    const event = f.event(result(id, output('special-child')));
    assert.deepEqual(projection.apply(checkpoint, event), f.state, `checkpoint preserves ${JSON.stringify(id)}`);
    assert.deepEqual(f.value.ids, ['special-child']);
    assert.equal(Object.getPrototypeOf(f.state.pending), Object.prototype);
  }
});

test('retention and pending work are bounded, with explicit loss rather than a false complete list', () => {
  const f = fold();
  for (let index = 0; index < createdChatsLimit + 3; index++) {
    f.event(call(`call-${index}`));
    f.event(result(`call-${index}`, output(`child-${index}`)));
  }
  assert.equal(f.value.ids.length, createdChatsLimit);
  assert.equal(f.value.ids[0], `child-${createdChatsLimit + 2}`);
  assert.equal(f.value.truncated, true);
  assert.ok(projection.stateSchema.safeParse(f.state).success);
  const pending = fold();
  for (let index = 0; index < createdCallsLimit + 2; index++) pending.event(call(`pending-${index}`));
  assert.equal(Object.keys(pending.state.pending).length, createdCallsLimit);
  assert.equal(pending.value.truncated, true);
  pending.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(Object.keys(pending.state.pending).length, 0);
});

test('rc.5 registry exposes exact-session wire changes, excludes summaries and releases the view on unload', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  const session = ctx.sessions.create('created-chats-registry');
  const registration = ctx.plugin({ inject: ['sessionProjections'], async apply(child) {
    await child.sessionProjections.register(projection);
  } });
  await registration;
  const registry = ctx.sessionProjections;
  assert.equal(registry.summaryKeys().has(key), false, 'creation IDs are not repeated in global list summaries');
  assert.deepEqual(registry.snapshot(session).values[key], none);
  const changes = [];
  registry.onChanged((source, changedKey, value) => {
    if (source === session && changedKey === key) changes.push(value);
  });
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  const { seq } = session.append('tool/call', call('registered').data);
  session.append('tool/result', result('registered', output('registered-child')).data,
    { surfaceOp: 'append', sourceEventSeqs: [seq] });
  assert.deepEqual(registry.snapshot(session).values[key], { ids: ['registered-child'], truncated: false });
  assert.ok(changes.some(value => value.ids.includes('registered-child')), 'live committed results update the existing projection feed');
  const checkpoint = registry.checkpoint(session);
  assert.deepEqual(checkpoint[key].val.created, { ids: ['registered-child'], truncated: false });
  await registration.dispose();
  assert.equal(registry.summaryKeys().has(key), false);
  assert.equal(registry.snapshot(session).values[key], undefined, 'unloading removes the wire capability');
});
