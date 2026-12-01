import { createHash } from 'node:crypto';
import { getGlobalDispatcher, WebSocket, type Dispatcher } from 'undici';
import { LlmError } from '@deepseek-ai/dsh-llm';
import { httpFailure } from './failure.js';
import { record } from './local.js';
import { systemProxy } from './proxy.js';

const MAX_CONNECTIONS = 8;
const IDLE_MS = 60_000;
const HANDSHAKE_MS = 5_000;
const HANDSHAKE_RETRY_MS = 30_000;
// Keep the native Codex Responses stream idle default separate from the pooled socket lifetime.
const STREAM_IDLE_MS = 300_000;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_QUEUED_BYTES = MAX_FRAME_BYTES * 2;
const MAX_CURSOR_ITEMS = 8192;
const WS_BETA = 'responses_websockets=2026-02-06';

type Socket = InstanceType<typeof WebSocket>;
type Connect = (url: URL, options: { headers: Record<string, string>; dispatcher: Dispatcher }) => Socket;
type Proxy = (hostname: string, signal: AbortSignal) => Promise<Dispatcher | undefined>;
type Json = Record<string, unknown>;

interface OpenOptions {
  url: string;
  sessionId: string;
  account: string;
  authGeneration: string;
  headers: Record<string, string>;
  body: Json;
  signal: AbortSignal;
}
interface CompletedResponse { id: string; output: readonly Json[] }
export interface CodexWebSocketResponse {
  body: ReadableStream<Uint8Array>;
  mode: 'full' | 'incremental';
  headers: Headers;
  onCompleted(response: CompletedResponse): void;
}
interface Cursor { settings: string; items: string[]; responseId: string }
interface Connection {
  socket: Socket;
  model: string;
  busy: boolean;
  generation: number;
  retired: boolean;
  idle?: ReturnType<typeof setTimeout>;
  cursor?: Cursor;
  fail?: (error: LlmError) => void;
  close(error?: LlmError): void;
}

const transportError = () => new LlmError('Codex WebSocket 流中断。', 'TRANSPORT');
const authChanged = () => new LlmError('Codex 登录状态已变更，请重试。', 'AUTH');
const cancelled = () => new LlmError('Codex 请求已取消。', 'ABORTED');

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}

