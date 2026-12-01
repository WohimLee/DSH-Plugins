import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGlobalDispatcher } from 'undici';
import { CodexWebSocketTransport } from '../lib/websocket.js';

const url = 'wss://chatgpt.com/backend-api/codex/responses';
const first = { role: 'user', content: [{ type: 'input_text', text: 'first' }] };
const assistant = { role: 'assistant', type: 'message', content: [{ type: 'output_text', text: 'done' }] };
const latest = { role: 'user', content: [{ type: 'input_text', text: 'next' }] };

class FakeSocket extends EventTarget {
  readyState = 0;

  constructor(send, failUpgrade, holdUpgrade) {
    super();
    this.dispatch = send;
    if (holdUpgrade) return;
    queueMicrotask(() => {
      if (failUpgrade) this.dispatchEvent(new Event('error'));
      else {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }
    });
  }

  send(payload) {
    this.dispatch(JSON.parse(payload));
  }

  receive(event) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

function fixture(t, { failUpgrade = false, holdUpgrade = false, useHostDispatcher = false } = {}) {
  const pending = [];
  const dispatched = [];
  const sockets = [];
  const dispatchers = [];
  let dispatchCount = 0;
  const transport = new CodexWebSocketTransport((endpoint, connection) => {
    const socket = new FakeSocket(payload => {
      dispatchCount++;
      const item = { payload, socket, connection, endpoint };
      const notify = pending.shift();
      if (notify) notify(item);
      else dispatched.push(item);
    }, failUpgrade, holdUpgrade);
    sockets.push(socket);
    return socket;
  }, async () => {
    if (useHostDispatcher) return undefined;
    const dispatcher = { closed: false, async destroy() { this.closed = true; } };
    dispatchers.push(dispatcher);
    return dispatcher;
  });
  t.after(() => transport.dispose());
  const nextDispatch = () => dispatched.length ? Promise.resolve(dispatched.shift()) : new Promise(resolve => pending.push(resolve));
  const open = (input, options = {}) => transport.open({
    url, sessionId: 'test-session', authGeneration: 'generation-a', account: 'owner-a',
    headers: { 'session-id': 'test-session', authorization: 'Bearer synthetic', 'chatgpt-account-id': 'synthetic-account' },
    body: { model: 'gpt-test', store: false, stream: true, input },
    signal: new AbortController().signal, ...options,
  });
  return { transport, sockets, dispatchers, open, nextDispatch, get dispatchCount() { return dispatchCount; } };
}

async function finish(response, socket, id, output) {
  socket.receive({ type: 'response.completed', response: { id, output } });
  const result = await response;
  assert.ok(result);
  await new Response(result.body).text();
  result.onCompleted({ id, output });
  return result;
}

test('Responses WebSocket uses codex headers, keeps its dispatcher, and sends only the exact appended suffix', async t => {
  const f = fixture(t);
  const one = f.open([first]);
  const wire = await f.nextDispatch();
  assert.equal(wire.endpoint.href, url);
  assert.equal(wire.connection.headers['session-id'], 'test-session');
  assert.equal(wire.connection.headers['openai-beta'], 'responses_websockets=2026-02-06');
  assert.equal(wire.payload.type, 'response.create');
  assert.equal(wire.payload.store, false);
  assert.equal(wire.payload.previous_response_id, undefined);
  assert.deepEqual(wire.payload.input, [first]);
  assert.equal((await finish(one, wire.socket, 'resp_one', [assistant])).mode, 'full');
  assert.equal(f.dispatchers[0].closed, false);

  const two = f.open([first, assistant, latest]);
  const continued = await f.nextDispatch();
  assert.equal(continued.socket, wire.socket);
  assert.equal(continued.payload.previous_response_id, 'resp_one');
  assert.deepEqual(continued.payload.input, [latest]);
  assert.equal((await finish(two, wire.socket, 'resp_two', [assistant])).mode, 'incremental');
});

test('rewrites and settings changes force full requests, while model changes retire the connection', async t => {
  const f = fixture(t);
  const one = f.open([first]);
  const { socket } = await f.nextDispatch();
  await finish(one, socket, 'resp_one', [assistant]);

  const rewritten = { ...first, content: [{ type: 'input_text', text: 'pruned' }] };
  const two = f.open([rewritten, assistant, latest]);
  const full = await f.nextDispatch();
  assert.equal(full.socket, socket);
  assert.equal(full.payload.previous_response_id, undefined);
  assert.deepEqual(full.payload.input, [rewritten, assistant, latest]);
  await finish(two, socket, 'resp_two', [assistant]);

  const three = f.open(undefined, {
    body: { model: 'gpt-test', store: false, stream: true, reasoning: { effort: 'high' }, input: [rewritten, assistant, latest, assistant] },
  });
  const changed = await f.nextDispatch();
  assert.equal(changed.payload.previous_response_id, undefined);
  await finish(three, socket, 'resp_three', [assistant]);

  const four = f.open([latest], { body: { model: 'other-model', input: [latest] } });
  const other = await f.nextDispatch();
  assert.notEqual(other.socket, socket);
  assert.equal(f.dispatchers[0].closed, true);
  await finish(four, other.socket, 'resp_four', [assistant]);
});

test('an explicit rejected cursor before response acceptance permits a full fallback', async t => {
  const f = fixture(t);
  const one = f.open([first]);
  const { socket } = await f.nextDispatch();
  await finish(one, socket, 'resp_one', [assistant]);

  const two = f.open([first, assistant, latest]);
  assert.equal((await f.nextDispatch()).payload.previous_response_id, 'resp_one');
  socket.receive({ type: 'codex.rate_limits', irrelevant: true });
  socket.receive({ type: 'error', error: { code: 'previous_response_not_found' } });
  assert.equal(await two, undefined);
  assert.equal(f.dispatchers[0].closed, true);
});

test('an accepted request that disconnects is an existing host retry error and never a transport fallback', async t => {
  const f = fixture(t);
  const request = f.open([first]);
  const { socket } = await f.nextDispatch();
  socket.receive({ type: 'response.created', response: { id: 'resp_pending' } });
  const response = await request;
  assert.equal(response.mode, 'full');
  socket.close();
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'TRANSPORT');
});

