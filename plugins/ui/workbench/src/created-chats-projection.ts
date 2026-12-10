import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { z } from 'zod';
import { bridgeId, launchToolName, readBridgeCreation } from './bridge-creation.js';
import type { WorkbenchCreatedChats, WorkbenchDispatch } from './summary-types.js';

export { createdResultTextLimit } from './bridge-creation.js';
export const createdChatsLimit = 200;
export const createdCallsLimit = 256;
const dispatchSchema: z.ZodType<WorkbenchDispatch> = z.strictObject({
  turn: z.number().int().nonnegative(), sessionId: bridgeId, messageId: bridgeId, title: z.string().nullable(),
});
const createdSchema: z.ZodType<WorkbenchCreatedChats> = z.strictObject({
  ids: z.array(bridgeId).max(createdChatsLimit), truncated: z.boolean(),
  dispatches: z.array(dispatchSchema).max(createdChatsLimit).optional(),
});
const pendingSchema = z.strictObject({ turn: z.number().int().nonnegative(), step: z.number().int().nonnegative() });
const stateSchema = z.strictObject({
  ownStart: z.number().int().nonnegative(), self: bridgeId,
  pending: z.record(z.string(), pendingSchema), created: createdSchema,
});

/**
 * Derive ordinary creation links from this Session's own committed tool results.
 * No scan of user text, directories, other sessions, or second creation store.
 * The native batch executor records separate call/result pairs, even for parallel
 * dispatch. Unsupported wrapper text is deliberately not recursively searched.
 */
export const createdChatsProjection = {
  key: 'workbenchCreatedChats', stateVersion: 2,
  stateSchema,
  init: (header, inheritedEventCount) => ({
    ownStart: Number(inheritedEventCount), self: header.id, pending: {}, created: { ids: [], truncated: false },
  }),
  apply(state, event) {
    // Forked history is evidence about the original caller, not the new fork.
    if (event.seq < state.ownStart) return state;
    if (event.type === 'step/start' || event.type === 'turn/end') {
      return Object.keys(state.pending).length ? { ...state, pending: {} } : state;
    }
    if (event.type === 'tool/call') {
      if (event.data.name !== launchToolName) return state;
      const { callId, turn, step } = event.data;
      // Prefix raw IDs so even a legitimate '__proto__' survives JSON/schema checkpoints.
      const key = `call:${callId}`;
      if (Object.hasOwn(state.pending, key) || callId.length > 512) return state;
      if (Object.keys(state.pending).length >= createdCallsLimit) {
        return state.created.truncated ? state : { ...state, created: { ...state.created, truncated: true } };
      }
      return { ...state, pending: { ...state.pending, [key]: { turn, step } } };
    }
    if (event.type !== 'tool/result') return state;
    const { message, turn, step } = event.data;
    const key = `call:${message.toolCallId}`;
    if (!Object.hasOwn(state.pending, key)) return state;
    const call = state.pending[key];
    const pending = { ...state.pending };
    delete pending[key];
    const settled = { ...state, pending };
    if (!call || call.turn !== turn || call.step !== step) return settled;
    const result = readBridgeCreation(message);
    if (!result || result.sessionId === state.self) return settled;
    const { sessionId: id, title, handoffId } = result;
    const ids = state.created.ids[0] === id ? state.created.ids
      : [id, ...state.created.ids.filter(previous => previous !== id)];
    // A create-only call still belongs in Summary. Only an accepted handoff
    // adds a Chat row, and replays of the same receipt do not make a new row.
    let dispatches = state.created.dispatches;
    if (handoffId !== undefined && !dispatches?.some(dispatch => dispatch.sessionId === id && dispatch.messageId === handoffId)) {
      dispatches = [...(dispatches ?? []), { turn, sessionId: id, messageId: handoffId, title: title?.slice(0, 256) ?? null }];
    }
    if (ids === state.created.ids && dispatches === state.created.dispatches) return settled;
    const truncated = state.created.truncated || ids.length > createdChatsLimit
      || (dispatches?.length ?? 0) > createdChatsLimit;
    return { ...settled, created: { ids: ids.slice(0, createdChatsLimit), truncated,
      ...dispatches === undefined ? {} : { dispatches: dispatches.slice(-createdChatsLimit) },
    } };
  },
  wire: { viewSchema: createdSchema, view: state => state.created, summary: false },
} satisfies ProjectionDefinition<'workbenchCreatedChats', z.infer<typeof stateSchema>>;
