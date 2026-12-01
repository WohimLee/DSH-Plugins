import { createHash, type Hash } from 'node:crypto';
import type { ContentBlock, GenerateOptions, ReplayEnvelope } from '@deepseek-ai/dsh-llm';
import { record } from './local.js';

export interface ReplayIdentity {
  /** Hash of the authenticated account, never the raw account identifier or a credential. */
  account: string;
  model: string;
  provider: string;
}

export type ReplayItem = Record<string, unknown>;
export interface CompletedResponse {
  id: string;
  output: readonly ReplayItem[];
}

type AssistantMessage = Extract<GenerateOptions['messages'][number], { role: 'assistant' }>;
type WireProjection = readonly ['text', string] | readonly ['tool-call', string, string, string];
const VERSION = 'dsh-codex-responses-v1';
export const MAX_OUTPUT_ITEMS = 256;
export const MAX_REPLAY_BYTES = 8 * 1024 * 1024;
const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,190}$/;

export function replayPrefix(request: ReplayItem): Hash {
  return createHash('sha256').update(JSON.stringify([
    VERSION, request.model, request.instructions, request.tools, request.reasoning, request.include,
  ])).update('\n');
}

export function appendReplayItem(prefix: Hash, item: ReplayItem): void {
  // JSON never contains literal newlines inside strings, so separate items hash distinctly.
  prefix.update(JSON.stringify(item)).update('\n');
}

function digest(blocks: readonly ContentBlock[]): string | undefined {
  const parts: unknown[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        parts.push([block.type, block.text]);
        break;
      case 'tool-call':
        parts.push([block.type, block.id, block.name, block.arguments]);
        break;
      default:
        return undefined;
    }
  }
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function appendText(items: WireProjection[], text: string): void {
  if (text.length === 0) return;
  const prior = items.at(-1);
  if (prior?.[0] === 'text') items[items.length - 1] = ['text', prior[1] + text];
  else items.push(['text', text]);
}

function matchesVisibleContent(items: readonly ReplayItem[], blocks: readonly ContentBlock[]): boolean {
  const native: WireProjection[] = [];
  for (const item of items) {
    if (item.type === 'message') {
      for (const part of item.content as { text: string }[]) appendText(native, part.text);
    } else if (item.type === 'function_call') {
      native.push(['tool-call', item.call_id as string, item.name as string, item.arguments as string]);
    }
  }
  const visible: WireProjection[] = [];
  for (const block of blocks) {
    if (block.type === 'text') appendText(visible, block.text);
    else if (block.type === 'tool-call') visible.push(['tool-call', block.id, block.name, block.arguments]);
  }
  return JSON.stringify(native) === JSON.stringify(visible);
}

function itemId(value: unknown, prefix: string): string | undefined {
  return typeof value === 'string' && value.startsWith(prefix) && value.length > prefix.length
    && /^[A-Za-z0-9_-]{1,192}$/.test(value) ? value : undefined;
}

function outputText(raw: unknown): ReplayItem | undefined {
  const part = record(raw);
  if (part.type !== 'output_text' || typeof part.text !== 'string') return undefined;
  // This adapter does not execute native search or emit logprobs. Do not replay
  // model annotations or metadata it cannot reconcile with its visible response.
  for (const key of ['annotations', 'logprobs']) {
    if (part[key] !== undefined && (!Array.isArray(part[key]) || part[key].length !== 0)) return undefined;
  }
  return { type: 'output_text', text: part.text,
    ...(part.annotations === undefined ? {} : { annotations: [] }),
    ...(part.logprobs === undefined ? {} : { logprobs: [] }) };
}

