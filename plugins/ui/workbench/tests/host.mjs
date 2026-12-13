import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createProbe } from './helpers/probe.mjs';
import { checkWindowDrag } from './helpers/window-drag.mjs';
import { assertNativeQuestionReply, checkQuestionReplies } from './helpers/question-reply.mjs';
import { checkFilePreview } from './helpers/file-preview.mjs';
import { checkTurnError } from './helpers/turn-error.mjs';
import { verifyChatWidthControls } from './helpers/chat-width.mjs';
import { checkPanelMenu } from './helpers/panel-menu.mjs';
import { checkSummaryContext } from './helpers/summary-context.mjs';
import { checkDispatchedChats } from './helpers/dispatched-chats.mjs';

const directory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(directory, '../../..');
const cli = resolve(process.env.DSH_TEST_CLI ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js'));
const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
const temp = await mkdtemp(join(tmpdir(), 'dsh-workbench-host-'));
const home = join(temp, 'home');
await mkdir(home);
// Exercise the in-app directory browser rather than opening an OS picker from headless Chrome.
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
  SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2',
  TMPDIR: process.env.TMPDIR ?? tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT, CI: 'true', NO_COLOR: '1' };

function run(command, args, cwd = temp, childEnv = env) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = data => { output = (output + data).slice(-40000); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? accept(output) : reject(new Error(`${command} exited ${code}\n${output}`)); });
  });
}
const command = args => run(process.execPath, [cli, ...args]);
const recordMessage = async (id, text) => {
  const eventId = crypto.randomUUID();
  await writeFile(join(temp, 'activity'), JSON.stringify({ id, text, eventId }));
  return eventId;
};
async function setSubagentFixture(stage) {
  return runActivityFixture('subagent-fixture', stage, 'subagent-status');
}
async function runActivityFixture(id, payload, reportFile) {
  const eventId = await recordMessage(id, payload);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const report = await readFile(join(temp, `activity.${reportFile}`), 'utf8')
      .then(JSON.parse).catch(error => {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      });
    if (report?.eventId === eventId) {
      assert.equal(report.error, undefined, `${id}: ${report.error}`);
      return report;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`${id} did not acknowledge ${payload}`);
}
const unreadTurn = request => runActivityFixture('unread-turn-fixture', JSON.stringify(request), 'unread-turn');
async function startHost(port = '0', patch) {
  const child = spawn(process.execPath, [cli, 'web', ...(patch ? ['--patch', patch] : []), '--port', port, '--no-open'],
    { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', exited = false;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-50000); });
  const closed = new Promise(accept => { child.on('close', () => { exited = true; accept(); }); });
  const stop = async () => {
    if (exited) return;
    child.kill('SIGTERM'); const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await closed; clearTimeout(timer);
  };
  try {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (exited) throw new Error(`Web host exited:\n${log}`);
      const urls = [...log.matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g)].map(match => new URL(match[0]));
      const url = urls.find(value => value.search) ?? urls[0];
      if (url) {
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
          await response.body?.cancel();
          if (response.status < 500) return { url: url.href, stop, log: () => log };
        } catch {}
      }
      await new Promise(accept => setTimeout(accept, 100));
    }
    throw new Error(`Web host readiness timeout:\n${log}`);
  } catch (error) { await stop(); throw error; }
}

let browser, host, page;
const consoleErrors = [];
let navigations = 0;
async function dismissSignIn() {
  const dialog = page.getByRole('dialog').filter({ hasText: 'Get started' });
  await dialog.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}
const centerX = box => box.x + box.width / 2;
const centerY = box => box.y + box.height / 2;
async function reachPhysicalBottom(scrollport) {
  const floor = await scrollport.evaluate(scroller => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
    return { viewport: scroller.clientHeight, gap: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop };
  });
  assert.ok(floor.viewport > 0 && floor.gap <= 1, `the visible Chat reached its physical bottom (${JSON.stringify(floor)})`);
}
function assertSameColumn(actual, expected, label) {
  assert.ok(actual && expected, `${label}: both elements must be visible`);
  assert.ok(Math.abs(centerX(actual) - centerX(expected)) <= 0.5,
    `${label}: centers must align within 0.5 CSS px (${centerX(actual)} vs ${centerX(expected)})`);
}
const folderOutline = locator => locator.locator('svg').evaluate(svg => ({
  path: svg.querySelector('path').getAttribute('d'), width: svg.getBoundingClientRect().width,
  stroke: getComputedStyle(svg).strokeWidth, decorative: svg.getAttribute('aria-hidden'),
}));

async function saveFolderScreenshot(locator, name) {
  if (!process.env.DSH_TEST_ARTIFACTS) return;
  await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
  await locator.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, name + '.png') });
}

// Uses the shipped Forge bundle and live Git, never the synthetic remote.forgePanel probe.
const realForgeOnly = process.argv.includes('--real-forge-large-diff');
const unreadRecoveryOnly = process.argv.includes('--unread-recovery-only');
async function prepareRealForgeFixture() {
  const cwd = join(temp, 'workspace');
  const git = (...args) => run('git', args, cwd);
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@localhost');
  await git('config', 'core.autocrlf', 'false');
  await git('add', '--', 'workbench-fixture.md');
  await git('commit', '-m', 'Fixture base');
  await git('remote', 'add', 'origin', 'https://fixture.invalid/repository.git');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  await git('switch', '-c', 'fixture-large');
  // Two 4.5 MiB text files; each patch fits Forge's default 8 MiB cap but combined they exceed it.
  const line = 'fixture text '.repeat(40).padEnd(575, 'x') + '\n';
  const text = line.repeat(8192);
  await writeFile(join(cwd, 'large-one.txt'), text);
  await writeFile(join(cwd, 'large-two.txt'), text);
  await writeFile(join(cwd, 'workbench-fixture.md'), '# Revised fixture\n');
  await git('add', '--', 'large-one.txt', 'large-two.txt', 'workbench-fixture.md');
  await git('commit', '-m', 'Large tracked branch comparison');
  await writeFile(join(cwd, 'workbench-fixture.md'), '# Revised fixture\nSMALL_UNSTAGED_FIXTURE\n');
  assert.equal(await git('diff', '--numstat', 'origin/main', '--'),
    '8192\t0\tlarge-one.txt\n8192\t0\tlarge-two.txt\n2\t1\tworkbench-fixture.md\n');
}
const goalSelector = '.wb-status-goal[data-goal-phase]';
const goalMark = (row, phase) => row.locator(`${goalSelector}[data-goal-phase="${phase}"]`)
  .and(row.getByRole('img', { name: `Goal ${phase}`, exact: true }));
const tailSlot = (row, name) => row.locator(`.wb-session-tail > [data-wb-tail-slot="${name}"]`);
const actionBoxes = async row => {
  const menu = row.getByRole('button', { name: 'Session menu', exact: true });
  const pin = row.getByRole('button', { name: 'Pin Chat', exact: true });
  await menu.waitFor();
  await pin.waitFor();
  return [await menu.boundingBox(), await pin.boundingBox()];
};
const isPainted = async locator => {
  if (!await locator.isVisible()) return false;
  return locator.evaluate(element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
};
async function assertGoalLayout(row, phase, signal) {
  const mark = goalMark(row, phase);
  await mark.waitFor({ timeout: 8000 });
  assert.equal(await isPainted(mark), true, `Goal ${phase} is painted outside row operation mode`);
  assert.equal(await row.locator(goalSelector).count(), 1, 'exactly one current Goal phase belongs to the row');
  const box = await mark.boundingBox();
  assert.deepEqual([box.width, box.height], [14, 14], `Goal ${phase} is 14×14 CSS px`);
  const expected = signal ? await signal.boundingBox() : await tailSlot(row, 'primary').boundingBox();
  assert.ok(expected, 'the comparison status or slot is visible');
  assert.ok(Math.abs(centerY(box) - centerY(expected)) <= 0.5, `Goal ${phase} and the main slot are vertically aligned`);
  if (signal) {
    assert.ok(await isPainted(signal), 'the primary signal remains painted beside Goal');
    assert.ok(box.x + box.width <= expected.x + 0.5, `Goal ${phase} occupies an independent slot to the left of the primary signal`);
  } else assertSameColumn(box, expected, `Goal ${phase} alone occupies the primary slot`);
  return mark;
}
async function assertGoalYieldsToActions(row, phase, signal, baseline, surface) {
  const mark = await assertGoalLayout(row, phase, signal);
  const bounds = await mark.boundingBox();
  const checkActions = async state => {
    const label = `${surface}/${state}`;
    assert.equal(await isPainted(row.locator(goalSelector)), false, `${label}: Goal yields to row actions`);
    if (signal) assert.equal(await isPainted(signal), false, `${label}: primary status yields to row actions`);
    for (const [i, box] of (await actionBoxes(row)).entries()) {
      assertSameColumn(box, baseline[i], `${label}: action ${i} stays in its ordinary slot`);
      assert.deepEqual([box.width, box.height], [baseline[i].width, baseline[i].height], `${label}: action hitbox is preserved`);
    }
  };
  const checkRestored = async () => {
    const restored = await assertGoalLayout(row, phase, signal);
    assertSameColumn(await restored.boundingBox(), bounds, `${surface}: Goal returns to its original slot`);
  };
  await row.hover();
  await checkActions('hover');
  await saveFolderScreenshot(row, `goal-${surface}-hover`);
  await page.mouse.move(900, 200);
  await checkRestored();
  const title = row.locator('.wb-tree-label');
  await title.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await title.evaluate(el => el.matches(':focus-visible')), 'keyboard focus reached the session title');
  await checkActions('focus-visible');
  await saveFolderScreenshot(row, `goal-${surface}-focus`);
  await title.blur();
  await checkRestored();
}

async function checkGoalStatusOnly({ unreadOnly = false } = {}) {
  const tree = page.locator('[data-workbench-tree]');
  const beta = tree.locator('[data-row-key="session:workbench-test-beta"]');
  await tree.waitFor();
  if (!await beta.isVisible()) {
    const workspace = tree.getByRole('button', { name: 'workspace', exact: true });
    if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click();
    if (!await beta.isVisible()) await tree.getByRole('button', { name: 'Show more', exact: true }).click();
  }
  if (unreadOnly) {
    await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
    await setSubagentFixture('pause-goal');
    await page.locator('[data-goal-bar]').getByText('Paused Goal', { exact: true }).waitFor();
    await tree.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
    const bellUnread = page.getByRole('button', { name: 'View activity' }).locator('.wb-status-unread');
    await bellUnread.waitFor({ state: 'detached' });
    await beta.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
    await page.mouse.move(900, 200);
    await bellUnread.waitFor();
    try {
      await beta.getByRole('img', { name: 'Unread', exact: true }).waitFor({ timeout: 8000 });
    } catch (cause) {
      throw new Error('Manual unread lights the bell but must also paint the blue dot on the paused Goal row', { cause });
    }
    console.log('PASS manual unread lights both the bell and the paused Goal row.');
    return;
  }
  await beta.hover();
  const baseline = await actionBoxes(beta);
  await page.mouse.move(900, 200);
  const marks = beta.locator(goalSelector);
  const unread = beta.getByRole('img', { name: 'Unread', exact: true });
  assert.equal(await marks.count(), 0, 'an absent Goal has no row glyph');
  await setSubagentFixture('pause-goal');
  try {
    await goalMark(beta, 'paused').waitFor({ timeout: 8000 });
  } catch (cause) {
    throw new Error('A paused Goal must render an accessible paused status in the project row', { cause });
  }
  await assertGoalYieldsToActions(beta, 'paused', undefined, baseline, 'project-paused-alone');
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await page.mouse.move(900, 200);
  await unread.waitFor();
  await assertGoalLayout(beta, 'paused', unread);
  await setSubagentFixture('complete-goal');
  await assertGoalLayout(beta, 'complete', unread);
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read', exact: true }).click();
  await page.mouse.move(900, 200);
  await unread.waitFor({ state: 'detached' });
  await goalMark(beta, 'complete').waitFor({ state: 'detached' });
  await setSubagentFixture('clear-goal');
  await marks.waitFor({ state: 'detached' });

  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await page.mouse.move(900, 200);
  const dock = page.locator('[data-goal-bar]');
  await setSubagentFixture('start-goal');
  await dock.getByText('Keep the Workbench fixture goal unfinished', { exact: true }).waitFor();
  assert.equal(await marks.count(), 0, 'an active Goal is confirmed in the native dock but not shown as a row glyph');
  await setSubagentFixture('block-goal');
  try {
    for (const theme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.locator('body[data-ds-dark-theme]').waitFor({ state: theme === 'dark' ? 'attached' : 'detached' });
      await assertGoalLayout(beta, 'blocked');
      await saveFolderScreenshot(beta, `goal-project-blocked-${theme}`);
    }
  } finally {
    await page.emulateMedia({ colorScheme: 'dark' });
  }
  console.log('PASS paused, blocked, complete, active and absent Goal phases; manual unread and fixed pointer/keyboard action slots.');
}