function waitForOpen(socket: Socket, signal: AbortSignal): Promise<boolean> {
  if (socket.readyState === 1) return Promise.resolve(true);
  if (socket.readyState !== 0 || signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = (opened: boolean) => {
      clearTimeout(timer);
      socket.removeEventListener('open', open);
      socket.removeEventListener('error', stop);
      socket.removeEventListener('close', stop);
      signal.removeEventListener('abort', stop);
      resolve(opened);
    };
    const open = () => finish(true);
    const stop = () => finish(false);
    const timer = setTimeout(stop, HANDSHAKE_MS);
    socket.addEventListener('open', open, { once: true });
    socket.addEventListener('error', stop, { once: true });
    socket.addEventListener('close', stop, { once: true });
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** One bounded connection pool per desktop adapter. Only completed native output can anchor a continuation. */
export class CodexWebSocketTransport {
  private readonly connections = new Map<string, Connection>();
  private readonly pending = new Map<string, symbol>();
  private owner?: string;
  private nextUpgrade = 0;
  private disposed = false;

  constructor(private readonly connect: Connect = (url, options) => new WebSocket(url, options),
    private readonly proxy: Proxy = systemProxy) {}

  updateCredentials(account: string, authGeneration: string): void {
    const owner = JSON.stringify([account, authGeneration]);
    if (this.owner === owner) return;
    this.owner = owner;
    this.nextUpgrade = 0;
    this.pending.clear();
    for (const connection of this.connections.values()) connection.close(authChanged());
  }

  dispose(): void {
    this.disposed = true;
    this.pending.clear();
    for (const connection of this.connections.values()) connection.close(cancelled());
  }

  async open(options: OpenOptions): Promise<CodexWebSocketResponse | undefined> {
    const { url, sessionId, body, signal } = options;
    signal.throwIfAborted();
    if (this.disposed) throw cancelled();
    this.updateCredentials(options.account, options.authGeneration);
    const owner = this.owner;
    const assertOwner = () => {
      signal.throwIfAborted();
      if (this.disposed) throw cancelled();
      if (this.owner !== owner) throw authChanged();
    };
    const endpoint = new URL(url);
    if (!['https://chatgpt.com', 'wss://chatgpt.com'].includes(endpoint.origin) || endpoint.pathname !== '/backend-api/codex/responses'
      || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
    endpoint.protocol = 'wss:';
    const { input, ...settings } = body;
    if (!sessionId || typeof body.model !== 'string' || !Array.isArray(input)
      || Object.hasOwn(body, 'type') || Object.hasOwn(body, 'generate') || Object.hasOwn(body, 'previous_response_id')) return;
    const settingsHash = fingerprint(settings);
    const itemHashes = input.length <= MAX_CURSOR_ITEMS ? input.map(fingerprint) : undefined;

    let connection = this.connections.get(sessionId);
    if (connection?.busy) {
      // An overlapping full HTTP request can change history before this socket is next acquired.
      connection.retired = true;
      connection.cursor = undefined;
      return;
    }
    if (this.pending.has(sessionId)) return;
    if (connection && (connection.model !== body.model || connection.socket.readyState !== 1 || connection.retired)) {
      connection.close();
      connection = undefined;
    }
    if (!connection) {
      if (Date.now() < this.nextUpgrade) return;
      if (this.connections.size + this.pending.size >= MAX_CONNECTIONS) {
        const idle = [...this.connections.values()].find(candidate => !candidate.busy);
        if (!idle) return;
        idle.close();
      }
      const pending = Symbol();
      this.pending.set(sessionId, pending);
      const headers = Object.fromEntries(new Headers(options.headers).entries());
      delete headers.accept;
      delete headers['content-type'];
      headers['openai-beta'] = WS_BETA;
      try {
        connection = await this.connectSession(endpoint, sessionId, body.model, headers, signal, assertOwner);
      } finally {
        if (this.pending.get(sessionId) === pending) this.pending.delete(sessionId);
      }
      assertOwner();
      // Unsupported upgrades and proxy failures must not add a handshake timeout to every tool step.
      this.nextUpgrade = connection ? 0 : Date.now() + HANDSHAKE_RETRY_MS;
      if (!connection) return;
    }

    const candidate = connection.cursor;
    const useCursor = candidate && itemHashes && candidate.settings === settingsHash
      && candidate.items.length <= itemHashes.length
      && candidate.items.every((item, index) => item === itemHashes[index])
      ? candidate : undefined;
    const { model, ...parameters } = settings;
    const payload = JSON.stringify({
      type: 'response.create', model, ...parameters,
      ...(useCursor ? { previous_response_id: useCursor.responseId } : {}),
      input: useCursor ? input.slice(useCursor.items.length) : input,
    });
    return this.exchange(connection, options, payload, useCursor ? 'incremental' : 'full', settingsHash, itemHashes);
  }

  private async connectSession(endpoint: URL, sessionId: string, model: string,
    headers: Record<string, string>, signal: AbortSignal, assertOwner: () => void): Promise<Connection | undefined> {
    let ownedDispatcher: Dispatcher | undefined;
    let connection: Connection | undefined;
    try {
      ownedDispatcher = await this.proxy(endpoint.hostname, signal);
      assertOwner();
      // With explicit environment proxy policy, systemProxy defers to the host dispatcher.
      const socket = this.connect(endpoint, { headers, dispatcher: ownedDispatcher ?? getGlobalDispatcher() });
      let destroyed = false;
      connection = {
        socket, model, busy: true, retired: false, generation: 0,
        close: (error = transportError()) => {
          if (this.connections.get(sessionId) === connection) this.connections.delete(sessionId);
          if (!connection || destroyed) return;
          destroyed = true;
          connection.retired = true;
          connection.cursor = undefined;
          clearTimeout(connection.idle);
          const fail = connection.fail;
          connection.fail = undefined;
          fail?.(error);
          try { socket.close(); } catch { /* The transport may already be closing. */ }
          void ownedDispatcher?.destroy().catch(() => {});
        },
      };
      socket.addEventListener('close', () => connection?.close(), { once: true });
      socket.addEventListener('error', () => connection?.close(), { once: true });
      this.connections.set(sessionId, connection);
      const ready = await waitForOpen(socket, signal);
      assertOwner();
      if (ready && !connection.retired && socket.readyState === 1) return connection;
    } catch {
      // A handshake cannot execute a model step. The HTTP path reports authoritative status.
      assertOwner();
    } finally {
      if (!connection) void ownedDispatcher?.destroy().catch(() => {});
      else if (signal.aborted || connection.retired || connection.socket.readyState !== 1) connection.close();
    }
    connection?.close();
    return;
  }

  private exchange(connection: Connection, options: OpenOptions, payload: string,
    mode: CodexWebSocketResponse['mode'], settings: string, input?: string[]): Promise<CodexWebSocketResponse | undefined> {
    const { socket } = connection;
    const { signal } = options;
    clearTimeout(connection.idle);
    connection.busy = true;
    connection.cursor = undefined;
    const generation = ++connection.generation;
    const headers = new Headers();
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let resolve: (response: CodexWebSocketResponse | undefined) => void;
    const first = new Promise<CodexWebSocketResponse | undefined>(complete => { resolve = complete; });
    let accepted = false;
    let settled = false;
    let completed = false;
    let streamIdle: ReturnType<typeof setTimeout> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(value) { controller = value; },
      cancel: () => finish('cancel'),
    }, { highWaterMark: MAX_QUEUED_BYTES, size: bytes => bytes.byteLength });
    const response: CodexWebSocketResponse = {
      body, headers, mode,
      onCompleted: ({ id, output }) => {
        if (!completed || connection.retired || connection.generation !== generation || !input
          || !/^resp_[a-zA-Z0-9_-]{1,200}$/.test(id) || input.length + output.length > MAX_CURSOR_ITEMS) return;
        connection.cursor = { settings, responseId: id, items: [...input, ...output.map(fingerprint)] };
      },
    };
    const finish = (outcome: 'completed' | 'other-terminal' | 'fallback' | 'cancel' | 'failure', error?: LlmError) => {
      if (settled) return;
      settled = true;
      clearTimeout(streamIdle);
      completed = outcome === 'completed';
      socket.removeEventListener('message', receive);
      signal.removeEventListener('abort', onAbort);
      connection.fail = undefined;
      connection.busy = false;
      if (outcome === 'failure') controller.error(error);
      else if (outcome !== 'cancel') controller.close();
      if (!completed || connection.retired) connection.close();
      else {
        connection.idle = setTimeout(() => connection.close(), IDLE_MS);
        connection.idle.unref();
      }
      resolve(outcome === 'fallback' ? undefined : response);
    };
    const onAbort = () => finish('failure', cancelled());
    const resetStreamIdle = () => {
      clearTimeout(streamIdle);
      streamIdle = setTimeout(() => finish('failure',
        new LlmError('Codex WebSocket 长时间未收到响应。', 'TRANSPORT')), STREAM_IDLE_MS);
      streamIdle.unref();
    };
    const receive = (message: Event) => {
      const text = (message as { data?: unknown }).data;
      if (settled) return;
      if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_FRAME_BYTES - 8) {
        finish('failure', new LlmError('Codex WebSocket 消息格式无效或超过限制。', 'INVALID_RESPONSE'));
        return;
      }
      let event: Json;
      try { event = record(JSON.parse(text)); }
      catch { finish('failure', new LlmError('Codex 返回了无效的 WebSocket 数据。', 'INVALID_RESPONSE')); return; }
      const type = event.type;
      if (typeof type !== 'string') {
        finish('failure', new LlmError('Codex WebSocket 事件格式无效。', 'INVALID_RESPONSE'));
        return;
      }
      const nested = event.error ? record(event.error) : event;
      const status = typeof event.status === 'number' ? event.status : event.status_code;
      if (type === 'error') {
        if (!accepted && (nested.code === 'websocket_connection_limit_reached'
          || (mode === 'incremental' && nested.code === 'previous_response_not_found'))) {
          finish('fallback');
          return;
        }
        for (const [name, value] of Object.entries({ ...record(event.headers), ...record(nested.headers) })) {
          if (typeof value !== 'string' || !/^(?:retry-after|x-request-id)$/i.test(name)) continue;
          try { headers.set(name, value); } catch { /* Discard invalid response header values. */ }
        }
        if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
          socket.removeEventListener('message', receive);
          clearTimeout(streamIdle);
          // The backend can close after sending a terminal error while the shared classifier reads it.
          connection.fail = undefined;
          headers.set('content-type', 'application/json');
          const credentials = [options.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '',
            options.headers['chatgpt-account-id'] ?? ''];
          void httpFailure({
            status, headers, body: new Response(JSON.stringify({ error: nested })).body,
          }, 'Codex', credentials, signal).then(error => finish('failure', error), () => finish('failure', transportError()));
          return;
        }
      }
      // Metadata frames do not prove that an incremental generation was accepted.
      if (!type.startsWith('response.') && type !== 'error') return;
      accepted = true;
      const frame = encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
      if (frame.byteLength > MAX_FRAME_BYTES || (controller.desiredSize ?? 0) < frame.byteLength) {
        finish('failure', new LlmError('Codex WebSocket 流超过缓冲限制。', 'INVALID_RESPONSE'));
        return;
      }
      controller.enqueue(frame);
      resolve(response);
      if (type === 'response.completed') finish('completed');
      else if (type === 'response.incomplete' || type === 'response.failed' || type === 'error') finish('other-terminal');
      else resetStreamIdle();
    };
    connection.fail = (error) => finish('failure', error);
    socket.addEventListener('message', receive);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    // Once send has been attempted, an ambiguous failure is handed to the host retry policy.
    else {
      resetStreamIdle();
      try { socket.send(payload); } catch { finish('failure', transportError()); }
    }
    return first;
  }
}
