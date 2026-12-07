import test from 'node:test';
import assert from 'node:assert/strict';
import { createTreeStore } from '../lib/client/workspace/store.js';
import { acknowledgeForegroundNotification } from '../lib/client/workspace/notifications.js';
import { defaultSection, emptyTree, moveProject, moveSession, placeSession, projectGroups, readTree, sessionGroups, ungrouped }
  from '../lib/client/workspace/tree.js';

test('moving a project preserves nested children across sections and rejects ancestry loops', () => {
  const second = 'section:second';
  const ids = ['root', 'child', 'grandchild', 'peer'];
  const initial = emptyTree();
  initial.sections.push({ id: second, title: 'Second' });
  let tree = moveProject(initial, 'child', 'root', ids);
  tree = moveProject(tree, 'grandchild', 'child', ids);
  assert.equal(moveProject(tree, 'root', 'grandchild', ids), tree);
  tree = moveProject(tree, 'root', second, ids);
  const restored = projectGroups(readTree(JSON.parse(JSON.stringify(tree))), ids);
  assert.deepEqual(restored.get(defaultSection), ['peer']);
  assert.deepEqual(restored.get(second), ['root']);
  assert.deepEqual(restored.get('root'), ['child']);
  assert.deepEqual(restored.get('child'), ['grandchild']);
});

test('cross-project chat placement is unique and unpin leads only the non-pinned group', () => {
  const projects = [{ id: 'one', sessionIds: ['one-a', 'one-b'] }, { id: 'two', sessionIds: ['two-a', 'two-b'] }];
  const sessions = [{ id: 'one-a', updatedAt: 1 }, { id: 'one-b', updatedAt: 2 }, { id: 'two-a', updatedAt: 3 }, { id: 'two-b', updatedAt: 4 }];
  const pinned = new Set(['two-a', 'two-b']);
  let tree = moveSession(emptyTree(), 'one-a', 'two', ['two-b', 'two-a'], pinned);
  assert.deepEqual(sessionGroups(tree, projects, sessions, pinned).get('one'), ['one-b']);
  assert.deepEqual(sessionGroups(tree, projects, sessions, pinned).get('two'), ['two-b', 'two-a', 'one-a']);
  pinned.delete('two-a');
  tree = placeSession(tree, 'two-a', 'two', ['two-b', 'two-a', 'one-a'], pinned, undefined, true);
  assert.deepEqual(sessionGroups(tree, projects, sessions, pinned).get('two'), ['two-b', 'two-a', 'one-a']);
});

test('Bridge placement is only a fallback for registered projects', () => {
  const ids = ['local', 'local-recents', 'native', 'bridge', 'missing', 'unmapped'];
  const sessions = ids.map(id => ({ id, updatedAt: 1 }));
  const projects = [{ id: 'native-project', sessionIds: ['local', 'local-recents', 'native'] },
    { id: 'local-project', sessionIds: [] }, { id: 'bridge-project', sessionIds: [] }];
  const tree = { ...emptyTree(), sessionProjects: { local: 'local-project', 'local-recents': ungrouped } };
  const placements = new Map(ids.slice(0, 4).map(id => [id, 'bridge-project']));
  placements.set('missing', 'deleted-project');
  const groups = sessionGroups(tree, projects, sessions, new Set(), placements);
  assert.deepEqual(groups.get('local-project'), ['local']);
  assert.deepEqual(groups.get('native-project'), ['native']);
  assert.deepEqual(groups.get('bridge-project'), ['bridge']);
  assert.deepEqual(groups.get(ungrouped), ['local-recents', 'missing', 'unmapped']);
  assert.deepEqual(sessionGroups(tree, projects, sessions, new Set()).get(ungrouped),
    ['local-recents', 'bridge', 'missing', 'unmapped']);
});

