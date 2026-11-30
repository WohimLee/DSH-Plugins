import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SessionBridge, eventView, MAX_TEXT } from '../lib/bridge.js';

const text = value => [{ type: 'text', text: value }];
const wire = (seq, type, data) => ({ seq, type, data, time: seq * 1000 });
const user = (seq, value) => wire(seq, 'user/message', { content: text(value), source: { kind: 'human', form: 'message' } });
const assistant = (seq, value) => wire(seq, 'assistant/message', { message: { content: text(value) } });
const signal = () => new AbortController().signal;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

// Only service boundaries are replaced. Messages and all bridge operations are real.
function fixture() {
  const agents = new Map();
  const headers = new Map();
  const histories = new Map();
  const states = new Map();
  const sessionEvents = new WeakMap();
  const calls = { headers: [], disposed: [], events: [], resolved: [], flush: [], list: 0 };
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
  const ctx = {
    agents: { get: id => agents.get(id) },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionQuery: {
      async observeSession(id, options) {
        options.signal.throwIfAborted();
        calls.headers.push({ id, options });
        if (!headers.has(id)) throw new Error('Unknown session');
        return { header: headers.get(id), [Symbol.dispose]() { calls.disposed.push(id); } };
      },
    },
    sessionController: {
      async list(_args, abort) {
        abort.throwIfAborted();
        calls.list++;
        return { items: [...headers].map(([sessionId, header]) => ({
          sessionId, origin: header.origin, cwd: header.cwd, agentAvailable: agents.has(sessionId),
          running: agents.get(sessionId)?.status === 'running', updatedAt: 100,
          projections: { values: { title: header.title ?? sessionId } },
        })) };
      },
      async resolveAgent(id) {
        calls.resolved.push(id);
        return agents.has(id) ? { agent: agents.get(id) } : { error: new Error('Cannot resolve session') };
      },
      async events(args, abort) {
        abort.throwIfAborted();
        calls.events.push(args);
        const all = histories.get(args.address.sessionId) ?? [];
        const cursor = args.throughSeq ?? all.at(-1)?.seq ?? 0;
        const available = all.filter(event => event.seq <= cursor && (args.beforeSeq === undefined || event.seq < args.beforeSeq));
        const selected = available.slice(-args.maxMessages);
        return { cursor, hasMore: available.length > selected.length, records: selected.map(event => ({ event })) };
      },
      async state({ sessionId }, abort) {
        abort.throwIfAborted();
        return states.get(sessionId);
      },
      async *observeState() { throw new Error('Unexpected observation'); },
    },
    sessions: { async flush(session) { calls.flush.push(session.id); return true; } },
  };
  function add(id, options = {}) {
    const header = { origin: options.origin ?? 'user', cwd: options.cwd ?? '/synthetic/project', title: options.title ?? id };
    headers.set(id, header);
    histories.set(id, []);
    states.set(id, { cursor: 0, active: true, running: options.running ?? false, pendingInput: [], queue: [] });
    const durable = [];
    const steered = [];
    const agent = {
      id, status: options.running ? 'running' : 'idle',
      session: { id, header },
      steer(message) {
        steered.push(message);
        durable.push(wire(durable.length + 1, 'agent/inbox/spliced', { inserted: [message] }));
      },
      steered, durable,
    };
    sessionEvents.set(agent.session, durable);
    if (options.loaded !== false) agents.set(id, agent);
    return agent;
  }
  const caller = add('caller');
  const target = add('target');
  const lifetime = new AbortController();
  return { ctx, agents, headers, histories, states, calls, caller, target, add, lifetime, deliveriesOf, bridge: new SessionBridge(ctx, lifetime.signal, deliveriesOf) };
}

const delivery = (extra = {}) => ({ sessionId: 'target', message: '合成协调消息 🌍', requestId: 'logical-delivery-1', ...extra });

test('caller identity must be the live ordinary Agent, not an ID lookalike or subagent', () => {
  const f = fixture();
  assert.equal(f.bridge.caller(f.caller), f.caller);
  for (const caller of [undefined, { ...f.caller }, f.add('child', { origin: 'subagent' })]) {
    assert.throws(() => f.bridge.caller(caller), /ordinary calling session/i);
  }
  f.agents.delete(f.caller.id);
  assert.throws(() => f.bridge.caller(f.caller), /ordinary calling session/i);
});

