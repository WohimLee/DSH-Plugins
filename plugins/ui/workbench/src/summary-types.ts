import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types';

export interface WorkbenchDispatch {
  readonly turn: number;
  readonly sessionId: string;
  readonly messageId: string;
  readonly title: string | null;
}

/** Creation evidence only; target visibility and access remain independently checked. */
export interface WorkbenchCreatedChats {
  readonly ids: readonly string[];
  /** Accepted first-message handoffs, in dispatch order. Older records may only carry IDs. */
  readonly dispatches?: readonly WorkbenchDispatch[];
  /** Older evidence exceeded this projection's bounded retained list. */
  readonly truncated: boolean;
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Exact parent-session read only; never repeated in the global list summaries. */
    workbenchCreatedChats: SessionProjectionSummaryExcluded<WorkbenchCreatedChats>;
  }
}