test('live user activity advances only the affected chat within its pin group and survives reopening the store', () => {
  const storage = new Map();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } });
  const ids = ['p1', 'p2', 'a', 'b', 'c'];
  let byId = Object.fromEntries(ids.map((id, updatedAt) => [id, { id, updatedAt,
    projectionValues: { workbenchNotifications: { reply: -1, replyAt: -1, goal: -1, goalAt: -1 } } }]));
  const listeners = new Set();
  const disposers = [];
  const project = { id: 'group', sessionIds: ids };
  const pins = new Set(['p1', 'p2']);
  const statusListeners = new Set();
  let status = new Map();
  const changeStatus = (id, running, completionUnread) => {
    status = new Map(status).set(id, { running, completionUnread });
    for (const listener of statusListeners) listener();
  };
  const ctx = {
    uiSession: { sessionStatus: { getSnapshot: () => status, subscribe: fn => {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    } } },
    sessions: { list: { getSnapshot: () => ({ ids, byId }),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: project.id, sessionIds: ids }], pinnedSessionIds: [...pins] }) } },
    effect(run) { disposers.push(run()); },
  };
  const update = (id, patch) => {
    byId = { ...byId, [id]: { ...byId[id], ...patch } };
    for (const listener of listeners) listener();
  };
  const order = store => sessionGroups(store.getSnapshot(), [project], Object.values(byId), pins).get('group');
  try {
    const store = createTreeStore(ctx);
    store.update(state => ({ ...state, sessions: { group: ['p1', 'p2', 'a', 'b', 'c'] } }));
    update('c', { retainedBy: { mainView: 1 }, title: 'Retained and renamed' });
    assert.deepEqual(order(store), ['p1', 'p2', 'a', 'b', 'c']);
    changeStatus('b', false, false);
    assert.deepEqual(store.getSnapshot().unread ?? [], []);
    changeStatus('b', true, false);
    update('b', { projectionValues: { workbenchNotifications: { reply: 9, replyAt: 1, goal: -1, goalAt: -1 } } });
    changeStatus('b', false, true);
    assert.deepEqual(store.getSnapshot().unread, ['b']);
    changeStatus('b', true, false);
    assert.deepEqual(store.getSnapshot().unread, ['b'], 'a new run hides but does not clear unread');
    changeStatus('b', false, true);
    update('b', { retainedBy: { mainView: 1 } });
    changeStatus('b', false, false);
    assert.deepEqual(store.getSnapshot().unread, ['b'], 'passive restoration does not acknowledge the reply');
    store.update(state => ({ ...state, unread: [] }));
    store.update(state => ({ ...state, unread: ['b'] }));
    changeStatus('b', true, false);
    assert.deepEqual(store.getSnapshot().unread, ['b'], 'a manual unread survives running even in the foreground');
    update('c', { updatedAt: 20 });
    assert.deepEqual(order(store), ['p1', 'p2', 'c', 'a', 'b']);
    update('p2', { updatedAt: 21 });
    assert.deepEqual(order(store), ['p2', 'p1', 'c', 'a', 'b']);
    for (const dispose of disposers.splice(0).reverse()) dispose();
    assert.equal(listeners.size, 0);
    const reopened = createTreeStore(ctx);
    assert.deepEqual(order(reopened), ['p2', 'p1', 'c', 'a', 'b']);
    assert.deepEqual(reopened.getSnapshot().unread, ['b'], 'manual unread survived reopening the store');
  } finally {
    for (const dispose of disposers) dispose();
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});


test('first replies use both list and exact projections without treating native completion as a reply', async () => {
  const effects = [];
  const observable = initial => {
    let value = initial;
    const listeners = new Set();
    return { getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      publish(next) { value = next; for (const fn of listeners) fn(); } };
  };
  const list = observable({ phase: 'ready', ids: [], byId: {} });
  const statuses = observable(new Map());
  const calls = [];
  const value = (reply, replyAt) => ({ workbenchNotifications: { reply, replyAt, goal: -1, goalAt: -1 } });
  const ctx = { sessions: { list }, uiSession: { sessionStatus: statuses }, remote: { session: {
    async projections({ sessionId }, signal) {
      calls.push(sessionId);
      assert.equal(signal.aborted, false);
      return { ok: true, value: { kind: 'sequenced', values: value(27, Date.now()) } };
    },
  } }, effect(run) { effects.push(run()); } };
  try {
    const store = createTreeStore(ctx);
    const ids = ['fresh-row', 'missing-key', 'old-failure'];
    list.publish({ phase: 'ready', ids, byId: {
      'fresh-row': { id: 'fresh-row', projectionValues: value(19, Date.now()) },
      'missing-key': { id: 'missing-key' },
      'old-failure': { id: 'old-failure', projectionValues: value(9, Date.now() - 60_000) },
    }, projectionsBySession: { 'fresh-row': { state: 'ready', values: value(-1, -1) } } });
    assert.deepEqual(store.getSnapshot().unread, ['fresh-row']);
    statuses.publish(new Map(ids.map(id => [id, { completionUnread: true }])));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['missing-key']);
    assert.deepEqual(store.getSnapshot().unread, ['fresh-row', 'missing-key']);
    assert.equal(store.getSnapshot().notificationCursors['missing-key'].reply, 27);
  } finally {
    for (const dispose of effects.reverse()) dispose();
  }
});


test('a delayed foreground reply keeps its classification after repeated panel switches', () => {
  const effects = [];
  const sourceListeners = new Set();
  const panelListeners = new Set();
  const id = 'retained';
  let row = { id, retainedBy: { mainView: 1 } };
  let panel = { activePanelId: null };
  const now = Date.now;
  let clock = 1_000;
  Date.now = () => clock;
  try {
    const store = createTreeStore({ effect(run) { effects.push(run()); }, sessions: { list: {
      getSnapshot: () => ({ phase: 'ready', ids: [id], byId: { [id]: row } }),
      subscribe(fn) { sourceListeners.add(fn); return () => sourceListeners.delete(fn); },
    } }, layout: { panelInfo: { getSnapshot: () => panel,
      subscribe(fn) { panelListeners.add(fn); return () => panelListeners.delete(fn); },
    } }, uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } } });
    // The first Home observation comes from the mounted/painted reply seat, not retention.
    store.update(state => acknowledgeForegroundNotification(state, id, 18, false));
    for (const activePanelId of ['plugins', null, 'scheduled']) {
      clock += 100;
      panel = { activePanelId };
      for (const fn of panelListeners) fn();
    }
    const reply = (seq, replyAt) => {
      row = { ...row, projectionValues: { workbenchNotifications: { reply: seq, replyAt, goal: -1, goalAt: -1 } } };
      for (const fn of sourceListeners) fn();
    };
    reply(18, 1050); // committed during the first Home interval
    assert.deepEqual(store.getSnapshot().unread ?? [], []);
    reply(19, 1150); // committed during Plugins, not Home
    assert.deepEqual(store.getSnapshot().unread, [id]);
  } finally {
    Date.now = now;
    for (const dispose of effects.reverse()) dispose();
  }
});
