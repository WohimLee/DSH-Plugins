import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { WorkbenchDispatchStatus } from '../../dispatch-status-projection.js';
import type { WorkbenchDispatch } from '../../summary-types.js';
import type { SessionId } from '../workspace/commands.js';

type Status = WorkbenchDispatchStatus['statuses'][string];

export interface ReadDispatchStatus {
  readonly list: Context['sessions']['list'];
  readonly connection: HostObservable<number>;
  readonly refresh: (sessionId: SessionId) => Promise<void>;
  readonly read: (sessionId: SessionId, signal: AbortSignal) => Promise<WorkbenchDispatchStatus | undefined>;
  readonly readReply: (sessionId: SessionId, seq: number, signal: AbortSignal) => Promise<string | undefined>;
}

export function createDispatchStatusReader(ctx: Context): ReadDispatchStatus {
  let generation = 0;
  const listeners = new Set<() => void>();
  ctx.effect(() => ctx.on('connection/reset', () => {
    generation++;
    for (const listener of listeners) listener();
  }));
  return {
    list: ctx.sessions.list,
    connection: {
      getSnapshot: () => generation,
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    refresh: sessionId => ctx.sessions.refreshProjections(sessionId),
    async read(sessionId, signal) {
      const result = await ctx.remote.session.projections({ sessionId }, signal);
      signal.throwIfAborted();
      return result.ok && result.value?.kind === 'sequenced'
        ? result.value.values.workbenchDispatchStatus : undefined;
    },
    async readReply(sessionId, seq, signal) {
      const result = await ctx.remote.session.events({
        address: { kind: 'session', sessionId }, throughSeq: seq, maxMessages: 1,
      }, signal);
      signal.throwIfAborted();
      if (!result.ok) return undefined;
      const event = result.value.records.find(({ event }) => event.seq === seq)?.event;
      if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append') return undefined;
      const data = event.data;
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
      const message = data.message;
      if (typeof message !== 'object' || message === null || Array.isArray(message) || !Array.isArray(message.content)) return undefined;
      for (const block of message.content) {
        if (typeof block !== 'object' || block === null || Array.isArray(block) || block.type !== 'text'
          || typeof block.text !== 'string') continue;
        const text = block.text.replace(/\s+/gu, ' ').trim();
        if (text) return text.length > 280 ? `${text.slice(0, 279).trimEnd()}…` : text;
      }
      return undefined;
    },
  };
}

/** The shared control stream updates projections without opening or retaining the target. */
export function useDispatchStatus(reader: ReadDispatchStatus, available: boolean, entry: WorkbenchDispatch): {
  phase: Status; replySeq?: number; generation: number;
} {
  const id = entry.sessionId as SessionId;
  const projection = useSyncExternalStore(reader.list.subscribe,
    () => available ? reader.list.getSnapshot().projectionsBySession[id] : undefined);
  const generation = useSyncExternalStore(reader.connection.subscribe, reader.connection.getSnapshot);
  const state = projection?.state;
  const live = projection?.values.workbenchDispatchStatus;
  const [fallback, setFallback] = useState<{
    readonly id: SessionId;
    readonly generation: number;
    readonly value?: WorkbenchDispatchStatus;
  }>();

  useEffect(() => {
    if (available && live === undefined && (state === undefined || state === 'idle')) {
      void reader.refresh(id).catch(() => { /* Shared controller owns ordinary status errors. */ });
    }
  }, [available, live, state, id, reader, generation]);

  // rc.5 can already have a ready shared snapshot without the newly enabled projection key.
  useEffect(() => {
    if (!available || live?.replySeqs !== undefined || state !== 'ready') return;
    const controller = new AbortController();
    const done = (value?: WorkbenchDispatchStatus) => {
      if (!controller.signal.aborted) setFallback({ id, generation, value });
    };
    void reader.read(id, controller.signal).then(done, () => done());
    return () => controller.abort();
  }, [available, live, state, id, reader, generation]);

  if (!available || state === 'error' || state === 'migration-required') return { phase: 'unknown', generation };
  const exact = fallback?.id === id && fallback.generation === generation ? fallback : undefined;
  const status = live?.replySeqs === undefined ? exact?.value ?? live : live;
  const missing = status?.truncated || (!status && exact) ? 'unknown' : 'dispatched';
  const key = `message:${entry.messageId}`;
  return { phase: status?.statuses[key] ?? missing, replySeq: status?.replySeqs?.[key], generation };
}

/** Fetch text through the authorized history endpoint; the status projection carries only a cursor. */
export function useDispatchReply(readReply: ReadDispatchStatus['readReply'], id: SessionId, seq: number | undefined, generation: number) {
  const [reply, setReply] = useState<{ id: SessionId; seq: number; generation: number; text: string }>();
  useEffect(() => {
    if (seq === undefined) return;
    const request = new AbortController();
    void readReply(id, seq, request.signal).then(text => {
      if (!request.signal.aborted && text) setReply({ id, seq, generation, text });
    }, () => { /* Keep the completed label when only the preview is unavailable. */ });
    return () => request.abort();
  }, [readReply, id, seq, generation]);
  return reply?.id === id && reply.seq === seq && reply.generation === generation ? reply.text : undefined;
}
