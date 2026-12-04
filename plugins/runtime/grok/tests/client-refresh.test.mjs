import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { transformSync } from 'esbuild';

// Exercise the real component source in memory; no build, real host, account,
// credential store or child desktop probe is involved.
const source = await readFile(new URL('../src/client/index.tsx', import.meta.url), 'utf8');
const { code } = transformSync(source.replace(/^import .*\n/gm, '').replace(/export /g, ''), {
  loader: 'tsx', format: 'cjs', jsxFactory: 'jsx', jsxFragment: 'Fragment',
});
function mount() {
  let cursor = 0, perform, synchronousFailure = false;
  const values = [], effects = [], requests = [], updates = [], listeners = new Set();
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
    useEffect(callback, deps) {
      const index = cursor++;
      if (!effects[index] || deps.some((value, i) => value !== effects[index].deps[i])) {
        effects[index]?.cleanup?.();
        effects[index] = { deps, pending: callback };
      }
    },
  };
  const Component = new Function('hooks', 'jsx', 'Fragment', 'setTimeout', 'clearTimeout', `const {useState,useRef,useEffect}=hooks;\n${code}\nreturn GrokConnection;`)(
    hooks, (type, props, ...children) => {
      if (type?.name === 'AccountForm') perform = props.perform;
      return { type, props: { ...props, children } };
    }, 'Fragment', schedule, id => timers.delete(id),
  );
  const ctx = { remote: {
    $on(name, callback) { assert.equal(name, 'llm/adapters-updated'); listeners.add(callback); return () => listeners.delete(callback); },
    dshGrokConnection: {
      read(probe) {
        if (synchronousFailure) { synchronousFailure = false; throw new Error('synthetic sync failure'); }
        const pending = Promise.withResolvers(); requests.push({ probe, ...pending }); return pending.promise;
      },
      update(action) { const pending = Promise.withResolvers(); updates.push({ action, ...pending }); return pending.promise; },
    },
  } };
  let refresh = 0, card;
  function render(next = refresh, runEffects = true, standalone = false) {
    refresh = next; cursor = 0;
    card = Component({ ctx, t: key => key, refresh, renderCard: standalone ? undefined : value => value });
    if (runEffects) for (const effect of effects) if (effect?.pending) {
      const callback = effect.pending; effect.pending = undefined; effect.cleanup = callback();
    }
    return card;
  }
  return {
    requests, updates, listeners, render,
    pendingTimers: () => timers.size,
    failNextRead() { synchronousFailure = true; },
    async advance(ms) {
      now += ms;
      for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); }
      await setImmediate(); return render();
    },
    emit() { for (const listener of listeners) listener(); },
    perform(action) { return perform(action); },
    async settle(result, request = requests.at(-1)) { request.resolve(result); await setImmediate(); return render(); },
    async reject(request = requests.at(-1)) { request.reject(new Error('synthetic')); await setImmediate(); return render(); },
    unmount() { for (const effect of effects) effect?.cleanup?.(); },
  };
}
const account = (state = 'connected') => ({ id: 'default', label: 'Fixture', state, modelCount: state === 'connected' ? 2 : 0 });
const connected = { state: 'connected', modelCount: 2, accounts: [account()] };
const unbound = { state: 'unbound', modelCount: 0, accounts: [] };
const ok = value => ({ ok: true, value });

test('Grok reports matching pending/terminal epochs and does not let adapter events replace the probe', async () => {
  const fixture = mount();
  let card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 0, phase: 'pending' });
  assert.equal(card.connection.busy, false);
  assert.equal(fixture.requests[0].probe, false);
  card = await fixture.settle(ok(connected));
  assert.deepEqual(card.refreshState, { revision: 0, phase: 'success' });
  card = fixture.render(7);
  assert.equal(fixture.requests.at(-1).probe, true);
  assert.deepEqual(card.refreshState, { revision: 7, phase: 'pending' });
  assert.equal(card.connection.connected, true);
  fixture.emit();
  assert.equal(fixture.requests.length, 2);
  card = await fixture.settle(ok(unbound));
  assert.deepEqual(card.refreshState, { revision: 7, phase: 'success' });
  assert.equal(card.connection.connected, false);
  fixture.emit();
  assert.equal(fixture.requests.at(-1).probe, false);
  await fixture.settle(ok(unbound));
  fixture.unmount();
  assert.equal(fixture.listeners.size, 0);
});

test('Grok RPC/null/upstream failures retain old accounts and never acknowledge success', async () => {
  const fixture = mount();
  fixture.render();
  let card = await fixture.settle(ok(connected));
  fixture.render(1);
  card = await fixture.reject();
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'error' });
  assert.equal(card.connection.connected, true);
  fixture.failNextRead();
  fixture.render(2);
  card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'error' });
  assert.equal(card.connection.connected, true);
  const failures = [{ ok: false }, ok(null), ok({}),
    ok({ state: 'unavailable', modelCount: 0, accounts: [account('unavailable')] }),
    ok({ ...connected, accounts: [account(), { ...account('unauthorized'), id: 'other' }] }),
  ];
  for (const value of failures) {
    fixture.render(card.refreshState.revision + 1);
    card = await fixture.settle(value);
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.accountCount, 1);
    assert.equal(card.connection.connected, true);
  }
  fixture.unmount();
});

