import assert from 'node:assert/strict';

const customReference = '自定义参考 ' + 'receipt-path-'.repeat(18) + 'end';
const singleQuestion = 'Which account should be used for this recorded action?';
const replyHook = '[data-wb-question-reply]';
const nativeHook = '[data-question-reply]';
const replySeat = '[data-chat-flow-kind="question-reply"]';
const bubbleHook = '[data-message-bubble]';
const questionToolHook = '[data-tool="ask_user_question"]';
const foregroundQuestion = 'Which fixture regions should be included?';
const promptHook = '[data-wb-question-prompt]';
const answerHook = '[data-wb-question-answer]';

export async function assertNativeQuestionReply(page) {
  const native = page.locator(nativeHook).filter({ hasText: singleQuestion });
  await native.waitFor();
  assert.equal(await page.locator(`${replySeat} ${bubbleHook}, ${replyHook}`).count(), 0);
  assert.equal(await native.getByText('Work account', { exact: true }).count(), 1);
  assert.ok(await native.locator('dl').evaluate(node => {
    const row = node.closest('[data-question-reply]').getBoundingClientRect();
    // Native QuestionReplyBubble renders a description list inside its bubble.
    const bubble = node.parentElement;
    const box = bubble.getBoundingClientRect();
    return box.left > row.left + 8 && Math.abs(box.right - row.right) <= 1
      && getComputedStyle(bubble).backgroundColor !== 'rgba(0, 0, 0, 0)';
  }), 'the original native answer is in a filled right-aligned bubble');
}

