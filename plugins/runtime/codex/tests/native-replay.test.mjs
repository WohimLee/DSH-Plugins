import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockAssembler } from '@deepseek-ai/dsh-llm';
import { buildRequest } from '../lib/request.js';
import { parseStream } from '../lib/stream.js';

const route = { provider: 'codex', model: 'gpt-test', account: 'account-hash' };
const request = {
  ...route,
  system: 'Work in the current directory',
  reasoningEffort: 'high',
  tools: [{ name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Read a file.' }] }],
};
const nativeReasoning = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Need to read' }], encrypted_content: 'opaque' };
const nativeMessage = { type: 'message', id: 'msg_1', role: 'assistant', phase: 'commentary', status: 'completed',
  content: [{ type: 'output_text', text: 'Reading.', annotations: [], logprobs: [] }] };
const nativeCall = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read', arguments: '{"path":"a.txt"}', status: 'completed' };
const nativeOutputs = [nativeReasoning, nativeMessage, nativeCall];
const toolResult = { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'file contents' }] };
const done = item => ({ type: 'response.output_item.done', item });
const terminal = { type: 'response.completed', response: { id: 'resp_1' } };
const steps = [
  { type: 'response.reasoning_summary_text.delta', delta: 'Need to read' },
  done({ ...nativeReasoning, content: [{ type: 'reasoning_text', text: 'must not be stored or returned' }] }),
  { type: 'response.output_text.delta', delta: 'Reading.' },
  done({ ...nativeMessage, debug: 'not a replay field' }),
  done(nativeCall),
];

function body(events) {
  const bytes = new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}

async function assemble(wire, events, { onCompleted, credentials, source = 'Codex' } = {}) {
  const assembler = new BlockAssembler();
  for await (const chunk of parseStream(body(events), undefined, source, credentials, {
    replay: { ...route, request: wire }, onCompleted,
  })) assembler.push(chunk);
  return assembler;
}

function assistant(assembler) {
  return { role: 'assistant', source: { kind: 'model', provider: route.provider, model: route.model,
    replayState: assembler.replayState }, content: assembler.blocks() };
}

test('Codex replay binds native output and WebSocket cursor to the durable tool chain', async () => {
  const initial = await buildRequest(request, undefined, route);
  assert.deepEqual(initial.include, ['reasoning.encrypted_content']);
  // The desktop transport adds these after request construction.
  initial.prompt_cache_key = 'opaque-session';
  let completion;
  const first = await assemble(initial, [...steps, terminal], { onCompleted(value) { completion = value; } });
  assert.deepEqual(completion, { id: 'resp_1', output: nativeOutputs });
  const persisted = JSON.parse(JSON.stringify(assistant(first)));
  assert.doesNotMatch(JSON.stringify(persisted.source.replayState), /must not|not a replay field/);
  const continued = { ...request, messages: [...request.messages, persisted, toolResult] };
  const second = await buildRequest(continued, undefined, route);
  assert.deepEqual(second.input, [...initial.input, ...completion.output,
    { type: 'function_call_output', call_id: 'call_1', output: 'file contents' }]);

  const finalMessage = { type: 'message', id: 'msg_2', role: 'assistant', phase: 'final_answer',
    content: [{ type: 'output_text', text: 'Done.' }] };
  const next = await assemble(second, [{ type: 'response.output_text.delta', delta: 'Done.' },
    { type: 'response.completed', response: { id: 'resp_2', output: [finalMessage] } }]);
  const nextUser = { role: 'user', content: [{ type: 'text', text: 'Read another file.' }] };
  const third = await buildRequest({ ...continued, messages: [...continued.messages, assistant(next), nextUser] }, undefined, route);
  assert.deepEqual(third.input, [...second.input, finalMessage,
    { role: 'user', content: [{ type: 'input_text', text: 'Read another file.' }] }]);
});

test('Codex replay falls back for history edits, changed request config, mismatched ownership and OpenAI API', async () => {
  const initial = await buildRequest(request, undefined, route);
  const stored = assistant(await assemble(initial, [...steps, terminal]));
  const continued = { ...request, messages: [...request.messages, stored, toolResult] };
  const editedMessage = { ...stored, content: stored.content.map(block => block.type === 'text' ? { ...block, text: 'Edited' } : block) };
  const editedReplay = structuredClone(stored);
  editedReplay.source.replayState.response.output[1].content[0].text = 'Stale';
  const invalidStored = { ...stored, source: { ...stored.source, replayState: { response: { kind: 'something-else' } } } };
  const changedHistory = mode => ({ ...continued, messages: [{ role: 'user', content: [{ type: 'text', text: 'Changed' }] }, mode, toolResult] });
  for (const [changed, identity] of [
    [changedHistory(stored), route],
    [{ ...continued, system: 'New instructions' }, route],
    [{ ...continued, reasoningEffort: 'low' }, route],
    [{ ...continued, tools: [] }, route],
    [continued, { ...route, account: 'other-account' }],
    [{ ...continued, provider: 'other-route' }, { ...route, provider: 'other-route' }],
    [{ ...continued, model: 'gpt-new' }, { ...route, model: 'gpt-new' }],
    [{ ...continued, messages: [...request.messages, editedMessage, toolResult] }, route],
    [{ ...continued, messages: [...request.messages, editedReplay, toolResult] }, route],
    [{ ...continued, messages: [...request.messages, invalidStored, toolResult] }, route],
    [continued, undefined],
  ]) {
    const built = await buildRequest(changed, undefined, identity);
    assert.equal(built.input.some(item => item.id || item.type === 'reasoning'), false);
    assert.deepEqual(built.input.slice(-2), [
      { type: 'function_call', call_id: 'call_1', name: 'read', arguments: '{"path":"a.txt"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'file contents' },
    ]);
    if (!identity) assert.equal(built.include, undefined);
  }
});

test('Codex replay commits nothing on interrupted, unsupported, unmatched or credential-bearing output', async () => {
  const initial = await buildRequest(request, undefined, route);
  const disabled = { onCompleted() { assert.fail('unexpected WebSocket cursor'); } };
  for (const [events, options] of [
    [[...steps, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }], disabled],
    [[...steps, done({ type: 'custom_tool_call', name: 'unknown' }), terminal], disabled],
    [[...steps, done({ ...nativeMessage, id: 'msg_2' }), terminal], disabled],
    [[...steps, terminal], { ...disabled, credentials: ['opaque'] }],
    [[...steps, terminal], { ...disabled, source: 'OpenAI API' }],
  ]) {
    assert.equal((await assemble(initial, events, options)).replayState, undefined);
  }
  await assert.rejects(assemble(initial, steps, disabled), { code: 'TRANSPORT' });
});
