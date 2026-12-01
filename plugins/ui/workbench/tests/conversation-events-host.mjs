import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { stringify } from 'yaml';

// Synthetic stored events on a real isolated Web host. The supplied production
// archive is installed as-is and no task, goal driver, or inference is invoked.
const directory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(directory, '../../..');
const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
const artifact = await realpath(resolve(process.env.DSH_TEST_ARTIFACT
  ?? join(process.env.DSH_TEST_ARTIFACT_DIR ?? '', `${pkg.name}-${pkg.version}.tgz`)));
const cli = await realpath(resolve(process.env.DSH_TEST_CLI ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')));
const output = process.env.DSH_TEST_ARTIFACTS && resolve(process.env.DSH_TEST_ARTIFACTS);
const baseline = process.argv.includes('--baseline');
const parentId = 'wb-conversation-events';
const childId = 'wb-conversation-event-child';
const childName = 'Fixture review agent';
const childResult = 'CHILD_RESULT The fixture has been reviewed.';
const missingChildId = 'wb-conversation-missing-child';
const occurrence = '2026-12-01T07:00:00.000Z';
const singlePrompt = 'SCHEDULE_SINGLE Check the durable fixture.';
const batchFirst = ['SCHEDULE_BATCH_FIRST 对照历史任务指令以及真实换行。', 'Second line with "quoted text" and a backslash: \\',
  ...Array.from({ length: 5 }, (_, index) => `Fixture item ${index + 1} with ordinary descriptive text.`),
  '/synthetic/' + 'long-path-segment-'.repeat(16), 'SCHEDULE_BATCH_END'].join('\n');
const batchSecond = 'SCHEDULE_BATCH_SECOND Check that the second prompt stays second.';
const malformed = '[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: [BROKEN_FRAMING';
const goalObjective = 'GOAL_OBJECTIVE Verify the display with synthetic history';
const goalInstruction = 'GOAL_INTERNAL This instruction belongs to the model context';
const ordinaryGoalContext = 'GOAL_CONTEXT_ZERO Ordinary goal context from an older history.';
const normalPrompt = 'NATIVE_USER Verify ordinary user input remains a user message.';
const unrelated = 'UNRELATED_WEBHOOK Original body from a separate trigger source.';
const livePrompt = 'SCHEDULE_LIVE Newly received fixture delivery.';
const markerSchedule = '[SCHEDULE REMINDER]';
const markerBatch = '[SCHEDULE REMINDER BATCH]';

const text = value => ({ type: 'text', text: value });
const oneShot = (id, prompt) => [
  markerSchedule, 'This is a scheduled message from the user',
  `schedule_id_json: ${JSON.stringify(id)}`, `occurrence_at: ${occurrence}`,
  `reminder_prompt_json: ${JSON.stringify(prompt)}`,
].join('\n');
const recurring = reminders => [
  markerBatch, 'This is a scheduled message from the user',
  `reminders_json: ${JSON.stringify(reminders.map(([schedule_id, reminder_prompt]) => ({
    schedule_id, occurrence_at: occurrence, reminder_prompt,
  })))}`,
].join('\n');
const childOpening = (name, status) => `Background subagent ${name} ${status === 'completed'
  ? 'finished and will do no further work unless you send it more.' : 'failed before it finished.'}`;
const settlement = (id, name, status) => ({
  kind: 'subagent-settled', form: 'notice', summary: childOpening(name, status), stopReason: status, senderSessionId: id,
});
const events = [
  { turn: 1, source: { kind: 'user' }, content: [text(normalPrompt)], reply: 'REPLY_NORMAL' },
  { turn: 2, source: { kind: 'schedule' }, content: [text(oneShot('fixture-one', singlePrompt))], reply: 'REPLY_SINGLE' },
  { turn: 3, source: { kind: 'schedule' }, content: [text(recurring([['fixture-first', batchFirst], ['fixture-second', batchSecond]]))], reply: 'REPLY_BATCH' },
  { turn: 4, source: { kind: 'schedule' }, content: [text(malformed)], reply: 'REPLY_MALFORMED' },
  { turn: 5, source: { kind: 'goal', goalId: 'wb-goal-fixture', revision: 1, round: 1 },
    content: [text(`<goal_round>\nObjective: ${JSON.stringify(goalObjective)}\nRound: 1/256\n\n${goalInstruction}\n</goal_round>`)], reply: 'REPLY_GOAL' },
  { turn: 6, source: settlement(childId, childName, 'completed'),
    content: [text(childOpening(childName, 'completed')), text('Its closing message:'), text(childResult)], reply: 'REPLY_CHILD' },
  { turn: 7, source: settlement(missingChildId, 'Missing fixture reviewer', 'error'),
    content: [text(childOpening('Missing fixture reviewer', 'error')), text('It left no closing message.')], reply: 'REPLY_CHILD_FAILURE' },
  { turn: 8, source: { kind: 'goal', goalId: 'wb-goal-fixture', revision: 2, round: 0 },
    content: [text(ordinaryGoalContext)], reply: 'REPLY_GOAL_CONTEXT_ZERO' },
  { turn: 9, source: { kind: 'webhook', provider: 'github' }, content: [text(unrelated)], reply: 'REPLY_UNRELATED' },
];
const live = { turn: 10, source: { kind: 'schedule' }, content: [text(oneShot('fixture-live', livePrompt))], reply: 'REPLY_LIVE' };

const temp = await mkdtemp(join(tmpdir(), 'dsh-workbench-events-'));
const home = join(temp, 'home');
const commandFile = join(temp, 'activity');
const evidence = { artifact, sha256: createHash('sha256').update(await readFile(artifact)).digest('hex'),
  baseline, cli, syntheticHistory: true, actualInference: false, checks: [], samples: [] };
await mkdir(home);
if (output) await mkdir(output, { recursive: true });
const env = {
  PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
  SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2', TMPDIR: process.env.TMPDIR ?? tmpdir(),
  SYSTEMROOT: process.env.SYSTEMROOT, CI: 'true', NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1',
};
const sanitize = value => String(value).replace(/([?&]token=)[^\s&"\\]+/g, '$1[redacted]');

async function run(command, args, cwd = temp) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-50000); });
  const timer = setTimeout(() => child.kill('SIGKILL'), 180000);
  try {
    const code = await new Promise((done, reject) => { child.on('error', reject); child.on('close', done); });
    if (code !== 0) throw new Error(`${command} exited ${code}\n${sanitize(log)}`);
    return log;
  } finally { clearTimeout(timer); }
}
const command = args => run(process.execPath, [cli, ...args]);

