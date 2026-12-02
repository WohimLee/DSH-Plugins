import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionBridge } from '../lib/bridge.js';
import { apply, registerTools } from '../lib/index.js';

const toolNames = ['session_bridge_create', 'session_list', 'session_read', 'session_send', 'session_watch'];

function scope() {
  const tools = new Map();
  const effects = [];
  const removed = [];
  return {
    registered: tools, removed,
    tools: { register(tool) {
      assert.equal(tools.has(tool.name), false, `duplicate tool: ${tool.name}`);
      tools.set(tool.name, tool);
      return () => { if (tools.delete(tool.name)) removed.push(tool.name); };
    } },
    get(name) { return name === 'tools' ? this.tools : undefined; },
    effect(create) {
      const dispose = create();
      let active = true;
      const cleanup = () => { if (active) { active = false; dispose?.(); } };
      effects.push(cleanup);
      return cleanup;
    },
    dispose() { for (const dispose of [...effects].reverse()) dispose(); },
  };
}

function environment() {
  const agents = new Map();
  const listeners = new Map();
  const sessionEvents = new WeakMap();
  const projections = new Set();
  const root = scope();
  const calls = [];
  const deliveriesOf = session => {
    const deliveries = Object.create(null);
    for (const event of sessionEvents.get(session) ?? []) {
      if (event.type !== 'agent/inbox/spliced') continue;
      for (const message of event.data.inserted) {
        const source = message.source;
        if (source.kind === 'session-bridge') deliveries[source.deliveryKey] = { messageId: message.id, bodyHash: source.bodyHash };
      }
    }
    return deliveries;
  };
  const ctx = Object.assign(root, {
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    get(name) { return name === 'approval' ? this.approval : root.tools; },
    approval: { async request() { return 'allowed-once'; } },
    workspaceRegistry: { archivedSessionIds: [], get: () => ({ path: process.cwd() }) },
    sessionProjections: {
      async register(definition) {
        projections.add(definition);
        root.effect(() => () => projections.delete(definition));
        return { stateOf: deliveriesOf };
      },
    },
    logger: { warn() {} },
    on(name, callback) {
      const callbacks = listeners.get(name) ?? new Set();
      callbacks.add(callback);
      listeners.set(name, callbacks);
      root.effect(() => () => callbacks.delete(callback));
    },
    sessionController: {
      async create(args) { calls.push(['create', args]); return { sessionId: 'new-session' }; },
      async rename(args) { calls.push(['rename', args]); return { title: args.title, seq: 1 }; },
      async list(args, abort) { abort.throwIfAborted(); calls.push(['list', args]); return { items: [] }; },
      async events(args) { calls.push(['events', args]); return { cursor: -1, records: [], hasMore: false }; },
      async state(args) { calls.push(['state', args]); return { cursor: -1, active: true, running: false, pendingInput: [], queue: [] }; },
      async resolveAgent(id) { calls.push(['resolve', id]); return { agent: agents.get(id) }; },
    },
    sessionQuery: { async observeSession(id) {
      calls.push(['header', id]);
      return { header: { origin: 'user' }, [Symbol.dispose]() { calls.push(['dispose-header', id]); } };
    } },
    sessions: { async flush() { return true; } },
  });
  function add(id, origin = 'user', running = false) {
    const agentCtx = scope();
    const durable = [];
    const agent = {
      id, ctx: agentCtx, status: running ? 'running' : 'idle',
      session: { id, header: { origin } },
      steer(message) { calls.push(['steer', message]); durable.push({ type: 'agent/inbox/spliced', data: { inserted: [message] } }); },
    };
    sessionEvents.set(agent.session, durable);
    agents.set(id, agent);
    return agent;
  }
  function emit(name, agent) { for (const callback of listeners.get(name) ?? []) callback({ agent }); }
  const caller = add('caller');
  const target = add('target');
  return { ctx, agents, calls, add, emit, caller, target, deliveriesOf };
}

const execution = agent => ({ agent, signal: new AbortController().signal });

test('create fails closed before mutation without explicit approval', async () => {
  const f = environment();
  registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
  const create = f.ctx.registered.get('session_bridge_create');
  const args = { cwd: process.cwd(), title: 'Scoped chat' };
  for (const outcome of ['rejected', 'unavailable', 'cancelled']) {
    f.ctx.approval.request = async req => {
      assert.equal(req.agent, f.caller);
      assert.match(req.reason, /Scoped chat/);
      assert.ok(req.reason.includes(process.cwd()));
      return outcome;
    };
    await assert.rejects(create.execute(args, execution(f.caller)), /not approved/);
  }
  delete f.ctx.approval;
  await assert.rejects(create.execute(args, execution(f.caller)), /approval service/);
  assert.deepEqual(f.calls, []);
});

test('create refuses a workspace moved while approval was pending', async () => {
  const f = environment();
  registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
  f.ctx.approval.request = async () => {
    f.ctx.workspaceRegistry.get = () => ({ path: '/' });
    return 'allowed-once';
  };
  await assert.rejects(f.ctx.registered.get('session_bridge_create').execute({ workspaceId: 'workspace-1', title: 'Scoped chat' }, execution(f.caller)), /Workspace changed/);
  assert.deepEqual(f.calls, []);
});

