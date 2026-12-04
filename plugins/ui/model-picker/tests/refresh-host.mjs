import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { refreshFixture } from './refresh-fixture.mjs';

// Supply already-built tarballs; this runner deliberately never builds or packs
// the working tree. Example:
// DSH_REFRESH_BASELINE=/.../0.2.8.tgz DSH_REFRESH_CANDIDATE=/.../candidate.tgz \
// DSH_TEST_ARTIFACTS=/.../evidence node tests/refresh-host.mjs
const directory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(directory, '../../..');
const cli = resolve(process.env.DSH_TEST_CLI ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js'));
const artifacts = resolve(process.env.DSH_TEST_ARTIFACTS ?? join(tmpdir(), `dsh-refresh-evidence-${Date.now()}`));
const exec = promisify(execFile);
const resources = ['catalog', 'connection', 'desktop', 'api', 'account', 'deepseek'];
const a = 'codex-account-fixture-a', b = 'codex-account-fixture-b';
await mkdir(artifacts, { recursive: true });
const results = { hostVersion: '', conditions: 'real DSH main slot; synthetic isolated HOME; deferred Client remote boundaries', runs: [] };
results.hostVersion = (await exec(process.execPath, [cli, '--version'])).stdout.trim();
assert.equal(results.hostVersion, '0.2.2-rc.5');

async function run(label, tarball) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-refresh-host-'));
  const ownedTemp = await realpath(temp);
  assert.ok(ownedTemp.includes('/dsh-refresh-host-'));
  const home = join(temp, 'home'), fixture = join(temp, 'package'), evidence = join(artifacts, label);
  await mkdir(home); await mkdir(fixture); await mkdir(evidence, { recursive: true });
  const eventFile = join(temp, 'host-event.json');
  await writeFile(eventFile, '{}');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
    DSH_REFRESH_EVENT_FILE: eventFile,
    TMPDIR: process.env.TMPDIR ?? tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT,
    CI: 'true', NO_COLOR: '1', NO_PROXY: '*', DEEPSEEK_API_KEY: 'fixture-key' };
  const command = async (binary, args, cwd = temp) => (await exec(binary, args, { cwd, env, timeout: 180000 })).stdout;
  let host, closed, browser, page, log = '';
  const record = { label, tarball: resolve(tarball), sha256: createHash('sha256').update(await readFile(tarball)).digest('hex'), assertions: [], snapshots: {} };
  results.runs.push(record);
  const platform = createServer((request, response) => {
    const path = request.url?.split('?')[0];
    const value = path === '/api/v0/users/get_user_summary' ? { normal_wallets: [], bonus_wallets: [] }
      : path === '/auth-api/v0/users/current' ? { id: 'refresh-fixture', email: '', id_profile: { name: 'Refresh fixture' } }
        : { notifications: [], next_poll_after: 600 };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: value } }));
  });
  const checkpoint = async name => {
    record.snapshots[name] = await page.evaluate(() => ({
      at: performance.now(), bridge: window.__refreshFixture.snapshot(),
      status: [...document.querySelectorAll('.dsh-model-refresh-status')].map(node => ({ phase: node.dataset.phase, text: node.textContent })),
      header: document.querySelector('.dsh-model-management-header')?.textContent,
      models: [...document.querySelectorAll('[data-model-catalog]')].map(node => node.textContent),
    }));
    await page.screenshot({ path: join(evidence, `${name}.png`) });
  };
  try {
    await new Promise(accept => platform.listen(0, '127.0.0.1', accept));
    const origin = `http://127.0.0.1:${platform.address().port}`;
    await writeFile(join(home, '.credentials.yaml'), `version: 1\nrefs: {}\nrecords:\n  deepseek-account-platform/default:\n    kind: grant\n    payload:\n      version: 1\n      token: synthetic-dsh-grant\n      issuer: ${origin}\n`, { mode: 0o600 });
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'dsh-refresh-fixture', version: '0.0.0', type: 'module',
      main: './index.js', exports: { '.': './index.js', './client': './client.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web',
        inject: ['@deepseek-ai/dsh-api-remotes', 'dsh-model-picker'] } } }));
    await writeFile(join(fixture, 'index.js'), `import { watch, readFile } from 'node:fs';
export function apply(ctx) {
  let last = 0;
  ctx.effect(() => {
    const watcher = watch(process.env.DSH_REFRESH_EVENT_FILE, () => readFile(process.env.DSH_REFRESH_EVENT_FILE, 'utf8', (error, text) => {
      if (error) return;
      let command; try { command = JSON.parse(text); } catch { return; }
      if (command.id > last && command.event === 'llm/models-updated') {
        last = command.id; ctx.emit('llm/models-updated', 'qoder');
      }
    }));
    return () => watcher.close();
  });
}\n`);
    await writeFile(join(fixture, 'cordis.patch.yml'), '- insert:\n    - id: dsh-refresh-fixture:main\n      name: dsh-refresh-fixture\n');
    await writeFile(join(fixture, 'client.js'), `window.__ModuleLoader__.load({id:'dsh-refresh-fixture',factory:${refreshFixture.toString()}});\n`);
    await command('tar', ['-czf', join(temp, 'fixture.tgz'), 'package']);
    await command(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', resolve(tarball), join(temp, 'fixture.tgz'), '--ignore-scripts']);
    const patch = join(temp, 'patch.yml');
    await writeFile(patch, `- id: deepseek-account\n  config:\n    platformOrigin: ${origin}\n    harnessOrigin: ${origin}\n    allowLoopbackHttp: true\n- id: llm-deepseek-account\n  config:\n    baseURL: ${origin}/anthropic\n- id: llm-deepseek\n  config:\n    baseURL: http://127.0.0.1:9\n`);
    host = spawn(process.execPath, [cli, 'web', '--patch', patch, '--port', '0', '--no-open'], { cwd: temp, env });
    closed = new Promise(accept => host.on('close', accept));
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-60000); });
    let url;
    for (let attempt = 0; attempt < 150 && host.exitCode === null; attempt++) {
      url = [...log.matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/g)].map(match => new URL(match[0])).find(value => value.search);
      if (url) break;
      await delay(200);
    }
    assert.ok(url, log);
    browser = await chromium.launch(process.env.DSH_TEST_BROWSER_EXECUTABLE
      ? { executablePath: process.env.DSH_TEST_BROWSER_EXECUTABLE } : { channel: 'chrome' });
    record.browserVersion = browser.version();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, locale: 'en-US', colorScheme: 'dark' });
    const errors = [];
    record.console = [];
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) record.console.push(message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    record.errors = errors;
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.goto(url.href);
    await page.getByRole('button', { name: /Continue|继续/, exact: true }).click({ timeout: 15000 });
    const welcome = page.getByRole('dialog').filter({ hasText: 'Get started' });
    await welcome.waitFor({ timeout: 2500 }).catch(() => {});
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Close', exact: true }).click();
    await page.waitForFunction(() => !!window.__refreshFixture);
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.__refreshFixture[method](...args), { method, args });
    const release = (key, mode = 'success', value, provider, ids) => bridge('release', key, mode, value, provider, ids);
    let eventId = 0;
    const emitModels = async () => {
      const before = (await bridge('snapshot')).events.filter(item => item.key === 'host:models-updated').length;
      await writeFile(eventFile, JSON.stringify({ id: ++eventId, event: 'llm/models-updated' }));
      await page.waitForFunction(before => window.__refreshFixture.snapshot().events.filter(item => item.key === 'host:models-updated').length > before, before);
    };
    const waitPending = key => page.waitForFunction(key => window.__refreshFixture.snapshot().pending.some(item => item.key === key), key);
    const flushUsage = async () => { await release('usage:read'); await release('usage:readResult'); };
    const management = page.getByRole('main', { name: 'Model management' });
    const refresh = management.locator('.dsh-model-management-header button').filter({ hasText: /Refresh/ });
    const phase = () => management.locator('.dsh-model-refresh-status').getAttribute('data-phase');
    const waitPhase = expected => page.waitForFunction(expected => document.querySelector('.dsh-model-refresh-status')?.dataset.phase === expected, expected);
    await bridge('arm', 'first');
    await page.getByRole('button', { name: 'Model management', exact: true }).click();
    for (const key of resources) await waitPending(key);
    await checkpoint('all-six-pending');
    await release('catalog');
    // Two animation frames measure a committed render, not arbitrary elapsed time.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const visibleBeforeSlow = await management.locator('[data-model-catalog="codex"]').count();
    assert.equal(visibleBeforeSlow, label === 'baseline' ? 0 : 1,
      'catalog must be withheld in old batch and independently committed in candidate while five resources remain deferred');
    record.assertions.push(`catalog-before-five-slow=${visibleBeforeSlow}`);
    await checkpoint('catalog-released-five-still-pending');
    for (const key of resources.slice(1)) await release(key);
    await management.locator('[data-model-catalog="codex"]').waitFor();
    await waitPending(label === 'baseline' ? 'usage:read' : 'usage:readResult');
    await flushUsage();
    await refresh.waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('.dsh-model-management-header button')?.disabled);
    await checkpoint('initial-ready');
    if (label === 'baseline') {
      await refresh.click();
      for (const key of resources) await waitPending(key);
      await checkpoint('refresh-pending');
      const busy = await refresh.getAttribute('data-refreshing');
      assert.equal(busy, null);
      for (const key of resources) await release(key);
      await page.waitForFunction(() => !document.querySelector('.dsh-model-management-header button')?.disabled);
      assert.ok((await bridge('snapshot')).pending.some(item => item.key.startsWith('usage:')),
        'old refresh incorrectly becomes enabled while Usage is still pending');
      record.assertions.push('old refresh finishes before Usage; no busy/terminal status contract');
      await checkpoint('old-finished-usage-pending');
      await flushUsage();
    } else {
      const begin = async tag => { await bridge('arm', tag); await refresh.click(); for (const key of resources) await waitPending(key); };
      await begin('success');
      assert.equal(await refresh.getAttribute('data-refreshing'), 'true');
      assert.equal(await refresh.getAttribute('aria-busy'), 'true');
      assert.equal(await phase(), 'loading');
      const inFlight = await bridge('snapshot');
      assert.equal(inFlight.pending.filter(item => item.key.startsWith('usage:') && item.provider === a).length, 1,
        'manager and rendered UsageRing must share one account read per refresh epoch');
      await refresh.evaluate(button => button.click()); // Native disabled button must not restart work.
      assert.equal((await bridge('snapshot')).events.filter(event => !event.settled).length,
        inFlight.events.filter(event => !event.settled).length, 'repeated disabled click must not issue duplicate reads');
      const animation = await refresh.locator('svg').evaluate(node => getComputedStyle(node).animationName);
      assert.equal(animation, 'dsh-model-refresh-spin');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await refresh.locator('svg').evaluate(node => getComputedStyle(node).animationName), 'none');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await checkpoint('refresh-busy');
      for (const key of resources) await release(key);
      assert.equal(await phase(), 'loading', 'connections settling cannot complete pending selected Usage');
      assert.equal(await refresh.getAttribute('data-refreshing'), 'true');
      await checkpoint('connections-ready-usage-pending');
      await flushUsage(); await waitPhase('success');
      assert.equal(await refresh.getAttribute('data-refreshing'), 'false');
      record.assertions.push('immediate busy + real CSS animation + reduced-motion; Usage barrier; success terminal');
      await checkpoint('success');
      await bridge('card', 'pending');
      await begin('third-party');
      for (const key of resources) await release(key);
      await flushUsage();
      assert.equal(await phase(), 'loading', 'third-party pending at the same revision participates in completion');
      await bridge('card', 'success'); await waitPhase('success');
      record.assertions.push('third-party revision-matched pending waits; reported success completes');
      await checkpoint('third-party-success');
      await bridge('card', 'error');
      await begin('third-party-error');
      for (const key of resources) await release(key);
      await flushUsage(); await waitPhase('partial');
      record.assertions.push('third-party reported error yields partial');
      await checkpoint('third-party-error');
      await bridge('card', 'legacy');
      await begin('legacy-unconfirmed');
      for (const key of resources) await release(key);
      await flushUsage(); await waitPhase('partial');
      record.assertions.push('legacy contribution without contract is unconfirmed, never false all-success');
      await checkpoint('legacy-unconfirmed');
      await bridge('card', 'unsupported');
      await begin('partial');
      for (const key of resources) await release(key, key === 'desktop' ? 'error' : 'success');
      await flushUsage(); await waitPhase('partial');
      assert.ok(await management.locator('[data-model-catalog="codex"]').count());
      record.assertions.push('partial failure retains existing models and connected accounts');
      await checkpoint('partial');
      await begin('failed');
      for (const key of resources) await release(key, 'error');
      await release('usage:read', 'error'); await release('usage:readResult', 'error');
      await waitPhase('failed');
      record.assertions.push('all boundary failures => failed; previous models retained');
      await checkpoint('failed');
      // Selected account changes must not allow old account A's late result to
      // overwrite B. The click-time batch scope remains A by contract.
      await begin('account');
      const selector = management.getByRole('combobox', { name: 'Codex account' });
      await selector.selectOption(b);
      await page.waitForFunction(b => window.__refreshFixture.snapshot().pending.some(item => item.key.startsWith('usage:') && item.provider === b), b);
      for (const key of resources) await release(key);
      await release('usage:readResult', 'success', undefined, b); await release('usage:read', 'success', undefined, b);
      await management.getByRole('button', { name: 'Codex usage', exact: true }).filter({ hasText: '41%' }).waitFor();
      await flushUsage(); await waitPhase('success');
      assert.match(await management.getByRole('button', { name: 'Codex usage', exact: true }).innerText(), /41%/);
      record.assertions.push('switch account while pending: late A cannot replace B; fixed click-time scope finishes');
      await checkpoint('account-b-late-a');
      await begin('fixed-scope'); // B is captured by the click; A must not extend it.
      await selector.selectOption(a);
      await page.waitForFunction(a => window.__refreshFixture.snapshot().pending.some(item => item.key.startsWith('usage:') && item.provider === a), a);
      for (const key of resources) await release(key);
      await release('usage:readResult', 'success', undefined, b); await release('usage:read', 'success', undefined, b);
      await waitPhase('success');
      assert.ok((await bridge('snapshot')).pending.some(item => item.key.startsWith('usage:') && item.provider === a),
        'the newly selected account must not expand the original refresh completion scope');
      await checkpoint('fixed-scope-new-account-pending');
      await flushUsage();
      await management.getByRole('button', { name: 'Codex usage', exact: true }).filter({ hasText: '73%' }).waitFor();
      record.assertions.push('original click-time account completes while newly selected account remains pending');
      await begin('timeout');
      for (const key of resources.filter(key => key !== 'desktop')) await release(key);
      await flushUsage();
      await waitPhase('partial'); // Uses the real bounded production timeout (20s).
      await checkpoint('timeout');
      const codexBeforeLate = await management.locator('[data-provider="codex"]').innerText();
      await release('desktop', 'success', { installed: false, canManage: false, accounts: [] });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await phase(), 'partial', 'late timed-out response cannot rewrite terminal state');
      assert.equal(await management.locator('[data-provider="codex"]').innerText(), codexBeforeLate,
        'late timed-out response cannot erase cached signed-in account display');
      record.assertions.push('real 20s timeout reaches partial; late response ignored');
      // Real main-slot unmount/remount through native navigation.
      await page.getByRole('button', { name: 'Plugins', exact: true }).click();
      await management.waitFor({ state: 'detached' });
      await bridge('arm', 'reenter');
      await page.getByRole('button', { name: 'Model management', exact: true }).click();
      await management.locator('[data-model-catalog="codex"]').waitFor();
      for (const key of resources) await waitPending(key);
      record.assertions.push('reenter renders cached catalog while all six fresh reads remain deferred');
      await checkpoint('reenter-cached');
      for (const key of resources) await release(key);
      await flushUsage();

      // Same-route Qoder is identity-unstable. Drive actual forwarded Host
      // events, including while the management main slot is unmounted.
      await page.getByRole('button', { name: 'Plugins', exact: true }).click();
      await management.waitFor({ state: 'detached' });
      await bridge('routes', 'qoder'); await bridge('card', 'success'); await bridge('arm', 'qoder-a');
      await page.getByRole('button', { name: 'Model management', exact: true }).click();
      for (const key of resources) await waitPending(key);
      for (const key of resources) await release(key);
      const qoderUsage = management.getByRole('button', { name: 'Qoder usage', exact: true });
      const qoderReads = async () => (await bridge('snapshot')).pending.filter(item => item.key.startsWith('usage:') && item.provider === 'qoder');
      const waitNewQoder = after => page.waitForFunction(after => window.__refreshFixture.snapshot().pending.some(item => item.key.startsWith('usage:') && item.provider === 'qoder' && item.id > after), after);
      const usageValue = percent => ({ status: 'ready', value: { windows: [{ minutes: 10080, remainingPercent: percent }] } });
      await waitNewQoder(0);
      await release('usage:readResult', 'success', usageValue(73), 'qoder');
      await qoderUsage.filter({ hasText: '73%' }).waitFor();
      await checkpoint('qoder-identity-a');
      const completedPhase = await phase();
      const settleEventBasics = async () => {
        // Final candidate refreshes connection DTOs in the background too;
        // release them without reopening or extending the finished aggregate.
        await waitPending('connection');
        for (const key of resources) await release(key);
      };
      await emitModels();
      await waitNewQoder(0);
      assert.doesNotMatch(await qoderUsage.innerText(), /73%/, 'identity event must clear the old singleton Usage before the next reply');
      await release('usage:readResult', 'error', undefined, 'qoder');
      await management.locator('[data-usage-state="error"]').waitFor();
      assert.doesNotMatch(await qoderUsage.innerText(), /73%/, 'failed new identity read must never reveal previous identity Usage');
      assert.equal(await phase(), completedPhase, 'background identity reads must not reopen an already completed aggregate');
      await checkpoint('qoder-b-failed-no-a');
      await settleEventBasics();
      await emitModels(); await waitNewQoder(0);
      const staleIds = (await qoderReads()).map(item => item.id);
      const staleMax = Math.max(...staleIds);
      await settleEventBasics();
      await emitModels(); await waitNewQoder(staleMax);
      await release('usage:readResult', 'success', usageValue(73), 'qoder', staleIds);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.doesNotMatch(await qoderUsage.innerText(), /73%/, 'pre-event late same-route response must not commit into the new identity');
      await release('usage:readResult', 'success', usageValue(22), 'qoder');
      await qoderUsage.filter({ hasText: '22%' }).waitFor();
      await settleEventBasics();
      record.assertions.push('same-route Qoder Host models event: clear old identity while pending/error; stale read ignored; completed aggregate not reopened');
      await checkpoint('qoder-identity-b');
      await page.getByRole('button', { name: 'Plugins', exact: true }).click();
      await management.waitFor({ state: 'detached' });
      await emitModels();
      await bridge('arm', 'qoder-reenter');
      await page.getByRole('button', { name: 'Model management', exact: true }).click();
      for (const key of resources) await waitPending(key);
      assert.doesNotMatch(await qoderUsage.innerText(), /22%|73%/, 'same-route identity Usage is not cached across unmount/event/reentry');
      for (const key of resources) await release(key);
      await waitNewQoder(0);
      await release('usage:readResult', 'success', usageValue(33), 'qoder');
      await qoderUsage.filter({ hasText: '33%' }).waitFor();
      record.assertions.push('Host identity event while main unmounted: reenter has no previous Qoder Usage');
      await checkpoint('qoder-reenter-no-old-identity');
      await bridge('card', 'pending');
      await begin('qoder-manual');
      for (const key of resources) await release(key);
      const oldManualIds = (await qoderReads()).map(item => item.id);
      const oldManualMax = Math.max(0, ...oldManualIds);
      await emitModels(); await waitNewQoder(oldManualMax);
      await settleEventBasics();
      await bridge('card', 'success');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await phase(), 'loading', 'Qoder terminal connection success cannot skip the post-event Usage read');
      await release('usage:readResult', 'success', usageValue(73), 'qoder', oldManualIds);
      assert.doesNotMatch(await qoderUsage.innerText(), /73%/, 'old pre-list-event Usage cannot leak into the new ring');
      await release('usage:readResult', 'success', usageValue(38), 'qoder');
      await waitPhase('success');
      await qoderUsage.filter({ hasText: '38%' }).waitFor();
      record.assertions.push('normal Qoder manual list event + matching contribution terminal + late current Usage => success');
      await checkpoint('qoder-manual-event-success');
      await page.emulateMedia({ colorScheme: 'light' });
      // Collapse at the stable wide layout, then wait for the narrow frame's
      // opener. Drawer and frame briefly expose duplicate accessible labels.
      await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
      await page.setViewportSize({ width: 460, height: 900 });
      await page.locator('[data-sidebar-opener]').waitFor({ state: 'visible' });
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      if (await drawer.isVisible()) await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      await checkpoint('light-narrow');
    }
    assert.deepEqual(errors, [], 'Client must not crash');
    assert.deepEqual(record.console, [], 'Client console must have no swallowed slot crashes or warnings');
    record.passed = true;
    console.log(`PASS ${label}: ${record.assertions.join('; ')}`);
  } catch (error) {
    record.error = error.stack;
    if (page) record.fixtureStage = await page.evaluate(() => window.__refreshFixtureStage).catch(() => 'page-closed');
    if (page) { await checkpoint('failure').catch(() => {}); await writeFile(join(evidence, 'body.txt'), await page.locator('body').innerText().catch(() => '')); }
    throw error;
  } finally {
    await writeFile(join(evidence, 'host.log'), log.replace(/([?&]token=)[^&\s]+/g, '$1[redacted]'));
    await browser?.close();
    if (host && host.exitCode === null) { host.kill('SIGTERM'); const timer = setTimeout(() => host.kill('SIGKILL'), 5000); await closed; clearTimeout(timer); }
    if (platform.listening) await new Promise(accept => platform.close(accept));
    assert.equal(await realpath(temp), ownedTemp);
    await rm(temp, { recursive: true, force: true });
    await writeFile(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  }
}
const inputs = [['baseline', process.env.DSH_REFRESH_BASELINE], ['candidate', process.env.DSH_REFRESH_CANDIDATE]].filter(([, path]) => path);
assert.ok(inputs.length, 'Supply DSH_REFRESH_BASELINE and/or DSH_REFRESH_CANDIDATE (already-built tarballs)');
for (const [label, tarball] of inputs) await run(label, tarball);
console.log(`Evidence: ${artifacts}`);
