import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Deliberately never build/pack here: both processes must consume the SAME supplied tarball.
const directory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(directory, '../../..');
const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
assert.ok(process.env.DSH_TEST_ARTIFACT_DIR,
  'Supply DSH_TEST_ARTIFACT_DIR containing the already-built dsh-session-bridge tarball; this test never builds or packs.');
const tarball = await realpath(resolve(process.env.DSH_TEST_ARTIFACT_DIR, `${pkg.name}-${pkg.version}.tgz`));
const cli = await realpath(resolve(process.env.DSH_TEST_CLI ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')));
const temp = await mkdtemp(join(tmpdir(), 'dsh-session-bridge-host-'));
const home = join(temp, 'home');
await mkdir(home);
// Allowlist, not {...process.env}: no inherited profile, credentials, proxies, .env paths, or Node hooks.
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home,
  TMPDIR: process.env.TMPDIR ?? tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT,
  CI: 'true', NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1' };
const evidence = { tarball, sha256: createHash('sha256').update(await readFile(tarball)).digest('hex'),
  cli, node: process.version, noActualInference: true, phases: [] };
const outputDirectory = process.env.DSH_TEST_ARTIFACTS ? resolve(process.env.DSH_TEST_ARTIFACTS) : undefined;
if (outputDirectory) await mkdir(outputDirectory, { recursive: true });

function run(args, phase, extraEnv = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, args, { cwd: temp, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = data => { output += data; };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timeout = setTimeout(() => child.kill('SIGKILL'), 180_000);
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', async (code, signal) => {
      clearTimeout(timeout);
      evidence.phases.push({ phase, code, signal });
      try {
        if (outputDirectory) await writeFile(join(outputDirectory, `session-bridge-${phase}.log`), output);
        if (code !== 0) reject(new Error(`${phase} exited ${code} (${signal ?? 'no signal'})\n${output}`));
        else accept(output);
      } catch (error) { reject(error); }
    });
  });
}

try {
  const listing = await new Promise((accept, reject) => {
    const child = spawn('tar', ['-tzf', tarball], { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    child.on('error', reject); child.on('close', code => code === 0 ? accept(output) : reject(new Error(`tar exited ${code}\n${output}`)));
  });
  for (const file of ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/bridge.js', 'lib/index.d.ts', 'README.md']) {
    assert.ok(listing.split('\n').includes(`package/${file}`), `tarball missing ${file}`);
  }
  assert.doesNotMatch(listing, /(?:^|\/)(?:node_modules|tests|src)\//m);
  evidence.runtimeVersion = (await run([cli, '--version'], 'version')).trim();
  const host = createRequire(cli);
  evidence.packageVersion = host('@deepseek-ai/dsh/package.json').version;
  assert.equal(evidence.runtimeVersion, evidence.packageVersion, 'CLI output must identify the target runtime');
  if (!process.env.DSH_TEST_CLI) assert.equal(evidence.runtimeVersion, pkg.engines.dsh);
  await run([cli, 'plugin', '--profile', 'web', 'add', tarball], 'install');
  const config = await run([cli, '--profile', 'web', '--dump-config'], 'configuration');
  assert.ok(config.includes(`${pkg.name}:main`), 'actual profile composition lacks the installed plugin');
  // Verify the installed bundle also activates in the actual standard Web profile,
  // not only in the explicit production-service integration below.
  const web = spawn(process.execPath, [cli, 'web', '--port', '0', '--no-open'], { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let webLog = '';
  const closed = new Promise(resolve => web.on('close', resolve));
  try {
    const ready = new Promise((accept, reject) => {
      const timer = setTimeout(() => reject(new Error('Web readiness timeout')), 60000);
      const collect = data => {
        webLog += data;
        const match = webLog.match(/http:\/\/127\.0\.0\.1:\d+[^\s\u001b]*/);
        if (match) { clearTimeout(timer); accept(match[0]); }
      };
      web.stdout.on('data', collect); web.stderr.on('data', collect);
      web.once('error', error => { clearTimeout(timer); reject(error); });
      web.once('close', code => { clearTimeout(timer); reject(new Error(`Web exited ${code} before readiness`)); });
    });
    const url = await ready;
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    await response.body?.cancel(); assert.ok(response.status < 500);
    assert.doesNotMatch(webLog, /failed to (?:load|apply)|cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|did not activate/i);
    evidence.phases.push({ phase: 'standard-web-startup', code: 0 });
  } finally {
    web.kill('SIGTERM'); const kill = setTimeout(() => web.kill('SIGKILL'), 5000);
    await closed; clearTimeout(kill);
    if (outputDirectory) await writeFile(join(outputDirectory, 'session-bridge-web.log'), webLog.replace(/\?token=[^\s]+/g, '?token=[redacted]'));
  }
  const installed = await realpath(join(home, 'profiles/web/node_modules', pkg.name));
  const installedPkg = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(installedPkg.version, pkg.version);
  const runtimeEnv = { DSH_BRIDGE_TEST_CLI: cli, DSH_BRIDGE_TEST_INSTALLED_LIB: join(installed, 'lib'),
    DSH_BRIDGE_TEST_HOME: join(home, 'runtime'), DSH_BRIDGE_TEST_EXPECTED_VERSION: evidence.runtimeVersion,
    ...outputDirectory && { DSH_COLLABORATION_REQUESTS: join(outputDirectory, 'collaboration-requests.json') } };
  const script = join(directory, 'tests/runtime-host.mjs');
  // Two OS processes, one real JSONL store: this is not an in-memory detach/resume simulation.
  console.log((await run([script, 'seed'], 'seed', runtimeEnv)).trim());
  console.log((await run([script, 'verify'], 'runtime', runtimeEnv)).trim());
  await run([cli, 'plugin', '--profile', 'web', 'remove', pkg.name], 'remove');
  const removed = await run([cli, '--profile', 'web', '--dump-config'], 'removed-configuration');
  assert.ok(!removed.includes(`${pkg.name}:main`), 'plugin remains in actual profile composition after removal');
  evidence.passed = true;
  console.log(`PASS ${pkg.name} ${pkg.version} on DSH ${evidence.runtimeVersion}: isolated tarball installation/removal + production Cordis Sessions/AgentLoop/tools/SessionController, synthetic adapter only (no inference).`);
} catch (error) {
  evidence.passed = false;
  evidence.failure = String(error);
  throw error;
} finally {
  console.log(`SESSION_BRIDGE_HOST_EVIDENCE ${JSON.stringify(evidence)}`);
  if (outputDirectory) await writeFile(join(outputDirectory, 'session-bridge-host-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  // temp is the exact mkdtemp-owned absolute directory above, never a profile supplied by the caller.
  assert.ok(temp.startsWith(join(tmpdir(), 'dsh-session-bridge-host-')));
  await rm(temp, { recursive: true, force: true });
}
