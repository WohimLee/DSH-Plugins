import type {} from '@deepseek-ai/dsh-agent';
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { z } from 'zod';

export const dispatchStatusHistoryLimit = 200;
const phaseSchema = z.enum(['dispatched', 'running', 'completed', 'failed', 'cancelled', 'unknown']);
const viewSchema = z.strictObject({
  statuses: z.record(z.string(), phaseSchema),
  truncated: z.boolean(),
});
const claimSchema = z.strictObject({ key: z.string(), entered: z.boolean() });
const stateSchema = z.strictObject({
  ownStart: z.number().int().nonnegative(),
  nextTurn: z.array(z.string()),
  nextStep: z.array(z.string()),
  open: z.strictObject({ turn: z.number().int().nonnegative(), claims: z.array(claimSchema) }).nullable(),
  view: viewSchema,
  settled: z.array(z.string()).max(dispatchStatusHistoryLimit),
});
const relaySchema = z.object({ kind: z.literal('session-bridge'), form: z.literal('relay') });

type Status = z.infer<typeof phaseSchema>;
export type WorkbenchDispatchStatus = z.infer<typeof viewSchema>;
type State = z.infer<typeof stateSchema>;

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    workbenchDispatchStatus: SessionProjectionSummaryExcluded<WorkbenchDispatchStatus>;
  }
}

export function dispatchStatusKey(messageId: string): string {
  return `message:${messageId}`;
}

function track(state: State, keys: readonly string[], status: Status): State {
  if (!keys.length) return state;
  const statuses = { ...state.view.statuses };
  for (const key of keys) statuses[key] = status;
  return { ...state, view: { ...state.view, statuses }, settled: state.settled.filter(key => !keys.includes(key)) };
}

function settle(state: State, results: ReadonlyArray<{ key: string; status: Status }>): State {
  if (!results.length) return state;
  const statuses = { ...state.view.statuses };
  const settled = [...state.settled];
  for (const { key, status } of results) {
    statuses[key] = status;
    settled.push(key);
  }
  const excess = Math.max(0, settled.length - dispatchStatusHistoryLimit);
  for (const key of settled.splice(0, excess)) delete statuses[key];
  return { ...state, settled, view: { statuses, truncated: state.view.truncated || excess > 0 } };
}

function settlement(reason: string, entered: boolean): Status {
  switch (reason) {
    case 'completed': return entered ? 'completed' : 'unknown';
    case 'aborted': return 'cancelled';
    case 'error':
    case 'max-tokens':
    case 'blocked':
    case 'interrupted':
      return 'failed';
    default: return 'unknown';
  }
}

/** Follow only the receipt's exact input identity across the driver's durable inbox and turn events. */
export const dispatchStatusProjection = {
  key: 'workbenchDispatchStatus',
  stateVersion: 1,
  stateSchema,
  init: (_header, inheritedEventCount) => ({
    ownStart: Number(inheritedEventCount), nextTurn: [], nextStep: [], open: null,
    view: { statuses: {}, truncated: false }, settled: [],
  }),
  apply(state, event) {
    const owned = event.seq >= state.ownStart;
    switch (event.type) {
      case 'turn/start':
        return owned ? { ...state, open: { turn: event.data.turn, claims: [] } } : state;
      case 'agent/inbox/spliced': {
        const { target, start, removedCount = 0, inserted, outcome } = event.data;
        const lane = target === 'next-turn' ? 'nextTurn' : 'nextStep';
        const before = state[lane];
        if (start < 0 || removedCount < 0 || start + removedCount > before.length) return state;
        const ids = inserted.map(message => dispatchStatusKey(message.id));
        // Inherited splices still establish inbox positions; their work never appears in the fork.
        let next = { ...state, [lane]: before.toSpliced(start, removedCount, ...ids) };
        if (!owned) return next;
        const removed = before.slice(start, start + removedCount)
          .filter(key => state.view.statuses[key] === 'dispatched' && !ids.includes(key));
        if (outcome === 'canceled') {
          next = settle(next, removed.map(key => ({ key, status: 'cancelled' })));
        } else if (next.open !== null && removed.length) {
          // The host opens a turn before claiming input, even if pre-step fails before user/message.
          next = track({ ...next, open: {
            ...next.open, claims: [...next.open.claims, ...removed.map(key => ({ key, entered: false }))],
          } }, removed, 'running');
        }
        return track(next, ids.filter((key, index) => next.view.statuses[key] !== 'dispatched'
          && relaySchema.safeParse(inserted[index]?.source).success), 'dispatched');
      }
      case 'user/message': {
        const { open } = state;
        if (!owned || open === null || !open.claims.length || event.surfaceOp !== 'append') return state;
        const key = dispatchStatusKey(event.data.id);
        return open.claims.some(claim => claim.key === key && !claim.entered)
          ? { ...state, open: { ...open, claims: open.claims.map(claim => claim.key === key
            ? { ...claim, entered: true } : claim) } }
          : state;
      }
      case 'turn/end':
        if (!owned || state.open?.turn !== event.data.turn) return state;
        return settle({ ...state, open: null }, state.open.claims.map(({ key, entered }) => ({
          key, status: settlement(event.data.reason.kind, entered),
        })));
      default:
        return state;
    }
  },
  wire: { viewSchema, view: state => state.view, summary: false },
} satisfies ProjectionDefinition<'workbenchDispatchStatus', State>;