test('list excludes self/subagents, filters archives and paginates ordinary cold sessions without waking', async () => {
  const f = fixture();
  f.add('child', { origin: 'subagent', title: 'needle' });
  f.add('cold', { loaded: false, title: 'Needle cold' });
  f.add('other', { title: 'Needle other' });
  f.add('archived', { title: 'Needle archived' });
  f.ctx.workspaceRegistry.archivedSessionIds.push('archived');
  const first = await f.bridge.list(f.caller, { query: ' NEEDLE ', limit: 1 }, signal());
  assert.deepEqual(first.sessions.map(s => s.sessionId), ['cold']);
  assert.equal(first.sessions[0].loaded, false);
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  const second = await f.bridge.list(f.caller, { query: 'needle', offset: first.nextOffset, limit: 1 }, signal());
  assert.deepEqual(second.sessions.map(s => s.sessionId), ['other']);
  assert.equal(second.nextOffset, null);
  const archive = await f.bridge.list(f.caller, { archived: true }, signal());
  assert.deepEqual(archive.sessions.map(s => s.sessionId), ['archived']);
  assert.equal(archive.sessions[0].archived, true);
  assert.deepEqual(f.calls.resolved, []);
});

test('send rejects self, archived and subagent targets before resolving or inserting input', async t => {
  for (const kind of ['self', 'archived', 'subagent']) await t.test(kind, async () => {
    const f = fixture();
    let targetId = 'target';
    if (kind === 'self') targetId = 'caller';
    if (kind === 'archived') f.ctx.workspaceRegistry.archivedSessionIds.push('target');
    if (kind === 'subagent') f.target.session.header.origin = 'subagent';
    await assert.rejects(f.bridge.send(f.caller, delivery({ sessionId: targetId }), signal()), /calling session|archived|subagent/i);
    assert.equal(f.target.steered.length, 0);
    assert.equal(f.caller.steered.length, 0);
    assert.deepEqual(f.calls.resolved, []);
    assert.deepEqual(f.calls.flush, []);
    assert.equal(f.calls.headers.length, f.calls.disposed.length);
  });
});

test('send cold-resolves an ordinary target and steers an attributed non-human relay', async () => {
  const f = fixture();
  f.agents.delete('target');
  f.ctx.sessionController.resolveAgent = async id => {
    f.calls.resolved.push(id);
    f.agents.set(id, f.target);
    return { agent: f.target };
  };
  const result = await f.bridge.send(f.caller, delivery(), signal());
  assert.equal(result.accepted, true);
  assert.equal(result.duplicate, false);
  assert.equal(result.placement, 'wakeup');
  assert.equal(result.persistence, 'flushed');
  assert.deepEqual(f.calls.resolved, ['target']);
  assert.deepEqual(f.calls.disposed, ['target']);
  assert.equal(f.calls.headers[0].options.projectionMode, 'none');
  const message = f.target.steered[0];
  assert.equal(result.messageId, message.id);
  assert.equal(message.source.kind, 'session-bridge');
  assert.equal(message.source.form, 'relay');
  assert.equal(message.source.sessionId, 'caller');
  assert.equal(message.source.bodyHash, createHash('sha256').update(delivery().message).digest('hex'));
  assert.match(message.source.deliveryKey, /^[a-f0-9]{64}$/);
  assert.match(message.content[0].text, /agent relay, not a new human instruction/i);
  assert.ok(message.content[0].text.endsWith(delivery().message));
});

test('running target receives steer at next-step without cancellation or another start API', async () => {
  const f = fixture();
  f.target.status = 'running';
  f.target.cancel = () => assert.fail('must not cancel target');
  f.target.start = () => assert.fail('must not start target directly');
  const result = await f.bridge.send(f.caller, delivery(), signal());
  assert.equal(result.placement, 'next-step');
  assert.equal(f.target.steered.length, 1);
});

