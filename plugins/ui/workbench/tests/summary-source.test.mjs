import test from 'node:test';
import assert from 'node:assert/strict';
import { createSummaryReader } from '../lib/client/panels/summary-source.js';

function setup(projections) {
  let reset, stop;
  const reader = createSummaryReader({
    remote: { session: { projections } },
    on(event, listener) { assert.equal(event, 'connection/reset'); reset = listener; return () => { reset = undefined; }; },
    effect(run) { stop = run(); },
  });
  return { reader, reset: () => reset?.(), dispose: () => stop?.() };
}

test('exact Summary reads bypass the rc.5 ready cache without seeding private state or opening targets', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const created = { ids: ['child'], truncated: false };
  const fixture = setup(async (request, received) => {
    calls.push({ request, received });
    return { ok: true, value: { kind: 'sequenced', asOfSeq: 20, values: {
      workbenchCreatedChats: created, workingDirectory: '/effective', unrelated: 'not copied',
    } } };
  });
  try {
    for (let index = 0; index < 2; index++) {
      assert.deepEqual(await fixture.reader.read('parent', signal), { directory: '/effective', created });
    }
    assert.deepEqual(calls.map(call => call.request), [{ sessionId: 'parent' }, { sessionId: 'parent' }]);
    assert.ok(calls.every(call => call.received === signal));
  } finally { fixture.dispose(); }
});

test('missing capabilities remain missing and errors or migrations never become a successful empty list', async () => {
  for (const response of [{ ok: false, error: {} }, { ok: true, value: null },
    { ok: true, value: { kind: 'migration-required', values: {} } }]) {
    const fixture = setup(async () => response);
    try { await assert.rejects(fixture.reader.read('parent', new AbortController().signal)); }
    finally { fixture.dispose(); }
  }
  const fixture = setup(async () => ({ ok: true, value: { kind: 'sequenced', values: {} } }));
  try { assert.deepEqual(await fixture.reader.read('parent', new AbortController().signal), { directory: undefined, created: undefined }); }
  finally { fixture.dispose(); }
});

test('connection resets invalidate local fallbacks and a late aborted exact read is rejected', async () => {
  let release;
  const fixture = setup(() => new Promise(resolve => { release = resolve; }));
  const observed = [];
  const unsubscribe = fixture.reader.connection.subscribe(() => observed.push(fixture.reader.connection.getSnapshot()));
  fixture.reset();
  fixture.reset();
  assert.deepEqual(observed, [1, 2]);
  unsubscribe();
  fixture.reset();
  assert.deepEqual(observed, [1, 2]);
  const request = new AbortController();
  const reading = fixture.reader.read('parent', request.signal);
  request.abort();
  release({ ok: true, value: { kind: 'sequenced', values: { workbenchCreatedChats: { ids: ['late-child'], truncated: false } } } });
  await assert.rejects(reading, { name: 'AbortError' });
  fixture.dispose();
  assert.equal(fixture.reader.connection.getSnapshot(), 3);
  fixture.reset();
  assert.equal(fixture.reader.connection.getSnapshot(), 3);
});
