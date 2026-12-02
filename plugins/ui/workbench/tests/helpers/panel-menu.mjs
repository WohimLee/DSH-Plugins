import assert from 'node:assert/strict';
import { join } from 'node:path';

const transparent = 'rgba(0, 0, 0, 0)';
const closeTo = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 0.5,
  `${message}: expected ${expected}, received ${actual}`);

export async function checkPanelMenu(page) {
  const rail = page.locator('[data-workbench-rail]');
  const trigger = rail.getByRole('button', { name: 'More panels', exact: true });
  const popup = rail.locator('.wb-panel-popup');
  const row = popup.locator('.wb-panel-menu-row').filter({ hasText: 'Workbench probe' });
  const panel = row.getByRole('button', { name: 'Workbench probe', exact: true });
  const pin = row.getByRole('button', { name: 'Pin to activity bar · Workbench probe' });
  const shortcut = rail.locator('[data-workbench-panel="workbench-probe"]');
  const initialViewport = page.viewportSize();
  const darkTheme = page.locator('body[data-ds-dark-theme]');
  const initialMedia = await page.evaluate(() => ({
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
  }));
  const background = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
  const focused = locator => locator.evaluate(node => node === document.activeElement);
  const box = locator => locator.boundingBox();
  const parkPointer = async () => page.mouse.move(page.viewportSize().width - 15, 12);
  const evidence = async name => {
    if (process.env.DSH_TEST_ARTIFACTS) await popup.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, `panel-menu-${name}.png`) });
  };
  const rowStyle = () => row.evaluate(node => {
    const c = el => getComputedStyle(el);
    const [entry, toggle] = node.querySelectorAll('button');
    const text = entry.lastElementChild;
    const icon = toggle.querySelector('svg');
    const rect = el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      background: [node, entry, toggle].map(el => c(el).backgroundColor),
      font: [c(text).fontSize, c(text).lineHeight], row: rect(node), pin: rect(toggle), icon: rect(icon),
      labelColor: c(text).color, iconColor: c(icon).color, iconFill: c(icon).fill,
      iconVisible: [toggle, icon, ...icon.querySelectorAll('path')].every(el =>
        c(el).visibility === 'visible' && Number(c(el).opacity) > 0.01),
    };
  });
  const comparePinPosition = (from, to, message) => {
    for (const key of ['x', 'y', 'width', 'height']) closeTo(to.pin[key], from.pin[key], `${message}: Pin ${key}`);
  };
  const hide = async () => {
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'detached' });
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await focused(trigger), true, 'Escape restores focus to More panels');
  };

  try {
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await shortcut.count(), 0, 'run before others change the fixture pin state');
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await darkTheme.waitFor({ state: colorScheme === 'dark' ? 'attached' : 'detached' });
      await parkPointer();
      const closedFill = await background(trigger);
      await trigger.click();
      await popup.waitFor();
      await parkPointer();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      const openFill = await background(trigger);
      const idle = await rowStyle();
      await evidence(`${colorScheme}-idle`);
      console.log('PANEL_MENU_VISUAL', colorScheme, JSON.stringify({ closedFill, openFill, idle }));
      assert.deepEqual(idle.background, [transparent, transparent, transparent], `${colorScheme}: the ordinary row is one transparent surface, not two buttons with fills`);
      assert.notEqual(openFill, closedFill, `${colorScheme}: More panels stays visibly expanded without hover`);
      assert.deepEqual(idle.font, ['13px', '19px'], `${colorScheme}: type is 13px/19px`);
      closeTo(idle.row.height, 29, `${colorScheme}: each row is 29 CSS px tall`);
      closeTo(idle.icon.width, 14, `${colorScheme}: Pin glyph width`);
      closeTo(idle.icon.height, 14, `${colorScheme}: Pin glyph height`);
      closeTo(idle.pin.width, 28, `${colorScheme}: independent Pin hit area width`);
      closeTo(idle.pin.height, 29, `${colorScheme}: independent Pin hit area height`);
      const entryIcon = panel.locator(':scope > [aria-hidden="true"]').first();
      const entryBox = await box(entryIcon);
      closeTo(entryBox.width, 16, `${colorScheme}: entry glyph width`);
      closeTo(entryBox.height, 16, `${colorScheme}: entry glyph height`);
      assert.equal(idle.iconVisible, false, `${colorScheme}: unpinned glyph is silent outside hover and keyboard focus`);
      assert.equal(await pin.getAttribute('aria-pressed'), 'false');
      await panel.hover();
      const hovered = await rowStyle();
      assert.notEqual(hovered.background[0], transparent, `${colorScheme}: hovering entry highlights the entire row`);
      assert.deepEqual(hovered.background.slice(1), [transparent, transparent], `${colorScheme}: row hover does not split the two hit areas`);
      assert.equal(hovered.iconVisible, true, `${colorScheme}: row hover reveals the Pin glyph`);
      comparePinPosition(idle, hovered, 'hover does not move Pin');
      await evidence(`${colorScheme}-hover`);

      await parkPointer();
      await trigger.focus();
      const stops = await popup.getByRole('button').count();
      for (let i = 0; i < stops && !await focused(pin); i++) await page.keyboard.press('Tab');
      assert.equal(await focused(pin), true, `${colorScheme}: Pin reachable via Tab`);
      assert.equal(await pin.evaluate(node => node.matches(':focus-visible')), true);
      assert.equal((await rowStyle()).iconVisible, true, `${colorScheme}: keyboard focus reveals Pin`);
      await page.keyboard.press('Space');
      assert.equal(await pin.getAttribute('aria-pressed'), 'true');
      await shortcut.waitFor({ state: 'visible' });
      await hide();
      await trigger.click();
      await parkPointer();
      const pinned = await rowStyle();
      comparePinPosition(idle, pinned, 'pinning does not move the hit area');
      assert.equal(pinned.iconVisible, true, `${colorScheme}: pinned glyph remains visible at rest`);
      assert.notEqual(pinned.iconFill, 'none', `${colorScheme}: pinned glyph is solid`);
      assert.notEqual(pinned.iconColor, pinned.labelColor, `${colorScheme}: the pinned glyph uses a muted tone distinct from the label`);
      assert.deepEqual(pinned.background, [transparent, transparent, transparent], `${colorScheme}: pinning adds no extra pill`);
      await evidence(`${colorScheme}-pinned`);
      await pin.click();
      assert.equal(await pin.getAttribute('aria-pressed'), 'false');
      await shortcut.waitFor({ state: 'detached' });
      await hide();
    }

    await page.setViewportSize({ width: 950, height: 215 });
    await trigger.click();
    const popupBox = await box(popup);
    assert.ok(popupBox && popupBox.x >= 0 && popupBox.y >= 0 && popupBox.x + popupBox.width <= 950 &&
      popupBox.y + popupBox.height <= 215, `More panels stays within a low window: ${JSON.stringify(popupBox)}`);
    // Same registered probe row, but temporarily measure a long localized label in the real component.
    // Restore its text node before yielding back to React; no fake popup or stylesheet is installed.
    const longLabel = await panel.evaluate(button => {
      const text = button.lastElementChild;
      const node = text.firstChild;
      const pin = button.nextElementSibling;
      const rect = el => el.getBoundingClientRect();
      const before = [rect(pin).x, rect(pin).width];
      const original = node.nodeValue;
      try {
        node.nodeValue = '很长的可选面板名称 Long optional panel name without a convenient short abbreviation '.repeat(6);
        return { before, after: [rect(pin).x, rect(pin).width], rowHeight: rect(button.parentElement).height,
          clipped: text.scrollWidth > text.clientWidth, overlapsPin: rect(text).right > rect(pin).left };
      } finally { node.nodeValue = original; }
    });
    closeTo(longLabel.rowHeight, 29, 'a long localized label stays in one compact row');
    closeTo(longLabel.after[0], longLabel.before[0], 'a long label does not move the Pin hit area');
    closeTo(longLabel.after[1], longLabel.before[1], 'a long label does not shrink the Pin hit area');
    assert.equal(longLabel.clipped, true);
    assert.equal(longLabel.overlapsPin, false);
    await pin.scrollIntoViewIfNeeded();
    await pin.hover();
    assert.equal((await rowStyle()).iconVisible, true, 'last Pin is reachable in a short popup');
    await evidence('short-window');
    await hide();
    console.log('PASS More panels: dark/light row surfaces, quiet and keyboard/hover Pin, fixed positioning, type and glyph sizes, expanded trigger, short viewport and long label.');
  } finally {
    await page.setViewportSize(initialViewport);
    await page.emulateMedia(initialMedia);
  }
}
