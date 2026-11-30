import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryProjection as p } from '../lib/projection.js';

test('private delivery fold preserves identity on unrelated events and first acceptance across removal', () => {
  const initial = p.init();
  assert.equal(p.apply(initial, { type: 'turn/start', data: { turn: 1 } }), initial);
  const key = 'a'.repeat(64), bodyHash = 'b'.repeat(64);
  const event = { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'message-1', source: { kind: 'session-bridge', deliveryKey: key, bodyHash } }] } };
  const accepted = p.apply(initial, event);
  assert.deepEqual(accepted[key], { messageId: 'message-1', bodyHash });
  assert.deepEqual(initial, {});
  assert.equal(p.apply(accepted, event), accepted);
  assert.equal(p.apply(accepted, { type: 'agent/inbox/spliced', data: { inserted: [], removedCount: 1 } }), accepted);
  assert.equal(p.wire, undefined, 'delivery identities must not be exposed through Client views');
  assert.deepEqual(p.stateSchema.parse(accepted), accepted);
});

test('private fold rejects unrecognized or malformed relay identities and checkpoint suffix equals replay', () => {
  const key = 'c'.repeat(64), bodyHash = 'd'.repeat(64);
  const initial = p.init();
  for (const source of [{ kind: 'user' }, { kind: 'session-bridge', deliveryKey: '__proto__', bodyHash }]) {
    assert.equal(p.apply(initial, { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'bad', source }] } }), initial);
  }
  const e = { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'good', source: { kind: 'session-bridge', deliveryKey: key, bodyHash } }] } };
  const checkpoint = p.stateSchema.parse(p.apply(initial, e));
  const tail = { type: 'turn/end', data: { reason: { kind: 'completed' } } };
  assert.deepEqual(p.apply(checkpoint, tail), [e, tail].reduce(p.apply, p.init()));
});
