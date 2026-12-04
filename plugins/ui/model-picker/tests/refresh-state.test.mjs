import test from 'node:test';
import assert from 'node:assert/strict';
import { bounded, refreshPhase, stableUsageAccount, usageReader } from '../lib/client/refresh-state.js';
import { createReadUsage } from '../lib/client/usage.js';
import { usageResult } from '../lib/remote.js';
import { createManagementCache } from '../lib/client/management-cache.js';

const quota = { windows: [{ minutes: 10080, remainingPercent: 73 }] };
const deferred = () => { let resolve; const promise = new Promise(accept => { resolve = accept; }); return { promise, resolve }; };

test('refresh results distinguish pending, partial, total failure and capability terminal states', () => {
  assert.equal(refreshPhase({ models: 'success', usage: 'pending' }), 'loading');
  assert.equal(refreshPhase({ models: 'success', usage: 'success', grok: 'unsupported' }), 'success');
  assert.equal(refreshPhase({ models: 'success', usage: 'error' }), 'partial');
  assert.equal(refreshPhase({ models: 'success', thirdParty: 'unconfirmed' }), 'partial');
  assert.equal(refreshPhase({ models: 'error', usage: 'error', grok: 'unsupported' }), 'failed');
});

test('finite deadlines reject and abort without accepting late results', async () => {
  const work = deferred();
  let inner;
  const result = bounded(signal => { inner = signal; return work.promise; }, new AbortController().signal, 5);
  await assert.rejects(result, /Timed out/);
  assert.equal(inner.aborted, true);
  work.resolve('late');
  await Promise.resolve();
});

test('bounded reads dispose timers on parent cancellation, synchronous failure and success', async () => {
  const controller = new AbortController();
  const result = bounded(() => new Promise(() => {}), controller.signal);
  controller.abort();
  await assert.rejects(result, /Cancelled/);
  await assert.rejects(bounded(() => { throw new Error('fixture'); }, new AbortController().signal), /fixture/);
  assert.equal(await bounded(async () => 1, new AbortController().signal), 1);
});

test('manager and view share one read per exact route without cross-account stale fallback', async () => {
  const cache = new Map([['a', quota]]);
  const a = deferred(), b = deferred();
  const calls = [];
  const controller = new AbortController();
  const read = usageReader((provider) => { calls.push(provider); return provider === 'a' ? a.promise : b.promise; }, cache, controller.signal);
  const view = new AbortController();
  const first = read('a', view.signal);
  const shared = read('a', new AbortController().signal);
  assert.equal(first, shared);
  const other = read('b', new AbortController().signal);
  view.abort();
  a.resolve({ status: 'ready', value: quota });
  b.resolve({ status: 'error' });
  assert.deepEqual(await first, { status: 'ready', value: quota });
  assert.deepEqual(await other, { status: 'error' });
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(cache.has('b'), false);
});

test('unload and authoritative route removal prevent pending values entering the cache', async () => {
  for (const invalidation of ['abort', 'remove']) {
    const work = deferred();
    const controller = new AbortController();
    const cache = new Map();
    let allowed = true;
    const read = usageReader(() => work.promise, cache, controller.signal, () => allowed);
    const result = read('a', new AbortController().signal);
    if (invalidation === 'abort') controller.abort();
    else allowed = false;
    work.resolve({ status: 'ready', value: quota });
    assert.deepEqual(await result, { status: 'error' });
    assert.equal(cache.size, 0);
  }
});

test('unverifiable default and replaceable identities never become a cross-read usage cache', async () => {
  for (const id of ['codex', 'qoder', 'deepseek-account', 'qoder-account-fixture']) {
    assert.equal(stableUsageAccount(id), false);
    const cache = new Map();
    const read = usageReader(async () => ({ status: 'ready', value: quota }), cache, new AbortController().signal);
    assert.equal((await read(id, new AbortController().signal)).status, 'ready');
    assert.equal(cache.size, 0);
  }
  for (const id of ['codex-account-fixture', 'deepseek-api-account-fixture']) {
    const cache = new Map();
    const read = usageReader(async () => ({ status: 'ready', value: quota }), cache, new AbortController().signal);
    await read(id, new AbortController().signal);
    assert.deepEqual(cache.get(id), quota);
  }
});

test('off-page membership changes invalidate DTOs while active views keep same-account stale values', () => {
  const cache = createManagementCache();
  const snapshot = { ...cache.snapshot, groups: [{ id: 'fixture' }] };
  cache.snapshot = snapshot;
  cache.usage.set('codex-account-fixture', quota);
  cache.preferred.set('codex', 'codex-account-fixture');
  cache.activeViews++;
  cache.invalidateUsage();
  assert.equal(cache.snapshot, snapshot);
  assert.equal(cache.usage.size, 1);
  cache.activeViews--;
  cache.invalidateUsage();
  assert.deepEqual(cache.snapshot.groups, []);
  assert.equal(cache.usage.size, 0);
  assert.equal(cache.preferred.size, 0);
  assert.equal(cache.usageRevision, 2);
});

test('usage wire distinguishes explicit unsupported from error and strips private payload', () => {
  assert.deepEqual(usageResult.parse({ status: 'ready', value: { ...quota, token: 'not-public' }, token: 'private' }),
    { status: 'ready', value: quota });
  assert.equal(usageResult.safeParse({ status: 'unsupported' }).success, true);
  assert.equal(usageResult.safeParse({ status: 'error' }).success, true);
  assert.equal(usageResult.safeParse({ status: 'ready', value: null }).success, false);
});

test('client usage read reports actual availability without treating RPC failure as disconnect', async () => {
  const ctx = { remote: { dshModelPickerUsage: { readResult: async () => ({ ok: true, value: { status: 'ready', value: quota } }) } },
    get: () => undefined };
  const read = createReadUsage(ctx);
  const signal = new AbortController().signal;
  assert.deepEqual(await read('grok', signal), { status: 'unsupported' });
  assert.deepEqual(await read('deepseek-account', signal), { status: 'unsupported' });
  assert.deepEqual(await read('codex-account-fixture', signal), { status: 'ready', value: quota });
  ctx.remote.dshModelPickerUsage.readResult = async () => ({ ok: false });
  assert.deepEqual(await read('qoder', signal), { status: 'error' });
});
