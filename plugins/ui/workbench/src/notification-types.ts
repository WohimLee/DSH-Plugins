import type {} from '@deepseek-ai/dsh-session-projection/types';

/** Latest qualifying event positions, or -1 before a notification of that kind exists. */
export interface WorkbenchNotifications {
  /** Sequence of the completed turn's `turn/end` event. */
  readonly reply: number;
  /** Host timestamp of that reply, or -1. */
  readonly replyAt: number;
  /** Sequence of the latest completing `goal/change` event. */
  readonly goal: number;
  /** Host timestamp of that Goal completion, or -1. */
  readonly goalAt: number;
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    workbenchNotifications: WorkbenchNotifications;
  }
}