export async function checkQuestionReplies({ page, recordMessage, setTheme, saveScreenshot }) {
  const content = page.locator('[data-conversation-content]');
  const replies = content.locator(replySeat).filter({ has: page.locator(bubbleHook) });
  const late = replies.filter({ hasText: singleQuestion });
  const native = content.locator(nativeHook).filter({ hasText: singleQuestion });
  const pending = page.locator('[data-question-key]');
  const tabs = page.locator('[data-conversation-tabs]');
  const trajectory = tabs.getByRole('tab', { name: 'Trajectory', exact: true });
  const chat = tabs.getByRole('tab', { name: 'Chat', exact: true });
  await recordMessage('question-reply-fixture', 'late');
  const previousReply = content.locator(`details${replyHook}`).filter({ hasText: singleQuestion });
  await late.or(previousReply).or(native).waitFor();
  if (await previousReply.isVisible()) {
    await saveScreenshot(previousReply, 'late-question-before');
    assert.fail('Workbench still uses a collapsed summary for a late answer.');
  }
  assert.equal(await late.count(), 1, 'the late answer has exactly one Chat bubble');
  assert.equal(await previousReply.count(), 0);
  assert.equal(await content.locator(nativeHook).count(), 0, 'no second native question bubble in Chat');
  assert.equal(await content.getByText(/answer_to_pending_question/).count(), 0, 'no generic reply JSON bubble in Chat');
  const bubble = late.locator(bubbleHook);
  const prompt = late.locator(promptHook).first();
  const answer = late.locator(answerHook).first();
  const copy = late.getByRole('button', { name: 'Copy question and answer', exact: true });
  const time = late.locator('time[datetime]');
  assert.equal(await prompt.isVisible(), true);
  assert.equal(await answer.isVisible(), true);
  assert.equal(await copy.isVisible(), true);
  assert.ok(Number.isFinite(Date.parse(await time.getAttribute('datetime'))));
  assert.deepEqual(await content.locator(`[data-message-bubble], ${replySeat}`).evaluateAll((rows, singleQuestion) => rows.flatMap(row => {
    if (row.textContent === 'Before the recorded question reply') return ['before'];
    if (row.matches('[data-chat-flow-kind="question-reply"]') && row.textContent.includes(singleQuestion)) return ['reply'];
    if (row.textContent === 'After the recorded question reply') return ['after'];
    return [];
  }), singleQuestion), ['before', 'reply', 'after'], 'the submitted record stays between surrounding messages');
  await copy.click();
  await page.waitForFunction(async question => {
    const text = await navigator.clipboard.readText();
    return text.includes(question) && text.includes('Work account') && !text.includes('Personal account');
  }, singleQuestion);
  // Emulate an ordinary HTTP origin where the async Clipboard API is unavailable.
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('Not the recorded answer');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });
  try {
    await copy.press('Enter');
    assert.equal(await copy.evaluate(node => node === document.activeElement), true, 'legacy copy preserves keyboard focus');
    await late.getByRole('status').getByText('Copied', { exact: true }).waitFor();
  } finally {
    await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
  }
  await page.waitForFunction(async question => (await navigator.clipboard.readText()).includes(question), singleQuestion);
  assert.equal((await prompt.textContent()).trim(), singleQuestion);
  assert.equal((await answer.textContent()).trim(), 'Work account');
  assert.deepEqual(await late.locator(promptHook).allTextContents(), [
    singleQuestion, 'Which reference should the running task keep after this reply?', 'Any additional notes?',
  ]);
  assert.deepEqual(await late.locator(answerHook).allTextContents(), ['Work account', customReference, 'No answer provided']);
  assert.equal(await late.getByText('Personal account', { exact: true }).count(), 0);
  const backgrounds = [];
  const normalBubble = content.locator('[data-message-bubble]').filter({ hasText: 'Before the recorded question reply' });
  for (const colorScheme of ['light', 'dark']) {
    await setTheme(colorScheme);
    const style = await bubble.evaluate((node, { replySeat, promptHook, answerHook }) => {
      const { backgroundColor, fontSize, lineHeight } = getComputedStyle(node);
      const prompt = node.querySelector(promptHook);
      const answer = node.querySelector(answerHook);
      const seat = node.closest(replySeat).getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return { backgroundColor, fontSize, lineHeight,
        rightInset: seat.right - bounds.right, leftInset: bounds.left - seat.left,
        promptColor: getComputedStyle(prompt).color, answerColor: getComputedStyle(answer).color,
        answerBelowPrompt: answer.getBoundingClientRect().top >= prompt.getBoundingClientRect().bottom };
    }, { replySeat, promptHook, answerHook });
    const nativeStyle = await normalBubble.evaluate(node => {
      const { backgroundColor, fontSize, lineHeight, color } = getComputedStyle(node);
      return { backgroundColor, fontSize, lineHeight, color };
    });
    assert.equal(style.backgroundColor, nativeStyle.backgroundColor, `${colorScheme}: native user bubble color`);
    assert.deepEqual([style.fontSize, style.lineHeight], [nativeStyle.fontSize, nativeStyle.lineHeight]);
    assert.notEqual(style.promptColor, style.answerColor, `${colorScheme}: prompt and answer have distinct emphasis`);
    assert.equal(style.answerColor, nativeStyle.color, `${colorScheme}: answer uses normal message ink`);
    assert.ok(style.leftInset > 20 && Math.abs(style.rightInset) <= 1, `${colorScheme}: bubble is right aligned`);
    assert.ok(style.answerBelowPrompt, `${colorScheme}: answer follows the prompt`);
    backgrounds.push(style.backgroundColor);
    await saveScreenshot(bubble, `late-question-${colorScheme}`);
  }
  assert.notEqual(backgrounds[0], backgrounds[1], 'the bubble follows the host theme');

  const lateTurn = await late.getAttribute('data-chat-turn');
  assert.ok(lateTurn);
  const originalLateTool = content.locator(`[data-chat-turn="${lateTurn}"] ${questionToolHook}`);
  const lateProcess = content.locator(`[data-chat-turn="${lateTurn}"][data-step-process]`).filter({ has: page.locator(questionToolHook) });
  if (await lateProcess.count() && !await originalLateTool.isVisible()) {
    await lateProcess.locator(':scope > div:first-child > button[aria-expanded="false"]').click();
  }
  await originalLateTool.waitFor();
  await originalLateTool.locator('button[aria-expanded="false"]').click();
  await originalLateTool.getByText(singleQuestion, { exact: true }).waitFor();
  assert.ok((await originalLateTool.textContent()).includes(customReference), 'the original tool reads the matching late answer');
  await originalLateTool.locator('button[aria-expanded="true"]').click();

  // Capture the resident DOM before the keyed Host request. The plugin must
  // move only the question, never replace/clone/remount the native composer.
  const residentBar = content.locator('[data-composer-card]');
  const residentEditor = residentBar.locator('[contenteditable="true"]');
  await residentBar.waitFor({ state: 'visible' });
  const draftBeforeQuestion = 'Unsent native draft — coexist fixture';
  await residentEditor.fill(draftBeforeQuestion);
  let residentNode = await residentBar.elementHandle();
  let editorNode = await residentEditor.elementHandle();
  await recordMessage('question-reply-fixture', 'foreground');
  const questionDock = content.locator('[data-workbench-question-dock]');
  await questionDock.waitFor({ state: 'visible' });
  await pending.getByRole('heading', { name: 'Which fixture regions should be included?' }).waitFor();
  assert.equal(await residentBar.count(), 1, 'exactly one original native composer exists');
  await residentBar.waitFor({ state: 'visible' });
  assert.equal(await residentBar.evaluate((node, original) => node === original, residentNode), true, 'question arrival retains resident bar DOM');
  assert.equal(await residentEditor.evaluate((node, original) => node === original, editorNode), true, 'question arrival retains draft editor DOM');
  assert.equal(await residentEditor.textContent(), draftBeforeQuestion, 'ordinary question does not consume or rewrite the native draft');
  const modelSeat = residentBar.locator('[data-slot="conversation.input.model"]');
  await modelSeat.waitFor({ state: 'visible' });
  assert.ok(await modelSeat.getByRole('button').count() > 0, 'original native model control remains rendered');
  const modelButton = modelSeat.getByRole('button').first();
  assert.equal(await modelButton.isEnabled(), true, 'ordinary question leaves native model control enabled');
  await modelButton.click();
  await page.keyboard.press('Escape');
  assert.equal(await residentEditor.textContent(), draftBeforeQuestion, 'opening and closing native model menu does not consume the message draft');
  const dockBox = await questionDock.boundingBox(), barBox = await residentBar.boundingBox();
  assert.ok(dockBox && barBox && dockBox.y + dockBox.height <= barBox.y + 0.5, 'ordinary card occupies allocated flow above, not over, the original bar');
  const overlayFallback = content.locator('[data-chain-overlay-fallback="conversation.composer"]');
  assert.equal(await overlayFallback.evaluate(node => node.style.display), 'contents', 'renderer itself exposes its natural fallback; no hidden-composer CSS override');
  await saveScreenshot(content, 'question-coexist-keyed-card-native-draft-model');
  assert.equal(await replies.count(), 1, 'the pending question adds no bubble before submission');
  const north = pending.getByRole('checkbox', { name: 'North region', exact: true });
  await north.click();
  // Closing a keyed card hides it, never answers/cancels the request. The
  // original tool row must reopen that same native question draft.
  await pending.getByRole('button', { name: 'Close the panel — reopen it from the tool call', exact: true }).click();
  await questionDock.waitFor({ state: 'hidden' });
  assert.equal(await residentEditor.textContent(), draftBeforeQuestion);
  const waitingTool = content.locator('[data-tool="ask_user_question"][data-state="running"]');
  await waitingTool.waitFor({ state: 'visible' });
  await waitingTool.getByRole('button', { name: 'Answer', exact: true }).click();
  await questionDock.waitFor({ state: 'visible' });
  assert.equal(await north.isChecked(), true, 'tool-row reopen restores the native per-question selection');
  assert.equal(await residentBar.evaluate((node, original) => node === original, residentNode), true, 'close/reopen does not remount native composer');

  // Session navigation remounts its scoped question presentation, but both
  // independent drafts must restore from their original owners on return.
  await page.locator('[data-row-key="session:workbench-test-beta"]').getByRole('button').first().click();
  await page.locator('[data-conversation-session="workbench-test-beta"]').waitFor();
  await page.locator('[data-row-key="session:workbench-test-alpha"]').getByRole('button').first().click();
  await page.locator('[data-conversation-session="workbench-test-alpha"]').waitFor();
  await questionDock.waitFor({ state: 'visible' });
  assert.equal(await north.isChecked(), true, 'question selection survives switching sessions');
  assert.equal(await residentEditor.textContent(), draftBeforeQuestion, 'native message draft survives switching sessions independently');
  // The resident content occurrence intentionally keeps the editor node across
  // session switches in this host; capture the post-navigation identities too.
  await residentNode.dispose();
  await editorNode.dispose();

  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 460, height: originalViewport.height });
  const narrowDrawer = page.locator('[data-sidebar-drawer]');
  if (await narrowDrawer.count() && await narrowDrawer.getAttribute('data-sidebar-collapsed') !== 'true') {
    await narrowDrawer.locator('[data-sidebar-mask]').click({ position: { x: 435, y: 72 } });
  }
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    await residentBar.waitFor({ state: 'visible' });
    const questionRect = await questionDock.boundingBox(), nativeRect = await residentBar.boundingBox();
    assert.ok(questionRect && nativeRect && questionRect.y + questionRect.height <= nativeRect.y + 0.5, `${theme}: narrow keyed card does not cover native composer`);
    assert.equal(await north.isChecked(), true);
    await saveScreenshot(content, `question-coexist-${theme}-narrow`);
  }
  await page.setViewportSize(originalViewport);
  await residentBar.waitFor({ state: 'visible' });
  residentNode = await residentBar.elementHandle();
  editorNode = await residentEditor.elementHandle();
  await pending.getByRole('checkbox', { name: 'West region', exact: true }).click();
  await north.press('ArrowRight');
  await pending.getByRole('heading', { name: 'Which exact reference should be preserved?' }).waitFor();
  await pending.locator('textarea').fill(customReference);
  await pending.getByRole('button', { name: 'Submit', exact: true }).click();
  await pending.waitFor({ state: 'hidden' });
  assert.equal(await residentBar.evaluate((node, original) => node === original, residentNode), true, 'answer completion retains the same native bar');
  assert.equal(await residentEditor.evaluate((node, original) => node === original, editorNode), true, 'answer completion retains the same draft editor');
  assert.equal(await residentEditor.textContent(), draftBeforeQuestion, 'answer submission does not submit the ordinary message draft');
  await residentEditor.fill('');
  await residentNode.dispose();
  await editorNode.dispose();
  const batch = replies.filter({ hasText: foregroundQuestion });
  const foregroundSummary = content.locator(`details${replyHook}`).filter({ hasText: foregroundQuestion });
  await batch.or(foregroundSummary).waitFor();
  if (await foregroundSummary.isVisible()) {
    await foregroundSummary.locator('summary').click();
    await saveScreenshot(foregroundSummary, 'foreground-reply-before');
    assert.fail('The foreground submission still requires expanding its Chat reply.');
  }
  assert.equal(await batch.count(), 1, 'one bubble for the foreground submission');
  assert.equal(await late.count(), 1, 'the foreground submission leaves the late bubble in place');
  assert.equal(await content.locator(nativeHook).count(), 0);
  const batchTurn = await batch.getAttribute('data-chat-turn');
  assert.ok(batchTurn, 'the answered tool is part of its host turn');
  const turnScope = `[data-chat-turn="${batchTurn}"]`;
  const completion = content.locator(`${turnScope}[data-chat-flow-kind="turn-process"]`)
    .getByRole('button', { name: /^Completed in / });
  const followingReply = content.getByText('The recorded answers were received.', { exact: true });
  await followingReply.waitFor();
  assert.ok(await batch.evaluate((node, turnScope) => {
    const after = [...document.querySelectorAll(`${turnScope}[data-chat-flow-kind="assistant-step"]`)]
      .find(row => row.textContent.includes('The recorded answers were received.'));
    return after && Boolean(node.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, turnScope), 'the foreground bubble precedes the assistant follow-up in the same turn');
  await completion.waitFor();
  if (await completion.getAttribute('aria-expanded') === 'true') await completion.click();
  await batch.locator(answerHook).last().waitFor();
  await saveScreenshot(batch, 'foreground-reply-after');
  if (await completion.getAttribute('aria-expanded') === 'false') await completion.click();
  const foregroundTool = content.locator(`${turnScope} ${questionToolHook}`);
  const foregroundProcess = content.locator(`${turnScope}[data-step-process]`).filter({ has: page.locator(questionToolHook) });
  if (await foregroundProcess.count() && !await foregroundTool.isVisible()) {
    await foregroundProcess.locator(':scope > div:first-child > button[aria-expanded="false"]').click();
  }
  await foregroundTool.locator('button[aria-expanded="false"]').click();
  await foregroundTool.getByText(foregroundQuestion, { exact: true }).waitFor();
  assert.ok((await foregroundTool.textContent()).includes(customReference), 'the original foreground tool shows the submitted answer');
  await completion.click();
  await foregroundTool.waitFor({ state: 'hidden' });
  await batch.locator(answerHook).last().waitFor();
  const batchPrompts = await batch.locator(promptHook).allTextContents();
  const batchAnswers = await batch.locator(answerHook).allTextContents();
  assert.deepEqual(batchPrompts.map(text => text.trim()), ['Which fixture regions should be included?', 'Which exact reference should be preserved?']);
  assert.deepEqual(batchAnswers.map(text => text.trim()), ['North region, West region', customReference]);
  assert.equal(await batch.getByText('South region', { exact: true }).count(), 0);
  const viewport = page.viewportSize();
  const sidebarWasCollapsed = await page.locator('[data-sidebar-collapsed="true"]').count() > 0;
  await page.setViewportSize({ width: 460, height: viewport.height });
  const drawer = page.locator('[data-sidebar-drawer]');
  await drawer.waitFor();
  const mask = drawer.locator('[data-sidebar-mask]');
  if (await drawer.getAttribute('data-sidebar-collapsed') !== 'true') {
    await mask.click({ position: { x: 435, y: 72 } });
    await page.locator('[data-sidebar-drawer][data-sidebar-collapsed="true"]').waitFor();
  }
  try {
    await page.waitForFunction(() => {
      const mask = document.querySelector('[data-sidebar-drawer][data-sidebar-collapsed] > [data-sidebar-mask]');
      return mask && getComputedStyle(mask).opacity === '0' && getComputedStyle(mask.nextElementSibling).visibility === 'hidden';
    });
    await batch.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const bounds = await batch.locator(answerHook).last().evaluate(node => {
      const rect = node.getBoundingClientRect();
      const bubble = node.closest('[data-message-bubble]');
      return { right: rect.right, viewport: innerWidth, client: bubble.clientWidth, scroll: bubble.scrollWidth,
        wrapped: rect.height > parseFloat(getComputedStyle(node).lineHeight) };
    });
    assert.ok(bounds.wrapped && bounds.right <= bounds.viewport && bounds.scroll <= bounds.client + 1,
      'the long recorded answer wraps without horizontal overflow in a 460px window');
    await saveScreenshot(batch, 'question-reply-narrow');
    const lateBounds = await bubble.evaluate((node, answerHook) => {
      const answer = node.querySelectorAll(answerHook)[1];
      return {
        fits: node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth,
        wrapped: answer.getBoundingClientRect().height > parseFloat(getComputedStyle(answer).lineHeight),
      };
    }, answerHook);
    assert.deepEqual(lateBounds, { fits: true, wrapped: true }, 'the late answer bubble also wraps long text at 460px');
    await saveScreenshot(late, 'late-question-narrow');
  } finally {
    await page.setViewportSize(viewport);
    await drawer.waitFor({ state: 'detached' });
    if (!sidebarWasCollapsed && await page.locator('[data-sidebar-collapsed="true"]').count()) {
      await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
    }
  }
  await trajectory.click();
  const trajectoryTable = page.locator('[data-trajectory-scroll]');
  const trajectoryRows = trajectoryTable.locator('[data-trajectory-row-key]');
  await trajectoryRows.first().waitFor();
  await trajectoryRows.filter({ hasText: 'Start the foreground question fixture' }).waitFor();
  const originalTool = trajectoryRows.filter({ hasText: 'ask_user_question' }).filter({ hasText: 'North region' });
  await originalTool.first().waitFor();
  assert.ok((await originalTool.allTextContents()).some(text => text.includes('West region') && text.includes('自定义参考')),
    'native Trajectory keeps the actual question tool result and custom answer payload');
  await trajectoryRows.filter({ hasText: 'ask_user_question' }).filter({ hasText: singleQuestion }).first().waitFor();
  await trajectoryRows.filter({ hasText: 'answer_to_pending_question' }).filter({ hasText: singleQuestion }).first().waitFor();
  assert.equal(await page.locator(`${replySeat} ${bubbleHook}, ${replyHook}`).count(), 0, 'Workbench only replaces the Chat renderer');
  await chat.click();
  await batch.locator(answerHook).last().waitFor();
  console.log('PASS isolated Chromium: foreground and late replies use one bubble each, preserve their process records and native pending submission, and fit both themes and a narrow window; Trajectory remains native.');
}
