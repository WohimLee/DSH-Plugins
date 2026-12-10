import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// Serialized into the test-only probe. The fixture appends to real Session logs
// and publishes native lifecycle events without admitting a model request.
export async function dispatchedChatsFixture(ctx, config, request, randomUUID) {
  const { sourceId, action } = request;
  const targets = ['a', 'b', 'failed'].map(suffix => ({
    id: 'workbench-dispatch-' + suffix,
    title: 'Dispatch fixture ' + suffix.toUpperCase(),
    messageId: 'workbench-dispatch-message-' + suffix,
  }));
  const user = (text, { id = randomUUID(), source = { kind: 'user' } } = {}) => ({
    id, role: 'user', content: [{ type: 'text', text }], source,
  });
  const appendUser = message => ['user/message', message, { surfaceOp: 'append' }];
  const relay = (target, index) => user('Relay task for ' + target.title, {
    id: target.messageId,
    source: { kind: 'session-bridge', form: 'relay', sessionId: sourceId,
      deliveryKey: String(index + 1).repeat(64), bodyHash: 'b'.repeat(64) },
  });
  const assistant = (turn, step, content) => ['assistant/message', {
    turn, step, usage: { inputTokens: 4, outputTokens: 2 }, stream: [],
    message: { id: randomUUID(), role: 'assistant', content, source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } },
  }, { surfaceOp: 'append' }];
  const text = value => [{ type: 'text', text: value }];
  const setRunning = (agent, running) => {
    if (running) Object.defineProperty(agent, 'status', { configurable: true, value: 'running' });
    else delete agent.status;
    ctx.emit('agent/status', { agent, status: agent.status });
  };
  const getAgent = async id => {
    const result = await ctx.sessionController.resolveAgent(id);
    if ('error' in result) throw new Error('Cannot resolve dispatch fixture session ' + id);
    return result.agent;
  };
  const create = async (sessionId, title) => {
    await ctx.sessionController.create({ cwd: config.path, sessionId });
    const agent = await getAgent(sessionId);
    await ctx.sessionController.rename({ sessionId, title });
    return agent;
  };
  const flush = agent => ctx.sessions.flush(agent.session);
  const start = (agent, turn, message, wakeup = false) => {
    setRunning(agent, true);
    agent.session.append([
      ['turn/start', { turn }],
      ...(wakeup ? [['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }]] : []),
      ['step/start', { turn, step: 1 }],
      appendUser(message),
    ]);
  };
  const finish = (agent, turn, step, reply, reason = { kind: 'completed' }) => {
    agent.session.append([
      ...(reply ? [assistant(turn, step, text(reply))] : []),
      ['step/end', { turn, step }],
      ['turn/end', { turn, reason }],
    ]);
    setRunning(agent, false);
  };
  if (action === 'source-start') {
    const source = await getAgent(sourceId);
    await ctx.sessionController.rename({ sessionId: sourceId, title: 'Dispatch fixture source' });
    start(source, 1, user('Dispatch two independent fixture tasks.'));
    await flush(source);
    return;
  }
  if (action === 'dispatch') {
    for (const [index, target] of targets.entries()) {
      const agent = await create(target.id, target.title);
      if (target !== targets[2]) {
        agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0,
          inserted: [relay(target, index)] });
        await flush(agent);
      }
    }
    const source = await getAgent(sourceId);
    const batches = [...targets.map(target => ({ target })), { target: targets[0], duplicate: true }];
    const calls = batches.map(({ target }, index) => ({
      type: 'tool-call', name: 'session_bridge_create', id: 'workbench-dispatch-call-' + index,
      arguments: JSON.stringify({ title: target.title, initialPrompt: 'Fixture task for ' + target.title }),
    }));
    source.session.append([
      assistant(1, 1, calls),
      ...calls.map(call => ['tool/call', {
        turn: 1, step: 1, callId: call.id, name: call.name, arguments: call.arguments,
      }]),
      ...batches.map(({ target, duplicate = false }, index) => {
        const isError = target === targets[2];
        const callId = calls[index].id;
        // Even a receipt-shaped result must be ignored when the runtime marks it as an error.
        const receipt = {
          sessionId: target.id, title: target.title, named: true, workspaceAttached: null, notice: null,
          handoff: {
            sessionId: target.id, messageId: target.messageId, accepted: true, duplicate,
            persistence: 'flushed', placement: duplicate ? 'previously-accepted' : 'wakeup', notice: null,
          },
        };
        return ['tool/result', {
          turn: 1, step: 1, message: {
            id: randomUUID(), role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, isError,
            content: text(JSON.stringify(receipt)),
          },
        }, { surfaceOp: 'append' }];
      }),
      ['step/end', { turn: 1, step: 1 }],
      ['step/start', { turn: 1, step: 2 }],
    ]);
    await flush(source);
    return;
  }
  if (action === 'targets-start') {
    for (const [index, target] of targets.slice(0, 2).entries()) {
      const agent = await getAgent(target.id);
      start(agent, 1, relay(target, index), true);
      await flush(agent);
    }
    return;
  }
  if (action === 'source-finish' || action === 'source-followup') {
    const source = await getAgent(sourceId);
    if (action === 'source-finish') finish(source, 1, 2, 'Both fixture tasks have been dispatched.');
    else {
      start(source, 2, user('Read a separate source turn.'));
      finish(source, 2, 1, 'This source turn has no dispatch.');
    }
    await flush(source);
    return;
  }
  if (action === 'target-a-followup') {
    const agent = await getAgent(targets[0].id);
    start(agent, 2, user('Start an unrelated target task.'));
    await flush(agent);
    return;
  }
  if (action === 'target-a-followup-finish') {
    const agent = await getAgent(targets[0].id);
    finish(agent, 2, 1, 'This is an unrelated target reply.');
    await flush(agent);
    return;
  }
  if (action === 'target-a-archive') {
    await ctx.workspaceController.archiveSession({ sessionId: targets[0].id });
    return;
  }
  if (action === 'target-a-finish' || action === 'target-b-fail') {
    const targetA = action === 'target-a-finish';
    const agent = await getAgent(targets[targetA ? 0 : 1].id);
    if (targetA) finish(agent, 1, 1, 'Fixture A finished. This is the completed answer for the original dispatched task. The card shows this answer without borrowing from a later turn in the same chat.');
    else finish(agent, 1, 1, undefined, { kind: 'error', error: { code: 'SERVER', message: 'Fixture B failed.' } });
    await flush(agent);
    return;
  }
  throw new Error('Unknown dispatch fixture action ' + action);
}

