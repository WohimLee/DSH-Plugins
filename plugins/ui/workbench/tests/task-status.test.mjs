import { strict as assert } from 'node:assert';
import test from 'node:test';
import { runningTaskSessions, taskCompletionUnread } from '../lib/client/workspace/task-status.js';

test('live nested subagents keep ancestors running without counting ordinary created chats', () => {
  const sessions = { ids: ['parent', 'ordinary'], byId: {
    parent: { id: 'parent', running: false },
    child: { id: 'child', origin: 'subagent', parentId: 'parent', running: false },
    grandchild: { id: 'grandchild', origin: 'subagent', parentId: 'child', running: false },
    ordinary: { id: 'ordinary', parentId: 'other', running: true },
  } };
  const statuses = new Map([['grandchild', { running: true }]]);
  assert.deepEqual(runningTaskSessions(sessions, statuses), new Set(['ordinary', 'grandchild', 'child', 'parent']));
  assert.deepEqual(runningTaskSessions(sessions, new Map()), new Set(['ordinary']));
});

test('known unfinished Goals suppress the row unread but do not change the input unread state', () => {
  const sessions = { byId: {}, projectionsBySession: {} };
  assert.equal(taskCompletionUnread(sessions, 'root', true), false);
  for (const phase of ['active', 'paused', 'blocked', 'complete']) {
    sessions.projectionsBySession.root = { values: { goal: { goal: { phase } } } };
    assert.equal(taskCompletionUnread(sessions, 'root', true), phase === 'complete');
    assert.equal(taskCompletionUnread(sessions, 'root', false), false);
  }
  sessions.projectionsBySession.root.values.goal = null;
  assert.equal(taskCompletionUnread(sessions, 'root', true), true);
});
