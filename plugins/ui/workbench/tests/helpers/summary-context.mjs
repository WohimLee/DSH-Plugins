import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Real host logs/projections and the public optional Bridge placement service.
 * No injected Summary DOM or fabricated client projection values. */
export async function checkSummaryContext({ page, fixture, restart, dismissSignIn, hotOnly = false }) {
  const paths = await fixture('seed');
  const tree = page.locator('[data-workbench-tree]');
  const summary = page.locator('[data-workbench-summary]');
  const row = id => tree.locator(`[data-row-key="session:${id}"]`);
  const content = id => page.locator(`[data-conversation-content][data-conversation-session="${id}"]`);
  const open = async (id, title) => {
    const item = row(id);
    if (!await item.isVisible()) {
      const project = tree.getByRole('button', { name: 'workspace', exact: true });
      await project.waitFor();
      if (await project.getAttribute('aria-expanded') === 'false') await project.click();
      const more = tree.getByRole('button', { name: 'Show more', exact: true });
      if (!await item.isVisible() && await more.isVisible()) await more.click();
    }
    await item.getByRole('button', { name: title, exact: true }).click();
    await content(id).waitFor();
    const toggle = page.getByRole('button', { name: 'Toggle pinned summary', exact: true });
    await toggle.waitFor();
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await summary.waitFor();
  };
  const projectGroup = summary.locator('[data-summary-group="project-folders"]');
  const directory = summary.locator('[data-summary-working-directory]');
  const createdGroup = summary.locator('[data-summary-group="chats"]');
  const created = summary.locator('[data-summary-created-session]');
  const agents = summary.locator('[data-summary-group="agents"]');
  const expand = async group => {
    const heading = group.locator(':scope > button');
    await heading.waitFor();
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
  };
  const screenshot = async name => {
    if (!process.env.DSH_TEST_ARTIFACTS) return;
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, name + '.png') });
  };
  await page.setViewportSize({ width: 1720, height: 1100 });
  await open('workbench-summary-owner', 'Summary owner');
  if (!hotOnly) {
  // Assert the original defect first so 0.5.65 gives a precise failure, rather
  // than merely failing because the new working-directory row did not exist.
  await projectGroup.getByRole('button', { name: paths.project, exact: true }).waitFor({ timeout: 7000 });
  assert.equal(await row('workbench-summary-owner').evaluate(el => el.closest('[data-wb-project-children]')?.getAttribute('data-wb-project-children')),
    paths.workspaceId, 'Bridge-only ordinary session belongs to its suggested project in the sidebar');
  await directory.waitFor();
  assert.equal(await directory.getAttribute('data-summary-working-directory'), paths.cwd);
  assert.notEqual(paths.cwd, paths.project, 'fixture actually separates project from execution');
  assert.match(await directory.innerText(), /execution[\\/]workspace/, 'same-basename paths include the necessary parent');
  assert.match(await projectGroup.getByRole('button', { name: paths.project, exact: true }).innerText(), /\/workspace$/);
  assert.notEqual(await directory.innerText(), await projectGroup.getByRole('button', { name: paths.project, exact: true }).innerText(), 'same-basename project and execution labels remain distinct');
  await page.evaluate(root => window.dispatchEvent(new CustomEvent('workbench-probe-forge', { detail: {
    'workbench-summary-owner': root, 'workbench-summary-test': root, 'workbench-summary-review': root,
  } })), paths.cwd);
  const checkout = summary.locator('[data-summary-checkout-root]');
  await checkout.waitFor();
  assert.equal(await checkout.getAttribute('data-summary-checkout-root'), paths.cwd);
  assert.match(await checkout.innerText(), /Git checkout/);
  assert.match(await checkout.getAttribute('title'), /shared by multiple sessions/);
  await expand(createdGroup);
  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').waitFor();
  assert.deepEqual(await created.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-summary-created-session')).sort()),
    ['workbench-summary-blank', 'workbench-summary-native'], 'native and Bridge creation evidence merge without duplicate or false positive');
  assert.equal(await created.filter({ hasText: 'Summary failed target' }).count(), 0);
  assert.equal(await created.filter({ hasText: 'Summary user JSON target' }).count(), 0);
  await expand(agents);
  await agents.getByRole('button', { name: /Summary real child/ }).waitFor();
  assert.equal(await agents.locator('.wb-summary-row').count(), 1, 'only the actual child appears as a Subagent');
  await screenshot('summary-context-owner-dark');

  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').click();
  await content('workbench-summary-blank').waitFor();
  await dismissSignIn();
  assert.equal(await page.locator('[data-workbench-summary]').isVisible(), false, 'successful blank root opens without invented first message');

  for (const [id, title] of [['workbench-summary-test', 'Summary test'], ['workbench-summary-review', 'Summary review']]) {
    await open(id, title);
    await projectGroup.getByRole('button', { name: paths.project, exact: true }).waitFor();
    await directory.waitFor();
    assert.equal(await directory.getAttribute('data-summary-working-directory'), paths.cwd);
    await checkout.waitFor();
    assert.equal(await checkout.getAttribute('data-summary-checkout-root'), paths.cwd, 'the shared checkout is intentionally the same across independent ordinary roots');
    assert.match(await checkout.innerText(), /Git checkout/);
    assert.equal(await created.count(), 0, 'same cwd does not imply shared creation links');
    assert.equal(await agents.count(), 0, 'same cwd does not imply shared Subagents');
  }
  await open('workbench-summary-owner', 'Summary owner');
  await expand(createdGroup);
  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').waitFor();
  await fixture('change-directory');
  await page.waitForFunction(expected => document.querySelector('[data-summary-working-directory]')?.getAttribute('data-summary-working-directory') === expected, paths.next);
  await projectGroup.getByRole('button', { name: paths.project, exact: true }).waitFor();
  await screenshot('summary-context-directory-changed');

  await page.reload();
  await page.locator('html[data-dsh-workbench="true"]').waitFor();
  await directory.waitFor();
  assert.equal(await directory.getAttribute('data-summary-working-directory'), paths.next, 'effective cwd survives browser reload');
  await expand(createdGroup);
  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').waitFor();
  await screenshot('summary-context-reload');
  await restart();
  await page.locator('html[data-dsh-workbench="true"]').waitFor();
  await open('workbench-summary-owner', 'Summary owner');
  await directory.waitFor();
  assert.equal(await directory.getAttribute('data-summary-working-directory'), paths.next, 'effective directory replays from durable Host history');
  await projectGroup.getByRole('button', { name: paths.project, exact: true }).waitFor();
  await expand(createdGroup);
  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').waitFor();
  assert.equal(await created.count(), 2, 'success pairing and native relationship recover after Host restart');
  await expand(agents);
  await agents.getByRole('button', { name: /Summary real child/ }).waitFor();
  await page.emulateMedia({ colorScheme: 'light' });
  await screenshot('summary-context-replay-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await fixture('remove-placement');
  await projectGroup.waitFor({ state: 'detached', timeout: 8000 });
  assert.equal(await directory.getAttribute('data-summary-working-directory'), paths.next, 'optional provider removal does not replace cwd');
  assert.equal(await created.count(), 2, 'optional project membership does not own creation evidence');
  await fixture('restore-placement');
  await projectGroup.getByRole('button', { name: paths.project, exact: true }).waitFor({ timeout: 8000 });
  console.log('PASS Summary context: Bridge-only project, effective directory changes, same-cwd independent roots, success-only creation links, blank navigation, native dedup, A→B→A, browser reload, Host replay, light/dark and optional provider removal/restoration.');

  }

  // Create/read a parent only while Workbench's projector is unregistered. This
  // produces a genuinely ready, keyless rc.5 Session cache without changing any
  // cache value or manufacturing a projection payload in the test.
  await page.locator('[data-workbench-panel="plugins"]').click();
  const enabled = page.getByRole('switch', { name: /^Enable (?:DSH Workbench|dsh-workbench)$/ });
  await enabled.click();
  await page.locator('html[data-dsh-workbench]').waitFor({ state: 'detached' });
  await fixture('seed-hot');
  const nativeList = page.locator('[data-slot="sidebar.workspaces"]');
  const cachedNativeRow = nativeList.locator('[data-row-key="session:workbench-summary-cached"]');
  if (!await cachedNativeRow.isVisible()) await nativeList.getByText('Ungrouped', { exact: true }).click();
  await cachedNativeRow.click();
  await content('workbench-summary-cached').waitFor();
  await page.evaluate(() => window.__workbenchSummaryProbe.refresh('workbench-summary-cached'));
  console.log('Hot-enable precondition snapshot:', await page.evaluate(() => {
    const value = window.__workbenchSummaryProbe.projection('workbench-summary-cached');
    return { state: value?.state, keys: Object.keys(value?.values ?? {}) };
  }));
  await page.waitForFunction(() => {
    const value = window.__workbenchSummaryProbe.projection('workbench-summary-cached');
    return value?.state === 'ready' && value.values.workingDirectory && !Object.hasOwn(value.values, 'workbenchCreatedChats');
  });
  console.log('PASS precondition: native rc.5 cache is ready with effective cwd but no workbenchCreatedChats key while projector is disabled.');
  let exactReads = 0;
  let failExactRead = true;
  const intercept = async route => {
    exactReads++;
    if (failExactRead) await route.abort('failed');
    else await route.continue();
  };
  await page.route('**/api/session/projections**', intercept);
  await page.locator('[data-sidebar-scrollport] > nav').getByRole('button', { name: 'Plugins', exact: true }).click();
  await enabled.and(page.locator('[aria-checked="false"]')).click();
  await page.locator('html[data-dsh-workbench="true"]').waitFor();
  await page.locator('[data-workbench-rail]').getByRole('button', { name: /Conversation|对话/, exact: true }).click();
  await open('workbench-summary-cached', 'Summary cached parent');
  await createdGroup.getByText('Creation records are unavailable.', { exact: false }).waitFor();
  assert.ok(exactReads > 0, 'hot enable attempts a real exact projection read despite the ready cache');
  const beforeRetry = exactReads;
  failExactRead = false;
  await createdGroup.getByRole('button', { name: 'Retry', exact: true }).click();
  await summary.locator('[data-summary-created-session="workbench-summary-blank"]').waitFor();
  assert.ok(exactReads > beforeRetry, 'Retry invokes a new exact read, not the ready-cache no-op');
  assert.deepEqual(await created.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-summary-created-session')).sort()),
    ['workbench-summary-blank', 'workbench-summary-native']);
  await page.unroute('**/api/session/projections**', intercept);
  await screenshot('summary-context-hot-enable-retry');
  console.log('PASS hot enable on a real ready/keyless parent restores historical creation links, and failed exact read recovers through a genuinely new Retry request.');
}
