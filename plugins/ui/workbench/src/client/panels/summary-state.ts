import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '../workspace/commands.js';

export const summaryDockMinWidth = 1020;
const preferenceKey = 'dsh-workbench:summary-docked:v1';

interface SummaryUiSnapshot {
  readonly docked: boolean;
  readonly frames: ReadonlySet<HTMLDivElement>;
}

function readDockedPreference(): boolean {
  try { return localStorage.getItem(preferenceKey) !== 'false'; }
  catch { return true; }
}

export function createSummaryUi(ctx: Context) {
  let state: SummaryUiSnapshot = { docked: readDockedPreference(), frames: new Set() };
  const listeners = new Set<() => void>();
  const groups = new Map<SessionId, Map<string, boolean>>();
  const publish = (next: SummaryUiSnapshot) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const source: HostObservable<SummaryUiSnapshot> = {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  ctx.effect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== preferenceKey && event.key !== null) return;
      const docked = readDockedPreference();
      if (docked !== state.docked) publish({ ...state, docked });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });
  return {
    source,
    setDocked(docked: boolean) {
      if (docked === state.docked) return;
      try { localStorage.setItem(preferenceKey, String(docked)); } catch { /* Keep the current-client preference in memory. */ }
      publish({ ...state, docked });
    },
    addFrame(frame: HTMLDivElement) {
      publish({ ...state, frames: new Set([...state.frames, frame]) });
      return () => {
        const frames = new Set(state.frames);
        if (frames.delete(frame)) publish({ ...state, frames });
      };
    },
    readGroup: (sessionId: SessionId, kind: string) => groups.get(sessionId)?.get(kind),
    writeGroup(sessionId: SessionId, kind: string, expanded: boolean) {
      const sessionGroups = groups.get(sessionId) ?? new Map<string, boolean>();
      sessionGroups.set(kind, expanded);
      groups.set(sessionId, sessionGroups);
    },
  };
}

export type SummaryUi = ReturnType<typeof createSummaryUi>;