async function startHost() {
  const patch = join(temp, 'search.patch.yml');
  await writeFile(patch, "- id: session-query-sqlite\n  config:\n    path: ':memory:'\n    openAt: first-search\n");
  const child = spawn(process.execPath, [cli, 'web', '--patch', patch, '--port', '0', '--no-open'],
    { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  let exited = false;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-50000); });
  const closed = new Promise(done => child.on('close', () => { exited = true; done(); }));
  const stop = async () => {
    if (exited) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(timer);
  };
  try {
    const deadline = Date.now() + 60000;
    while (!exited && Date.now() < deadline) {
      const urls = [...log.matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g)].map(match => new URL(match[0]));
      const url = urls.find(value => value.search) ?? urls[0];
      if (url) {
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
          await response.body?.cancel();
          if (response.status < 500) return { url: url.href, stop, log: () => sanitize(log) };
        } catch {}
      }
      await delay(100);
    }
    throw new Error(`Isolated Web did not start\n${sanitize(log)}`);
  } catch (error) { await stop(); throw error; }
}

async function packProbe(version) {
  const name = 'dsh-workbench-conversation-events-probe';
  const probe = join(temp, 'probe');
  const workspace = join(temp, 'workspace');
  await mkdir(join(probe, 'lib'), { recursive: true });
  await mkdir(workspace);
  await writeFile(join(probe, 'package.json'), JSON.stringify({
    name, version: '0.0.0', private: true, type: 'module', engines: { dsh: version }, main: './lib/index.js',
    exports: { '.': './lib/index.js', './package.json': './package.json' }, files: ['lib', 'cordis.patch.yml'],
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));
  await writeFile(join(probe, 'cordis.patch.yml'), stringify([
    { id: 'workspace-controller', config: { documentsDirectory: join(temp, 'documents') } },
    { insert: [{ id: `${name}:main`, name, config: { workspace, activity: commandFile, parentId, childId, childName } }] },
  ]));
  const install = async function(ctx, config) {
    const { workspace } = await ctx.workspaceController.create({ path: config.workspace });
    if (!ctx.agents.get(config.parentId)) await ctx.sessionController.create({
      workspaceId: workspace.workspaceId, sessionId: config.parentId,
    });
    await ctx.sessionController.rename({ sessionId: config.parentId, title: 'Workbench conversation events' });
    const { agent } = await ctx.sessionController.resolveAgent(config.parentId);
    const session = agent.session;
    const append = ({ turn, source, content, reply }) => {
      const message = { id: randomUUID(), role: 'user', content, source };
      if (source.kind !== 'user') session.append([
        ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [message] }],
        ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
      ]);
      session.append([
        ['turn/start', { turn }],
        ['step/start', { turn, step: 1 }],
        ['user/message', message, { surfaceOp: 'append' }],
        ['assistant/message', { turn, step: 1, stream: [], usage: { inputTokens: 8, outputTokens: 4 },
          message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: reply }],
            source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } } }, { surfaceOp: 'append' }],
        ['step/end', { turn, step: 1 }],
        ['turn/end', { turn, reason: { kind: 'completed' } }],
      ]);
    };
    if (session.ownEvents().length < 5) {
      const { agent: child } = await ctx.agents.create({
        sessionId: config.childId, meta: { parentSession: session.id, origin: 'subagent', cwd: config.workspace },
      });
      child.session.append([
        ['session/title', { title: config.childName, source: { kind: 'fallback' }, messageSeqs: [] }],
        ['subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'spawn', label: config.childName }],
        ['turn/start', { turn: 1 }],
        ['step/start', { turn: 1, step: 1 }],
        ['assistant/message', { turn: 1, step: 1, stream: [], usage: { inputTokens: 4, outputTokens: 2 },
          message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: childResult }],
            source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } } }, { surfaceOp: 'append' }],
        ['step/end', { turn: 1, step: 1 }],
        ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ]);
      await ctx.sessions.flush(child.session);
      session.append('subagent/catalog', { version: 1, childId: config.childId,
        childCreatedAt: Date.now(), mode: 'one-shot', label: config.childName });
      const now = Date.now();
      const goal = { id: 'wb-goal-fixture', revision: 1, objective: goalObjective, phase: 'active', maxGoalRounds: 256 };
      const change = { kind: 'goal/change', version: 1, createdAt: now, updatedAt: now };
      for (const event of events) {
        const admittedGoal = event.source.kind === 'goal' && event.source.round === 1;
        if (admittedGoal) session.append('goal/change', { ...change, operation: 'create', goal, roundsStarted: 0 });
        append(event);
        if (admittedGoal) session.append('goal/change', {
          ...change, operation: 'pause', goal: { ...goal, revision: 2, phase: 'paused' }, roundsStarted: 1,
        });
      }
      await ctx.sessions.flush(session);
    }
    let last;
    const onCommand = async () => {
      let request;
      try { request = JSON.parse(readFileSync(config.activity, 'utf8')); } catch { return; }
      if (!request.id || request.id === last) return;
      last = request.id;
      if (request.action === 'live') {
        append(live);
        await ctx.sessions.flush(session);
      } else {
        await ctx.pluginManager.setBundleEnabled('dsh-workbench', request.action === 'enable');
      }
      await writeFile(config.activity + '.result', request.id);
    };
    ctx.effect(() => {
      watchFile(config.activity, { interval: 100 }, onCommand);
      return () => unwatchFile(config.activity, onCommand);
    });
  };
  await writeFile(join(probe, 'lib/index.js'), `
import { randomUUID } from 'node:crypto';
import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import { writeFile } from 'node:fs/promises';
const events = ${JSON.stringify(events)};
const live = ${JSON.stringify(live)};
const childResult = ${JSON.stringify(childResult)};
const goalObjective = ${JSON.stringify(goalObjective)};
export const inject = ['workspaceController', 'sessionController', 'agents', 'sessions', 'pluginManager'];
export const apply = ${install.toString()};
`);
  await run('pnpm', ['--config.ignore-scripts=true', 'pack', '--pack-destination', temp], probe);
  return join(temp, `${name}-0.0.0.tgz`);
}

