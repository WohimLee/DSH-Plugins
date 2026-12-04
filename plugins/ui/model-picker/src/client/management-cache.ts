import type { CodexApi, CodexDesktop, ProviderUsage } from '../remote.js';
import type { ProviderGroup } from './model.js';

export type Snapshot = {
  groups: ProviderGroup[];
  failures: readonly { id: string; name: string; message: string }[];
  codex: boolean | null;
  codexDesktop: CodexDesktop | null;
  codexApi: CodexApi | null;
  deepseekSignedIn: boolean;
  deepseekApi: CodexApi | null;
  catalogError: boolean;
};
export const empty: Snapshot = {
  groups: [], failures: [], codex: null, codexDesktop: null, codexApi: null,
  deepseekSignedIn: false, deepseekApi: null, catalogError: false,
};
export type ManagementCache = {
  snapshot: Snapshot;
  usage: Map<string, ProviderUsage>;
  preferred: Map<string, string>;
  usageRevision: number;
  activeViews: number;
  invalidateUsage(): void;
  clear(): void;
};

/** Non-credential display state owned by a single plugin/Host binding. */
export function createManagementCache(): ManagementCache {
  return {
    snapshot: empty, usage: new Map(), preferred: new Map(), usageRevision: 0, activeViews: 0,
    invalidateUsage() {
      this.usageRevision++;
      // Off-page changes may include an unbind/replacement. Do not rehydrate
      // account DTOs whose membership was not observed by a mounted view.
      if (!this.activeViews) { this.snapshot = empty; this.usage.clear(); this.preferred.clear(); }
    },
    clear() { this.snapshot = empty; this.usage.clear(); this.preferred.clear(); this.usageRevision++; },
  };
}
