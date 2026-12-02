import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeWorkspaces } from '../lib/client/workspace/bridge-workspaces.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const result = (...ids) => ({ ok: true, value: { version: 1, items: ids.map(sessionId => ({ sessionId, workspaceId: 'project' })) } });

function fixture(delay = 3000) {
  const requests = [];
  let ids = ['old'];
  let byId = {};
  let change, reset, authorize;
  const ctx = {
    effect: run => run(),
    on(event, handler) { assert.equal(event, 'connection/reset'); reset = handler; return () => { reset = undefined; }; },
    remoteAccess: { whenAccess(key, run) { assert.equal(key, 'workbenchSessions/workspaceSnapshot'); authorize = run; } },
    sessions: { list: { getSnapshot: () => ({ ids, byId }), subscribe(fn) { change = fn; return () => { change = undefined; }; } } },
    remote: { workbenchSessions: { workspaceSnapshot: (request, signal) => new Promise(resolve => requests.push({ request, signal, resolve })) } },
  };
  const source = bridgeWorkspaces(ctx, delay);
  return { source, requests, authorize: () => authorize(), reset: () => reset(), setSessions(next, records = {}) {
    ids = next; byId = records; change?.();
  } };
}

test('workspace feed ignores stale list and ACL results, and clears on reset or access loss', async () => {
  const { source, requests, authorize, reset, setSessions } = fixture();
  const unsubscribe = source.subscribe(() => {});
  assert.equal(requests.length, 0);
  const revoke = authorize();
  setSessions(['new', 'subagent'], { subagent: { origin: 'subagent' } });
  assert.equal(requests[0].signal.aborted, true);
  assert.deepEqual(requests[1].request, { version: 1, sessionIds: ['new'] });
  requests[1].resolve(result('new', 'foreign'));
  requests[0].resolve(result('old'));
  await flush();
  assert.deepEqual([...source.getSnapshot()], [['new', 'project']]);
  setSessions(['subagent', 'new'], { subagent: { origin: 'subagent' } });
  assert.equal(requests.length, 2, 'ordinary session list reorder does not refetch');
  reset();
  assert.equal(source.getSnapshot().size, 0);
  requests[2].resolve(result('new'));
  await flush();
  revoke();
  assert.equal(source.getSnapshot().size, 0);
  const revokeAgain = authorize();
  revokeAgain();
  requests[3].resolve(result('new'));
  await flush();
  assert.equal(source.getSnapshot().size, 0);
  unsubscribe();
});

test('workspace feed reconciles slow writes and Bridge hot toggles without a session list change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { source, requests, authorize, setSessions } = fixture(3000);
  const ids = Array.from({ length: 101 }, (_, i) => `session-${String(i).padStart(3, '0')}`);
  setSessions(ids);
  const unsubscribe = source.subscribe(() => {});
  const revoke = authorize();
  assert.deepEqual(requests[0].request.sessionIds, ids.slice(0, 100));
  requests[0].resolve(result());
  await flush();
  assert.deepEqual(requests[1].request.sessionIds, [ids[100]]);
  requests[1].resolve(result());
  await flush();
  const reconcile = async (...mapped) => {
    const count = requests.length;
    t.mock.timers.tick(3000);
    assert.equal(requests.length, count + 1);
    t.mock.timers.tick(9000);
    assert.equal(requests.length, count + 1, 'a slow read never overlaps a scheduled poll');
    requests[count].resolve(result(...mapped.filter(id => id !== ids[100])));
    await flush();
    requests[count + 1].resolve(result(...mapped.filter(id => id === ids[100])));
    await flush();
  };
  await reconcile();
  await reconcile();
  await reconcile(ids[0], ids[100]);
  assert.deepEqual([...source.getSnapshot().keys()], [ids[0], ids[100]]);
  await reconcile(); // Bridge disabled; no list or ACL change.
  assert.equal(source.getSnapshot().size, 0);
  await reconcile(ids[0]); // Bridge re-enabled with a persisted placement.
  assert.deepEqual([...source.getSnapshot().keys()], [ids[0]]);
  unsubscribe();
  const count = requests.length;
  t.mock.timers.tick(9000);
  assert.equal(requests.length, count);
  revoke();
  assert.equal(source.getSnapshot().size, 0);
});

test('workspace reconciliation pauses while the page is hidden and resumes on visibility', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  try {
    const { source, requests, authorize } = fixture();
    const unsubscribe = source.subscribe(() => {});
    const revoke = authorize();
    const visibility = state => {
      page.visibilityState = state;
      page.dispatchEvent(new Event('visibilitychange'));
    };
    assert.equal(requests.length, 0);
    visibility('visible');
    assert.equal(requests.length, 1);
    visibility('hidden');
    assert.equal(requests[0].signal.aborted, true);
    requests[0].resolve(result('old'));
    await flush();
    assert.equal(source.getSnapshot().size, 0);
    t.mock.timers.tick(9000);
    assert.equal(requests.length, 1);
    visibility('visible');
    assert.equal(requests.length, 2);
    revoke();
    assert.equal(requests[1].signal.aborted, true);
    visibility('hidden');
    visibility('visible');
    assert.equal(requests.length, 2);
    unsubscribe();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  }
});
