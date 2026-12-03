import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';

const tests = dirname(fileURLToPath(import.meta.url));
const directory = resolve(tests, '..');
const cli = resolve(process.env.DSH_TEST_CLI ?? join(directory, '../../../node_modules/@deepseek-ai/dsh/lib/bin.js'));
const shots = process.env.DSH_TEST_ARTIFACTS && resolve(process.env.DSH_TEST_ARTIFACTS);
const temp = await realpath(await mkdtemp(join(tmpdir(), 'dsh-markdown-host-')));
const home = join(temp, 'home');
const workspace = join(temp, 'workspace');
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
  TMPDIR: process.env.TMPDIR ?? tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT, CI: 'true', NO_COLOR: '1',
  SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2' };
const exec = promisify(execFile);
const run = async (command, args, cwd = temp) => (await exec(command, args, { cwd, env, timeout: 180000 })).stdout;
const dsh = args => run(process.execPath, [cli, ...args]);
const redact = text => text.replace(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g, '[isolated URL]');

let host, closed, browser, page, log = '';
async function startHost() {
  host = spawn(process.execPath, [cli, 'web', '--port', '0', '--no-open'], { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  closed = new Promise(accept => host.once('close', accept));
  let spawnError;
  host.once('error', error => { spawnError = error; });
  for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-30000); });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && host.exitCode === null && host.signalCode === null) {
    if (spawnError) throw spawnError;
    const urls = [...log.matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g)].map(match => new URL(match[0]));
    const url = urls.find(value => value.search) ?? urls[0];
    if (url) {
      try {
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.status < 500) return url;
      } catch { /* The listener may not be ready yet. */ }
    }
    await delay(100);
  }
  throw new Error(`Isolated DSH never became ready:\n${redact(log)}`);
}

async function seed(version) {
  const seedDir = join(temp, 'seed');
  await mkdir(home);
  await mkdir(seedDir);
  await mkdir(join(workspace, 'assets'), { recursive: true });
  const seedName = 'dsh-markdown-host-fixture';
  const seedPkg = { name: seedName, version: '0.0.0', private: true, type: 'module', engines: { dsh: version },
    exports: { '.': './index.mjs', './package.json': './package.json' }, dsh: { bundle: { patch: './cordis.patch.yml' } } };
  await writeFile(join(seedDir, 'package.json'), JSON.stringify(seedPkg));
  await writeFile(join(seedDir, 'cordis.patch.yml'), `- insert:
    - id: ${seedName}:main
      name: ${seedName}
      config:
        path: ${JSON.stringify(workspace)}
`);
  await copyFile(join(tests, 'fixtures/seed.mjs'), join(seedDir, 'index.mjs'));
  const intro = await readFile(join(tests, 'fixtures/reader.txt'), 'utf8');
  const sections = Array.from({ length: 50 }, (_, i) => `## Scroll fixture section ${i + 1}\n\n${'Word wrapping in the rendered document. '.repeat(3).trim()}\n`).join('\n');
  // HTML comments are source-only, giving the two real scrollports different maxima.
  const comments = Array.from({ length: 110 }, (_, i) => `<!-- source-only scroll specimen ${i + 1} -->`).join('\n');
  const original = `${intro}\n${sections}\n${comments}\n`;
  await writeFile(join(workspace, 'reader.md'), original);
  await writeFile(join(workspace, 'second.markdown'), '# Independent Markdown document\n\nThe other document remains in preview.\n');
  await writeFile(join(workspace, 'target.md'), '# Relative target heading\n\nA real sibling file.\n');
  await writeFile(join(workspace, 'plain.txt'), '# Native plain text fixture\n\n**Not rendered as Markdown.**\n');
  await writeFile(join(workspace, 'paged.md'), Array.from({ length: 5103 }, (_, i) => `Page line number ${i + 1}`).join('\n'));
  // A synthetic 48×24 checkerboard at the encoded local path; no image route stub.
  await writeFile(join(workspace, 'assets/fixture image.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAP0lEQVR4nGPYeP4PVmRW9AErorV6hlEHjTpo1EEjzkEDZTEu9aMOGnXQqINGnoMGymJc6kcdNOqgUQeNOAcBAEphLYjJ4uLSAAAAAElFTkSuQmCC', 'base64'));
  await run('pnpm', ['--config.ignore-scripts=true', 'pack', '--pack-destination', temp], seedDir);
  return { original, bundle: join(temp, `${seedName}-0.0.0.tgz`) };
}

