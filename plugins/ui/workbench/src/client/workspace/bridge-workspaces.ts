import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import { workspaceSnapshotLimit } from '../../remote.js';

export function bridgeWorkspaces(ctx: Context, reconcileDelay = 3000): HostObservable<ReadonlyMap<string, string>> {
  let snapshot: ReadonlyMap<string, string> = new Map();
  let start: (() => void) | undefined;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: ReadonlyMap<string, string>) => {
    if (next.size === snapshot.size && [...next].every(([id, workspace]) => snapshot.get(id) === workspace)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const clear = () => publish(new Map());
  ctx.effect(() => ctx.remoteAccess.whenAccess('workbenchSessions/workspaceSnapshot', () => {
    const sessions = ctx.sessions.list;
    const page = typeof document === 'undefined' ? undefined : document;
    const visible = () => page?.visibilityState !== 'hidden';
    let ids: string[] = [];
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      request?.abort();
      clearTimeout(timer);
    };
    const read = async (current: AbortController, requested: string[]) => {
      const next = new Map<string, string>();
      try {
        for (let offset = 0; offset < requested.length; offset += workspaceSnapshotLimit) {
          const batch = requested.slice(offset, offset + workspaceSnapshotLimit);
          const result = await ctx.remote.workbenchSessions.workspaceSnapshot({ version: 1, sessionIds: batch }, current.signal);
          if (current.signal.aborted) return;
          if (!result.ok || result.value.version !== 1) { next.clear(); break; }
          for (const { sessionId, workspaceId } of result.value.items) {
            if (batch.includes(sessionId)) next.set(sessionId, workspaceId);
          }
        }
      } catch { next.clear(); }
      if (current.signal.aborted) return;
      publish(next);
      // Bridge can commit placement after list publication or be hot-toggled without a list change.
      if (!current.signal.aborted && visible() && listeners.size) {
        timer = setTimeout(() => { refresh(true); }, reconcileDelay);
      }
    };
    const refresh = (force = false) => {
      if (!listeners.size || !visible()) return;
      const { ids: listed, byId } = sessions.getSnapshot();
      const next = listed.filter(id => byId[id]?.origin !== 'subagent').sort();
      if (!force && next.length === ids.length && next.every((id, i) => id === ids[i])) return;
      ids = next;
      cancel();
      const current = request = new AbortController();
      const retained = new Set<string>(next);
      publish(new Map([...snapshot].filter(([id]) => retained.has(id))));
      if (!current.signal.aborted && next.length) void read(current, next);
    };
    start = () => refresh(true);
    stop = () => { cancel(); clear(); };
    const unsubscribe = sessions.subscribe(() => refresh());
    const reset = ctx.on('connection/reset', () => { clear(); refresh(true); });
    const visibilityChanged = () => { if (visible()) refresh(true); else cancel(); };
    page?.addEventListener('visibilitychange', visibilityChanged);
    start();
    return () => {
      start = stop = undefined;
      unsubscribe();
      reset();
      page?.removeEventListener('visibilitychange', visibilityChanged);
      cancel();
      clear();
    };
  }));
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start?.();
      return () => { if (listeners.delete(listener) && listeners.size === 0) stop?.(); };
    },
  };
}