test('Grok valid empty catalogs are successful reads but are not connected', async () => {
  for (const value of [unbound, { state: 'empty', modelCount: 0, accounts: [account('empty')] }]) {
    const fixture = mount();
    fixture.render(3);
    const card = await fixture.settle(ok(value));
    assert.deepEqual(card.refreshState, { revision: 3, phase: 'success' });
    assert.equal(card.connection.connected, false);
    fixture.unmount();
  }
});

test('Grok read, standalone refresh and mutation merge mixed results by account id without retaining removed identities', async () => {
  for (const mode of ['read', 'refresh', 'mutation']) {
    const fixture = mount();
    const b = { ...account(), id: '234e4567-e89b-42d3-a456-426614174000', label: 'Old B identity' };
    const added = { ...account(), id: '334e4567-e89b-42d3-a456-426614174000', label: 'Added' };
    fixture.render();
    await fixture.settle(ok({ ...connected, accounts: [{ ...account(), label: 'Removed identity' }, b] }));
    let action;
    if (mode === 'read') fixture.render(1);
    else action = fixture.perform(mode === 'refresh' ? 'refresh' : { kind: 'disconnect', id: 'default' });
    const result = { state: 'connected', modelCount: 2, accounts: [{ ...b, state: 'unavailable', label: 'Unreadable B', modelCount: 0 }, added] };
    let card = await fixture.settle(ok(result), mode === 'mutation' ? fixture.updates.at(-1) : fixture.requests.at(-1));
    await action;
    card = fixture.render();
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.accountCount, 2);
    assert.doesNotMatch(JSON.stringify(card.details), /Removed identity/);
    assert.match(JSON.stringify(card.details), /Old B identity/);
    assert.match(JSON.stringify(card.details), /Added/);
    assert.equal(card.description, undefined, 'failed reads cannot advertise an incomplete aggregate model count');
    fixture.render(2);
    card = await fixture.settle(ok({ state: 'connected', modelCount: 7, accounts: [
      { ...b, state: 'unauthorized', label: 'Current B', modelCount: 0 }, { ...added, label: 'Updated', modelCount: 7 },
    ] }));
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.accountCount, 1);
    assert.doesNotMatch(JSON.stringify(card.details), /Old B identity/);
    assert.match(JSON.stringify(card.details), /Current B/);
    assert.match(JSON.stringify(card.details), /Updated/);
    fixture.render(3);
    card = await fixture.settle(ok({ ...unbound, error: 'unavailable' }));
    assert.equal(card.connection.connected, false, 'an authoritative empty list must remove old accounts even when another read failed');
    fixture.unmount();
  }
});

test('Grok initial error entities remain displayable without inventing a connected account', async () => {
  const fixture = mount();
  fixture.render();
  const card = await fixture.settle(ok({ state: 'unavailable', modelCount: 0, accounts: [account('unavailable')] }));
  assert.equal(card.refreshState.phase, 'error');
  assert.equal(card.connection.connected, false);
  assert.match(JSON.stringify(card.details), /Fixture/);
  fixture.unmount();
});

test('Grok ignores old epoch completions before effects, after newer results and after unmount', async () => {
  const fixture = mount();
  fixture.render();
  const oldest = fixture.requests[0];
  fixture.render(1, false);
  let card = await fixture.settle(ok(connected), oldest);
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'pending' });
  assert.equal(card.connection.connected, false);
  const old = fixture.requests.at(-1);
  fixture.render(2);
  card = await fixture.settle(ok(unbound));
  card = await fixture.settle(ok(connected), old);
  assert.deepEqual(card.refreshState, { revision: 2, phase: 'success' });
  assert.equal(card.connection.connected, false);
  fixture.render(3);
  fixture.unmount();
  card = await fixture.settle(ok(connected));
  assert.deepEqual(card.refreshState, { revision: 3, phase: 'pending' });
  assert.equal(card.connection.connected, false);
});

test('Grok late mutations cannot acknowledge or overwrite a new owner refresh', async () => {
  const fixture = mount();
  fixture.render();
  const original = await fixture.settle(ok(connected));
  const removal = original.removeConnection();
  fixture.render(1);
  let card = await fixture.settle(ok(unbound), fixture.updates[0]);
  assert.equal(await removal, false);
  card = fixture.render();
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'pending' });
  assert.equal(card.connection.connected, true);
  assert.equal(await original.removeConnection(), false, 'stale callback must not issue another mutation');
  assert.equal(fixture.updates.length, 1);
  card = await fixture.settle(ok(unbound));
  assert.deepEqual(card.refreshState, { revision: 1, phase: 'success' });
  assert.equal(card.connection.connected, false);
  fixture.unmount();
});