function replayItem(raw: unknown): ReplayItem | undefined {
  const item = record(raw);
  if (item.status != null && item.status !== 'completed') return undefined;
  if (item.encrypted_content != null && typeof item.encrypted_content !== 'string') return undefined;
  const status = item.status === 'completed' ? { status: item.status } : {};
  const encrypted = typeof item.encrypted_content === 'string' ? { encrypted_content: item.encrypted_content } : {};
  if (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
    const content = item.content.map(outputText);
    if (content.some(part => !part)) return undefined;
    const phase = item.phase;
    if (phase != null && phase !== 'commentary' && phase !== 'partial_answer' && phase !== 'final_answer') return undefined;
    const id = itemId(item.id, 'msg_');
    return { type: 'message', ...(id ? { id } : {}), ...status, role: 'assistant', content,
      ...(phase == null ? {} : { phase }), ...encrypted };
  }
  if (item.type === 'reasoning' && Array.isArray(item.summary)) {
    const summary = [];
    for (const rawSummary of item.summary) {
      const part = record(rawSummary);
      if (part.type !== 'summary_text' || typeof part.text !== 'string') return undefined;
      summary.push({ type: 'summary_text', text: part.text });
    }
    const id = itemId(item.id, 'rs_');
    // The native client also leaves plaintext reasoning_text out of request history.
    return { type: 'reasoning', ...(id ? { id } : {}), summary, ...encrypted };
  }
  if (item.type === 'function_call' && typeof item.call_id === 'string' && item.call_id &&
    typeof item.name === 'string' && item.name && typeof item.arguments === 'string') {
    if (item.namespace != null && typeof item.namespace !== 'string') return undefined;
    const id = itemId(item.id, 'fc_');
    return { type: 'function_call', ...(id ? { id } : {}), ...status, call_id: item.call_id, name: item.name,
      arguments: item.arguments, ...(typeof item.namespace === 'string' ? { namespace: item.namespace } : {}), ...encrypted };
  }
  return undefined;
}

function outputItems(raw: unknown): ReplayItem[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_OUTPUT_ITEMS) return undefined;
  const output = [];
  let size = 0;
  for (const value of raw) {
    const item = replayItem(value);
    if (!item) return undefined;
    size += Buffer.byteLength(JSON.stringify(item));
    if (size > MAX_REPLAY_BYTES) return undefined;
    output.push(item);
  }
  return output;
}

export function createReplay(identity: ReplayIdentity, request: ReplayItem, response: ReplayItem, completedItems: readonly ReplayItem[],
  blocks: readonly ContentBlock[], credentials: readonly string[]): { state: ReplayEnvelope; cursor?: CompletedResponse } | undefined {
  if (response.status != null && response.status !== 'completed') return undefined;
  const output = outputItems(completedItems.length ? completedItems : response.output);
  const blockDigest = digest(blocks);
  if (!output || !blockDigest || !matchesVisibleContent(output, blocks)) return undefined;
  // Durable adapter state may contain model-provided encrypted replay data, but
  // never store credentials if a malformed backend echoes an authorization value.
  const serializedOutput = JSON.stringify(output);
  if (credentials.some(secret => secret && serializedOutput.includes(secret))) return undefined;
  const prefix = replayPrefix(request);
  for (const item of request.input as ReplayItem[]) appendReplayItem(prefix, item);
  const id = typeof response.id === 'string' && RESPONSE_ID.test(response.id) &&
    !credentials.some(secret => secret && String(response.id).includes(secret)) ? response.id : undefined;
  const state = { response: { kind: VERSION, account: identity.account, provider: identity.provider, model: identity.model,
    prefix: prefix.digest('hex'), blocks: blockDigest, output } };
  return { state, ...(id ? { cursor: { id, output } } : {}) };
}

export function historicalReplay(message: AssistantMessage, identity: ReplayIdentity, prefix: Hash): ReplayItem[] | undefined {
  const source = message.source;
  if (source?.kind !== 'model' || source.provider !== identity.provider || source.model !== identity.model) return undefined;
  const state = record(record(source.replayState).response);
  if (state.kind !== VERSION || state.account !== identity.account || state.provider !== identity.provider ||
    state.model !== identity.model || state.prefix !== prefix.copy().digest('hex')) return undefined;
  const blockDigest = digest(message.content);
  if (!blockDigest || state.blocks !== blockDigest) return undefined;
  const items = outputItems(state.output);
  return items && matchesVisibleContent(items, message.content) ? items : undefined;
}
