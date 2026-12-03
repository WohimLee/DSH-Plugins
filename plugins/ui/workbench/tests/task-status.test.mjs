import { strict as assert } from 'node:assert';
import test from 'node:test';
import { goalMark, runningTaskSessions, taskGoal } from '../lib/client/workspace/task-status.js';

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

test('Goal marks follow only the public phase, preferring live clear and error over cached hints', () => {
  const sessions = { byId: {}, projectionsBySession: {} };
  const mark = () => goalMark(taskGoal(sessions, 'root'));
  assert.equal(mark(), undefined);
  sessions.byId.root = { projectionValues: { goal: { goal: { phase: 'paused' } } } };
  assert.equal(mark(), 'paused');
  for (const phase of ['active', 'paused', 'blocked', 'complete']) {
    sessions.projectionsBySession.root = { values: { goal: { goal: { phase } } } };
    assert.equal(mark(), phase === 'active' || phase === 'complete' ? undefined : phase);
    if (phase === 'complete') assert.equal(goalMark(taskGoal(sessions, 'root'), true), 'complete');
  }
  sessions.projectionsBySession.root.values.goal = null;
  assert.equal(mark(), undefined);
  sessions.projectionsBySession.root = { state: 'error', values: {} };
  assert.equal(mark(), undefined);
});
