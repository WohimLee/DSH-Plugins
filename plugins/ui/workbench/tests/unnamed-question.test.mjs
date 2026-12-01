import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({ entryPoints: [new URL('../src/client/conversation/unnamed-question-register.tsx', import.meta.url).pathname],
  bundle: true, write: false, platform: 'node', format: 'esm', external: ['react', 'react/jsx-runtime'] });
let source = built.outputFiles[0].text;
for (const id of ['react/jsx-runtime', 'react']) source = source.replaceAll(`from "${id}"`, `from ${JSON.stringify(import.meta.resolve(id))}`);
const { registerUnnamedQuestionCoexist } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function fixture({ ready = true, kind = 'question', intent, keyed = false } = {}) {
  const statusListeners = new Set(), carrierListeners = new Set(), wrappers = new Map();
  let dock, closed = false, entryListener, dockRemoved = 0, delegateCount = 0, dismissCount = 0;
  const nativeCards = [];
  const notify = () => { for (const fn of [...statusListeners]) fn(); };
  const native = { kind, key: 'native-unnamed', sessionId: 's', callId: keyed ? 'real' : undefined,
    dismissal: keyed ? 'hide' : 'cancel', review: undefined,
    questions: [{ id: 'q', question: 'Choose', ...(intent === undefined ? {} : { intent }) }],
    getSnapshot: () => ({ closed, channel: 'waterfall' }),
    subscribe: fn => { carrierListeners.add(fn); return () => carrierListeners.delete(fn); },
    liveKeys: () => ['native-unnamed', 'other-native-draft'],
    delegate: () => { delegateCount++; }, dismiss: async () => { dismissCount++; }, answer: async answer => answer,
  };
  nativeCards.push(native);
  const entry = { locale: 'question', component: () => null, store: { draftKey: native.key },
    select: p => nativeCards.includes(p.pendingInteraction) ? p.pendingInteraction : null,
    inject: () => ({ keyedHooks: { questionCard: key => key === native.key ? native : undefined }, nativeAction: true }),
  };
  const current = () => [...wrappers.values()].at(-1)?.pending ?? nativeCards.at(-1);
  const ctx = {
    uiSession: {
      registerPendingInteraction: priority => (pending, delegate) => {
        assert.equal(priority(pending), 1.25);
        wrappers.set(pending.key, { pending, delegate }); notify();
        return () => { wrappers.delete(pending.key); notify(); };
      },
      sessionStatus: { getSnapshot: () => new Map([['s', { pendingInteraction: current() }]]),
        subscribe: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); } },
    },
    slots: { entries: () => ready ? [entry] : [], subscribe: (_key, listener) => { entryListener = listener; return () => {}; },
      inject: (_key, fn) => fn(), register(options, component) { dock = { options, component }; return () => { dockRemoved++; }; } },
    // Intentionally NO remote or sessions service: display-only composition
    // must never subscribe to a Remote waterfall or resolve request identity.
    effect: () => {},
  };
  const dispose = registerUnnamedQuestionCoexist(ctx);
  return { ctx, native, entry, dispose, current, wrappers, statusListeners, carrierListeners,
    get dock() { return dock; }, get delegateCount() { return delegateCount; }, get dismissCount() { return dismissCount; },
    get dockRemoved() { return dockRemoved; },
    presentation() {
      const tree = dock.component({ sessionId: 's', useSessionStatus: select => select(ctx.uiSession.sessionStatus.getSnapshot()) });
      return tree?.props.children.props.matched;
    },
    close() { closed = true; nativeCards.splice(nativeCards.indexOf(native), 1); for (const fn of [...carrierListeners]) fn(); notify(); },
    setReady(value) { ready = value; entryListener(); },
  };
}

test('display wrapper restores composer without touching original carrier, request or draft key', () => {
  const f = fixture();
  const display = f.current();
  assert.notEqual(display, f.native);
  assert.equal(display.kind, 'question');
  assert.equal(f.entry.select({ pendingInteraction: display }), null, 'unbranded identity declines native question chain');
  assert.equal(f.presentation(), f.native, 'exact native carrier reaches native component');
  assert.equal(f.presentation().key, 'native-unnamed', 'draft key is never rewritten');
  assert.equal(f.dock.options.store, f.entry.store);
  assert.equal(f.dock.options.inject, f.entry.inject, 'original keyed hook face is unchanged');
  assert.equal(f.dock.options.inject().keyedHooks.questionCard(f.native.key), f.native);
  assert.equal(f.dock.options.children, undefined);
  assert.equal(f.delegateCount, 0);
  assert.equal(f.dismissCount, 0);
  f.dispose();
});

test('unload only removes display wrapper and immediately re-elects still-live native question', () => {
  const f = fixture();
  f.dispose(); f.dispose();
  assert.equal(f.current(), f.native);
  assert.equal(f.native.getSnapshot().closed, false);
  assert.equal(f.native.getSnapshot().channel, 'waterfall');
  assert.equal(f.delegateCount, 0);
  assert.equal(f.dismissCount, 0);
  assert.equal(f.wrappers.size, 0);
  assert.equal(f.statusListeners.size, 0);
  assert.equal(f.carrierListeners.size, 0);
  assert.equal(f.dockRemoved, 1);
});

test('native close, answer and abort lifecycle remove wrapper through original closed source', async () => {
  for (const outcome of ['answer', 'cancel', 'abort']) {
    const f = fixture();
    const carrier = f.presentation();
    if (outcome === 'answer') assert.deepEqual(await carrier.answer({ answers: [] }), { answers: [] });
    if (outcome === 'cancel') await carrier.dismiss();
    f.close(); await flush();
    assert.equal(f.wrappers.size, 0);
    assert.equal(f.carrierListeners.size, 0);
    assert.equal(f.delegateCount, 0);
    assert.equal(f.dismissCount, outcome === 'cancel' ? 1 : 0, 'only user Close invokes native dismissal');
    f.dispose();
  }
});

test('pending-domain handoff releases only display seat without recapturing or delegating native request', async () => {
  const f = fixture();
  await [...f.wrappers.values()][0].delegate();
  await flush();
  assert.equal(f.current(), f.native);
  assert.equal(f.wrappers.size, 0);
  assert.equal(f.delegateCount, 0);
  assert.equal(f.dismissCount, 0);
  assert.equal(f.native.getSnapshot().closed, false);
  f.dispose();
});

test('no native renderer means no wrapper; late activation and removal restore native seat', () => {
  const f = fixture({ ready: false });
  assert.equal(f.current(), f.native);
  assert.equal(f.wrappers.size, 0);
  f.setReady(true);
  assert.equal(f.presentation(), f.native);
  assert.equal(f.wrappers.size, 1);
  f.setReady(false);
  assert.equal(f.current(), f.native);
  assert.equal(f.wrappers.size, 0);
  assert.equal(f.delegateCount, 0);
  f.dispose();
});

test('approval, plan review, other intent and named ordinary questions remain native', () => {
  for (const config of [{ kind: 'approval' }, { kind: 'plan-review', intent: { kind: 'plan-review' } },
    { intent: { kind: 'other' } }, { keyed: true }]) {
    const f = fixture(config);
    assert.equal(f.current(), f.native);
    assert.equal(f.wrappers.size, 0);
    assert.equal(f.delegateCount, 0);
    f.dispose();
  }
});
