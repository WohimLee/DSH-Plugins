// Real Git + official public Forge service proof. No fake forgePanel, HTTP diff
// routes, model turns, external remotes, global Git config, or daily profile.
// Run: DSH_TEST_ARTIFACT=/absolute/dsh-workbench.tgz node tests/real-changes-host.mjs
// Optional DSH_TEST_ARTIFACTS saves the real service JSON and UI screenshot.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { stringify } from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const cli = resolve(process.env.DSH_TEST_CLI ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js'));
const cliRequire = createRequire(await realpath(cli));
const publicForge = cliRequire.resolve('@deepseek-ai/dsh-experimental-client-ui-forge');
const { ForgePanelController } = await import(pathToFileURL(publicForge));
assert.equal(typeof ForgePanelController, 'function', 'public package exports the real service');
const artifact = process.env.DSH_TEST_ARTIFACT && resolve(process.env.DSH_TEST_ARTIFACT);
const temp = await mkdtemp(join(tmpdir(), 'dsh-real-changes-'));
const home = join(temp, 'isolated-profile');
const repo = join(temp, 'real-repo');
await mkdir(home); await mkdir(repo);
// Do not inherit account keys, DSH profile paths, telemetry, or proxy settings.
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
  TMPDIR: process.env.TMPDIR ?? tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT,
  CI: 'true', NO_COLOR: '1', npm_config_offline: 'true', DSH_PERMISSION_MODE: 'danger-full-access',
  DSH_TELEMETRY_MODE: 'OFF', SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(temp, 'no-global-git-config') };
const children = new Set();
function run(command, args, cwd = temp) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-50000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); children.delete(child);
      code === 0 ? accept(output) : reject(new Error(`${command} ${args.join(' ')} exited ${code}\n${output}`)); });
  });
}
const command = args => run(process.execPath, [cli, ...args]);
const git = args => run('git', ['-c', 'user.name=Real Diff Test', '-c', 'user.email=real-diff@example.invalid',
  '-c', 'core.hooksPath=/dev/null', ...args], repo);
