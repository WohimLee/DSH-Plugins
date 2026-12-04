import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { transformSync } from 'esbuild';

// Run this component's real source and hooks without a browser, build output,
// SDK, credentials, or a remote host. Child forms are inert JSX values.
const source = await readFile(new URL('../src/client/index.tsx', import.meta.url), 'utf8');
const { code } = transformSync(source.replace(/^import .*\n/gm, '').replace(/export /g, ''), {
  loader: 'tsx', format: 'cjs', jsxFactory: 'jsx', jsxFragment: 'Fragment',
});
function mount() {
  let cursor = 0, synchronousFailure = false, update;
  const values = [], effects = [], callbacks = [];
  const requests = [], changes = [];
  const timers = new Map();
  let now = 0, timerId = 0;
  const schedule = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, at: now + delay }); return id; };
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return values[index] ??= { current: initial }; },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!callbacks[index] || deps.some((value, i) => value !== callbacks[index].deps[i])) callbacks[index] = { callback, deps };
      return callbacks[index].callback;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!effects[index] || deps.some((value, i) => value !== effects[index].deps[i])) {
        effects[index]?.cleanup?.();
        effects[index] = { deps, pending: callback };
      }
    },
  };
  const Component = new Function('hooks', 'jsx', 'setTimeout', 'clearTimeout', `const {useState,useRef,useCallback,useEffect}=hooks;\n${code}\nreturn AccountSettings;`)(
    hooks, (type, props, ...children) => {
      if (props?.update) update = props.update;
      return { type, props: { ...props, children } };
    }, schedule, id => timers.delete(id),
  );
  const ctx = { remote: { dshQoderAccounts: {
    list(probe) {
      if (synchronousFailure) { synchronousFailure = false; throw new Error('synthetic sync failure'); }
      const pending = Promise.withResolvers(); requests.push({ probe, ...pending }); return pending.promise;
    },
    change(change) { const pending = Promise.withResolvers(); changes.push({ change, ...pending }); return pending.promise; },
  } } };
  let refresh = 0, card;
  function render(next = refresh, runEffects = true, standalone = false) {
    refresh = next;
    cursor = 0;
    card = Component({ ctx, t: key => key, refresh, renderCard: standalone ? undefined : value => value });
    if (runEffects) for (const effect of effects) if (effect?.pending) {
      const callback = effect.pending; effect.pending = undefined; effect.cleanup = callback();
    }
    return card;
  }
  return {
    requests, changes, render,
    pendingTimers: () => timers.size,
    update(change) { return update(change); },
    failNextRead() { synchronousFailure = true; },
    async advance(ms) {
      now += ms;
      for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); }
      await setImmediate(); return render();
    },
    async settle(result, request = requests.at(-1)) { request.resolve(result); await setImmediate(); return render(); },
    async reject(request = requests.at(-1)) { request.reject(new Error('synthetic')); await setImmediate(); return render(); },
    unmount() { for (const effect of effects) effect?.cleanup?.(); },
  };
}
const account = (state = 'connected') => ({ provider: 'qoder-account-fixture', name: 'Fixture', state, modelCount: state === 'connected' ? 2 : 0 });
const ok = value => ({ ok: true, value });

test('Qoder acknowledges the owner epoch, keeps mutation busy separate and preserves failed reads', async () => {
  const fixture = mount();
  let card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 0, phase: 'pending' });
  assert.equal(card.connection.busy, false);
  assert.equal(fixture.requests[0].probe, false);
  card = await fixture.settle(ok([account()]));
  assert.deepEqual(card.refreshState, { revision: 0, phase: 'success' });
  assert.equal(card.connection.connected, true);
  card = fixture.render(1);
  assert.equal(fixture.requests.at(-1).probe, true);
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'pending' });
  assert.equal(card.connection.connected, true);
  card = await fixture.reject();
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'error' });
  assert.equal(card.connection.accountCount, 1);
  fixture.failNextRead();
  fixture.render(2);
  card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'error' });
  assert.equal(card.connection.connected, true);
  for (const value of [{ ok: false }, ok(null), ok([account('unavailable')])]) {
    fixture.render(card.refreshState.revision + 1);
    card = await fixture.settle(value);
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.connected, true);
  }
  fixture.unmount();
});

