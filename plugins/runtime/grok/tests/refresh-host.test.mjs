import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { credentialKey } from '@deepseek-ai/dsh-credentials';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';
import * as GrokPlugin from '../lib/index.js';

// Real Cordis/LlmRuntime and the bundle's public Remote service; all stored
// records and HTTP responses are synthetic, and no inference is requested.
async function fixture(t, initial, unavailable = []) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const records = new Map();
  const failures = new Set(unavailable);
  const keyFor = id => credentialKey('dsh-grok', id === 'default' ? 'api-key' : `account-${id}`);
  const store = (id, key) => records.set(keyFor(id), { key: keyFor(id), kind: 'grant',
    payload: id === 'default' ? key : { version: 1, label: `Fixture ${id}`, key } });
  for (const [id, key] of initial) store(id, key);
  ctx.provide('credentials', {
    listRecords: async () => [...records.values()],
    readRecord: async key => records.get(key),
  });
  // Install an explicit synthetic owner invocation for this service-level test.
  ctx.accessor('invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }) });
  ctx.provide('typert', { register: () => () => {} });
  await ctx.plugin(LlmRuntime);
  const previous = process.env.NO_PROXY;
  process.env.NO_PROXY = 'api.x.ai';
  t.after(() => { if (previous === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = previous; });
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.x.ai');
    assert.ok(['/v1/language-models', '/v1/models'].includes(url.pathname), 'no inference or unrelated request');
    const key = request.headers.get('authorization')?.replace(/^Bearer /, '');
    assert.ok([...records.values()].some(record => (typeof record.payload === 'string' ? record.payload : record.payload.key) === key));
    if (failures.has(key)) return new Response(null, { status: 503 });
    return url.pathname.endsWith('/language-models')
      ? Response.json({ models: [{ id: 'grok-refresh-fixture', output_modalities: ['text'] }] })
      : Response.json({ data: [] });
  });
  await ctx.plugin(GrokPlugin);
  const remote = ctx.get('dshGrokConnection');
  assert.ok(remote, 'real remote service is registered');
  return {
    ctx, failures,
    read: () => remote.read(true),
    store,
    remove: id => records.delete(keyFor(id)),
    routes: () => ctx.llm.listProviders().map(provider => provider.id).filter(id => id.startsWith('grok')).sort(),
  };
}

test('Grok refresh reports unavailable with a validated previous route, then clears the error on recovery', async t => {
  const host = await fixture(t, [['default', 'fixture-default']]);
  let view = await host.read();
  assert.equal(view.error, undefined);
  assert.equal(view.accounts[0].state, 'connected');
  const before = host.routes();
  host.failures.add('fixture-default');
  view = await host.read();
  assert.equal(view.error, 'unavailable');
  assert.equal(view.accounts[0].state, 'connected', 'validated route remains usable');
  assert.deepEqual(host.routes(), before);
  host.failures.clear();
  view = await host.read();
  assert.equal(view.error, undefined);
  assert.equal(view.state, 'connected');
});

test('Grok refresh without a previous route reports unavailable and does not create a connection', async t => {
  const host = await fixture(t, [['default', 'fixture-default']], ['fixture-default']);
  const view = await host.read();
  assert.equal(view.error, 'unavailable');
  assert.equal(view.state, 'unavailable');
  assert.equal(view.accounts[0].state, 'unavailable');
  assert.deepEqual(host.routes(), []);
});

test('Grok mixed refresh applies account removals and additions while retaining only the failed existing route', async t => {
  const kept = '234e4567-e89b-42d3-a456-426614174000';
  const added = '334e4567-e89b-42d3-a456-426614174000';
  const host = await fixture(t, [['default', 'fixture-removed'], [kept, 'fixture-kept']]);
  await host.read();
  host.failures.add('fixture-kept');
  host.remove('default');
  host.store(added, 'fixture-added');
  let view = await host.read();
  assert.equal(view.error, 'unavailable');
  assert.deepEqual(view.accounts.map(account => account.id).sort(), [kept, added].sort());
  assert.ok(view.accounts.every(account => account.state === 'connected'));
  assert.deepEqual(host.routes(), [`grok-account-${kept}`, `grok-account-${added}`].sort());
  host.failures.clear();
  view = await host.read();
  assert.equal(view.error, undefined);
  assert.deepEqual(view.accounts.map(account => account.id).sort(), [kept, added].sort());
});