test('adjacent top-level overload headers retain the shared cooldown classification even after a peer close', async t => {
  const f = fixture(t);
  const request = f.open([first]);
  const { socket } = await f.nextDispatch();
  socket.receive({ type: 'error', status: 503, error: { code: 'server_is_overloaded' }, headers: { 'Retry-After': '309' } });
  socket.close();
  const response = await request;
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'SERVER'
    && error.failure?.providerRetryAfterMs === 309_000);
});

test('auth generation changes release active and idle sockets and never reuse their cursors', async t => {
  const f = fixture(t);
  const prior = f.open([first]);
  const firstWire = await f.nextDispatch();
  await finish(prior, firstWire.socket, 'resp_one', [assistant]);
  const active = f.open([first], { sessionId: 'isolated-child' });
  const child = await f.nextDispatch();
  child.socket.receive({ type: 'response.created', response: { id: 'resp_child' } });
  const childResponse = await active;

  const after = f.open([first, assistant, latest], { authGeneration: 'refreshed-a' });
  const newWire = await f.nextDispatch();
  assert.notEqual(newWire.socket, firstWire.socket);
  assert.equal(newWire.payload.previous_response_id, undefined);
  await assert.rejects(new Response(childResponse.body).text(), error => error.failure?.code === 'AUTH');
  assert.deepEqual(f.dispatchers.map(dispatcher => dispatcher.closed), [true, true, false]);
  await finish(after, newWire.socket, 'resp_new', [assistant]);
});

test('failed upgrade falls back before any model dispatch and releases the dedicated dispatcher', async t => {
  const f = fixture(t, { failUpgrade: true });
  assert.equal(await f.open([first]), undefined);
  assert.equal(await f.open([latest]), undefined);
  assert.equal(f.sockets.length, 1);
  assert.equal(f.dispatchers[0].closed, true);
});

test('cancellation before the first provider event keeps an attempted send in the host cancellation path', async t => {
  const f = fixture(t);
  const cancel = new AbortController();
  const request = f.open([first], { signal: cancel.signal });
  await f.nextDispatch();
  cancel.abort();
  const response = await request;
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'ABORTED');
  assert.equal(f.dispatchers[0].closed, true);
});

test('the transport borrows the host dispatcher when macOS proxy lookup defers', async t => {
  const f = fixture(t, { useHostDispatcher: true });
  const host = getGlobalDispatcher();
  const request = f.open([first]);
  const wire = await f.nextDispatch();
  assert.equal(wire.connection.dispatcher, host);
  await finish(request, wire.socket, 'resp_one', [assistant]);
  f.transport.dispose();
  assert.equal(host.destroyed, false);
  assert.equal(wire.socket.readyState, 3);
});

test('cancellation while the upgrade is pending closes the socket and does not fall back', async t => {
  const f = fixture(t, { holdUpgrade: true });
  const cancel = new AbortController();
  const result = f.open([first], { signal: cancel.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.sockets[0].readyState, 0);
  cancel.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(f.sockets[0].readyState, 3);
  assert.equal(f.dispatchers[0].closed, true);
});

test('explicit authentication failure on the socket remains a terminal authentication error', async t => {
  const f = fixture(t);
  const result = f.open([first]);
  const { socket } = await f.nextDispatch();
  socket.receive({ type: 'error', status_code: 401 });
  const response = await result;
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'AUTH');
});

test('concurrent requests cannot use a busy socket or retain its stale continuation', async t => {
  const f = fixture(t);
  const one = f.open([first]);
  const wire = await f.nextDispatch();
  assert.equal(await f.open([latest]), undefined);
  await finish(one, wire.socket, 'resp_previous', [assistant]);
  assert.equal(f.dispatchers[0].closed, true);

  const two = f.open([first, assistant, latest]);
  const next = await f.nextDispatch();
  assert.notEqual(next.socket, wire.socket);
  assert.equal(next.payload.previous_response_id, undefined);
  await finish(two, next.socket, 'resp_next', [assistant]);
});


test('a silent sent request expires into host transport recovery without another send', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const request = f.open([first]);
  const { socket } = await f.nextDispatch();
  t.mock.timers.tick(299_999);
  socket.receive({ type: 'codex.rate_limits' });
  assert.equal(socket.readyState, 1);
  t.mock.timers.tick(1);
  const response = await request;
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'TRANSPORT');
  assert.equal(socket.readyState, 3);
  assert.equal(f.dispatchers[0].closed, true);
  assert.equal(f.dispatchCount, 1);
});

test('valid stream events reset the idle deadline and unload cancels it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const request = f.open([first]);
  const { socket } = await f.nextDispatch();
  t.mock.timers.tick(299_999);
  socket.receive({ type: 'response.created', response: { id: 'resp_pending' } });
  const response = await request;
  t.mock.timers.tick(299_999);
  assert.equal(socket.readyState, 1);
  f.transport.dispose();
  t.mock.timers.tick(300_000);
  await assert.rejects(new Response(response.body).text(), error => error.failure?.code === 'ABORTED');
  assert.equal(f.dispatchers[0].closed, true);
});