let host, browser, page;
const pageErrors = [];
const parentRow = () => page.locator(`[data-row-key="session:${parentId}"]`);
const conversation = () => page.locator('[data-conversation-content]').first();
const nativeTrigger = () => conversation().locator('[data-turn-trigger]');
const snapshot = async (locator, name) => {
  if (output) await locator.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' });
};

async function openSession() {
  await page.goto(host.url);
  const continueButton = page.getByRole('button', { name: /^(Continue|继续)$/ });
  await Promise.race([
    parentRow().waitFor({ timeout: 20000 }),
    continueButton.waitFor({ timeout: 20000 }).then(() => continueButton.click()),
  ]);
  const signIn = page.getByRole('dialog').filter({ hasText: 'Get started' });
  await signIn.waitFor({ timeout: 3000 }).catch(() => {});
  if (await signIn.isVisible()) await signIn.getByRole('button', { name: 'Close', exact: true }).click();
  await parentRow().click();
  await conversation().getByText('REPLY_UNRELATED', { exact: true }).waitFor();
}

async function checkNative(count) {
  await nativeTrigger().last().waitFor();
  assert.equal(await nativeTrigger().count(), count);
  const automation = nativeTrigger().filter({ hasText: 'Automation task' });
  assert.equal(await automation.count(), count - 5);
  assert.equal(await automation.first().getByText(singlePrompt, { exact: true }).isVisible(), false);
  await automation.first().getByRole('button').click();
  assert.match(await automation.first().innerText(), /reminder_prompt_json: "SCHEDULE_SINGLE/);
  await snapshot(automation.first(), 'native-automation-expanded');
  const goals = nativeTrigger().filter({ hasText: 'Continuing goal' });
  assert.equal(await goals.count(), 2);
  await goals.first().getByRole('button').click();
  assert.match(await goals.first().innerText(), /GOAL_INTERNAL/);
  await snapshot(goals.first(), 'native-goal-expanded');
  await goals.last().getByRole('button').click();
  assert.match(await goals.last().innerText(), new RegExp(ordinaryGoalContext));
  const child = nativeTrigger().filter({ hasText: 'Subagent run completed' });
  await child.getByRole('button').click();
  assert.match(await child.innerText(), /Its closing message:.*CHILD_RESULT/s);
  await snapshot(child, 'native-child-expanded');
  await nativeTrigger().filter({ hasText: 'Subagent run failed' }).waitFor();
  assert.equal(await conversation().locator('[data-message-bubble]').filter({ hasText: normalPrompt }).count(), 1);
  evidence.checks.push('native cards account for every durable trigger; raw payloads and ordinary user message remain readable');
}

const schedules = () => conversation().locator('[data-wb-scheduled-trigger]');
const scheduledFor = marker => schedules().filter({ hasText: marker });
const geometry = element => {
  const bounds = element.getBoundingClientRect();
  return { top: bounds.top, right: bounds.right, bottom: bounds.bottom, left: bounds.left, height: bounds.height,
    clientHeight: element.clientHeight, clientWidth: element.clientWidth, scrollHeight: element.scrollHeight,
    scrollWidth: element.scrollWidth, viewport: document.documentElement.clientWidth };
};
async function reveal(locator) {
  await locator.evaluate(element => element.scrollIntoView({ block: 'center' }));
  const handle = await locator.elementHandle();
  try {
    await page.waitForFunction(element => {
      const { left, top, height, width } = element.getBoundingClientRect();
      const y = top + height / 2;
      return [left + Math.min(width / 3, 8), left + width / 2].every(x => {
        const hit = document.elementFromPoint(x, y);
        return hit && element.contains(hit);
      });
    }, handle);
  } finally { await handle.dispose(); }
}

const palette = element => {
  const styles = getComputedStyle(element);
  return { fill: styles.backgroundColor, text: styles.color, borderColor: styles.borderTopColor,
    fontSize: styles.fontSize, lineHeight: styles.lineHeight };
};

async function checkCandidate() {
  const ordinary = conversation().locator('[data-message-bubble]').filter({ hasText: normalPrompt });
  const single = scheduledFor('SCHEDULE_SINGLE');
  const batch = scheduledFor('SCHEDULE_BATCH_FIRST');
  const goal = conversation().locator('[data-wb-goal-trigger]');
  const child = conversation().locator('[data-wb-subagent-trigger="completed"]');
  const failed = conversation().locator('[data-wb-subagent-trigger="error"]');
  const openChild = child.locator('[data-wb-subagent-open]');
  await single.waitFor({ timeout: 5000 });
  await batch.waitFor();
  assert.equal(await schedules().count(), 2, 'exactly one presentation per scheduled message');
  assert.equal(await ordinary.count(), 1, 'ordinary user remains a user message');
  assert.equal(await single.locator('[data-wb-scheduled-prompt]').textContent(), singlePrompt);
  assert.deepEqual(await batch.locator('[data-wb-scheduled-prompt]').allTextContents(), [batchFirst, batchSecond]);
  for (const trigger of [single, batch, goal, child, failed]) {
    assert.ok(Number.isFinite(Date.parse(await trigger.locator('time[datetime]').getAttribute('datetime'))));
  }

  assert.equal(await nativeTrigger().count(), 3, 'malformed schedule framing, ordinary goal context and unrelated notices retain their native cards');
  const malformedCard = nativeTrigger().filter({ hasText: 'Automation task' });
  await malformedCard.getByRole('button').click();
  assert.match(await malformedCard.innerText(), /BROKEN_FRAMING/);
  await malformedCard.getByRole('button').click();
  const unrelatedCard = nativeTrigger().filter({ hasText: 'GitHub event received' });
  await unrelatedCard.getByRole('button').click();
  assert.match(await unrelatedCard.innerText(), /UNRELATED_WEBHOOK/);
  await unrelatedCard.getByRole('button').click();
  const ordinaryGoal = nativeTrigger().filter({ hasText: 'Continuing goal' });
  await ordinaryGoal.getByRole('button').click();
  assert.match(await ordinaryGoal.innerText(), new RegExp(ordinaryGoalContext));
  await ordinaryGoal.getByRole('button').click();

  assert.equal(await goal.getAttribute('data-wb-goal-round'), '1');
  assert.doesNotMatch(await goal.innerText(), /GOAL_INTERNAL|GOAL_OBJECTIVE/);
  assert.equal(await goal.getByRole('button').count(), 0, 'the historical receipt is a line, current controls remain with the composer');
  const goalBar = page.locator('[data-goal-bar]');
  await goalBar.getByText(goalObjective).waitFor();
  await goalBar.getByRole('button', { name: 'Resume' }).waitFor();
  await snapshot(goal, 'workbench-goal-line');

  await openChild.waitFor();
  assert.match(await openChild.innerText(), new RegExp(childName));
  assert.match(await failed.innerText(), /Missing fixture reviewer.*failed/i);
  assert.equal(await failed.locator('[data-wb-subagent-open]').count(), 0, 'an unavailable child has no dead link');
  const result = child.locator('[data-wb-subagent-result]');
  assert.equal(await result.evaluate(element => element.open), false);
  await result.locator('summary').press('Enter');
  await result.getByText(childResult, { exact: true }).waitFor();
  assert.doesNotMatch(await result.innerText(), /Its closing message:/);
  await snapshot(child, 'workbench-subagent-result');
  await result.locator('summary').press('Enter');
  await openChild.press('Enter');
  const right = page.locator('[data-sidebar-right-open]');
  await right.getByText(childResult, { exact: true }).waitFor();
  await right.locator('[data-sidebar-right-toggle]:visible').click();
  await right.waitFor({ state: 'detached' });

  for (const [trigger, label] of [[single, 'REPLY_SINGLE'], [batch, 'REPLY_BATCH'], [goal, 'REPLY_GOAL'],
    [child, 'REPLY_CHILD'], [failed, 'REPLY_CHILD_FAILURE'], [ordinaryGoal, 'REPLY_GOAL_CONTEXT_ZERO']]) {
    const reply = await conversation().getByText(label, { exact: true }).elementHandle();
    assert.ok(await trigger.evaluate((element, node) =>
      Boolean(element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING), reply),
    `${label} still follows the event it answers`);
    await reply.dispose();
  }
  evidence.checks.push('single/batch prompts preserve recorded text and order; targeted fallback; current goal dock; linked child details, failed/missing child, and reply chronology');

  const body = batch.locator('.wb-scheduled-trigger-body');
  const expand = batch.locator('[data-wb-scheduled-expand]');
  const bubble = batch.locator('[data-message-bubble]');
  for (const width of [1440, 460]) {
    await page.setViewportSize({ width, height: 1180 });
    if (width === 460) {
      const drawer = page.locator('[data-sidebar-drawer]');
      if (await drawer.count() && await drawer.getAttribute('data-sidebar-collapsed') === null) {
        const mask = drawer.locator('[data-sidebar-mask]');
        if (await mask.isVisible()) {
          await mask.click({ position: { x: 435, y: 72 } });
          await drawer.and(page.locator('[data-sidebar-collapsed]')).waitFor();
        }
      }
      await page.waitForFunction(() => {
        const frame = document.querySelector('[data-sidebar-drawer]');
        if (!frame) return true;
        const mask = frame.querySelector(':scope > [data-sidebar-mask]');
        const side = mask?.nextElementSibling;
        return !side || getComputedStyle(side).visibility === 'hidden' && getComputedStyle(mask).opacity === '0';
      });
    }
    for (const theme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, theme === 'dark');
      await expand.waitFor();
      assert.equal(await expand.getAttribute('aria-expanded'), 'false');
      await reveal(body);
      const collapsed = await body.evaluate(geometry);
      const lineHeight = await body.evaluate(element => Number.parseFloat(getComputedStyle(element).lineHeight));
      assert.ok(Math.abs(collapsed.height - lineHeight * 2) < 1, 'collapsed preview is two actual text lines');
      assert.ok(collapsed.scrollHeight > collapsed.clientHeight + 1, 'collapsed prompt has hidden lines');
      if (width === 1440) assert.equal(await single.locator('[data-wb-scheduled-expand]').count(), 0, 'a one-line prompt offers no disclosure');
      const dialogId = await expand.getAttribute('aria-controls');
      assert.ok(dialogId);
      assert.equal(await body.getAttribute('id'), dialogId);
      await snapshot(batch, `workbench-schedule-${width}-${theme}-preview`);
      await page.keyboard.press('Tab');
      await expand.focus();
      const focus = await expand.evaluate(element => {
        const style = getComputedStyle(element);
        return element === document.activeElement && (style.outlineStyle !== 'none' || style.boxShadow !== 'none');
      });
      assert.ok(focus, 'focus is visible on keyboard disclosure');
      await page.keyboard.press('Enter');
      assert.equal(await expand.getAttribute('aria-expanded'), 'true');
      const expanded = await body.evaluate(geometry);
      const sample = await page.waitForFunction(element => {
        const bubble = element.querySelector('[data-message-bubble]');
        if (!bubble) return false;
        const row = element.getBoundingClientRect();
        const { top, right, bottom, left, height } = bubble.getBoundingClientRect();
        const viewport = document.documentElement.clientWidth;
        if (Math.abs(right - row.right) > 1 || left < -1 || right > viewport + 1) return false;
        return { top, right, bottom, left, height, viewport, rowRight: row.right };
      }, await batch.elementHandle(), { timeout: 3000 });
      const bounds = await sample.jsonValue();
      await sample.dispose();
      assert.ok(expanded.height > collapsed.height * 2 && expanded.scrollHeight <= expanded.clientHeight + 2, 'expanded long prompt fully readable');
      assert.ok(expanded.scrollWidth <= expanded.clientWidth + 1, 'expanded long path wraps');
      assert.ok(Math.abs(bounds.right - bounds.rowRight) <= 1 && bounds.left >= -1 && bounds.right <= bounds.viewport + 1, 'message stays right-aligned and within viewport');
      const nativePalette = await ordinary.evaluate(palette);
      const scheduledPalette = await bubble.evaluate(palette);
      assert.deepEqual(scheduledPalette, nativePalette, 'the schedule uses ordinary DSH bubble colors and typography');
      evidence.samples.push({ width, theme, collapsed, expanded, bounds, scheduledPalette });
      await reveal(body);
      await snapshot(batch, `workbench-schedule-${width}-${theme}-expanded`);
      await reveal(batch.locator('[data-wb-scheduled-prompt]').last());
      await page.keyboard.press('Enter');
      assert.equal(await expand.getAttribute('aria-expanded'), 'false');
      await expand.blur();
    }
  }
  evidence.checks.push('1440/460 px × light/dark: native bubble palette, right alignment, two-line disclosure, full text and keyboard focus');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await issue('live');
  await scheduledFor('SCHEDULE_LIVE').waitFor();
  await page.reload();
  await scheduledFor('SCHEDULE_LIVE').waitFor();
  assert.equal(await schedules().count(), 3, 'hot append and reload produce one new node');
  await issue('disable');
  await schedules().first().waitFor({ state: 'detached' });
  await checkNative(9);
  await issue('enable');
  await scheduledFor('SCHEDULE_LIVE').waitFor();
  assert.equal(await nativeTrigger().count(), 3, 'hot enable replaces only supported native cards');
  evidence.checks.push('live history and reload preserve presentation; hot disable restores native original payloads; enable reinstates custom rendering');
}