async function waitFor(read, label, ms = 60000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await read(); if (value) return value;
    await new Promise(accept => setTimeout(accept, 100));
  }
  throw new Error(`Timeout: ${label}`);
}
let host, browser;
let hostLog = '';
let report;
try {
  await git(['init', '--initial-branch=main']);
  const typescriptFixture = value => [
    'export const configuration = {',
    '  /* 中文说明：保留跨行注释',
    '     const fake = "comment, not code"; */',
    `  title: "${value}",`,
    '  literal: "<img src=x onerror=globalThis.__unsafeDiff=1>",',
    '};',
    'export function ready(): boolean { return true; }',
    '',
  ].join('\n');
  const markdownFixture = title => [
    `# ${title}`, '',
    '中文说明与 [documentation](https://example.invalid/docs) 链接。',
    'Use `configuration.title` without rendering HTML.',
    '',
  ].join('\n');
  await writeFile(join(repo, 'committed.ts'), typescriptFixture('before'));
  await writeFile(join(repo, 'staged.md'), markdownFixture('Before heading'));
  for (const name of ['unstaged.txt', 'mixed.txt']) await writeFile(join(repo, name), `${name}: before\n`);
  for (let index = 0; index < 22; index++) await writeFile(join(repo, `large-${String(index).padStart(2, '0')}.txt`), 'before\n');
  await git(['add', '.']); await git(['commit', '-m', 'base']);
  const baseSha = (await git(['rev-parse', 'HEAD'])).trim();
  await git(['switch', '-c', 'feature/real-compact-preview']);
  await writeFile(join(repo, 'committed.ts'), typescriptFixture('branch change'));
  await git(['add', 'committed.ts']); await git(['commit', '-m', 'tracked branch change']);
  const headSha = (await git(['rev-parse', 'HEAD'])).trim();
  // A local remote-tracking ref supplies automatic comparison without a URL or fetch.
  await git(['remote', 'add', 'origin', join(temp, 'never-contacted-local-origin')]);
  await git(['update-ref', 'refs/remotes/origin/main', baseSha]);
  await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  await writeFile(join(repo, 'staged.md'), markdownFixture('Updated heading'));
  await writeFile(join(repo, 'mixed.txt'), 'mixed.txt: index version\n');
  await git(['add', 'staged.md', 'mixed.txt']);
  await writeFile(join(repo, 'mixed.txt'), 'mixed.txt: working tree version\n');
  await writeFile(join(repo, 'unstaged.txt'), 'unstaged.txt: unstaged change\n');
  for (let index = 0; index < 22; index++) await writeFile(join(repo, `large-${String(index).padStart(2, '0')}.txt`), 'after\n');
  const status = await git(['status', '--porcelain=v1']);
  assert.match(status, /MM mixed.txt/);
  assert.match(status, /M  staged.md/);
  assert.match(status, / M unstaged.txt/);
  const runtimeVersion = (await command(['--version'])).trim();
  if (artifact) await command(['plugin', '--profile', 'web', 'add', artifact]);
  const probe = join(temp, 'real-service-probe.mjs');
  const output = join(temp, 'real-service-results.json');
  await writeFile(probe, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { ForgePanelController } from ${JSON.stringify(pathToFileURL(publicForge).href)};
export const inject = ['workspaceController', 'sessionController', 'agents', 'forgePanel'];
export async function apply(ctx) {
  try {
    assert.ok(ctx.forgePanel instanceof ForgePanelController, 'official public service, not a test substitute');
    const { workspace } = await ctx.workspaceController.create({ path: ${JSON.stringify(repo)} });
    const sessionId = 'real-compact-preview';
    await ctx.sessionController.create({ workspaceId: workspace.workspaceId, sessionId });
    const session = ctx.agents.get(sessionId).session;
    // Populate a completed local history without sending an inbox/model request.
    session.append([['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }]]);
    await ctx.sessionController.rename({ sessionId, title: 'Real Git compact preview' });
    const signal = AbortSignal.timeout(45000);
    const scopes = {
      automatic: { kind: 'branch', base: null, commits: null },
      named: { kind: 'branch', base: 'refs/heads/main', commits: null },
      commit: { kind: 'branch', base: 'refs/heads/main', commits: { from: ${JSON.stringify(headSha)}, to: ${JSON.stringify(headSha)} } },
      uncommitted: { kind: 'uncommitted' }, staged: { kind: 'staged' }, unstaged: { kind: 'unstaged' },
    };
    const diffs = {};
    for (const [key, scope] of Object.entries(scopes)) diffs[key] = await ctx.forgePanel.localDiff(session, scope, signal);
    const names = diff => diff.files.map(file => file.path).sort();
    const large = Array.from({ length: 22 }, (_, index) => 'large-' + String(index).padStart(2, '0') + '.txt');
    assert.deepEqual(names(diffs.automatic), ['committed.ts', ...large, 'mixed.txt', 'staged.md', 'unstaged.txt'].sort());
    assert.deepEqual(names(diffs.named), names(diffs.automatic));
    assert.deepEqual(names(diffs.commit), ['committed.ts']);
    assert.deepEqual(names(diffs.staged), ['mixed.txt', 'staged.md']);
    assert.deepEqual(names(diffs.unstaged), [...large, 'mixed.txt', 'unstaged.txt'].sort());
    assert.deepEqual(names(diffs.uncommitted), [...large, 'mixed.txt', 'staged.md', 'unstaged.txt'].sort());
    const expectedCounts = { automatic: 26, named: 26, commit: 1, staged: 2, unstaged: 24, uncommitted: 25 };
    for (const [key, diff] of Object.entries(diffs)) {
      assert.equal(diff.omitted, 0);
      assert.equal(diff.files.length, expectedCounts[key]);
      assert.equal(diff.files.reduce((sum, file) => sum + file.additions, 0), expectedCounts[key]);
      assert.equal(diff.files.reduce((sum, file) => sum + file.deletions, 0), expectedCounts[key]);
      assert.ok(diff.files.every(file => file.status === 'modified' && !file.untracked && file.hunks.length > 0));
    }
    const mixed = key => diffs[key].files.find(file => file.path === 'mixed.txt').hunks.flatMap(hunk => hunk.lines);
    assert.ok(mixed('staged').includes('+mixed.txt: index version'));
    assert.ok(mixed('unstaged').includes('-mixed.txt: index version'));
    assert.ok(mixed('unstaged').includes('+mixed.txt: working tree version'));
    const bases = await ctx.forgePanel.diffBases(session, null, '', signal);
    assert.ok(bases.local.some(branch => branch.ref === 'refs/heads/main'));
    const commits = await ctx.forgePanel.localCommits(session, null, 'refs/heads/main', signal);
    assert.equal(commits.commits.length, 1);
    assert.equal(commits.commits[0].sha, ${JSON.stringify(headSha)});
    await writeFile(${JSON.stringify(output)}, JSON.stringify({ ok: true, sessionId, workspaceId: workspace.workspaceId,
      service: ctx.forgePanel.constructor.name, scopes, diffs, bases, commits }, null, 2));
  } catch (error) { await writeFile(${JSON.stringify(output)}, JSON.stringify({ ok: false, error: error.stack })); }
}
`);
  const patch = join(temp, 'real-forge.patch.yml');
  await writeFile(patch, stringify([
    { id: 'session-telemetry-otel', disabled: true }, { id: 'desktop-product-telemetry', disabled: true },
    { id: 'session-title-llm', disabled: true }, { id: 'llm-deepseek-account', disabled: true },
    { insert: [
      { id: 'real-forge', name: '@deepseek-ai/dsh-experimental-forge' },
      { id: 'real-forge-session', name: '@deepseek-ai/dsh-experimental-forge-session' },
      { id: 'real-forge-panel', name: '@deepseek-ai/dsh-experimental-client-ui-forge' },
      { id: 'real-service-proof', name: pathToFileURL(probe).href },
    ] },
  ]));
  host = spawn(process.execPath, [cli, 'web', '--patch', patch, '--port', '0', '--no-open'],
    { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(host);
  const closed = new Promise(accept => host.once('close', accept));
  host.closed = closed;
  for (const stream of [host.stdout, host.stderr]) stream.on('data', data => { hostLog = (hostLog + data).slice(-70000); });
  report = await waitFor(async () => {
    if (host.exitCode !== null) throw new Error(`Host exited ${host.exitCode}\n${hostLog}`);
    try { return JSON.parse(await readFile(output, 'utf8')); } catch { return null; }
  }, 'official Forge service output');
  assert.ok(report.ok, report.error);
  report = { ...report, runtimeVersion, publicForge, baseSha, headSha, status, artifact,
    network: 'No network remotes/fetch/model requests; telemetry/title LLM disabled; package installation offline' };
  console.log('REAL_FORGE_SERVICE', JSON.stringify(Object.fromEntries(Object.entries(report.diffs).map(([key, diff]) =>
    [key, { base: diff.base, files: diff.files.length, added: diff.files.reduce((sum, file) => sum + file.additions, 0),
      deleted: diff.files.reduce((sum, file) => sum + file.deletions, 0), omitted: diff.omitted }]))));
  if (process.env.DSH_TEST_ARTIFACTS) {
    await mkdir(process.env.DSH_TEST_ARTIFACTS, { recursive: true });
    await writeFile(join(process.env.DSH_TEST_ARTIFACTS, 'real-forge-service.json'), JSON.stringify(report, null, 2));
  }
  if (artifact) {
    const url = await waitFor(async () => {
      const urls = [...hostLog.matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g)].map(match => new URL(match[0]));
      const candidate = urls.find(value => value.search) ?? urls[0];
      if (!candidate) return null;
      try { const response = await fetch(candidate, { signal: AbortSignal.timeout(1000) }); await response.body?.cancel(); return response.status < 500 && candidate.href; } catch { return null; }
    }, 'isolated host URL');
    browser = await chromium.launch({ headless: true, ...(process.env.DSH_TEST_BROWSER_EXECUTABLE
      ? { executablePath: process.env.DSH_TEST_BROWSER_EXECUTABLE } : { channel: 'chrome' }) });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'en-US', colorScheme: 'dark',
      deviceScaleFactor: process.env.DSH_TEST_ARTIFACTS ? 2 : 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.goto(url);
    await page.locator('html[data-dsh-workbench="true"]').waitFor();
    const preview = page.getByRole('button', { name: /Continue|继续/, exact: true });
    await preview.waitFor({ state: 'visible' });
    await preview.click();
    const signIn = page.getByRole('dialog').filter({ hasText: 'Get started' });
    await signIn.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await signIn.isVisible()) await signIn.getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('[data-row-key="session:real-compact-preview"]').click();
    // Open through the actual Summary checkout entry, never a test-only client provider.
    const summary = page.getByRole('button', { name: /summary/i });
    await summary.waitFor({ state: 'visible' });
    if (await summary.getAttribute('aria-expanded') !== 'true') await summary.click();
    const changes = page.locator('[data-workbench-summary]');
    await changes.waitFor({ state: 'visible', timeout: 15000 });
    const button = changes.locator('[data-summary-checkout-root]');
    await button.click();
    const compact = page.locator('[data-wb-compact-changes]');
    await compact.waitFor({ state: 'visible' });
    await compact.locator('[data-compact-file="committed.ts"]').waitFor();
    const allFiles = compact.getByRole('combobox', { name: 'All files', exact: true });
    assert.equal(await allFiles.locator('option').count(), 26);
    assert.equal(await compact.locator('[data-compact-file]').count(), 1, '>20 files renders just one real file at a time');
    await allFiles.selectOption('unstaged.txt');
    await compact.locator('[data-compact-file="unstaged.txt"]').waitFor();
    const text = await compact.innerText();
    assert.match(text, /\+26/); assert.match(text, /[−-]26/);
    const snapshots = { automatic: text };
    const comparison = compact.locator('.wb-compact-comparison');
    await comparison.locator('summary').click();
    await waitFor(async () => await compact.getByRole('combobox', { name: 'Base', exact: true }).locator('option[value="refs/heads/main"]').count(), 'real named base option');
    await compact.getByRole('combobox', { name: 'Base', exact: true }).selectOption('refs/heads/main');
    await waitFor(async () => (await compact.locator('.wb-compact-identity').textContent()).endsWith('→ main'), 'named base result');
    snapshots.named = await compact.innerText();
    await compact.getByRole('combobox', { name: 'Commits', exact: true }).selectOption(headSha);
    await waitFor(async () => await compact.locator('[data-compact-file]').count() === 1 && await allFiles.count() === 0,
      'real selected commit renders directly without small-comparison file navigation');
    assert.equal(await compact.locator('.wb-compact-toolbar .wb-compact-counts').textContent(), '+1 −1');
    await compact.locator('[data-compact-file="committed.ts"]').waitFor();
    snapshots.commit = await compact.innerText();
    for (const [scope, count] of [['staged', 2], ['unstaged', 24], ['uncommitted', 25]]) {
      await compact.getByRole('combobox', { name: 'Comparison', exact: true }).selectOption(scope);
      await waitFor(async () => count > 20 ? await allFiles.locator('option').count() === count
        : await compact.locator('[data-compact-file]').count() === count && await allFiles.count() === 0, `${scope} real UI count`);
      const counts = await compact.locator('.wb-compact-toolbar .wb-compact-counts').textContent();
      assert.equal(counts, `+${count} −${count}`);
      snapshots[scope] = await compact.innerText();
    }
    await compact.getByRole('combobox', { name: 'Comparison', exact: true }).selectOption('branch');
    await waitFor(async () => await allFiles.locator('option').count() === 26, 'restore full real branch');
    await comparison.locator('summary').click();
    await allFiles.selectOption('committed.ts');
    const realTs = compact.locator('[data-compact-file="committed.ts"]');
    await realTs.locator('code[data-language="typescript"][data-wb-syntax] span[style]').first().waitFor({ state: 'attached' });
    const tsLines = await realTs.locator('.wb-compact-code code').allTextContents();
    assert.deepEqual(tsLines, [
      'export const configuration = {', '  /* 中文说明：保留跨行注释',
      '     const fake = "comment, not code"; */', '  title: "before",', '  title: "branch change",',
      '  literal: "<img src=x onerror=globalThis.__unsafeDiff=1>",', '};',
      'export function ready(): boolean { return true; }',
    ], 'real Git TS hunk text is preserved exactly after native tokenization');
    const commentColors = await realTs.locator('.wb-compact-code code').evaluateAll(codes =>
      codes.slice(1, 3).map(code => [...new Set([...code.querySelectorAll('span[style]')]
        .filter(span => span.textContent.trim()).map(span => getComputedStyle(span).color))]));
    assert.equal(commentColors[0].length, 1);
    assert.deepEqual(commentColors[0], commentColors[1], 'real Git multiline comment retains grammar state across lines');
    assert.equal(await realTs.locator('.wb-compact-code img, .wb-compact-code script, .wb-compact-code iframe').count(), 0);
    assert.equal(await page.evaluate(() => window.__unsafeDiff), undefined);
    // Keep the 26-file Git/count contract unchanged: measure the actual returned
    // fixture rather than inventing richer UI-only diff data for a screenshot.
    const visual = {};
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await page.locator('body[data-ds-dark-theme]').waitFor({ state: colorScheme === 'dark' ? 'attached' : 'detached' });
      const measured = await compact.evaluate(panel => {
        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = color => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
          return Array.from(context.getImageData(0, 0, 1, 1).data); };
        const surface = element => {
          const layers = []; for (let node = element; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
          context.clearRect(0, 0, 1, 1);
          for (const layer of layers.reverse()) { context.fillStyle = layer; context.fillRect(0, 0, 1, 1); }
          return Array.from(context.getImageData(0, 0, 1, 1).data);
        };
        const contrast = (foreground, background) => {
          const luminance = rgb => rgb.slice(0, 3).reduce((sum, value, index) => {
            const channel = value / 255; return sum + [0.2126, 0.7152, 0.0722][index] *
              (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
          }, 0);
          const ink = foreground.slice(0, 3).map((channel, index) =>
            (channel * foreground[3] + background[index] * (255 - foreground[3])) / 255);
          const values = [luminance(ink), luminance(background)].sort((a, b) => b - a);
          return (values[0] + .05) / (values[1] + .05);
        };
        const type = selector => { const style = getComputedStyle(panel.querySelector(selector));
          return [style.fontSize, style.lineHeight, style.fontFamily.includes('monospace')]; };
        const palette = selector => { const element = panel.querySelector(selector); const style = getComputedStyle(element);
          const text = rgba(style.color), background = surface(element); return { text, surface: background, contrast: contrast(text, background) }; };
        const checkbox = panel.querySelector('.wb-compact-viewed input');
        const eye = checkbox.closest('label').getBoundingClientRect();
        return { viewport: [innerWidth, innerHeight], deviceScaleFactor: devicePixelRatio,
          typography: { code: type('.wb-compact-code code'), gutter: type('.wb-compact-number'),
            title: type('.wb-compact-path').slice(0, 2), toolbar: type('.wb-compact-toolbar').slice(0, 2) },
          code: [...panel.querySelectorAll('.wb-compact-code code')].map(code => {
            const text = rgba(getComputedStyle(code).color), background = surface(code);
            return { text, surface: background, contrast: contrast(text, background) };
          }),
          added: palette('.wb-compact-toolbar .wb-compact-counts b'), deleted: palette('.wb-compact-toolbar .wb-compact-counts em'),
          nativeCheckbox: { opacity: getComputedStyle(checkbox).opacity, width: eye.width, height: eye.height },
          unifiedRows: [...panel.querySelectorAll('.wb-compact-diff tr[data-line]')].map(row =>
            ({ numbers: row.querySelectorAll('.wb-compact-number').length, cells: row.cells.length,
              visibleCells: [...row.cells].filter(cell => getComputedStyle(cell).display !== 'none').length,
              gutterWidth: row.querySelector('.wb-compact-number').getBoundingClientRect().width,
              codeInset: getComputedStyle(row.querySelector('.wb-compact-code')).paddingLeft })),
          tokens: [...panel.querySelectorAll('code[data-wb-syntax] span[style]')].map(span => ({ text: span.textContent,
            color: getComputedStyle(span).color })),
          status: panel.querySelector('.wb-compact-status')?.textContent,
          rawHunks: [...panel.querySelectorAll('.wb-compact-sr')].filter(node => node.textContent.startsWith('@@')).map(node => {
            const style = getComputedStyle(node); return { clip: style.clipPath, width: node.getBoundingClientRect().width };
          }) };
      });
      assert.deepEqual(measured.typography, { code: ['12px', '20px', true], gutter: ['12px', '20px', true],
        title: ['13px', '20px'], toolbar: ['13px', '20px'] }, `${colorScheme}: real service diff computed typography`);
      assert.ok(measured.code.length >= 2 && measured.code.every(code => code.contrast >= 4.5),
        `${colorScheme}: every actual real-service code line has at least 4.5:1 body contrast`);
      assert.equal(measured.nativeCheckbox.opacity, '0', `${colorScheme}: no painted native checkbox beside the eye`);
      assert.ok(Math.min(measured.nativeCheckbox.width, measured.nativeCheckbox.height) >= 24);
      assert.ok(measured.unifiedRows.length >= 2 && measured.unifiedRows.every(row => row.numbers === 1 && row.cells === 3 &&
        row.visibleCells === 2 && row.gutterWidth === 44 && row.codeInset === '12px'),
      `${colorScheme}: real-service Unified paints a 44px number gutter and 12px code inset, no separate sign column`);
      assert.ok(new Set(measured.tokens.map(token => token.color)).size >= 3,
        `${colorScheme}: actual TS source has multiple native syntax colors`);
      assert.equal(measured.status, 'M↓', `${colorScheme}: modified file header includes the down-arrow status`);
      assert.ok(measured.rawHunks.length > 0 && measured.rawHunks.every(hunk => hunk.clip === 'inset(50%)' && hunk.width <= 1),
        `${colorScheme}: real-service raw @@ ranges are clipped screen-reader text`);
      visual[colorScheme] = measured;
      if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({
        path: join(process.env.DSH_TEST_ARTIFACTS, `real-compact-preview-${colorScheme}.png`), fullPage: true });
      await allFiles.selectOption('staged.md');
      const realMd = compact.locator('[data-compact-file="staged.md"]');
      await realMd.locator('code[data-language="markdown"][data-wb-syntax] span[style]').first().waitFor({ state: 'attached' });
      assert.deepEqual(await realMd.locator('.wb-compact-code code').allTextContents(), [
        '# Before heading', '# Updated heading', '',
        '中文说明与 [documentation](https://example.invalid/docs) 链接。',
        'Use `configuration.title` without rendering HTML.',
      ], `${colorScheme}: real Git Markdown headings, link and inline-code source remain literal diff text`);
      const markdownTokens = await realMd.locator('code[data-wb-syntax] span[style]').evaluateAll(spans => spans.map(span =>
        ({ text: span.textContent, color: getComputedStyle(span).color })));
      assert.ok(new Set(markdownTokens.map(token => token.color)).size >= 2,
        `${colorScheme}: Markdown headings and links receive actual native token colors`);
      assert.equal(await realMd.locator('.wb-compact-code a, .wb-compact-code h1').count(), 0,
        'Markdown diff source is highlighted, never rendered as a document');
      visual[colorScheme].markdownTokens = markdownTokens;
      if (process.env.DSH_TEST_ARTIFACTS) await page.screenshot({
        path: join(process.env.DSH_TEST_ARTIFACTS, `real-compact-markdown-${colorScheme}.png`), fullPage: true });
      await allFiles.selectOption('committed.ts');
      await realTs.waitFor();
    }
    report.ui = { text, snapshots, visual, errors, largeFileWindow: { totalFiles: 26, renderedFiles: 1 } };
    assert.deepEqual(errors, []);
    if (process.env.DSH_TEST_ARTIFACTS) {
      await page.screenshot({ path: join(process.env.DSH_TEST_ARTIFACTS, 'real-compact-preview.png'), fullPage: true });
      await writeFile(join(process.env.DSH_TEST_ARTIFACTS, 'real-forge-service.json'), JSON.stringify(report, null, 2));
    }
    console.log('REAL_COMPACT_UI', JSON.stringify(report.ui));
  }
  console.log(`PASS official Forge ${runtimeVersion}: real tracked Git changes, named/automatic base, selected commit, staged/unstaged, and 26-file comparison`);
} catch (error) {
  console.error(hostLog.replace(/([?&]token=)[^&\s]+/g, '$1[redacted]'));
  throw error;
} finally {
  await browser?.close();
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await (child.closed ?? new Promise(accept => child.once('close', accept)));
      clearTimeout(timer);
    }
  }
  // Resolve and check the unique owned path before recursive cleanup.
  const owned = await realpath(temp);
  assert.ok(relative(await realpath(tmpdir()), owned).startsWith('dsh-real-changes-'));
  await rm(owned, { recursive: true, force: true });
}
