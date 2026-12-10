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
  };
}

/** The shared control stream updates projections without opening or retaining the target. */
export function useDispatchStatus(reader: ReadDispatchStatus, available: boolean,
  entry: WorkbenchDispatch): `dispatchStatus_${Status}` {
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
    if (!available || live !== undefined || state !== 'ready') return;
    const controller = new AbortController();
    const done = (value?: WorkbenchDispatchStatus) => {
      if (!controller.signal.aborted) setFallback({ id, generation, value });
    };
    void reader.read(id, controller.signal).then(done, () => done());
    return () => controller.abort();
  }, [available, live, state, id, reader, generation]);

  if (!available || state === 'error' || state === 'migration-required') return 'dispatchStatus_unknown';
  const exact = fallback?.id === id && fallback.generation === generation ? fallback : undefined;
  const status = live ?? exact?.value;
  const missing = status?.truncated || (!status && exact) ? 'unknown' : 'dispatched';
  return `dispatchStatus_${status?.statuses[`message:${entry.messageId}`] ?? missing}`;
}