test('Grok owner and standalone reads expire at 20 seconds without admitting late empty results or adapter events', async () => {
  for (const mode of ['owner', 'standalone']) {
    const fixture = mount();
    fixture.render();
    await fixture.settle(ok(connected));
    let refresh;
    if (mode === 'owner') fixture.render(1);
    else refresh = fixture.perform('refresh');
    const expired = fixture.requests.at(-1);
    let card = await fixture.advance(19_999);
    assert.equal(card.refreshState.phase, 'pending');
    card = await fixture.advance(1);
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.connected, true);
    assert.equal(card.connection.busy, false);
    assert.notEqual(card.status, 'checking');
    if (refresh) assert.equal(await refresh, false);
    card = await fixture.settle(ok(unbound), expired);
    assert.equal(card.refreshState.phase, 'error');
    assert.equal(card.connection.connected, true);
    const requests = fixture.requests.length;
    fixture.emit();
    assert.equal(fixture.requests.length, requests, 'late adapter events cannot reopen the expired epoch');
    fixture.render(2);
    card = await fixture.settle(ok(unbound));
    assert.equal(card.refreshState.phase, 'success');
    assert.equal(card.connection.connected, false);
    fixture.unmount();
  }
});

test('Grok releases owner read timers on supersede, completion and unmount', async () => {
  const fixture = mount();
  fixture.render();
  const old = fixture.requests.at(-1);
  assert.equal(fixture.pendingTimers(), 1);
  fixture.render(1);
  assert.equal(fixture.pendingTimers(), 1);
  await setImmediate();
  assert.equal(fixture.render().refreshState.phase, 'pending');
  await fixture.settle(ok(unbound), old);
  assert.equal(fixture.pendingTimers(), 1, 'old completion cannot clear the new deadline');
  await fixture.settle(ok(connected));
  assert.equal(fixture.pendingTimers(), 0);
  fixture.render(2);
  assert.equal(fixture.pendingTimers(), 1);
  fixture.unmount();
  assert.equal(fixture.pendingTimers(), 0);
  const card = await fixture.settle(ok(unbound));
  assert.equal(card.connection.connected, true);
  assert.equal(card.refreshState.phase, 'pending');
});

test('Grok standalone refresh releases replaced read timers and aborts only its local wait on unmount', async () => {
  const fixture = mount();
  fixture.render();
  await fixture.settle(ok(connected));
  fixture.render(1);
  const superseded = fixture.requests.at(-1);
  const refresh = fixture.perform('refresh');
  assert.equal(fixture.pendingTimers(), 1, 'standalone refresh replaces the pending owner read timer');
  await setImmediate();
  assert.equal(fixture.render().refreshState.phase, 'pending');
  await fixture.settle(ok(unbound), superseded);
  assert.equal(fixture.pendingTimers(), 1);
  fixture.unmount();
  assert.equal(fixture.pendingTimers(), 0);
  assert.equal(await refresh, false, 'local wait is canceled even while the remote read remains unresolved');
  const card = await fixture.settle(ok(unbound));
  assert.equal(card.connection.connected, true);
  assert.equal(fixture.pendingTimers(), 0);
});

test('Grok standalone refresh and account mutation keep existing independent busy semantics', async () => {
  const fixture = mount();
  fixture.render();
  await fixture.settle(ok(connected));
  const refresh = fixture.perform('refresh');
  assert.equal(fixture.render().connection.busy, false);
  let card = await fixture.settle(ok({ state: 'unavailable', modelCount: 0, accounts: [account('unavailable')], error: 'unavailable' }));
  assert.equal(await refresh, false);
  assert.equal(card.refreshState.phase, 'error');
  assert.equal(card.connection.connected, true);
  card = fixture.render(1);
  const superseded = fixture.requests.at(-1);
  assert.equal(fixture.pendingTimers(), 1);
  const removal = card.removeConnection();
  assert.equal(fixture.pendingTimers(), 0, 'mutation releases the read it supersedes, not its own operation');
  assert.equal(fixture.render().connection.busy, true);
  assert.equal((await fixture.advance(30_000)).connection.busy, true, 'credential mutation has no read deadline');
  card = await fixture.settle(ok(unbound), fixture.updates.at(-1));
  assert.equal(await removal, true);
  card = fixture.render();
  assert.equal(card.connection.busy, false);
  assert.equal(card.connection.connected, false);
  card = await fixture.settle(ok(connected), superseded);
  assert.equal(card.connection.connected, false);
  fixture.unmount();
  const standalone = mount();
  assert.equal(standalone.render(0, true, true).type, 'section');
  assert.equal(standalone.requests[0].probe, false);
  standalone.unmount();
});