async function checkUnreadRecovery() {
  const tree = page.locator('[data-workbench-tree]');
  const rail = page.locator('[data-workbench-rail]');
  const homeButton = rail.getByRole('button', { name: 'Conversation', exact: true });
  const plugins = rail.getByRole('button', { name: 'Plugins', exact: true });
  const scheduled = rail.getByRole('button', { name: 'Scheduled', exact: true });
  const betaId = 'workbench-test-beta', historyId = 'workbench-test-history';
  const row = id => tree.locator(`[data-row-key="session:${id}"]`);
  const beta = row(betaId), history = row(historyId);
  const bell = page.getByRole('button', { name: 'View activity', exact: true });
  const bellDot = bell.locator('.wb-status-unread');
  const activity = page.locator('[data-workbench-activity-list]');
  const betaActivity = activity.getByRole('button', { name: /Workbench beta/ });
  const unread = row => row.getByRole('img', { name: 'Unread', exact: true });
  const complete = row => goalMark(row, 'complete');
  const open = async (target, title) => {
    const label = target.getByRole('button', { name: title, exact: true });
    await label.click();
    await label.and(page.locator('[aria-current="true"]')).waitFor();
    await page.mouse.move(900, 200);
  };
  const openBeta = () => open(beta, 'Workbench beta');
  const openAlpha = () => open(row('workbench-test-alpha'), 'Workbench alpha');
  const openHistory = () => open(history, 'Workbench history');
  const chatReply = text => page.locator('[data-conversation-content]').getByText(text, { exact: true });
  const chatScroll = page.locator('[data-conversation-content] [data-conversation-scroll]:visible');
  const waitForScroll = (atBottom) => page.waitForFunction(wanted => {
    const scroller = document.querySelector('[data-conversation-content] [data-conversation-scroll]');
    if (!scroller?.clientHeight || scroller.scrollHeight - scroller.clientHeight < 400) return false;
    const gap = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    return wanted ? gap <= 1 : gap >= 300;
  }, atBottom, { timeout: 8000 });
  const scrollChat = async (atBottom) => {
    await chatScroll.hover();
    await page.mouse.wheel(0, atBottom ? 10_000 : -10_000);
    await waitForScroll(atBottom);
  };
  const menuMark = async (target, mark) => {
    await target.click({ button: 'right' });
    await page.getByRole('menuitem', { name: `Mark as ${mark}`, exact: true }).click();
    await page.mouse.move(900, 200);
  };
  const waitForStoredUnread = id => page.waitForFunction(sessionId => JSON.parse(
    localStorage.getItem('dsh-workbench:workspace-tree:v1') ?? '{}'
  ).unread?.includes(sessionId), id, { timeout: 8000 });
  const finish = async ({ sessionId = betaId, reply, completeGoal }, whileRunning) => {
    const options = { sessionId, reply, completeGoal };
    const started = await unreadTurn({ ...options, action: 'start' });
    if (whileRunning) await whileRunning();
    const ended = await unreadTurn({ ...options, action: 'finish' });
    assert.equal(ended.turn, started.turn, 'fixture commits the matching terminal event');
  };
  const marks = async (label, ...expectations) => {
    const states = await Promise.all(expectations.map(async ([name, locator, wanted]) => {
      try { await locator.waitFor({ state: wanted ? 'visible' : 'detached', timeout: 5000 }); }
      catch { return `${name} expected ${wanted ? 'present' : 'absent'}, got ${await locator.count()}`; }
    }));
    const findings = states.filter(Boolean);
    console.log(`${findings.length ? 'FAIL' : 'PASS'} ${label}${findings.length ? ': ' + findings.join('; ') : ''}`);
    if (findings.length) failures.push(`${label}: ${findings.join('; ')}`);
  };
  const failures = [];
  const autoUnread = (label, target = beta) => marks(label, ['bell', bellDot, true], ['row unread', unread(target), true]);
  const read = (label, target = beta) => marks(label, ['bell', bellDot, false], ['row unread', unread(target), false], ['Goal check', complete(target), false]);
  const searchBeta = async () => {
    await page.getByRole('button', { name: 'Search sessions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Search sessions', exact: true });
    const query = dialog.getByRole('searchbox', { name: 'Search sessions', exact: true });
    await query.fill('Workbench beta');
    await dialog.getByRole('button', { name: /Workbench beta/ }).waitFor();
    await query.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await beta.locator('[aria-current="true"]').waitFor();
    await page.mouse.move(900, 200);
  };

  if (!await beta.isVisible()) await tree.getByRole('button', { name: 'workspace', exact: true }).click();
  await openHistory();
  await chatReply('Historical Goal fixture reply').waitFor();
  await openBeta();
  await marks('existing completed Goal in Recents is not a new notification', ['historical Goal check', complete(history), false]);
  await scrollChat(false);

  await finish({ reply: 'Reply after switching to another chat' }, async () => {
    await openAlpha();
    await beta.getByRole('img', { name: 'Running', exact: true }).waitFor({ timeout: 8000 });
    assert.equal(await bellDot.count(), 0, 'running alone does not mark the conversation unread');
  });
  await autoUnread('background response after switching to another chat');
  await finish({ reply: 'Second consecutive background reply' });
  await autoUnread('consecutive background turns preserve unread');
  await openBeta();
  await chatReply('Second consecutive background reply').waitFor();
  await waitForScroll(false);
  await read('opening a background chat at its preserved history position acknowledges unread');

  // Keep the next turn running while opening the chat with an older unread reply.
  await openAlpha();
  await finish({ reply: 'Previous unread reply before the next turn starts' });
  await autoUnread('the previous background reply lights the bell and row');
  await menuMark(history, 'unread');
  const runningTurn = { sessionId: betaId, reply: 'Next turn stays running during acknowledgment' };
  const started = await unreadTurn({ ...runningTurn, action: 'start' });
  await beta.getByRole('img', { name: 'Running', exact: true }).waitFor();
  await bell.click();
  const historyActivity = activity.getByRole('button', { name: /Workbench history/ });
  const runningUnread = betaActivity.locator('[data-wb-activity-unread]');
  const betaUnreadDescription = betaActivity.and(page.locator('[aria-description*="Unread"]'));
  await marks('Activity identifies both the unread running chat and the unrelated unread chat',
    ['running Beta', betaActivity.getByRole('img', { name: 'Running', exact: true }), true],
    ['unread Beta', runningUnread, true], ['Beta unread state', betaUnreadDescription, true],
    ['unread History', unread(historyActivity), true], ['bell', bellDot, true]);
  if (await runningUnread.isVisible()) {
    const dot = await runningUnread.boundingBox();
    const title = await betaActivity.locator('[title="Workbench beta"]').boundingBox();
    assert.deepEqual([dot.width, dot.height], [6, 6], 'the separate Activity unread marker stays a dot');
    assert.ok(dot.x + dot.width <= title.x, 'the marker and title do not overlap');
    await saveFolderScreenshot(betaActivity, 'activity-running-unread');
  }
  await betaActivity.click();
  await betaActivity.and(page.locator('[aria-current="true"]')).waitFor();
  await chatReply('Previous unread reply before the next turn starts').waitFor();
  await page.mouse.move(900, 200);
  await marks('opening the running chat clears its earlier unread and keeps the unrelated bell lit',
    ['running Beta', betaActivity.getByRole('img', { name: 'Running', exact: true }), true],
    ['unread Beta', runningUnread, false], ['Beta unread state', betaUnreadDescription, false],
    ['unread History', unread(historyActivity), true], ['bell', bellDot, true]);
  await bell.click();
  await menuMark(history, 'read');
  await bellDot.waitFor({ state: 'detached' });
  await openAlpha();
  const ended = await unreadTurn({ ...runningTurn, action: 'finish' });
  assert.equal(ended.turn, started.turn, 'the newer unread is the same turn that remained running');
  await autoUnread('the newer turn finishing in the background can light unread again');
  await searchBeta();
  await chatReply(runningTurn.reply).waitFor();
  await read('Search activation acknowledges the later unread');

  for (const [label, button, panel] of [
    ['Plugins', plugins, '[data-workbench-plugins-navigation]'],
    ['Scheduled', scheduled, '[data-workbench-scheduled-navigation]'],
  ]) {
    const reply = `Reply while ${label} hides the selected chat`;
    await scrollChat(false);
    await button.click();
    await page.locator(panel).waitFor();
    await tree.waitFor({ state: 'hidden' });
    await finish({ reply });
    // Read only this fixture's persisted unread marker while the Workbench tree
    // and bell are hidden. Showing Home itself can acknowledge the active chat.
    await waitForStoredUnread(betaId);
    await homeButton.click();
    await tree.waitFor();
    await chatReply(reply).waitFor();
    await waitForScroll(false);
    await read(`${label} preserves unread until the selected chat is restored in Home`);
  }

  // Playwright emulates a focused window for each page by default. Use a real
  // Chromium tab activation with that emulation disabled on the conversation.
  const browserFocus = await page.context().newCDPSession(page);
  const otherTab = await page.context().newPage();
  try {
    await otherTab.bringToFront();
    await browserFocus.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await page.waitForFunction(() => !document.hasFocus());
    const unfocusedReply = 'Reply while the selected conversation window is unfocused';
    await finish({ reply: unfocusedReply });
    await waitForStoredUnread(betaId);
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus());
    await chatReply(unfocusedReply).waitFor();
    await read('refocusing the real browser tab acknowledges the stored unread reply');
  } finally {
    await page.bringToFront();
    await browserFocus.detach();
    await otherTab.close();
  }

  // A focused conversation can acknowledge new content even while looking at history.
  const selectedReply = 'Reply while selected Chat is scrolled up';
  await finish({ reply: selectedReply });
  await chatReply(selectedReply).waitFor();
  await waitForScroll(false);
  await read('foreground Chat acknowledges an automatic reply at its existing scroll position');

  // Creating a manual reminder within the active chat survives a later automatic
  // reply. Distinct user actions reopen it, interact with it, or mark it read.
  await menuMark(beta, 'unread');
  const manualReply = 'Another reply while the selected Chat is manually unread';
  await finish({ reply: manualReply });
  await chatReply(manualReply).waitFor();
  await waitForScroll(false);
  await autoUnread('marking the current chat unread stays in force through a new automatic reply');
  await openBeta();
  await waitForScroll(false);
  await read('re-clicking the current chat acknowledges manual unread without scrolling');
  await menuMark(beta, 'unread');
  await autoUnread('a second manual reminder stays visible before chat interaction');
  const visibleHistory = chatReply('Previously read history paragraph 1');
  await visibleHistory.click({ button: 'right' });
  await page.keyboard.press('Escape');
  await visibleHistory.click({ modifiers: ['Control'] });
  await page.keyboard.press('Escape');
  await autoUnread('context and Control-click gestures preserve the manual reminder');
  await visibleHistory.click();
  await waitForScroll(false);
  await read('interacting with the conversation acknowledges manual unread without scrolling');
  await menuMark(beta, 'unread');
  await autoUnread('a manual reminder can also be cleared explicitly');
  await menuMark(beta, 'read');
  await read('an explicit Mark as read removes the manual unread');

  const tabs = page.locator('[data-conversation-tabs]');
  const trajectoryTab = tabs.getByRole('tab', { name: 'Trajectory', exact: true });
  await trajectoryTab.click();
  await page.locator('[data-trajectory-scroll]').waitFor();
  const trajectoryReply = 'Reply while Trajectory replaces the selected Chat';
  await finish({ reply: trajectoryReply });
  await autoUnread('Trajectory does not acknowledge a reply in the selected session');
  await tabs.getByRole('tab', { name: 'Chat', exact: true }).click();
  await chatReply(trajectoryReply).waitFor();
  await waitForScroll(false);
  await read('returning from Trajectory acknowledges the focused Chat');

  const setWorkDetails = async (mode) => {
    await page.locator('[data-slot="settings.launcher"] button[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: /Settings/ }).click();
    const details = page.getByText('Work details', { exact: true }).locator('xpath=../..');
    await details.getByRole('button', { name: /^(Compact|Standard|Detailed|Verbose)$/ }).click();
    await page.getByRole('menu').getByText(mode, { exact: true }).click();
    await details.getByRole('button', { name: mode, exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await details.waitFor({ state: 'hidden' });
  };
  await setWorkDetails('Compact');
  const compactReply = 'Reply with native Compact work details';
  await finish({ reply: compactReply });
  await chatReply(compactReply).waitFor();
  await read('focused Chat acknowledges with native Compact work details');
  await setWorkDetails('Detailed');

  // Complete the other chat's Goal without a new reply. Its own event must
  // acknowledge, even when paired with an older manual reminder.
  await setSubagentFixture(`clear-goal:${historyId}`);
  await setSubagentFixture(`start-goal:${historyId}`);
  await menuMark(history, 'unread');
  await autoUnread('manual Recents unread predates the new Goal completion', history);
  await scheduled.click();
  await tree.waitFor({ state: 'hidden' });
  await setSubagentFixture(`complete-goal:${historyId}`);
  await homeButton.click();
  await tree.waitFor();
  await marks('an isolated Goal event while off Home signals the other chat',
    ['bell', bellDot, true], ['Recents unread', unread(history), true], ['Recents Goal check', complete(history), true]);
  await bell.click();
  await historyActivity.waitFor();
  await marks('new Goal and unread agree in Activity', ['Activity unread', unread(historyActivity), true],
    ['Activity Goal check', complete(historyActivity), true]);
  await historyActivity.click();
  await historyActivity.and(page.locator('[aria-current="true"]')).waitFor();
  await read('opening from Activity clears the standalone Goal event and the manual unread', historyActivity);
  await bell.click();
  await openBeta();
  await menuMark(history, 'unread');
  await autoUnread('manual unread still produces the normal blue dot', history);
  await marks('manual unread cannot re-light a consumed Goal', ['Recents Goal check', complete(history), false]);
  await menuMark(history, 'read');
  await finish({ sessionId: historyId, reply: 'Ordinary reply after the Goal was read' });
  await autoUnread('an ordinary later reply is unread', history);
  await marks('the ordinary reply cannot re-light a consumed Goal', ['Recents Goal check', complete(history), false]);
  await openHistory();
  await chatReply('Ordinary reply after the Goal was read').waitFor();
  await read('activating the later Recents reply clears unread', history);

  await openBeta();
  await setSubagentFixture('start-goal');
  await finish({ reply: 'Goal finished while its Chat is visible but scrolled up', completeGoal: true });
  await chatReply('Goal finished while its Chat is visible but scrolled up').waitFor();
  await waitForScroll(false);
  await read('a foreground Goal completion acknowledges at the saved history position');
  await setSubagentFixture('clear-goal');
  await openAlpha();
  await read('switching away after reading does not restore Goal or unread history');

  await plugins.click();
  const enabled = page.getByRole('switch', { name: /^Enable (?:DSH Workbench|dsh-workbench)$/ });
  const beforeToggleNavigations = navigations;
  await enabled.click();
  await rail.waitFor({ state: 'detached' });
  await finish({ reply: 'Reply while Workbench is unmounted' });
  await enabled.and(page.locator('[aria-checked="false"]')).click();
  await rail.waitFor();
  assert.equal(navigations, beforeToggleNavigations, 'Workbench remount must not reload the page');
  if (await plugins.getAttribute('aria-current') === 'page') await homeButton.click();
  await tree.waitFor();
  await autoUnread('hot remount reconciles a full turn missed while Workbench was disabled');
  await openBeta();
  await chatReply('Reply while Workbench is unmounted').waitFor();
  await read('activating after hot remount also suppresses the old Goal check');
  await openAlpha();

  // Destroy the client/WebSocket while keeping this browser origin and isolated
  // Host. Both lifecycle transitions happen before the browser reconnects.
  await page.goto('about:blank');
  await finish({ reply: 'Reply with no browser connected' });
  await page.goto(host.url);
  await tree.waitFor();
  await autoUnread('reconnecting after a complete offline turn recovers unread');
  await openBeta();
  await chatReply('Reply with no browser connected').waitFor();
  await read('activating after reconnect acknowledges without restoring Goal history');
  if (failures.length) throw new Error(`Unread recovery regressions (${failures.length}):\n${failures.join('\n')}`);
}

async function checkRealForgeLargeDiff() {
  const summary = page.locator('[data-workbench-summary]');
  await page.locator('[data-row-key="session:workbench-test-beta"]').click();
  const checkout = summary.locator('[data-summary-checkout-root]');
  if (!await summary.isVisible()) await page.getByRole('button', { name: 'Toggle pinned summary', exact: true }).click();
  await checkout.waitFor({ timeout: 15000 });
  assert.equal(await checkout.getAttribute('data-summary-checkout-root'), await realpath(join(temp, 'workspace')));
  assert.match((await checkout.innerText()).replace(/[,\u00a0\u202f]/g, ''), /\+16386\s*−1/);
  await checkout.click();
  const panel = page.locator('[data-wb-compact-changes]:visible');
  const status = panel.locator('.wb-compact-state[role="status"]');
  await panel.waitFor();
  const exact = 'This comparison is too large to load in full. Try a smaller comparison scope.';
  await page.waitForFunction(() => {
    const current = document.querySelector('[data-wb-compact-changes] .wb-compact-state');
    return current && /too large|could not load/i.test(current.textContent);
  });
  assert.equal(await status.innerText(), exact);
  assert.equal(await panel.locator('.wb-compact-recent-stats').innerText(), 'Latest known stats');
  assert.deepEqual(await panel.locator('.wb-compact-counts b, .wb-compact-counts em').allTextContents(), ['+16386', '−1']);
  assert.match(await panel.locator('.wb-compact-identity').innerText(), /fixture-large\s*→\s*origin\/main/);
  assert.equal(await panel.locator('[data-compact-file]').count(), 0, 'no partial or fabricated patch is shown');
  await saveFolderScreenshot(panel, 'real-forge-branch-too-large');
  const comparison = panel.locator('.wb-compact-comparison > summary');
  await comparison.click();
  await panel.getByRole('combobox', { name: 'Comparison', exact: true }).selectOption('unstaged');
  await panel.getByText('SMALL_UNSTAGED_FIXTURE', { exact: true }).waitFor();
  assert.deepEqual(await panel.locator('.wb-compact-pill .wb-compact-counts b, .wb-compact-pill .wb-compact-counts em').allTextContents(), ['+1', '−0']);
  console.log('PASS live Forge: automatic Branch over 8 MiB retains correct base and +16386/−1, shows a precise error, and recovers in Unstaged.');
}

try {
  const runtimeVersion = (await command(['--version'])).trim();
  const artifactDir = process.env.DSH_TEST_ARTIFACT_DIR;
  const artifactPath = process.env.DSH_TEST_ARTIFACT;
  if (!artifactPath && !artifactDir) await run('pnpm', ['pack', '--pack-destination', temp], directory);
  const artifact = artifactPath ? resolve(artifactPath) : resolve(artifactDir ?? temp, `${pkg.name}-${pkg.version}.tgz`);
  const files = await run('tar', ['-tzf', artifact]);
  for (const file of ['lib/index.js', 'lib/client.js', 'lib/client/index.d.ts', 'cordis.patch.yml', 'README.md']) assert.ok(files.includes(`package/${file}`), `${file} missing`);
  assert.doesNotMatch(files, /node_modules\/|auth\.json/);
  const probe = await createProbe(temp, runtimeVersion, { unreadRecoveryOnly });
  await run('pnpm', ['--config.ignore-scripts=true', 'pack', '--pack-destination', temp], probe);
  await command(['plugin', '--profile', 'web', 'add', join(temp, 'dsh-workbench-probe-0.0.0.tgz'), artifact]);
  const config = await command(['--profile', 'web', '--dump-config']);
  assert.ok(config.includes('dsh-workbench:main'));
  const searchPatch = join(temp, 'search.patch.yml');
  const forgePatch = realForgeOnly ? await (async () => {
    await prepareRealForgeFixture();
    const bundle = createRequire(await realpath(cli)).resolve('@deepseek-ai/dsh-experimental-forge-bundle/package.json');
    return await readFile(join(dirname(bundle), 'cordis.patch.yml'), 'utf8');
  })() : '';
  await writeFile(searchPatch, "- id: session-query-sqlite\n  config:\n    path: ':memory:'\n    openAt: first-search\n" + forgePatch);
  host = await startHost('0', searchPatch);
  browser = await chromium.launch({ headless: true,
    ...(process.env.DSH_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.DSH_TEST_BROWSER_EXECUTABLE } : { channel: 'chrome' }),
  });
  const browserContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, locale: 'en-US', colorScheme: 'dark',
    deviceScaleFactor: process.env.DSH_TEST_ARTIFACTS ? 2 : 1,
  });
  page = await browserContext.newPage();
  await page.addInitScript(() => {
    // The offline fixture deliberately destroys the client on an opaque origin.
    if (location.origin === 'null') return;
    const key = 'dsh-workbench:workspace-tree:v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      sections: [{ id: 'section:projects', title: 'Previously renamed section' }],
    }));
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text()); });
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const changedPaths = [
    'plugins/ui/workbench/src/client/messages.ts',
    'plugins/ui/workbench/src/client/workspace/EditProjectDialog.tsx',
    'plugins/ui/workbench/src/client/appearance/workspace.ts',
    'docs/plugins.md',
    'docs/work.md',
  ];
  const changedFilesFixture = changedPaths.map((path, index) => ({
    path, display: path, added: index === 0 ? 18 : 1, deleted: index === 0 ? 2 : 0,
  }));
  await page.route('**/api/changes.summary?sessionId=workbench-test-alpha&*', route => route.fulfill({
    json: { turn: 1, cwd: join(temp, 'workspace'), files: changedFilesFixture, total: 5, added: 22, deleted: 2 },
  }));
  await page.route('**/api/changes.diff?sessionId=workbench-test-alpha&*', route => route.fulfill({
    json: { ...changedFilesFixture[0], kind: 'text', before: true, after: true, coarse: false, hunks: [
      { oldStart: 32, oldLines: 2, newStart: 32, newLines: 2, lines: [
        ' archiveChats', '-Remove project', '+Remove project and sessions',
      ] },
    ] },
  }));
  await page.goto(host.url);
  await page.locator('html[data-dsh-workbench="true"]').waitFor();
  const preview = page.getByRole('button', { name: /Continue|继续/, exact: true });
  await preview.waitFor({ state: 'visible' });
  await preview.click();
  await dismissSignIn();
  await page.locator('[data-workbench-rail]').waitFor({ state: 'visible' });
  if (realForgeOnly) {
    await checkRealForgeLargeDiff();
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--summary-context-only') || process.argv.includes('--summary-context-hot-only')) {
    console.log(`DSH: ${runtimeVersion}; Browser: ${browser.version()}; Artifact: ${artifact}`);
    await checkSummaryContext({ page, dismissSignIn, hotOnly: process.argv.includes('--summary-context-hot-only'),
      fixture: action => runActivityFixture('summary-context-fixture', action, 'summary-context'),
      restart: async () => { await host.stop(); host = await startHost('0', searchPatch); await page.goto(host.url); await dismissSignIn(); },
    });
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--dispatched-chats-only')) {
    console.log(`DSH: ${runtimeVersion}; Browser: ${browser.version()}; Artifact: ${artifact}`);
    await checkDispatchedChats({ page, dismissSignIn,
      fixture: action => runActivityFixture('dispatched-chats-fixture', JSON.stringify(action), 'dispatched-chats'),
    });
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--panel-menu-only')) {
    await checkPanelMenu(page);
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--window-drag-only')) {
    await checkWindowDrag(page);
    assert.deepEqual(errors, []);
  } else if (unreadRecoveryOnly) {
    console.log(`DSH: ${runtimeVersion}; Browser: ${browser.version()}; Artifact: ${artifact}`);
    await checkUnreadRecovery();
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--goal-status-only') || process.argv.includes('--goal-unread-only')) {
    await checkGoalStatusOnly({ unreadOnly: process.argv.includes('--goal-unread-only') });
    assert.deepEqual(errors, []);
  } else await checkWorkbenchHost({ artifact, runtimeVersion, errors, changedPaths });
} catch (error) {
  if (page) console.error((await page.locator('body').innerText().catch(() => '')).slice(0, 5000));
  if (process.env.DSH_TEST_ARTIFACTS && page) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'failure.png'), fullPage: true });
    const debug = { error: error.message, navigations, consoleErrors, switches: await page.getByRole('switch').evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label'), checked: node.checked, disabled: node.disabled }))), text: await page.locator('body').innerText(), host: host?.log() };
    await writeFile(join(process.env.DSH_TEST_ARTIFACTS, 'failure.json'), JSON.stringify(debug, null, 2).replace(/([?&]token=)[^\s&"\\]+/g, '$1[redacted]'));
  }
  if (host) console.error(host.log().slice(-5000).replace(/([?&]token=)[^\s&]+/g, '$1[redacted]'));
  throw error;
} finally {
  await browser?.close();
  await host?.stop();
  await rm(temp, { recursive: true, force: true });
}

async function checkWorkbenchHost({ artifact, runtimeVersion, errors, changedPaths }) {
  await checkWindowDrag(page);
  await checkPanelMenu(page);
  assert.equal(await page.locator('[data-workbench-brand]').textContent(), 'DSH');
  const tree = page.locator('[data-workbench-tree]');
  const recents = tree.locator('[data-row-key="section:projects"]');
  const recentsLabel = recents.getByRole('button', { name: 'Recents', exact: true });
  await recentsLabel.click({ button: 'right' });
  assert.equal(await page.getByRole('menu', { name: 'Section menu' }).count(), 0);
  assert.deepEqual(await recents.locator('.wb-tree-action').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
    ['Add project', 'New session']);
  const alpha = tree.locator('[data-row-key="session:workbench-test-alpha"]');
  const beta = tree.locator('[data-row-key="session:workbench-test-beta"]');
  const project = tree.locator('[data-wb-kind="project"]').filter({ has: page.getByRole('button', { name: 'workspace', exact: true }) });
  const child = tree.locator('[data-wb-kind="project"]').filter({ has: page.getByRole('button', { name: 'child-project', exact: true }) });
  const header = page.locator('[data-window-drag]').filter({ has: page.locator('[data-workbench-brand]') });
  const sidebarAction = page.locator('.wb-section-session');
  const newSection = sidebarAction.getByRole('button', { name: 'New Section', exact: true });
  const searchSessions = header.getByRole('button', { name: 'Search sessions', exact: true });
  await header.getByRole('button', { name: 'View activity' }).waitFor();
  await searchSessions.waitFor();
  await newSection.waitFor();
  assert.equal(await header.getByRole('button', { name: 'New Section', exact: true }).count(), 0);
  assert.deepEqual(await sidebarAction.getByRole('button').allTextContents(), ['New Section']);
  assert.equal(await searchSessions.textContent(), '');
  assert.equal(await recentsLabel.evaluate(button => getComputedStyle(button).color), 'rgb(147, 150, 154)');
  await page.mouse.move(1200, 400);
  const newSectionOutline = await folderOutline(newSection);
  assert.deepEqual(newSectionOutline, {
    path: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20ZM12 8v8M8 12h8',
    width: 16, stroke: '1.7px', decorative: 'true',
  });
  const addProjectOutline = await folderOutline(recents.getByRole('button', { name: 'Add project', exact: true }));
  await saveFolderScreenshot(newSection, 'new-section-circle-plus');
  const titleBounds = row => row.locator('.wb-tree-label > span').first().boundingBox();
  const projectTitleBounds = await titleBounds(project);
  const chatTitleBounds = await titleBounds(alpha);
  assert.ok(Math.abs(projectTitleBounds.x - chatTitleBounds.x) <= 1, 'project and child chat share a text column');
  const treeWidths = await tree.evaluate(el => ({ content: el.scrollWidth, viewport: el.clientWidth }));
  assert.equal(treeWidths.content, treeWidths.viewport, 'idle row actions must not add a horizontal scrollbar');
  const sidebarGeometry = () => tree.evaluate(el => {
    const column = el.closest('[data-slot="sidebar"]').parentElement;
    const rail = document.querySelector('[data-workbench-rail]').getBoundingClientRect();
    const sidebar = column.getBoundingClientRect();
    const main = column.nextElementSibling.getBoundingClientRect();
    const handle = column.parentElement.querySelector('[data-side="sidebar"]').getBoundingClientRect();
    return [rail.width, sidebar.width, main.x, handle.x + handle.width / 2];
  });
  assert.deepEqual(await sidebarGeometry(), [52, 296, 348, 348], 'default expanded sidebar and drag handle at 100%');
  assert.deepEqual(await tree.evaluate(element => {
    const sidebar = element.closest('[data-slot="sidebar"]').parentElement;
    const rail = document.querySelector('[data-workbench-rail]');
    return [getComputedStyle(rail).backgroundColor, getComputedStyle(sidebar).backgroundColor];
  }), ['rgb(41, 44, 46)', 'rgb(32, 33, 34)']);
  const sidebarHandle = page.locator('[data-side="sidebar"]');
  const startSidebarDrag = async () => {
    const box = await sidebarHandle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, 200);
    await page.mouse.down();
  };
  await startSidebarDrag();
  await page.mouse.move(368, 200, { steps: 5 });
  assert.deepEqual(await sidebarGeometry(), [52, 316, 368, 368], 'the divider follows the pointer before release');
  await page.mouse.up();
  assert.deepEqual(await sidebarGeometry(), [52, 316, 368, 368], 'drag moves the sidebar and separator by the same amount');
  const firstSidebarRow = async locator => {
    const bounds = await locator.boundingBox();
    return locator.evaluate((button, box) => {
      const icon = button.querySelector('svg').getBoundingClientRect();
      const { fontFamily, fontSize, lineHeight } = getComputedStyle(button);
      return [box.x, box.y, box.height, icon.x, icon.y, fontFamily, fontSize, lineHeight];
    }, bounds);
  };
  const homeSidebarRow = await firstSidebarRow(newSection);
  const homeRail = page.locator('[data-workbench-rail]');
  for (const [pointerX, width] of [[120, 238], [760, 468]]) {
    await startSidebarDrag();
    await page.mouse.move(pointerX, 200, { steps: 7 });
    await page.mouse.up();
    const end = width + 52;
    assert.deepEqual(await sidebarGeometry(), [52, width, end, end], 'drag clamps at the measured bounds');
    for (const [label, selector] of [
      ['Plugins', '[data-workbench-plugins-navigation] > button'],
      ['Scheduled', '[data-workbench-scheduled-new]'],
    ]) {
      await homeRail.getByRole('button', { name: label, exact: true }).click();
      const first = page.locator(selector).first();
      await first.waitFor();
      assert.equal(await first.evaluate(button => button.closest('nav').getBoundingClientRect().width), width, label);
      assert.deepEqual(await firstSidebarRow(first), homeSidebarRow, label);
    }
    await homeRail.getByRole('button', { name: 'Conversation', exact: true }).click();
    await newSection.waitFor();
    assert.deepEqual(await sidebarGeometry(), [52, width, end, end], 'switching preserves the user-resized track');
  }
  await startSidebarDrag();
  await page.mouse.move(348, 200, { steps: 5 });
  await page.mouse.up();
  assert.deepEqual(await sidebarGeometry(), [52, 296, 348, 348]);
  const toolDivider = page.locator('[data-workbench-sidebar-resize]');
  const dragToolSidebar = async (label, navigation, before, delta, content = '[data-global-panel]') => {
    const entry = homeRail.getByRole('button', { name: label, exact: true });
    if (!await entry.isVisible()) await homeRail.getByRole('button', { name: 'More panels', exact: true }).click();
    await entry.click();
    const nav = page.locator(navigation);
    await toolDivider.waitFor({ state: 'visible', timeout: 5000 });
    const box = await toolDivider.boundingBox();
    const x = centerX(box), y = box.y + 100;
    assert.equal(Math.round(x), before + 52, `${label} divider starts at the shared seam`);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 5 });
    assert.equal((await nav.boundingBox()).width, before + delta, `${label} tracks drag before release`);
    assert.equal(Math.round(centerX(await toolDivider.boundingBox())), before + delta + 52);
    const panelBox = await page.locator(content).boundingBox();
    assert.equal(panelBox.x, before + delta + 52, `${label} content starts at the divider`);
    await page.mouse.up();
  };
  await dragToolSidebar('Scheduled', '[data-workbench-scheduled-navigation]', 296, 55);
  await dragToolSidebar('Plugins', '[data-workbench-plugins-navigation]', 351, -25);
  await dragToolSidebar('Model management fixture', '.dsh-model-management-nav', 326, -16, '.dsh-model-management-body');
  await saveFolderScreenshot(page.locator('body'), 'models-resized');
  await dragToolSidebar('Servers', '.wb-servers-nav', 310, -14, '.wb-servers-body');
  await page.setViewportSize({ width: 700, height: 1000 });
  await toolDivider.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await toolDivider.waitFor({ state: 'visible' });
  await homeRail.getByRole('button', { name: 'Conversation', exact: true }).click();
  await newSection.waitFor();
  assert.deepEqual(await sidebarGeometry(), [52, 296, 348, 348], 'Home receives the width set by a management page');
  await toolDivider.waitFor({ state: 'detached' });
  console.log('PASS direct resizing from Home, Plugins, Scheduled, Models fixture and Servers uses the same live width and preserves the drawer fallback.');
  for (const row of [project, alpha]) {
    assert.deepEqual(await row.locator('.wb-tree-label').evaluate(label => {
      const style = getComputedStyle(label);
      return [style.fontSize, style.lineHeight, label.getBoundingClientRect().height];
    }), [row === project ? '14px' : '13.6px', '20px', 31]);
  }
  const sessionTitle = alpha.locator('.wb-tree-label > span');
  const readTitleFont = () => sessionTitle.evaluate(node => {
    const { fontFamily, fontWeight } = getComputedStyle(node);
    return { fontFamily, fontWeight };
  });
  const defaultFont = await readTitleFont();
  assert.match(defaultFont.fontFamily, /^-apple-system, .+?, "Segoe UI", sans-serif$/);
  assert.doesNotMatch(defaultFont.fontFamily, /PingFang/);
  assert.equal(defaultFont.fontWeight, '430');
  await page.evaluate(() => document.body.style.setProperty('--dsh-font-family-text', 'Georgia'));
  assert.match((await readTitleFont()).fontFamily, /^Georgia,/);
  await page.evaluate(() => document.body.style.removeProperty('--dsh-font-family-text'));
  const restWidth = (await alpha.locator('.wb-tree-label').boundingBox()).width;
  await alpha.hover();
  const hoverWidth = (await alpha.locator('.wb-tree-label').boundingBox()).width;
  assert.equal(hoverWidth, restWidth, 'hover does not resize the title column');
  const children = row => row.locator('xpath=following-sibling::*[1][@data-wb-project-children]');
  const projectChildren = children(project);
  const ownRows = container => container.locator(':scope > [data-wb-kind="session"]');
  await projectChildren.getByRole('button', { name: 'Show more', exact: true }).waitFor();
  assert.equal(await ownRows(projectChildren).count(), 10);
  await projectChildren.getByRole('button', { name: 'Show more', exact: true }).click();
  assert.equal(await ownRows(projectChildren).filter({ hasText: 'Workbench' }).count(), 12);
  const projectLabel = project.getByRole('button', { name: 'workspace', exact: true });
  const addSubprojectOutline = await folderOutline(project.getByRole('button', { name: 'Add subproject', exact: true }));
  await page.mouse.move(1200, 400);
  const openOutline = await folderOutline(projectLabel);
  await saveFolderScreenshot(project, 'folder-project-open');
  await projectLabel.click();
  await page.mouse.move(1200, 400);
  const closedOutline = await folderOutline(projectLabel);
  await saveFolderScreenshot(project, 'folder-project-closed');
  assert.equal(await projectLabel.getAttribute('aria-expanded'), 'false');
  assert.equal(await tree.locator('[data-wb-kind="session"]').count(), 0);
  await projectLabel.press('Enter');
  assert.equal(await projectLabel.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await folderOutline(projectLabel), openOutline);
  assert.ok(Math.abs((await titleBounds(project)).x - projectTitleBounds.x) <= 1, 'folder opening keeps the project title in the same column');
  assert.equal(await ownRows(projectChildren).count(), 10);
  await projectChildren.getByRole('button', { name: 'Show more', exact: true }).click();
  const scheduledMark = row => row.getByRole('img', { name: 'Has an active scheduled task' });
  assert.equal(await scheduledMark(alpha).count(), 0);
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'session-clock-before.png') });
  await recordMessage('schedule-clock-fixture', 'create');
  await scheduledMark(alpha).waitFor();
  assert.equal(await scheduledMark(beta).count(), 0);
  const scheduledIcon = await scheduledMark(alpha).boundingBox();
  const scheduledTitle = await titleBounds(alpha);
  const titleColumnWidth = async row => (await row.locator('.wb-tree-label').boundingBox()).width;
  const scheduledTitleWidth = await titleColumnWidth(alpha);
  assert.equal(scheduledIcon.width, 14);
  assert.ok(scheduledIcon.x >= scheduledTitle.x + scheduledTitle.width);
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'session-clock-after.png') });
  await alpha.hover();
  const scheduledActions = await actionBoxes(alpha);
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'session-clock-hover.png') });
  assert.equal(await scheduledMark(alpha).isVisible(), false, 'hover hides the scheduled clock');
  const alphaBox = await alpha.boundingBox();
  const hoveredPin = scheduledActions[1];
  assertSameColumn(scheduledIcon, hoveredPin, 'resting clock and hover pin');
  assertSameColumn(hoveredPin, await tailSlot(alpha, 'primary').boundingBox(), 'pin occupies primary slot');
  assertSameColumn(scheduledActions[0], await tailSlot(alpha, 'menu').boundingBox(), 'menu occupies menu slot');
  assert.equal(scheduledIcon.y + scheduledIcon.height / 2, alphaBox.y + alphaBox.height / 2,
    'clock is centered vertically in the row');
  await beta.hover();
  const ordinaryActions = await actionBoxes(beta);
  assert.deepEqual(scheduledActions.map(({ x, width }) => [x, width]), ordinaryActions.map(({ x, width }) => [x, width]));
  const menuBeforeResize = ordinaryActions[0];
  await startSidebarDrag();
  await page.mouse.move(290, 200, { steps: 5 });
  await page.mouse.up();
  await alpha.hover();
  const [narrowMenu, narrowPin] = await actionBoxes(alpha);
  const narrowRow = await alpha.boundingBox();
  assert.ok(Math.abs(narrowRow.x + narrowRow.width - centerX(narrowPin) - 16.5) <= 0.5, 'pin remains 16.5px from the row edge');
  assert.ok(Math.abs(centerX(narrowMenu) - centerX(menuBeforeResize) + 58) <= 0.5, 'resize translates the entire icon grid');
  await startSidebarDrag();
  await page.mouse.move(348, 200, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(1200, 400);
  await scheduledMark(alpha).waitFor();
  const mainConversation = page.locator('[data-slot="main.conversation"]');
  const mainSeat = mainConversation.locator('[data-composer-seat]');
  const noticeSelector = '[data-slot="main.conversation"] [data-workbench-sidebar-notice]';
  const sidebarNotice = page.locator(noticeSelector);
  const assertSidebarNotice = async (row, baseline, role, text) => {
    try {
      await sidebarNotice.getByRole(role).getByText(text, { exact: true }).waitFor({ timeout: 4000 });
    } catch (cause) {
      const mounts = await page.locator('[data-workbench-sidebar-notice]').evaluateAll(notices => notices.map(notice => {
        const ancestors = [];
        for (let node = notice; node && ancestors.length < 12; node = node.parentElement) {
          ancestors.push({ tag: node.localName, slot: node.getAttribute('data-slot'), phase: node.getAttribute('data-phase'),
            content: node.hasAttribute('data-conversation-content'), display: getComputedStyle(node).display });
        }
        return { text: notice.textContent, ancestors };
      }));
      throw new Error(`Expected a visible ${role} in the main conversation: ${text}; mounts=${JSON.stringify(mounts)}`, { cause });
    }
    await mainSeat.waitFor();
    const [notice, seat] = await Promise.all([sidebarNotice.boundingBox(), mainSeat.boundingBox()]);
    assert.ok(notice && seat, 'the conversation notice and whole composer seat are visible');
    assert.equal(notice.width, 300, 'feedback uses the standard Summary width in CSS pixels');
    assert.ok(notice.y >= seat.y + seat.height,
      `feedback must sit below the whole composer seat without intersecting it: ${JSON.stringify({ notice, seat })}`);
    assert.equal(await tree.getByText(text, { exact: true }).count(), 0);
    assert.deepEqual(await row.boundingBox(), baseline, 'feedback does not move or resize the sidebar row');
  };
  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await mainSeat.waitFor();
  await alpha.scrollIntoViewIfNeeded();
  const alphaBeforeNotice = await alpha.boundingBox();
  await alpha.click({ button: 'right' });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('menuitem', { name: 'Permanently delete', exact: true }).click();
  const deleteFailure = 'Could not delete this session. Check that it has finished and try again.';
  await assertSidebarNotice(alpha, alphaBeforeNotice, 'alert', deleteFailure);
  await saveFolderScreenshot(sidebarNotice, 'sidebar-delete-notice');
  await sidebarNotice.getByRole('button', { name: 'Close', exact: true }).click();
  await sidebarNotice.waitFor({ state: 'detached', timeout: 1000 });
  assert.deepEqual(await alpha.boundingBox(), alphaBeforeNotice, 'manual close leaves the sidebar row unchanged');
  await recordMessage('schedule-clock-fixture', 'pause');
  await scheduledMark(alpha).waitFor({ state: 'detached' });
  await recordMessage('schedule-clock-fixture', 'resume');
  await scheduledMark(alpha).waitFor();
  const activityToggle = header.getByRole('button', { name: 'View activity' });
  await activityToggle.click();
  const scheduledActivity = page.locator('[data-workbench-activity-list]').getByRole('button', { name: /Workbench alpha/ });
  await scheduledMark(scheduledActivity).waitFor();
  const activityClock = await scheduledMark(scheduledActivity).boundingBox();
  await activityToggle.click();
  await tree.waitFor({ state: 'visible' });
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await page.mouse.move(1200, 400);
  const scheduledUnread = alpha.getByRole('img', { name: 'Unread', exact: true });
  await scheduledUnread.waitFor();
  await saveFolderScreenshot(alpha, 'session-clock-unread');
  assert.equal(await alpha.locator('.wb-status-scheduled').count(), 0, 'unread dot replaces the clock in the project row');
  assertSameColumn(await scheduledUnread.boundingBox(), scheduledIcon, 'unread dot and idle clock');
  assert.equal(await titleColumnWidth(alpha), scheduledTitleWidth, 'unread does not change the title column width');
  await activityToggle.click();
  const activityUnread = scheduledActivity.getByRole('img', { name: 'Unread', exact: true });
  await activityUnread.waitFor();
  assert.equal(await scheduledActivity.locator('.wb-status-scheduled').count(), 0, 'unread dot replaces the clock in activity');
  assertSameColumn(await activityUnread.boundingBox(), activityClock, 'activity unread dot and idle clock');
  await activityToggle.click();
  await tree.waitFor({ state: 'visible' });
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await page.mouse.move(1200, 400);
  await scheduledMark(alpha).waitFor();
  assertSameColumn(await scheduledMark(alpha).boundingBox(), scheduledIcon, 'acknowledging unread restores the clock in place');
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-beta');
  await scheduledMark(beta).waitFor();
  assert.equal(await scheduledMark(alpha).count(), 0, 'the prior target loses its clock after reassignment');
  await recordMessage('schedule-clock-fixture', 'target:new');
  await scheduledMark(beta).waitFor({ state: 'detached' });
  assert.equal(await scheduledMark(alpha).count(), 0, 'runs in new sessions have no current sidebar target');
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-alpha');
  await scheduledMark(alpha).waitFor();
  await recordMessage('schedule-clock-fixture', 'delete');
  await scheduledMark(alpha).waitFor({ state: 'detached' });
  const archive = tree.locator('[data-workbench-archived]');
  async function checkMenuDensity(name, groups) {
    const menu = page.getByRole('menu', { name: name + ' menu', exact: true });
    await menu.waitFor();
    const density = await menu.evaluate(element => {
      const buttons = [...element.querySelectorAll('button')];
      const first = getComputedStyle(buttons[0]);
      const area = element.getBoundingClientRect();
      const bounds = buttons.map(button => button.getBoundingClientRect());
      return {
        fontSize: first.fontSize,
        lineHeight: first.lineHeight,
        rowHeights: [...new Set(bounds.map(rect => rect.height))],
        rowSteps: [...new Set(bounds.slice(1).map((rect, index) => rect.y - bounds[index].y))].sort((a, b) => a - b),
        outerInsets: [bounds[0].top - area.top, area.bottom - bounds.at(-1).bottom],
        groups: element.querySelectorAll('hr').length,
      };
    });
    assert.deepEqual(density, {
      fontSize: '13px', lineHeight: '16px', rowHeights: [24], rowSteps: [24, 35],
      outerInsets: [5, 5], groups,
    }, name + ' menu density at 100%');
    if (process.env.DSH_TEST_ARTIFACTS) {
      await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
      await menu.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, name.toLowerCase() + '-menu.png') });
    }
  }
  const archiveLabel = archive.getByRole('button', { name: 'Archived', exact: true });
  assert.equal(await recents.locator('..').locator('xpath=following-sibling::*[1]').getAttribute('data-workbench-archived'), 'true');
  await archiveLabel.click({ button: 'right' });
  assert.equal(await page.getByRole('menu', { name: 'Section menu' }).count(), 0);
  await alpha.click({ button: 'right' });
  await checkMenuDensity('Session', 4);
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  const archivedAlpha = archive.locator('[data-row-key="archived:workbench-test-alpha"]');
  await archivedAlpha.waitFor();
  await alpha.waitFor({ state: 'detached' });
  await archiveLabel.click();
  await archivedAlpha.waitFor({ state: 'detached' });
  await archiveLabel.click();
  await archivedAlpha.hover();
  await archivedAlpha.getByRole('button', { name: 'Unarchive session' }).click();
  await archivedAlpha.waitFor({ state: 'detached' });
  await alpha.waitFor();
  console.log('PASS fixed Archived section and host archive/restore round trip.');
  await alpha.hover();
  const alphaActions = () => alpha.locator('.wb-tree-action').evaluateAll(buttons =>
    buttons.map(button => button.getBoundingClientRect().x));
  const readPositions = await alphaActions();
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  const unreadMark = alpha.locator('.wb-status-unread');
  await page.mouse.move(900, 200);
  await unreadMark.waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'sidebar-unread.png') });
  assertSameColumn(await unreadMark.boundingBox(), hoveredPin, 'unread dot and hover pin');
  await alpha.hover();
  await unreadMark.waitFor({ state: 'hidden' });
  assert.deepEqual(await alphaActions(), readPositions);
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'sidebar-unread-hover.png') });
  await page.mouse.move(900, 200);
  await unreadMark.waitFor();
  const bell = page.getByRole('button', { name: 'View activity' });
  await bell.locator('.wb-status-unread').waitFor();
  await bell.click();
  const activity = page.locator('[data-workbench-activity-list]');
  const priority = activity.locator('section').filter({ has: page.getByRole('heading', { name: 'Priority' }) });
  const previewRow = priority.getByRole('button', { name: /Workbench alpha/i });
  await previewRow.getByText(/^Activity preview fixture/).waitFor();
  async function checkActivityText(row, state) {
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.locator('body[data-ds-dark-theme]').waitFor({ state: theme === 'dark' ? 'attached' : 'detached' });
      if (state === 'hover') await row.hover();
      const colors = await Promise.all(['.wb-activity-heading > span', '.wb-activity-heading small', '.wb-activity-preview']
        .map(selector => row.locator(selector).evaluate(questionPalette)));
      const contrasts = colors.map(({ text, surface }) => {
        const composed = surface.map((channel, i) => channel + (text[i] - channel) * text[3] / 255);
        return questionContrast(composed, surface);
      });
      console.log(`Activity text ${theme}/${state}: ${contrasts.map(value => value.toFixed(2)).join(' / ')}`);
      await saveFolderScreenshot(row, `activity-text-${theme}-${state}`);
      const [title, project, preview] = contrasts;
      assert.ok(title > project && project > preview && preview >= 4.5,
        `${theme}/${state}: distinct title, project, and preview levels with readable preview (${contrasts})`);
    }
  }
  await page.mouse.move(900, 200);
  await checkActivityText(previewRow, 'rest');
  await checkActivityText(previewRow, 'hover');
  await previewRow.click();
  const selectedActivityRow = activity.getByRole('button', { name: /Workbench alpha/i });
  await page.mouse.move(900, 200);
  assert.equal(await selectedActivityRow.getAttribute('aria-current'), 'true');
  await checkActivityText(selectedActivityRow, 'selected');
  await selectedActivityRow.getByRole('img', { name: 'Unread', exact: true }).waitFor({ state: 'detached' });
  await bell.locator('.wb-status-unread').waitFor({ state: 'detached' });
  await bell.click();
  await unreadMark.waitFor({ state: 'detached' });
  console.log('PASS unread hover preserves action positions and Activity selection acknowledges manual unread.');

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(host.url).origin });
  await alpha.click({ button: 'right' });
  const alphaMenu = page.getByRole('menu', { name: 'Session menu', exact: true });
  const renameWithShortcut = alphaMenu.getByRole('menuitem', { name: 'Rename', exact: true });
  const renameShortcut = await renameWithShortcut.getAttribute('aria-keyshortcuts');
  assert.ok(renameShortcut);
  assert.equal(await renameWithShortcut.locator('svg').count(), 1);
  await renameWithShortcut.press('Escape');
  await page.keyboard.press(renameShortcut);
  const shortcutRename = page.getByRole('dialog', { name: 'Rename session', exact: true });
  await shortcutRename.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await shortcutRename.waitFor({ state: 'detached' });
  await alpha.click({ button: 'right' });
  const copyItem = alphaMenu.getByRole('menuitem', { name: 'Copy', exact: true });
  const moveItem = alphaMenu.getByRole('menuitem', { name: 'Move session', exact: true });
  await moveItem.hover();
  const moveMenu = page.getByRole('menu', { name: 'Move session', exact: true });
  await moveMenu.waitFor();
  await copyItem.hover();
  await moveMenu.waitFor({ state: 'detached' });
  const copyMenu = page.getByRole('menu', { name: 'Copy', exact: true });
  await copyMenu.waitFor();
  const [parentBounds, copyBounds] = await Promise.all([alphaMenu.boundingBox(), copyMenu.boundingBox()]);
  assert.ok(copyBounds.x > parentBounds.x + parentBounds.width - 10, 'hover opens Copy next to the visible parent');
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'session-copy-submenu.png') });
  const copyLink = copyMenu.getByRole('menuitem', { name: 'Copy session link', exact: true });
  const linkReason = 'Session links are not supported here.';
  assert.equal(await copyLink.isDisabled(), true);
  assert.equal(await copyLink.getAttribute('aria-description'), linkReason);
  assert.equal(await copyLink.getByText(linkReason, { exact: true }).isVisible(), true);
  const clipboardBefore = await page.evaluate(() => navigator.clipboard.readText());
  const linkBounds = await copyLink.boundingBox();
  await page.mouse.click(linkBounds.x + linkBounds.width / 2, linkBounds.y + linkBounds.height / 2);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), clipboardBefore);
  await copyMenu.getByRole('menuitem', { name: 'Copy working directory' }).click();
  await page.waitForFunction(async expected => await navigator.clipboard.readText() === expected, join(temp, 'workspace'));
  await alpha.click({ button: 'right' });
  await copyItem.focus();
  assert.equal(await copyItem.getAttribute('aria-description'), linkReason);
  await copyItem.press('ArrowRight');
  const markdownCopy = copyMenu.getByRole('menuitem', { name: 'Copy as Markdown' });
  assert.equal(await markdownCopy.evaluate(button => document.activeElement === button), true);
  assert.equal(await copyLink.getByText(linkReason, { exact: true }).isVisible(), true);
  await markdownCopy.press('ArrowLeft');
  await copyMenu.waitFor({ state: 'detached' });
  assert.equal(await copyItem.evaluate(button => document.activeElement === button), true);
  await copyItem.press('ArrowRight');
  await markdownCopy.click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes('Activity preview fixture'));
  console.log('PASS icons, effective shortcut hints, flyout mouse and keyboard, and clipboard contents.');
  await alpha.hover();
  const pinChat = alpha.getByRole('button', { name: 'Pin Chat', exact: true });
  const unpinChat = alpha.getByRole('button', { name: 'Unpin Chat', exact: true });
  const pinShape = button => button.locator('svg path').evaluate(path => {
    const style = getComputedStyle(path);
    return { path: path.getAttribute('d'), fill: style.fill, stroke: style.stroke, color: style.color };
  });
  const outline = await pinShape(pinChat);
  assert.equal(outline.fill, 'none');
  assert.equal(outline.stroke, outline.color);
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'sidebar-unpinned.png') });
  await pinChat.click();
  await unpinChat.waitFor();
  assert.equal(await unpinChat.getAttribute('aria-pressed'), 'true');
  const solid = await pinShape(unpinChat);
  assert.notEqual(solid.path, outline.path);
  assert.equal(solid.fill, solid.color);
  assert.equal(solid.stroke, 'none');
  assert.equal(await ownRows(projectChildren).first().getAttribute('data-row-key'), 'session:workbench-test-alpha');
  await page.mouse.move(1200, 400);
  await unpinChat.blur();
  assert.equal(await unpinChat.evaluate(button => getComputedStyle(button).opacity), '1');
  if (process.env.DSH_TEST_ARTIFACTS) await alpha.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'sidebar-pinned.png') });
  const pinnedX = await unpinChat.evaluate(button => button.getBoundingClientRect().x);
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await page.mouse.move(900, 200);
  await unreadMark.waitFor();
  assert.equal(await unpinChat.evaluate(button => button.getBoundingClientRect().x), pinnedX);
  await alpha.hover();
  await unreadMark.waitFor({ state: 'hidden' });
  assert.equal(await unpinChat.evaluate(button => button.getBoundingClientRect().x), pinnedX);
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await unpinChat.click();
  await alpha.hover();
  await pinChat.waitFor();
  assert.equal(await pinChat.getAttribute('aria-pressed'), 'false');
  const restored = await pinShape(pinChat);
  assert.equal(restored.path, outline.path);
  assert.equal(restored.fill, 'none');
  assert.equal(restored.stroke, restored.color);
  console.log('PASS pin icon switches from outline to solid and back when unpinned.');
  assert.equal(await ownRows(projectChildren).first().getAttribute('data-row-key'), 'session:workbench-test-alpha');
  await recordMessage('workbench-test-extra-9', 'Synthetic activity event');
  await ownRows(projectChildren).first().filter({ hasText: 'Workbench extra-9' }).waitFor();
  console.log('PASS real host user-message event advances the chat without inference.');
  const searchDialog = page.getByRole('dialog', { name: 'Search sessions', exact: true });
  const query = searchDialog.getByRole('searchbox', { name: 'Search sessions' });
  await searchSessions.click();
  await query.waitFor();
  assert.equal(await query.evaluate(input => input === document.activeElement), true);
  await query.fill('Review the edited files');
  await searchDialog.getByRole('button', { name: /Workbench alpha/ }).waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'session-search.png') });
  await query.fill('No session matches 9d64c3');
  await searchDialog.getByText('No matching sessions.', { exact: true }).waitFor();
  await query.press('Escape');
  await searchDialog.waitFor({ state: 'detached' });
  assert.equal(await searchSessions.evaluate(button => button === document.activeElement), true);
  await searchSessions.click();
  await query.waitFor();
  await page.mouse.click(1200, 400);
  await searchDialog.waitFor({ state: 'detached' });
  await searchSessions.click();
  await query.fill('workbench beta');
  await searchDialog.getByRole('button', { name: /Workbench beta/ }).waitFor();
  await query.press('Enter');
  await searchDialog.waitFor({ state: 'detached' });
  await beta.locator('[aria-current="true"]').waitFor();
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  console.log('PASS sidebar search opens content and title matches, handles no match, and restores focus on dismissal.');
  assert.equal(await tree.getByRole('button', { name: 'New Section', exact: true }).count(), 0);
  await newSection.click();
  await tree.getByRole('textbox', { name: 'Section name' }).waitFor();
  await page.locator('[data-workbench-rail]').getByRole('button', { name: 'Conversation', exact: true }).click();
  await tree.locator('[data-workbench-draft]').waitFor({ state: 'detached' });
  await newSection.click();
  await page.getByRole('textbox', { name: 'Section name' }).fill('Engineering');
  await page.getByRole('textbox', { name: 'Section name' }).press('Enter');
  const engineering = tree.locator('.wb-tree-section').filter({ has: page.getByRole('button', { name: 'Engineering', exact: true }) });
  assert.equal(await tree.locator('[data-wb-kind="section"]').first().innerText().then(x => x.trim()), 'Engineering');
  await engineering.locator('[data-wb-kind="section"]').dragTo(tree.locator('[data-workbench-tree-end]'));
  await tree.locator('[data-wb-kind="section"]').last().getByRole('button', { name: 'Engineering' }).waitFor();
  await project.dragTo(engineering.locator('[data-wb-kind="section"]'));
  await engineering.getByRole('button', { name: 'workspace', exact: true }).waitFor();
  const projectMenu = page.getByRole('menu', { name: 'Project menu', exact: true });
  await project.getByRole('button', { name: 'workspace', exact: true }).click({ button: 'right' });
  await checkMenuDensity('Project', 3);
  const menuLabels = await projectMenu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await project.hover();
  await project.getByRole('button', { name: 'Project menu', exact: true }).click();
  assert.deepEqual(await projectMenu.getByRole('menuitem').allTextContents(), menuLabels);
  assert.equal(await projectMenu.getByRole('separator').count(), 3);
  await projectMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const projectEditor = page.getByRole('dialog', { name: 'Edit project', exact: true });
  const projectTitle = projectEditor.getByRole('textbox', { name: 'Project name' });
  const projectNameOutline = await folderOutline(projectEditor.locator('.wb-project-name'));
  const sourceFolderOutline = await folderOutline(projectEditor.locator('.wb-folder-row').first());
  const addSourceOutline = await folderOutline(projectEditor.getByRole('button', { name: 'Add folder' }));
  if (process.env.DSH_TEST_ARTIFACTS) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await projectEditor.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'edit-project.png') });
  }
  const folderRow = projectEditor.locator('.wb-folder-row').first();
  await folderRow.hover();
  const tooltip = folderRow.getByRole('tooltip');
  await tooltip.waitFor();
  assert.equal(await tooltip.textContent(), await realpath(join(temp, 'workspace')));
  await projectTitle.hover();
  await tooltip.waitFor({ state: 'hidden' });
  await projectTitle.fill('Discard me');
  await projectEditor.getByRole('button', { name: /^Remove folder/ }).click();
  await page.mouse.click(5, 5);
  await projectEditor.waitFor({ state: 'detached' });
  await project.click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  assert.equal(await projectTitle.inputValue(), 'workspace');
  await projectEditor.getByRole('button', { name: /^Remove folder/ }).waitFor();
  await projectEditor.getByRole('button', { name: 'Add folder' }).click();
  const folderPicker = page.getByRole('dialog', { name: 'Choose working directory' });
  await folderPicker.getByRole('textbox').fill(join(temp, 'workspace', 'child-project'));
  await folderPicker.getByRole('button', { name: 'Use this directory' }).click();
  await projectTitle.fill('Renamed workspace');
  await projectEditor.getByRole('button', { name: 'Save' }).click();
  await tree.getByRole('button', { name: 'Renamed workspace', exact: true }).click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  assert.equal(await projectTitle.inputValue(), 'Renamed workspace');
  await projectTitle.fill('workspace');
  await projectEditor.getByRole('button', { name: 'Save' }).click();
  await projectEditor.waitFor({ state: 'detached' });
  await project.click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Section' }).click();
  await page.getByRole('menu', { name: 'Section', exact: true }).getByRole('menuitem', { name: 'Recents', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await project.hover();
  await project.getByRole('button', { name: 'Add subproject', exact: true }).click();
  const createProject = page.getByRole('dialog', { name: 'Create project', exact: true });
  const projectName = createProject.getByRole('textbox', { name: 'Project name' });
  const createButton = createProject.getByRole('button', { name: 'Create project', exact: true });
  const picker = page.getByRole('dialog', { name: 'Choose working directory' });
  const chooseFolder = async path => {
    await picker.getByRole('textbox', { name: 'Directory path' }).fill(path);
    await picker.getByRole('button', { name: 'Use this directory' }).click();
    await picker.waitFor({ state: 'detached' });
  };
  const addRoot = async path => {
    await createProject.getByRole('button', { name: 'Add', exact: true }).click();
    await chooseFolder(path);
  };
  assert.equal(await projectName.evaluate(input => document.activeElement === input), true);
  assert.equal(await tree.locator('[data-workbench-draft]').count(), 0);
  assert.equal(await createButton.isDisabled(), true);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await createProject.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'create-project.png') });
  }
  assert.notEqual(openOutline.path, closedOutline.path, 'opening the project must change the folder silhouette');
  assert.deepEqual(projectNameOutline, closedOutline);
  assert.deepEqual(sourceFolderOutline, closedOutline);
  assert.deepEqual(await folderOutline(createProject.locator('.wb-project-name')), closedOutline);
  assert.deepEqual(await folderOutline(createProject.getByRole('button', { name: 'Add', exact: true })), addSourceOutline);
  assert.deepEqual(addSubprojectOutline, addProjectOutline);
  assert.deepEqual(addProjectOutline, addSourceOutline);
  const newSessionOutline = await folderOutline(project.getByRole('button', { name: 'New session', exact: true }));
  assert.match(newSessionOutline.path, /M12 5H6\.5.*M10 14\.5/);
  assert.deepEqual([newSessionOutline.width, newSessionOutline.stroke, newSessionOutline.decorative], [16, '1.75px', 'true']);
  assert.deepEqual(await folderOutline(recents.getByRole('button', { name: 'New session', exact: true })), newSessionOutline);
  for (const outline of [openOutline, closedOutline, addSourceOutline, addProjectOutline]) {
    assert.deepEqual([outline.width, outline.stroke, outline.decorative], [16, '1.65px', 'true']);
  }
  assert.match(addSourceOutline.path, /M12 10v6M9 13h6/);
  await projectName.fill('child-project');
  assert.equal(await createButton.isDisabled(), true);
  await addRoot(join(temp, 'workspace'));
  await createButton.click();
  await createProject.getByRole('alert').filter({ hasText: 'A project already uses this working folder.' }).waitFor();
  await createProject.getByRole('button', { name: /^Remove folder/ }).click();
  await addRoot(join(temp, 'workspace', 'child-project'));
  await createButton.click();
  await createProject.waitFor({ state: 'detached' });
  await projectChildren.locator('[data-wb-kind="project"]').filter({ hasText: 'child-project' }).waitFor();
  assert.equal(await projectChildren.locator(':scope > [data-wb-kind]').first().getAttribute('data-wb-kind'), 'project');
  await beta.dragTo(child);
  await children(child).locator('[data-row-key="session:workbench-test-beta"]').waitFor();
  const engineeringLabel = engineering.getByRole('button', { name: 'Engineering', exact: true });
  const nestedProjectLabel = child.getByRole('button', { name: 'child-project', exact: true });
  const recentsExpanded = await recentsLabel.getAttribute('aria-expanded');
  await engineeringLabel.click();
  await projectLabel.waitFor({ state: 'detached' });
  await engineeringLabel.press('Enter');
  assert.equal(await projectLabel.getAttribute('aria-expanded'), 'false', 'reopening a section keeps its projects collapsed');
  assert.equal(await recentsLabel.getAttribute('aria-expanded'), recentsExpanded, 'collapsing a section leaves its siblings alone');
  await projectLabel.click();
  assert.equal(await nestedProjectLabel.getAttribute('aria-expanded'), 'false', 'the section collapse also reached nested projects');
  await nestedProjectLabel.click();
  await children(child).locator('[data-row-key="session:workbench-test-beta"]').waitFor();
  await projectLabel.click();
  await projectLabel.click();
  assert.equal(await nestedProjectLabel.getAttribute('aria-expanded'), 'false', 'reopening a project keeps its child projects collapsed');
  await nestedProjectLabel.click();
  await children(child).locator('[data-row-key="session:workbench-test-beta"]').waitFor();
  console.log('PASS collapsing a section or project resets all descendant folders without touching other sections.');
  const port = new URL(host.url).port;
  await host.stop();
  host = undefined;
  host = await startHost(port);
  await page.goto(host.url);
  await tree.waitFor();
  await dismissSignIn();
  await engineering.getByRole('button', { name: 'workspace', exact: true }).waitFor();
  await children(child).locator('[data-row-key="session:workbench-test-beta"]').waitFor();
  assert.equal(await beta.count(), 1);
  console.log('PASS project sections, nested projects, 10-row limit, pin/unpin, cross-project drag and restart persistence.');
  const accountMenu = page.locator('[data-slot="settings.launcher"] button[aria-haspopup="menu"]');
  const toggleView = page.getByRole('button', { name: 'Use native workspace list' });
  const railBounds = await page.locator('[data-workbench-rail]').boundingBox();
  for (const control of [toggleView, accountMenu]) {
    const bounds = await control.boundingBox();
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - railBounds.x - railBounds.width / 2) < 2,
      'wide layout centers both footer actions on the activity rail');
  }
  await accountMenu.click();
  await page.getByRole('menuitem', { name: /Settings/ }).waitFor();
  await page.keyboard.press('Escape');
  await toggleView.click();
  await tree.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Search sessions' }).waitFor();
  await page.getByRole('button', { name: 'Use workbench project list' }).click();
  await tree.waitFor();
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  console.log('PASS native session alpha is selectable.');
  await alpha.locator('[aria-current="true"]').waitFor();
  const userImage = page.locator('[data-message-attachments] button').filter({ has: page.getByAltText('workbench-image.png') });
  const assistantImage = page.locator('[data-chat-flow-kind="assistant-step"] button[data-variant]').filter({ has: page.getByAltText('workbench-image.png') });
  await userImage.waitFor();
  await assistantImage.waitFor();
  assert.equal(await userImage.getAttribute('data-variant'), 'tile');
  assert.equal(await assistantImage.getAttribute('data-variant'), 'single');
  const { width, height } = await userImage.boundingBox();
  assert.deepEqual([width, height], [64, 64]);
  const original = page.getByRole('dialog').getByAltText('workbench-image.png');
  await userImage.click();
  await original.waitFor();
  await original.evaluate(image => image.decode());
  assert.deepEqual(await original.evaluate(image => [image.naturalWidth, image.naturalHeight]), [320, 200]);
  await page.keyboard.press('Escape');
  await original.waitFor({ state: 'detached' });
  if (process.env.DSH_TEST_ARTIFACTS) await userImage.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'user-image-compact.png') });
  console.log('PASS compact user image and full-resolution lightbox, with the assistant image retaining its native variant.');
  const sessionHeader = page.locator('[data-slot="conversation.session.header"] nav').getByText('Workbench alpha', { exact: true });
  assert.equal(await sessionHeader.evaluate(title => getComputedStyle(title).fontSize), '13px');
  const paragraph = page.locator('[data-conversation-content]').getByText('Activity preview fixture', { exact: true });
  assert.deepEqual(await paragraph.evaluate(text => {
    const measure = () => {
      const style = getComputedStyle(text);
      return [style.fontSize, style.lineHeight];
    };
    const baseline = measure();
    const themeSize = '--dsh-content-font-size';
    const bodyStyle = document.body.style;
    const previous = bodyStyle.getPropertyValue(themeSize);
    bodyStyle.setProperty(themeSize, '15px');
    try {
      return [baseline, measure()];
    } finally {
      if (previous) bodyStyle.setProperty(themeSize, previous);
      else bodyStyle.removeProperty(themeSize);
    }
  }), [['14px', '22.75px'], ['14px', '22.75px']], '100% uses the Codex desktop body size with the host text preference');
  const bubble = page.locator('[data-message-bubble]').filter({ hasText: 'Review the edited files' });
  assert.deepEqual(await bubble.evaluate(node => {
    const { fontFamily, fontSize, lineHeight } = getComputedStyle(node);
    return [fontFamily, fontSize, lineHeight];
  }), [await paragraph.evaluate(node => getComputedStyle(node).fontFamily), '14px', '22.75px']);
  const darkTheme = page.locator('body[data-ds-dark-theme]');
  const bubbleFill = () => bubble.evaluate(node => getComputedStyle(node).backgroundColor);
  await darkTheme.waitFor({ state: 'attached' });
  assert.equal(await bubbleFill(), 'rgb(14, 48, 116)');
  await page.emulateMedia({ colorScheme: 'light' });
  await darkTheme.waitFor({ state: 'detached' });
  assert.equal(await bubbleFill(), 'rgb(237, 243, 254)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await darkTheme.waitFor({ state: 'attached' });
  const theme = await page.addStyleTag({ content: 'body { --dsh-content-font-size: 15px !important; --dsh-code-font-size: 15px !important; }' });
  const inlineCode = page.locator('[data-conversation-content] code').filter({ hasText: /^main$/ });
  assert.deepEqual(await inlineCode.evaluate(node => {
    const { fontFamily, fontSize } = getComputedStyle(node);
    return [fontFamily, fontSize];
  }), ['ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace', '12.25px']);
  const assistantCode = page.locator('[data-conversation-content] [data-chat-flow-kind="assistant-step"] [data-code-block-content]');
  const codeFontFamily = await inlineCode.evaluate(node => getComputedStyle(node).fontFamily);
  for (const [name, code] of [
    ['plain', assistantCode.locator('pre > code').filter({ hasText: 'workspace/' })],
    ['highlighted', assistantCode.locator('pre.shiki > code').filter({ hasText: 'const sample' })],
  ]) {
    await code.waitFor();
    const typography = await code.evaluate(node => {
      const { fontFamily, fontSize, lineHeight } = getComputedStyle(node);
      return { fontFamily, fontSize, lineHeight };
    });
    if (process.env.DSH_TEST_ARTIFACTS) {
      console.log(`Assistant ${name} code block typography:`, typography);
      await code.locator('xpath=ancestor::*[@data-code-wrap][1]').screenshot({
        path: join(process.env.DSH_TEST_ARTIFACTS, `assistant-code-block-${name}.png`),
      });
    }
    assert.deepEqual(typography, {
      fontFamily: codeFontFamily,
      fontSize: '12px', lineHeight: '20px',
    }, 'assistant code blocks use Codex typography with a 15px host code preference');
  }
  console.log('PASS assistant code block typography for plain and highlighted fences.');
  const duration = page.getByRole('button', { name: /^Completed in / });
  await duration.waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) {
    await duration.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'completed-duration-typography.png') });
  }
  assert.equal(await duration.locator('span').first().evaluate(label => getComputedStyle(label).fontSize), '14px',
    'completed timing uses the Workbench reference size with a 15px host preference');
  if (await duration.getAttribute('aria-expanded') === 'false') await duration.click();
  const toolSummary = page.locator('[data-conversation-content] [data-step-process]')
    .getByRole('button', { name: /^Read files/ });
  await toolSummary.waitFor();
  const summaryLabel = toolSummary.getByText(/^Read files/);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await toolSummary.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'tool-summary-typography.png') });
    const sample = await paragraph.evaluateHandle(node => {
      const span = document.createElement('span');
      span.dataset.workbenchTypefaceSample = '';
      span.textContent = '我会先核对 Harness 主检出和几个开发工作树。';
      node.append(document.createElement('br'), span);
      return span;
    });
    try {
      const client = await page.context().newCDPSession(page);
      await client.send('DOM.enable');
      await client.send('CSS.enable');
      const { root } = await client.send('DOM.getDocument');
      const { nodeId } = await client.send('DOM.querySelector', {
        nodeId: root.nodeId, selector: '[data-workbench-typeface-sample]',
      });
      console.log('Conversation platform fonts:', await client.send('CSS.getPlatformFontsForNode', { nodeId }));
      await client.detach();
      await page.locator('[data-workbench-typeface-sample]').screenshot({
        path: join(process.env.DSH_TEST_ARTIFACTS, 'assistant-typeface.png'),
      });
    } finally {
      await sample.evaluate(span => { span.previousSibling.remove(); span.remove(); });
      await sample.dispose();
    }
  }
  const toolSummaryTypography = await summaryLabel.evaluate(label => {
    const { fontFamily, fontSize, lineHeight, fontWeight } = getComputedStyle(label);
    return { text: label.textContent, fontFamily, fontSize, lineHeight, fontWeight };
  });
  console.log('Tool summary typography:', toolSummaryTypography);
  const assistantFont = await paragraph.evaluate(node => getComputedStyle(node).fontFamily);
  console.log('Assistant font family:', assistantFont);
  assert.match(assistantFont, /^-apple-system, (?:BlinkMacSystemFont|"?system-ui"?), "Segoe UI", sans-serif$/);
  assert.equal(toolSummaryTypography.fontFamily, assistantFont);
  assert.equal(toolSummaryTypography.fontWeight, '430');
  assert.equal(toolSummaryTypography.fontSize, '14px',
    'tool summary uses the Workbench reference size with a 15px host preference');
  assert.equal(await toolSummary.getAttribute('aria-expanded'), 'false');
  await toolSummary.click();
  assert.equal(await toolSummary.getAttribute('aria-expanded'), 'true');
  await toolSummary.click();
  assert.equal(await toolSummary.getAttribute('aria-expanded'), 'false');
  await duration.click();
  assert.equal(await duration.getAttribute('aria-expanded'), 'false');
  console.log('PASS tool summary typography and native tool and turn disclosure.');
  const composer = page.locator('[data-composer-card]');
  const draft = composer.locator('[data-composer-input]');
  const placeholder = composer.locator('[data-composer-placeholder]');
  const typography = node => {
    const { fontSize, lineHeight } = getComputedStyle(node);
    return [fontSize, lineHeight];
  };
  assert.deepEqual(await placeholder.evaluate(typography), ['13.5px', '24px']);
  await verifyChatWidthControls(page);
  await saveFolderScreenshot(page.locator('body'), 'chat-no-width-control');
  await checkFilePreview(page);
  await draft.fill('输入框部分的字体也是，codex的比较小，dsh很大');
  await draft.press('Shift+Enter');
  await page.keyboard.insertText('第二行输入文字');
  const draftLines = await draft.evaluate(node => {
    const textNodes = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const tops = new Set();
    for (let text; (text = textNodes.nextNode());) {
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(rect.top);
    }
    return [...tops];
  });
  assert.equal(draftLines.length, 2);
  assert.equal(draftLines[1] - draftLines[0], 24);
  assert.deepEqual(await draft.evaluate(typography), ['13.5px', '24px']);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await composer.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'composer-typography.png') });
    await bubble.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'user-message-bubble.png') });
  }
  await draft.press('ControlOrMeta+A');
  await draft.press('Backspace');
  await placeholder.waitFor();
  const changedFiles = page.locator('[data-changed-files]');
  const changesTitle = changedFiles.getByText('Edited 5 files', { exact: true });
  const changesTotal = changedFiles.getByText('+22', { exact: true });
  const changedRows = changedFiles.getByRole('listitem');
  const firstFile = changedRows.first().getByRole('button');
  const fold = changedFiles.getByRole('button', { name: 'Show all 5 changed files' });
  assert.deepEqual(await changesTitle.evaluate(typography), ['14px', '20px']);
  assert.deepEqual(await changesTotal.evaluate(typography), ['13px', '18px']);
  assert.deepEqual(await firstFile.getByText(changedPaths[0], { exact: true }).evaluate(typography), ['14px', '22px']);
  assert.deepEqual(await firstFile.getByText('+18', { exact: true }).evaluate(typography), ['13px', '22px']);
  assert.equal((await firstFile.boundingBox()).height, 36);
  assert.equal((await fold.evaluate(typography))[0], '14px');
  assert.equal(await changedRows.count(), 4);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await changedFiles.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'edited-files-typography.png') });
  }
  await fold.click();
  assert.equal(await changedRows.count(), 5);
  await changedFiles.getByRole('button', { name: 'Collapse changed files', exact: true }).click();
  assert.equal(await changedRows.count(), 4);
  await firstFile.hover();
  const hoverDiff = page.locator('[data-changes-hover-preview]');
  const contextRow = hoverDiff.locator('[data-diff-line="context"]');
  await contextRow.getByText('archiveChats', { exact: true }).waitFor();
  assert.deepEqual(await contextRow.getByText('archiveChats', { exact: true }).evaluate(typography), ['12px', '22px']);
  assert.deepEqual(await contextRow.getByText('32', { exact: true }).first().evaluate(typography), ['12px', '22px']);
  assert.equal((await contextRow.boundingBox()).height, 22);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await hoverDiff.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'hover-diff-typography.png') });
  }
  await page.mouse.move(100, 100);
  await hoverDiff.waitFor({ state: 'detached' });
  await checkTurnError({ page, recordMessage, saveScreenshot: saveFolderScreenshot });
  await theme.evaluate(node => node.remove());
  console.log('PASS composer, Edited files card and hover diff typography at 100% with 15px host preferences, plus dark and light user bubbles.');
  const question = page.locator('[data-question-key]');
  const questionPager = question.locator('footer > div:first-child');
  const questionCard = question.locator(':scope > section');
  const questionRadio = question.getByRole('radio');
  const questionSubmit = question.getByRole('button', { name: 'Submit', exact: true });
  const answerBox = question.locator('textarea');
  const questionNumber = questionRadio.first().locator(':scope > span:first-child');
  const markerStyle = element => {
    const { color, backgroundColor, borderTopWidth, fontSize, fontWeight, lineHeight, width, height } = getComputedStyle(element);
    return { color, backgroundColor, borderTopWidth, fontSize, fontWeight, lineHeight, width, height };
  };
  // The host's CSS may serialize a color-mix as color(srgb ...), not as rgb().
  function questionPalette(element) {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = color => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    };
    const appearance = node => {
      const style = getComputedStyle(node);
      return { text: rgba(style.color), fill: rgba(style.backgroundColor) };
    };
    const backgrounds = node => {
      const layers = [];
      for (; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
      context.clearRect(0, 0, 1, 1);
      for (const layer of layers.reverse()) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    };
    if (!element.matches('[data-option-row]')) {
      const style = getComputedStyle(element);
      return { ...appearance(element), surface: backgrounds(element), opacity: Number(style.opacity),
        border: parseFloat(style.borderTopWidth) > 0 && rgba(style.borderTopColor)[3] > 0 };
    }
    const option = element.querySelector('[role="radio"]');
    const [label, recommendation] = option.querySelector('[data-option-line]').children;
    const style = getComputedStyle(element);
    const button = getComputedStyle(option);
    const outline = [style, button].some(value => value.outlineStyle !== 'none' &&
      parseFloat(value.outlineWidth) > 0 && rgba(value.outlineColor)[3] > 0);
    const check = getComputedStyle(option, '::after');
    return {
      surface: backgrounds(option),
      selectionMark: check.content !== 'none' && check.visibility === 'visible' &&
        parseFloat(check.borderRightWidth) > 0 && rgba(check.borderRightColor)[3] > 0,
      border: [style, button].some(value => ['Top', 'Right', 'Bottom', 'Left'].some(side =>
        value[`border${side}Style`] !== 'none' && parseFloat(value[`border${side}Width`]) > 0 &&
        rgba(value[`border${side}Color`])[3] > 0)),
      ring: outline || [style, button].some(value => value.boxShadow !== 'none'),
      focusVisible: option.matches(':focus-visible'), label: appearance(label),
      number: appearance(option.firstElementChild), numberSurface: backgrounds(option.firstElementChild),
      recommendation: recommendation ? appearance(recommendation) : null,
    };
  };
  function questionContrast(a, b) {
    const luminance = color => color.slice(0, 3).reduce((sum, channel, index) => {
      const srgb = channel / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] *
        (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
    }, 0);
    const [y1, y2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (y1 + 0.05) / (y2 + 0.05);
  };
  const questionRow = option => option.locator('xpath=..');
  const inspectQuestionRow = async option => {
    const row = questionRow(option);
    await row.evaluate(async node => {
      await Promise.all(node.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSTransition)
        .map(animation => animation.finished.catch(() => {})));
    });
    return row.evaluate(questionPalette);
  };
  const saveQuestionScreenshot = async name => {
    if (process.env.DSH_TEST_ARTIFACTS) await questionCard.screenshot({
      path: join(process.env.DSH_TEST_ARTIFACTS, `${name}.png`),
    });
  };
  const questionThemes = ['light', 'dark'];
  const setQuestionTheme = async colorScheme => {
    await page.emulateMedia({ colorScheme });
    await darkTheme.waitFor({ state: colorScheme === 'dark' ? 'attached' : 'detached' });
  };
  const disabledQuestionSubmit = {};
  const questionAnswer = join(temp, 'activity.answer');
  const assertQuestionAnswer = async expected => {
    await question.waitFor({ state: 'hidden' });
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await access(questionAnswer).then(() => true, () => false)) {
        assert.deepEqual(JSON.parse(await readFile(questionAnswer, 'utf8')).answers, expected);
        await rm(questionAnswer);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Native question service did not record the answer');
  };
  await recordMessage('question-card-fixture', 'single');
  await question.waitFor();
  await questionPager.waitFor({ state: 'hidden' });
  if (process.env.DSH_TEST_ARTIFACTS) {
    await questionCard.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'question-card-single.png') });
  }
  assert.deepEqual(await question.locator('h2').evaluate(typography), ['13px', '20px']);
  assert.deepEqual(await question.locator('[data-option-line] > span:first-child').first().evaluate(typography), ['13px', '18px']);
  assert.deepEqual(await question.locator('[data-option-description]').first().evaluate(typography), ['13px', '18px']);
  assert.deepEqual(await answerBox.evaluate(typography), ['13px', '20px']);
  assert.deepEqual(await questionSubmit.evaluate(typography), ['13px', '18px']);
  const wideInput = await answerBox.boundingBox();
  const wideSubmit = await questionSubmit.boundingBox();
  assert.equal(wideSubmit.height, 28);
  assert.ok(wideInput.x + wideInput.width < wideSubmit.x &&
    Math.abs(wideInput.y + wideInput.height / 2 - (wideSubmit.y + wideSubmit.height / 2)) <= 2,
  'free text and actions are on the same row without overlapping');
  assert.equal(await question.getByRole('radiogroup').count(), 1);
  await page.mouse.move(100, 100);
  assert.equal(await questionSubmit.isDisabled(), true, 'an unanswered question cannot submit');
  for (const colorScheme of questionThemes) {
    await setQuestionTheme(colorScheme);
    disabledQuestionSubmit[colorScheme] = await questionSubmit.evaluate(questionPalette);
    await saveQuestionScreenshot(`question-card-${colorScheme}-unanswered`);
  }
  const restingMarker = await questionNumber.evaluate(markerStyle);
  assert.deepEqual([restingMarker.fontSize, restingMarker.fontWeight, restingMarker.lineHeight,
    restingMarker.borderTopWidth, restingMarker.width, restingMarker.height], ['12px', '500', '12px', '1px', '20px', '20px']);
  await questionRadio.first().hover();
  assert.deepEqual(await questionNumber.evaluate(markerStyle), restingMarker, 'hover preserves the resting number colors');
  const questionCopy = question.locator('[data-option-line]').first().locator('..');
  assert.equal(await questionCopy.evaluate(node => getComputedStyle(node).flexDirection), 'column');
  const usualViewport = page.viewportSize();
  const sidebarCollapsed = '[data-sidebar-collapsed]';
  const sidebarWasCollapsed = await page.locator(sidebarCollapsed).count() > 0;
  await page.setViewportSize({ width: 460, height: usualViewport.height });
  const drawer = page.locator('[data-sidebar-drawer]');
  await drawer.waitFor();
  if (!await drawer.getAttribute('data-sidebar-collapsed')) {
    await drawer.locator('[data-sidebar-mask]').click({ position: { x: 435, y: 72 } });
    await drawer.and(page.locator(sidebarCollapsed)).waitFor();
  }
  // The collapsed drawer is already inert before its closing animation stops painting.
  await page.waitForFunction(() => {
    const frame = document.querySelector('[data-sidebar-drawer][data-sidebar-collapsed]');
    const mask = frame?.querySelector(':scope > [data-sidebar-mask]');
    const side = mask?.nextElementSibling;
    if (!side || getComputedStyle(side).visibility !== 'hidden' || getComputedStyle(mask).opacity !== '0') return false;
    const answer = document.querySelector('[data-question-key] [role="radiogroup"] button[role="radio"]');
    if (!answer) return false;
    const bounds = answer.getBoundingClientRect();
    return answer.contains(document.elementFromPoint(bounds.left + 12, bounds.top + bounds.height / 2));
  });
  assert.equal(await questionCopy.evaluate(node => getComputedStyle(node).flexDirection), 'column');
  const narrowInput = await answerBox.boundingBox();
  const narrowSubmit = await questionSubmit.boundingBox();
  assert.ok(narrowSubmit.y >= narrowInput.y + narrowInput.height, 'narrow cards give free text a full row');
  if (process.env.DSH_TEST_ARTIFACTS) {
    await questionCard.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'question-card-narrow.png') });
  }
  await page.setViewportSize(usualViewport);
  await drawer.waitFor({ state: 'detached' });
  if (!sidebarWasCollapsed && await page.locator(sidebarCollapsed).count()) {
    await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
  }
  await answerBox.fill('中文');
  await answerBox.press('2');
  assert.equal(await answerBox.inputValue(), '中文2');
  await answerBox.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
  assert.equal(await question.isVisible(), true);
  await answerBox.fill('');
  await answerBox.blur();
  await page.keyboard.press('2');
  await assertQuestionAnswer([{ id: 'account', selected: ['Work'] }]);

  await recordMessage('question-card-fixture', 'single');
  await questionRadio.first().click();
  await assertQuestionAnswer([{ id: 'account', selected: ['Personal'] }]);

  await recordMessage('question-card-fixture', 'single');
  await answerBox.fill('自定义账号');
  await answerBox.press('Enter');
  await assertQuestionAnswer([{ id: 'account', selected: [], custom: '自定义账号' }]);

  await recordMessage('question-card-fixture', 'batch');
  await question.waitFor();
  await questionPager.waitFor();
  assert.equal(await questionPager.textContent(), '1 / 2');
  await questionRadio.first().focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await questionRadio.nth(1).evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('ArrowRight');
  await question.getByRole('heading', { name: 'Choose backup accounts' }).waitFor();
  const backupOption = question.getByRole('checkbox', { name: 'Personal', exact: true });
  await backupOption.focus();
  await page.keyboard.press('ArrowLeft');
  await questionRadio.first().waitFor();
  await questionRadio.first().click();
  await backupOption.waitFor();
  await backupOption.focus();
  await page.keyboard.press('ArrowLeft');
  await questionRadio.first().waitFor();
  assert.equal(await questionRadio.first().getAttribute('aria-checked'), 'true');
  const selectedMarker = await questionNumber.evaluate(markerStyle);
  // Verify the marker after the comparison samples are saved, even against the old package.
  if (process.env.DSH_TEST_ARTIFACTS) {
    await question.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'question-card-selected.png') });
  }
  await questionRadio.first().focus();
  await page.keyboard.press('2');
  await backupOption.waitFor();
  assert.equal(await questionPager.textContent(), '2 / 2');
  await backupOption.focus();
  await page.keyboard.press('1');
  assert.equal(await backupOption.getAttribute('aria-checked'), 'true');
  await questionSubmit.click();
  await assertQuestionAnswer([{ id: 'account', selected: ['Work'] }, { id: 'backup', selected: ['Personal'] }]);
  await recordMessage('question-card-fixture', 'comparison');
  const recommended = question.getByRole('radio', { name: '按你截图里的宽度', exact: true });
  const alternative = question.getByRole('radio', { name: '按窄窗口宽度', exact: true });
  await recommended.waitFor();
  await recommended.getByText('Recommended', { exact: true }).waitFor();
  assert.equal(await recommended.getAttribute('aria-checked'), 'true', 'recommendation is a preselected draft');
  assert.equal(await alternative.getAttribute('aria-checked'), 'false');
  assert.equal(await questionSubmit.isEnabled(), true, 'the preselected draft can submit');
  const visuals = [];
  for (const colorScheme of questionThemes) {
    await setQuestionTheme(colorScheme);
    await page.mouse.move(100, 100);
    const selected = await inspectQuestionRow(recommended);
    const resting = await inspectQuestionRow(alternative);
    const enabledSubmit = await questionSubmit.evaluate(questionPalette);
    await alternative.hover();
    const hovered = await inspectQuestionRow(alternative);
    await saveQuestionScreenshot(`question-card-${colorScheme}-selected-and-hovered`);
    await page.mouse.move(100, 100);
    await alternative.press('ArrowUp');
    const focused = await inspectQuestionRow(recommended);
    await saveQuestionScreenshot(`question-card-${colorScheme}-keyboard-focus`);
    await recommended.blur();
    visuals.push({ colorScheme, resting, selected, hovered, focused,
      disabledSubmit: disabledQuestionSubmit[colorScheme], enabledSubmit });
  }
  await saveQuestionScreenshot('question-card-matched-text');
  await recommended.click();
  await assertQuestionAnswer([{ id: 'comparison', selected: ['按你截图里的宽度'] }]);
  if (process.env.DSH_TEST_ARTIFACTS) console.log('Question card palette:', JSON.stringify(visuals));

  // Compare rendered relationships, not host palette constants. The light theme's
  // neutral surface has a slight tint; measure the painted color over the card.
  const channelSpread = ([red, green, blue]) => Math.max(red, green, blue) - Math.min(red, green, blue);
  const onBackground = ([red, green, blue, alpha], background) =>
    [red, green, blue].map((value, i) => (value * alpha + background[i] * (255 - alpha)) / 255);
  for (const { colorScheme, resting, selected, hovered, focused, disabledSubmit, enabledSubmit } of visuals) {
    for (const [state, row] of [['selected', selected], ['hovered', hovered]]) {
      const label = `${colorScheme} ${state}`;
      const rowContrast = questionContrast(row.surface, resting.surface);
      assert.ok(channelSpread(row.surface) <= 8 && rowContrast >= 1.05 && rowContrast <= 1.4,
        `${label}: subtle gray fill differs from the resting row`);
      assert.equal(row.focusVisible, false, `${label}: pointer/resting sample is not in keyboard focus`);
      assert.ok(!row.border && !row.ring, `${label}: no highlight stroke while unfocused`);
      assert.deepEqual(row.number, resting.number, `${label}: the number does not invert or change color`);
      const numberInk = onBackground(row.number.text, row.numberSurface);
      const numberContrast = questionContrast(numberInk, row.numberSurface);
      const labelContrast = questionContrast(onBackground(row.label.text, row.surface), row.surface);
      assert.ok(channelSpread(numberInk) <= 16 && channelSpread(row.numberSurface) <= 8 &&
        questionContrast(row.numberSurface, row.surface) <= 1.3 && numberContrast < labelContrast,
      `${label}: neutral number and subtle background remain lower-emphasis than the option label`);
    }
    assert.ok(selected.selectionMark && !resting.selectionMark && !hovered.selectionMark,
      `${colorScheme}: only the selected row has a check mark`);
    assert.ok(focused.focusVisible && (focused.ring || focused.border),
      `${colorScheme}: keyboard navigation retains a visible focus indicator`);
    const recommendationInk = onBackground(selected.recommendation.text, selected.surface);
    assert.equal(selected.recommendation.fill[3], 0, `${colorScheme}: recommendation is text, not a filled badge`);
    assert.ok(channelSpread(recommendationInk) <= 16 && questionContrast(recommendationInk, selected.surface) >= 4.5,
      `${colorScheme}: recommendation text is neutral with at least 4.5:1 contrast`);
    assert.equal(disabledSubmit.fill[3], 0, `${colorScheme}: unavailable Submit has no primary fill`);
    const disabledAlpha = disabledSubmit.text[3] * disabledSubmit.opacity;
    assert.ok(disabledSubmit.border && questionContrast(
      onBackground([...disabledSubmit.text.slice(0, 3), disabledAlpha], disabledSubmit.surface), disabledSubmit.surface,
    ) >= 3, `${colorScheme}: unavailable Submit keeps a visible boundary and legible text`);
    assert.ok(enabledSubmit.fill[3] > 0, `${colorScheme}: enabled Submit retains its primary fill`);
  }
  assert.deepEqual(selectedMarker, restingMarker, 'selection preserves the resting number colors and geometry');
  console.log('PASS question card sizing, dark and light option and action palettes, narrow wrapping, single choice, multi-select, keyboard navigation and IME.');
  const tabs = page.locator('[data-conversation-tabs]');
  const chatTab = tabs.getByRole('tab', { name: 'Chat', exact: true });
  const trajectoryTab = tabs.getByRole('tab', { name: 'Trajectory' });
  const headerGeometry = await tabs.evaluate(strip => {
    const row = strip.parentElement;
    const header = strip.closest('header[data-window-drag]');
    const title = header.querySelector('[data-slot="conversation.session.header"] nav');
    const rule = getComputedStyle(row, '::before');
    return {
      titleAboveTabs: title.getBoundingClientRect().bottom < row.getBoundingClientRect().top,
      rule: rule.borderTopWidth,
      tabsHeight: strip.getBoundingClientRect().height,
    };
  });
  assert.deepEqual(headerGeometry, { titleAboveTabs: true, rule: '1px', tabsHeight: 37 });
  await trajectoryTab.click();
  assert.equal(await trajectoryTab.getAttribute('aria-selected'), 'true');
  assert.deepEqual(await trajectoryTab.evaluate(tab => {
    const underline = getComputedStyle(tab, '::after');
    return [underline.height, underline.backgroundColor === getComputedStyle(tab).color];
  }), ['2px', true]);
  await chatTab.press('Enter');
  assert.equal(await chatTab.getAttribute('aria-selected'), 'true');
  if (process.env.DSH_TEST_ARTIFACTS) {
    await page.locator('header[data-window-drag]').filter({ has: tabs }).screenshot({
      path: join(process.env.DSH_TEST_ARTIFACTS, 'session-header.png'),
    });
  }
  console.log('PASS Session title above the divider, native view tabs with underline, and keyboard switching.');
  await checkQuestionReplies({ page, recordMessage, setTheme: setQuestionTheme, saveScreenshot: saveFolderScreenshot });
  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await beta.locator('[aria-current="true"]').waitFor();
  console.log('PASS switching to native session beta.');

  await recordMessage('schedule-clock-fixture', 'create');
  await scheduledMark(alpha).waitFor();
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-beta');
  await page.mouse.move(900, 200);
  await scheduledMark(beta).waitFor();
  const betaClock = await scheduledMark(beta).boundingBox();
  const betaTitleWidth = await titleColumnWidth(beta);
  await recordMessage('running-fixture', 'running');
  const spinner = beta.getByRole('img', { name: 'Running', exact: true });
  await spinner.waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) {
    await beta.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'running-session.png'), animations: 'disabled' });
  }
  await page.mouse.move(900, 200);
  const runningBox = await spinner.boundingBox();
  assert.equal(await beta.locator('.wb-status-scheduled').count(), 0, 'running ring replaces the clock in the project row');
  assertSameColumn(runningBox, betaClock, 'running ring and idle clock');
  assert.equal(await titleColumnWidth(beta), betaTitleWidth, 'running does not change the title column width');
  assertSameColumn(runningBox, hoveredPin, 'resting running ring and hover pin');
  assert.ok(Math.abs(centerY(runningBox) - centerY(await beta.boundingBox())) <= 0.5);
  await beta.hover();
  const [runningMenu, runningPin] = await actionBoxes(beta);
  await saveFolderScreenshot(beta, 'running-session-hover');
  const ringPainted = () => isPainted(spinner);
  assert.equal(await ringPainted(), false, 'hover hides the running ring');
  assertSameColumn(runningMenu, ordinaryActions[0], 'running menu stays in the ordinary column');
  assertSameColumn(runningPin, ordinaryActions[1], 'running pin stays to the right of the menu');
  assert.equal(await titleColumnWidth(beta), betaTitleWidth, 'hover does not move the action tracks');
  await page.mouse.move(900, 200);
  assert.equal(await ringPainted(), true, 'leaving a running row restores the ring');
  assertSameColumn(await spinner.boundingBox(), runningBox, 'the restored ring keeps its resting column');
  assert.deepEqual(await spinner.evaluate(element => {
    const style = getComputedStyle(element);
    return [element.localName, element.querySelector('circle')?.getAttribute('r'), style.width, style.height, style.animationName];
  }), ['svg', '5', '11px', '11px', 'wb-spin']);
  const betaTitle = beta.getByRole('button', { name: 'Workbench beta', exact: true });
  await betaTitle.focus();
  await page.keyboard.press('Tab');
  const betaMenu = beta.getByRole('button', { name: 'Session menu', exact: true });
  assert.ok(await betaMenu.evaluate(btn => btn === document.activeElement), 'keyboard can reach the menu of a running row');
  assert.equal(await ringPainted(), false, 'keyboard reveals the same two controls without the ring');
  await page.keyboard.press('Tab');
  const betaPin = beta.getByRole('button', { name: 'Pin Chat', exact: true });
  assert.ok(await betaPin.evaluate(btn => btn === document.activeElement), 'focus advances from menu to pin');
  await betaPin.evaluate(btn => btn.blur());
  assert.equal(await ringPainted(), true, 'leaving the row with the keyboard restores the ring');
  await beta.hover();
  await betaPin.click();
  const betaUnpin = beta.getByRole('button', { name: 'Unpin Chat', exact: true });
  await betaUnpin.waitFor();
  await betaUnpin.blur();
  await page.mouse.move(900, 200);
  assert.equal(await ringPainted(), true);
  assertSameColumn(await spinner.boundingBox(), await tailSlot(beta, 'auxiliary').boundingBox(), 'pinned running ring at rest');
  await setSubagentFixture('pause-goal');
  await assertGoalLayout(beta, 'paused', spinner);
  assertSameColumn(await betaUnpin.boundingBox(), ordinaryActions[1], 'visibility of Goal and running does not move the persistent pin');
  await recordMessage('running-fixture', 'idle');
  await spinner.waitFor({ state: 'detached' });
  await scheduledMark(beta).waitFor();
  await assertGoalLayout(beta, 'paused', scheduledMark(beta));
  assertSameColumn(await scheduledMark(beta).boundingBox(), await tailSlot(beta, 'menu').boundingBox(), 'pinned timer retains its existing slot beside Goal');
  assertSameColumn(await betaUnpin.boundingBox(), ordinaryActions[1], 'visibility of Goal and timer does not move the persistent pin');
  await recordMessage('running-fixture', 'running');
  await spinner.waitFor();
  await beta.hover();
  assert.equal(await ringPainted(), false);
  assertSameColumn(await betaUnpin.boundingBox(), ordinaryActions[1], 'solid pin stays in primary on hover');
  await betaUnpin.click();
  await betaPin.waitFor();
  await betaPin.blur();
  await page.mouse.move(900, 200);
  const touch = await page.context().newCDPSession(page);
  try {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.waitForFunction(() => matchMedia('(hover: none)').matches);
    const [touchMenu, touchPin] = await actionBoxes(beta);
    assertSameColumn(touchPin, await tailSlot(beta, 'auxiliary').boundingBox(), 'touch pin has room next to running status');
    assert.ok(centerX(touchPin) < centerX(touchMenu) && centerX(touchMenu) < centerX(await spinner.boundingBox()));
    assert.equal(await ringPainted(), true, 'touch preserves visible running status and actions');
    const touchGoal = await assertGoalLayout(beta, 'paused', spinner);
    const touchGoalBox = await touchGoal.boundingBox();
    assertSameColumn(touchGoalBox, await tailSlot(beta, 'touch').boundingBox(), 'touch Goal owns its independent slot');
    assert.ok(touchGoalBox.x + touchGoalBox.width <= touchPin.x, 'touch Goal does not overlap the pin hitbox');
    const touchTitle = await titleBounds(beta);
    assert.ok(touchTitle.x + touchTitle.width <= touchGoalBox.x, 'touch title stops before the first visible element');
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch.detach();
  }
  await setSubagentFixture('clear-goal');
  await beta.locator(goalSelector).waitFor({ state: 'detached' });
  await bell.click();
  const activityBeta = activity.getByRole('button', { name: /Workbench beta/ });
  const activitySpinner = activityBeta.getByRole('img', { name: 'Running', exact: true });
  await activitySpinner.waitFor();
  assert.equal(await activitySpinner.locator('circle').count(), 2);
  assert.equal(await activityBeta.locator('.wb-status-scheduled').count(), 0, 'running ring replaces the clock in activity');
  assertSameColumn(await activitySpinner.boundingBox(), await tailSlot(activityBeta, 'primary').boundingBox(),
    'activity ring occupies its primary slot');
  await recordMessage('running-fixture', 'idle');
  await activitySpinner.waitFor({ state: 'detached' });
  await scheduledMark(activityBeta).waitFor();
  await bell.click();
  await tree.waitFor();
  await scheduledMark(beta).waitFor();
  assertSameColumn(await scheduledMark(beta).boundingBox(), betaClock, 'returning to idle restores the clock in place');
  await recordMessage('schedule-clock-fixture', 'delete');
  await scheduledMark(beta).waitFor({ state: 'detached' });
  console.log('PASS running and unread replace the clock without shifting the project or activity row.');

  const pendingSelector = '.wb-status-pending[data-pending-interaction]';
  const pendingMark = (row, kind) => row.locator(`.wb-session-tail > ${pendingSelector}[data-pending-interaction="${kind}"]`);
  const nativeInteraction = {
    question: {
      label: 'Needs input', card: question, text: 'Choose the fixture account',
      answer: question.getByRole('radio', { name: 'Work', exact: true }),
      expected: { answers: [{ id: 'pending-question', selected: ['Work'] }] },
    },
    approval: {
      label: 'Needs approval', card: page.locator('[data-approval-key]'), text: 'Allow the fixture action?',
      answer: page.getByRole('button', { name: 'Allow once', exact: true }), expected: 'allowed-once',
    },
    'plan-review': {
      label: 'Review plan', card: page.locator('[data-plan-review-key]'), text: 'Workbench fixture plan',
      answer: page.locator('[data-plan-review-key]').getByRole('button', { name: 'Approve', exact: true }),
      expected: { answers: [{ id: 'plan-review', selected: ['Approve'] }] },
    },
  };
  async function assertPending(row, kind) {
    const mark = pendingMark(row, kind);
    await mark.waitFor({ timeout: 8000 });
    assert.equal((await mark.innerText()).trim(), 'Needs input', `${kind}: the visible row label is unified`);
    assert.equal(await mark.evaluate(el => el.tabIndex < 0 && !el.matches('a, button, [role="button"]')), true,
      'pending status is not an independent action or tab stop');
    assert.equal(await row.locator('.wb-session-tail > :is(.wb-status-running, .wb-status-unread, .wb-status-scheduled)').count(), 0,
      'pending interaction replaces the ordinary tail status');
    return mark;
  }
  async function unreadColors(row) {
    const dot = row.getByRole('img', { name: 'Unread', exact: true });
    const colors = {};
    try {
      for (const theme of questionThemes) {
        await setQuestionTheme(theme);
        await dot.waitFor();
        colors[theme] = (await dot.evaluate(questionPalette)).fill;
      }
    } finally {
      await setQuestionTheme('dark');
    }
    return colors;
  }
  const blueHue = ([r, g, b]) => {
    assert.ok(b > g && g > r, `expected a blue accent, got ${[r, g, b]}`);
    return 60 * (4 + (r - g) / (b - r));
  };
  async function exercisePendingInteraction(row, sessionTitle, kind, {
    openFromActivity = false, unread, surface = 'project', goalPhase,
  } = {}) {
    const id = (await row.getAttribute('data-row-key')).slice('session:'.length);
    const rowTitle = row.getByRole('button', { name: sessionTitle, exact: true });
    const rowMenu = row.getByRole('button', { name: 'Session menu', exact: true });
    const rowPin = row.getByRole('button', { name: 'Pin Chat', exact: true });
    const activityRow = activity.locator('.wb-activity-row').filter({ has: page.getByText(sessionTitle, { exact: true }) });
    const { card, text, answer, expected } = nativeInteraction[kind];
    assert.notEqual(await rowTitle.getAttribute('aria-current'), 'true', 'fixture must start with another chat open');
    await row.hover();
    const baselineActions = await actionBoxes(row);
    await page.mouse.move(900, 200);
    await recordMessage('pending-interaction-fixture', `${kind}:${id}`);
    const mark = await assertPending(row, kind);
    const assertPendingDescription = async title => assert.ok((await title.getAttribute('aria-description'))?.includes(nativeInteraction[kind].label),
      `${kind}: the accessible description still distinguishes the native interaction`);
    await assertPendingDescription(rowTitle);
    if (goalPhase) await assertGoalYieldsToActions(row, goalPhase, mark, baselineActions, `${surface}-pending`);
    assert.equal(await tree.evaluate(el => el.scrollWidth), await tree.evaluate(el => el.clientWidth),
      'pending status does not introduce a horizontal scrollbar');
    await card.waitFor({ state: 'hidden' });
    const assertPendingVisible = async (badge, state) => {
      await badge.waitFor();
      assert.equal(await isPainted(badge), true, `${state}: Needs input is visible`);
    };
    const restingPending = await mark.boundingBox();
    try {
      for (const theme of questionThemes) {
        await setQuestionTheme(theme);
        await assertPendingVisible(mark, `${surface}/${theme}`);
        const { text: foreground, fill, surface: background } = await mark.evaluate(questionPalette);
        if (unread) {
          const unreadHue = blueHue(unread[theme]);
          if (theme === 'dark') assert.deepEqual(foreground, unread[theme], `${surface}: dark Needs input matches the unread dot`);
          for (const [part, color] of [['fill', fill], ['text', foreground]]) {
            assert.ok(Math.abs(blueHue(color) - unreadHue) <= 6,
              `${surface}/${theme}: Needs input ${part} uses the unread blue hue`);
          }
        }
        const contrast = questionContrast(foreground, background);
        assert.ok(contrast >= 4.5,
          `${surface}/${theme}: Needs input has ${contrast.toFixed(2)}:1 text contrast on its rendered background`);
        await saveFolderScreenshot(row, `pending-${kind}-${surface}-${theme}`);
      }
    } finally {
      await setQuestionTheme('dark');
    }
    const assertPendingRestored = async state => {
      await assertPendingVisible(mark, state);
      const { width, height, x } = await mark.boundingBox();
      assert.deepEqual({ width, height, x }, { width: restingPending.width, height: restingPending.height, x: restingPending.x },
        `${state}: Needs input returns to the same slot and size`);
    };
    const assertActions = async state => {
      const [menu, pin] = await actionBoxes(row);
      for (const [actual, expected, label] of [[menu, baselineActions[0], 'menu'], [pin, baselineActions[1], 'pin']]) {
        assertSameColumn(actual, expected, `${kind} ${label} action`);
        assert.deepEqual([actual.width, actual.height], [expected.width, expected.height], `${kind} ${label} hitbox`);
      }
      assert.equal(await isPainted(mark), false, `${surface}/${state}: Needs input yields to the row actions`);
      await assertPendingDescription(rowTitle);
      const titleBox = await titleBounds(row);
      assert.ok(titleBox.x + titleBox.width <= menu.x && menu.x + menu.width <= pin.x,
        'title, menu and pin do not overlap');
    };
    await row.hover();
    await assertActions('hover');
    await saveFolderScreenshot(row, kind === 'question' ? `pending-question-${surface}-hover` : `pending-${kind}-hover`);
    await page.mouse.move(900, 200);
    await assertPendingRestored(`${surface}/pointer left`);
    await row.hover();
    await rowPin.click({ trial: true });
    await rowMenu.click();
    await page.getByRole('menu', { name: 'Session menu', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.move(900, 200);
    await rowTitle.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await rowTitle.evaluate(el => el.matches(':focus-visible')), 'keyboard focus returns to the row title');
    await assertActions('title focus');
    await page.keyboard.press('Tab');
    assert.ok(await rowMenu.evaluate(el => el === document.activeElement), 'Tab advances from title to menu');
    await page.keyboard.press('Tab');
    assert.ok(await rowPin.evaluate(el => el === document.activeElement), 'Tab advances from menu to pin');
    await assertActions('action focus');
    await rowPin.blur();
    await assertPendingRestored(`${surface}/focus left`);

    const unreadWhilePending = (await rowTitle.getAttribute('aria-description'))?.includes('Unread');
    await bell.click();
    const activityMark = await assertPending(activityRow, kind);
    await activityRow.locator('[data-wb-activity-unread]').waitFor({ state: unreadWhilePending ? 'visible' : 'detached' });
    await assertPendingDescription(activityRow);
    await activityRow.hover();
    await assertPendingVisible(activityMark, 'activity/hover');
    if (goalPhase) await assertGoalLayout(activityRow, goalPhase, activityMark);
    await page.mouse.move(900, 200);
    await activityRow.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await activityRow.evaluate(el => el.matches(':focus-visible')), 'activity row has keyboard focus');
    await assertPendingVisible(activityMark, 'activity/focus');
    if (goalPhase) await assertGoalLayout(activityRow, goalPhase, activityMark);
    await activityRow.blur();
    assert.equal(await activityRow.locator('.wb-tree-action, .wb-session-tail button').count(), 0,
      'activity has no row-end actions');
    await saveFolderScreenshot(activityRow, `pending-${kind}-activity`);
    if (openFromActivity) await activityRow.getByText(sessionTitle, { exact: true }).click();
    else {
      await bell.click();
      await rowTitle.click();
    }
    await card.getByText(text, { exact: true }).waitFor();
    let nativeDraft;
    if (kind === 'question') {
      // requestInteraction deliberately calls userQuestions.ask without wait /
      // callId, just like actual ask_user_question requests in Desktop. Keep
      // this distinct from the keyed foreground fixture in question-reply.mjs:
      // a keyed-only adapter must fail here, not silently retain native overlay.
      const content = page.locator(`[data-conversation-content][data-conversation-session="${id}"]`);
      const dock = content.locator('[data-workbench-unnamed-question-dock]');
      const mainSlot = content.locator('[data-slot="conversation.composer.bar"]');
      const bar = content.locator('[data-composer-card]');
      const editor = bar.locator('[contenteditable="true"]');
      await dock.waitFor({ state: 'visible' });
      await mainSlot.waitFor({ state: 'visible' });
      await bar.waitFor({ state: 'visible' });
      assert.equal(await bar.count(), 1, 'unnamed ask retains exactly one resident native composer');
      assert.equal(await dock.locator('[data-question-key]').count(), 1, 'the real unnamed question is rendered in its own dock');
      assert.equal(await dock.locator('[data-composer-card]').count(), 0, 'the question dock does not clone the native composer');
      const dockBox = await dock.boundingBox(), barBox = await bar.boundingBox();
      assert.ok(dockBox && barBox && dockBox.y + dockBox.height <= barBox.y + 0.5,
        'the unnamed question occupies flow above, not over, the resident native composer');
      const original = await editor.textContent();
      const text = `Unsent native draft — unnamed ${surface} question`;
      await editor.fill(text);
      nativeDraft = { dock, bar, editor, original, text, barNode: await bar.elementHandle(), editorNode: await editor.elementHandle() };
      const model = bar.locator('[data-slot="conversation.input.model"]').getByRole('button').first();
      await model.waitFor({ state: 'visible' });
      assert.equal(await model.isEnabled(), true, 'the actual unnamed request leaves the native model control enabled');
      await model.click();
      await page.getByText('No models available.', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await editor.textContent(), text, 'opening the model menu preserves the independent native draft');
      assert.equal(await card.isVisible(), true, 'opening the model menu does not dismiss or answer the unnamed question');
      await saveFolderScreenshot(content, `question-coexist-unnamed-${surface}-native-draft-model`);
      if (surface === 'project') {
        // Toggle only through the real plugin manager. Unloading a display-only
        // adapter must reveal the same native request, not cancel or re-ask it.
        const questionKey = await card.getAttribute('data-question-key');
        assert.ok(questionKey, 'the unnamed request exposes its native question key');
        const currentCard = content.locator(`[data-question-key=${JSON.stringify(questionKey)}]`);
        const customDraft = 'Unsent native question answer — hot toggle';
        await currentCard.locator('textarea').fill(customDraft);
        const beforeToggleNavigations = navigations;
        const enabled = page.getByRole('switch', { name: /^Enable (?:DSH Workbench|dsh-workbench)$/ });
        await page.locator('[data-workbench-panel="plugins"]').click();
        await enabled.click();
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-workbench'));
        await page.waitForFunction(() => [...document.querySelectorAll('[role="switch"]')].some(button =>
          /^Enable (DSH Workbench|dsh-workbench)$/.test(button.getAttribute('aria-label') ?? '')
          && button.getAttribute('aria-checked') === 'false' && !button.disabled));
        await page.locator(`[data-slot="sidebar.workspaces"] [data-row-key="session:${id}"]`).click();
        await currentCard.waitFor({ state: 'visible' });
        await currentCard.getByRole('heading', { name: 'Choose the fixture account', exact: true }).waitFor();
        assert.equal(await page.locator('[data-workbench-unnamed-question-dock]').count(), 0,
          'hot disable removes the unnamed display adapter');
        assert.equal(await currentCard.getAttribute('data-question-key'), questionKey,
          'hot disable restores the same original pending question');
        assert.equal(await currentCard.locator('textarea').inputValue(), customDraft,
          'hot disable preserves the native question answer draft');
        await saveFolderScreenshot(content, 'question-coexist-unnamed-disabled-native-question');
        await page.locator('[data-sidebar-scrollport] > nav').getByRole('button', { name: 'Plugins', exact: true }).click();
        await enabled.click();
        await page.waitForFunction(() => [...document.querySelectorAll('[role="switch"]')].some(button =>
          /^Enable (DSH Workbench|dsh-workbench)$/.test(button.getAttribute('aria-label') ?? '')
          && button.getAttribute('aria-checked') === 'true' && !button.disabled));
        await page.locator('[data-workbench-rail]').getByRole('button', { name: /Conversation|对话/, exact: true }).click();
        await dock.waitFor({ state: 'visible' });
        await bar.waitFor({ state: 'visible' });
        await currentCard.getByRole('heading', { name: 'Choose the fixture account', exact: true }).waitFor();
        assert.equal(await currentCard.getAttribute('data-question-key'), questionKey,
          'hot re-enable docks the same pending native request');
        assert.equal(await currentCard.locator('textarea').inputValue(), customDraft,
          'hot re-enable preserves the independent question answer draft');
        assert.equal(await editor.textContent(), text,
          'hot disable/re-enable preserves the independent native message draft');
        assert.equal(navigations, beforeToggleNavigations, 'pending-question hot toggle never reloads the page');
        assert.equal(await page.locator('[data-workbench-rail]').count(), 1, 'hot re-enable restores one Workbench rail');
        // Keep the original expected Work-only payload: the custom draft is a
        // retention probe, not an additional answer to submit.
        await currentCard.locator('textarea').fill('');
        await nativeDraft.barNode.dispose();
        await nativeDraft.editorNode.dispose();
        nativeDraft.barNode = await bar.elementHandle();
        nativeDraft.editorNode = await editor.elementHandle();
        await saveFolderScreenshot(content, 'question-coexist-unnamed-reenabled-native-drafts');
      }
    }
    await row.locator('.wb-tree-label[aria-current="true"]').waitFor({ state: 'attached' });
    await row.locator(pendingSelector).waitFor({ state: 'detached' });
    if (!openFromActivity) await bell.click();
    await activityRow.and(activity.locator('[aria-current="true"]')).waitFor();
    await activityRow.locator(pendingSelector).waitFor({ state: 'detached' });
    await answer.click();
    await card.waitFor({ state: 'detached' });
    if (nativeDraft) {
      const { dock, bar, editor, original, text, barNode, editorNode } = nativeDraft;
      await dock.waitFor({ state: 'detached' });
      await bar.waitFor({ state: 'visible' });
      assert.equal(await bar.evaluate((node, resident) => node === resident, barNode), true,
        'answering an unnamed question retains the same native composer DOM');
      assert.equal(await editor.evaluate((node, resident) => node === resident, editorNode), true,
        'answering an unnamed question retains the same native draft editor DOM');
      assert.equal(await editor.textContent(), text, 'the unnamed answer neither submits nor clears the independent native message draft');
      await editor.fill(original ?? '');
      await barNode.dispose();
      await editorNode.dispose();
    }
    const reply = join(temp, 'activity.pending-answer');
    const deadline = Date.now() + 5000;
    while (!await access(reply).then(() => true, () => false)) {
      assert.ok(Date.now() < deadline, `Native ${kind} service did not record the answer`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(JSON.parse(await readFile(reply, 'utf8')), expected);
    await rm(reply);
    await bell.click();
    await tree.waitFor();
  }

  // A project chat has a native task, unread dot, and a controlled running
  // state. A pending question must take priority, then restore the running state.
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  await recordMessage('schedule-clock-fixture', 'create');
  await page.mouse.move(900, 200);
  await scheduledMark(alpha).waitFor();
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-beta');
  await scheduledMark(beta).waitFor();
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await page.mouse.move(900, 200);
  const betaUnreadColors = await unreadColors(beta);
  await recordMessage('running-fixture', 'running');
  await spinner.waitFor();
  await setSubagentFixture('pause-goal');
  await exercisePendingInteraction(beta, 'Workbench beta', 'question', { unread: betaUnreadColors, goalPhase: 'paused' });
  await setSubagentFixture('clear-goal');
  await beta.locator(goalSelector).waitFor({ state: 'detached' });
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  await spinner.waitFor();
  await recordMessage('running-fixture', 'idle');
  await spinner.waitFor({ state: 'detached' });
  await beta.getByRole('img', { name: 'Unread', exact: true }).waitFor({ state: 'detached' });
  await scheduledMark(beta).waitFor();
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-alpha');
  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await scheduledMark(alpha).waitFor();
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await page.mouse.move(900, 200);
  await alpha.locator('.wb-status-unread').waitFor();
  await startSidebarDrag();
  await page.mouse.move(290, 200, { steps: 5 });
  await page.mouse.up();
  await exercisePendingInteraction(alpha, 'Workbench alpha', 'approval', { openFromActivity: true });
  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await alpha.getByRole('img', { name: 'Unread', exact: true }).waitFor({ state: 'detached' });
  await scheduledMark(alpha).waitFor();
  await startSidebarDrag();
  await page.mouse.move(348, 200, { steps: 5 });
  await page.mouse.up();
  await recordMessage('schedule-clock-fixture', 'delete');
  await scheduledMark(alpha).waitFor({ state: 'detached' });
  console.log('PASS background question and approval replace ordinary project and activity status; native answers clear pending and restore running/clock.');

  const guide = page.locator('[data-workbench-guide]:visible');
  const right = page.locator('[data-sidebar-right-open]');
  const summary = page.locator('[data-workbench-summary]');
  const summaryFrame = page.locator('[data-workbench-summary-frame]');
  const summaryConversation = summaryFrame.locator('xpath=ancestor::*[@data-conversation-content][1]');
  const summaryAvailableWidth = () => summaryConversation.evaluate(element => element.clientWidth);
  const summaryButton = page.getByRole('button', { name: 'Toggle pinned summary', exact: true });
  const summaryComposer = page.locator('[data-conversation-content] [data-composer-card]');
  const summaryEditor = summaryComposer.locator('[contenteditable="true"]');
  const summaryScroll = summaryFrame.locator('[data-conversation-scroll]');
  const dockedSummary = summary.and(page.locator('[data-summary-mode="docked"]'));
  const overlaySummary = summary.and(page.locator('[data-summary-mode="overlay"]'));
  const waitForSummaryLayout = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  const resizeSummaryWindow = async width => {
    await page.setViewportSize({ width, height: 1000 });
    await waitForSummaryLayout();
  };
  const assertSummaryClosed = async reason => {
    await waitForSummaryLayout();
    assert.equal(await summaryButton.getAttribute('aria-expanded'), 'false', reason);
    assert.equal(await summary.isVisible(), false, reason);
  };
  const summarySession = id => page.locator(`[data-conversation-content][data-conversation-session="${id}"]`);
  const openSummarySession = async (row, name, id) => {
    await row.getByRole('button', { name, exact: true }).click();
    await summarySession(id).waitFor();
    await summaryButton.waitFor();
  };
  const closeRestoredRightRail = async () => {
    await waitForSummaryLayout();
    if (await right.isVisible()) {
      await right.locator('[data-sidebar-right-toggle]:visible').click();
      await right.waitFor({ state: 'detached' });
    }
  };
  const assertComposerFocus = async reason => {
    await waitForSummaryLayout();
    assert.ok(await summaryEditor.evaluate(editor => editor === document.activeElement), reason);
  };
  await summaryFrame.waitFor({ state: 'attached' });
  assert.ok(await summaryAvailableWidth() >= 1020, 'the fixture starts with at least 1020 px of conversation space');
  await summary.waitFor({ timeout: 5000 }).catch(async cause => {
    const layout = await summaryFrame.evaluate(frame => {
      const describe = node => node && ({ tag: node.localName, width: node.getBoundingClientRect().width,
        phase: node.getAttribute('data-phase'), display: getComputedStyle(node).display });
      const trigger = document.querySelector('.wb-header-controls button[aria-expanded]');
      return { frame: describe(frame), parent: describe(frame.parentElement), scroll: describe(frame.firstElementChild),
        framePhase: describe(frame.closest('[data-phase]')), triggerPhase: describe(trigger?.closest('[data-phase]')),
        expanded: trigger?.getAttribute('aria-expanded') };
    });
    throw new Error(`Summary must be visible by default in a wide conversation without clicking its button; layout=${JSON.stringify(layout)}`, { cause });
  });
  await dockedSummary.waitFor();
  assert.equal(await summaryButton.getAttribute('aria-expanded'), 'true');

  // Calibrate the actual conversation width, not the viewport. At 1019 px the
  // composer is unobstructed, and crossing to 1020 opens the dock without focus theft.
  const wideWidth = page.viewportSize().width;
  await resizeSummaryWindow(1180);
  await assertSummaryClosed('narrowing an open dock must not create an overlay');
  const narrowWidth = await summaryAvailableWidth();
  const exactBreakpointViewport = 1180 + 1020 - narrowWidth;
  await resizeSummaryWindow(exactBreakpointViewport - 1);
  assert.equal(await summaryAvailableWidth(), 1019);
  await assertSummaryClosed('1019 px is still narrow');
  await summaryEditor.focus();
  await resizeSummaryWindow(exactBreakpointViewport);
  await dockedSummary.waitFor();
  assert.equal(await summaryAvailableWidth(), 1020);
  await assertComposerFocus('an automatic dock must not take focus from the composer');

  // Save a closed wide preference, then start the fixture in the closed
  // narrow presentation. Agent data should not open either surface.
  await resizeSummaryWindow(wideWidth);
  await summaryButton.click();
  await assertSummaryClosed('the wide button closes the dock');
  // The native session panel can now reserve its own gutter when Summary closes.
  // Measure the baseline after dismissing it through its own toggle in this profile.
  const nativePanel = page.locator('[data-session-panel-toggle]');
  if (await nativePanel.getAttribute('aria-expanded') === 'true') {
    await nativePanel.click();
    await page.locator('[data-session-panel]').waitFor({ state: 'detached' });
    await waitForSummaryLayout();
  }
  const closedComposer = await summaryComposer.boundingBox();
  const closedScroll = await summaryScroll.boundingBox();
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-closed.png') });
  await resizeSummaryWindow(1180);
  await assertSummaryClosed('a closed dock does not become an overlay');
  const overlayInsertions = await page.evaluateHandle(() => {
    const matches = node => node instanceof Element &&
      (node.matches('[data-workbench-summary]') || node.querySelector('[data-workbench-summary]'));
    let count = 0;
    const read = records => { count += records.flatMap(record => [...record.addedNodes]).filter(matches).length; };
    const observer = new MutationObserver(read);
    observer.observe(document.body, { childList: true, subtree: true });
    return { stop: () => { read(observer.takeRecords()); observer.disconnect(); return count; } };
  });
  try {
    const { parent, child } = await setSubagentFixture('running');
    assert.deepEqual({ parent, child }, { parent: 'idle', child: 'running' });
    // Wait for the real session-list projection before checking transient Summary mounts.
    await spinner.waitFor();
    await assertSummaryClosed('starting a subagent must not open a closed overlay');
  } finally {
    const mounted = await overlayInsertions.evaluate(observer => observer.stop());
    await overlayInsertions.dispose();
    assert.equal(mounted, 0, 'subagent startup must not mount a transient Summary');
  }
  await resizeSummaryWindow(wideWidth);
  await assertSummaryClosed('the saved wide preference stays closed after subagent startup');
  await openSummarySession(alpha, 'Workbench alpha', 'workbench-test-alpha');
  await assertSummaryClosed('wide close preference is shared with another session');
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  await assertSummaryClosed('returning to the original session does not reopen the dock');
  await resizeSummaryWindow(1180);
  await summaryButton.click();
  await overlaySummary.waitFor();
  await resizeSummaryWindow(wideWidth);
  await assertSummaryClosed('widening an open overlay honors the saved closed preference');
  await resizeSummaryWindow(1180);
  await assertSummaryClosed('crossing the breakpoint again must not resurrect the overlay');
  await resizeSummaryWindow(wideWidth);
  await summaryButton.click();
  await dockedSummary.waitFor();
  const projectGroup = summary.locator('[data-summary-group="project-folders"]');
  const projectHeading = projectGroup.getByRole('button', { name: 'Project folders · 1', exact: true });
  const summaryGroups = () => summary.locator(':scope > [data-summary-group]').evaluateAll(groups =>
    groups.map(group => group.getAttribute('data-summary-group')));
  const summaryChanges = summary.locator('[data-summary-group="changes"]');
  const changesCheckout = summaryChanges.getByRole('button');
  const summaryScheduled = summary.locator('[data-summary-group="scheduled"]');
  const agentGroup = summary.locator('[data-summary-group="agents"]');
  const agentHeading = agentGroup.getByRole('button', { name: 'Subagents · 1', exact: true });
  // The fixture file write precedes host ingestion and the client projection.
  await agentHeading.waitFor();
  assert.deepEqual(await summaryGroups(), ['directory', 'agents', 'project-folders'], 'unavailable and empty sections do not show; effective directory has its own section');
  const primarySummaryPath = await realpath(join(temp, 'workspace', 'child-project'));
  const additionalSummaryPath = await realpath(join(temp, 'deletion-workspace'));
  const summaryFolder = summary.getByRole('button', { name: primarySummaryPath, exact: true });
  await summaryFolder.waitFor();
  assert.equal(await summaryFolder.innerText(), 'child-project');
  assert.equal(await summaryFolder.getAttribute('title'), primarySummaryPath);
  assert.equal(await projectHeading.getAttribute('aria-expanded'), 'true');
  await projectHeading.click();
  await summaryFolder.waitFor({ state: 'hidden' });
  await projectHeading.press('Enter');
  await summaryFolder.waitFor();
  assert.equal(await summary.getByRole('button', { name: /Created chats/ }).count(), 0);
  assert.equal(await summary.getByRole('group', { name: 'Sources' }).count(), 0, 'project folders are not chat sources');
  const fixtureCheckout = join(temp, 'fixture-linked-checkout-with-a-deliberately-long-name');
  const configureForge = detail => page.evaluate(value =>
    window.dispatchEvent(new CustomEvent('workbench-probe-forge', { detail: value })), detail);
  await configureForge({ 'workbench-test-beta': fixtureCheckout });
  await summaryChanges.waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) {
    await summary.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-changes-hierarchy.png') });
  }
  assert.equal(await summaryChanges.getByRole('heading', { name: 'Changes', exact: true }).count(), 1,
    'Changes has its own noninteractive section heading');
  assert.equal(await changesCheckout.getAttribute('data-summary-checkout-root'), fixtureCheckout);
  assert.match(await changesCheckout.innerText(), /\+12\s*−3/);
  assert.deepEqual(await summary.evaluate(element => {
    const heading = getComputedStyle(element.querySelector('.wb-summary-heading'));
    const changesHeading = getComputedStyle(element.querySelector('[data-summary-group="changes"] h3'));
    const changes = getComputedStyle(element.querySelector('.wb-summary-changes'));
    return [heading.fontSize, heading.fontWeight, changesHeading.fontSize, changesHeading.color === heading.color,
      changes.color !== changesHeading.color];
  }), ['13px', '400', '13px', true, true]);
  await recordMessage('schedule-clock-fixture', 'create');
  await scheduledMark(alpha).waitFor();
  assert.equal(await summaryScheduled.count(), 0, 'the other session’s task is not shown');
  await recordMessage('schedule-clock-fixture', 'target:workbench-test-beta');
  const summaryTask = summaryScheduled.locator('[data-summary-task-id]');
  await summaryTask.filter({ hasText: 'Session clock fixture' }).waitFor();
  assert.equal(await summaryTask.getAttribute('data-summary-task-status'), 'active');
  assert.ok((await summaryTask.locator('[data-summary-task-timing]').innerText()).trim(), 'summary exposes the actual schedule');
  assert.deepEqual(await summaryGroups(), ['scheduled', 'directory', 'changes', 'agents', 'project-folders']);
  await recordMessage('schedule-clock-fixture', 'pause');
  await summaryScheduled.locator('[data-summary-task-status="paused"]').waitFor();
  const summaryHeadingFit = () => summary.evaluate(card => {
    const heading = card.querySelector('.wb-summary-heading');
    const label = card.querySelector('[data-summary-checkout-label]');
    return {
      cardFits: card.clientWidth === card.scrollWidth,
      titleEllipsized: label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis',
      fill: getComputedStyle(card).backgroundColor,
      titleColor: getComputedStyle(heading).color,
    };
  });
  const expectedSummaryFit = { cardFits: true, titleEllipsized: true, fill: 'rgb(43, 44, 46)', titleColor: 'rgb(176, 179, 184)' };
  assert.deepEqual(await summaryHeadingFit(), expectedSummaryFit);
  const childProjectKey = await child.getAttribute('data-row-key');
  assert.ok(childProjectKey?.startsWith('project:'));
  // Feed the persisted folder configuration through the normal cross-window refresh.
  const configureSummaryFolders = paths => page.evaluate(({ workspaceId, paths }) => {
    const key = 'dsh-workbench:workspace-tree:v1';
    const treeState = JSON.parse(localStorage.getItem(key));
    const sourceFolders = { ...treeState.sourceFolders, [workspaceId]: paths };
    localStorage.setItem(key, JSON.stringify({ ...treeState, sourceFolders }));
    window.dispatchEvent(new StorageEvent('storage', { key }));
  }, { workspaceId: childProjectKey.slice('project:'.length), paths });
  await configureSummaryFolders([primarySummaryPath, additionalSummaryPath]);
  await projectGroup.getByRole('button', { name: 'Project folders · 2', exact: true }).waitFor();
  assert.equal(await projectGroup.locator('.wb-summary-items').getByRole('button').count(), 2);
  assert.equal(await projectGroup.locator('.wb-summary-changes').count(), 0);
  await summary.getByRole('button', { name: additionalSummaryPath, exact: true }).waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-multiple-folders.png') });
  await configureSummaryFolders([primarySummaryPath]);
  await projectHeading.waitFor();
  const openedPanel = await summary.boundingBox();
  const openedScroll = await summaryScroll.boundingBox();
  const openedComposer = await summaryComposer.boundingBox();
  assert.ok(openedComposer.x < closedComposer.x - 100, 'the wide chat composer moves left');
  assert.ok(Math.abs(openedComposer.width - closedComposer.width) < 1, 'the wide chat composer keeps its width');
  assert.ok(openedScroll.x + openedScroll.width <= openedPanel.x, 'the wide summary clears the message scrollport');
  assert.equal(await right.count(), 0, 'opening Summary does not open the native tool panel');
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-open-wide.png') });
  // Fold a group before remounting the panel and preserve that explicit choice.
  await projectHeading.click();
  await summaryFolder.waitFor({ state: 'hidden' });
  await summaryButton.click();
  await assertSummaryClosed('closing the wide Summary leaves the conversation unobstructed');
  assert.ok(Math.abs((await summaryScroll.boundingBox()).width - closedScroll.width) < 1);
  await summaryButton.click();
  await dockedSummary.waitFor();
  assert.equal(await projectHeading.getAttribute('aria-expanded'), 'false', 'group fold survives dock close and reopen');
  await resizeSummaryWindow(1180);
  await assertSummaryClosed('wide preference on does not open narrow overlay');
  const narrowComposer = await summaryComposer.boundingBox();
  await summaryButton.click();
  await overlaySummary.waitFor();
  assert.equal(await projectHeading.getAttribute('aria-expanded'), 'false', 'group fold survives the presentation change');
  await projectHeading.press('Enter');
  await summaryFolder.waitFor();
  const narrowPanel = await overlaySummary.boundingBox();
  const narrowOpenedComposer = await summaryComposer.boundingBox();
  assert.ok(Math.abs(narrowOpenedComposer.x - narrowComposer.x) < 1,
    `the narrow summary leaves the composer in place (${narrowComposer.x} → ${narrowOpenedComposer.x})`);
  assert.ok(narrowPanel.x >= 0 && narrowPanel.x + narrowPanel.width <= 1180, 'the narrow summary fits in the window');
  assert.deepEqual(await summaryHeadingFit(), expectedSummaryFit);
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-open-narrow.png') });
  await summaryButton.click();
  await assertSummaryClosed('the narrow button toggles the overlay off');
  await summaryButton.click();
  await projectHeading.focus();
  await page.keyboard.press('Escape');
  await assertSummaryClosed('Escape dismisses the overlay');
  assert.ok(await summaryButton.evaluate(element => element === document.activeElement), 'Escape restores focus to its trigger');
  await summaryButton.click();
  await overlaySummary.waitFor();
  await summaryEditor.focus();
  await assertSummaryClosed('moving keyboard focus outside dismisses the overlay');
  await page.keyboard.press('Escape');
  await assertComposerFocus('Escape does not reclaim focus from an external control');
  await summaryButton.click();
  await overlaySummary.waitFor();
  await summaryEditor.click();
  await assertSummaryClosed('clicking the composer outside dismisses the overlay');
  await assertComposerFocus('the outside click still reaches the composer');
  await resizeSummaryWindow(wideWidth);
  await dockedSummary.waitFor();
  await assertComposerFocus('restoring the saved dock after overlay dismissal does not take focus');

  await changesCheckout.click();
  // keepMounted tabs remain in the DOM while inactive: all preview assertions
  // must target the visible panel, never an old session's hidden copy.
  const compact = right.locator('[data-wb-compact-changes]:visible');
  const compactFile = path => compact.locator(`[data-compact-file="${path}"]`);
  const longFile = compactFile('src/long-lines.ts');
  const longDiff = longFile.getByRole('region', { name: 'Diff code', exact: true }).first();
  const compactTools = compact.locator('.wb-compact-top');
  // The single mode icon describes the action it performs, not the current mode.
  const unified = compactTools.getByRole('button', { name: 'Unified', exact: true });
  const split = compactTools.getByRole('button', { name: 'Split', exact: true });
  const mode = compactTools.getByRole('button', { name: /^(Unified|Split)$/ });
  const wrap = compactTools.getByRole('button', { name: 'Wrap lines', exact: true });
  const filterButton = compactTools.getByRole('button', { name: 'Filter files', exact: true });
  const filterFiles = compact.getByRole('searchbox', { name: 'Filter files', exact: true });
  const more = compact.locator('.wb-compact-more > summary');
  const comparison = compact.locator('.wb-compact-comparison > summary');
  await longDiff.waitFor();
  assert.equal(await unified.count(), 0, 'Summary starts Unified with only its switch-to-Split icon');
  assert.equal(await split.getAttribute('aria-pressed'), 'false');
  assert.equal(await filterFiles.count(), 0, 'filter input is collapsed by default');
  assert.equal(await compact.getByText('Saved only for this preview, not native review.', { exact: true }).isVisible(), false,
    'review guidance is not a persistent toolbar row');
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false', 'long lines start unwrapped, not clipped');
  assert.equal(await right.getByText('Fixture Git diff body', { exact: true }).isVisible(), false,
    'Summary does not replace or enter the native Changes renderer');
  assert.equal(await compact.locator('[data-compact-file]').count(), 5);
  assert.deepEqual(await page.evaluate(() => window.__workbenchProbeForge.reads.at(-1)), {
    sessionId: 'workbench-test-beta', scope: { kind: 'branch', base: null, commits: null }, aborted: false, revision: 0,
  }, 'the preview requests the public local branch diff contract');
  const assertCompactFirstScreen = async label => {
    const layout = await compact.evaluate(panel => {
      const top = panel.querySelector('.wb-compact-top');
      const base = panel.querySelector('.wb-compact-identity');
      const repo = panel.querySelector('.wb-compact-pill');
      const panelBox = panel.getBoundingClientRect();
      const inside = element => { const box = element.getBoundingClientRect();
        return box.x >= panelBox.x - 1 && box.right <= panelBox.right + 1 && box.y >= panelBox.y && box.bottom <= panelBox.bottom; };
      return { fits: panel.scrollWidth <= panel.clientWidth + 1, topFits: top.scrollWidth <= top.clientWidth + 1,
        baseVisible: inside(base), totalsVisible: inside(repo), base: base.textContent, totals: repo.textContent,
        viewportFits: panelBox.x >= 0 && panelBox.right <= innerWidth + 1 };
    });
    assert.deepEqual({ ...layout, base: undefined, totals: undefined }, {
      fits: true, topFits: true, baseVisible: true, totalsVisible: true, viewportFits: true, base: undefined, totals: undefined,
    }, `${label}: the compact tools, base and totals fit the first screen`);
    assert.match(layout.base, /fixture\/compact-preview.*origin\/workbench-fixture-base/);
    assert.match(layout.totals, /\+12\s*−3/);
  };
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-wb-compact-changes]');
    const box = panel?.getBoundingClientRect();
    return box && box.width > 200 && box.right <= innerWidth + 1;
  }, undefined, { timeout: 4000 });
  await assertCompactFirstScreen('wide');
  assert.equal(await compact.locator('.wb-compact-filebar').count(), 0,
    'small continuous comparisons do not repeat file-navigation chrome');
  assert.equal(await compact.getByRole('combobox', { name: 'All files', exact: true }).count(), 0);
  const defaultChrome = await compact.evaluate(panel => {
    const top = panel.querySelector('.wb-compact-top').getBoundingClientRect();
    const header = panel.querySelector('.wb-compact-file > header').getBoundingClientRect();
    const identity = panel.querySelector('.wb-compact-identity');
    const pill = panel.querySelector('.wb-compact-pill').getBoundingClientRect();
    return { topHeight: top.height, firstHeaderHeight: header.height, identityFlexGrow: getComputedStyle(identity).flexGrow,
      pillHeight: pill.height };
  });
  assert.ok(defaultChrome.topHeight <= 54, `small comparison starts the first file without a review-form stack (${JSON.stringify(defaultChrome)})`);
  assert.equal(defaultChrome.firstHeaderHeight, 40, 'file headers use a 40px target row');
  assert.equal(defaultChrome.pillHeight, 32, 'comparison pills retain a 32px target height');
  assert.equal(defaultChrome.identityFlexGrow, '0', 'the identity pill does not stretch into empty toolbar space');
  // These are task-approved CSS constraints, not pixel matching against the
  // unattached Codex reference. Read actual inherited styles, including a host
  // text/code preference that previously enlarged plugin previews.
  const readCompactTypography = () => longFile.evaluate(file => {
    const typography = node => { const style = getComputedStyle(node);
      return [style.fontSize, style.lineHeight, style.fontFamily.includes('monospace')]; };
    const panel = file.closest('[data-wb-compact-changes]');
    return { code: typography(file.querySelector('code')), gutter: typography(file.querySelector('.wb-compact-number')),
      title: typography(file.querySelector('.wb-compact-path')).slice(0, 2),
      toolbar: typography(panel.querySelector('.wb-compact-toolbar')).slice(0, 2),
      comparison: typography(panel.querySelector('.wb-compact-comparison > summary')).slice(0, 2) };
  });
  const expectedCompactTypography = { code: ['12px', '20px', true], gutter: ['12px', '20px', true],
    title: ['13px', '20px'], toolbar: ['13px', '20px'], comparison: ['13px', '20px'] };
  assert.deepEqual(await readCompactTypography(), expectedCompactTypography, 'actual compact typography at 100%');
  const compactHostPreference = await page.addStyleTag({ content:
    'body { --dsh-content-font-size: 15px !important; --dsh-code-font-size: 15px !important; }' });
  try {
    assert.deepEqual(await readCompactTypography(), expectedCompactTypography, 'host 15px preferences do not enlarge compact typography');
  } finally { await compactHostPreference.evaluate(node => node.remove()); }
  const assertUnifiedGutter = async () => {
    const rows = await longDiff.locator('tr[data-line]').evaluateAll(rows => rows.map(row => {
      const numbers = [...row.querySelectorAll('.wb-compact-number')].filter(cell => {
        const style = getComputedStyle(cell); return style.display !== 'none' && style.visibility !== 'hidden' && cell.getBoundingClientRect().width > 0;
      });
      return { cells: row.cells.length, visibleCells: [...row.cells].filter(cell => getComputedStyle(cell).display !== 'none').length,
        gutterWidth: numbers[0]?.getBoundingClientRect().width,
        codeInset: getComputedStyle(row.querySelector('.wb-compact-code')).paddingLeft,
        signDisplay: getComputedStyle(row.querySelector('.wb-compact-sign')).display,
        numbers: numbers.map(cell => [cell.getAttribute('data-old'), cell.getAttribute('data-next'), cell.textContent]) };
    }));
    assert.ok(rows.length > 3 && rows.every(row => row.cells === 3 && row.visibleCells === 2 && row.numbers.length === 1 && row.signDisplay === 'none'),
      'Unified keeps sign semantics in the DOM but paints only one number gutter and code');
    assert.ok(rows.every(row => row.gutterWidth === 44 && row.codeInset === '12px'),
      `Unified uses a 44px gutter and 12px code inset, independent of long-line width (${JSON.stringify(rows)})`);
    assert.deepEqual(rows.slice(0, 4).map(row => row.numbers[0]),
      [['10', '10', '10'], ['11', null, '11'], ['12', null, '12'], [null, '11', '11']],
      'single visible gutter preserves both original and new line-number semantics');
  };
  await assertUnifiedGutter();
  const rawHunkBands = await compact.locator('.wb-compact-sr').filter({ hasText: /^@@/ }).evaluateAll(labels => labels.map(label => {
    const style = getComputedStyle(label); const box = label.getBoundingClientRect();
    return { clipped: style.clipPath === 'inset(50%)', position: style.position, width: box.width, height: box.height };
  }));
  assert.ok(rawHunkBands.length > 0 && rawHunkBands.every(band => band.clipped && band.position === 'absolute' && band.width <= 1 && band.height <= 1),
    'raw @@ ranges remain screen-reader text, not visible full-width diff bands');
  assert.doesNotMatch(await longDiff.innerText(), /@@/, 'the visible code body contains no raw hunk range band');
  const syntaxDiff = longFile.getByRole('region', { name: 'Diff code', exact: true }).nth(1);
  const syntaxExpected = ['export const title = "中文 syntax string";', '/* multiline comment begins',
    'const fake = "still comment";', 'comment ends */',
    'const literal = "<img src=x onerror=globalThis.__unsafeDiff=1>";',
    'export function ready(): boolean { return true; }'];
  await syntaxDiff.waitFor();
  await syntaxDiff.locator('code[data-language="typescript"][data-wb-syntax] span[style]').first().waitFor({ state: 'attached' });
  assert.deepEqual(await syntaxDiff.locator('code').allTextContents(), syntaxExpected,
    'native syntax spans preserve every original TS line exactly, including Chinese and unsafe-looking text');
  const syntaxTokens = await syntaxDiff.locator('code').evaluateAll(codes => codes.map(code => ({
    colors: [...new Set([...code.querySelectorAll('span[style]')].map(span => getComputedStyle(span).color))],
    language: code.getAttribute('data-language'),
  })));
  assert.ok(syntaxTokens.every(line => line.language === 'typescript') && syntaxTokens[0].colors.length >= 2,
    'TypeScript keywords and strings use actual native token colors, not flat body text');
  assert.equal(syntaxTokens[2].colors.length, 1, 'the middle of a multiline comment is not tokenized as independent TypeScript code');
  assert.deepEqual(syntaxTokens[1].colors, syntaxTokens[2].colors, 'comment grammar state survives across hunk lines');
  assert.equal(await syntaxDiff.locator('img, script, iframe, a').count(), 0,
    'unsafe-looking source is plain React text, not injected markup');
  assert.equal(await page.evaluate(() => window.__unsafeDiff), undefined);
  const gapGeometry = await longFile.locator('.wb-compact-gap').evaluateAll(gaps => gaps.map(gap => {
    const style = getComputedStyle(gap); return { height: gap.getBoundingClientRect().height, fontSize: style.fontSize, lineHeight: style.lineHeight };
  }));
  assert.ok(gapGeometry.length > 0 && gapGeometry.every(gap => gap.height === 32 && gap.fontSize === '12px'),
    `omitted-context separators use 32px UI rows and 12px type (${JSON.stringify(gapGeometry)})`);

  // Every comparison goes through public Git operations and renders a different
  // response; labels alone cannot satisfy these assertions.
  await comparison.click();
  const scopeSelect = compact.getByRole('combobox', { name: 'Comparison', exact: true });
  const baseSearch = compact.getByRole('searchbox', { name: 'Search base branches', exact: true });
  const baseSelect = compact.getByRole('combobox', { name: 'Base', exact: true });
  const commitsSelect = compact.getByRole('combobox', { name: 'Commits', exact: true });
  for (const [kind, count] of [['uncommitted', 4], ['unstaged', 3], ['staged', 2]]) {
    await scopeSelect.selectOption(kind);
    await compactFile(`scope/${kind}-0.ts`).getByText(`${kind.toUpperCase()}_MARKER_0`, { exact: true }).waitFor();
    assert.equal(await compact.locator('[data-compact-file]').count(), count, `${kind} has its own returned files`);
    assert.deepEqual(await page.evaluate(() => window.__workbenchProbeForge.reads.at(-1).scope), { kind });
  }
  await scopeSelect.selectOption('branch');
  await longDiff.waitFor();
  await page.evaluate(() => { window.__workbenchProbeForge.holdOptions = true; });
  await baseSearch.fill('no-such-base');
  await page.waitForFunction(() => window.__workbenchProbeForge.pendingOptions.length >= 2);
  await page.evaluate(() => { window.__workbenchProbeForge.holdOptions = false; });
  await baseSearch.fill('origin/main');
  await baseSelect.locator('option[value="refs/remotes/origin/main"]').waitFor({ state: 'attached' });
  await page.evaluate(async () => {
    window.__workbenchProbeForge.releaseOptions();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await baseSelect.locator('option[value="refs/remotes/origin/main"]').count(), 1,
    'late options from the obsolete search do not replace the current branch results');
  await baseSelect.selectOption('refs/remotes/origin/main');
  await compact.getByText('EXPLICIT_BASE_MARKER_0', { exact: true }).waitFor();
  assert.equal(await compact.locator('[data-compact-file]').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.__workbenchProbeForge.reads.at(-1).scope),
    { kind: 'branch', base: 'refs/remotes/origin/main', commits: null });
  await commitsSelect.locator(`option[value="${'a'.repeat(40)}"]`).waitFor({ state: 'attached' });
  await commitsSelect.selectOption('a'.repeat(40));
  await compact.getByText('COMMIT_RANGE_MARKER_0', { exact: true }).waitFor();
  assert.equal(await compact.locator('[data-compact-file]').count(), 2);
  assert.match(await compact.locator('.wb-compact-identity').textContent(), /aaaaaaaa/,
    'selected commit remains identifiable in the collapsed toolbar');
  assert.deepEqual(await page.evaluate(() => window.__workbenchProbeForge.reads.at(-1).scope), {
    kind: 'branch', base: 'refs/remotes/origin/main', commits: { from: 'a'.repeat(40), to: 'a'.repeat(40) },
  }, 'a selected commit uses its real SHA, not fabricated HEAD or first-parent expressions');
  assert.ok(await page.evaluate(() => window.__workbenchProbeForge.baseReads.some(read => read.query === 'origin/main')),
    'branch search uses diffBases');
  assert.ok(await page.evaluate(() => window.__workbenchProbeForge.commitReads.some(read => read.base === 'refs/remotes/origin/main')),
    'commit options use localCommits for the selected base');
  const optionsBeforeRefresh = await page.evaluate(() => ({ bases: window.__workbenchProbeForge.baseReads.length,
    commits: window.__workbenchProbeForge.commitReads.length }));
  await comparison.click();
  await page.evaluate(() => window.dispatchEvent(new Event('workbench-probe-forge-update')));
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.waitForFunction(before => window.__workbenchProbeForge.baseReads.length > before.bases
    && window.__workbenchProbeForge.commitReads.length > before.commits, optionsBeforeRefresh);
  await compact.getByText('COMMIT_RANGE_MARKER_0', { exact: true }).waitFor();
  await comparison.click();
  assert.equal(await baseSearch.inputValue(), 'origin/main', 'Refresh preserves the branch search query');
  assert.equal(await baseSelect.inputValue(), 'refs/remotes/origin/main', 'Refresh preserves the explicit base');
  assert.equal(await commitsSelect.inputValue(), 'a'.repeat(40), 'Refresh preserves the real selected commit');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-wb-compact-changes] select[aria-label="Commits"] option')]
    .some(option => option.textContent.includes('Fixture latest change r1')),
    undefined, { timeout: 4000 });

  // Old options deliberately settle after a same-session checkout change. They
  // must neither restore that checkout's selected scope nor overwrite new data.
  await page.evaluate(() => { window.__workbenchProbeForge.holdOptions = true; });
  await baseSearch.fill('no-such-base');
  await page.waitForFunction(() => window.__workbenchProbeForge.pendingOptions.length >= 2);
  const optionsBeforeCheckout = await page.evaluate(() => ({ bases: window.__workbenchProbeForge.baseReads.length,
    commits: window.__workbenchProbeForge.commitReads.length }));
  await page.evaluate(() => {
    window.__workbenchProbeForge.holdOptions = false;
    window.__workbenchProbeForge.roots['workbench-test-beta'] = '/workbench-fixture-changed-checkout';
  });
  await comparison.click();
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await longDiff.waitFor();
  await page.waitForFunction(before => window.__workbenchProbeForge.baseReads.length > before.bases
    && window.__workbenchProbeForge.commitReads.length > before.commits, optionsBeforeCheckout);
  await comparison.click();
  assert.equal(await baseSelect.inputValue(), '', 'a different checkout resets its previous explicit base');
  assert.equal(await commitsSelect.inputValue(), '', 'a different checkout resets its previous commit');
  await baseSearch.fill('origin/main');
  await baseSelect.locator('option[value="refs/remotes/origin/main"]').waitFor({ state: 'attached' });
  await page.evaluate(async () => {
    window.__workbenchProbeForge.releaseOptions();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await baseSelect.locator('option[value="refs/remotes/origin/main"]').count(), 1,
    'late old-checkout options do not overwrite current results');
  await baseSearch.fill('');
  await comparison.click();
  await page.evaluate(() => { delete window.__workbenchProbeForge.roots['workbench-test-beta']; });
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await longDiff.waitFor();
  await comparison.click();
  await comparison.click();
  await assertCompactFirstScreen('automatic comparison restored');
  const assertLongEndReachable = async (marker, label) => {
    const measured = await longDiff.evaluate((region, marker) => {
      const code = [...region.querySelectorAll('code')].find(code => code.textContent.endsWith(marker));
      // Syntax spans split text nodes; locate the last marker over the actual
      // flattened text rather than assuming code.firstChild is one Text node.
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const start = code.textContent.length - marker.length;
      let offset = 0, node, startNode, startOffset, endNode, endOffset;
      while ((node = walker.nextNode())) {
        const next = offset + node.textContent.length;
        if (!startNode && start < next) { startNode = node; startOffset = start - offset; }
        endNode = node; endOffset = node.textContent.length; offset = next;
      }
      const range = document.createRange();
      range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset);
      const before = range.getBoundingClientRect();
      const box = region.getBoundingClientRect();
      region.scrollLeft += before.right - box.right + 2;
      const end = range.getBoundingClientRect();
      return { overflows: region.scrollWidth > region.clientWidth, scrolled: region.scrollLeft > 0,
        endReadable: end.left >= box.left - 1 && end.right <= box.right + 1,
        whiteSpace: getComputedStyle(code.parentElement).whiteSpace };
    }, marker);
    assert.deepEqual(measured, { overflows: true, scrolled: true, endReadable: true, whiteSpace: 'pre' },
      `${label}: horizontal scrolling exposes the complete ${marker}, not just an overflowing table`);
  };
  await assertLongEndReachable('OLD_LINE_END_MARKER', 'Unified');
  await assertLongEndReachable('NEW_LINE_END_MARKER', 'Unified');
  await split.click();
  assert.equal(await longDiff.getAttribute('data-split'), 'true');
  assert.equal(await longDiff.locator('tr').first().locator('td').count(), 6);
  assert.deepEqual(await longDiff.locator('tr').first().locator('.wb-compact-number').evaluateAll(cells => cells.map(cell => {
    const style = getComputedStyle(cell); return [style.fontSize, style.lineHeight];
  })), [['12px', '20px'], ['12px', '20px']], 'Split retains one readable 12px gutter per side');
  await assertLongEndReachable('OLD_LINE_END_MARKER', 'Split old side');
  await assertLongEndReachable('NEW_LINE_END_MARKER', 'Split new side');
  await wrap.click();
  assert.equal(await longDiff.getAttribute('data-wrap'), 'true');
  assert.deepEqual(await longDiff.evaluate(region => ({ fits: region.scrollWidth <= region.clientWidth + 1,
    wrapped: [...region.querySelectorAll('code')].filter(code => /LINE_END_MARKER$/.test(code.textContent))
      .every(code => code.parentElement.getBoundingClientRect().height > 40 && getComputedStyle(code.parentElement).whiteSpace === 'pre-wrap') })),
  { fits: true, wrapped: true }, 'Split wrap displays the full long lines within the panel');
  await unified.click();
  assert.equal(await longDiff.getAttribute('data-split'), 'false');
  assert.ok(await longDiff.evaluate(region => region.scrollWidth <= region.clientWidth + 1), 'Unified wrap also fits');
  await wrap.click();
  await assertLongEndReachable('NEW_LINE_END_MARKER', 'Unified after disabling wrap');
  await longDiff.evaluate(region => { region.scrollLeft = 0; });
  assert.deepEqual(await longDiff.locator('code').first().evaluate(code => {
    const style = getComputedStyle(code); return [style.fontSize, style.lineHeight, style.fontFamily.includes('monospace')];
  }), ['12px', '20px', true], 'compact code retains its scoped monospace density');
  await filterButton.click();
  await filterFiles.fill('PREVIOUS');
  assert.equal(await compact.locator('[data-compact-file]').count(), 1, 'case-insensitive filtering includes the previous rename path');
  await compactFile('src/second.ts').getByText('second new', { exact: true }).waitFor();
  await assertCompactFirstScreen('filtered totals still describe the full comparison');
  assert.equal(await filterButton.getAttribute('aria-pressed'), 'true', 'nonempty filtering has an active-state indicator');
  await filterButton.click();
  assert.equal(await filterFiles.count(), 0);
  assert.equal(await filterButton.getAttribute('aria-pressed'), 'false');
  assert.equal(await compact.locator('[data-compact-file]').count(), 5,
    'closing the filter clears its query instead of silently retaining a filtered comparison');
  await filterButton.click();
  assert.equal(await filterFiles.inputValue(), '', 'reopened filter has no hidden query');
  await filterFiles.fill('missing-compact-fixture');
  await compact.getByText('No matching files', { exact: true }).waitFor();
  await filterFiles.fill('');
  await compactFile('assets/fixture.bin').getByText('Binary file', { exact: true }).waitFor();
  await compactFile('generated/oversized.txt').getByText('File too large to preview', { exact: true }).waitFor();
  await compactFile('docs/renamed.md').getByText('No text hunks (rename or mode change)', { exact: true }).waitFor();
  await compact.getByText('Untracked files omitted: 2', { exact: true }).waitFor();
  await compactFile('src/second.ts').scrollIntoViewIfNeeded();
  assert.ok(await compactFile('src/second.ts').evaluate(file => {
    const scroll = file.closest('.wb-compact-scroll').getBoundingClientRect();
    const box = file.getBoundingClientRect(); return box.bottom > scroll.top && box.top < scroll.bottom;
  }), 'small comparisons remain continuously readable without a redundant file navigator');
  await assertCompactFirstScreen('after file navigation');
  const firstFileToggle = longFile.getByRole('button', { name: /src\/long-lines\.ts/ });
  await firstFileToggle.click();
  await longDiff.waitFor({ state: 'hidden' });
  await firstFileToggle.press('Enter');
  await longDiff.waitFor();
  const viewed = longFile.getByRole('checkbox', { name: 'Viewed', exact: true });
  assert.equal(await viewed.count(), 1, 'Viewed keeps one accessible native checkbox');
  const eyeControl = await viewed.evaluate(input => {
    const label = input.closest('.wb-compact-viewed'); const style = getComputedStyle(input);
    const box = label.getBoundingClientRect(); const inputBox = input.getBoundingClientRect();
    return { nativeCheckbox: input.tagName === 'INPUT' && input.type === 'checkbox', opacity: style.opacity,
      display: style.display, visibility: style.visibility, glyphs: label.querySelectorAll('svg').length,
      width: box.width, height: box.height, inputWidth: inputBox.width, inputHeight: inputBox.height };
  });
  assert.equal(eyeControl.nativeCheckbox, true);
  assert.equal(eyeControl.opacity, '0', 'the native checkbox is visually hidden, avoiding checkbox-plus-eye duplication');
  assert.notEqual(eyeControl.display, 'none', 'the input is retained in the accessibility and focus tree');
  assert.equal(eyeControl.visibility, 'visible');
  assert.equal(eyeControl.glyphs, 1, 'only one decorative eye is painted');
  assert.ok(Math.min(eyeControl.width, eyeControl.height, eyeControl.inputWidth, eyeControl.inputHeight) >= 24,
    `Viewed eye and its actual checkbox hitbox are at least 24 CSS px (${JSON.stringify(eyeControl)})`);
  await viewed.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await viewed.evaluate(input => {
    const label = input.closest('.wb-compact-viewed'); const style = getComputedStyle(label);
    return { focused: document.activeElement === input, focusVisible: input.matches(':focus-visible'),
      outline: style.outlineStyle, width: style.outlineWidth };
  }), { focused: true, focusVisible: true, outline: 'solid', width: '2px' },
  'keyboard focus on the invisible native checkbox paints a visible eye-control ring');
  const storageBeforeViewed = await page.evaluate(() => ({ ...localStorage }));
  await viewed.press('Space');
  assert.equal(await viewed.isChecked(), true);
  const changedStorageKeys = await page.evaluate(before => Object.keys(localStorage)
    .filter(key => localStorage.getItem(key) !== before[key]), storageBeforeViewed);
  assert.deepEqual(changedStorageKeys, ['dsh-workbench.compact-viewed.v1'], 'Viewed changes only plugin-owned preview storage');
  await more.click();
  await compact.getByText('Saved only for this preview, not native review.', { exact: true }).first().waitFor();
  await more.click();
  await filterButton.click();
  await page.evaluate(() => window.dispatchEvent(new Event('workbench-probe-forge-update')));
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await longFile.getByText('REFRESHED_DIFF_MARKER', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => window.__workbenchProbeForge.refreshes.some(item => item.sessionId === 'workbench-test-beta')),
    'Refresh calls the public Forge reinspection operation, not just cached follow');
  assert.equal(await viewed.isChecked(), false, 'a changed digest invalidates the old Viewed mark');
  await longFile.getByText('Changed since viewed', { exact: true }).waitFor();
  await viewed.check();
  const compactVisualMeasurements = { typography: await readCompactTypography(), eyeControl, themes: {} };
  for (const colorScheme of questionThemes) {
    await setQuestionTheme(colorScheme);
    await assertCompactFirstScreen(colorScheme);
    await assertUnifiedGutter();
    const codeContrasts = {};
    for (const kind of ['context', 'added', 'deleted']) {
      const palette = await longDiff.locator(`tr[data-line="${kind}"] code`).first().evaluate(questionPalette);
      const contrast = questionContrast(onBackground(palette.text, palette.surface), palette.surface);
      codeContrasts[kind] = { ...palette, contrast };
      assert.ok(contrast >= 4.5,
        `${colorScheme}: ${kind} body text has ${contrast.toFixed(2)}:1 contrast on its composited row surface`);
    }
    assert.notDeepEqual(codeContrasts.added.surface, codeContrasts.deleted.surface,
      `${colorScheme}: diff rows retain distinct red/green fills`);
    const statusColors = {};
    for (const [kind, selector, ink] of [
      ['added', '.wb-compact-pill b', '.wb-compact-counts b'],
      ['deleted', '.wb-compact-pill em', '.wb-compact-counts em'],
    ]) {
      const palette = await compact.locator(selector).evaluate(questionPalette);
      const [red, green, blue] = onBackground(palette.text, palette.surface);
      const max = Math.max(red, green, blue) / 255, min = Math.min(red, green, blue) / 255;
      const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(max + min - 1));
      assert.ok(saturation >= 0.45 && channelSpread([red, green, blue]) >= 70,
        `${colorScheme}: ${kind} indicator stays saturated (s=${saturation.toFixed(3)}, rgb=${[red, green, blue]})`);
      assert.ok(kind === 'added' ? green >= red + 25 && green >= blue + 15 : red >= green + 40 && red >= blue + 25,
        `${colorScheme}: ${kind} uses semantic ${kind === 'added' ? 'green' : 'red'}, not gray`);
      statusColors[kind] = { color: palette.text, saturation };
      for (const locator of [longFile.locator(`header ${ink}`),
        longDiff.locator(`tr[data-line="${kind}"] .wb-compact-number`).first(),
        longDiff.locator(`tr[data-line="${kind}"] .wb-compact-sign`).first()]) {
        assert.deepEqual((await locator.evaluate(questionPalette)).text, palette.text,
          `${colorScheme}: ${kind} header count, number gutter and sign match the saturated totals`);
      }
    }
    assert.deepEqual((await longFile.locator('.wb-compact-status').evaluate(questionPalette)).text, statusColors.added.color,
      `${colorScheme}: modified file header carries the semantic green status`);
    assert.deepEqual(await readCompactTypography(), expectedCompactTypography, `${colorScheme}: actual typography remains stable`);
    compactVisualMeasurements.themes[colorScheme] = { codeContrasts, statusColors };
    if (process.env.DSH_TEST_ARTIFACTS) await right.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, `compact-changes-${colorScheme}.png`) });
  }
  console.log('COMPACT_VISUAL_MEASUREMENTS', JSON.stringify(compactVisualMeasurements));
  if (process.env.DSH_TEST_ARTIFACTS) await writeFile(join(process.env.DSH_TEST_ARTIFACTS, 'compact-visual-measurements.json'),
    JSON.stringify(compactVisualMeasurements, null, 2));
  await setQuestionTheme('dark');
  await resizeSummaryWindow(1180);
  await assertCompactFirstScreen('narrow');
  await split.click();
  await wrap.click();
  assert.ok(await longDiff.evaluate(region => region.scrollWidth <= region.clientWidth + 1), 'narrow Split wrap fits');
  if (process.env.DSH_TEST_ARTIFACTS) await right.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'compact-changes-narrow-split.png') });
  await wrap.click();
  await assertLongEndReachable('NEW_LINE_END_MARKER', 'narrow Split');
  await resizeSummaryWindow(wideWidth);
  await page.waitForFunction(() => document.querySelector('[data-conversation-content]')?.clientWidth < 1020,
    undefined, { timeout: 3000 });
  await assertSummaryClosed('the native right rail hides the dock without opening an overlay');
  await summaryButton.click();
  await overlaySummary.waitFor();
  await compact.waitFor();
  await right.locator('[data-sidebar-right-toggle]:visible').click();
  await right.waitFor({ state: 'detached' });
  await dockedSummary.waitFor();
  await changesCheckout.click();
  await longDiff.waitFor();
  assert.equal(await viewed.isChecked(), true, 'the preview-owned mark survives close and reopen');
  assert.equal(await mode.getAttribute('aria-pressed'), 'true', 'a retained compact tab preserves its selected mode');
  await openSummarySession(alpha, 'Workbench alpha', 'workbench-test-alpha');
  assert.equal(await compact.isVisible(), false, 'switching sessions never shows beta’s retained preview');
  await closeRestoredRightRail();
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  if (!await compact.isVisible()) {
    await closeRestoredRightRail();
    await dockedSummary.waitFor();
    await changesCheckout.click();
  }
  await longDiff.waitFor();
  assert.equal(await viewed.isChecked(), true, 'returning to the original session restores its own Viewed mark');
  await page.evaluate(() => { window.__workbenchProbeForge.large = true; });
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await compact.getByRole('combobox', { name: 'All files', exact: true }).locator('option[value="large/file-23.ts"]').waitFor({ state: 'attached' });
  assert.equal(await compact.locator('[data-compact-file]').count(), 1,
    'large comparisons render only the selected file, not thousands of hidden rows');
  await compact.getByRole('combobox', { name: 'All files', exact: true }).selectOption('large/file-12.ts');
  await compact.getByText('LARGE_DIFF_MARKER_12', { exact: true }).waitFor();
  assert.equal(await compact.locator('[data-compact-file]').count(), 1);
  const largeScroll = compact.locator('.wb-compact-scroll');
  assert.ok(await largeScroll.evaluate(element => {
    element.scrollTop = element.scrollHeight; return element.scrollTop;
  }) > 1000, 'the selected fixture contains genuinely scrollable multi-hunk content');
  await compact.getByRole('button', { name: 'Next file', exact: true }).click();
  await compact.getByText('LARGE_DIFF_MARKER_13', { exact: true }).waitFor();
  assert.equal(await largeScroll.evaluate(element => element.scrollTop), 0,
    'Next starts the next long file at its beginning, not the previous file bottom');
  await largeScroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await compact.getByRole('button', { name: 'Previous file', exact: true }).click();
  await compact.getByText('LARGE_DIFF_MARKER_12', { exact: true }).waitFor();
  assert.equal(await largeScroll.evaluate(element => element.scrollTop), 0,
    'Previous also resets the selected long file to its beginning');
  await page.evaluate(() => { window.__workbenchProbeForge.large = false; });
  await compactTools.getByRole('button', { name: 'Refresh', exact: true }).click();
  await longDiff.waitFor();
  assert.equal(await compact.locator('[data-compact-file]').count(), 5,
    'small comparisons restore continuous multi-file rendering');
  await more.click();
  await compactTools.getByRole('button', { name: 'Comments & change requests', exact: true }).click();
  await right.getByText('Fixture native review body', { exact: true }).waitFor();
  assert.equal(await compact.isVisible(), false, 'review fallback selects the native review tab, not the keepMounted preview');
  await right.getByRole('tab', { name: /Changes preview/ }).click();
  await compact.waitFor();
  await compactTools.getByRole('button', { name: 'Native Changes', exact: true }).click();
  await right.getByText('Fixture Git diff body', { exact: true }).waitFor();
  assert.equal(await compact.isVisible(), false, 'Native Changes selects the unchanged registered forge-changes fixture');
  await right.getByRole('button', { name: 'New tab', exact: true }).click();
  await guide.waitFor();
  await guide.getByRole('button', { name: 'Changes', exact: true }).click();
  await right.getByText('Fixture Git diff body', { exact: true }).waitFor();
  assert.equal(await compact.isVisible(), false, 'the original Guide Changes route remains native');
  await right.locator('[data-sidebar-right-toggle]:visible').click();
  await right.waitFor({ state: 'detached' });
  await dockedSummary.waitFor();
  console.log('PASS Summary compact Changes: compact default chrome, public scope/base/commit comparisons, large-diff selected-file navigation, Unified/Split, wrap and full long-line scroll, base/totals, filter, metadata, refresh, own Viewed, theme/narrow fits, session/reopen and unchanged native fallbacks.');
  assert.equal(await overlaySummary.isVisible(), false, 'restoring width switches to dock, not the temporary overlay');
  assert.equal(await summaryTask.evaluate(row => row.localName), 'button', 'official Scheduled detail is available in the packaged host');
  await summaryTask.press('Enter');
  await right.getByText('Session clock fixture', { exact: true }).first().waitFor();
  await right.getByText('Paused', { exact: true }).waitFor();
  await waitForSummaryLayout();
  assert.equal(await overlaySummary.isVisible(), false, 'opening Scheduled detail does not open a Summary overlay');
  await right.locator('[data-sidebar-right-toggle]:visible').click();
  await right.waitFor({ state: 'detached' });
  await dockedSummary.waitFor();
  const summaryAgent = agentGroup.getByRole('button', { name: /Inspect workbench fixture/ });
  const chevron = agentHeading.locator('svg');
  await agentHeading.waitFor();
  await page.mouse.move(100, 100);
  assert.equal(await chevron.evaluate(element => getComputedStyle(element).opacity), '0');
  await agentHeading.hover();
  assert.equal(await chevron.evaluate(element => getComputedStyle(element).opacity), '1');
  assert.equal(await summaryAgent.isVisible(), false);
  await agentHeading.click();
  await summaryAgent.getByText('Active', { exact: true }).waitFor();
  const agentIcon = await summaryAgent.locator('.wb-agent-icon').evaluate(element => [element.textContent.trim(), getComputedStyle(element).color]);
  await summaryButton.click();
  await assertSummaryClosed('the dock is closed before subagent completion');
  const goalBar = page.locator('[data-goal-bar]');
  const pausedGoal = goalBar.getByText('Paused Goal', { exact: true });
  const paused = await setSubagentFixture('pause-goal');
  assert.deepEqual({ parent: paused.parent, child: paused.child }, { parent: 'idle', child: 'running' });
  await goalBar.getByText('Keep the Workbench fixture goal unfinished', { exact: true }).waitFor();
  await pausedGoal.waitFor();
  // Use the Workbench menu to isolate the bell/tail priority from unread producers.
  const bellUnread = bell.locator('.wb-status-unread');
  const betaUnread = beta.getByRole('img', { name: 'Unread', exact: true });
  await bellUnread.waitFor({ state: 'detached' });
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await page.mouse.move(900, 200);
  await bellUnread.waitFor();
  await spinner.waitFor();
  assert.equal(await betaUnread.count(), 0, 'the running ring wins the primary row slot, not the bell');
  assertSameColumn(await spinner.boundingBox(), betaClock, 'child-driven running ring and idle clock');
  await assertGoalYieldsToActions(beta, 'paused', spinner, ordinaryActions, 'project-running');
  await saveFolderScreenshot(beta, 'goal-project-paused-running');
  await bell.click();
  await activitySpinner.waitFor();
  await activityBeta.locator('[data-wb-activity-unread]').waitFor();
  assert.ok(await bellUnread.isVisible(), 'opening Activity alone does not read the running session');
  assertSameColumn(await activitySpinner.boundingBox(), await tailSlot(activityBeta, 'primary').boundingBox(),
    'the child-driven ring occupies the Activity primary slot');
  await activityBeta.hover();
  await assertGoalLayout(activityBeta, 'paused', activitySpinner);
  await saveFolderScreenshot(activityBeta, 'goal-activity-paused-running');
  await bell.click();
  await spinner.waitFor();
  const settled = await setSubagentFixture('done');
  assert.deepEqual({ parent: settled.parent, child: settled.child }, { parent: 'idle', child: 'idle' });
  await spinner.waitFor({ state: 'detached' });
  assert.ok(await pausedGoal.isVisible(), 'child completion leaves the goal paused and unfinished');
  assert.ok(await bellUnread.isVisible(), 'child completion does not clear manual unread');
  await betaUnread.waitFor();
  await assertGoalLayout(beta, 'paused', betaUnread);
  await openSummarySession(alpha, 'Workbench alpha', 'workbench-test-alpha');
  await setSubagentFixture('complete-goal');
  await pausedGoal.waitFor({ state: 'detached' });
  await assertGoalLayout(beta, 'complete', betaUnread);
  assert.ok(await bellUnread.isVisible(), 'completing Goal does not acknowledge the existing manual unread');
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await page.mouse.move(900, 200);
  await bellUnread.waitFor({ state: 'detached' });
  await betaUnread.waitFor({ state: 'detached' });
  await goalMark(beta, 'complete').waitFor({ state: 'detached' });
  await setSubagentFixture('clear-goal');
  await goalBar.waitFor({ state: 'detached' });
  await beta.locator(goalSelector).waitFor({ state: 'detached' });
  await assertSummaryClosed('subagent completion must not reopen a closed dock');

  // Independently exercise automatic completion unread, with no Mark as unread action.
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  await setSubagentFixture('pause-goal');
  await pausedGoal.waitFor();
  await openSummarySession(alpha, 'Workbench alpha', 'workbench-test-alpha');
  await pausedGoal.waitFor({ state: 'detached' });
  await bellUnread.waitFor({ state: 'detached' });
  const summaryGoalTurn = { sessionId: 'workbench-test-beta', reply: 'Background Goal fixture reply' };
  await unreadTurn({ ...summaryGoalTurn, action: 'start' });
  await spinner.waitFor();
  assert.equal(await bellUnread.count(), 0, 'background work has not finished yet');
  await unreadTurn({ ...summaryGoalTurn, action: 'finish', completeGoal: true });
  await spinner.waitFor({ state: 'detached' });
  await bellUnread.waitFor();
  await betaUnread.waitFor();
  await assertGoalLayout(beta, 'complete', betaUnread);
  assert.ok(await bellUnread.isVisible(), 'the background Goal update does not read the completed turn');
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  await summaryScroll.getByText(summaryGoalTurn.reply, { exact: true }).waitFor();
  await reachPhysicalBottom(summaryScroll);
  await page.mouse.move(900, 200);
  await bellUnread.waitFor({ state: 'detached' });
  await betaUnread.waitFor({ state: 'detached' });
  await goalMark(beta, 'complete').waitFor({ state: 'detached' });
  await setSubagentFixture('clear-goal');
  await beta.locator(goalSelector).waitFor({ state: 'detached' });
  await summaryButton.click();
  await dockedSummary.waitFor();
  await summaryAgent.getByText('Done', { exact: true }).waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'summary-subagents-expanded.png') });
  await agentHeading.click();
  await summaryAgent.waitFor({ state: 'hidden' });
  await agentHeading.press('Space');
  await resizeSummaryWindow(1180);
  await assertSummaryClosed('a narrow conversation does not open the overlay for a finished subagent');
  await summaryButton.click();
  await overlaySummary.waitFor();
  await summaryAgent.click();
  await assertSummaryClosed('entering the subagent record dismisses the temporary overlay');
  const agents = right.locator('.wb-agent-list');
  assert.equal(await tree.locator('[data-row-key="session:workbench-child-record"]').count(), 0,
    'child records belong in the parent panel and stay out of ordinary session rows');
  await right.locator('.wb-agent-conversation').getByText('Inspect the sample directory', { exact: true }).waitFor();
  await right.locator('.wb-agent-detail header').getByText('Fixture model · high').waitFor();
  await right.locator('.wb-agent-conversation strong').filter({ hasText: 'Directory checked' }).waitFor();
  await right.locator('.wb-agent-detail summary').click();
  await right.locator('.wb-agent-detail details[open] time').waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await right.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'subagent-record.png') });
  await right.getByRole('button', { name: 'Back', exact: true }).click();
  const agentListRow = agents.getByRole('button', { name: /Inspect workbench fixture/ });
  await agentListRow.waitFor();
  await agents.getByRole('heading', { name: 'Done · 1' }).waitFor();
  assert.deepEqual(await agentListRow.locator('.wb-agent-icon').evaluate(element => [element.textContent.trim(), getComputedStyle(element).color]), agentIcon);
  if (process.env.DSH_TEST_ARTIFACTS) await right.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'subagents.png') });
  await agentListRow.click();
  await right.locator('.wb-agent-detail').getByRole('heading', { name: 'Inspect workbench fixture' }).waitFor();
  await openSummarySession(alpha, 'Workbench alpha', 'workbench-test-alpha');
  await right.locator('.wb-agent-detail').waitFor({ state: 'hidden' });
  await closeRestoredRightRail();
  await resizeSummaryWindow(wideWidth);
  await dockedSummary.waitFor();
  await summary.getByRole('button', { name: await realpath(join(temp, 'workspace')), exact: true }).waitFor();
  assert.deepEqual(await summaryGroups(), ['directory', 'project-folders'], 'switching sessions clears the previous task, checkout and agents');
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  // The native rail preserves the session's selected resource when returning to it.
  await closeRestoredRightRail();
  await dockedSummary.waitFor();
  await projectHeading.waitFor();
  await summaryTask.waitFor();
  await summaryChanges.waitFor();
  assert.equal(await summaryTask.getAttribute('data-summary-task-status'), 'paused');
  await recordMessage('schedule-clock-fixture', 'target:new');
  await summaryScheduled.waitFor({ state: 'detached' });
  await recordMessage('schedule-clock-fixture', 'delete');
  await configureForge(null);
  await summaryChanges.waitFor({ state: 'detached' });
  await agentHeading.waitFor();
  if (await agentHeading.getAttribute('aria-expanded') === 'false') await agentHeading.click();
  await summaryAgent.click();
  await right.locator('.wb-agent-detail').getByRole('heading', { name: 'Inspect workbench fixture' }).waitFor();
  await waitForSummaryLayout();
  assert.equal(await overlaySummary.isVisible(), false, 'opening a subagent right-rail tab does not open a Summary overlay');
  await right.getByRole('button', { name: 'Back', exact: true }).click();
  await agentListRow.waitFor();
  await right.getByRole('button', { name: 'New tab', exact: true }).click();
  await guide.waitFor();
  assert.equal(await guide.getByRole('button', { name: 'Changes', exact: true }).isDisabled(), true);
  assert.equal(await guide.getByRole('button', { name: 'Files', exact: true }).isEnabled(), true);
  if (process.env.DSH_TEST_ARTIFACTS) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await right.locator('[data-workbench-guide] form').locator('input').click({ trial: true });
    await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'right-panel.png'), fullPage: true });
  }
  const omnibox = guide.getByRole('searchbox', { name: 'Search files or enter a URL' });
  await omnibox.fill('workbench-fixture');
  await omnibox.press('Enter');
  const found = guide.getByRole('button', { name: 'workbench-fixture.md' });
  await found.or(guide.getByText(/^Could not search|^No matching files/)).waitFor();
  assert.ok(await found.isVisible(), 'workspace file search must return the fixture');
  await found.click();
  const previewHeading = page.getByText('Workspace search and preview fixture', { exact: true });
  await previewHeading.waitFor();
  await right.getByRole('button', { name: 'New tab', exact: true }).click();
  await guide.waitFor();
  await right.getByRole('tab', { name: /workbench-fixture\.md/ }).click();
  await previewHeading.waitFor();
  const rightResizeHandle = page.locator('[data-side="rightbar"]');
  await page.evaluate(() => document.documentElement.style.setProperty('--dsh-workbench-zoom', '1.1'));
  const resizeY = 300;
  const dividerOnSeam = () => page.waitForFunction(y => {
    const panel = document.querySelector('[data-sidebar-right-panel="push"][data-sidebar-right-open]');
    const handle = document.querySelector('[data-side="rightbar"]');
    if (!panel || !handle) return false;
    const edge = panel.getBoundingClientRect().left;
    const box = handle.getBoundingClientRect();
    return Math.abs(edge - (box.left + box.width / 2)) < 1 && document.elementFromPoint(edge, y) === handle;
  }, resizeY, { timeout: 3000 });
  try {
    for (const delta of [64, -64]) {
      await dividerOnSeam();
      const before = await right.boundingBox();
      await page.mouse.move(before.x, resizeY);
      const indicator = await rightResizeHandle.evaluate(handle => {
        const style = getComputedStyle(handle, '::after');
        return { width: Number.parseFloat(style.width), color: style.backgroundColor };
      });
      assert.ok(Math.abs(indicator.width - 2) < 0.1, 'hover reveals the divider at the rounded zoom width');
      assert.notEqual(indicator.color, 'rgba(0, 0, 0, 0)', 'the divider highlight is visible with the host theme');
      await page.mouse.down();
      try {
        await page.mouse.move(before.x + delta, resizeY, { steps: 8 });
        await page.waitForFunction(({ start, direction }) => {
          const panel = document.querySelector('[data-sidebar-right-panel="push"][data-sidebar-right-open]');
          return (panel.getBoundingClientRect().left - start) * direction > 40;
        }, { start: before.x, direction: Math.sign(delta) });
      } finally {
        await page.mouse.up();
      }
      await previewHeading.waitFor();
    }
  } finally {
    await page.evaluate(() => document.documentElement.style.removeProperty('--dsh-workbench-zoom'));
  }
  await right.locator('[data-sidebar-right-mode="fullscreen"]:visible').click();
  await page.locator('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]').waitFor();
  await rightResizeHandle.waitFor({ state: 'hidden' });
  await right.locator('[data-sidebar-right-mode="push"]:visible').click();
  await dividerOnSeam();
  await right.locator('[data-sidebar-right-toggle]:visible').click();
  await rightResizeHandle.waitFor({ state: 'hidden' });
  await right.waitFor({ state: 'detached' });
  await dockedSummary.waitFor();
  console.log('PASS Summary defaults to the dock at 1020 CSS px without taking composer focus; overlay dismissals, breakpoint crossings, and child updates do not change the wide preference.');
  console.log('PASS native workspace preview opens from the guide; its divider highlights at 110% zoom, resizes in both directions, and disappears in fullscreen or closed mode.');
  const conversation = page.locator('[data-conversation-content]');
  const editor = page.locator('[data-composer-seat] [contenteditable="true"]');
  const openDraft = async (trigger, previousId) => {
    await trigger.click();
    const handle = await page.waitForFunction(previous => {
      const id = document.querySelector('[data-conversation-content]')?.getAttribute('data-conversation-session');
      return id && id !== previous ? id : null;
    }, previousId);
    const id = await handle.jsonValue();
    await dismissSignIn();
    await editor.waitFor();
    assert.equal(await tree.locator(`[data-row-key="session:${id}"]`).count(), 0);
    assert.equal(await tree.getByRole('textbox', { name: 'Session name' }).count(), 0);
    return id;
  };
  const childNewSession = child.getByRole('button', { name: 'New session', exact: true });
  await child.hover();
  const childDraft = await openDraft(childNewSession, await conversation.getAttribute('data-conversation-session'));
  await editor.fill('New child session');
  assert.equal(await ownRows(children(child)).count(), 1, 'typing leaves the draft out of the sidebar');
  await beta.getByRole('button', { name: 'Workbench beta', exact: true }).click();
  await child.hover();
  assert.equal(await openDraft(childNewSession, 'workbench-test-beta'), childDraft, 'reopening reuses the unsent draft');
  assert.equal(await editor.innerText(), 'New child session');
  assert.equal(await summary.isVisible(), false, 'the blank composer has no Summary');
  await editor.focus();
  await recordMessage(childDraft, 'New child session');
  const createdRow = children(child).locator(`[data-row-key="session:${childDraft}"]`);
  const createdChat = createdRow.getByRole('button', { name: 'New child session', exact: true });
  await createdChat.waitFor();
  await dockedSummary.waitFor();
  await assertComposerFocus('the first message starts the conversation without Summary taking focus');
  assert.equal(await ownRows(children(child)).first().getAttribute('data-row-key'), 'session:' + childDraft);
  await createdChat.click({ button: 'right' });
  const rowMenu = page.getByRole('menu', { name: 'Session menu', exact: true });
  await rowMenu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const rename = page.getByRole('dialog', { name: 'Rename session', exact: true });
  const title = rename.getByRole('textbox', { name: 'Session name' });
  assert.equal(await title.inputValue(), 'New child session');
  assert.equal(await title.evaluate(input => document.activeElement === input && input.selectionStart === 0 &&
    input.selectionEnd === input.value.length), true);
  await title.fill('Discarded name');
  await title.press('Escape');
  await rename.waitFor({ state: 'detached' });
  assert.equal(await createdChat.count(), 1);
  await createdRow.hover();
  await createdRow.getByRole('button', { name: 'Session menu', exact: true }).click();
  await rowMenu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await title.fill(' ');
  const saveTitle = rename.getByRole('button', { name: 'Save', exact: true });
  assert.equal(await saveTitle.isDisabled(), true);
  await title.fill('Renamed child session');
  await saveTitle.click();
  await rename.waitFor({ state: 'detached' });
  const renamedChat = createdRow.getByRole('button', { name: 'Renamed child session', exact: true });
  await renamedChat.click({ button: 'right' });
  await rowMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await picker.waitFor();
  await picker.getByRole('textbox', { name: 'Directory path' }).fill(join(temp, 'workspace'));
  await picker.getByRole('button', { name: 'Use this directory' }).click();
  await picker.waitFor({ state: 'detached' });
  await renamedChat.click({ button: 'right' });
  await rowMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await picker.waitFor();
  assert.match(await picker.getByRole('textbox', { name: 'Directory path' }).inputValue(), /[\\/]workspace$/);
  await picker.getByRole('button', { name: 'Cancel' }).click();
  const recentsProjectPath = join(temp, 'recents-project');
  await mkdir(recentsProjectPath);
  const addProject = recents.getByRole('button', { name: 'Add project', exact: true });
  const openCreate = async () => {
    await recents.hover();
    await addProject.click();
    assert.equal(await projectName.inputValue(), '');
    assert.equal(await createProject.locator('.wb-folder-row').count(), 0);
  };
  await recentsLabel.click();
  assert.equal(await recentsLabel.getAttribute('aria-expanded'), 'false');
  await openCreate();
  await projectName.fill('Discard project');
  await addRoot(recentsProjectPath);
  const behindDialog = await recentsLabel.boundingBox();
  await page.mouse.click(behindDialog.x + 15, behindDialog.y + 8);
  await createProject.waitFor({ state: 'detached' });
  assert.equal(await addProject.evaluate(button => document.activeElement === button), true);
  assert.equal(await recentsLabel.getAttribute('aria-expanded'), 'false');
  assert.equal(await tree.getByText('Discard project', { exact: true }).count(), 0);
  for (const cancel of [() => page.keyboard.press('Escape'),
    () => createProject.getByRole('button', { name: 'Close', exact: true }).click(),
    () => createProject.getByRole('button', { name: 'Cancel', exact: true }).click()]) {
    await openCreate();
    await projectName.fill('Discard project');
    await cancel();
    await createProject.waitFor({ state: 'detached' });
  }
  const engineeringRow = engineering.locator('[data-wb-kind="section"]');
  await engineeringRow.click({ button: 'right' });
  await page.getByRole('menu', { name: 'Section menu' }).getByRole('menuitem', { name: 'Add project' }).click();
  await createProject.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openCreate();
  await projectName.fill('Recents fixture');
  const addFolder = createProject.getByRole('button', { name: 'Add', exact: true });
  await addFolder.click();
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await picker.waitFor({ state: 'detached' });
  assert.equal(await projectName.inputValue(), 'Recents fixture');
  await addRoot(recentsProjectPath);
  const extraSource = join(temp, 'extra-source');
  await mkdir(extraSource);
  await createProject.getByRole('button', { name: 'Add folder', exact: true }).click();
  await picker.getByRole('textbox').fill(join(temp, 'missing-source'));
  await picker.getByRole('button', { name: 'Use this directory' }).click();
  await picker.getByRole('alert').waitFor();
  await chooseFolder(extraSource);
  const sourceRows = createProject.locator('.wb-folder-row');
  const primaryBadge = createProject.getByRole('button', { name: /^Primary: / });
  const makePrimary = createProject.getByRole('button', { name: /^Make primary: / });
  const firstSource = sourceRows.filter({ hasText: 'recents-project' });
  const secondSource = sourceRows.filter({ hasText: 'extra-source' });
  const actionOpacity = () => makePrimary.evaluate(button => getComputedStyle(button).opacity);
  await projectName.click();
  assert.equal(await primaryBadge.innerText(), 'Primary');
  assert.equal(await firstSource.getByRole('button', { name: /^Primary: / }).count(), 1);
  assert.equal(await actionOpacity(), '0');
  await secondSource.hover();
  assert.equal(await actionOpacity(), '1');
  if (process.env.DSH_TEST_ARTIFACTS) {
    await createProject.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'create-project-primary.png') });
  }
  await makePrimary.click();
  assert.equal(await sourceRows.first().locator('span').textContent(), 'recents-project');
  assert.equal(await secondSource.getByRole('button', { name: /^Primary: / }).count(), 1);
  await secondSource.getByRole('button', { name: /^Remove folder/ }).click();
  assert.equal(await firstSource.getByRole('button', { name: /^Primary: / }).count(), 1);
  const addAnother = createProject.getByRole('button', { name: 'Add folder', exact: true });
  await addAnother.click();
  await chooseFolder(extraSource);
  await projectName.click();
  await page.keyboard.press('Tab'); // Remove the primary folder.
  await page.keyboard.press('Tab'); // Make the second folder primary.
  assert.equal(await actionOpacity(), '1');
  assert.equal(await makePrimary.evaluate(button => document.activeElement === button), true);
  await page.keyboard.press('Enter');
  assert.equal(await secondSource.getByRole('button', { name: /^Primary: / }).evaluate(button => document.activeElement === button), true);
  await createButton.click();
  await createProject.waitFor({ state: 'detached' });
  const recentsProject = recents.locator('..').getByRole('button', { name: 'Recents fixture', exact: true });
  await recentsProject.waitFor();
  const newProjectRow = recentsProject.locator('..');
  await newProjectRow.hover();
  await newProjectRow.getByRole('button', { name: 'Add subproject' }).click();
  await createProject.getByRole('button', { name: 'Add', exact: true }).click();
  assert.equal(await picker.getByRole('textbox', { name: 'Directory path' }).inputValue(), await realpath(extraSource),
    'the next folder chooser starts from the project root actually registered with the host');
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await createProject.getByRole('button', { name: 'Cancel', exact: true }).click();
  await recentsProject.click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await projectEditor.getByText('extra-source', { exact: true }).waitFor();
  await projectEditor.getByRole('button', { name: 'Cancel', exact: true }).click();
  console.log('PASS modal project creation, clean dismissal from all four controls, nested picker, and multiple source folders.');

  await child.hover();
  const topDraft = await openDraft(childNewSession, childDraft);
  await renamedChat.click();
  await recentsLabel.click();
  assert.equal(await recentsLabel.getAttribute('aria-expanded'), 'false');
  await recents.hover();
  assert.equal(await recents.getByRole('button', { name: 'New session', exact: true }).isEnabled(), true);
  await recentsLabel.click();
  assert.equal(await rowMenu.count(), 0);
  // Seed real persisted Goal history and background completion unread before the existing restart.
  const coldControlUnread = alpha.getByRole('img', { name: 'Unread', exact: true });
  await bellUnread.waitFor({ state: 'detached' });
  await setSubagentFixture('pause-goal');
  const coldGoalTurn = { sessionId: 'workbench-test-beta', reply: 'Background reply before cold Host restart' };
  await unreadTurn({ ...coldGoalTurn, action: 'start' });
  await spinner.waitFor();
  await unreadTurn({ ...coldGoalTurn, action: 'finish' });
  await spinner.waitFor({ state: 'detached' });
  await bellUnread.waitFor();
  await betaUnread.waitFor();
  await assertGoalLayout(beta, 'paused', betaUnread);
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await page.mouse.move(900, 200);
  await coldControlUnread.waitFor();

  await host.stop();
  host = undefined;
  host = await startHost(port);
  await page.goto(host.url);
  await tree.waitFor();
  await dismissSignIn();
  // Keep Beta unopened to exercise cold projection against persisted unread without warming its live Chat.
  await coldControlUnread.waitFor();
  await alpha.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read', exact: true }).click();
  await coldControlUnread.waitFor({ state: 'detached' });
  await bellUnread.waitFor();
  await betaUnread.waitFor();
  await assertGoalLayout(beta, 'paused', betaUnread);
  // The restarted probe must recover a paused Goal from disk and complete it without opening Beta.
  await setSubagentFixture('complete-goal');
  await assertGoalLayout(beta, 'complete', betaUnread);
  assert.ok(await bellUnread.isVisible(), 'completing the persisted Goal leaves cold unread intact');
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read', exact: true }).click();
  await page.mouse.move(900, 200);
  await bellUnread.waitFor({ state: 'detached' });
  await betaUnread.waitFor({ state: 'detached' });
  await goalMark(beta, 'complete').waitFor({ state: 'detached' });
  await setSubagentFixture('clear-goal');
  await beta.locator(goalSelector).waitFor({ state: 'detached' });
  console.log('PASS cold restart restores ordinary unread plus a paused Goal beside background unread, without opening Beta.');
  await recentsProject.waitFor();
  await searchSessions.click();
  await query.fill('Renamed child session');
  await searchDialog.getByRole('button', { name: /Renamed child session/ }).waitFor();
  await query.fill('No session matches 9d64c3');
  await searchDialog.getByText('No matching sessions.', { exact: true }).waitFor();
  await query.press('Escape');
  await searchDialog.waitFor({ state: 'detached' });
  assert.equal(await tree.locator(`[data-row-key="session:${topDraft}"]`).count(), 0);
  await renamedChat.click({ button: 'right' });
  await rowMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await picker.waitFor();
  assert.match(await picker.getByRole('textbox', { name: 'Directory path' }).inputValue(), /[\\/]workspace$/);
  await picker.getByRole('button', { name: 'Cancel' }).click();
  console.log('PASS draft-only new session UI, first-message titles, modal rename from both menus, and restart persistence for the title and working directory.');
  console.log('PASS Recents ignores the old custom title, has only creation actions, and retains new projects across restart.');
  await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
  await page.waitForFunction(() => !!document.querySelector('[data-sidebar-collapsed="true"]'));
  assert.ok(await page.locator('[data-workbench-rail]').isVisible());
  await accountMenu.click({ trial: true });
  await toggleView.click();
  await page.getByRole('button', { name: 'Search sessions' }).waitFor();
  await page.getByRole('button', { name: 'Use workbench project list' }).click();

  const rail = page.locator('[data-workbench-rail]');
  const homeButton = rail.getByRole('button', { name: 'Conversation', exact: true });
  const sidebar = page.locator('[data-slot="sidebar"]');
  const globalPanel = page.locator('[data-global-panel]');
  const checkToolPage = async (navigationWidth = 0) => {
    await tree.waitFor({ state: 'hidden' });
    await sidebar.locator('[data-slot="sidebar.session.action"]').waitFor({ state: 'hidden' });
    await globalPanel.waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-side="sidebar"]:visible').count(), 0);
    await page.waitForFunction(width => {
      const panel = document.querySelector('[data-global-panel]');
      return panel && Math.abs(panel.getBoundingClientRect().left -
        panel.closest('[data-slot="root"] > div').getBoundingClientRect().left - width) < 2;
    }, navigationWidth);
    assert.ok(await rail.isVisible());
    await accountMenu.click({ trial: true });
  };
  assert.equal(await rail.getByRole('button', { name: 'New session', exact: true }).count(), 0);
  assert.equal(await rail.locator('.dsh-workbench-divider').count(), 0);
  await rail.getByRole('button', { name: 'Plugins', exact: true }).click();
  const pluginsNavigation = page.locator('[data-workbench-plugins-navigation]');
  await pluginsNavigation.waitFor();
  await checkToolPage(296);
  const readManagementChrome = (navigation, body, heading) => navigation.evaluate((element, selectors) => {
    const main = document.querySelector(selectors.body);
    const title = main.querySelector(selectors.heading);
    const headingStyle = getComputedStyle(title);
    return [getComputedStyle(element).backgroundColor, getComputedStyle(main).backgroundColor,
      headingStyle.fontSize, headingStyle.lineHeight, headingStyle.fontWeight];
  }, { body, heading });
  const expectedManagementChrome = ['rgb(32, 33, 34)', 'rgb(24, 25, 26)', '21px', '27.3px', '550'];
  const basicList = page.locator('[data-plugin-group="basic"] > ul');
  await basicList.waitFor();
  assert.deepEqual(await readManagementChrome(pluginsNavigation, '[data-plugin-panel]', '[data-plugin-header-part="title"]'), expectedManagementChrome);
  assert.equal(await basicList.evaluate(list => getComputedStyle(list).gridTemplateColumns.split(' ').length), 2);
  const basicPlugins = pluginsNavigation.locator('[data-workbench-plugin-group="basic"]');
  await basicPlugins.click();
  await pluginsNavigation.locator('[data-workbench-plugin-group="basic"][aria-current="true"]').waitFor();
  const visiblePluginGroups = page.locator('[data-plugin-group]:visible');
  assert.deepEqual(await visiblePluginGroups.evaluateAll(groups => groups.map(group => group.getAttribute('data-plugin-group'))), ['basic']);
  for (const group of ['extensions', 'bundles']) {
    await pluginsNavigation.locator(`[data-workbench-plugin-group="${group}"]`).click();
    await page.locator(`[data-plugin-group="${group}"]:visible`).waitFor();
    assert.deepEqual(await visiblePluginGroups.evaluateAll(groups => groups.map(item => item.getAttribute('data-plugin-group'))), [group]);
  }
  await pluginsNavigation.locator('[data-workbench-plugin-group="overview"]').click();
  const pluginSearch = page.locator('[data-workbench-plugin-search] input');
  await pluginSearch.waitFor();
  await pluginSearch.fill('shell');
  await page.getByRole('button', { name: 'View Shell', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'View Subagent', exact: true }).count(), 0);
  await pluginSearch.clear();
  await page.locator('[data-plugin-header-part="title"]').waitFor();
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'plugins-page.png') });
  await homeButton.click();
  await tree.waitFor({ state: 'visible' });

  await rail.getByRole('button', { name: 'Scheduled', exact: true }).click();
  await checkToolPage(296);
  const schedule = page.getByTestId('task-manager-page');
  const scheduledNavigation = page.locator('[data-workbench-scheduled-navigation]');
  await scheduledNavigation.waitFor();
  await schedule.getByRole('heading', { name: 'Scheduled', exact: true }).waitFor();
  await schedule.getByRole('button', { name: 'Active', exact: true }).waitFor();
  await schedule.getByRole('searchbox', { name: 'Search scheduled tasks' }).waitFor();
  assert.deepEqual(await readManagementChrome(scheduledNavigation, '[data-testid="task-manager-page"]', 'h1'), expectedManagementChrome);
  const pausedTasks = scheduledNavigation.locator('[data-workbench-scheduled-paused]');
  assert.equal(await pausedTasks.evaluate(element => element.open), false);
  const catalog = schedule.getByRole('list', { name: 'Task catalog' });
  const fixtureNames = ['Workbench layout fixture one', 'Workbench layout fixture two'];
  for (const name of fixtureNames) {
    await scheduledNavigation.locator('[data-workbench-scheduled-new]').click();
    const form = schedule.getByRole('complementary', { name: 'Create manually' });
    await form.getByLabel('Automation task name').fill(name);
    await form.getByLabel('Automation task instruction').fill('Isolated layout fixture. No run is requested.');
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await catalog.getByRole('button', { name, exact: true }).waitFor();
    await schedule.getByRole('button', { name: 'Close details' }).click();
  }
  const firstTask = catalog.getByRole('button', { name: fixtureNames[0], exact: true });
  const subsequentTask = catalog.getByRole('button', { name: fixtureNames[1], exact: true });
  assert.equal((await firstTask.boundingBox()).height, 49);
  assert.equal(Math.abs((await subsequentTask.boundingBox()).y - (await firstTask.boundingBox()).y), 49);
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'scheduled-page.png') });
  const activeTask = scheduledNavigation.locator('[data-workbench-scheduled-group="active"] [data-workbench-scheduled-task]').filter({ hasText: fixtureNames[0] });
  const taskActions = scheduledNavigation.getByRole('button', { name: 'Task actions · ' + fixtureNames[0], exact: true });
  const taskMenu = page.getByRole('menu', { name: 'Scheduled task menu · ' + fixtureNames[0], exact: true });
  await page.mouse.move(1100, 180);
  assert.equal(await taskActions.evaluate(button => getComputedStyle(button).opacity), '0');
  await activeTask.hover();
  assert.equal(await taskActions.evaluate(button => getComputedStyle(button).opacity), '1');
  await taskActions.click();
  await taskMenu.waitFor();
  const menuBounds = await taskMenu.boundingBox();
  const triggerBounds = await taskActions.boundingBox();
  assert.ok(Math.abs(menuBounds.x + menuBounds.width - triggerBounds.x - triggerBounds.width) <= 1);
  const menuStates = () => taskMenu.getByRole('menuitem').evaluateAll(items => items.map(item => [item.textContent, item.disabled]));
  const activeMenu = [['Pause', false], ['Run now', false], ['Edit', false], ['Share', true], ['Delete', false]];
  assert.deepEqual(await menuStates(), activeMenu);
  assert.match(await taskMenu.getByRole('menuitem', { name: 'Share', exact: true }).getAttribute('title'), /unavailable in this host/);
  if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'scheduled-task-menu.png') });
  await page.keyboard.press('Escape');
  assert.equal(await taskActions.evaluate(button => button === document.activeElement), true);
  await activeTask.click({ button: 'right' });
  assert.deepEqual(await menuStates(), activeMenu);
  await page.keyboard.press('Escape');
  assert.equal(await activeTask.evaluate(button => button === document.activeElement), true);
  await activeTask.press('Shift+F10');
  await taskMenu.getByRole('menuitem', { name: 'Pause', exact: true }).click();
  await activeTask.waitFor({ state: 'detached' });
  await pausedTasks.locator('summary').click();
  const pausedTask = pausedTasks.locator('[data-workbench-scheduled-task]').filter({ hasText: fixtureNames[0] });
  await pausedTask.click({ button: 'right' });
  assert.deepEqual(await menuStates(), [['Resume', false], ...activeMenu.slice(1)]);
  await taskMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await schedule.getByRole('complementary', { name: 'Task details' }).waitFor();
  await schedule.getByRole('button', { name: 'Resume', exact: true }).waitFor();
  assert.equal(await pausedTask.getAttribute('aria-current'), 'true');
  await pausedTask.click({ button: 'right' });
  await taskMenu.getByRole('menuitem', { name: 'Resume', exact: true }).click();
  await activeTask.waitFor();
  await schedule.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await activeTask.click({ button: 'right' });
  const deleteEntry = taskMenu.getByRole('menuitem', { name: 'Delete', exact: true });
  assert.equal(await deleteEntry.getAttribute('data-danger'), 'true');
  await deleteEntry.click();
  const deleteDialog = page.getByRole('dialog', { name: 'Delete scheduled task · ' + fixtureNames[0], exact: true });
  await deleteDialog.getByText('This cannot be undone.').waitFor();
  await deleteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await deleteDialog.waitFor({ state: 'detached' });
  await activeTask.waitFor();
  assert.equal(await activeTask.evaluate(button => button === document.activeElement), true);
  await activeTask.click({ button: 'right' });
  await deleteEntry.click();
  await deleteDialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await activeTask.waitFor({ state: 'detached' });
  await firstTask.waitFor({ state: 'detached' });
  await subsequentTask.waitFor();
  await homeButton.click();
  await tree.waitFor({ state: 'visible' });
  await children(child).locator('[data-row-key="session:workbench-test-beta"]').waitFor();
  console.log('PASS native Plugins navigation, Scheduled row spacing, two menu triggers, native edit, pause/resume and confirmed delete, and return to the same Home session.');
  const morePanels = rail.getByRole('button', { name: 'More panels', exact: true });
  await morePanels.click();
  await rail.getByRole('button', { name: 'Servers', exact: true }).click();
  const serversPanel = page.locator('[data-workbench-servers]');
  await serversPanel.waitFor({ state: 'visible' });
  await serversPanel.getByRole('button', { name: 'Add Server', exact: true }).click();
  assert.equal(await serversPanel.locator('#wb-ssh-target').count(), 1);
  assert.equal(await serversPanel.locator('#wb-ssh-port').count(), 1);
  assert.equal(await serversPanel.locator('button[type="submit"]').isDisabled(), true);
  await homeButton.click();
  await tree.waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-sidebar-scrollport] > nav:visible').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Toggle project sidebar' }).count(), 0);
  const probeShortcut = rail.locator('[data-workbench-panel="workbench-probe"]');
  const probePin = rail.getByRole('button', { name: 'Pin to activity bar · Workbench probe' });
  const popupProbe = rail.getByRole('button', { name: 'Workbench probe', exact: true }).and(rail.locator('.wb-panel-popup button'));
  assert.equal(await probeShortcut.count(), 0);
  await morePanels.click();
  assert.equal(await probePin.getAttribute('aria-pressed'), 'false');
  await popupProbe.click();
  await page.locator('[data-workbench-probe]').waitFor({ state: 'visible' });
  await checkToolPage();
  await homeButton.click();
  await morePanels.click();
  await probePin.click();
  assert.equal(await probePin.getAttribute('aria-pressed'), 'true');
  await tree.waitFor({ state: 'visible' });
  const divider = rail.getByRole('separator');
  assert.ok((await morePanels.boundingBox()).y < (await divider.boundingBox()).y);
  assert.ok((await probeShortcut.boundingBox()).y > (await divider.boundingBox()).y);
  await saveFolderScreenshot(page.locator('body'), 'pinned-panel-menu');
  await page.keyboard.press('Escape');
  assert.equal(await morePanels.evaluate(button => button === document.activeElement), true);
  await probeShortcut.click();
  await page.locator('[data-workbench-probe]').waitFor({ state: 'visible' });
  await checkToolPage();
  await page.locator('[data-workbench-rail]').getByRole('button', { name: /Conversation|对话/, exact: true }).click();
  if (await page.locator('[data-sidebar-collapsed="true"]').count()) {
    await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
  }
  await beta.click();
  await page.setViewportSize({ width: 700, height: 900 });
  await rail.waitFor({ state: 'hidden' });
  const closedDrawer = page.locator('[data-sidebar-drawer][data-sidebar-collapsed]');
  const openDrawer = () => closedDrawer.locator('[data-sidebar-opener]').click();
  await openDrawer();
  const nativeNav = page.locator('[data-sidebar-drawer]:not([data-sidebar-collapsed]) [data-sidebar-scrollport] > nav');
  await nativeNav.getByRole('button', { name: 'Plugins', exact: true }).click();
  await globalPanel.waitFor({ state: 'visible' });
  await openDrawer();
  const homeFallback = page.locator('[data-workbench-home-fallback]');
  await homeFallback.waitFor({ state: 'visible' });
  await tree.waitFor({ state: 'hidden' });
  await sidebar.locator('[data-slot="sidebar.session.action"]').waitFor({ state: 'hidden' });
  await homeFallback.click();
  await globalPanel.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await closedDrawer.waitFor({ state: 'detached' });
  await page.locator('[data-workbench-rail]').waitFor({ state: 'visible' });
  if (await page.locator('[data-sidebar-collapsed="true"]').count()) {
    await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
  }
  await tree.waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Session source' }).count(), 0);
  await page.locator('[data-workbench-panel="plugins"]').click();
  const enabled = page.getByRole('switch', { name: /^Enable (?:DSH Workbench|dsh-workbench)$/ });
  const beforeToggleNavigations = navigations;
  await enabled.click();
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-workbench'));
  assert.equal(await page.locator('[data-workbench-rail]').count(), 0);
  assert.equal(await page.locator('style[data-dsh-workbench-style]').count(), 0);
  await page.waitForFunction(() => [...document.querySelectorAll('[role="switch"]')].some(button => /^Enable (DSH Workbench|dsh-workbench)$/.test(button.getAttribute('aria-label') ?? '') && button.getAttribute('aria-checked') === 'false' && !button.disabled));
  const nativeWorkspaceList = page.locator('[data-slot="sidebar.workspaces"]');
  await nativeWorkspaceList.locator('[data-row-key="session:workbench-test-alpha"]').click();
  await assertNativeQuestionReply(page);
  await page.locator('[data-conversation-content] [data-width-handle]').first().waitFor({ state: 'attached' });
  assert.ok(await page.locator('[data-conversation-content] [data-width-handle]').first().evaluate(node => getComputedStyle(node).display !== 'none'), 'unloading restores native chat resize');
  await page.locator('[data-sidebar-scrollport] > nav').getByRole('button', { name: 'Plugins', exact: true }).click();
  await enabled.click();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="switch"]')].some(button => /^Enable (DSH Workbench|dsh-workbench)$/.test(button.getAttribute('aria-label') ?? '') && button.getAttribute('aria-checked') === 'true' && !button.disabled));
  await page.locator('html[data-dsh-workbench="true"]').waitFor();
  await page.locator('[data-workbench-rail]').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-workbench-rail]').count(), 1);
  assert.equal(navigations, beforeToggleNavigations, 'hot disable/re-enable must not reload the page');
  await page.locator('[data-workbench-panel="workbench-probe"]').click();
  await page.locator('[data-workbench-probe]').waitFor({ state: 'visible' });
  await page.locator('[data-workbench-rail]').getByRole('button', { name: /Conversation|对话/, exact: true }).click();
  if (await page.locator('[data-sidebar-collapsed="true"]').count()) {
    await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
  }
  await beta.click();
  console.log('PASS native plugin-manager UI hot disable/re-enable restores the native question reply and reinstates Workbench without duplicate rails, preserving external panels.');
  await recordMessage('session-deletion-fixture', '');
  const locationFile = join(temp, 'deletion-locations.json');
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await access(locationFile).then(() => true, () => false)) break;
    await new Promise(accept => setTimeout(accept, 100));
  }
  const locations = JSON.parse(await readFile(locationFile, 'utf8'));
  await summarySession('workbench-test-beta').waitFor();
  await dockedSummary.waitFor();
  await summaryButton.click();
  await assertSummaryClosed('explicitly close the wide dock before reload');
  // A complete catalog read discovers the fixture that has already released its live writer.
  await page.reload();
  await openSummarySession(beta, 'Workbench beta', 'workbench-test-beta');
  await assertSummaryClosed('the saved wide close preference survives reload');
  await probeShortcut.waitFor({ state: 'visible' });
  await morePanels.click();
  assert.equal(await probePin.getAttribute('aria-pressed'), 'true', 'pin survives reload');
  await probePin.click();
  assert.equal(await probePin.getAttribute('aria-pressed'), 'false');
  await probeShortcut.waitFor({ state: 'detached' });
  assert.equal(await homeButton.getAttribute('aria-current'), 'page', 'unpin does not navigate');
  await popupProbe.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await summaryButton.click();
  await dockedSummary.waitFor();
  console.log('PASS wide Summary close preference persists across sessions and a reload.');
  const cold = tree.locator('[data-row-key="session:workbench-delete-cold"]');
  const live = tree.locator('[data-row-key="session:workbench-delete-live"]');
  const ungrouped = tree.getByRole('button', { name: 'Ungrouped chats', exact: true });
  await ungrouped.waitFor();
  if (await ungrouped.getAttribute('aria-expanded') === 'false') await ungrouped.click();
  await live.waitFor();
  await cold.waitFor();
  const ungroupedRow = ungrouped.locator('..');
  const newUngrouped = ungroupedRow.getByRole('button', { name: 'New session', exact: true });
  await beta.click();
  await ungroupedRow.hover();
  const ungroupedDraft = await openDraft(newUngrouped, 'workbench-test-beta');
  await editor.fill('New ungrouped conversation');
  await beta.click();
  await ungrouped.click({ button: 'right' });
  const ungroupedMenu = page.getByRole('menu', { name: 'Ungrouped chats menu', exact: true });
  assert.equal(await openDraft(ungroupedMenu.getByRole('menuitem', { name: 'New session' }), 'workbench-test-beta'), ungroupedDraft);
  assert.equal(await editor.innerText(), 'New ungrouped conversation');
  await recordMessage(ungroupedDraft, 'New ungrouped conversation');
  const createdUngrouped = tree.locator(`[data-row-key="session:${ungroupedDraft}"]`);
  await createdUngrouped.waitFor();
  assert.equal(await createdUngrouped.locator('..').getAttribute('data-wb-project-children'), 'workbench:ungrouped');
  await ungroupedRow.hover();
  await ungroupedRow.getByRole('button', { name: 'Ungrouped chats menu' }).click();
  await ungroupedMenu.getByRole('menuitem', { name: 'Remove group' }).click();
  const groupRemoval = page.getByRole('dialog', { name: /Remove group · Ungrouped chats/ });
  await groupRemoval.getByText(/permanently deleted/).first().waitFor();
  await groupRemoval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await ungrouped.waitFor();
  await createdUngrouped.waitFor();
  await access(locations.cold);
  console.log('PASS ungrouped creation, draft reuse and safe cancellation of group removal.');
  await cold.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  const archivedCold = archive.locator('[data-row-key="archived:workbench-delete-cold"]');
  if (await archiveLabel.getAttribute('aria-expanded') === 'false') await archiveLabel.click();
  await archivedCold.waitFor();
  const confirmDelete = async (row, accept) => {
    await row.click({ button: 'right' });
    const asserted = new Promise(resolve => page.once('dialog', async dialog => {
      const message = dialog.message();
      if (accept) await dialog.accept(); else await dialog.dismiss();
      resolve(message);
    }));
    await page.getByRole('menuitem', { name: 'Permanently delete', exact: true }).click();
    assert.match(await asserted, /Permanently delete this session\?/);
  };
  await confirmDelete(archivedCold, false);
  await access(locations.cold);
  await confirmDelete(archivedCold, true);
  await archivedCold.waitFor({ state: 'detached' });
  await assert.rejects(access(dirname(locations.cold)), { code: 'ENOENT' });
  await confirmDelete(live, true);
  await live.waitFor({ state: 'detached' });
  assert.equal(await sidebarNotice.count(), 0, 'accepted deletion is silent');
  await access(locations.live);
  await page.reload();
  await dismissSignIn();
  await page.locator('[data-workbench-tree]').waitFor();
  await createdUngrouped.waitFor();
  assert.equal(await live.count(), 0, 'queued deletion remains hidden after browser refresh');
  await access(locations.live);
  const deletionPort = new URL(host.url).port;
  await host.stop();
  host = await startHost(deletionPort);
  await page.goto(host.url);
  await page.locator('[data-workbench-tree]').waitFor();
  await assert.rejects(access(dirname(locations.live)), { code: 'ENOENT' });
  assert.equal(await page.getByText('Delete fixture live', { exact: true }).count(), 0);
  assert.equal(await page.getByText('Delete fixture cold', { exact: true }).count(), 0);
  console.log('PASS cancel, archived session deletion, queued live-session deletion, catalog refresh and durable deletion after restart.');
  // A previous Workbench release could already have flattened this group.
  await page.evaluate(() => {
    const key = 'dsh-workbench:workspace-tree:v1';
    const state = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...state, ungroupedInRecents: true }));
  });
  await page.reload();
  await dismissSignIn();
  await createdUngrouped.waitFor();
  assert.equal(await ungrouped.count(), 0);
  await recentsLabel.click({ button: 'right' });
  const recentsMenu = page.getByRole('menu', { name: 'Section menu', exact: true });
  await recentsMenu.getByRole('menuitem', { name: 'Delete ungrouped sessions', exact: true }).click();
  assert.equal(await groupRemoval.locator('b').textContent(), '1',
    'ungrouped removal counts ordinary sessions and leaves child records with the parent');
  await groupRemoval.getByRole('button', { name: 'Remove group', exact: true }).click();
  await groupRemoval.waitFor({ state: 'detached' });
  await createdUngrouped.waitFor({ state: 'detached' });
  await ungrouped.waitFor({ state: 'detached' });
  await dismissSignIn();

  await renamedChat.click({ button: 'right' });
  await rowMenu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  const archivedChild = archive.locator(`[data-row-key="archived:${childDraft}"]`);
  await archivedChild.waitFor();
  const childLabel = child.getByRole('button', { name: 'child-project', exact: true });
  await childLabel.click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await projectEditor.getByRole('button', { name: 'Remove local project', exact: true }).click();
  const projectRemoval = page.getByRole('dialog', { name: /Remove project · child-project/ });
  await projectRemoval.getByText(/Includes archived sessions/).waitFor();
  assert.ok(Number(await projectRemoval.locator('b').textContent()) >= 1);
  if (process.env.DSH_TEST_ARTIFACTS) await projectRemoval.screenshot({
    path: join(process.env.DSH_TEST_ARTIFACTS, 'remove-project.png'),
  });
  await projectRemoval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await projectEditor.waitFor();
  await projectEditor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await childLabel.click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: 'Remove project', exact: true }).click();
  await projectRemoval.getByRole('button', { name: 'Remove project', exact: true }).click();
  await projectRemoval.waitFor({ state: 'detached' });
  await childLabel.waitFor({ state: 'detached' });
  assert.equal(await tree.locator(`[data-row-key="session:${childDraft}"]`).count(), 0);
  await access(join(temp, 'workspace', 'child-project'));
  await alpha.waitFor();

  await host.stop();
  host = await startHost(deletionPort);
  await page.goto(host.url);
  await alpha.waitFor();
  assert.equal(await tree.locator(`[data-row-key="archived:${childDraft}"]`).count(), 0);
  assert.equal(await tree.locator(`[data-row-key="archived:${ungroupedDraft}"]`).count(), 0);
  console.log('PASS project and ungrouped removal confirms scope, retains directories, and clears queued sessions after restart.');
  // Recents is a section, not a project: its New session entry must not inherit the active project.
  await dismissSignIn();
  await alpha.click();
  await page.waitForFunction(() => document.querySelector('[data-conversation-content]')?.getAttribute('data-conversation-session') === 'workbench-test-alpha');
  await recents.hover();
  const recentNew = recents.getByRole('button', { name: 'New session', exact: true });
  const workspaceChip = page.getByRole('button', { name: 'Choose workspace', exact: true });
  const addRecent = async text => {
    await alpha.click();
    await recents.hover();
    const id = await openDraft(recentNew, 'workbench-test-alpha');
    await workspaceChip.getByText('Default', { exact: true }).waitFor();
    assert.equal((await workspaceChip.innerText()).trim(), 'Default');
    await editor.fill(text);
    await recordMessage(id, text);
    const row = tree.locator(`[data-row-key="session:${id}"]`);
    await row.waitFor();
    return row;
  };
  const older = await addRecent('Prior Recents session');
  const pinnedRecent = await addRecent('Pinned Recents session');
  await pinnedRecent.hover();
  await pinnedRecent.getByRole('button', { name: 'Pin Chat', exact: true }).click();
  await pinnedRecent.getByRole('button', { name: 'Unpin Chat', exact: true }).waitFor();
  const mixedTitle = '【master/test/dev 分支代码同步】核对项目会话历史与标题渐隐';
  const recentsRow = await addRecent(mixedTitle);
  const flat = recentsRow.locator('..');
  assert.equal(await flat.getAttribute('data-wb-project-children'), 'workbench:ungrouped',
    'the Recents entry must open an ungrouped session');
  assert.deepEqual(await ownRows(flat).evaluateAll(rows => rows.slice(0, 3).map(row => row.getAttribute('data-row-key'))),
    await Promise.all([pinnedRecent, recentsRow, older].map(row => row.getAttribute('data-row-key'))),
    'new unpinned session leads the unpinned group, after pinned sessions');
  assert.equal(await recentsRow.getByRole('button', { name: 'Unpin Chat', exact: true }).count(), 0);
  const firstProject = flat.locator('..').locator(':scope > [data-wb-kind="project"]').first();
  const firstProjectLabel = firstProject.locator('.wb-tree-label');
  const projectIcon = await firstProjectLabel.locator('svg').boundingBox();
  const recentTitleBox = await titleBounds(recentsRow);
  assert.ok(Math.abs(recentTitleBox.x - projectIcon.x) <= 0.5, 'flat session title aligns with the sibling project icon');
  assert.ok(recentTitleBox.y < projectIcon.y, 'flat sessions precede the first sibling project');
  if (await firstProjectLabel.getAttribute('aria-expanded') === 'false') await firstProjectLabel.click();
  await firstProjectLabel.click();
  assert.equal(await firstProjectLabel.getAttribute('aria-expanded'), 'false');
  assert.ok(await recentsRow.isVisible(), 'collapsing the neighboring project keeps the Recents session visible');
  await firstProjectLabel.click();
  assert.equal(await children(project).locator(`[data-row-key="${await recentsRow.getAttribute('data-row-key')}"]`).count(), 0);
  console.log('PASS Recents uses Default, aligns with sibling projects above them, and promotes new unpinned sessions after pinned sessions.');

  // The host shortens first-message titles; rename explicitly for the overflow fixture.
  await recentsRow.click({ button: 'right' });
  await rowMenu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await title.fill(mixedTitle);
  await saveTitle.click();
  await rename.waitFor({ state: 'detached' });
  const recentLabel = recentsRow.getByRole('button', { name: mixedTitle, exact: true });
  const clip = recentLabel.locator('.wb-session-title');
  await clip.waitFor();
  const rightEdge = box => box.x + box.width;
  const titleRight = async () => rightEdge(await clip.boundingBox());
  const assertTitleMask = async (element, overflow) => {
    await element.locator(overflow ? 'xpath=self::*[@data-overflow]' : 'xpath=self::*[not(@data-overflow)]').waitFor();
    const style = await element.evaluate(el => {
      const { textOverflow, maskImage } = getComputedStyle(el);
      return [textOverflow, maskImage.startsWith('linear-gradient'), el.scrollWidth > el.clientWidth];
    });
    assert.deepEqual(style, ['clip', overflow, overflow]);
  };
  await page.mouse.move(900, 200);
  await assertTitleMask(clip, true);
  await assertTitleMask(older.locator('.wb-session-title'), false);
  assert.equal(await recentLabel.getAttribute('title'), mixedTitle);
  const rowBox = await recentsRow.boundingBox();
  assert.ok(Math.abs(await titleRight() - (rightEdge(rowBox) - 4)) <= 0.5, 'when idle the title extends to the row inset');
  await saveFolderScreenshot(flat, 'recents-session-title-idle');
  const recentMenu = recentsRow.getByRole('button', { name: 'Session menu', exact: true });
  const recentPin = recentsRow.getByRole('button', { name: 'Pin Chat', exact: true });
  const actionGeometry = async () => (await actionBoxes(recentsRow)).map(box => [box.x, box.width]);
  const originalGeometry = await actionGeometry();
  await recentsRow.hover();
  assert.equal(await recentMenu.evaluate(el => getComputedStyle(el).pointerEvents), 'auto');
  assert.ok(Math.abs(await titleRight() - ((await recentMenu.boundingBox()).x - 6)) <= 0.5, 'hovered title ends just before the menu');
  assert.deepEqual(await actionGeometry(), originalGeometry);
  await assertTitleMask(clip, true);
  await saveFolderScreenshot(flat, 'recents-session-title-hover');
  await recentMenu.click();
  await rowMenu.waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.move(900, 200);
  await recentLabel.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await recentLabel.evaluate(el => {
    const ring = getComputedStyle(el, '::after');
    return [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle, ring.outlineStyle, ring.insetInlineEnd, ring.pointerEvents];
  }), [true, 'none', 'solid', '-26px', 'none'], 'keyboard focus outline extends past the old title box');
  await page.keyboard.press('Tab');
  assert.ok(await recentMenu.evaluate(el => el === document.activeElement));
  assert.ok(Math.abs(await titleRight() - ((await recentMenu.boundingBox()).x - 6)) <= 0.5, 'keyboard focus uses the same title boundary');
  await recentMenu.blur();
  await recentsRow.hover();
  await recentPin.click();
  const recentUnpin = recentsRow.getByRole('button', { name: 'Unpin Chat', exact: true });
  await recentUnpin.waitFor();
  await recentUnpin.blur();
  await page.mouse.move(900, 200);
  assert.ok(Math.abs(await titleRight() - ((await recentUnpin.boundingBox()).x - 6)) <= 0.5, 'idle title ends before a persistent pin');
  await recentUnpin.click();
  await recentPin.waitFor();
  await recentPin.blur();
  await page.mouse.move(900, 200);
  await recordMessage('schedule-clock-fixture', 'create');
  await scheduledMark(alpha).waitFor();
  await recordMessage('schedule-clock-fixture', 'target:' + (await recentsRow.getAttribute('data-row-key')).slice('session:'.length));
  const recentClock = scheduledMark(recentsRow);
  await recentClock.waitFor();
  const clockGap = (await recentClock.boundingBox()).x - await titleRight();
  assert.ok(clockGap >= 0 && clockGap <= 12, 'idle title approaches but cannot overlap the scheduled mark');
  await saveFolderScreenshot(flat, 'recents-session-title-clock');
  await startSidebarDrag();
  await page.mouse.move(290, 200, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(900, 200);
  await assertTitleMask(clip, true);
  assert.ok((await clip.boundingBox()).width < recentTitleBox.width);
  assert.ok(Math.abs((await recentClock.boundingBox()).x - await titleRight() - clockGap) <= 0.5);
  assert.equal(await tree.evaluate(el => el.scrollWidth), await tree.evaluate(el => el.clientWidth));
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  await recentsRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await page.mouse.move(900, 200);
  const recentUnreadColors = await unreadColors(recentsRow);
  await recentsRow.hover();
  const narrowRecentActions = await actionBoxes(recentsRow);
  await page.mouse.move(900, 200);
  const recentGoalStage = async stage => setSubagentFixture(`${stage}:${(await recentsRow.getAttribute('data-row-key')).slice('session:'.length)}`);
  await recentGoalStage('start-goal');
  await recentGoalStage('block-goal');
  const recentUnread = recentsRow.getByRole('img', { name: 'Unread', exact: true });
  await assertGoalYieldsToActions(recentsRow, 'blocked', recentUnread, narrowRecentActions, 'recents-unread');
  await saveFolderScreenshot(recentsRow, 'goal-recents-blocked-unread-dark');
  await exercisePendingInteraction(recentsRow, mixedTitle, 'question', { unread: recentUnreadColors, surface: 'recents' });
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  await recentUnread.waitFor({ state: 'detached' });
  await recentClock.waitFor();
  await assertGoalLayout(recentsRow, 'blocked', recentClock);
  await exercisePendingInteraction(recentsRow, mixedTitle, 'plan-review', { goalPhase: 'blocked', surface: 'recents' });
  await alpha.getByRole('button', { name: 'Workbench alpha', exact: true }).click();
  await recentGoalStage('complete-goal');
  await assertGoalLayout(recentsRow, 'complete', recentUnread);
  await recentsRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read', exact: true }).click();
  await page.mouse.move(900, 200);
  await goalMark(recentsRow, 'complete').waitFor({ state: 'detached' });
  await recentGoalStage('clear-goal');
  await recentsRow.locator(goalSelector).waitFor({ state: 'detached' });
  await recentClock.waitFor();
  await assertTitleMask(clip, true);
  assert.equal(await tree.evaluate(el => el.scrollWidth), await tree.evaluate(el => el.clientWidth),
    'the plan-review cycle retains the narrow Recents layout without a horizontal scrollbar');
  await startSidebarDrag();
  await page.mouse.move(348, 200, { steps: 5 });
  await page.mouse.up();
  await recordMessage('schedule-clock-fixture', 'delete');
  await recentClock.waitFor({ state: 'detached' });
  console.log('PASS native plan review in narrow Recents and activity, including hover, keyboard and restored clock.');
  console.log('PASS long mixed-language titles fade to the first visible control, with short titles, fixed action hitboxes, keyboard and narrow sidebar intact.');
  if (process.env.DSH_TEST_ARTIFACTS) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'workbench.png'), fullPage: true });
    console.log(`Screenshot: ${join(process.env.DSH_TEST_ARTIFACTS, 'workbench.png')}`);
  }
  assert.deepEqual(errors, []);
  assert.doesNotMatch(host.log(), /failed to (?:load|apply)|ERR_MODULE_NOT_FOUND/i);
  console.log('PASS actual Chromium UI: brand, native session switching/new session, independent rail during sidebar collapse, third-party panel and narrow fallback (synthetic history, no model request).');
  await host.stop(); host = undefined;
  await command(['plugin', '--profile', 'web', 'remove', pkg.name]);
  const removed = await command(['--profile', 'web', '--dump-config']);
  assert.ok(!removed.includes('dsh-workbench:main'));
  assert.ok(removed.includes('dsh-workbench-probe:main'));
  host = await startHost();
  await page.goto(host.url);
  await page.locator('[data-slot="sidebar.workspaces"]').waitFor({ state: 'visible' });
  await dismissSignIn();
  assert.equal(await page.locator('html[data-dsh-workbench]').count(), 0);
  assert.equal(await page.locator('[data-workbench-rail]').count(), 0);
  await page.locator('[data-row-key="session:workbench-test-alpha"]').click();
  await page.waitForFunction(() => document.querySelector('[data-row-key="session:workbench-test-alpha"]')?.getAttribute('aria-selected') === 'true');
  await userImage.waitFor();
  assert.equal(await userImage.getAttribute('data-variant'), 'single');
  assert.ok((await userImage.boundingBox()).width > 64);
  await assertNativeQuestionReply(page);
  console.log('PASS removal/restart restores the native right-aligned question reply for the same stored answer.');
  if (process.env.DSH_TEST_ARTIFACTS) await userImage.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'user-image-native.png') });
  assert.deepEqual(errors, []);
  console.log('PASS removal/restart restores native sidebar and session navigation while preserving third-party plugin.');
  console.log(`DSH: ${runtimeVersion}; Browser: ${browser.version()}`);
  await browser.close();
  await host.stop();
  browser = host = page = undefined;
  const timelineOutput = await run(process.execPath, [join(directory, 'tests/conversation-events-host.mjs')], directory, {
    ...env, DSH_TEST_ARTIFACT: artifact, DSH_TEST_CLI: cli,
    DSH_TEST_ARTIFACTS: process.env.DSH_TEST_ARTIFACTS,
    DSH_TEST_BROWSER_EXECUTABLE: process.env.DSH_TEST_BROWSER_EXECUTABLE,
  });
  console.log(timelineOutput.trim());
  console.log((await run(process.execPath, [fileURLToPath(import.meta.url), '--summary-context-only'], directory, {
    ...env, DSH_TEST_ARTIFACT: artifact, DSH_TEST_CLI: cli,
    DSH_TEST_ARTIFACTS: process.env.DSH_TEST_ARTIFACTS ? resolve(process.env.DSH_TEST_ARTIFACTS, 'summary-context') : undefined,
    DSH_TEST_BROWSER_EXECUTABLE: process.env.DSH_TEST_BROWSER_EXECUTABLE,
  })).trim());
  console.log((await run(process.execPath, [fileURLToPath(import.meta.url), '--dispatched-chats-only'], directory, {
    ...env, DSH_TEST_ARTIFACT: artifact, DSH_TEST_CLI: cli,
    DSH_TEST_ARTIFACTS: process.env.DSH_TEST_ARTIFACTS ? resolve(process.env.DSH_TEST_ARTIFACTS, 'dispatched-chats') : undefined,
    DSH_TEST_BROWSER_EXECUTABLE: process.env.DSH_TEST_BROWSER_EXECUTABLE,
  })).trim());
  console.log((await run(process.execPath, [fileURLToPath(import.meta.url), '--unread-recovery-only'], directory, {
    ...env, DSH_TEST_ARTIFACT: artifact, DSH_TEST_CLI: cli,
    DSH_TEST_ARTIFACTS: process.env.DSH_TEST_ARTIFACTS ? resolve(process.env.DSH_TEST_ARTIFACTS, 'unread-recovery') : undefined,
    DSH_TEST_BROWSER_EXECUTABLE: process.env.DSH_TEST_BROWSER_EXECUTABLE,
  })).trim());
  console.log((await run(process.execPath, [fileURLToPath(import.meta.url), '--real-forge-large-diff'], directory, {
    ...env, DSH_TEST_ARTIFACT: artifact, DSH_TEST_CLI: cli,
    DSH_TEST_ARTIFACTS: process.env.DSH_TEST_ARTIFACTS,
    DSH_TEST_BROWSER_EXECUTABLE: process.env.DSH_TEST_BROWSER_EXECUTABLE,
  })).trim());
}