test('Qoder accepts valid empty/disconnected results without claiming connected', async () => {
  for (const value of [[], [account('unbound')], [account('noModels')], [account('cliMissing')]]) {
    const fixture = mount();
    fixture.render(5);
    const card = await fixture.settle(ok(value));
    assert.deepEqual(card.refreshState, { revision: 5, phase: 'success' });
    assert.equal(card.connection.connected, false);
    fixture.unmount();
  }
});

test('Qoder unused signed-out default CLI does not fail successful PAT account refreshes', async () => {
  const fixture = mount();
  const signedOut = { ...account('authFailed'), provider: 'qoder', browserLogin: true };
  const other = { ...account(), provider: 'qoder-account-other', name: 'Other PAT' };
  fixture.render();
  let card = await fixture.settle(ok([signedOut, account(), other]));
  assert.equal(card.refreshState.phase, 'success');
  assert.equal(card.connection.accountCount, 2);
  assert.match(JSON.stringify(card.connection.desktop), /signedOut/, 'discovery remains visibly signed out');
  fixture.render(1);
  card = await fixture.settle(ok([signedOut, account(), other]));
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'success' });
  assert.deepEqual(card.connection.accounts.map(item => item.id), [account().provider, other.provider]);
  fixture.render(2);
  card = await fixture.settle(ok([signedOut]));
  assert.equal(card.refreshState.phase, 'success');
  assert.equal(card.connection.connected, false);
  fixture.unmount();
});

test('Qoder configured authentication loss and genuine unavailable reads remain refresh errors', async () => {
  for (const accountFailure of [account('authFailed'),
    { ...account('authFailed'), provider: 'qoder', browserLogin: false },
    { ...account('unavailable'), provider: 'qoder', browserLogin: true },
  ]) {
    const fixture = mount();
    fixture.render();
    const card = await fixture.settle(ok([accountFailure]));
    assert.equal(card.refreshState.phase, 'error');
    fixture.unmount();
  }
  for (const temporaryFailure of [false, true]) {
    const fixture = mount();
    const local = { ...account(), provider: 'qoder', browserLogin: true, identityLabel: 'Prior CLI identity' };
    fixture.render();
    await fixture.settle(ok([local, account()]));
    if (temporaryFailure) {
      fixture.render(1);
      const card = await fixture.settle(ok([{ ...local, state: 'unavailable', modelCount: 0 }, account()]));
      assert.equal(card.refreshState.phase, 'error');
      assert.equal(card.connection.accountCount, 2);
    }
    fixture.render(2);
    let card = await fixture.settle(ok([{ ...account('authFailed'), provider: 'qoder', browserLogin: true }, account()]));
    assert.equal(card.refreshState.phase, 'error', 'a previously connected default lost authentication');
    assert.deepEqual(card.connection.accounts.map(item => item.id), [account().provider]);
    assert.doesNotMatch(JSON.stringify(card.details), /Prior CLI identity/);
    assert.match(JSON.stringify(card.connection.desktop), /signedOut/);
    fixture.render(3);
    card = await fixture.settle(ok([{ ...account('authFailed'), provider: 'qoder', browserLogin: true }, account()]));
    assert.equal(card.refreshState.phase, 'error', 'another refresh cannot wash away the observed configured connection');
    assert.deepEqual(card.connection.accounts.map(item => item.id), [account().provider]);
    fixture.unmount();
  }
});

test('Qoder new unavailable accounts remain displayable after a previous valid empty list', async () => {
  const fixture = mount();
  fixture.render();
  let card = await fixture.settle(ok([account('unavailable')]));
  assert.equal(card.refreshState.phase, 'error');
  assert.equal(card.connection.connected, false);
  assert.match(JSON.stringify(card.details), /"state":"unavailable"/);
  fixture.render(1);
  await fixture.settle(ok([]));
  fixture.render(2);
  card = await fixture.settle(ok([account('unavailable')]));
  assert.equal(card.refreshState.phase, 'error');
  assert.match(JSON.stringify(card.details), /"state":"unavailable"/);
  fixture.unmount();
});

