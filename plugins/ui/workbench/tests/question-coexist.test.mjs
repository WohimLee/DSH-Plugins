import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

// Compile only the owned prototype in memory: never touch shared lib outputs.
const built = await build({ entryPoints: [new URL('../src/client/conversation/question-coexist.tsx', import.meta.url).pathname], bundle: true, write: false, platform: 'node', format: 'esm', external: ['react', 'react/jsx-runtime'] });
// Use a file-local import map replacement so React resolves from this package,
// while the in-memory module still has no filesystem/build side effects.
let source = built.outputFiles[0].text;
for (const name of ['react/jsx-runtime', 'react']) {
  source = source.replaceAll(`from "${name}"`, `from ${JSON.stringify(import.meta.resolve(name))}`);
}
const { QuestionCoexist, authorizedComposerBar, matchOrdinaryQuestion } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const controllerBuild = await build({ entryPoints: [new URL('../src/client/conversation/question-coexist-register.tsx', import.meta.url).pathname], bundle: true, write: false, platform: 'node', format: 'esm', external: ['react', 'react/jsx-runtime'] });
let controllerSource = controllerBuild.outputFiles[0].text;
for (const name of ['react/jsx-runtime', 'react']) controllerSource = controllerSource.replaceAll(`from "${name}"`, `from ${JSON.stringify(import.meta.resolve(name))}`);
const { registerQuestionCoexist } = await import(`data:text/javascript;base64,${Buffer.from(controllerSource).toString('base64')}`);

function fixture() {
  const core = new SlotCore();
  core.registerFactory({ name: 'conversation.content', scope: 'session-maybe', children: {
    'conversation.composer': { kind: 'chain', scope: 'session' },
    'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
    'conversation.input.dock': { kind: 'list', scope: 'session' },
  } }, () => null);
  return core;
}
const elect = (core, owner) => core.entriesOfSlot('conversation.composer').find(entry => entry.select(owner) !== null);

test('declining a higher-priority chain entry does not shadow the native question entry', () => {
  const core = fixture();
  const native = () => null;
  core.register({ name: 'conversation.composer', select: p => p.pendingInteraction?.kind === 'question' ? p.pendingInteraction : null }, native);
  const off = core.register({ name: 'conversation.composer', priority: -100, select: () => null }, () => null);
  assert.equal(core.entriesOfSlot('conversation.composer').length, 2);
  assert.equal(elect(core, { pendingInteraction: { kind: 'question' } }).component, native);
  off();
  assert.equal(elect(core, { pendingInteraction: { kind: 'question' } }).component, native);
});

test('chain cannot redeclare content-owned bar and native-bar shadow cannot redeclare toolbar children', () => {
  const core = fixture();
  assert.throws(() => core.register({ name: 'conversation.composer', select: () => ({}), children: {
    'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
  } }, () => null), /already declared/);
  core.register({ name: 'conversation.composer.bar', children: {
    'conversation.input.model': { kind: 'single', scope: 'session' },
  } }, () => null);
  assert.throws(() => core.register({ name: 'conversation.composer.bar', priority: -100, children: {
    'conversation.input.model': { kind: 'single', scope: 'session' },
  } }, () => null), /already declared/);
});

test('bar is not a reusable factory; the only native factory is the entire content occurrence', () => {
  const core = fixture();
  assert.equal(core.factory('conversation.composer.bar'), undefined);
  assert.ok(core.factory('conversation.content'));
});

test('ordinary-question matcher calls original selector but never claims approval or plan review', () => {
  let calls = 0;
  const pending = { kind: 'question', key: 'owned-by-native' };
  const entry = { select: owner => { calls++; return owner.pendingInteraction; } };
  assert.equal(matchOrdinaryQuestion(entry, { pendingInteraction: pending }), pending);
  assert.equal(matchOrdinaryQuestion(entry, { pendingInteraction: { kind: 'plan-review' } }), null);
  assert.equal(matchOrdinaryQuestion(entry, { pendingInteraction: { kind: 'approval' } }), null);
  assert.equal(calls, 1);
});

test('keyed ordinary carrier hides without cancelling; wrapper preserves pending and teardown reveals native', async () => {
  const carrierListeners = new Set(), statusListeners = new Set();
  let closed = false, hidden = 0, revealed = 0, wrapper, registered;
  const carrier = { kind: 'question', key: 'native:q1', sessionId: 's1', callId: 'c1', dismissal: 'hide', questions: [{ question: 'Question' }], review: undefined,
    liveKeys: () => ['native:q1'], getSnapshot: () => ({ closed }), subscribe: fn => { carrierListeners.add(fn); return () => carrierListeners.delete(fn); },
    dismiss: async () => { hidden++; } };
  const native = { locale: 'question', component: () => null, select: p => p.pendingInteraction === carrier ? carrier : null, store: {}, inject: () => ({ keyedHooks: {} }) };
  const ctx = {
    uiSession: {
      registerPendingInteraction: precedence => (p, _delegate) => { assert.ok(precedence(p) > 0 && precedence(p) < 1); wrapper = p; return () => { wrapper = undefined; }; }, 
      sessionStatus: { getSnapshot: () => new Map([['s1', { pendingInteraction: wrapper ?? carrier }]]), subscribe: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); } },
    },
    slots: { entries: () => [native], subscribe: () => () => {}, inject: (_key, fn) => fn(), register(opts, component) { assert.equal(this, ctx.slots, 'register retains the caller service receiver'); registered = { opts, component }; return () => {}; } },
    get: () => ({ reveal: () => { revealed++; return true; } }), effect: () => {},
  };
  const dispose = registerQuestionCoexist(ctx);
  await Promise.resolve();
  assert.equal(hidden, 1);
  assert.equal(wrapper.kind, 'question');
  assert.notEqual(wrapper, carrier);
  assert.equal(native.select({ pendingInteraction: wrapper }), null, 'resident composer can win again');
  assert.equal(registered.opts.store, native.store, 'framework shares original native draft handle');
  assert.deepEqual(registered.opts.inject().keyedHooks, native.inject().keyedHooks, 'native keyed countdown source remains attached');
  assert.equal(typeof registered.opts.inject().hooks.coexistRevision.subscribe, 'function');
  assert.equal(registered.opts.children, undefined, 'no duplicated native child declaration');
  dispose();
  assert.equal(revealed, 1);
  assert.equal(wrapper, undefined);
  assert.equal(statusListeners.size, 0);
  assert.equal(carrierListeners.size, 0);
  dispose();
  assert.equal(revealed, 1);
  const disposeClose = registerQuestionCoexist(ctx);
  const dockTree = registered.component({ sessionId: 's1', useCoexistRevision: select => select(0), useSessionStatus: select => select(new Map([['s1', { pendingInteraction: wrapper }]])) });
  const delegated = dockTree.props.children;
  await delegated.props.matched.dismiss();
  assert.equal(wrapper, undefined, 'Close withdraws the wrapper without cancelling original request');
  assert.equal(revealed, 1, 'Close does not reopen native panel');
  disposeClose();
  assert.equal(revealed, 1);
  const disposeClosed = registerQuestionCoexist(ctx);
  closed = true;
  for (const fn of [...carrierListeners]) fn();
  assert.equal(wrapper, undefined);
  disposeClosed();
  assert.equal(revealed, 1, 'settled carrier is never reopened');
});

