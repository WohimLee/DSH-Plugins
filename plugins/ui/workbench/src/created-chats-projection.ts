import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { z } from 'zod';
import type { WorkbenchCreatedChats } from './summary-types.js';

export const createdChatsLimit = 200;
export const createdCallsLimit = 256;
export const createdResultTextLimit = 65536;
const sessionId = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const createdSchema: z.ZodType<WorkbenchCreatedChats> = z.strictObject({
  ids: z.array(sessionId).max(createdChatsLimit), truncated: z.boolean(),
});
const pendingSchema = z.strictObject({ turn: z.number().int().nonnegative(), step: z.number().int().nonnegative() });
const stateSchema = z.strictObject({
  ownStart: z.number().int().nonnegative(), self: sessionId,
  pending: z.record(z.string(), pendingSchema), created: createdSchema,
});
// This is the Bridge's successful tool-return shape, including cases in which
// creation succeeded but naming or placement needs follow-up. Those sessions
// exist independently; named:false is not a failure to create.
const bridgeResult = z.object({
  sessionId, named: z.boolean(), title: z.string().nullable(),
  workspaceAttached: z.boolean().nullable(), notice: z.string().nullable(),
  sidebarPlacementStored: z.boolean().nullable().optional(),
});

/**
 * Derive ordinary creation links from this Session's own committed tool results.
 * No scan of user text, directories, other sessions, or second creation store.
 * The native batch executor records separate call/result pairs, even for parallel
 * dispatch. Unsupported wrapper text is deliberately not recursively searched.
 */
export const createdChatsProjection = {
  key: 'workbenchCreatedChats', stateVersion: 1,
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
      if (event.data.name !== 'session_bridge_create') return state;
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
    if (!call || call.turn !== turn || call.step !== step || message.isError) return settled;
    // Bridge output.render emits exactly one text JSON block. Do not mistake a
    // quoted ID, another tool's result, a nested wrapper, or failure for creation.
    const block = message.content.length === 1 ? message.content[0] : undefined;
    if (block?.type !== 'text' || block.text.length > createdResultTextLimit) return settled;
    let value: unknown;
    try { value = JSON.parse(block.text); } catch { return settled; }
    const parsed = bridgeResult.safeParse(value);
    if (!parsed.success || parsed.data.sessionId === state.self) return settled;
    const id = parsed.data.sessionId;
    if (state.created.ids[0] === id) return settled;
    const ids = [id, ...state.created.ids.filter(previous => previous !== id)];
    const truncated = state.created.truncated || ids.length > createdChatsLimit;
    return { ...settled, created: { ids: ids.slice(0, createdChatsLimit), truncated } };
  },
  wire: { viewSchema: createdSchema, view: state => state.created, summary: false },
} satisfies ProjectionDefinition<'workbenchCreatedChats', z.infer<typeof stateSchema>>;
