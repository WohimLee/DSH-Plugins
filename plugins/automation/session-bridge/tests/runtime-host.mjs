import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { collaborationCases } from './collaboration-cases.mjs';

// Standalone production-service integration, not a fake Context or private testkit.
// Invoked twice by host.mjs: seed writes real JSONL, verify starts a NEW process.
const phase = process.argv[2];
assert.ok(['seed', 'verify'].includes(phase), 'Usage: runtime-host.mjs seed|verify');
const home = process.env.DSH_BRIDGE_TEST_HOME;
assert.ok(home && isAbsolute(home), 'DSH_BRIDGE_TEST_HOME must be an explicit absolute isolated directory');
assert.ok(process.env.DSH_HOME && resolve(home).startsWith(resolve(process.env.DSH_HOME) + sep),
  'runtime directory must be below the outer isolated DSH_HOME');
const cli = await realpath(process.env.DSH_BRIDGE_TEST_CLI);
const host = createRequire(cli);
const runtimeVersion = host('@deepseek-ai/dsh/package.json').version;
assert.equal(runtimeVersion, process.env.DSH_BRIDGE_TEST_EXPECTED_VERSION);
const pluginURL = pathToFileURL(`${await realpath(process.env.DSH_BRIDGE_TEST_INSTALLED_LIB)}/`);
// The CLI profile loader supplies host peers. This standalone process supplies the
// SAME peers from the chosen CLI, including bridge.js's runtime dsh-llm import.
// zod is the plugin's ordinary runtime dependency, NOT a host service peer;
// let Node resolve its installed dependency rather than assuming CLI-root visibility.
const peers = new Set(['@deepseek-ai/cordis', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-storage-domain']);
registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(pluginURL.href) && peers.has(specifier)) {
    return nextResolve(pathToFileURL(host.resolve(specifier)).href, context);
  }
  return nextResolve(specifier, context);
} });
const load = name => import(pathToFileURL(host.resolve(`@deepseek-ai/${name}`)).href);
const { Context } = await load('cordis');
const { LlmRuntime, LlmAdapter, createUserMessage } = await load('dsh-llm');
const { NativeToolRegistry } = await load('dsh-tool-registry-native');
const Plugin = await import(new URL('index.js', pluginURL));
const defaultPreset = 'bridge-default', selectedPreset = 'bridge-selected';
const presetPersona = 'BRIDGE_NON_DEFAULT_PRESET_PERSONA';
const selectedPermission = 'workspace-write';
const services = [
  // Official in-memory Loader; absolute module URLs resolved from the target CLI
  // avoid writing resolution helpers into that CLI or assembling a whole profile.
  ['cordis-plugin-loader'],
  ['dsh-session-store'], ['dsh-session-data-persisted'], ['dsh-session-projection'], ['dsh-system-prompt'], ['dsh-tools'],
  ['dsh-tool-registry-native'], ['dsh-agent'], ['dsh-agent-loop'],
  ['dsh-session-persistence-jsonl', { root: join(home, 'sessions'), compression: 'none' }],
  ['dsh-session-query-sqlite', { path: ':memory:', openAt: 'never' }],
  ['dsh-storage'], ['dsh-storage-json', { root: join(home, 'storages') }],
  ['dsh-storage-domain', { backend: 'json' }], ['dsh-workspace'],
  ['dsh-agent-default-model', { provider: 'bridge-synthetic', model: 'no-inference' }],
  ['dsh-typert-registry'], ['dsh-api-remote-access'], ['dsh-api-gateway'],
  ['dsh-fs-local', { cwd: home }], ['dsh-attachment-local', { dshHome: home }],
  ['dsh-credentials-local', { dshHome: home, watch: false }], ['dsh-client-connection'],
  ['dsh-commands'], ['dsh-client-file-upload'], ['dsh-working-directory'],
  ['dsh-agent-preset-registry', { default: defaultPreset }],
  ['dsh-sandbox-policy', { mode: 'danger-full-access', workspaceRoot: home }],
  ['dsh-sandbox-local'], ['dsh-subprocess-local'], ['dsh-bash-sandbox', { cwd: home }],
  ['dsh-user-approval', { policy: 'never' }], ['dsh-permission-presets'],
  ['dsh-session-title', { fallbackMaxWords: 12, fallbackMaxBytes: 96, maxTitleBytes: 480 }],
  ['dsh-api-session-controller'],
  ['dsh-subagent'], ['dsh-subagent-spawn-in-process', { providerName: 'spawn' }],
  ['dsh-subagent-fork-in-process', { providerName: 'fork' }],
  ['dsh-tool-subagent', { provider: 'spawn', toolName: 'subagent' }],
  ['dsh-tool-subagent', { provider: 'fork', toolName: 'subagent_fork' }],
  ['dsh-tool-subagent-control'], ['dsh-goal'], ['dsh-tool-goal'],
];
const ctx = new Context();
const mounted = [];
const requests = [];
const scripts = new Map();
const checks = [];
const coldId = 'bridge-host-cold';
const coldBody = 'COLD_HISTORY_SENTINEL';
const persistedRelayTarget = 'bridge-host-persisted-relay';
const persistedRelay = { sessionId: persistedRelayTarget, message: 'persisted relay sentinel', requestId: 'persisted-relay' };
const launchInput = {
  title: 'Explicit first-task handoff',
  initialPrompt: 'Run the isolated synthetic first task.',
  requestId: 'bridge-first-task',
};
const selectedModel = 'non-default-synthetic-model';
const selectedEffort = 'synthetic-high';
const names = ['session_list', 'session_read', 'session_send', 'session_watch', 'session_bridge_create', 'session_bridge_list_workspaces'];
const provider = 'bridge-synthetic', model = 'no-inference';
let callCounter = 0;
let plugin;