test('durable requestId retry is idempotent across bridge instances and rejects changed content', async () => {
  const f = fixture();
  const first = await f.bridge.send(f.caller, delivery(), signal());
  const restarted = new SessionBridge(f.ctx, f.lifetime.signal, f.deliveriesOf);
  const retry = await restarted.send(f.caller, delivery(), signal());
  assert.equal(retry.accepted, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.messageId, first.messageId);
  assert.equal(retry.placement, 'previously-accepted');
  assert.equal(f.target.steered.length, 1);
  await assert.rejects(restarted.send(f.caller, delivery({ message: 'different content' }), signal()), /requestId.*different message/i);
  assert.equal(f.target.steered.length, 1);
  const distinct = await restarted.send(f.caller, delivery({ requestId: 'logical-delivery-2' }), signal());
  assert.equal(distinct.duplicate, false);
  assert.equal(f.target.steered.length, 2);
  assert.notEqual(f.target.steered[0].source.deliveryKey, f.target.steered[1].source.deliveryKey);
});

test('concurrent identical retries insert one message and conflicting retry cannot replace it', async () => {
  const f = fixture();
  const results = await Promise.all([
    f.bridge.send(f.caller, delivery(), signal()),
    f.bridge.send(f.caller, delivery(), signal()),
  ]);
  assert.equal(f.target.steered.length, 1);
  assert.equal(new Set(results.map(r => r.messageId)).size, 1);
  assert.deepEqual(results.map(r => r.duplicate).sort(), [false, true]);
  const other = fixture();
  const conflicts = await Promise.allSettled([
    other.bridge.send(other.caller, delivery(), signal()),
    other.bridge.send(other.caller, delivery({ message: 'conflicting simultaneous content' }), signal()),
  ]);
  assert.equal(conflicts.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(conflicts.filter(r => r.status === 'rejected').length, 1);
  assert.match(conflicts.find(r => r.status === 'rejected').reason.message, /requestId.*different message/i);
  assert.equal(other.target.steered.length, 1);
});

test('requestId namespaces include caller and destination', async () => {
  const f = fixture();
  const another = f.add('another-caller');
  const otherTarget = f.add('other-target');
  await f.bridge.send(f.caller, delivery(), signal());
  await f.bridge.send(another, delivery(), signal());
  await f.bridge.send(f.caller, delivery({ sessionId: otherTarget.id }), signal());
  const messages = [...f.target.steered, ...otherTarget.steered];
  assert.equal(new Set(messages.map(m => m.source.deliveryKey)).size, 3);
});

test('flush false or failure preserves accepted input as unconfirmed and retry does not re-steer', async t => {
  for (const mode of ['false', 'throw']) await t.test(mode, async () => {
    const f = fixture();
    f.ctx.sessions.flush = async () => {
      if (mode === 'throw') throw new Error('synthetic disk failure');
      return false;
    };
    const result = await f.bridge.send(f.caller, delivery(), signal());
    assert.equal(result.accepted, true);
    assert.equal(result.persistence, 'unconfirmed');
    const retry = await f.bridge.send(f.caller, delivery(), signal());
    assert.equal(retry.duplicate, true);
    assert.equal(retry.persistence, 'unconfirmed');
    assert.equal(f.target.steered.length, 1);
  });
});

test('abort before send or during cold resolution never inserts input', async t => {
  for (const stage of ['before', 'resolve']) await t.test(stage, async () => {
    const f = fixture();
    const abort = new AbortController();
    if (stage === 'before') abort.abort();
    else f.ctx.sessionController.resolveAgent = async () => { abort.abort(); return { agent: f.target }; };
    await assert.rejects(f.bridge.send(f.caller, delivery(), abort.signal), { name: 'AbortError' });
    assert.equal(f.target.steered.length, 0);
    assert.deepEqual(f.calls.flush, []);
    assert.equal(f.calls.headers.length, f.calls.disposed.length);
  });
});

test('final send checks reject archive, replacement, subagent and stale caller races', async t => {
  for (const race of ['archive', 'replacement', 'subagent', 'caller']) await t.test(race, async () => {
    const f = fixture();
    f.ctx.sessionController.resolveAgent = async () => {
      if (race === 'archive') f.ctx.workspaceRegistry.archivedSessionIds.push('target');
      if (race === 'replacement') f.agents.set('target', { ...f.target });
      if (race === 'subagent') f.target.session.header.origin = 'subagent';
      if (race === 'caller') f.agents.delete('caller');
      return { agent: f.target };
    };
    await assert.rejects(f.bridge.send(f.caller, delivery(), signal()), /unavailable|ordinary calling session/i);
    assert.equal(f.target.steered.length, 0);
  });
});

test('resolve errors propagate without steer and header observations always dispose', async () => {
  const f = fixture();
  const error = new Error('synthetic resolve error');
  f.ctx.sessionController.resolveAgent = async () => ({ error });
  await assert.rejects(f.bridge.send(f.caller, delivery(), signal()), value => value === error);
  assert.deepEqual(f.calls.disposed, ['target']);
  assert.equal(f.target.steered.length, 0);
});

test('eventView exposes only bounded text and approved metadata, never reasoning or attachment bytes', () => {
  const raw = wire(7, 'user/message', {
    source: { kind: 'session-bridge', sessionId: 'producer', secret: 'SOURCE_SECRET' },
    content: [...text('abcdef'), { type: 'image', data: 'ATTACHMENT_BYTES' }, { type: 'reasoning', text: 'PRIVATE_REASONING' }],
    headers: { authorization: 'AUTH_SECRET' },
  });
  assert.deepEqual(eventView(raw, false, 4), {
    seq: 7, time: 7000, kind: 'user/message', source: { kind: 'session-bridge', sessionId: 'producer' }, text: 'abcd', truncated: true,
  });
  for (const type of ['agent/request', 'assistant/reasoning', 'agent/inbox/spliced', 'session/header', 'unknown']) {
    assert.equal(eventView(wire(1, type, { content: text('SECRET') }), true, 100), undefined);
  }
  const toolCall = wire(8, 'tool/call', { name: 'synthetic', arguments: { path: 'public' }, headers: 'AUTH_SECRET' });
  assert.equal(eventView(toolCall, false, 100), undefined);
  assert.deepEqual(eventView(toolCall, true, 100), { seq: 8, time: 8000, kind: 'tool/call', name: 'synthetic', text: '{"path":"public"}', truncated: false });
  const toolResult = wire(9, 'tool/result', { message: { content: [...text('result'), { type: 'image', data: 'SECRET' }] } });
  assert.equal(eventView(toolResult, false, 100), undefined);
  assert.equal(eventView(toolResult, true, 100).text, 'result');
  assert.deepEqual(eventView(wire(10, 'turn/end', { reason: { kind: 'completed', detail: 'SECRET' } }), false, 100), { seq: 10, time: 10000, kind: 'turn/end', reason: 'completed' });
});

test('read uses a fixed throughSeq and backward exclusive cursor without resolving/waking', async () => {
  const f = fixture();
  f.agents.delete('target');
  f.ctx.workspaceRegistry.archivedSessionIds.push('target');
  f.histories.set('target', [user(1, 'one'), assistant(2, 'two'), user(3, 'three'), assistant(4, 'four')]);
  const first = await f.bridge.read(f.caller, { sessionId: 'target', limit: 2 }, signal());
  assert.deepEqual(first.records.map(r => r.seq), [3, 4]);
  assert.equal(first.throughSeq, 4);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextBeforeSeq, 3);
  f.histories.get('target').push(user(5, 'new after snapshot'));
  const second = await f.bridge.read(f.caller, { sessionId: 'target', limit: 2, beforeSeq: first.nextBeforeSeq, throughSeq: first.throughSeq }, signal());
  assert.deepEqual(second.records.map(r => r.seq), [1, 2]);
  assert.equal(second.throughSeq, 4);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextBeforeSeq, null);
  assert.equal(f.calls.events[1].beforeSeq, 3);
  assert.equal(f.calls.events[1].throughSeq, 4);
  assert.deepEqual(f.calls.resolved, []);
  assert.deepEqual(f.calls.disposed, ['target', 'target']);
});