async function issue(action) {
  const id = randomUUID();
  await writeFile(commandFile, JSON.stringify({ id, action }));
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await readFile(commandFile + '.result', 'utf8').catch(() => '') === id) return;
    await delay(50);
  }
  assert.fail(`Probe did not complete ${action}`);
}

try {
  evidence.runtime = (await command(['--version'])).trim();
  const probe = await packProbe(evidence.runtime);
  await command(['plugin', '--profile', 'web', 'add', probe, artifact]);
  host = await startHost();
  browser = await chromium.launch({ headless: true,
    ...(process.env.DSH_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.DSH_TEST_BROWSER_EXECUTABLE } : { channel: 'chrome' }),
  });
  evidence.browser = browser.version();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'en-US', colorScheme: 'dark', deviceScaleFactor: 2 });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await openSession();
  if (baseline) await checkNative(8);
  else await checkCandidate();
  assert.deepEqual(pageErrors, []);
  assert.doesNotMatch(host.log(), /failed to (?:load|apply)|ERR_MODULE_NOT_FOUND/i);
  evidence.passed = true;
} catch (error) {
  evidence.failure = sanitize(error.stack ?? error);
  if (page && output) {
    await page.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => {});
    evidence.visibleText = await page.locator('body').innerText().catch(() => '');
  }
  throw error;
} finally {
  evidence.pageErrors = pageErrors;
  if (output) {
    if (host) await writeFile(join(output, 'workbench-conversation-events-host.log'), host.log());
    await writeFile(join(output, 'workbench-conversation-events.json'), JSON.stringify(evidence, null, 2) + '\n');
  }
  console.log(`WORKBENCH_CONVERSATION_EVENTS_EVIDENCE ${JSON.stringify(evidence)}`);
  await browser?.close();
  await host?.stop();
  await rm(temp, { recursive: true, force: true });
}
