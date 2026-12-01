import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactFailureMessage, compactScopeIdentity, compactFileWindow, compactLines, compactPairs, compactTotals, observeCompactChanges, refreshCompactChanges, readCompactViewed, writeCompactViewed,
} from '../src/client/panels/compact-changes.ts';

const flush = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const ready = root => ({ checkout: { state: 'ready', checkout: { root, branch: 'feature' } }, local: null });
const diff = path => ({ base: 'origin/main', omitted: 0, files: [{ path, digest: path, additions: 2, deletions: 1 }] });

function fixture(scope) {
  const frames = [], requests = [], snapshots = [];
  let wake, ended = false, disposed = 0;
  const stream = {
    async *[Symbol.asyncIterator]() {
      while (!ended) {
        if (frames.length) yield frames.shift();
        else await new Promise(resolve => { wake = resolve; });
      }
    },
    dispose() { disposed++; ended = true; wake?.(); },
  };
  const controller = new AbortController();
  const observing = observeCompactChanges({ panel: {
    follow: () => stream,
    localDiff(sessionId, scope, signal) {
      const request = { ...deferred(), sessionId, scope, signal };
      requests.push(request);
      return request.promise;
    },
  } }, 'session-a', controller.signal, snapshot => snapshots.push(snapshot), scope);
  return { requests, snapshots, controller, observing, get disposed() { return disposed; },
    push(frame) { frames.push(frame); wake?.(); },
  };
}

test('unified and split rows preserve original line numbers and literal code', () => {
  const lines = compactLines({ oldStart: 8, oldLines: 3, newStart: 8, newLines: 4,
    lines: [' context', '-old <script>', '+new <script>', '+extra', ' tail', '\\ No newline at end of file'] });
  assert.deepEqual(lines.map(line => [line.kind, line.old, line.next]), [
    ['context', 8, 8], ['deleted', 9, undefined], ['added', undefined, 9], ['added', undefined, 10], ['context', 10, 11], ['note', undefined, undefined],
  ]);
  const pairs = compactPairs(lines);
  assert.equal(pairs[1].left.text, 'old <script>');
  assert.equal(pairs[1].right.text, 'new <script>');
  assert.equal(pairs[2].left, undefined);
  assert.equal(pairs[2].right.text, 'extra');
  assert.equal(pairs.at(-1).note, '\\ No newline at end of file');
  assert.deepEqual(compactTotals(diff('x').files), { added: 2, deleted: 1 });
});

test('checkout changes abort superseded reads and reject out-of-order results', async () => {
  const f = fixture();
  f.push(ready('/one')); await flush();
  f.push(ready('/two')); await flush();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].signal.aborted, true);
  assert.deepEqual(f.requests[1].scope, { kind: 'branch', base: null, commits: null });
  f.requests[1].resolve({ ok: true, value: diff('two') }); await flush();
  f.requests[0].resolve({ ok: true, value: diff('one') }); await flush();
  assert.equal(f.snapshots.filter(snapshot => snapshot.state === 'ready').length, 1);
  assert.equal(f.snapshots.at(-1).root, '/two');
  f.controller.abort(); await f.observing;
  assert.equal(f.disposed, 1);
  assert.equal(f.requests[1].signal.aborted, true);
});

test('same-checkout stream refresh keeps ready data mounted until replacement arrives', async () => {
  const f = fixture();
  f.push(ready('/one')); await flush();
  f.requests[0].resolve({ ok: true, value: diff('first') }); await flush();
  assert.equal(f.snapshots.at(-1).state, 'ready');
  f.push(ready('/one')); await flush();
  assert.equal(f.snapshots.at(-1).state, 'ready');
  f.requests[1].resolve({ ok: true, value: diff('second') }); await flush();
  assert.equal(f.snapshots.at(-1).diff.files[0].path, 'second');
  f.controller.abort(); await f.observing;
});

test('session cancellation while waiting disposes immediately and publishes no stale data', async () => {
  const f = fixture();
  f.push(ready('/one')); await flush();
  f.controller.abort();
  assert.equal(f.disposed, 1);
  assert.equal(f.requests[0].signal.aborted, true);
  f.requests[0].resolve({ ok: true, value: diff('one') }); await flush();
  await f.observing;
  assert.equal(f.snapshots.some(snapshot => snapshot.state === 'ready'), false);
});

