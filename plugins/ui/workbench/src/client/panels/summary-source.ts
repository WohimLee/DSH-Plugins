import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { WorkbenchCreatedChats } from '../../summary-types.js';
import type {} from '@deepseek-ai/dsh-working-directory';
import type { SessionId } from '../workspace/commands.js';

export interface SummaryBaseline {
  directory?: string | null;
  created?: WorkbenchCreatedChats;
}
export type ReadSummary = (id: SessionId, signal: AbortSignal) => Promise<SummaryBaseline>;

/** An exact read repairs a newly added key even when rc.5's shared refresh is already ready. */
export function createSummaryReader(ctx: Context): { connection: HostObservable<number>; read: ReadSummary } {
  let generation = 0;
  const listeners = new Set<() => void>();
  ctx.effect(() => ctx.on('connection/reset', () => {
    generation++;
    for (const listener of listeners) listener();
  }));
  return {
    connection: { getSnapshot: () => generation, subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    } },
    async read(sessionId, signal) {
      const result = await ctx.remote.session.projections({ sessionId }, signal);
      signal.throwIfAborted();
      if (!result.ok || result.value?.kind !== 'sequenced') throw new Error('Summary baseline is unavailable');
      return { directory: result.value.values.workingDirectory, created: result.value.values.workbenchCreatedChats };
    },
  };
}
