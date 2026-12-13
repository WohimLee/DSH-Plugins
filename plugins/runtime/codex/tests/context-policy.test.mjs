import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const plugin = process.env.DSH_CODEX_TEST_INSTALLED_LIB
  ? pathToFileURL(`${await realpath(process.env.DSH_CODEX_TEST_INSTALLED_LIB)}/`) : new URL('../lib/', import.meta.url);
const host = createRequire(process.env.DSH_CODEX_TEST_CLI
  ? await realpath(process.env.DSH_CODEX_TEST_CLI) : import.meta.resolve('@deepseek-ai/dsh/package.json'));
if (process.env.DSH_CODEX_TEST_INSTALLED_LIB) {
  registerHooks({ resolve(specifier, context, nextResolve) {
    return context.parentURL?.startsWith(plugin.href) && specifier === '@deepseek-ai/dsh-llm'
      ? nextResolve(pathToFileURL(host.resolve(specifier)).href, context) : nextResolve(specifier, context);
  } });
}
const { Context } = await import(pathToFileURL(host.resolve('@deepseek-ai/cordis')).href);
const { installDesktopContextPolicy } = await import(new URL('context-policy.js', plugin));
const desktop = 'codex-account-test';
const jobId = 'bash-owned-job';

function fixture(t) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const route = new AbortController();
  installDesktopContextPolicy(ctx, provider => provider === desktop ? route.signal : undefined);
  const agent = { id: 'parent-session', inbox: { nextStep: [] }, session: { requestHeader: () => ({ config: { provider: desktop } }) }, options: {} };
  const exec = (name, args = {}, change = {}) => ({
    name, arguments: args, agent, callId: 'test-call', signal: new AbortController().signal, ...change,
  });
  return { ctx, route, agent, exec };
}

function jobFixture(ctx, agent) {
  let listener;
  let subscribed;
  const subscription = new Promise(resolve => { subscribed = resolve; });
  let current = { id: jobId, owner: agent.id, status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } };
  ctx.provide('jobs', {
    get(id, owner) {
      assert.equal(id, jobId);
      assert.equal(owner, agent.id);
      return structuredClone(current);
    },
    events: { subscribe(filter, callback) {
      assert.deepEqual(filter, { owner: agent.id });
      assert.equal(listener, undefined);
      listener = callback;
      subscribed();
      return () => { listener = undefined; };
    } },
  });
  return { subscription, isListening: () => listener !== undefined, emit: event => listener?.(event),
    patch: changes => { current = { ...current, ...changes }; }, read: () => ({
      isError: false, value: { job: { id: jobId, status: current.status }, text: current.output.total === 0 ? '' : 'new output' },
      content: [{ type: 'text', text: `[status: ${current.status}]` }],
    }) };
}

test('a repeated implicit job read with no new progress waits for its own job event and executes the native body once', async t => {
  const { ctx, agent, exec } = fixture(t);
  const jobs = jobFixture(ctx, agent);
  let calls = 0;
  const read = async () => {
    const result = jobs.read();
    if (++calls === 1) result.value.text = 'first output';
    return result;
  };
  const run = () => ctx.waterfall('tools/execute', exec('job_output', { job_id: jobId }), read);

  await run();
  assert.equal(calls, 1);
  const pending = run();
  await jobs.subscription;
  jobs.emit({ type: 'output', id: jobId, owner: 'foreign-session', total: 1 });
  await setImmediate();
  assert.equal(calls, 1);
  jobs.patch({ output: { total: 1, earliest: 0 }, status: 'completed' });
  jobs.emit({ type: 'settled', job: { id: jobId, owner: agent.id } });
  assert.equal((await pending).value.text, 'new output');
  assert.equal(calls, 2);
  assert.equal(jobs.isListening(), false);
});

test('explicit waits and other routes pass through, and a user steer releases a repeated implicit read', async t => {
  const { ctx, agent, exec } = fixture(t);
  const jobs = jobFixture(ctx, agent);
  const read = async () => jobs.read();
  const run = (args = {}, change) => ctx.waterfall('tools/execute', exec('job_output', { job_id: jobId, ...args }, change), read);
  await run();
  await run({ wait: true });
  await run({ wait: false });
  await run({}, { agent: { ...agent, session: { requestHeader: () => ({ config: { provider: 'other' } }) } } });
  assert.equal(jobs.isListening(), false);
  await run();
  const pending = run();
  await jobs.subscription;
  agent.inbox.nextStep.push({ source: { kind: 'user' } });
  ctx.emit('agent/inbox/inserted', { agent });
  await pending;
  assert.equal(jobs.isListening(), false);
});

