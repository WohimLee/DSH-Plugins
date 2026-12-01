import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { relayDefinition as definition } from '../lib/client/relay-definition.js';
import { relayMessageText, relayPrefix, relaySource } from '../lib/relay-message.js';

const text = value => [{ type: 'text', text: value }];
const source = { kind: 'session-bridge', form: 'relay', sessionId: 'session-source', deliveryKey: 'a'.repeat(64), bodyHash: 'b'.repeat(64) };
const event = (overrides = {}) => ({ type: 'user/message', surfaceOp: 'append', seq: 7, time: 1800000000000,
  data: { id: 'relay-message', content: text(`${relayPrefix(source.sessionId)}Task body`), source }, ...overrides });
const start = input => definition.start({}, { event: input, role: 'start', location: { kind: 'session' } });

test('relay source requires exact durable kind, form and bounded session identity', () => {
  assert.equal(relaySource(source), source);
  for (const invalid of [null, [], 'relay', {}, { ...source, kind: 'user' }, { ...source, form: 'notice' },
    { ...source, sessionId: '' }, { ...source, sessionId: '\ninvalid' }, { ...source, sessionId: 's'.repeat(257) }]) {
    assert.equal(relaySource(invalid), null);
  }
});

test('display preparation strips only exact historical framing and never mutates content', () => {
  const content = Object.freeze([Object.freeze({ type: 'text', text: `${relayPrefix(source.sessionId)}  Task body\n` })]);
  assert.deepEqual(relayMessageText(content, source.sessionId), { rawText: content[0].text, text: '  Task body\n' });
  for (const body of ['Unframed body', `${relayPrefix('other-session')}Task body`,
    `Before ${relayPrefix(source.sessionId)}Task body`, 'Cross-session message from "session-source". Different framing\n\nTask body']) {
    assert.deepEqual(relayMessageText(text(body), source.sessionId), { rawText: body, text: body });
  }
  const nested = `${relayPrefix(source.sessionId)}${relayPrefix(source.sessionId)}quoted`;
  assert.equal(relayMessageText(text(nested), source.sessionId).text, `${relayPrefix(source.sessionId)}quoted`);
  const escapedId = 'session-"quoted"';
  assert.equal(relayMessageText(text(`${relayPrefix(escapedId)}body`), escapedId).text, 'body');
});

test('definition claims only append bridge user-message inputs', () => {
  assert.deepEqual(definition.match(event()), { id: 'relay-message', role: 'start', exclusive: true });
  for (const input of [event({ type: 'assistant/message' }), event({ surfaceOp: { op: 'replace', from: 1, to: 2 } }),
    event({ surfaceOp: undefined }), event({ data: { ...event().data, source: { kind: 'user' } } }),
    event({ data: { ...event().data, source: { kind: 'schedule', form: 'notice' } } }),
    event({ data: { ...event().data, source: { kind: 'agent-message', form: 'relay' } } })]) {
    assert.equal(definition.match(input), null);
  }
});

test('definition retains original source/content/time and publishes a dedicated non-process input', () => {
  const original = event(), before = structuredClone(original), state = start(original);
  assert.equal(state.rawContent, original.data.content);
  assert.equal(state.source, source);
  assert.equal(state.text, 'Task body');
  assert.equal(state.rawText, original.data.content[0].text);
  assert.equal(state.messageId, 'relay-message');
  const location = { kind: 'step', step: { step: 2 }, turn: { turn: 1 } };
  const context = { key: 'relay-key', id: 'relay-message', state, matches: [], start: { location } };
  assert.equal(definition.update(context), state);
  assert.deepEqual(definition.buildViewNode(context), { key: 'relay-key', id: 'relay-message', target: 'chat',
    kind: 'session-bridge-relay', anchorSeq: 7, data: state, visibility: 'visible', location, groupTree: 'input' });
  assert.equal(definition.buildViewNode({ ...context, state: undefined }), null);
  assert.deepEqual(original, before);
});

// Run the actual rc.5 assembler, not a reimplementation of exclusive dispatch.
const require = createRequire(new URL('../package.json', import.meta.url));
const conversationDir = new URL('./', pathToFileURL(require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')));
const assemblerBuild = await build({
  entryPoints: [fileURLToPath(new URL('src/client/conversation/assembler.ts', conversationDir))],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'es2023',
});
const { ConversationNodeAssembler } = await import(`data:text/javascript;base64,${Buffer.from(assemblerBuild.outputFiles[0].contents).toString('base64')}`);
function nativeDefinition(target = 'chat') {
  return { kind: `native-${target}`, target,
    match: input => input.type === 'user/message' ? { id: String(input.data.id), role: 'start' } : null,
    start: (_context, match) => match.event,
    update: context => context.state,
    buildViewNode: context => ({ key: context.key, id: context.id, target, kind: target === 'chat' ? 'turn-trigger' : 'raw', data: context.state }),
  };
}
function views(target) {
  return { target, create() { let current = [];
    return { empty: [], replace: ({ nodes }) => current = nodes, apply: ({ upserts }) => {
      const map = new Map(current.map(node => [node.key, node]));
      for (const node of upserts) map.set(node.key, node);
      return current = [...map.values()];
    } };
  } };
}
function assembled(definitions, inputs) {
  const assembler = new ConversationNodeAssembler({ entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => [views('chat'), views('trajectory')] });
  assembler.replaceWindow(inputs.map(input => ({ type: 'durable', event: input })), false);
  assembler.activateTarget('chat');
  assembler.activateTarget('trajectory');
  return assembler;
}

test('real assembler exclusivity is order-independent, removes native gray notice and preserves other targets', () => {
  for (const definitions of [[nativeDefinition(), nativeDefinition('trajectory'), definition],
    [definition, nativeDefinition(), nativeDefinition('trajectory')]]) {
    const assembler = assembled(definitions, [event()]);
    assert.deepEqual(assembler.snapshot('chat').map(node => node.kind), ['session-bridge-relay']);
    assert.deepEqual(assembler.snapshot('trajectory').map(node => node.kind), ['raw']);
  }
});

test('real assembler leaves ordinary/schedule rows native and history replays without rewriting', () => {
  const inputs = [event(), event({ seq: 8, data: { ...event().data, id: 'ordinary', source: { kind: 'user' } } }),
    event({ seq: 9, data: { ...event().data, id: 'scheduled', source: { kind: 'schedule' } } })];
  const before = structuredClone(inputs);
  const definitions = [nativeDefinition(), definition];
  const first = assembled(definitions, inputs).snapshot('chat');
  assert.deepEqual(first.map(node => node.kind).sort(), ['session-bridge-relay', 'turn-trigger', 'turn-trigger']);
  assert.deepEqual(assembled(definitions, inputs).snapshot('chat'), first);
  assert.deepEqual(assembled([nativeDefinition()], inputs).snapshot('chat').map(node => node.kind),
    ['turn-trigger', 'turn-trigger', 'turn-trigger']);
  assert.deepEqual(inputs, before);
});