test('create returns an existing ID on attachment or rename failure without starting a turn', async () => {
  const f = environment();
  registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
  const create = f.ctx.registered.get('session_bridge_create');
  const args = { workspaceId: 'workspace-1', title: 'Scoped chat' };
  f.ctx.sessionController.rename = async () => { throw new Error('rename did not commit'); };
  const unnamed = await create.execute(args, execution(f.caller));
  assert.equal(unnamed.sessionId, 'new-session');
  assert.equal(unnamed.named, false);
  assert.equal(unnamed.workspaceAttached, true);
  assert.deepEqual(f.calls, [['create', { workspaceId: 'workspace-1' }]]);
  f.ctx.sessionController.create = async () => { throw Object.assign(new Error('attachment failed'), {
    code: 'session/workspace-attach-failed', details: { sessionId: 'unattached-session' },
  }); };
  const unattached = await create.execute(args, execution(f.caller));
  assert.equal(unattached.sessionId, 'unattached-session');
  assert.equal(unattached.workspaceAttached, false);
  assert.match(unattached.notice, /Do not retry/);
});

test('registerTools uses real defineTool schema validation and serializable JSON presentation', async () => {
  const f = environment();
  const lifetime = new AbortController();
  const dispose = registerTools(f.ctx, new SessionBridge(f.ctx, lifetime.signal, f.deliveriesOf));
  assert.equal(f.ctx.registered.has('session_create'), false, 'the bridge must not register the old host tool name');
  assert.deepEqual([...f.ctx.registered.keys()].sort(), toolNames);
  const valid = {
    session_bridge_create: { workspaceId: 'example-workspace', title: 'Example session' },
    session_list: {},
    session_read: { sessionId: 'target' },
    session_send: { sessionId: 'target', message: 'synthetic message', requestId: 'smoke-1' },
    session_watch: { targets: [{ sessionId: 'target' }] },
  };
  for (const name of toolNames) {
    const tool = f.ctx.registered.get(name);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.parameters.properties, 'object');
    const args = valid[name];
    const result = await tool.execute(args, execution(f.caller));
    const rendered = tool.output.render(args, result);
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].type, 'text');
    assert.deepEqual(JSON.parse(rendered[0].text), result);
  }
  assert.equal(f.ctx.registered.get('session_list').isConcurrencySafe({}), true);
  assert.equal(f.ctx.registered.get('session_read').isConcurrencySafe({ sessionId: 'target' }), true);
  assert.equal(f.ctx.registered.get('session_watch').isConcurrencySafe(valid.session_watch), true);
  for (const [name, args] of [
    ['session_list', { limit: '1' }],
    ['session_list', { offset: 0.5 }],
    ['session_read', {}],
    ['session_read', { sessionId: 42 }],
    ['session_send', { sessionId: 'target', message: 'missing requestId' }],
    ['session_send', { sessionId: 'target', message: 42, requestId: 'x' }],
    ['session_watch', { targets: [{ sessionId: 'target', unexpected: 'no' }] }],
    ['session_watch', { targets: [{ afterCursor: 'a'.repeat(64) }] }],
  ]) {
    const before = f.calls.length;
    await assert.rejects(f.ctx.registered.get(name).execute(args, execution(f.caller)), { name: 'ToolArgsError' });
    assert.equal(f.calls.length, before, `${name} must reject malformed schema before service access`);
  }
  dispose();
  assert.equal(f.ctx.registered.size, 0);
  assert.deepEqual(f.ctx.removed, [...toolNames].reverse());
});

test('tool boundary refuses missing, forged and subagent caller identities', async () => {
  const f = environment();
  registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
  const tool = f.ctx.registered.get('session_list');
  for (const caller of [undefined, { ...f.caller }, f.add('child', 'subagent')]) {
    await assert.rejects(tool.execute({}, execution(caller)), /ordinary calling session/i);
  }
  assert.equal(f.calls.length, 0);
});