const hook = 'data-dsh-markdown-preview';
const nativePreview = '[data-textpreview-state="text"]:visible';
const customPreview = `${nativePreview}[data-document-preview="dsh-markdown-preview/markdown"]`;
const mainName = /^reader\.md(?: |$)/;
const secondName = /^second\.markdown(?: |$)/;
const targetName = /^target\.md(?: |$)/;
const plainName = /^plain\.txt(?: |$)/;
let right;
const body = mode => right.locator(customPreview).locator(`[${hook}="${mode}"]:visible`);
const toggle = name => right.getByRole('button', { name, exact: true });
const tab = name => right.getByRole('tab', { name });
const session = suffix => page.locator(`[data-row-key="session:markdown-fixture-${suffix}"]`);
const line = n => body('source').locator(`[data-dsh-markdown-source-line="${n}"]`);
const selectSession = async suffix => {
  const row = session(suffix);
  if (!await row.isVisible()) {
    const folder = page.getByRole('treeitem', { name: 'workspace', exact: true });
    if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  }
  await row.click();
  await row.and(page.locator('[aria-selected="true"]')).waitFor();
};
const openRight = async () => {
  if (!await right.isVisible()) await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
  await right.waitFor();
};
async function openFile(filename) {
  await openRight();
  const filesTab = tab(/^Files(?: |$)/);
  if (await filesTab.isVisible()) await filesTab.click();
  else await right.getByRole('button', { name: /^Workspace files/ }).click();
  await right.getByRole('complementary', { name: 'Workspace files' }).getByText(filename, { exact: true }).click();
}
async function selected(name) {
  await tab(name).and(page.locator('[aria-selected="true"]')).waitFor();
  assert.equal(await tab(name).count(), 1, 'the native file was not opened as another tab');
}
async function modeIs(mode) {
  await body(mode).waitFor();
  await toggle(mode === 'preview' ? 'View source' : 'View preview').waitFor();
  assert.equal(await right.locator(`[${hook}]:visible`).count(), 1, 'only one body mode is painted');
  assert.equal(await right.getByRole('button', { name: /^View (?:preview|source)$/ }).count(), 1, 'one toggle in the native toolbar');
}
const scrollTop = port => port.evaluate(el => el.scrollTop);
const nextPaint = port => port.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(() => accept()))));
async function scroll(port, y) {
  // Wait for a mode switch or file load's paint before performing a new scroll.
  await nextPaint(port);
  await port.evaluate((el, top) => { el.scrollTop = top; }, y);
  // A browser scroll event records the offset; flush the real event before switching modes.
  await atOffset(port, y, 'document scroll');
}
async function atOffset(port, expected, label) {
  await nextPaint(port);
  const actual = await scrollTop(port);
  assert.ok(Math.abs(actual - expected) <= 1, `${label}: expected y=${expected} ±1 CSS px, got ${actual}`);
}
const screenshot = async name => {
  if (shots) await right.screenshot({ path: join(shots, `${name}.png`) });
};

const nativeTools = ['Open with', 'Read the file again', 'More ways to open', 'Show file tree'];
async function checkNativeChrome() {
  for (const name of nativeTools) await toggle(name).waitFor();
  await toggle('Open with').click();
  await page.getByRole('menuitem').filter({ hasText: /^Markdown$/ }).waitFor();
  await page.keyboard.press('Escape');
  await toggle('Show file tree').click();
  await right.getByRole('complementary', { name: 'Workspace files' }).getByText('reader.md', { exact: true }).waitFor();
  await toggle('Hide file tree').click();
}

