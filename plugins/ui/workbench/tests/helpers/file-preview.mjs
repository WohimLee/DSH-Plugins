import assert from 'node:assert/strict';
import { join } from 'node:path';

const previewHook = '[data-wb-local-preview]';
const cardHook = '[data-wb-file-preview-card]';
const textHook = '[data-wb-file-preview-text]';
const fallbackHook = '[data-wb-file-preview-fallback]';
const removeHook = '[data-wb-file-preview-remove]';
const uploadPath = '/api/session/uploadFileBinary'; // DSH rc.5 fileUpload Blob route (including images).
const draftText = 'Local preview QA — keep this unsent draft 正文';
const longName = `预览-${'long-file-name-segment-'.repeat(8)}末尾.md`;
const first = { name: 'preview-notes.md', text: '# First synthetic note\n\n**Literal Markdown**' };
const long = { name: longName, text: '# Long filename fixture\n\n预览文件内容' };
const duplicate = { name: first.name, text: '# Second synthetic note with the same filename' };
const unsupported = { name: 'unsupported-preview-fixture.bin', marker: 'raw-binary-preview-fixture' };

function markdown({ name, text }) {
  return { name, mimeType: 'text/markdown', buffer: Buffer.from(text) };
}

// Use a seeded, connected, editable Chat conversation in the isolated test host.
// No native intake or Send action is invoked by this local-only case.
export async function checkFilePreview(page) {
  const conversation = page.locator('[data-conversation-content][data-conversation-session]');
  const composer = conversation.locator('[data-composer-card]');
  const editor = composer.locator('[data-composer-input][contenteditable="true"]');
  const trigger = composer.locator('button[data-wb-local-preview-trigger]');
  const panel = page.locator(previewHook).and(page.getByRole('dialog', { name: 'Local file preview', exact: true }));
  const chooser = panel.getByRole('button', { name: 'Choose files', exact: true });
  const input = panel.locator('input[type="file"]');
  const cards = panel.locator(cardHook);
  const nativeRail = composer.locator('[role="group"][aria-label="Pending attachments"]');
  const transcript = conversation.locator('[data-message-bubble]');
  await transcript.first().waitFor();
  await editor.waitFor();
  assert.equal((await editor.innerText()).trim(), '', 'start with an empty native editor in the seeded conversation');
  assert.equal(await nativeRail.count(), 0, 'start without native draft attachments');
  const sessionId = await conversation.getAttribute('data-conversation-session');
  assert.ok(sessionId, 'the composer belongs to a connected fixture session');
  const originalMessages = await transcript.allTextContents();

  const assertDraftUnchanged = async () => {
    assert.equal(await editor.innerText(), draftText, 'local previews must not write filenames or text into the draft');
    assert.equal(await nativeRail.count(), 0, 'local previews must not create native draft attachments');
    assert.equal(await conversation.getAttribute('data-conversation-session'), sessionId);
    assert.deepEqual(await transcript.allTextContents(), originalMessages, 'no new transcript message after local preview');
  };
  const waitForTriggerFocus = () => page.waitForFunction(() =>
    document.activeElement?.matches('button[data-wb-local-preview-trigger]'));
  const assertPanelClosed = async () => {
    await panel.waitFor({ state: 'hidden' });
    await waitForTriggerFocus();
    await assertDraftUnchanged();
  };
  const pick = async files => {
    const [fileChooser] = await Promise.all([page.waitForEvent('filechooser'), chooser.click()]);
    const belongsToPanel = await fileChooser.element().evaluate((element, selector) => element.closest(selector) !== null, previewHook);
    assert.ok(belongsToPanel, 'Choose files must open the separate preview picker, never the host intake');
    assert.ok(fileChooser.isMultiple(), 'the local chooser accepts a batch');
    await fileChooser.setFiles(files);
  };
  const assertTextCard = async (card, fixture) => {
    await card.getByText(fixture.name, { exact: true }).waitFor();
    const preview = card.locator(textHook).filter({ hasText: fixture.text.split('\n')[0] });
    await preview.waitFor();
    const content = await preview.textContent();
    for (const line of fixture.text.split('\n').filter(Boolean)) {
      assert.ok(content.includes(line), `preview must contain the literal source for ${fixture.name}: ${line}`);
    }
    assert.equal(await card.locator(fallbackHook).count(), 0);
  };

  const uploads = [];
  const context = page.context();
  const onRequest = request => {
    // Observe at BrowserContext level: the host uses a browser Worker/XHR, not a page fetch.
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith(uploadPath)) uploads.push(uploadPath);
  };
  context.on('request', onRequest);
  const viewport = page.viewportSize();
  try {
    await editor.fill(draftText);
    await trigger.and(composer.getByRole('button', { name: 'Preview only — Preview local files', exact: true })).press('Space');
    await panel.waitFor();
    assert.ok(await panel.evaluate(node => node.matches('dialog[role="dialog"][aria-modal="true"]:modal') && node.contains(document.activeElement)),
      'the dialog is modal and takes focus when opened from the keyboard');
    assert.equal(await input.count(), 1);
    assert.equal(await cards.count(), 0, 'local preview starts independently empty');
    await chooser.evaluate(node => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['must remain local'], 'do-not-upload.txt', { type: 'text/plain' }));
      for (const type of ['dragenter', 'dragover', 'drop']) {
        const result = node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
        if (result) throw Error(`unexpected default ${type} on the preview modal`);
      }
      const result = node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
      if (result) throw Error('unexpected default file paste on the preview modal');
    });
    assert.equal(await cards.count(), 0, 'the preview modal only accepts files from its own picker');
    await assertDraftUnchanged();

    await pick([
      markdown(first), markdown(long),
      { name: unsupported.name, mimeType: 'application/octet-stream', buffer: Buffer.concat([Buffer.from([0, 255]), Buffer.from(unsupported.marker)]) },
    ]);
    await assertTextCard(cards.nth(0), first);
    await assertTextCard(cards.nth(1), long);
    assert.equal(await cards.nth(1).getByTitle(long.name, { exact: true }).count(), 1,
      'the full long name is available even when its visible label is truncated');
    const binary = cards.nth(2);
    await binary.getByText(unsupported.name, { exact: true }).waitFor();
    const fallback = binary.locator(`${fallbackHook}:not([data-wb-file-preview-fallback="loading"])`);
    await fallback.waitFor();
    assert.ok((await fallback.innerText()).trim() || await fallback.locator('svg').count(),
      'unsupported file shows a settled generic fallback, including the icon-only variant');
    assert.equal(await binary.locator(textHook).count(), 0, 'unsupported bytes are not decoded as preview text');
    assert.ok(!(await binary.innerText()).includes(unsupported.marker));
    assert.equal(await cards.count(), 3, 'all selected entries appear once in picker order');

    await pick([markdown(duplicate)]);
    await assertTextCard(cards.nth(3), duplicate);
    assert.equal(await cards.count(), 4, 'separate picks with the same filename append independent cards');
    await assertDraftUnchanged();
    if (process.env.DSH_TEST_ARTIFACTS) await panel.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'local-file-preview.png') });

    if (viewport && viewport.width > 460) {
      await page.setViewportSize({ width: 460, height: viewport.height });
      try {
        await cards.nth(1).getByText(long.name, { exact: true }).waitFor();
        const bounds = await cards.nth(1).evaluate((node, selector) => {
          const row = node.getBoundingClientRect();
          const dialog = node.closest(selector);
          const frame = dialog.getBoundingClientRect();
          return { row: [row.left, row.right], frame: [frame.left, frame.right], width: innerWidth,
            client: node.clientWidth, scroll: node.scrollWidth };
        }, previewHook);
        assert.ok(bounds.frame[0] >= -1 && bounds.frame[1] <= bounds.width + 1
          && bounds.row[0] >= bounds.frame[0] - 1 && bounds.row[1] <= bounds.frame[1] + 1
          && bounds.scroll <= bounds.client + 1, `long filename must not overflow the 460px panel: ${JSON.stringify(bounds)}`);
      } finally {
        await page.setViewportSize(viewport);
      }
    }

    await cards.nth(0).locator(removeHook).press('Space');
    await assertTextCard(cards.nth(0), long);
    await assertTextCard(cards.nth(2), duplicate);
    assert.equal(await cards.count(), 3, 'removing one same-name card leaves its sibling and the other entries');
    assert.equal(await cards.locator(textHook).filter({ hasText: /First synthetic note/ }).count(), 0);
    assert.equal(await cards.nth(1).locator(fallbackHook).isVisible(), true);
    await assertDraftUnchanged();

    await chooser.focus();
    await page.keyboard.press('Escape');
    await assertPanelClosed();
    await page.keyboard.press('Space');
    await panel.waitFor();
    assert.equal(await cards.count(), 0, 'closing the panel releases the previous local selections');
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await assertPanelClosed();
    await trigger.click();
    await panel.waitFor();
    await pick([markdown(first)]);
    await assertTextCard(cards.first(), first);
    // Host takeovers hide the resident composer instead of unmounting it.
    const previousDisplay = await composer.evaluate(node => {
      const display = node.style.display;
      node.style.display = 'none';
      return display;
    });
    try {
      await panel.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => {
        const dialog = document.querySelector('dialog[data-wb-local-preview]');
        return !dialog?.open && !dialog?.querySelector('[data-wb-file-preview-card]');
      });
      assert.equal(await cards.count(), 0, 'hiding the resident composer clears preview selections');
    } finally {
      await composer.evaluate((node, display) => { node.style.display = display; }, previousDisplay);
    }
    await assertDraftUnchanged();
    await editor.click();
    assert.equal(await editor.evaluate(node => node === document.activeElement), true,
      'closing the dialog releases focus and the native editor is reachable again');
    assert.deepEqual(uploads, [], 'no browser fileUpload POST while previewing, removing, or closing');
  } finally {
    context.off('request', onRequest);
    // Do not overwrite a changed draft on a failure; the host harness preserves failure evidence.
    if (await editor.isVisible() && !await panel.isVisible() && await editor.innerText() === draftText) {
      await editor.fill('');
    }
  }
  console.log('PASS isolated Chromium: local preview picker order, literal Markdown, narrow long filename, independent duplicate removal and binary fallback; Escape restores focus with no native draft, transcript, or fileUpload changes.');
}
