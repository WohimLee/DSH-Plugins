import assert from 'node:assert/strict';

const customReference = '自定义参考 ' + 'receipt-path-'.repeat(18) + 'end';
const singleQuestion = 'Which account should be used for this recorded action?';
const replyHook = '[data-wb-question-reply]';
const nativeHook = '[data-question-reply]';
const replySeat = '[data-chat-flow-kind="question-reply"]';
const promptHook = '[data-wb-question-prompt]';
const answerHook = '[data-wb-question-answer]';

export async function assertNativeQuestionReply(page) {
  const native = page.locator(nativeHook).filter({ hasText: singleQuestion });
  await native.waitFor();
  assert.equal(await page.locator(replyHook).count(), 0);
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
  const replies = content.locator(replyHook);
  const late = replies.filter({ hasText: singleQuestion });
  const native = content.locator(nativeHook).filter({ hasText: singleQuestion });
  const pending = page.locator('[data-question-key]');
  const tabs = page.locator('[data-conversation-tabs]');
  const trajectory = tabs.getByRole('tab', { name: 'Trajectory', exact: true });
  const chat = tabs.getByRole('tab', { name: 'Chat', exact: true });
  await recordMessage('question-reply-fixture', 'late');
  await late.or(native).waitFor();
  if (await native.isVisible()) {
    await assertNativeQuestionReply(page);
    await saveScreenshot(native, 'question-reply-native-baseline');
    assert.fail('Only the native right-aligned question reply rendered; expected the Workbench disclosure instead.');
  }
  assert.equal(await content.locator(nativeHook).count(), 0, 'no second native question bubble in Chat');
  assert.equal(await content.getByText(/answer_to_pending_question/).count(), 0, 'no generic reply JSON bubble in Chat');
  const summary = late.locator(':scope > summary');
  await summary.getByText('Asked 1 question', { exact: true }).waitFor();
  const prompt = late.locator(promptHook);
  const answer = late.locator(answerHook);
  const copy = late.getByRole('button', { name: 'Copy question and answer', exact: true });
  const time = late.locator('time[datetime]');
  assert.deepEqual(await late.evaluate(node => [node instanceof HTMLDetailsElement, node.open]), [true, false]);
  assert.equal(await prompt.isVisible(), false);
  assert.equal(await answer.isVisible(), false);
  assert.equal(await copy.isVisible(), false);
  assert.equal(await time.isVisible(), false);
  assert.deepEqual(await content.locator(`[data-message-bubble], ${replySeat}`).evaluateAll((rows, singleQuestion) => rows.flatMap(row => {
    if (row.textContent === 'Before the recorded question reply') return ['before'];
    if (row.matches('[data-chat-flow-kind="question-reply"]') && row.textContent.includes(singleQuestion)) return ['reply'];
    if (row.textContent === 'After the recorded question reply') return ['after'];
    return [];
  }), singleQuestion), ['before', 'reply', 'after'], 'the submitted record stays between surrounding messages');
  await saveScreenshot(late, 'question-reply-collapsed');
  await summary.click();
  await answer.waitFor();
  await time.waitFor();
  assert.ok(Number.isFinite(Date.parse(await time.getAttribute('datetime'))));
  assert.equal(await copy.isVisible(), true);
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
  await summary.click();
  await answer.waitFor({ state: 'hidden' });
  await summary.press('Enter');
  await answer.waitFor();
  await summary.press('Space');
  await answer.waitFor({ state: 'hidden' });
  await summary.press('Space');
  await answer.waitFor();
  assert.ok((await prompt.textContent()).includes(singleQuestion));
  assert.equal((await answer.textContent()).trim(), 'Work account');
  assert.equal(await late.getByText('Personal account', { exact: true }).count(), 0);
  const inks = [];
  for (const colorScheme of ['light', 'dark']) {
    await setTheme(colorScheme);
    const style = await late.evaluate((details, { replySeat, promptHook, answerHook }) => {
      const summary = details.querySelector('summary');
      const prompt = details.querySelector(promptHook);
      const answer = details.querySelector(answerHook);
      const textStyle = node => {
        const { fontSize, lineHeight, color } = getComputedStyle(node);
        return [fontSize, lineHeight, color];
      };
      const surface = node => {
        const { backgroundColor, backgroundImage, boxShadow } = getComputedStyle(node);
        return [backgroundColor, backgroundImage, boxShadow];
      };
      // Resolve the host token in the same theme and scope as the answer.
      const token = document.createElement('span');
      token.style.color = 'var(--dsw-alias-label-primary)';
      answer.append(token);
      const primary = getComputedStyle(token).color;
      token.remove();
      const seat = details.closest(replySeat);
      return { primary, prompt: textStyle(prompt), answer: textStyle(answer),
        surfaces: [details, summary, ...Array.from(details.children).filter(node => node !== summary), prompt, answer].map(surface),
        summaryInset: summary.getBoundingClientRect().left - seat.getBoundingClientRect().left,
        textAlign: getComputedStyle(summary).textAlign };
    }, { replySeat, promptHook, answerHook });
    assert.deepEqual(style.prompt.slice(0, 2), ['13px', '21px'], `${colorScheme}: question typography`);
    assert.deepEqual(style.answer, ['13px', '21px', style.primary], `${colorScheme}: primary answer typography`);
    assert.ok(style.surfaces.every(surface => surface.join() === 'rgba(0, 0, 0, 0),none,none'), `${colorScheme}: no bubble fill or shadow`);
    assert.ok(style.summaryInset >= 0 && style.summaryInset <= 24 && ['left', 'start'].includes(style.textAlign),
      `${colorScheme}: summary stays at the left edge of the transcript seat`);
    inks.push(style.answer[2]);
    await saveScreenshot(late, `question-reply-${colorScheme}-expanded`);
    if (colorScheme === 'dark') await saveScreenshot(content, 'question-reply-transcript-context');
  }
  assert.notEqual(inks[0], inks[1], 'answer ink follows the host theme');

  await recordMessage('question-reply-fixture', 'foreground');
  await pending.getByRole('heading', { name: 'Which fixture regions should be included?' }).waitFor();
  assert.equal(await replies.count(), 1, 'the new question is not yet a submitted record');
  const north = pending.getByRole('checkbox', { name: 'North region', exact: true });
  await north.click();
  await pending.getByRole('checkbox', { name: 'West region', exact: true }).click();
  await north.press('ArrowRight');
  await pending.getByRole('heading', { name: 'Which exact reference should be preserved?' }).waitFor();
  await pending.locator('textarea').fill(customReference);
  await pending.getByRole('button', { name: 'Submit', exact: true }).click();
  await pending.waitFor({ state: 'hidden' });
  const batch = replies.filter({ hasText: 'Asked 2 questions' });
  const batchSummary = batch.locator(':scope > summary');
  await batchSummary.waitFor({ state: 'attached' });
  const batchTurn = await batch.locator(`xpath=ancestor::*[@data-chat-flow-kind='question-reply'][1]`).getAttribute('data-chat-turn');
  assert.ok(batchTurn, 'the answered tool is part of its host turn');
  const turnProcess = content.locator(`[data-chat-turn="${batchTurn}"][data-chat-flow-kind="turn-process"]`);
  const completion = turnProcess.getByRole('button', { name: /^Completed in / });
  await completion.waitFor();
  if (await completion.getAttribute('aria-expanded') === 'false') await completion.click();
  const processGroup = content.locator(`[data-chat-turn="${batchTurn}"][data-step-process]`).filter({ has: batch });
  if (await processGroup.count() && !await batchSummary.isVisible()) {
    await processGroup.locator(':scope > div:first-child > button[aria-expanded="false"]').click();
  }
  await batchSummary.waitFor();
  const followingReply = content.getByText('The recorded answers were received.', { exact: true });
  assert.ok(await batch.evaluate((node, turn) => {
    const after = [...document.querySelectorAll(`[data-chat-turn="${turn}"][data-chat-flow-kind="assistant-step"]`)]
      .find(row => row.textContent.includes('The recorded answers were received.'));
    return after && Boolean(node.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, batchTurn), 'the projected tool reply stays in its completed turn before the assistant follow-up');
  await followingReply.waitFor();
  assert.equal(await replies.count(), 2, 'one new disclosure for the one real submission');
  assert.equal(await content.locator(nativeHook).count(), 0);
  assert.equal(await batch.evaluate(node => node.open), false);
  await batchSummary.click();
  await saveScreenshot(content, 'question-reply-completed-process');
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
      const details = node.closest('details');
      return { right: rect.right, viewport: innerWidth, client: details.clientWidth, scroll: details.scrollWidth,
        wrapped: rect.height > parseFloat(getComputedStyle(node).lineHeight) };
    });
    assert.ok(bounds.wrapped && bounds.right <= bounds.viewport && bounds.scroll <= bounds.client + 1,
      'the long recorded answer wraps without horizontal overflow in a 460px window');
    await saveScreenshot(batch, 'question-reply-narrow');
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
  assert.equal(await page.locator(replyHook).count(), 0, 'Workbench only replaces the Chat renderer');
  await chat.click();
  await batchSummary.waitFor();
  console.log('PASS isolated Chromium: question replies stay in transcript order, disclose by pointer and keyboard, preserve answers and native pending submission, and render transparently in both themes and a narrow window; Trajectory remains native.');
}