export async function checkDispatchedChats({ page, fixture, dismissSignIn }) {
  const ownContent = page.locator('[data-conversation-content]:visible');
  const recents = page.locator('[data-row-key="section:projects"]');
  const sourceIdBefore = await ownContent.getAttribute('data-conversation-session');
  await recents.hover();
  await recents.getByRole('button', { name: 'New session', exact: true }).click();
  await page.waitForFunction(previous => {
    const id = document.querySelector('[data-conversation-content]')?.getAttribute('data-conversation-session');
    return id && id !== previous;
  }, sourceIdBefore);
  await dismissSignIn();
  const sourceId = await ownContent.getAttribute('data-conversation-session');
  assert.ok(sourceId);
  const command = action => fixture({ sourceId, action });
  const source = page.locator(`[data-conversation-content][data-conversation-session="${sourceId}"]`);
  const sourceRow = page.locator(`[data-row-key="session:${sourceId}"]`);
  const cards = source.locator('[data-workbench-dispatched-chats]');
  const rows = cards.locator('[data-dispatched-session]');
  const card = suffix => rows.and(page.locator(`[data-dispatched-session="workbench-dispatch-${suffix}"]`));
  const status = (suffix, value) => card(suffix).and(page.locator(`[data-dispatch-status="${value}"]`)).waitFor({ timeout: 10000 });
  const returnToSource = async () => {
    await sourceRow.getByRole('button', { name: 'Dispatch fixture source', exact: true }).click();
    await source.waitFor();
  };
  const targetA = page.locator('[data-conversation-content][data-conversation-session="workbench-dispatch-a"]');
  const screenshot = async name => {
    if (!process.env.DSH_TEST_ARTIFACTS) return;
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, name + '.png') });
  };
  const checkRows = async (description) => {
    assert.equal(await cards.count(), 1, description);
    assert.deepEqual((await rows.evaluateAll(items => items.map(item => item.getAttribute('data-dispatched-session')))).sort(),
      ['workbench-dispatch-a', 'workbench-dispatch-b'], 'one row per target, excluding the failed creation and retry duplicate');
  };
  const checkStack = async row => {
    assert.ok(await row.evaluate(button => {
      const title = button.querySelector('.wb-dispatched-title').getBoundingClientRect();
      const status = button.querySelector('.wb-dispatched-status').getBoundingClientRect();
      const icon = button.querySelector('.wb-dispatched-icon').getBoundingClientRect();
      return icon.right < title.left && Math.abs(title.left - status.left) < 1 && status.top >= title.bottom;
    }), 'the conversation icon sits left of the stacked title and status');
  };

  await page.getByRole('button', { name: 'Choose workspace', exact: true }).getByText('Default', { exact: true }).waitFor();
  await command('source-start');
  await source.getByText('Dispatch two independent fixture tasks.', { exact: true }).waitFor();
  await sourceRow.waitFor();
  assert.equal(await sourceRow.locator('..').getAttribute('data-wb-project-children'), 'workbench:ungrouped');
  assert.equal(await cards.count(), 0, 'an open source turn without receipts has no cards');
  await command('dispatch');
  await screenshot('dispatch-first-tool-returns');
  await status('a', 'dispatched');
  await status('b', 'dispatched');
  await checkRows('running source turn shows a single group before targets start');
  await command('targets-start');
  await status('a', 'running');
  await status('b', 'running');
  assert.ok(await card('a').getByText('Dispatch fixture A', { exact: true }).isVisible());
  assert.ok(await card('b').getByText('Dispatch fixture B', { exact: true }).isVisible());
  await checkStack(card('a'));
  await card('a').getByText('Running', { exact: true }).waitFor();
  await screenshot('dispatch-running-dark');
  await card('a').click();
  await targetA.waitFor();
  await returnToSource();
  await status('a', 'running');
  await status('b', 'running');

  await command('source-finish');
  const reply = source.getByText('Both fixture tasks have been dispatched.', { exact: true });
  await reply.waitFor();
  await status('a', 'running');
  await status('b', 'running');
  await checkRows('finished source leaves a single group while targets run');
  const disclosure = source.locator('button[data-turn-process="1"]');
  await disclosure.waitFor();
  if (await disclosure.getAttribute('aria-expanded') === 'true') await disclosure.click();
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  assert.ok(await cards.isVisible(), 'the turn collapse leaves the cards visible');
  assert.ok((await reply.boundingBox()).y < (await cards.boundingBox()).y, 'finished cards sit below the corresponding answer');

  await command('target-a-finish');
  await status('a', 'completed');
  await status('b', 'running');
  await card('a').getByText(/^Fixture A finished\./).waitFor();
  await screenshot('dispatch-completed-and-running-dark');
  await command('target-b-fail');
  await status('b', 'failed');
  await command('target-a-followup');
  await status('a', 'completed');
  await card('a').getByText(/^Fixture A finished\./).waitFor();
  await screenshot('dispatch-completed-dark');

  await card('a').click();
  await targetA.getByText(/^Fixture A finished\./).waitFor();
  await targetA.getByText('Start an unrelated target task.', { exact: true }).waitFor();
  assert.equal(await targetA.locator('[data-workbench-dispatched-chats]').count(), 0);
  await command('target-a-followup-finish');
  await returnToSource();
  await card('b').click();
  await page.locator('[data-conversation-content][data-conversation-session="workbench-dispatch-b"]').waitFor();
  await returnToSource();
  await command('source-followup');
  await source.getByText('This source turn has no dispatch.', { exact: true }).waitFor();
  await checkRows('the later source turn does not create a second group');

  await page.reload();
  await dismissSignIn();
  await source.waitFor();
  await status('a', 'completed');
  await status('b', 'failed');
  await checkRows('one historical group survives navigation and browser reload');
  await card('a').getByText(/^Fixture A finished\./).waitFor();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 460, height: 900 });
  const drawer = page.locator('[data-sidebar-drawer]');
  await drawer.waitFor();
  if (await drawer.getAttribute('data-sidebar-collapsed') === null) {
    await drawer.locator('[data-sidebar-mask]').click({ position: { x: 435, y: 72 } });
  }
  await status('a', 'completed');
  await status('b', 'failed');
  // The drawer can be inert before its closing animation stops painting.
  await page.waitForFunction(() => {
    const mask = document.querySelector('[data-sidebar-drawer][data-sidebar-collapsed] > [data-sidebar-mask]');
    const panel = mask?.nextElementSibling;
    if (!panel || getComputedStyle(panel).visibility !== 'hidden' || getComputedStyle(mask).opacity !== '0') return false;
    const rows = [...document.querySelectorAll('[data-workbench-dispatched-chats] [data-dispatched-session]')];
    return rows.length === 2 && rows.every(row => {
      const { left, right, top, height } = row.getBoundingClientRect();
      const y = top + height / 2;
      return row.contains(document.elementFromPoint(left + 15, y))
        && row.contains(document.elementFromPoint(right - 15, y));
    });
  });
  await checkRows('the original group stays usable on a narrow screen');
  for (const [suffix, values] of [['a', ['Dispatch fixture A']], ['b', ['Dispatch fixture B', 'Failed']]]) {
    await checkStack(card(suffix));
    for (const value of values) {
      const text = card(suffix).getByText(value, { exact: true });
      assert.ok(await text.isVisible() && await text.evaluate(el => el.scrollWidth <= el.clientWidth),
        `${value} remains readable without truncation on a narrow screen`);
    }
  }
  const preview = card('a').getByText(/^Fixture A finished\./);
  assert.ok(await preview.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'),
    'the long completed preview truncates within the narrow card');
  assert.ok(await cards.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.x >= 0 && box.right <= window.innerWidth && el.scrollWidth <= el.clientWidth;
  }), 'cards stay within the narrow viewport');
  await screenshot('dispatch-completed-narrow-light');
  await command('target-a-archive');
  await status('a', 'unavailable');
  assert.ok(await card('a').isDisabled(), 'the archived target remains visible in history with navigation disabled');
  await screenshot('dispatch-archived-narrow-light');
  console.log('PASS dispatched chats: Recents source, receipt dedup/error filter, two targets running concurrently, persistent finish/failure, visible through collapse, correct navigation, unrelated target/source turns, reload, narrow light layout, and disabled archived target.');
}