function text(message) { return message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'); }
function user(body) { return createUserMessage({ content: [{ type: 'text', text: body }], source: { kind: 'user' } }); }
function relays(agent) { return agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'session-bridge'); }
function turns(agent) { return agent.session.snapshotEvents().filter(event => event.type === 'turn/start'); }
const permissionTypes = new Set(['permission/preset', 'sandbox/mode', 'approval/policy']);
function permissionRecords(agent) {
  return agent.session.snapshotEvents().filter(event => permissionTypes.has(event.type));
}
function assertSelectedComposition(agent) {
  assert.equal(ctx.agentPresets.presetForSession(agent.session), selectedPreset);
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), selectedPreset);
  const [composition] = ctx.agentPresets.inspectCompositions(agent.ctx);
  assert.equal(composition?.id, selectedPreset);
  assert.ok(composition.modules.some(row => row.moduleName === pathToFileURL(host.resolve('@deepseek-ai/dsh-persona')).href),
    'restored preset must actually mount the official persona plugin');
  assert.deepEqual(composition.leakedServices, []);
}
function check(label, evidence = {}) { checks.push({ label, ...evidence }); console.log(`PASS ${label} ${JSON.stringify(evidence)}`); }
function plan(id, responses) { scripts.set(id, [...responses]); }

