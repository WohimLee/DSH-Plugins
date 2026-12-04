import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type { WorkbenchNotifications } from '../../notification-types.js';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import { emptyTree, placeSession, readTree, sessionGroups } from './tree.js';
import type { TreeState } from './tree.js';
import { reconcileNotifications, validWatermark, type NotificationObservation } from './notifications.js';

const storageKey = 'dsh-workbench:workspace-tree:v1';

export interface TreeStore extends HostObservable<TreeState> {
  update(change: (state: TreeState) => TreeState): void;
  promote(sessionId: string): void;
}

function load(): TreeState {
  try { return readTree(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); }
  catch { return emptyTree(); }
}

export function createTreeStore(ctx: Context, bridgePlacements?: HostObservable<ReadonlyMap<string, string>>): TreeStore {
  let state = load();
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = () => { for (const listener of listeners) listener(); };
  const store: TreeStore = {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(change) {
      if (disposed) return;
      const next = change(state);
      if (next === state) return;
      try { localStorage.setItem(storageKey, JSON.stringify(next)); }
      catch { /* Storage may be denied during document navigation or in private mode. */ }
      state = next;
      publish();
    },
    promote(sessionId) { promote([sessionId]); },
  };
  if (typeof window !== 'undefined') ctx.effect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) return;
      state = load();
      publish();
    };
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('storage', sync); };
  });

  const source = ctx.sessions.list;
  function promote(changed: readonly string[]) {
    const workspace = ctx.workspaces.list.getSnapshot();
    const sessions = source.getSnapshot();
    const rows = sessions.ids.map(id => sessions.byId[id]);
    const pins = new Set<string>(workspace.pinnedSessionIds);
    store.update(current => {
      const projects = workspace.items.filter(item => item.workspaceId !== current.ungroupedWorkspaceId)
        .map(item => ({ id: item.workspaceId, sessionIds: item.sessionIds }));
      for (const id of changed) {
        for (const [project, ids] of sessionGroups(current, projects, rows, pins, bridgePlacements?.getSnapshot())) {
          if (!ids.includes(id)) continue;
          if (ids.find(item => pins.has(item) === pins.has(id)) !== id) {
            current = placeSession(current, id, project, ids, pins, undefined, true);
          }
          break;
        }
      }
      return current;
    });
  }

  const statuses = ctx.uiSession.sessionStatus;
  const panel = ctx.layout?.panelInfo;
  const generation = (ctx.get?.('connection') as { generation?: HostObservable<unknown> } | undefined)?.generation;
  type SessionList = ReturnType<typeof source.getSnapshot>;
  type SessionId = SessionList['ids'][number];
  const observedSince = Date.now();
  const visibleIntervals = new Map<string, { from: number; until: number }[]>();
  const timing = { observedSince, wasVisible(id: string, at: number) {
    return visibleIntervals.get(id)?.some(interval => at >= interval.from && at < interval.until) ?? false;
  } };
  let visibleSession: SessionId | undefined;
  let visibleSince: number | undefined;
  const valid = (value: WorkbenchNotifications | undefined): value is WorkbenchNotifications => !!value
    && validWatermark(value.reply) && validWatermark(value.replyAt) && validWatermark(value.goal) && validWatermark(value.goalAt);
  const requested = new Set<SessionId>();
  let trackedBeforeRepair = new Set(Object.keys(state.notificationCursors ?? {}));
  let repair = new AbortController();
  let repairing = false;
  function reconcile(snapshot = source.getSnapshot(), extra?: NotificationObservation) {
    if (disposed) return;
    const retained = snapshot.ids.find(id => (snapshot.byId[id]?.retainedBy?.mainView ?? 0) > 0);
    const selected = panel?.getSnapshot().activePanelId == null
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden') ? retained : undefined;
    // Passive host selection restore does not acknowledge existing reminders.
    // Only Workbench open/read actions do; the current visible interval is
    // used to suppress alerts for commits actually made while viewing it.
    if (visibleSession !== selected) {
      const now = Date.now();
      if (visibleSession !== undefined && visibleSince !== undefined) {
        const intervals = visibleIntervals.get(visibleSession) ?? [];
        if (visibleSince < now) intervals.push({ from: visibleSince, until: now });
        visibleIntervals.set(visibleSession, intervals);
      }
      visibleSession = selected;
      visibleSince = selected === undefined ? undefined : now;
    }
    const native = statuses.getSnapshot();
    const observed: NotificationObservation[] = [];
    for (const id of snapshot.ids) {
      const row = snapshot.byId[id];
      if (!row || row.origin === 'subagent') continue;
      const projection = snapshot.projectionsBySession?.[id];
      const values = projection?.state === 'migration-required' ? [] : [
        projection?.values.workbenchNotifications, row.projectionValues?.workbenchNotifications,
        extra?.id === id ? extra.watermarks : undefined,
      ];
      // A previously ready projection can lag the row summary (or vice versa).
      // Choose each committed position with its own timestamp.
      let watermarks: WorkbenchNotifications | undefined;
      for (const value of values) {
        if (!valid(value)) continue;
        if (!watermarks) { watermarks = value; continue; }
        const reply = value.reply > watermarks.reply ? value : watermarks;
        const goal = value.goal > watermarks.goal ? value : watermarks;
        watermarks = { reply: reply.reply, replyAt: reply.replyAt, goal: goal.goal, goalAt: goal.goalAt };
      }
      observed.push({ id, watermarks });
    }
    store.update(s => reconcileNotifications(s, observed, selected, visibleSince, timing));
    if (repairing || !ctx.remote?.session?.projections || snapshot.phase !== 'ready') return;
    // On boot and reconnect, validate tracked cold checkpoints once. A cached
    // marker can lag the committed log after a Host exit. Read serially using
    // the existing Session-scoped endpoint, and only consume the notice key.
    // A genuinely new background row can lack even its first checkpoint.
    // Native completion is only a hint to request exact data, never proof.
    const candidate = observed.find(({ id, watermarks }) => !watermarks
      && !requested.has(id as SessionId) && native.get(id as SessionId)?.completionUnread)
      ?? observed.find(({ id, watermarks }) => {
        if (requested.has(id as SessionId)) return false;
        const tracked = trackedBeforeRepair.has(id);
        const row = snapshot.byId[id as SessionId];
        return (!watermarks && (tracked || id === selected))
          || (tracked && row?.running === false && id !== retained);
      });
    if (!candidate) return;
    const id = candidate.id as SessionId;
    const signal = repair.signal;
    requested.add(id);
    repairing = true;
    void ctx.remote.session.projections({ sessionId: id }, signal).then(result => {
      if (signal.aborted || !result.ok || result.value?.kind !== 'sequenced') return;
      const value = result.value.values.workbenchNotifications;
      if (valid(value)) reconcile(source.getSnapshot(), { id, watermarks: value });
    }).catch(() => { /* Missing evidence is not a read acknowledgement. */ }).finally(() => {
      if (signal.aborted) return;
      repairing = false;
      reconcile();
    });
  }
  let previous = source.getSnapshot();
  ctx.effect(() => {
    const offStatus = statuses.subscribe(() => reconcile());
    const offPanel = panel?.subscribe(() => reconcile());
    const visibility = () => reconcile();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibility);
    const offGeneration = generation?.subscribe(() => {
      repair.abort(); repair = new AbortController(); requested.clear(); repairing = false;
      trackedBeforeRepair = new Set(Object.keys(state.notificationCursors ?? {}));
      reconcile();
    });
    reconcile();
    // A hot Host registration has no history broadcast. Refresh the supported
    // list to establish the first attached-session summary without altering it.
    void ctx.sessions.refresh?.().catch(() => {});
    return () => {
      repair.abort(); offStatus(); offPanel?.(); offGeneration?.();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibility);
    };
  });
  ctx.effect(() => source.subscribe(() => {
    const snapshot = source.getSnapshot();
    reconcile(snapshot);
    // The host advances the list timestamp when it records a user message.
    // A newly loaded row is a baseline, not activity.
    const changed = snapshot.ids.filter(id => {
      const before = previous.byId[id];
      const after = snapshot.byId[id];
      return before !== undefined && !after.blank && (before.blank || after.updatedAt > before.updatedAt);
    }).sort((a, b) => snapshot.byId[a].updatedAt - snapshot.byId[b].updatedAt);
    previous = snapshot;
    if (!changed.length) return;
    try {
      promote(changed);
    } catch (error) {
      console.warn('DSH Workbench could not save session order', error);
    }
  }));
  ctx.effect(() => () => {
    disposed = true;
    listeners.clear();
  });
  return store;
}