test('Qoder mixed failures do not swallow successful removal or addition', async () => {
  const fixture = mount();
  const localFailure = { ...account('unavailable'), provider: 'qoder', browserLogin: true };
  fixture.render();
  let card = await fixture.settle(ok([localFailure, account()]));
  assert.equal(card.connection.connected, true);
  assert.equal(card.refreshState.phase, 'error');
  const removal = card.removeConnection();
  fixture.changes[0].resolve(ok(true));
  await setImmediate();
  card = await fixture.settle(ok([localFailure]));
  assert.equal(await removal, true);
  card = fixture.render();
  assert.equal(card.connection.connected, false);
  assert.equal(card.removeConnection, undefined);
  assert.doesNotMatch(JSON.stringify(card.details), /qoder-account-fixture/);
  const addition = fixture.update({ kind: 'add', token: 'synthetic', remark: 'Added' });
  fixture.changes.at(-1).resolve(ok(true));
  await setImmediate();
  const added = { ...account(), provider: 'qoder-account-added', remark: 'Added' };
  card = await fixture.settle(ok([localFailure, added]));
  assert.equal(await addition, true);
  card = fixture.render();
  assert.deepEqual(card.connection.accounts.map(item => item.id), ['qoder-account-added']);
  assert.equal(card.refreshState.phase, 'error');
  fixture.unmount();
});

test('Qoder merges transient failures by provider but applies authoritative authentication and successful fields', async () => {
  const fixture = mount();
  const a = { ...account(), identityLabel: 'old-identity@example.invalid' };
  const b = { ...account(), provider: 'qoder-account-other', name: 'Other' };
  fixture.render();
  await fixture.settle(ok([a, b]));
  fixture.render(1);
  const added = { ...account(), provider: 'qoder-account-added', name: 'Added' };
  let card = await fixture.settle(ok([account('unavailable'), added]));
  assert.deepEqual(card.connection.accounts.map(item => item.id), [a.provider, added.provider]);
  assert.match(JSON.stringify(card.details), /old-identity@example.invalid/);
  assert.doesNotMatch(JSON.stringify(card.details), /qoder-account-other/);
  fixture.render(2);
  card = await fixture.settle(ok([account('authFailed'), { ...added, name: 'Updated', modelCount: 7 }]));
  assert.deepEqual(card.connection.accounts, [{ id: added.provider, name: 'Updated' }]);
  assert.equal(card.refreshState.phase, 'error');
  assert.doesNotMatch(JSON.stringify(card.details), /old-identity@example.invalid/);
  assert.match(JSON.stringify(card.details), /"modelCount":7/);
  fixture.unmount();
});

test('Qoder saved replacement cannot revive the prior identity when the follow-up catalog is unavailable or rejected', async () => {
  for (const failure of ['unavailable', 'rpc']) {
    const fixture = mount();
    const original = { ...account(), identityLabel: 'Identity A' };
    const other = { ...account(), provider: 'qoder-account-other', identityLabel: 'Unchanged identity' };
    fixture.render();
    await fixture.settle(ok([original, other]));
    const replacement = fixture.update({ kind: 'replace', provider: original.provider, token: 'synthetic-replacement-B' });
    fixture.changes.at(-1).resolve(ok(true));
    await setImmediate();
    let card = fixture.render();
    assert.doesNotMatch(JSON.stringify(card.details), /Identity A/);
    assert.deepEqual(card.connection.accounts.map(item => item.id), [other.provider]);
    if (failure === 'unavailable') card = await fixture.settle(ok([
      { ...account('unavailable'), name: 'Replacement B' }, { ...other, state: 'unavailable', modelCount: 0, identityLabel: undefined },
    ]));
    else card = await fixture.reject();
    assert.equal(await replacement, true, 'the credential mutation succeeded independently of the follow-up read');
    card = fixture.render();
    assert.equal(card.refreshState.phase, 'error');
    assert.deepEqual(card.connection.accounts.map(item => item.id), [other.provider]);
    assert.doesNotMatch(JSON.stringify(card.details), /Identity A/);
    assert.match(JSON.stringify(card.details), /Unchanged identity/);
    fixture.unmount();
  }
});