test('pending and failed checkouts clear the previous session checkout immediately', async () => {
  const f = fixture();
  f.push(ready('/one')); await flush();
  f.requests[0].resolve({ ok: true, value: diff('one') }); await flush();
  f.push({ checkout: { state: 'pending' }, local: null }); await flush();
  assert.equal(f.snapshots.at(-1).state, 'loading');
  f.push({ checkout: { state: 'failed' }, local: null }); await flush();
  assert.equal(f.snapshots.at(-1).state, 'failed');
  f.controller.abort(); await f.observing;
});

function refreshFixture(result = deferred()) {
  const controller = new AbortController(), snapshots = [], calls = [], streams = [];
  const panel = {
    follow(sessionId, signal) {
      const index = streams.length;
      const stream = { disposed: false,
        async *[Symbol.asyncIterator]() {
          calls.push(`follow-${index}`);
          yield ready(index === 0 ? '/cached' : '/reinspected');
          if (!signal.aborted && !stream.disposed) await new Promise(resolve => { stream.wake = resolve; });
        },
        dispose() { stream.disposed = true; stream.wake?.(); },
      };
      streams.push(stream);
      return stream;
    },
    refresh(sessionId, signal) { calls.push('refresh'); assert.equal(sessionId, 'session-a'); assert.equal(signal, controller.signal); return result.promise; },
    async localDiff() { calls.push('localDiff'); return { ok: true, value: diff('fresh') }; },
  };
  const observing = refreshCompactChanges({ panel }, 'session-a', controller.signal, snapshot => snapshots.push(snapshot));
  return { controller, snapshots, calls, streams, result, observing };
}

test('explicit refresh reinspects public panel before reading a fresh followed baseline', async () => {
  const f = refreshFixture();
  await flush();
  assert.deepEqual(f.calls, ['follow-0', 'refresh']);
  assert.equal(f.streams[0].disposed, false, 'panel stays followed while refresh is pending');
  f.result.resolve({ ok: true, value: undefined }); await flush();
  assert.deepEqual(f.calls, ['follow-0', 'refresh', 'follow-1', 'localDiff']);
  assert.equal(f.snapshots.at(-1).root, '/reinspected', 'do not associate new diff with cached checkout');
  assert.equal(f.streams[0].disposed, true);
  f.controller.abort(); await f.observing;
  assert.equal(f.streams[1].disposed, true);
});

test('explicit refresh reports remote failure and never reads a cached diff', async () => {
  const f = refreshFixture(); await flush();
  f.result.resolve({ ok: false, error: { code: 'forgePanel/diff-failed', message: 'Git unavailable' } });
  await f.observing;
  assert.deepEqual(f.calls, ['follow-0', 'refresh']);
  assert.deepEqual(f.snapshots, [{ state: 'failed', code: 'forgePanel/diff-failed' }]);
  assert.equal(f.streams[0].disposed, true);
});

test('explicit refresh cancellation discards a late success without following or publishing', async () => {
  const f = refreshFixture(); await flush();
  f.controller.abort();
  assert.equal(f.streams[0].disposed, true);
  f.result.resolve({ ok: true, value: undefined }); await f.observing;
  assert.deepEqual(f.calls, ['follow-0', 'refresh']);
  assert.deepEqual(f.snapshots, []);
});

test('explicit refresh handles rejected remote calls as failure', async () => {
  const f = refreshFixture({ promise: Promise.resolve().then(() => { throw new Error('disconnected'); }) });
  await f.observing;
  assert.deepEqual(f.snapshots, [{ state: 'failed' }]);
  assert.equal(f.streams[0].disposed, true);
});