class SyntheticAdapter extends LlmAdapter {
  async resolveModel(provider, model) {
    return { provider, id: model, name: model, ...(model === selectedModel
      ? { reasoning: { efforts: [{ id: selectedEffort, name: 'Synthetic high' }] } } : {}) };
  }
  async *stream(options) {
    options.signal?.throwIfAborted();
    const request = { sessionId: options.sessionId, provider: options.provider, model: options.model,
      reasoningEffort: options.reasoningEffort, messages: structuredClone(options.messages),
      tools: structuredClone(options.tools ?? []) };
    requests.push(request);
    const response = scripts.get(options.sessionId)?.shift();
    if (typeof response === 'function') yield* response(options);
    else {
      const body = response ?? 'synthetic response: no external inference';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
}

// Execute through the selected real Native executor + validation/policy pipeline,
// with an actual loop-created Agent. Never call registerTools or ToolDefinition.execute.
async function raw(agent, name, args, signal = AbortSignal.timeout(8_000)) {
  const batch = await agent.ctx.tools.execute({ agent, signal, calls: [{ type: 'tool-call',
    id: `bridge-host-call-${++callCounter}`, name, arguments: JSON.stringify(args) }] });
  assert.equal(batch.results.length, 1);
  return batch.results[0].result;
}
async function invoke(agent, name, args, signal) {
  const result = await raw(agent, name, args, signal);
  assert.equal(result.isError, false, `${name} failed: ${JSON.stringify(result)}`);
  return result.value;
}
async function rejected(agent, name, args, pattern) {
  const result = await raw(agent, name, args);
  assert.equal(result.isError, true, `${name} unexpectedly admitted`);
  if (pattern) assert.match(JSON.stringify(result), pattern);
  return result;
}
async function create(id, cwd, extra = {}) {
  return ctx.agents.create({ sessionId: id, agentOptions: { provider, model }, meta: { cwd, ...extra } });
}
function assertScoped(agent, expected = true) {
  for (const name of names) assert.equal(Boolean(agent.ctx.tools.get(name, agent)), expected, `${name} scope for ${agent.id}`);
  // This isolated host omits the host-owned session_create tool.
  assert.equal(agent.ctx.tools.get('session_create', agent), undefined, `bridge registered the old name for ${agent.id}`);
}

async function checkCollaborationDescriptions(cwd) {
  const exportFile = process.env.DSH_COLLABORATION_REQUESTS;
  const pairs = [];
  for (const [group, { descriptions, fixedDescriptions = {}, guidance, prompts }] of Object.entries(collaborationCases)) {
    for (const { name, text: prompt, expected } of prompts) {
      const variants = [];
      for (const variant of ['control', 'candidate']) {
        const { agent } = await create(`collaboration-${group}-${name}-${variant}`, cwd);
        const overrides = variant === 'candidate' ? { ...fixedDescriptions, ...descriptions } : fixedDescriptions;
        class DescriptionRegistry extends NativeToolRegistry {
          get(name, scope) {
            const tool = super.get(name, scope);
            return tool && Object.hasOwn(overrides, name) ? { ...tool, description: overrides[name] } : tool;
          }
          getAll(scope) {
            return super.getAll(scope).map(tool => this.get(tool.name, scope));
          }
        }
        agent.ctx.tools.setRoot(new DescriptionRegistry());
        if (variant === 'candidate' && guidance) {
          agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
            const assembled = await next();
            const section = assembled.sections.find(item => item.name === 'tool:goal');
            assert.ok(section?.text.includes(guidance.before), 'native Goal trigger has changed');
            return { ...assembled, sections: assembled.sections.map(item => item === section
              ? { ...item, text: item.text.replace(guidance.before, guidance.after) } : item) };
          });
        }
        agent.followup(user(prompt));
        await agent.whenIdle();
        const request = requests.find(entry => entry.sessionId === agent.id);
        assert.ok(request, `${variant} did not reach the model adapter for ${name}`);
        assert.ok(request.messages.some(message => text(message).includes(prompt)));
        variants.push(request);
      }
      const [control, candidate] = variants;
      assert.equal(control.model, candidate.model);
      assert.equal(control.reasoningEffort, candidate.reasoningEffort);
      assert.deepEqual(candidate.tools, control.tools.map(tool => Object.hasOwn(descriptions, tool.name)
        ? { ...tool, description: descriptions[tool.name] }
        : tool));
      for (const tool of Object.keys(descriptions)) {
        assert.ok(control.tools.some(schema => schema.name === tool && schema.description !== descriptions[tool]), `missing baseline ${tool}`);
      }
      const visibleMessages = request => request.messages.map(({ role, content }) => ({ role, content }));
      const controlMessages = visibleMessages(control);
      const candidateMessages = visibleMessages(candidate);
      const expectedMessages = guidance ? controlMessages.map(message => ({
        ...message,
        content: message.content.map(block => block.type === 'text'
          ? { ...block, text: block.text.replace(guidance.before, guidance.after) } : block),
      })) : controlMessages;
      assert.deepEqual(candidateMessages, expectedMessages, `non-target request input drift in ${name}`);
      // This experimental runner never needs to dispatch the model's proposed tools.
      if (exportFile) {
        pairs.push({ group, name, expected, control: { tools: control.tools, messages: controlMessages },
          candidate: { tools: candidate.tools, messages: candidateMessages } });
      }
    }
    check('A/B changes only selected tool or guidance text in actual native model requests', { group, prompts: prompts.length });
  }
  if (exportFile) await writeFile(exportFile, JSON.stringify(pairs, null, 2), { mode: 0o600 });
}
async function waitGate(options, gate) {
  options.signal?.throwIfAborted();
  const aborted = Promise.withResolvers();
  const abort = () => aborted.reject(options.signal.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  try { await Promise.race([gate.promise, aborted.promise]); }
  finally { options.signal?.removeEventListener('abort', abort); }
}

async function checkPassiveSubagentDelivery(parent) {
  const childId = 'bridge-passive-child';
  const initialPrompt = 'Start the synthetic subagent task.';
  const passiveText = 'Passive context parked for the child.';
  const wakeText = 'Continue the synthetic subagent task.';
  const content = text => [{ type: 'text', text }];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  plan(childId, [async function* (options) {
    started.resolve();
    await waitGate(options, release);
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: 'Synthetic initial completion.' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Synthetic initial completion.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }, 'Synthetic follow-up completion.']);
  const signal = AbortSignal.timeout(8000);
  const activation = await ctx.subagents.startActivation({
    childId, provider: 'spawn', parent, name: 'passive-child', label: 'Passive delivery probe',
    prompt: content(initialPrompt), delivery: 'parent', signal,
  });
  try {
    await started.promise;
    const child = ctx.agents.get(childId);
    assert.ok(child);
    assert.equal(ctx.subagents.rootOf(child), ctx.subagents.rootOf(parent));
    assert.equal(await ctx.subagents.resolveName(parent, 'passive-child', signal), childId);
    const detach = child.ctx.on('agent/status', ({ status }) => {
      if (status !== 'idle') return;
      detach();
      child.inject(createUserMessage({ content: content(passiveText),
        source: { kind: 'agent-message', form: 'relay', senderSessionId: parent.id } }));
    });
    release.resolve();
    await child.whenIdle();
    assert.equal(ctx.agents.get(childId), child, 'a resident child with parked input must remain addressable');
    assert.equal(turns(child).length, 1);
    assert.equal(requests.filter(request => request.sessionId === childId).length, 1);
    await ctx.subagents.sendMessage(parent, childId, content(wakeText), { signal });
    await activation.result;
    const followups = requests.filter(request => request.sessionId === childId);
    assert.equal(followups.length, 2);
    assert.ok(followups[1].messages.some(message => text(message).includes(passiveText)));
    assert.ok(followups[1].messages.some(message => text(message).includes(wakeText)));
    assert.equal(ctx.agents.get(childId), undefined, 'completed child must leave the live registry');
    assert.equal(await ctx.subagents.resolveName(parent, 'passive-child', signal), childId);
    await ctx.subagents.sendMessage(parent, childId, content('Resume a cold child.'), { signal });
    await ctx.subagents.waitForTreeWork(parent);
    const resumed = requests.filter(request => request.sessionId === childId);
    assert.equal(resumed.length, 3);
    assert.ok(resumed[2].messages.some(message => text(message).includes('Resume a cold child.')));
    check('public Agent injection stays passive when a managed child is idle; native send wakes both resident and cold children');
  } finally {
    release.resolve();
    await activation.dispose();
  }
}

// Fail closed if any code attempts network I/O. Only the synthetic adapter runs.
globalThis.fetch = async () => { throw new Error('Network forbidden in session-bridge runtime-host test'); };
try {
  await mkdir(home, { recursive: true });
  await ctx.plugin(LlmRuntime);
  for (const [name, config] of services) {
    const service = await load(name);
    const fiber = ctx.plugin(service.default ?? service, config);
    mounted.push({ name, path: host.resolve(name.startsWith('@') ? name : `@deepseek-ai/${name}`),
      version: host(`@deepseek-ai/${name}/package.json`).version });
    await fiber;
  }
  // Both declarations are the official plugin, not registry/header/provider mocks.
  const Preset = await load('dsh-agent-preset');
  for (const [id, prefix] of [[defaultPreset, 'BRIDGE_DEFAULT_PRESET_PERSONA'], [selectedPreset, presetPersona]]) {
    await ctx.plugin(Preset.default, { id, plugins: [{ id: 'persona',
      name: pathToFileURL(host.resolve('@deepseek-ai/dsh-persona')).href, config: { prefix } }] });
  }
  const roster = await ctx.agentPresets.list();
  assert.equal(roster.length, 2);
  assert.ok(roster.every(row => row.broken === undefined), JSON.stringify(roster));
  check('official Loader, agent preset declarations and permission service activate', { roster,
    defaultPreset: ctx.agentPresets.defaultId, defaultPermission: ctx.permissionPresets.defaultPreset });
  for (const service of ['agents', 'sessions', 'tools', 'agentLoop', 'sessionPersistence', 'sessionQuery',
    'workspaceRegistry', 'sessionController', 'typertGateway', 'fileUploads', 'loader', 'agentPresets',
    'permissionPresets', 'sandboxPolicy', 'approval', 'shell']) {
    assert.ok(ctx.get(service), `production service ${service} did not activate`);
  }
  ctx.llm.registerAdapter([provider], new SyntheticAdapter());
  const rootA = join(home, 'root-a'), rootB = join(home, 'root-b');
  await Promise.all([mkdir(rootA, { recursive: true }), mkdir(rootB, { recursive: true })]);
  if (phase === 'seed') {
    // Formal controller owns initial composition and immutable header creation.
    const created = await ctx.sessionController.create({ sessionId: coldId, cwd: rootB });
    assert.equal(created.sessionId, coldId);
    const agent = ctx.agents.get(coldId); assert.ok(agent);
    assert.equal(agent.session.header.agentPreset, defaultPreset);
    // Deliberately select while blank: cold recovery must follow the real preset
    // projection/selection event, NOT merely repeat the creation header/default.
    await ctx.agentPresets.select(agent, selectedPreset);
    assertSelectedComposition(agent);
    assert.notEqual(selectedPreset, ctx.agentPresets.defaultId);
    assert.equal(ctx.permissionPresets.current(agent.session), 'danger-full-access');
    ctx.permissionPresets.set(agent.session, selectedPermission);
    assert.equal(ctx.permissionPresets.current(agent.session), selectedPermission);
    assert.equal(ctx.sandboxPolicy.resolve({ session: agent.session }).mode, 'workspace-write');
    assert.equal(ctx.approval.effectivePolicy(agent.session), 'ask');
    agent.model.select({ provider, model: selectedModel, reasoningEffort: selectedEffort });
    plan(agent.id, ['cold persisted assistant reply']);
    agent.followup(user(coldBody));
    await agent.whenIdle();
    assert.equal(agent.session.snapshotEvents().at(-1)?.type, 'turn/end');
    assert.equal(await ctx.sessions.flush(agent.session), true, 'real persistence must acknowledge flush');
    const stat = await ctx.sessionPersistence.stat(coldId);
    assert.ok(stat, 'seed did not materialize a real persistent session');
    await writeFile(join(home, 'cold-selection-evidence.json'), JSON.stringify({ pid: process.pid,
      headerPreset: agent.session.header.agentPreset, selectedPreset, selectedPermission,
      permissionRecords: permissionRecords(agent) }));
    const seedRequest = requests.find(request => request.sessionId === coldId); assert.ok(seedRequest);
    assert.ok(seedRequest.messages.some(message => text(message).includes(presetPersona)),
      'non-default official persona must reach the actual model request');
    check('seed writes real JSONL history and non-default preset/permissions for a separate process',
      { sessionId: agent.id, cwd: agent.session.header.cwd, headerPreset: agent.session.header.agentPreset,
        selectedPreset, selectedPermission, permissionRecords: permissionRecords(agent), pid: process.pid });
    const { agent: seedCaller } = await create('bridge-host-caller', rootA);
    const { agent: retryTarget } = await create(persistedRelayTarget, rootB);
    plugin = ctx.plugin(Plugin); await plugin;
    const coldProject = await ctx.workspaceRegistry.create(rootA, 'Cold placement project');
    const placed = await invoke(seedCaller, 'session_bridge_create', { cwd: rootB, workspaceId: coldProject.id, title: 'Cold placement session' });
    assert.equal(placed.sidebarPlacementStored, true);
    assert.equal(placed.workspaceAttached, false);
    await writeFile(join(home, 'persisted-placement-evidence.json'), JSON.stringify({ sessionId: placed.sessionId, workspaceId: coldProject.id }));
    const receipt = await invoke(seedCaller, 'session_send', persistedRelay);
    await retryTarget.whenIdle();
    assert.equal(relays(retryTarget).length, 1);
    assert.equal(await ctx.sessions.flush(retryTarget.session), true);
    assert.equal(await ctx.sessions.flush(seedCaller.session), true);
    await writeFile(join(home, 'persisted-relay-evidence.json'), JSON.stringify({ receipt,
      turns: turns(retryTarget).length, messageId: relays(retryTarget)[0].data.id }));
    check('seed persists a real bridge relay and durable receipt for restart retry', { sessionId: retryTarget.id,
      messageId: receipt.messageId, pid: process.pid });
    const launch = { ...launchInput, cwd: rootB };
    const [firstLaunch, repeatedLaunch] = await Promise.all([
      invoke(seedCaller, 'session_bridge_create', launch),
      invoke(seedCaller, 'session_bridge_create', launch),
    ]);
    assert.equal(firstLaunch.sessionId, repeatedLaunch.sessionId);
    assert.ok(firstLaunch.named);
    assert.equal(firstLaunch.handoff.placement, 'wakeup');
    assert.equal(repeatedLaunch.handoff.placement, 'previously-accepted');
    assert.equal(firstLaunch.handoff.messageId, repeatedLaunch.handoff.messageId);
    const launched = ctx.agents.get(firstLaunch.sessionId);
    await launched.whenIdle();
    assert.equal(turns(launched).length, 1);
    assert.equal(relays(launched).length, 1);
    await rejected(seedCaller, 'session_bridge_create', { ...launch, initialPrompt: 'changed first task' },
      /requestId was already used/);
    await writeFile(join(home, 'launched.json'), JSON.stringify(firstLaunch));
    check('concurrent explicit creation and first handoff share one ordinary session and one turn');
  } else {
    // Restored BEFORE plugin mount: tests the existing-agent enumeration path.
    // Identity matches the first process, so sender+requestId idempotency is real.
    const restoredCaller = await ctx.sessionController.resolveAgent('bridge-host-caller');
    assert.ok(!('error' in restoredCaller), `failed to restore caller: ${JSON.stringify(restoredCaller.error)}`);
    const caller = restoredCaller.agent;
    assertScoped(caller, false);
    plugin = ctx.plugin(Plugin); await plugin;
    assertScoped(caller);
    await checkCollaborationDescriptions(rootA);
    await checkPassiveSubagentDelivery(caller);
    const launchReceipt = JSON.parse(await readFile(join(home, 'launched.json'), 'utf8'));
    const launchRetry = await invoke(caller, 'session_bridge_create', { ...launchInput, cwd: rootB });
    assert.equal(launchRetry.sessionId, launchReceipt.sessionId);
    assert.equal(launchRetry.handoff.messageId, launchReceipt.handoff.messageId);
    assert.equal(launchRetry.handoff.placement, 'previously-accepted');
    assert.equal(turns(ctx.agents.get(launchRetry.sessionId)).length, 1);
    assert.equal(requests.some(request => request.sessionId === launchRetry.sessionId), false);
    check('retry after host restart returns the same initial handoff without a second turn');
    const placement = JSON.parse(await readFile(join(home, 'persisted-placement-evidence.json'), 'utf8'));
    assert.equal(ctx.agents.get(placement.sessionId), undefined, 'placement lookup must not require waking the session');
    assert.ok(ctx.workspaceRegistry.get(placement.workspaceId));
    assert.deepEqual(ctx.sessionBridgeWorkspace.lookup([placement.sessionId]), [placement]);
    check('cross-directory sidebar placement survives a fresh Host process without waking its session', placement);
    for (const name of [...names, 'session_create']) assert.equal(ctx.tools.get(name), undefined, `${name} leaked into the root tool layer`);
    // Created AFTER mount: tests the real agent/created event path.
    const targetHandle = await create('bridge-host-target', rootB);
    const target = targetHandle.agent;
    const childHandle = await create('bridge-host-child', rootA, { origin: 'subagent', parentSession: caller.id, delegationDepth: 1 });
    const child = childHandle.agent;
    assertScoped(target); assertScoped(child, false);
    assert.notEqual(caller.ctx, target.ctx);
    assert.notEqual(caller.session.header.cwd, target.session.header.cwd);
    assert.equal(caller.session.header.parentSession, undefined);
    assert.equal(target.session.header.parentSession, undefined);
    assert.notEqual(caller.ctx.tools.get('session_list', caller), target.ctx.tools.get('session_list', target),
      'independent agent layers should hold independently registered definitions');
    check('actual Agent.ctx scoped tools for existing and future ordinary roots, not root/subagent layers');

    assert.equal(ctx.agents.get(coldId), undefined);
    assert.equal(ctx.sessions.get(coldId), undefined);
    const initialRequests = requests.length;
    const created = [];
    const offCreated = ctx.on('agent/created', ({ agent }) => { created.push(agent.id); });
    const listed = await invoke(caller, 'session_list', { query: coldId });
    assert.ok(listed.sessions.some(row => row.sessionId === coldId && row.loaded === false));
    assert.ok(!listed.sessions.some(row => row.sessionId === child.id || row.sessionId === caller.id));
    const history = await invoke(caller, 'session_read', { sessionId: coldId, includeTools: true });
    assert.ok(history.records.some(record => record.text?.includes(coldBody)), 'cold history must come from previous process');
    const snapshot = await invoke(caller, 'session_watch', { targets: [{ sessionId: coldId }] });
    assert.equal(snapshot.sessions[0].loaded, false);
    const waiting = await invoke(caller, 'session_watch', { targets: [{ sessionId: coldId, afterCursor: snapshot.sessions[0].cursor }], timeoutMs: 30 });
    assert.equal(waiting.timedOut, true);
    assert.equal(ctx.agents.get(coldId), undefined); assert.equal(ctx.sessions.get(coldId), undefined);
    assert.deepEqual(created, []); assert.equal(requests.length, initialRequests);
    check('cold read/list/snapshot/watch timeout never attach Sessions, create Agents, or dispatch inference', { historyRecords: history.records.length });
    await rejected(caller, 'session_send', { sessionId: child.id, message: 'not routed', requestId: 'child-deny' }, /subagent/i);
    await rejected(child, 'session_list', {}, /UNKNOWN_TOOL|unknown tool/i);

    const persisted = JSON.parse(await readFile(join(home, 'persisted-relay-evidence.json'), 'utf8'));
    assert.equal(ctx.agents.get(persistedRelayTarget), undefined);
    const beforeRestartRetry = requests.length;
    const restartDuplicate = await invoke(caller, 'session_send', persistedRelay);
    const retryTarget = ctx.agents.get(persistedRelayTarget); assert.ok(retryTarget);
    await retryTarget.whenIdle();
    assert.equal(restartDuplicate.duplicate, true);
    assert.equal(restartDuplicate.messageId, persisted.receipt.messageId);
    assert.equal(restartDuplicate.messageId, persisted.messageId);
    assert.equal(restartDuplicate.placement, 'previously-accepted');
    assert.equal(relays(retryTarget).length, 1);
    assert.equal(turns(retryTarget).length, persisted.turns);
    assert.equal(requests.length, beforeRestartRetry, 'retry after restart dispatched a second model request');
    assert.equal(retryTarget.status, 'idle');
    check('same caller and requestId after process restart reuse durable relay without another wake or turn',
      { messageId: restartDuplicate.messageId, turns: persisted.turns });

    // Run model-issued calls through the real AgentLoop and native executor.
    // Keep approval available and set to ask so an accidental plugin request is observable.
    const { setApprovalPolicy } = await load('dsh-user-approval');
    setApprovalPolicy(caller.session, 'ask');
    assert.equal(ctx.approval.effectivePolicy(caller.session), 'ask');
    const beforePermissions = structuredClone(permissionRecords(caller));
    const workspace = await ctx.workspaceRegistry.create(rootB, 'Bridge host workspace');
    const discovery = await invoke(caller, 'session_bridge_list_workspaces', { query: 'BRIDGE HOST WORKSPACE', limit: 1 });
    assert.deepEqual(discovery.items, [{ workspaceId: workspace.id, title: workspace.title, path: workspace.path }]);
    assert.equal(discovery.total, 1);
    assert.equal(discovery.nextOffset, null);
    async function attemptCreate(args) {
      const callId = `bridge-create-${++callCounter}`;
      const approvals = [];
      const offApproval = caller.ctx.on('approval/request', req => {
        approvals.push(req);
        return 'rejected'; // An unexpected request must not hang the source turn.
      });
      const beforeCreated = created.length;
      const beforeEvents = caller.session.snapshotEvents().length;
      plan(caller.id, [async function* () {
        const block = { type: 'tool-call', id: callId, name: 'session_bridge_create', arguments: JSON.stringify(args) };
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'block-end', index: 0, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }, 'session create result observed']);
      try {
        caller.followup(user('Request an ordinary session through the bridge'));
        await caller.whenIdle();
      } finally {
        offApproval();
      }
      assert.equal(approvals.length, 0, 'bridge must not request an approval card');
      assert.equal(ctx.approval.effectivePolicy(caller.session), 'ask');
      assert.deepEqual(permissionRecords(caller), beforePermissions, 'bridge must not change host permission policy');
      const events = caller.session.snapshotEvents().slice(beforeEvents);
      const audit = events.filter(event => ['turn/start', 'approval/asked', 'approval/decided', 'turn/end'].includes(event.type));
      assert.deepEqual(audit.map(event => event.type), ['turn/start', 'turn/end']);
      const results = events.filter(event => event.type === 'tool/result');
      assert.equal(results.length, 1);
      const result = results[0].data.message;
      assert.equal(result.toolCallId, callId);
      return { result, newAgents: created.slice(beforeCreated), callId };
    }
    const offCreateGuard = caller.ctx.tools.guard(exec => exec.name === 'session_bridge_create' ? 'synthetic create policy denial' : undefined);
    try {
      const denied = await attemptCreate({ cwd: rootB, title: 'Denied bridge session' });
      assert.deepEqual(denied.newAgents, []);
      assert.equal(denied.result.isError, true, JSON.stringify(denied.result));
      assert.match(text(denied.result), /synthetic create policy denial/);
      check('real native tool policy can deny session_bridge_create without creating an agent', { callId: denied.callId });
    } finally {
      offCreateGuard();
    }

    for (const [args, error] of [
      [{ title: 'Missing location' }, /Specify cwd, workspaceId, or both/i],
      [{ cwd: rootA, workspaceId: 'nonexistent-workspace', title: 'Unknown project' }, /Workspace not found/i],
      [{ cwd: 'relative', workspaceId: workspace.id, title: 'Invalid directory' }, /absolute Host directory/i],
    ]) {
      const invalid = await attemptCreate(args);
      assert.equal(invalid.result.isError, true, JSON.stringify(invalid.result));
      assert.match(text(invalid.result), error);
      assert.deepEqual(invalid.newAgents, []);
    }

    const workspaceRoot = await realpath(rootB);
    const independentCwd = await realpath(rootA);
    assert.notEqual(independentCwd, workspaceRoot);
    for (const { location, title, expectedCwd, nativeMember = false, bridgeAssociation = null } of [
      { location: { cwd: rootB }, title: 'Bridge session by directory', expectedCwd: workspaceRoot },
      { location: { workspaceId: workspace.id }, title: 'Bridge session by workspace', expectedCwd: workspaceRoot, nativeMember: true },
      { location: { cwd: workspaceRoot, workspaceId: workspace.id }, title: 'Bridge session at project root', expectedCwd: workspaceRoot, nativeMember: true },
      { location: { cwd: independentCwd, workspaceId: workspace.id }, title: 'Bridge session with independent cwd',
        expectedCwd: independentCwd, bridgeAssociation: { workspaceId: workspace.id } },
    ]) {
      const admitted = await attemptCreate({ ...location, title });
      assert.notEqual(admitted.result.isError, true, text(admitted.result));
      const { sessionId, named, title: returnedTitle, workspaceAttached, sidebarPlacementStored } = JSON.parse(text(admitted.result));
      assert.deepEqual(admitted.newAgents, [sessionId]);
      assert.equal(named, true);
      assert.equal(returnedTitle, title);
      const opened = ctx.agents.get(sessionId); assert.ok(opened);
      assertScoped(opened);
      assert.equal(await realpath(opened.session.header.cwd), expectedCwd);
      assert.equal(opened.session.header.parentSession, undefined);
      assert.equal(ctx.sessionTitle.get(opened.session)?.title, title);
      const registeredWorkspace = ctx.workspaceRegistry.get(workspace.id);
      assert.ok(registeredWorkspace);
      assert.equal(await realpath(registeredWorkspace.path), workspaceRoot);
      assert.equal(registeredWorkspace.sessionIds.includes(sessionId), nativeMember);
      assert.equal(workspaceAttached, location.workspaceId ? nativeMember : null);
      assert.equal(sidebarPlacementStored, bridgeAssociation ? true : location.workspaceId ? null : undefined);
      assert.deepEqual(await ctx.get('sessionBridgeWorkspace').lookup([sessionId]),
        bridgeAssociation ? [{ sessionId, ...bridgeAssociation }] : []);
      assert.equal(opened.status, 'idle');
      assert.equal(turns(opened).length, 0);
      assert.equal(opened.session.snapshotEvents().some(event => event.type === 'user/message'), false);
      assert.equal(requests.some(request => request.sessionId === sessionId), false);
      const send = await invoke(caller, 'session_send', { sessionId, message: 'first relay after create', requestId: `new-${sessionId}` });
      assert.equal(send.placement, 'wakeup');
      await opened.whenIdle();
      assert.equal(turns(opened).length, 1);
      assert.equal(relays(opened).length, 1);
      assert.equal(relays(opened)[0].data.source.sessionId, caller.id);
      assert.equal(ctx.sessionTitle.get(opened.session)?.title, title);
      const [firstRequest, ...extraRequests] = requests.filter(request => request.sessionId === sessionId);
      assert.ok(firstRequest?.messages.some(message => text(message).includes('first relay after create')));
      assert.equal(extraRequests.length, 0);
      check('session_bridge_create in a real source turn creates a named idle root with zero approvals, then session_send wakes it',
        { callId: admitted.callId, sessionId, location, cwd: opened.session.header.cwd, workspaceRoot, workspaceAttached, sidebarPlacementStored,
          title, approvalRequests: 0, messageId: send.messageId });
    }

    const idle = await invoke(caller, 'session_send', { sessionId: target.id, message: 'idle relay sentinel', requestId: 'idle-one' });
    assert.equal(idle.accepted, true); assert.equal(idle.placement, 'wakeup');
    assert.equal(idle.persistence, 'flushed'); await target.whenIdle();
    assert.equal(turns(target).length, 1);
    assert.equal(relays(target).length, 1);
    assert.equal(relays(target)[0].data.source.sessionId, caller.id);
    assert.match(text(relays(target)[0].data), /agent relay, not a new human instruction/);
    const idleRequest = requests.find(request => request.sessionId === target.id);
    assert.ok(idleRequest, 'idle relay must reach the actual model adapter');
    const toolDescriptions = new Map(idleRequest.tools.map(tool => [tool.name, tool.description]));
    for (const name of names) assert.ok(toolDescriptions.has(name), `${name} absent from actual AgentLoop model-facing schema`);
    assert.equal(toolDescriptions.has('session_create'), false, 'the isolated model request must not advertise the old bridge name');
    const createDescription = toolDescriptions.get('session_bridge_create');
    assert.match(createDescription, /human user explicitly asks to open a new chat/);
    assert.match(createDescription, /Keep work in the current session by default/);
    assert.match(createDescription, /When the human user also authorized starting work, provide initialPrompt and requestId/);
    const sendDescription = toolDescriptions.get('session_send');
    assert.match(sendDescription, /an idle target wakes and starts a turn/);
    assert.match(sendDescription, /target needs to take action or learn a change that affects its work now/);
    assert.match(sendDescription, /Use session_watch for status and session_read for history without waking/);
    assert.match(sendDescription, /stop notices to sessions already finished/);
    const afterIdle = requests.length;
    await invoke(caller, 'session_list', { query: target.id });
    await invoke(caller, 'session_read', { sessionId: target.id });
    const idleState = await invoke(caller, 'session_watch', { targets: [{ sessionId: target.id }] });
    assert.equal(idleState.sessions[0].running, false);
    const idleWait = await invoke(caller, 'session_watch', { targets: [{ sessionId: target.id, afterCursor: idleState.sessions[0].cursor }], timeoutMs: 30 });
    assert.equal(idleWait.timedOut, true);
    assert.equal(target.status, 'idle'); assert.equal(requests.length, afterIdle); assert.equal(turns(target).length, 1);
    check('loaded idle read/list/watch remain passive and the actual model request includes the explicit creation and actionable send guidance');
    const duplicate = await invoke(caller, 'session_send', { sessionId: target.id, message: 'idle relay sentinel', requestId: 'idle-one' });
    assert.equal(duplicate.duplicate, true); assert.equal(duplicate.messageId, idle.messageId);
    assert.equal(duplicate.placement, 'previously-accepted');
    await target.whenIdle(); assert.equal(requests.length, afterIdle); assert.equal(turns(target).length, 1);
    await rejected(caller, 'session_send', { sessionId: target.id, message: 'changed body', requestId: 'idle-one' }, /different message/i);
    check('cross-root idle send wakes once, attributes relay, flushes and deduplicates without re-wake');

    // Hold only the LLM protocol boundary. AgentLoop, inbox, executor and all
    // event scheduling remain production code. A real tool step forces a safe point.
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let markerExecutions = 0;
    const tools = await load('dsh-tools');
    target.ctx.tools.register(tools.defineTool({ name: 'bridge_host_marker', description: 'Synthetic safe-point marker', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { markerExecutions++; return 'marker done'; } }));
    plan(target.id, [async function* (options) {
      entered.resolve(); await waitGate(options, release);
      const block = { type: 'tool-call', id: 'bridge-marker-call', name: 'bridge_host_marker', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }, 'active relay observed at next safe step']);
    target.followup(user('active original prompt')); await entered.promise;
    assert.equal(target.status, 'running');
    const turnsBefore = turns(target).length;
    const relaysBefore = relays(target).length;
    const beforeActiveRead = requests.length;
    await invoke(caller, 'session_list', { query: target.id });
    await invoke(caller, 'session_read', { sessionId: target.id });
    const state = await invoke(caller, 'session_watch', { targets: [{ sessionId: target.id }] });
    assert.equal(state.sessions[0].running, true); assert.equal(requests.length, beforeActiveRead);
    const changed = invoke(caller, 'session_watch', { targets: [{ sessionId: target.id, afterCursor: state.sessions[0].cursor }], timeoutMs: 2_000 });
    const active = await invoke(caller, 'session_send', { sessionId: target.id, message: 'active relay sentinel', requestId: 'active-one' });
    assert.equal(active.placement, 'next-step');
    assert.equal(target.status, 'running');
    assert.equal(relays(target).length, relaysBefore, 'active stream must not be interrupted to claim steering');
    const observed = await changed;
    assert.equal(observed.timedOut, false); assert.equal(observed.sessions[0].changed, true);
    release.resolve(); await target.whenIdle();
    assert.equal(markerExecutions, 1); assert.equal(turns(target).length, turnsBefore);
    assert.equal(relays(target).length, relaysBefore + 1);
    const activeRequests = requests.filter(request => request.sessionId === target.id);
    assert.ok(activeRequests.at(-1).messages.some(message => text(message).includes('active relay sentinel')));
    assert.ok(!activeRequests.at(-2).messages.some(message => text(message).includes('active relay sentinel')));
    assert.deepEqual(target.session.snapshotEvents().at(-1).data.reason, { kind: 'completed' });
    check('cross-root active steer preserves current stream/turn and completed tool, claims relay at next safe step');

    // Cold send must invoke the FORMAL Controller, not directly agents.resume.
    assert.equal(ctx.agents.get(coldId), undefined);
    const coldSelection = JSON.parse(await readFile(join(home, 'cold-selection-evidence.json'), 'utf8'));
    assert.notEqual(coldSelection.pid, process.pid, 'cold selection proof requires a separate process');
    assert.equal(coldSelection.selectedPreset, selectedPreset);
    assert.equal(coldSelection.selectedPermission, selectedPermission);
    let resumeSource;
    const offResume = ctx.on('agent/created', ({ agent, source }) => { if (agent.id === coldId) resumeSource = source; });
    const coldSend = await invoke(caller, 'session_send', { sessionId: coldId, message: 'cold resume relay sentinel', requestId: 'cold-one' });
    const resumed = ctx.agents.get(coldId); assert.ok(resumed);
    await resumed.whenIdle(); assertScoped(resumed);
    assert.equal(coldSend.placement, 'wakeup'); assert.equal(coldSend.persistence, 'flushed');
    assert.equal(resumed.session.header.cwd, workspaceRoot);
    assert.ok(resumed.session.snapshotEvents().some(event => event.type === 'user/message' && text(event.data) === coldBody));
    assert.ok(requests.filter(request => request.sessionId === coldId).some(request => request.messages.some(message => text(message).includes(coldBody))));
    assert.equal(relays(resumed).length, 1);
    assert.deepEqual(resumed.model.current(), { provider, model: selectedModel, reasoningEffort: selectedEffort });
    const resumedRequest = requests.find(request => request.sessionId === coldId); assert.ok(resumedRequest);
    assert.equal(resumedRequest.provider, provider);
    assert.equal(resumedRequest.model, selectedModel);
    assert.equal(resumedRequest.reasoningEffort, selectedEffort);
    assert.notEqual(resumedRequest.model, model, 'restore fell back to deployment default instead of persisted selection');
    assert.equal(resumed.session.header.agentPreset, coldSelection.headerPreset);
    assert.notEqual(resumed.session.header.agentPreset, selectedPreset);
    assert.notEqual(ctx.agentPresets.defaultId, selectedPreset);
    assertSelectedComposition(resumed);
    assert.ok(resumedRequest.messages.some(message => text(message).includes(presetPersona)),
      'cold request lost the actual non-default preset persona');
    assert.equal(ctx.permissionPresets.current(resumed.session), selectedPermission);
    assert.equal(ctx.sandboxPolicy.resolve({ session: resumed.session }).mode, 'workspace-write');
    assert.equal(ctx.approval.effectivePolicy(resumed.session), 'ask');
    assert.deepEqual(permissionRecords(resumed), coldSelection.permissionRecords,
      'cold restore or bridge relay rewrote the existing permission identity/knob records');
    check('formal cold restore mounts actual non-default preset and leaves existing permission records unchanged',
      { seedPid: coldSelection.pid, pid: process.pid, headerPreset: resumed.session.header.agentPreset,
        defaultPreset: ctx.agentPresets.defaultId, composedPreset: ctx.agentPresets.composedPreset(resumed.ctx),
        permission: ctx.permissionPresets.current(resumed.session), sandbox: ctx.sandboxPolicy.resolve({ session: resumed.session }).mode,
        approval: ctx.approval.effectivePolicy(resumed.session), permissionRecords: permissionRecords(resumed) });
    check('formal cold restore retains non-default selected model and reasoning effort in actual LLM request',
      { provider: resumedRequest.provider, model: resumedRequest.model, reasoningEffort: resumedRequest.reasoningEffort });
    assert.equal(resumeSource, 'resume');
    offResume(); offCreated();
    check('formal SessionController.resolveAgent cold-restores previous-process history and scoped tools', { sessionId: coldId, source: resumeSource, cwd: resumed.session.header.cwd });

    // Native monotonic policy still owns admission: bridge must not bypass a denial.
    const offGuard = caller.ctx.tools.guard(exec => exec.name === 'session_send' ? 'synthetic policy denial' : undefined);
    const beforeDenial = relays(target).length;
    await rejected(caller, 'session_send', { sessionId: target.id, message: 'must not arrive', requestId: 'denied' }, /synthetic policy denial/);
    assert.equal(relays(target).length, beforeDenial); offGuard();
    check('real native tool pipeline guard denial does not deliver');

    // Dispose one Agent while the plugin remains; remaining scopes keep working.
    await targetHandle.dispose(); assert.equal(ctx.agents.get(target.id), undefined); assertScoped(target, false); assertScoped(caller);
    const unloadSnapshot = await invoke(caller, 'session_watch', { targets: [{ sessionId: coldId }] });
    // Public Cordis dispatch inspection counts listeners without invoking them.
    // Real StateListener adds session/event listeners only after observeState starts.
    const stateListeners = () => ctx.events.dispatch('emit', ['session/event', resumed.session, { type: 'unused-count-probe' }]).length;
    const listenerBaseline = stateListeners();
    let watchSettled = false;
    const pending = raw(caller, 'session_watch', { targets: [{ sessionId: coldId, afterCursor: unloadSnapshot.sessions[0].cursor }], timeoutMs: 30_000 })
      .then(result => { watchSettled = true; return result; });
    const observationDeadline = Date.now() + 2_000;
    while (stateListeners() === listenerBaseline && !watchSettled && Date.now() < observationDeadline) await setImmediate();
    assert.equal(watchSettled, false, 'watch settled before unload: invalid arguments or changed cursor would be false cancellation evidence');
    const subscribedListeners = stateListeners();
    assert.ok(subscribedListeners > listenerBaseline, 'real SessionController.observeState did not install a StateListener');
    await plugin.dispose(); plugin = undefined;
    const cancelled = await pending;
    assert.equal(cancelled.isError, true, 'unload must abort a pending watch rather than leave a timer/subscription');
    // Internal bridge lifetime cancellation is a DOM AbortError; the host only
    // adds ABORTED info when the ORIGINAL executor signal was also cancelled.
    // Require the actual cancellation identity/message, not just any isError.
    assert.match(cancelled.error.message, /(?:operation|signal).*aborted|AbortError/i);
    assert.doesNotMatch(cancelled.error.message, /integer|30000|parameter|argument|unexpected|observation ended/i);
    if (cancelled.error.info !== undefined) {
      assert.equal(cancelled.error.info.name, 'AbortError');
      assert.equal(cancelled.error.info.code, 'ABORTED');
    }
    assert.equal(stateListeners(), listenerBaseline, 'unload leaked the real StateListener subscription');
    check('unload cancels an actually subscribed watch (not parameter rejection) and removes its real listener',
      { listenerBaseline, subscribedListeners, listenersAfter: stateListeners(), cancellation: cancelled.error });
    for (const agent of [caller, resumed, retryTarget, child]) assertScoped(agent, false);
    for (const name of names) assert.equal(ctx.tools.get(name), undefined);
    const { agent: afterUnload } = await create('bridge-host-after-unload', rootA); assertScoped(afterUnload, false);
    // Repeated lifecycle also catches duplicate registration/leaked event listeners.
    plugin = ctx.plugin(Plugin); await plugin; assertScoped(caller); assertScoped(afterUnload); assertScoped(child, false);
    const afterRemount = await invoke(caller, 'session_list', { query: coldId });
    assert.equal(afterRemount.sessions.filter(row => row.sessionId === coldId).length, 1);
    await plugin.dispose(); plugin = undefined; assertScoped(caller, false);
    check('Agent disposal and plugin unload remove tools/listeners, abort watches, and permit a clean remount');
    await childHandle.dispose();
  }
} finally {
  await plugin?.dispose();
  await ctx.fiber.dispose();
  console.log(`SESSION_BRIDGE_RUNTIME_EVIDENCE ${JSON.stringify({ phase, runtimeVersion, pid: process.pid,
    node: process.version, installedPlugin: pluginURL.href, noActualInference: true,
    requests: requests.map(request => ({ sessionId: request.sessionId, provider: request.provider, model: request.model,
      reasoningEffort: request.reasoningEffort, tools: request.tools.map(tool => tool.name) })), mounted, checks })}`);
}
