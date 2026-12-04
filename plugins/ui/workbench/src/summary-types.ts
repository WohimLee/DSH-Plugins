import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types';

/** Creation evidence only; target visibility and access remain independently checked. */
export interface WorkbenchCreatedChats {
  readonly ids: readonly string[];
  /** Older evidence exceeded this projection's bounded retained list. */
  readonly truncated: boolean;
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Exact parent-session read only; never repeated in the global list summaries. */
    workbenchCreatedChats: SessionProjectionSummaryExcluded<WorkbenchCreatedChats>;
  }
}