test('a failed diff retains its error code and only the automatic branch statistics', async () => {
  const local = { base: 'origin/main', files: [{ additions: 2_878_034, deletions: 441_192 }] };
  for (const scope of [undefined, { kind: 'staged' }, { kind: 'unstaged' }, { kind: 'uncommitted' },
    { kind: 'branch', base: 'refs/heads/release', commits: null },
    { kind: 'branch', base: null, commits: { from: 'a'.repeat(40), to: 'b'.repeat(40) } }]) {
    const f = fixture(scope); f.push({ ...ready('/one'), local }); await flush();
    f.requests[0].resolve({ ok: false, error: { code: 'forgePanel/diff-too-large' } }); await flush();
    assert.deepEqual(f.snapshots.at(-1), { state: 'failed', root: '/one', branch: 'feature', code: 'forgePanel/diff-too-large',
      ...(scope === undefined ? { stats: local } : {}) });
    f.controller.abort(); await f.observing;
  }
});

test('unknown diff failures keep their code, hide branch statistics and use generic feedback', async () => {
  const f = fixture(); f.push({ ...ready('/one'), local: { base: 'origin/main', files: [] } }); await flush();
  f.requests[0].resolve({ ok: false, error: { code: 'forgePanel/future-error' } }); await flush();
  assert.deepEqual(f.snapshots.at(-1), { state: 'failed', root: '/one', branch: 'feature', code: 'forgePanel/future-error' });
  assert.equal(compactFailureMessage(f.snapshots.at(-1).code), 'compactChangesFailed');
  assert.equal(compactFailureMessage('forgePanel/diff-too-large'), 'compactChangesDiffTooLarge');
  f.controller.abort(); await f.observing;
});

test('all public scopes and explicit commit selection reach localDiff without rewriting', async () => {
  for (const scope of [{ kind: 'staged' }, { kind: 'unstaged' }, { kind: 'uncommitted' },
    { kind: 'branch', base: 'refs/heads/release', commits: { from: 'a'.repeat(40), to: 'b'.repeat(40) } }]) {
    const f = fixture(scope); f.push(ready('/one')); await flush();
    assert.deepEqual(f.requests[0].scope, scope);
    f.controller.abort(); await f.observing;
  }
});

test('large diff window bounds rendered files while selection and totals stay accurate', () => {
  const file = path => ({ ...diff(path).files[0], hunks: [] });
  const files = Array.from({ length: 21 }, (_, index) => file(String(index)));
  assert.equal(compactFileWindow(files).files.length, 1);
  assert.equal(compactFileWindow(files, '20').files[0].path, '20');
  assert.equal(compactFileWindow(files, 'missing').selected, 0);
  assert.equal(compactFileWindow(files.slice(0, 20)).files.length, 20);
  assert.equal(compactFileWindow([{ ...file('huge'), hunks: [{ lines: Array(4001).fill('+line') }] }]).large, true);
  assert.deepEqual(compactTotals(files), { added: 42, deleted: 21 });
});

test('viewed identity separates scope, branch baseline and commit selection', () => {
  const identity = scope => compactScopeIdentity('s', '/root', 'main', scope);
  assert.notEqual(identity({ kind: 'staged' }), identity({ kind: 'unstaged' }));
  assert.notEqual(identity({ kind: 'branch', base: null, commits: null }), identity({ kind: 'branch', base: 'refs/heads/main', commits: null }));
  assert.notEqual(identity({ kind: 'branch', base: null, commits: null }), identity({ kind: 'branch', base: null, commits: { from: 'a', to: 'a' } }));
});

test('viewed marks are plugin-owned, source-isolated, bounded and fail safely', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const files = diff('a').files;
  assert.equal(writeCompactViewed(storage, 'session/root/base', files, { a: 'digest' }), true);
  assert.deepEqual(readCompactViewed(storage, 'session/root/base'), { a: 'digest' });
  assert.deepEqual(readCompactViewed(storage, 'other/root/base'), {});
  assert.equal([...values.keys()].some(key => key.startsWith('dsh.forge')), false);
  for (let index = 0; index < 35; index++) writeCompactViewed(storage, String(index), files, { a: String(index) });
  assert.equal(JSON.parse([...values.values()][0]).length, 30);
  assert.deepEqual(readCompactViewed(storage, 'session/root/base'), {});
  assert.deepEqual(readCompactViewed({ getItem() { throw new Error('denied'); } }, 'a'), {});
  assert.equal(writeCompactViewed({ getItem: () => null, setItem() { throw new Error('full'); } }, 'a', files, {}), false);
});
