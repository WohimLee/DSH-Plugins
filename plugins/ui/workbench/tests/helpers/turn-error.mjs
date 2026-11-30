import assert from 'node:assert/strict';

const message = 'Codex 模型服务暂时过载。';

export async function checkTurnError({ page, recordMessage, saveScreenshot }) {
  const setTheme = async colorScheme => {
    await page.emulateMedia({ colorScheme });
    await page.locator('body[data-ds-dark-theme]').waitFor({ state: colorScheme === 'dark' ? 'attached' : 'detached' });
  };
  const row = page.locator('[data-conversation-content] [data-chat-flow-kind="turn-error"] [role="status"]')
    .filter({ hasText: message });
  const code = row.locator(':scope > code');
  await recordMessage('turn-error-fixture', message);
  await row.getByText('This turn failed', { exact: true }).waitFor();
  await row.getByText(message, { exact: true }).waitFor();
  assert.equal(await code.innerText(), 'SERVER');
  assert.equal(await row.locator('button, a, summary, [tabindex]').count(), 0, 'the native failure is still a non-interactive status');

  const viewport = page.viewportSize();
  const drawer = page.locator('[data-sidebar-drawer]');
  const sidebarWasCollapsed = await page.locator('[data-sidebar-collapsed="true"]').count() > 0;
  const samples = [];
  try {
    for (const width of [viewport.width, 460]) {
      await page.setViewportSize({ ...viewport, width });
      if (width === 460) {
        await drawer.waitFor();
        if (await drawer.getAttribute('data-sidebar-collapsed') !== 'true') {
          await drawer.locator('[data-sidebar-mask]').click({ position: { x: 435, y: 72 } });
        }
        await page.waitForFunction(() => {
          const mask = document.querySelector('[data-sidebar-drawer][data-sidebar-collapsed="true"] > [data-sidebar-mask]');
          return mask && getComputedStyle(mask).opacity === '0'
            && getComputedStyle(mask.nextElementSibling).visibility === 'hidden';
        });
      }
      for (const theme of ['dark', 'light']) {
        await setTheme(theme);
        await row.scrollIntoViewIfNeeded();
        const sample = await code.evaluate(async element => {
          await document.fonts.ready;
          const row = element.parentElement;
          const [title, body] = element.previousElementSibling.children;
          const style = node => {
            const { fontSize, lineHeight, color, fontFamily, fontWeight } = getComputedStyle(node);
            return { fontSize, lineHeight, color, fontFamily, fontWeight };
          };
          const codeBox = element.getBoundingClientRect();
          const rowBox = row.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(body);
          const bodyBox = range.getBoundingClientRect();
          range.selectNodeContents(element);
          const textBox = range.getBoundingClientRect();
          return {
            code: style(element), title: style(title), body: style(body), dpr: devicePixelRatio,
            viewport: innerWidth, rowWidth: rowBox.width,
            textBox: [textBox.width, textBox.height],
            fits: bodyBox.right <= codeBox.left && textBox.right <= rowBox.right + 0.5 && rowBox.right <= innerWidth,
          };
        });
        samples.push({ theme, ...sample });
        await saveScreenshot(row, `turn-error-${theme}-${width}`);
      }
    }
  } finally {
    await setTheme('dark');
    await page.setViewportSize(viewport);
    await drawer.waitFor({ state: 'detached' });
    if (!sidebarWasCollapsed && await page.locator('[data-sidebar-collapsed="true"]').count()) {
      await page.locator('[data-sidebar-opener]:visible, [data-sidebar-toggle]:visible').first().click();
    }
  }
  console.log('Failure card typography:', JSON.stringify(samples));
  for (const { theme, viewport, code, title, body, fits } of samples) {
    const label = `${theme}, ${viewport}px`;
    assert.ok(fits, `${label}: the entire diagnostic code fits beside the body`);
    for (const text of [title, body]) {
      assert.deepEqual([text.fontSize, text.lineHeight], ['13px', '20px'], `${label}: native message and title typography`);
    }
    assert.deepEqual([code.fontSize, code.lineHeight], ['11px', '16px'], `${label}: compact terminal diagnostic`);
    assert.ok(parseFloat(code.fontSize) < parseFloat(body.fontSize), `${label}: the diagnostic stays smaller than the body`);
  }
  console.log('PASS native terminal failure keeps its text and a smaller diagnostic code in both themes and a narrow window.');
}