async function checkWideTable() {
  const table = body('preview').getByRole('table');
  await table.getByRole('cell', { name: 'rightmost_cell_content', exact: true }).waitFor();
  const sizes = await table.evaluate(node => {
    const wrapper = node.parentElement;
    const pane = node.closest('[data-dsh-markdown-preview]');
    return { table: node.scrollWidth, wrapper: wrapper.clientWidth, pane: pane.clientWidth, paneScroll: pane.scrollWidth,
      overflow: getComputedStyle(wrapper).overflowX };
  });
  assert.ok(sizes.table > sizes.wrapper + 20 && ['auto', 'scroll'].includes(sizes.overflow), JSON.stringify(sizes));
  assert.ok(sizes.paneScroll <= sizes.pane + 1, 'wide table does not widen the document scrollport');
  const offset = await table.evaluate(node => {
    const wrapper = node.parentElement;
    wrapper.scrollLeft = wrapper.scrollWidth;
    const lastCell = node.rows[0].cells[node.rows[0].cells.length - 1];
    return { left: wrapper.scrollLeft, cell: lastCell.getBoundingClientRect().right, edge: wrapper.getBoundingClientRect().right };
  });
  assert.ok(offset.left > 0 && offset.cell <= offset.edge + 1, `the last column is reachable: ${JSON.stringify(offset)}`);
  await table.evaluate(node => { node.parentElement.scrollLeft = 0; });
}

async function checkSource(longLine) {
  await line(1).waitFor();
  for (const [n, literal] of [[1, '---'], [2, 'title: Isolated YAML title'], [7, '# Markdown fixture heading']]) {
    assert.ok((await line(n).textContent()).includes(literal), `line ${n} must retain the Markdown syntax`);
    assert.equal(await line(n).locator('[aria-hidden="true"]').textContent(), String(n));
  }
  const metrics = await line(2).evaluate(el => {
    const value = el.lastElementChild;
    const style = getComputedStyle(value);
    return { fontSize: style.fontSize, lineHeight: style.lineHeight, font: style.fontFamily, height: el.getBoundingClientRect().height };
  });
  assert.deepEqual([metrics.fontSize, metrics.lineHeight, metrics.height], ['12px', '22px', 22], 'source follows Codex 12/22 CSS px at 100%');
  assert.match(metrics.font, /mono|Menlo|Consolas/i);
  assert.ok((await line(longLine).boundingBox()).height > 22, 'long Markdown wraps under the source column');
  assert.ok(await body('source').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && !el.querySelector('[contenteditable="true"]')), 'source wraps without horizontal spill and is read-only');
  const heading = line(7).locator('[data-dsh-mdp-mark="heading"]');
  assert.equal(await heading.textContent(), '# Markdown fixture heading');
  return { ...metrics, headingColor: await heading.evaluate(el => getComputedStyle(el).color),
    plainColor: await line(2).evaluate(el => getComputedStyle(el.lastElementChild).color) };
}