test('runtime value bounds reject schema-valid invalid arguments before touching services', async t => {
  const invalid = [
    ['session_list', { limit: 0 }], ['session_list', { limit: 51 }],
    ['session_list', { offset: -1 }], ['session_list', { offset: 1000001 }],
    ['session_list', { query: 'q'.repeat(257) }],
    ['session_read', { sessionId: 'target', limit: 0 }], ['session_read', { sessionId: 'target', limit: 31 }],
    ['session_read', { sessionId: 'target', beforeSeq: -1 }], ['session_read', { sessionId: 'target', throughSeq: -2 }],
    ['session_send', { sessionId: 'target', message: 'ok', requestId: '' }],
    ['session_send', { sessionId: 'target', message: 'ok', requestId: 'r'.repeat(129) }],
    ['session_send', { sessionId: 'target', message: 'ok', requestId: 'line\nbreak' }],
    ['session_send', { sessionId: 'target', message: ' ', requestId: 'valid' }],
    ['session_send', { sessionId: 'target', message: 'x'.repeat(16001), requestId: 'valid' }],
    ['session_watch', { targets: [] }],
    ['session_watch', { targets: Array.from({ length: 9 }, (_, i) => ({ sessionId: `target-${i}` })) }],
    ['session_watch', { targets: [{ sessionId: 'target' }, { sessionId: 'target' }] }],
    ['session_watch', { targets: [{ sessionId: 'target', afterCursor: 'invalid' }] }],
    ['session_watch', { targets: [{ sessionId: 'target' }], timeoutMs: -1 }],
    ['session_watch', { targets: [{ sessionId: 'target' }], timeoutMs: 30001 }],
  ];
  for (const [index, [name, args]] of invalid.entries()) await t.test(`${name} invalid case ${index + 1}`, async () => {
    const f = environment();
    registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
    await assert.rejects(f.ctx.registered.get(name).execute(args, execution(f.caller)));
    assert.equal(f.calls.length, 0, 'invalid argument must not query/resolve/steer');
  });
  for (const name of ['session_read', 'session_send', 'session_watch']) await t.test(`${name} invalid session ID`, async () => {
    for (const sessionId of ['', ' ', 'x'.repeat(257), 'bad\nID']) {
      const f = environment();
      registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
      const args = name === 'session_read' ? { sessionId }
        : name === 'session_send' ? { sessionId, message: 'ok', requestId: 'valid' }
          : { targets: [{ sessionId }] };
      await assert.rejects(f.ctx.registered.get(name).execute(args, execution(f.caller)));
      assert.equal(f.calls.length, 0);
    }
  });
});

test('inclusive numeric bounds and empty-history throughSeq are accepted', async () => {
  const f = environment();
  registerTools(f.ctx, new SessionBridge(f.ctx, new AbortController().signal, f.deliveriesOf));
  await f.ctx.registered.get('session_list').execute({ offset: 1000000, limit: 50, query: 'q'.repeat(256) }, execution(f.caller));
  const empty = await f.ctx.registered.get('session_read').execute({ sessionId: 'target', limit: 30, beforeSeq: 0, throughSeq: -1 }, execution(f.caller));
  assert.deepEqual(empty.records, []);
  assert.equal(empty.throughSeq, -1);
  const sent = await f.ctx.registered.get('session_send').execute({ sessionId: 'target', message: 'x'.repeat(16000), requestId: 'r'.repeat(128) }, execution(f.caller));
  assert.equal(sent.accepted, true);
});

test('apply registers tools for already running ordinary Agents and future Agents, never subagents', async () => {
  const f = environment();
  const running = f.add('already-running', 'user', true);
  const child = f.add('child', 'subagent');
  await apply(f.ctx);
  for (const agent of [f.caller, f.target, running]) assert.deepEqual([...agent.ctx.registered.keys()].sort(), toolNames);
  assert.equal(child.ctx.registered.size, 0);
  assert.equal(f.ctx.registered.size, 0, 'tools belong to each ordinary agent scope, not the profile root');
  const future = f.add('future');
  f.emit('agent/created', future);
  assert.deepEqual([...future.ctx.registered.keys()].sort(), toolNames);
  f.emit('agent/created', future);
  assert.equal(future.ctx.registered.size, toolNames.length, 'duplicate creation must not register again');
  const futureChild = f.add('future-child', 'subagent');
  f.emit('agent/created', futureChild);
  assert.equal(futureChild.ctx.registered.size, 0);
  // Captured running Agent has executable tools, not merely registration metadata.
  const result = await running.ctx.registered.get('session_list').execute({}, execution(running));
  assert.deepEqual(result.sessions, []);
  f.emit('agent/disposed', future);
  assert.equal(future.ctx.registered.size, 0);
  f.ctx.dispose();
  for (const agent of [f.caller, f.target, running, future]) {
    assert.equal(agent.ctx.registered.size, 0);
    assert.equal(agent.ctx.removed.length, toolNames.length);
    agent.ctx.dispose();
    assert.equal(agent.ctx.removed.length, toolNames.length, 'agent teardown after plugin unload is harmless');
  }
});

test('plugin unload aborts in-flight tool work and removes existing tools/listeners', async () => {
  const f = environment();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  let observedSignal;
  f.ctx.sessionController.list = async (_args, abort) => {
    observedSignal = abort;
    started();
    return new Promise((_resolve, reject) => {
      abort.addEventListener('abort', () => reject(abort.reason), { once: true });
      if (abort.aborted) reject(abort.reason);
    });
  };
  await apply(f.ctx);
  const tool = f.caller.ctx.registered.get('session_list');
  const own = new AbortController();
  const pending = tool.execute({}, { agent: f.caller, signal: own.signal });
  await ready;
  f.ctx.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(observedSignal.aborted, true);
  assert.equal(own.signal.aborted, false);
  assert.equal(f.caller.ctx.registered.size, 0);
  const afterUnload = f.add('after-unload');
  f.emit('agent/created', afterUnload);
  assert.equal(afterUnload.ctx.registered.size, 0);
});
