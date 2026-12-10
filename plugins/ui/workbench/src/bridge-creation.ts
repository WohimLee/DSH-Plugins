import { z } from 'zod';

export const launchToolName = 'session_bridge_create';
export const createdResultTextLimit = 65536;
export const bridgeId = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const bridgeResult = z.object({
  sessionId: bridgeId, named: z.boolean(), title: z.string().nullable(),
  workspaceAttached: z.boolean().nullable(), notice: z.string().nullable(),
  sidebarPlacementStored: z.boolean().nullable().optional(),
});
const handoffResult = z.object({
  handoff: z.object({ sessionId: bridgeId, messageId: bridgeId, accepted: z.literal(true) }),
});

/** Only a successful Bridge tool result can carry creation and handoff evidence. */
export function readBridgeCreation(message: { readonly isError?: boolean; readonly content: readonly unknown[] }) {
  if (message.isError || message.content.length !== 1) return undefined;
  const block = message.content[0];
  if (!block || typeof block !== 'object' || !('type' in block) || block.type !== 'text'
    || !('text' in block) || typeof block.text !== 'string' || block.text.length > createdResultTextLimit) return undefined;
  let value: unknown;
  try { value = JSON.parse(block.text); } catch { return undefined; }
  const result = bridgeResult.safeParse(value);
  if (!result.success) return undefined;
  // A malformed or rejected handoff does not invalidate the ordinary creation.
  const handoff = handoffResult.safeParse(value);
  const handoffId = handoff.success && handoff.data.handoff.sessionId === result.data.sessionId
    ? handoff.data.handoff.messageId : undefined;
  return { sessionId: result.data.sessionId, title: result.data.title, handoffId };
}