test('read skips private events, includes tool text only on opt-in and bounds each text', async () => {
  const f = fixture();
  f.histories.set('target', [
    user(1, 'visible'), wire(2, 'agent/request', { headers: 'AUTH_SECRET' }),
    wire(3, 'assistant/reasoning', { text: 'PRIVATE_REASONING' }),
    wire(4, 'tool/call', { name: 'tool', arguments: 'TOOL_ARGUMENT' }),
    wire(5, 'tool/result', { message: { content: text('TOOL_RESULT') } }),
    assistant(6, 'x'.repeat(5000)),
  ]);
  const plain = await f.bridge.read(f.caller, { sessionId: 'target' }, signal());
  assert.deepEqual(plain.records.map(r => r.seq), [1, 6]);
  assert.equal(plain.records[1].text.length, 4000);
  assert.equal(plain.records[1].truncated, true);
  assert.doesNotMatch(JSON.stringify(plain), /AUTH_SECRET|PRIVATE_REASONING|TOOL_ARGUMENT|TOOL_RESULT/);
  const tools = await f.bridge.read(f.caller, { sessionId: 'target', includeTools: true }, signal());
  assert.deepEqual(tools.records.map(r => r.seq), [1, 4, 5, 6]);
  assert.equal(tools.records.find(r => r.seq === 5).text, 'TOOL_RESULT');
});

