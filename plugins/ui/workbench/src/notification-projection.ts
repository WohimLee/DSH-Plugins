import type {} from '@deepseek-ai/dsh-goal';
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { z } from 'zod';
import type { WorkbenchNotifications } from './notification-types.js';

const cursorSchema = z.number().int().min(-1);
const notificationSchema: z.ZodType<WorkbenchNotifications> = z.strictObject({
  reply: cursorSchema,
  replyAt: cursorSchema,
  goal: cursorSchema,
  goalAt: cursorSchema,
});
const stateSchema = z.strictObject({
  notifications: notificationSchema,
  open: z.strictObject({
    turn: z.number().int().nonnegative(),
    step: z.number().int().nonnegative().nullable(),
    hasAnswer: z.boolean(),
  }).nullable(),
});

export const notificationProjection = {
  key: 'workbenchNotifications',
  stateVersion: 2,
  stateSchema,
  init: () => ({ notifications: { reply: -1, replyAt: -1, goal: -1, goalAt: -1 }, open: null }),
  apply(state, event) {
    const { open, notifications } = state;
    switch (event.type) {
      case 'turn/start':
        return { notifications, open: { turn: event.data.turn, step: null, hasAnswer: false } };
      case 'step/start':
        if (open === null || open.turn !== event.data.turn) return state;
        return { notifications, open: { turn: open.turn, step: event.data.step, hasAnswer: false } };
      case 'assistant/message': {
        if (open === null || open.turn !== event.data.turn || open.step !== event.data.step
          || event.surfaceOp !== 'append') return state;
        // Native Chat's final answer belongs to the last step and has no tool calls.
        // The durable image block carries a reference; no attachment read is needed.
        const { content } = event.data.message;
        const hasAnswer = !event.data.interrupted && !content.some(block => block.type === 'tool-call')
          && content.some(block => (block.type === 'text' && block.text.trim() !== '')
            || (block.type === 'image' && !!block.attachment?.attachmentId));
        return hasAnswer === open.hasAnswer ? state : { notifications, open: { ...open, hasAnswer } };
      }
      case 'turn/end':
        if (open === null || open.turn !== event.data.turn) return state;
        return {
          notifications: event.data.reason.kind === 'completed' && open.hasAnswer && event.seq > notifications.reply
            ? { ...notifications, reply: event.seq, replyAt: event.time } : notifications,
          open: null,
        };
      case 'goal/change':
        if (event.data.kind !== 'goal/change' || event.data.version !== 1 || event.data.operation !== 'complete'
          || event.data.goal?.phase !== 'complete' || event.seq <= notifications.goal) return state;
        return { notifications: { ...notifications, goal: event.seq, goalAt: event.time }, open };
      default:
        return state;
    }
  },
  wire: { viewSchema: notificationSchema, view: state => state.notifications },
} satisfies ProjectionDefinition<'workbenchNotifications', z.infer<typeof stateSchema>>;
