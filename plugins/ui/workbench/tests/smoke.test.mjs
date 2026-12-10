import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';
import * as plugin from '../lib/index.js';

test('Host service declares its required host dependencies', () => {
  assert.deepEqual(plugin.inject, ['typert', 'sessionController', 'workingDirectory', 'sessionPersistence', 'agents', 'sessions', 'workspaceRegistry', 'sessionProjections']);
  assert.equal(typeof plugin.apply, 'function');
});

test('Client factory preserves native slot owners; disposal restores native navigation and chat renderers', async () => {
  let record;
  vm.runInNewContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    AbortController, crypto: globalThis.crypto,
    window: { __ModuleLoader__: { load(value) { record = value; } }, addEventListener() {}, removeEventListener() {} },
  });
  assert.equal(record.id, 'dsh-workbench');
  const require = createRequire(import.meta.url);
  const client = record.factory(id => id === '@deepseek-ai/dsh-client-ui-primitives'
    ? { languageForPath: () => undefined, useCodeHighlighter: () => () => undefined }
    : require(id));
  const core = new SlotCore();
  const NativeFrame = () => null, NativeSidebar = () => null, NativeBrand = () => null;
  const NativeSettings = () => null, NativeWorkspace = () => null;
  core.register({ name: 'root', children: {
    sidebar: { kind: 'single', scope: 'root' },
    main: { kind: 'keyed', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
    'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
    'conversation.chat.node': { kind: 'keyed', scope: 'session' },
    'conversation.input.left': { kind: 'list', scope: 'session' },
    'conversation.hero.frame': { kind: 'hoc', scope: 'root' },
    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
    'sidebar.right.tab.guide': { kind: 'chain', scope: 'session' },
    'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
  } }, NativeFrame);
  core.register({ name: 'sidebar', children: {
    'sidebar.brand.name': { kind: 'single', scope: 'root' },
    'sidebar.workspaces': { kind: 'single', scope: 'root' },
    'sidebar.settings': { kind: 'single', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.session.action': { kind: 'hoc', scope: 'root' },
    'sidebar.footer.action': { kind: 'list', scope: 'root' },
  } }, NativeSidebar);
  const NativeUserImages = () => null, NativeReply = () => null, NativeTrigger = () => null, NativeTool = () => null;
  core.register({ name: 'conversation.chat.node', key: 'question-reply' }, NativeReply);
  core.register({ name: 'conversation.chat.node', key: 'tool-call' }, NativeTool);
  core.register({ name: 'conversation.chat.node', key: 'turn-trigger', locale: 'chat' }, NativeTrigger);
  const NativeTurnTail = () => null;
  core.register({ name: 'conversation.chat.node', key: 'turn-tail', children: {
    'conversation.chat.turnTail': { kind: 'list', scope: 'session' },
  } }, NativeTurnTail);
  const chatEntry = key => core.entriesOfSlot('conversation.chat.node').find(entry => entry.options.key === key)?.component;
  core.registerFactory({ name: 'conversation.chat.user.content', scope: 'session', locale: 'chat', children: {
    'conversation.chat.user.images': { kind: 'single', scope: 'session' },
  } }, NativeFrame);
  core.register({ name: 'conversation.chat.user.images', priority: 100 }, NativeUserImages);
  core.register({ name: 'sidebar.brand.name' }, NativeBrand);
  core.register({ name: 'sidebar.settings' }, NativeSettings);
  core.register({ name: 'sidebar.workspaces' }, NativeWorkspace);
  const list = { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} };
  const cleanups = [];
  const events = new Map();
  const ctx = {
    on(name, listener) {
      const listeners = events.get(name) ?? new Set();
      events.set(name, listeners);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} },
      registerPendingInteraction: () => () => () => {} },
    inject(names, callback) {
      if (names.includes('remote.workbenchSessions')) callback(ctx);
      return { async dispose() {} };
    },
    remote: { $mount: async () => async () => {} },
    remoteAccess: { whenAccess: () => () => {} },
    effect(fn) { const off = fn(); if (typeof off === 'function') cleanups.push(off); return off; },
    slots: {
      entries: name => core.entries(name),
      entriesOfSlot: name => core.entriesOfSlot(name),
      subscribe: (name, fn) => core.subscribe(name, fn),
      inject(_name, fn) { const off = fn(); if (typeof off === 'function') cleanups.push(off); return off ?? (() => {}); },
      register(options, component) { const off = core.register(options, component); cleanups.push(off); return off; },
    },
    locale: { register: () => () => {}, subscribe: () => () => {}, bind: () => key => key },
    layout: { selectPanel() {} },
    sidebarRight: { mounted: { getSnapshot: () => undefined, subscribe: () => () => {} } },
    sidebarRightTabs: { register: () => () => {}, entries: () => [], guide: () => [], subscribe: () => () => {} },
    uiWorkspace: { startSession() {}, openSession() {} },
    uiConversation: { events: { register: () => () => {} } },
    workspaces: { list },
    sessions: { list },
  };
  try {
    const off = await client.apply(ctx);
    cleanups.push(off);
    assert.equal(core.entriesOfSlot('root')[0].component, NativeFrame);
    assert.equal(core.entriesOfSlot('sidebar')[0].component, NativeSidebar);
    assert.equal(core.entriesOfSlot('sidebar.settings')[0].component, NativeSettings);
    assert.notEqual(core.entriesOfSlot('sidebar.workspaces')[0].component, NativeWorkspace);
    assert.notEqual(core.entriesOfSlot('sidebar.brand.name')[0].component, NativeBrand);
    assert.equal(core.entriesOfSlot('shell.overlay').length, 1);
    assert.equal(core.entriesOfSlot('main')[0].options.key, 'dsh-workbench:servers');
    assert.equal(core.entriesOfSlot('sidebar.panellist')[0].options.id, 'dsh-workbench:servers');
    assert.equal(core.entriesOfSlot('conversation.input.left')[0].options.id, 'dsh-workbench:local-file-preview');
    assert.notEqual(core.entriesOfSlot('conversation.chat.user.images')[0].component, NativeUserImages);
    assert.equal(typeof chatEntry('question-reply'), 'function');
    assert.notEqual(chatEntry('question-reply'), NativeReply);
    assert.notEqual(chatEntry('turn-trigger'), NativeTrigger);
    assert.equal(chatEntry('tool-call'), NativeTool);
    assert.equal(chatEntry('turn-tail'), NativeTurnTail);
    assert.equal(typeof chatEntry('workbench-dispatched-chats'), 'function');
    assert.equal(core.entriesOfSlot('conversation.chat.turnTail').length, 1);
    assert.ok(core.entriesOfSlot('conversation.session.header.utilities').some(entry => entry.options.id === 'dsh-workbench:foreground-read'));
    assert.ok(events.get('connection/reset')?.size > 0, 'Summary owns an explicit connection invalidation listener');
  } finally { for (const off of cleanups.reverse()) await off(); }
  for (const slot of ['main', 'sidebar.panellist', 'shell.overlay', 'sidebar.session.action', 'conversation.session.header.utilities', 'conversation.hero.frame', 'sidebar.right.tab.guide', 'sidebar.right.pane.tab.title', 'conversation.input.left']) {
    assert.equal(core.entriesOfSlot(slot).length, 0);
  }
  assert.equal(core.entriesOfSlot('sidebar.brand.name')[0].component, NativeBrand);
  assert.equal(core.entriesOfSlot('sidebar.workspaces')[0].component, NativeWorkspace);
  assert.equal(core.entriesOfSlot('sidebar.settings')[0].component, NativeSettings);
  assert.equal(core.entriesOfSlot('conversation.chat.user.images')[0].component, NativeUserImages);
  assert.equal(chatEntry('question-reply'), NativeReply);
  assert.equal(chatEntry('turn-trigger'), NativeTrigger);
  assert.equal(chatEntry('tool-call'), NativeTool);
  assert.equal(chatEntry('turn-tail'), NativeTurnTail);
  assert.equal(chatEntry('workbench-dispatched-chats'), undefined);
  assert.equal(core.entriesOfSlot('conversation.chat.turnTail').length, 0);
  assert.ok([...events.values()].every(listeners => listeners.size === 0), 'unload releases Summary connection listeners');
});