test('a page of only private events still advances backward to older visible history', async () => {
  const f = fixture();
  f.histories.set('target', [
    user(1, 'older visible'),
    wire(2, 'agent/request', { headers: 'PRIVATE' }),
    wire(3, 'assistant/reasoning', { text: 'PRIVATE' }),
    wire(4, 'session/header', { title: 'PRIVATE' }),
  ]);
  const hidden = await f.bridge.read(f.caller, { sessionId: 'target', limit: 2 }, signal());
  assert.deepEqual(hidden.records, []);
  assert.equal(hidden.hasMore, true);
  assert.equal(hidden.nextBeforeSeq, 3);
  const older = await f.bridge.read(f.caller, { sessionId: 'target', limit: 2, beforeSeq: hidden.nextBeforeSeq, throughSeq: hidden.throughSeq }, signal());
  assert.deepEqual(older.records.map(r => r.seq), [1]);
  assert.equal(older.hasMore, false);
});

test('read budget truncation returns a usable cursor and older pages lose no eligible records', async () => {
  const f = fixture();
  f.histories.set('target', Array.from({ length: 10 }, (_, i) => assistant(i + 1, String(i).repeat(5000))));
  const seen = [];
  let beforeSeq;
  let throughSeq;
  for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
    const page = await f.bridge.read(f.caller, { sessionId: 'target', limit: 12, ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(throughSeq === undefined ? {} : { throughSeq }) }, signal());
    assert.ok(page.records.reduce((n, r) => n + (r.text?.length ?? 0), 0) <= 24000);
    assert.ok(page.records.length <= 60);
    assert.deepEqual(page.records.map(r => r.seq), [...page.records.map(r => r.seq)].sort((a, b) => a - b));
    seen.push(...page.records.map(r => r.seq));
    throughSeq ??= page.throughSeq;
    if (!page.hasMore) break;
    assert.ok(Number.isInteger(page.nextBeforeSeq));
    if (beforeSeq !== undefined) assert.ok(page.nextBeforeSeq < beforeSeq);
    beforeSeq = page.nextBeforeSeq;
  }
  assert.equal(seen.length, 10);
  assert.equal(new Set(seen).size, 10);
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('read/watch reject subagent targets and release rejected header observations', async () => {
  const f = fixture();
  f.target.session.header.origin = 'subagent';
  await assert.rejects(f.bridge.read(f.caller, { sessionId: 'target' }, signal()), /subagent/i);
  await assert.rejects(f.bridge.watch(f.caller, { targets: [{ sessionId: 'target' }] }, signal()), /subagent/i);
  assert.deepEqual(f.calls.disposed, ['target', 'target']);
  assert.deepEqual(f.calls.events, []);
});

test('watch returns status/counts, not queued messages, and a stable opaque cursor', async () => {
  const f = fixture();
  f.states.set('target', { cursor: 5, active: true, running: true, pendingInput: ['question'], queue: [
    { placement: 'queued', message: { content: text('QUEUED_SECRET') } },
    { placement: 'steering', message: { content: text('STEER_SECRET') } },
    { placement: 'context', message: { content: text('CONTEXT_SECRET') } },
  ] });
  const first = await f.bridge.watch(f.caller, { targets: [{ sessionId: 'target' }] }, signal());
  const view = first.sessions[0];
  assert.equal(view.changed, true);
  assert.equal(view.throughSeq, 5);
  assert.equal(view.running, true);
  assert.deepEqual(view.pendingInput, ['question']);
  assert.deepEqual(view.queueCounts, { queued: 1, steering: 1, context: 1 });
  assert.equal('queue' in view, false);
  assert.doesNotMatch(JSON.stringify(first), /QUEUED_SECRET|STEER_SECRET|CONTEXT_SECRET/);
  const second = await f.bridge.watch(f.caller, { targets: [{ sessionId: 'target', afterCursor: view.cursor }], timeoutMs: 0 }, signal());
  assert.equal(second.sessions[0].changed, false);
  assert.equal(second.sessions[0].cursor, view.cursor);
  assert.deepEqual(f.calls.resolved, []);
});

// Abort-aware generators model the public state stream and prove the finally path runs.
function streams(f, ids) {
  const ready = deferred();
  const closed = [];
  const releases = new Map(ids.map(id => [id, deferred()]));
  let opened = 0;
  f.ctx.sessionController.observeState = async function* ({ sessionId }, abort) {
    try {
      if (++opened === ids.length) ready.resolve();
      await new Promise((resolve, reject) => {
        const onAbort = () => reject(abort.reason);
        abort.addEventListener('abort', onAbort, { once: true });
        releases.get(sessionId).promise.then(() => { abort.removeEventListener('abort', onAbort); resolve(); });
        if (abort.aborted) { abort.removeEventListener('abort', onAbort); reject(abort.reason); }
      });
      abort.throwIfAborted();
      yield f.states.get(sessionId);
    } finally { closed.push(sessionId); }
  };
  return { ready, closed, releases };
}

async function cursors(f, ids) {
  const snapshot = await f.bridge.watch(f.caller, { targets: ids.map(sessionId => ({ sessionId })) }, signal());
  return snapshot.sessions.map(({ sessionId, cursor }) => ({ sessionId, afterCursor: cursor }));
}

test('watch releases every stream after the first target changes', async () => {
  const f = fixture();
  f.add('other');
  const targets = await cursors(f, ['target', 'other']);
  const observed = streams(f, ['target', 'other']);
  const pending = f.bridge.watch(f.caller, { targets, timeoutMs: 10000 }, signal());
  await observed.ready.promise;
  f.states.get('target').cursor++;
  observed.releases.get('target').resolve();
  const result = await pending;
  assert.equal(result.timedOut, false);
  assert.equal(result.sessions.find(s => s.sessionId === 'target').changed, true);
  assert.deepEqual(observed.closed.sort(), ['other', 'target']);
  assert.deepEqual(f.calls.resolved, []);
});

test('watch timeout and caller cancellation release streams without injecting input', async t => {
  for (const mode of ['timeout', 'cancel']) await t.test(mode, async () => {
    const f = fixture();
    const targets = await cursors(f, ['target']);
    const observed = streams(f, ['target']);
    const abort = new AbortController();
    const pending = f.bridge.watch(f.caller, { targets, timeoutMs: mode === 'timeout' ? 1 : 10000 }, abort.signal);
    await observed.ready.promise;
    if (mode === 'cancel') {
      abort.abort();
      await assert.rejects(pending, { name: 'AbortError' });
    } else assert.equal((await pending).timedOut, true);
    assert.deepEqual(observed.closed, ['target']);
    assert.equal(f.target.steered.length, 0);
  });
});

test('bridge lifetime cancellation propagates to composed operation signals', () => {
  const f = fixture();
  const incoming = new AbortController();
  const combined = f.bridge.signal(incoming.signal);
  assert.equal(combined.aborted, false);
  f.lifetime.abort();
  assert.equal(combined.aborted, true);
  assert.equal(incoming.signal.aborted, false);
});

test('send enforces non-empty and bounded message content', async () => {
  const f = fixture();
  for (const message of ['', '   ', 'x'.repeat(MAX_TEXT + 1)]) {
    await assert.rejects(f.bridge.send(f.caller, delivery({ message }), signal()));
  }
  assert.equal(f.target.steered.length, 0);
});
