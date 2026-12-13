import assert from 'node:assert/strict';

const preferenceKey = 'dsh.conversation.contentWidth';
const bodySelector = '[data-slot="main.conversation"] > [data-phase="active"] [data-conversation-content]:not([data-conversation-variant="embedded"])';

/** Run in the isolated host on an active Chat session without a composer takeover. */
export async function verifyChatWidthControls(page) {
  const body = page.locator(bodySelector);
  const handles = body.locator(':scope [data-width-handle]');
  const viewport = page.viewportSize();
  assert.ok(viewport, 'isolated browser must have an explicit viewport');
  await body.waitFor();
  await handles.last().waitFor({ state: 'attached' });
  assert.equal(await handles.count(), 2, 'both native handle nodes remain mounted');
  assert.deepEqual(await handles.evaluateAll(nodes => nodes.map(node => [
    node.getAttribute('data-width-handle'), getComputedStyle(node).display, node.getClientRects().length,
  ])), [['left', 'none', 0], ['right', 'none', 0]], 'both handles are visually and geometrically absent');

  const snapshot = () => body.evaluate((node, key) => {
    const style = getComputedStyle(node);
    return {
      column: node.offsetWidth,
      publishedColumn: Number.parseFloat(style.getPropertyValue('--dsh-conversation-column-width')),
      userWidth: style.getPropertyValue('--dsh-chat-user-width').trim(),
      preference: localStorage.getItem(key),
    };
  }, preferenceKey);
  const waitForPublishedWidth = () => page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    return node && Number.parseFloat(getComputedStyle(node).getPropertyValue('--dsh-conversation-column-width')) === node.offsetWidth;
  }, bodySelector);
  await waitForPublishedWidth();
  const initial = await snapshot();

  // Obtain a point in a former native hit strip, with the inline probe fully
  // reverted before any browser interaction can take place.
  const point = await handles.first().evaluate(node => {
    const inline = node.style.cssText;
    let box;
    try {
      node.style.setProperty('display', 'block', 'important');
      box = node.getBoundingClientRect();
    } finally {
      node.style.cssText = inline;
    }
    const x = box.x + box.width / 2;
    const y = box.y + Math.min(box.height / 4, 60);
    return { x, y, width: box.width, height: box.height,
      hitsHandle: Boolean(document.elementFromPoint(x, y)?.closest('[data-width-handle]')) };
  });
  assert.ok(point.width > 0 && point.height > 0, 'start in a wide Chat column that can fit a native resize strip');
  assert.equal(point.hitsHandle, false, 'the former strip cannot be targeted');
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  try {
    await page.mouse.move(point.x - 36, point.y, { steps: 4 });
    assert.deepEqual(await snapshot(), initial, 'drag cannot change chat width before pointer release');
  } finally {
    await page.mouse.up();
  }
  assert.deepEqual(await snapshot(), initial, 'drag cannot change chat width or persist a preference');

  try {
    // Seed only the isolated page. Its existing observer picks up the stored
    // preference when the column resizes; no navigation or reload is needed.
    await page.evaluate(key => localStorage.setItem(key, '900'), preferenceKey);
    await page.setViewportSize({ ...viewport, width: 1080 });
    await page.waitForFunction(({ selector, column }) => {
      const node = document.querySelector(selector);
      return node && node.offsetWidth < column;
    }, { selector: bodySelector, column: initial.column });
    await waitForPublishedWidth();
    const narrow = await snapshot();
    assert.equal(narrow.userWidth, `${Math.min(900, Math.max(640, narrow.column - 176))}px`,
      'native measurement and the persisted-width clamp remain active');
    assert.equal(narrow.preference, '900', 'narrowing never overwrites the preference');
    await page.setViewportSize(viewport);
    await page.waitForFunction(({ selector, column }) => document.querySelector(selector)?.offsetWidth === column,
      { selector: bodySelector, column: initial.column });
    await waitForPublishedWidth();
    assert.deepEqual(await snapshot(), { ...initial, preference: '900',
      userWidth: `${Math.min(900, Math.max(640, initial.column - 176))}px` },
    'widening restores the native effective preference');
  } finally {
    await page.evaluate(({ key, value }) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }, { key: preferenceKey, value: initial.preference });
    // Resize once more to make the original persisted preference effective.
    await page.setViewportSize({ ...viewport, width: viewport.width - 1 });
    await page.waitForFunction(({ selector, column }) => document.querySelector(selector)?.offsetWidth !== column,
      { selector: bodySelector, column: initial.column });
    await waitForPublishedWidth();
    await page.setViewportSize(viewport);
    await page.waitForFunction(({ selector, column }) => document.querySelector(selector)?.offsetWidth === column,
      { selector: bodySelector, column: initial.column });
    await waitForPublishedWidth();
  }
  assert.deepEqual(await snapshot(), initial, 'fixture restores viewport and the original stored/effective width');
}