test('the real DSH job tool collects a live job once after its completion event without consuming the cursor early', async t => {
  const { ctx } = fixture(t);
  const modules = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools',
    'tool-registry-native', 'agent', 'agent-loop', 'jobs-local', 'tool-jobs'];
  const [llm, ...services] = await Promise.all(modules.map(name => import(host.resolve(`@deepseek-ai/dsh-${name}`))));
  await ctx.plugin(llm.LlmRuntime);
  for (const service of services.slice(0, -1)) await ctx.plugin(service.default ?? service);
  await ctx.plugin(services.at(-1), { completionDelivery: 'quiet', inlineOutputBytes: 0 });
  const agent = await ctx.agentLoop.create('context-policy', { provider: desktop, model: 'synthetic' });
  let finish;
  let append;
  const done = new Promise(resolve => { finish = resolve; });
  const id = ctx.jobs.start({ kind: 'bash', label: 'fixture', owner: agent.id, run(job) {
    append = text => job.append(text, { channel: 'stdout' });
    return { done, cancel: () => finish({ status: 'killed' }) };
  } });
  const read = async callId => (await ctx.tools.execute({ agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: callId, name: 'job_output', arguments: JSON.stringify({ job_id: id }) }],
  })).results[0].result;

  append('first output');
  assert.equal((await read('call-first')).value.text, 'first output');
  const pending = read('call-repeat');
  await setImmediate();
  finish({ status: 'completed', detail: 'exit code: 0', result: 'last output' });
  const ended = await pending;
  assert.equal(ended.value.text, 'last output');
  assert.equal(ended.value.job.status, 'completed');
  const collected = await read('call-collected');
  assert.equal(collected.value.text, '');
  assert.equal(collected.value.job.status, 'completed');
});

test('large text preserves Unicode and native status with a spill locator readable by DSH', async t => {
  const { ctx, agent, exec } = fixture(t);
  const jobs = jobFixture(ctx, agent);
  jobs.patch({ status: 'completed' });
  const temp = await mkdtemp(join(tmpdir(), 'dsh-codex-spill-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const [storage, fs, store, data, projections, prompt, tools, toolFs] = await Promise.all(['spill-local', 'fs-local', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-fs']
    .map(name => import(host.resolve(`@deepseek-ai/dsh-${name}`))));
  await ctx.plugin(storage.default, { root: temp, cleanupPeriodDays: 0 });
  for (const service of [store, data, projections, prompt]) await ctx.plugin(service.default);
  await ctx.plugin(tools.default);
  await ctx.plugin(await import(host.resolve('@deepseek-ai/dsh-tool-registry-native')));
  await ctx.plugin(fs.default);
  ctx.provide('workingDirectory', { ensure: async () => temp });
  await ctx.plugin(toolFs);
  const line = `head🍵${'你'.repeat(40)}\n`;
  const middle = 'needle-only-in-full-output';
  const trailer = '\n[status: completed, exit code: 2]';
  const output = line.repeat(100) + middle + '\n' + line.repeat(100) + trailer;
  const result = { isError: false, content: [{ type: 'text', text: output }] };
  const accept = async () => ({ kind: 'accept' });
  const post = (call, outcome = result) => ctx.waterfall('tools/post-execute', call, outcome, accept);
  const decision = await post(exec('job_output', { job_id: jobId }));
  const preview = decision.content[0].text;
  assert.ok(Buffer.byteLength(preview) <= 16 * 1024);
  assert.ok(preview.endsWith(trailer));
  assert.doesNotMatch(preview, /\uFFFD|needle-only/u);
  const file = preview.match(/stored at: (.+\.txt)\. Use read/u)[1];
  assert.equal(await readFile(file, 'utf8'), output);
  const read = ctx.tools.get('read');
  const full = await read.execute({ file_path: file, offset: 101, limit: 1 }, exec('read'));
  assert.deepEqual(full.lines, [{ number: 101, text: middle }]);
  assert.deepEqual(await post(exec('read')), { kind: 'accept' });
  assert.deepEqual(await post(exec('bash'), { ...result, isError: true }), { kind: 'accept' });
  assert.deepEqual(await post(exec('bash'), { ...result, content: [{ type: 'text', text: `${output}\n[output truncated; full output: /already.txt]` }] }), { kind: 'accept' });
  jobs.patch({ outputLimitBytes: 4096 });
  assert.deepEqual(await post(exec('job_output', { job_id: jobId })), { kind: 'accept' });
});