try {
  const version = (await dsh(['--version'])).trim();
  const { original, bundle } = await seed(version);
  const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const artifact = resolve(process.env.DSH_TEST_ARTIFACT ?? join(process.env.DSH_TEST_ARTIFACT_DIR ?? temp, `${pkg.name}-${pkg.version}.tgz`));
  if (!process.env.DSH_TEST_ARTIFACT && !process.env.DSH_TEST_ARTIFACT_DIR) await run('pnpm', ['pack', '--pack-destination', temp], directory);
  const listing = (await run('tar', ['-tzf', artifact])).split('\n');
  for (const file of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'README.md']) assert.ok(listing.includes(`package/${file}`), `${file} missing`);
  await dsh(['plugin', '--profile', 'web', 'add', bundle, artifact, '--ignore-scripts']);
  const url = await startHost();
  browser = await chromium.launch({ headless: true, ...(process.env.DSH_TEST_BROWSER_EXECUTABLE
    ? { executablePath: process.env.DSH_TEST_BROWSER_EXECUTABLE } : { channel: 'chrome' }) });
  console.log(`DSH ${version}; Chromium ${browser.version()}; archive ${artifact}`);
  if (shots) await mkdir(shots, { recursive: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'en-US', colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
  page.setDefaultTimeout(12000);
  await page.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
  const errors = [];
  page.on('pageerror', error => errors.push(redact(error.message)));
  page.on('console', message => {
    if (/slot entry crashed|\[dsh-markdown-preview\]/i.test(message.text())) errors.push(redact(message.text()));
  });
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.goto(url.href);
  await page.getByRole('button', { name: /^(?:Continue|继续)$/ }).click();
  const signIn = page.getByRole('dialog', { name: 'Get started' });
  await signIn.waitFor({ timeout: 3500 }).catch(() => {});
  if (await signIn.isVisible()) await signIn.getByRole('button', { name: 'Close', exact: true }).click();
  right = page.locator('[data-sidebar-right-panel][data-sidebar-right-open]');
  await selectSession('alpha');
  await openFile('reader.md');
  await selected(mainName);
  await modeIs('preview');
  await checkNativeChrome();
  const preview = body('preview');
  const source = body('source');
  await preview.getByRole('heading', { name: 'Markdown fixture heading', level: 1 }).waitFor();
  await preview.locator('pre code').filter({ hasText: 'title: Isolated YAML title' }).waitFor();
  assert.equal(await preview.getByText('strong text', { exact: true }).evaluate(el => el.tagName), 'STRONG');
  const image = preview.getByRole('img', { name: 'Workspace fixture image', exact: true });
  await image.waitFor();
  assert.deepEqual(await image.evaluate(async el => {
    await el.decode();
    return [el.naturalWidth, el.naturalHeight];
  }), [48, 24], 'real local PNG decodes at the fixture size');
  assert.equal(new URL(await image.getAttribute('src'), url).origin, url.origin, 'local image is served by the isolated host');
  await checkWideTable();
  await screenshot('preview-dark-default');
  const initialTabs = await right.getByRole('tab').count();
  await scroll(preview, 510);
  const scrollMaximum = port => port.evaluate(el => Math.max(0, el.scrollHeight - el.clientHeight));
  const previewMax = await scrollMaximum(preview);
  await toggle('View source').press('Space');
  await modeIs('source');
  await selected(mainName);
  assert.equal(await right.getByRole('tab').count(), initialTabs);
  await atOffset(source, 0, 'first source visit');
  const longLine = original.split('\n').findIndex(text => text.startsWith('A long source line:')) + 1;
  const metrics = await checkSource(longLine);
  await screenshot('source-dark-default');
  await scroll(source, 1020);
  await toggle('View preview').click();
  await modeIs('preview');
  await atOffset(preview, 510, 'preview has its own remembered offset');
  await toggle('View source').click();
  await modeIs('source');
  await atOffset(source, 1020, 'source has its own remembered offset');
  await openFile('second.markdown');
  await selected(secondName);
  await modeIs('preview');
  await preview.getByRole('heading', { name: 'Independent Markdown document' }).waitFor();
  await tab(mainName).click();
  await modeIs('source');
  await atOffset(source, 1020, 'first tab retains its source state after visiting another document');
  await selectSession('beta');
  await openFile('reader.md');
  await selected(mainName);
  await modeIs('preview');
  await atOffset(preview, 0, 'same resource in a different session starts its own state');
  await selectSession('alpha');
  await selected(mainName);
  await modeIs('source');
  await atOffset(source, 1020, 'after returning to the original session');
  console.log(`PASS native file tabs, both suffixes, 12/22 CSS px, two scroll offsets and tab/session isolation: ${JSON.stringify(metrics)}`);

  const deep = previewMax + 300;
  assert.ok(await scrollMaximum(source) > deep, 'source-only comments make a deeper scroll offset reachable only in source');
  await scroll(source, deep);
  await toggle('View preview').click();
  await modeIs('preview');
  await atOffset(preview, 510, 'a deeper source offset must not move the shorter preview');
  await toggle('View source').click();
  await modeIs('source');
  await atOffset(source, deep, 'shorter preview must not clamp the saved source position');
  await writeFile(join(workspace, 'reader.md'), '# Shortened content fixture\n');
  await toggle('Read the file again').click();
  await line(1).filter({ hasText: '# Shortened content fixture' }).waitFor();
  await modeIs('source');
  await atOffset(source, 0, 'temporarily shortened content clamps the rendered scroll position');
  await writeFile(join(workspace, 'reader.md'), original.replace('Markdown fixture heading', 'Refreshed isolated Markdown heading'));
  await toggle('Read the file again').click();
  await line(7).filter({ hasText: '# Refreshed isolated Markdown heading' }).waitFor();
  await modeIs('source');
  await atOffset(source, deep, 'restoring the long file returns to the remembered source offset');
  console.log(`PASS source-only depth ${deep} CSS px exceeds preview maximum ${previewMax} CSS px and survives shortening and restoring the file.`);
  await toggle('View preview').click();
  await modeIs('preview');
  await preview.getByRole('heading', { name: 'Refreshed isolated Markdown heading' }).waitFor();
  await scroll(preview, 0);
  await preview.getByRole('link', { name: 'relative document', exact: true })
    .or(preview.getByRole('button', { name: 'relative document', exact: true })).click();
  await selected(targetName);
  await body('preview').getByRole('heading', { name: 'Relative target heading' }).waitFor();
  await openFile('plain.txt');
  await selected(plainName);
  const textFrame = right.locator(nativePreview);
  await textFrame.getByText('# Native plain text fixture', { exact: true }).waitFor();
  assert.equal(await textFrame.locator(`[${hook}]`).count(), 0);
  assert.equal(await right.getByRole('button', { name: /^View (?:preview|source)$/ }).count(), 0, 'plain text keeps the native viewer');
  console.log('PASS native refresh, YAML, real local image, relative Markdown navigation, wide table and unaffected .txt');

  await openFile('paged.md');
  const pagedName = /^paged\.md(?: |$)/;
  await selected(pagedName);
  await modeIs('preview');
  await toggle('View source').click();
  await modeIs('source');
  await line(5000).filter({ hasText: 'Page line number 5000' }).waitFor();
  assert.equal(await line(5001).filter({ hasText: 'Page line number 5001' }).count(), 0, 'second page starts unloaded');
  const more = toggle('Load more');
  await more.waitFor();
  const pageOffset = Math.floor(await scrollMaximum(source)) - 200;
  assert.ok(pageOffset > 100000, 'the first native page has a real deep scroll position');
  await scroll(source, pageOffset);
  const tabCountBeforePaging = await right.getByRole('tab').count();
  await more.click();
  await line(5001).filter({ hasText: 'Page line number 5001' }).waitFor();
  await line(5103).filter({ hasText: 'Page line number 5103' }).waitFor();
  await more.waitFor({ state: 'detached' });
  await selected(pagedName);
  await modeIs('source');
  await atOffset(source, pageOffset, 'appending the second native page preserves the deep source position');
  assert.equal(await right.getByRole('tab').count(), tabCountBeforePaging);
  await tab(pagedName).getByRole('button', { name: 'Close', exact: true }).click();
  console.log(`PASS native Load more appends real file rows 5001–5103 to the same tab and keeps CSS scroll offset ${pageOffset}.`);

  await tab(mainName).click();
  await modeIs('preview');
  await scroll(preview, 0);

  const previewColor = await preview.getByRole('heading', { level: 1 }).evaluate(el => getComputedStyle(el).color);
  const defaultWidth = (await preview.boundingBox()).width;
  await toggle('Fullscreen').click();
  await page.locator('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]').waitFor();
  assert.ok((await preview.boundingBox()).width > defaultWidth + 200, 'native Fullscreen grows the reading pane');
  await screenshot('preview-dark-fullscreen');
  await right.locator('[data-sidebar-right-mode="push"]:visible').click();
  await page.setViewportSize({ width: 900, height: 820 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('body[data-ds-dark-theme]').waitFor({ state: 'detached' });
  await modeIs('preview');
  assert.notEqual(await preview.getByRole('heading', { level: 1 }).evaluate(el => getComputedStyle(el).color), previewColor, 'preview foreground follows the host theme');
  const narrowBox = await preview.boundingBox();
  assert.ok(narrowBox.width < 600 && narrowBox.x >= -1 && narrowBox.x + narrowBox.width <= 901, 'narrow right rail remains inside the viewport');
  const rail = await right.boundingBox();
  for (const name of [...nativeTools, 'View source']) {
    const box = await toggle(name).boundingBox();
    assert.ok(box && box.x >= rail.x - 1 && box.x + box.width <= rail.x + rail.width + 1,
      `${name} stays inside the native right rail at ${rail.width} CSS px`);
  }
  await checkWideTable();
  await screenshot('preview-light-narrow');
  const prose = preview.getByText(/A first paragraph with/);
  const fontSize = () => prose.evaluate(el => getComputedStyle(el).fontSize);
  assert.equal(await fontSize(), '14px');
  // Exercise the host content preference through its CSS token in the isolated page.
  const preference = await page.addStyleTag({ content: 'body { --dsh-content-font-size: 15px !important; }' });
  assert.equal(await fontSize(), '15px');
  await screenshot('preview-light-narrow-content15');
  await toggle('View source').click();
  await modeIs('source');
  // Preview prose follows the host preference; the fixed-size source remains 12/22.
  const lightSource = await line(2).evaluate(el => {
    const style = getComputedStyle(el.lastElementChild);
    return [style.fontSize, style.lineHeight, style.color];
  });
  assert.deepEqual(lightSource.slice(0, 2), ['12px', '22px']);
  assert.notEqual(lightSource[2], metrics.plainColor, 'source foreground also follows the host theme');
  assert.notEqual(await line(7).locator('[data-dsh-mdp-mark="heading"]').evaluate(el => getComputedStyle(el).color), lightSource[2],
    'Markdown heading syntax has an observable highlight in the light theme');
  assert.ok((await line(longLine).boundingBox()).height > 22);
  await scroll(source, 0);
  await screenshot('source-light-narrow');
  await preference.evaluate(el => el.remove());
  console.log(`PASS right rail ${rail.width} CSS px at 900px viewport and ${defaultWidth} CSS px body at 1440px; prose 14/15px, source unchanged at 12/22px.`);
  await page.setViewportSize({ width: 1440, height: 1000 });

  const navs = navigations;
  const originalTabCount = await right.getByRole('tab').count();
  const plugins = page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true });
  await plugins.click();
  const enabled = page.getByRole('switch', { name: /dsh-markdown-preview|Markdown Preview/i });
  await enabled.and(page.locator('[aria-checked="true"]:enabled')).click();
  await enabled.and(page.locator('[aria-checked="false"]:enabled')).waitFor();
  if (!await right.isVisible()) await selectSession('alpha');
  await selected(mainName);
  await right.locator('[data-document-markdown]:visible').getByRole('heading', { name: 'Refreshed isolated Markdown heading' }).waitFor();
  assert.equal(await page.locator(`[${hook}]`).count(), 0, 'disabling removes both the custom body and its styles');
  assert.equal(await right.getByRole('button', { name: /^View (?:preview|source)$/ }).count(), 0);
  assert.equal(await right.getByRole('tab').count(), originalTabCount);
  assert.equal(navigations, navs, 'native hot disable falls back without reloading');
  await screenshot('native-fallback-light');
  assert.deepEqual(errors, []);
  console.log('PASS light/dark native rail, default/fullscreen/narrow width, and native Markdown fallback in the original tab on hot disable; no slot/page errors');
  assert.notEqual(metrics.headingColor, metrics.plainColor, 'Markdown heading syntax has an observable highlight in the dark theme');
} catch (error) {
  if (page && shots) await page.screenshot({ path: join(shots, 'failure.png'), timeout: 5000 }).catch(() => {});
  if (page) console.error(redact((await page.locator('body').ariaSnapshot({ timeout: 2000 }).catch(() => '')).slice(0, 6000)));
  if (log) console.error(redact(log));
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    if (host) {
      let timer;
      if (host.exitCode === null && host.signalCode === null) {
        host.kill('SIGTERM');
        timer = setTimeout(() => host.kill('SIGKILL'), 5000);
      }
      try { await closed; } finally { clearTimeout(timer); }
    }
    assert.equal(await realpath(temp), temp);
    assert.match(temp, /[/\\]dsh-markdown-host-[^/\\]+$/);
    await rm(temp, { recursive: true, force: true });
  }
}