test('multiple native cards preserve newest-first and explicit reveals despite another idle session', async () => {
  const statusListeners = new Set(), nativeCards = [], wrappers = new Map(), carriers = [];
  let precedence;
  const notify = () => { for (const fn of [...statusListeners]) fn(); };
  const current = () => nativeCards.at(-1) ?? [...wrappers.values()].sort((a, b) => precedence(a) - precedence(b)).at(-1);
  for (let i = 0; i < 2; i++) {
    const key = `q${i}`;
    const carrier = { kind: 'question', key, sessionId: 's', callId: `c${i}`, dismissal: 'hide', questions: [{}], review: undefined,
      liveKeys: () => carriers.map(c => c.key), getSnapshot: () => ({ closed: false }), subscribe: () => () => {},
      dismiss: async () => { nativeCards.splice(nativeCards.indexOf(carrier), 1); notify(); } };
    carriers.push(carrier); nativeCards.push(carrier);
  }
  const native = { locale: 'question', component: () => null, select: p => nativeCards.includes(p.pendingInteraction) ? p.pendingInteraction : null, store: {}, inject: () => ({}) };
  const ctx = { uiSession: {
    registerPendingInteraction: p => { precedence = p; return wrapper => { wrappers.set(wrapper.key, wrapper); notify(); return () => { wrappers.delete(wrapper.key); notify(); }; }; },
    sessionStatus: { getSnapshot: () => new Map([['s', { pendingInteraction: current() }], ['idle-session', { pendingInteraction: undefined }]]), subscribe: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); } },
  }, slots: { entries: () => [native], subscribe: () => () => {}, inject: (_key, fn) => fn(), register: () => () => {} }, get: () => ({ reveal: () => true }), effect: () => {} };
  const dispose = registerQuestionCoexist(ctx);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(nativeCards.length, 0);
  assert.equal(wrappers.size, 2);
  assert.equal(current().key, 'workbench:q1');
  nativeCards.push(carriers[0]); notify();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(current().key, 'workbench:q0', 'explicitly revealing an older carrier makes it newest, not its creation index');
  assert.ok([...wrappers.values()].every(w => precedence(w) > 0 && precedence(w) < 1), 'native question still wins for discovery and native approval/plan ordering remains');
  dispose(); assert.equal(wrappers.size, 0);
});

test('native question plugin late activation/removal replaces dock and clears subscriptions', () => {
  let entries = [], nativeChanged, registrations = 0, removals = 0, stopped = 0;
  const native = { locale: 'question', component: () => null, select: () => null, store: {}, inject: () => ({}) };
  const ctx = {
    uiSession: { registerPendingInteraction: () => () => () => {}, sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { entries: () => entries, subscribe: (_key, fn) => { nativeChanged = fn; return () => { stopped++; }; },
      inject: (_key, fn) => fn(), register: () => { registrations++; return () => { removals++; }; } },
    effect: () => {},
  };
  const dispose = registerQuestionCoexist(ctx);
  assert.equal(registrations, 0);
  entries = [native]; nativeChanged();
  assert.equal(registrations, 1);
  nativeChanged(); assert.equal(registrations, 1, 'stable entry does not churn store');
  entries = []; nativeChanged();
  assert.equal(removals, 1);
  entries = [{ ...native }]; nativeChanged();
  assert.equal(registrations, 2);
  dispose(); assert.equal(removals, 2); assert.equal(stopped, 1);
});

test('authorized callback prototype composes card above one native bar without mutating owner', () => {
  const calls = [];
  const renderBar = authorizedComposerBar({ renderSlot: (key, owner) => {
    calls.push({ key, owner });
    return createElement('div', { 'data-native-bar': '' }, 'native');
  } });
  const bar = { variant: 'composer', occurrence: 'main', blocked: { reason: 'choose model' } };
  const html = renderToStaticMarkup(createElement(QuestionCoexist, { question: createElement('section', {}, 'question'), bar, renderBar }));
  assert.ok(html.indexOf('<section>question</section>') < html.indexOf('data-native-bar'));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { key: 'conversation.composer.bar', owner: bar });
  assert.equal(calls[0].owner, bar);
});
