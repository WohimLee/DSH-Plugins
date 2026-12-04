import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { summaryCreatedChats } from '../lib/client/panels/summary-context.js';
import { summaryDirectoryLabel } from '../lib/client/panels/summary-paths.js';
import { SummaryContents } from '../lib/client/panels/HeaderControls.js';
import { emptyTree, ungrouped } from '../lib/client/workspace/tree.js';
import { messages } from '../lib/client/messages.js';

const parent = 'parent';
const chat = (id, extra = {}) => ({ id, displayTitle: id, updatedAt: 1, blank: false, running: false, retainedBy: {}, ...extra });
const state = (rows, extra = {}) => ({ ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])),
  phase: 'ready', projectionsBySession: {}, ...extra });

test('creation evidence unions native forks and Bridge ids, never cwd, blankness, or subagents', () => {
  const list = state([chat(parent), chat('native', { parentId: parent }), chat('empty', { blank: true }),
    chat('same-cwd', { cwd: '/shared' }), chat('agent', { parentId: parent, origin: 'subagent' }), chat('archived')]);
  assert.deepEqual(summaryCreatedChats(list, parent, ['archived'], ['empty', 'native', 'agent', 'archived', parent, 'deleted']), [
    { id: 'native', title: 'native', available: true }, { id: 'empty', title: 'empty', available: true },
  ]);
  list.byId.empty = { ...list.byId.empty, displayTitle: 'Renamed chat' };
  assert.equal(summaryCreatedChats(list, parent, [], ['empty'])[1].title, 'Renamed chat');
});

test('missing rows remain non-clickable until the Host catalog arrives; retained rows do not prove membership', () => {
  const list = state([], { phase: 'pending', byId: { retained: chat('retained') } });
  assert.deepEqual(summaryCreatedChats(list, parent, [], ['missing', 'retained']), [
    { id: 'missing', title: 'missing', available: false }, { id: 'retained', title: 'retained', available: false },
  ]);
  list.phase = 'ready';
  assert.deepEqual(summaryCreatedChats(list, parent, [], ['missing', 'retained']), []);
});

test('directory labels distinguish homonymous project/cwd/checkout paths without changing identity', () => {
  const paths = ['/project/repo', '/worktree/repo', '/different/project/repo'];
  assert.equal(summaryDirectoryLabel(paths[0], paths), '/project/repo');
  // A suffix shared by two paths is expanded until it is unique.
  assert.equal(summaryDirectoryLabel(paths[2], paths), 'different/project/repo');
  assert.equal(summaryDirectoryLabel('/worktree/repo', paths), 'worktree/repo');
  assert.equal(summaryDirectoryLabel('/single/repo', ['/single/repo', '/single/repo']), 'repo');
  assert.equal(summaryDirectoryLabel('/', paths), '/');
  assert.equal(summaryDirectoryLabel('C:\\one\\repo', ['C:\\one\\repo', 'D:\\one\\repo']), 'C:/one/repo');
});

function render({ tree = emptyTree(), placement = new Map(), projection = { state: 'ready', values: {
  workingDirectory: '/effective/worktree', subagentCatalog: [], workbenchCreatedChats: { ids: [], truncated: false },
} }, locale = 'en' } = {}) {
  const select = value => fn => fn(value);
  const list = state([chat(parent, { cwd: '/original/root' })], { projectionsBySession: projection ? { [parent]: projection } : {} });
  return renderToStaticMarkup(createElement(SummaryContents, {
    sessionId: parent, useSessions: select(list), useSessionStatus: select(new Map()), useTree: select(tree),
    useWorkspaces: select({ items: [{ workspaceId: 'project', path: '/project/root', sessionIds: [] }], archivedSessionIds: [] }),
    useBridgePlacements: select(placement), useSummaryConnection: select(0), readSummary: async () => ({}),
    useScheduledTasks: select([]), useNativeScheduleDetail: select(false),
    useTabKinds: select([]), useForgeConnection: select(undefined), refresh: async () => {},
    summaryUi: { readGroup: () => true, writeGroup: () => {} }, t: key => messages[locale][key],
    openScheduledTask() {}, openChanges() {}, openAgent() {}, openChat() {}, reveal() {},
  }));
}

test('Summary consumes the same Bridge fallback as sidebar while cwd stays a distinct effective projection', () => {
  const html = render({ placement: new Map([[parent, 'project']]) });
  assert.match(html, /data-summary-group="project-folders"/);
  assert.match(html, /title="\/project\/root"/);
  assert.match(html, /data-summary-working-directory="\/effective\/worktree"/);
  assert.doesNotMatch(html, /data-summary-working-directory="\/original\/root"/);
  assert.doesNotMatch(render({ placement: new Map([[parent, 'deleted-project']]) }), /data-summary-group="project-folders"/);
  const tree = { ...emptyTree(), sessionProjects: { [parent]: ungrouped } };
  assert.doesNotMatch(render({ tree, placement: new Map([[parent, 'project']]) }), /data-summary-group="project-folders"/);
  assert.match(render({ locale: 'zh', placement: new Map([[parent, 'project']]) }), /项目源文件夹/);
});

test('unread projection is loading, failed projection is retryable, neither substitutes project/header cwd', () => {
  const pending = render({ projection: null, placement: new Map([[parent, 'project']]) });
  assert.match(pending, /Reading working directory/);
  assert.match(pending, /Reading creation records/);
  assert.doesNotMatch(pending, /data-summary-working-directory=/);
  const failed = render({ projection: { state: 'error', values: {} } });
  assert.match(failed, /Working directory is unavailable/);
  assert.match(failed, /Creation records are unavailable/);
  assert.match(failed, />Retry</);
  assert.doesNotMatch(failed, /data-summary-working-directory=/);
});