test('Qoder old requests cannot overwrite newer pending or terminal epochs, including pre-effect renders', async () => {
  const fixture = mount();
  fixture.render();
  const old = fixture.requests[0];
  fixture.render(1, false);
  let card = await fixture.settle(ok([account()]), old);
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'pending' });
  assert.equal(card.connection.connected, false);
  const newer = fixture.requests.at(-1);
  fixture.render(2);
  card = await fixture.settle(ok([]));
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'success' });
  card = await fixture.settle(ok([account()]), newer);
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'success' });
  assert.equal(card.connection.connected, false);
  fixture.unmount();
});

test('Qoder late mutation reload and unmounted requests cannot overwrite a new owner epoch', async () => {
  const fixture = mount();
  fixture.render();
  let card = await fixture.settle(ok([account()]));
  const removal = card.removeConnection();
  fixture.render(1);
  fixture.changes[0].resolve(ok(true));
  await removal;
  assert.equal(fixture.requests.length, 2, 'old mutation must not start a replacement read');
  card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'pending' });
  card = await fixture.settle(ok([]));
  assert.equal(card.connection.connected, false);
  fixture.render(2);
  fixture.unmount();
  card = await fixture.settle(ok([account()]));
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'pending' });
  assert.equal(card.connection.connected, false);
});

test('Qoder expires a read at 20 seconds and ignores a late empty result in the same epoch', async () => {
  const fixture = mount();
  fixture.render();
  await fixture.settle(ok([account()]));
  fixture.render(1);
  const expired = fixture.requests.at(-1);
  let card = await fixture.advance(19_999);
  assert.equal(card.refreshState.phase, 'pending');
  card = await fixture.advance(1);
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'error' });
  assert.equal(card.connection.connected, true);
  assert.equal(card.connection.busy, false);
  assert.notEqual(card.status, 'loading');
  card = await fixture.settle(ok([]), expired);
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'error' });
  assert.equal(card.connection.accountCount, 1);
  fixture.render(2);
  card = await fixture.settle(ok([]));
  assert.equal(card.refreshState.phase, 'success');
  assert.equal(card.connection.connected, false);
  fixture.unmount();
});

test('Qoder releases read timers on supersede, completion and unmount without aborting the remote API', async () => {
  const fixture = mount();
  fixture.render();
  const old = fixture.requests.at(-1);
  assert.equal(fixture.pendingTimers(), 1);
  fixture.render(1);
  assert.equal(fixture.pendingTimers(), 1, 'new epoch replaces rather than accumulates deadline timers');
  await setImmediate();
  assert.equal(fixture.render().refreshState.phase, 'pending', 'aborting the old wait must not mark the new epoch as failed');
  await fixture.settle(ok([account()]), old);
  assert.equal(fixture.pendingTimers(), 1);
  let card = await fixture.settle(ok([account()]));
  assert.equal(fixture.pendingTimers(), 0, 'successful read releases its deadline');
  assert.equal(card.refreshState.phase, 'success');
  fixture.render(2);
  const last = fixture.requests.at(-1);
  assert.equal(fixture.pendingTimers(), 1);
  fixture.unmount();
  assert.equal(fixture.pendingTimers(), 0, 'unmount synchronously releases the timer');
  card = await fixture.settle(ok([]), last);
  assert.equal(card.connection.connected, true);
  assert.equal(card.refreshState.phase, 'pending');
  assert.equal(fixture.pendingTimers(), 0);
});

test('Qoder mutation busy remains independent and standalone settings still load', async () => {
  const fixture = mount();
  fixture.render();
  let card = await fixture.settle(ok([account()]));
  const removal = card.removeConnection();
  card = fixture.render();
  assert.equal(card.connection.busy, true);
  assert.equal((await fixture.advance(30_000)).connection.busy, true, 'credential mutation has no read deadline');
  fixture.changes[0].resolve(ok(true));
  await setImmediate();
  await fixture.settle(ok([]));
  assert.equal(await removal, true);
  card = fixture.render();
  assert.equal(card.connection.busy, false);
  assert.equal(card.connection.connected, false);
  fixture.unmount();
  const standalone = mount();
  assert.equal(standalone.render(0, true, true).type, 'section');
  assert.equal(standalone.requests[0].probe, false);
  standalone.unmount();
});
