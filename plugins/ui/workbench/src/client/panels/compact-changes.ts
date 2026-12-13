import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';

export const compactChangesKind = 'dsh-workbench:compact-changes';

// Browser-safe structural subset of the public Forge remote/types export.
// Forge remains optional; do not import its private client renderer or storage.
export interface CompactHunk {
  readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number;
  readonly lines: readonly string[];
}
export interface CompactFile {
  readonly path: string; readonly previousPath: string | null;
  readonly status: 'added' | 'deleted' | 'modified' | 'renamed';
  readonly binary: boolean; readonly oversized: boolean; readonly untracked: boolean;
  readonly additions: number; readonly deletions: number; readonly digest: string;
  readonly hunks: readonly CompactHunk[];
}
export interface CompactDiff { readonly base: string | null; readonly files: readonly CompactFile[]; readonly omitted: number }
export interface CompactStats {
  readonly base: string;
  readonly files: readonly Pick<CompactFile, 'additions' | 'deletions'>[];
}
export interface CompactPanelFrame {
  readonly checkout: { readonly state: 'ready'; readonly checkout: { readonly root: string; readonly branch: string | null; readonly commit?: string | null } }
    | { readonly state: 'pending' | 'none' | 'failed' };
  readonly local: CompactStats | null;
}
export type CompactScope =
  | { readonly kind: 'branch'; readonly base: string | null; readonly commits: { readonly from: string; readonly to: string } | null }
  | { readonly kind: 'uncommitted' | 'unstaged' | 'staged' };
export const automaticCompactScope: CompactScope = { kind: 'branch', base: null, commits: null };
export interface CompactBases {
  readonly automatic: { readonly name: string; readonly worktree: boolean } | null;
  readonly remote: readonly { readonly ref: string; readonly name: string }[];
  readonly local: readonly { readonly ref: string; readonly name: string }[];
}
export interface CompactCommits {
  readonly headSha: string;
  readonly commits: readonly { readonly sha: string; readonly parent: string | null; readonly title: string; readonly author: string | null; readonly authoredAt: string }[];
  readonly truncated: boolean;
}
export function compactScopeIdentity(sessionId: string, root: string, base: string | null, scope: CompactScope): string {
  return JSON.stringify([sessionId, root, base, scope]);
}
export function compactFileWindow(files: readonly CompactFile[], path?: string) {
  const large = files.length > 20 || files.reduce((sum, file) => sum + file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0), 0) > 4000;
  const selected = Math.max(0, files.findIndex(file => file.path === path));
  return { large, selected, files: large ? files.slice(selected, selected + 1) : files };
}
// Forge is optional, so its RemoteErrorMap augmentation is not a Workbench dependency.
// Preserve its wire error code without assuming that the installed host knows only today's codes.
type CompactRemoteResult<T> = Extract<RemoteResult<T>, { ok: true }> | { ok: false; error: { code: string } };

export interface CompactForgePanel {
  follow(sessionId: string, signal: AbortSignal): AsyncIterable<CompactPanelFrame> & { dispose(): void };
  localDiff(sessionId: string, scope: CompactScope, signal: AbortSignal): Promise<CompactRemoteResult<CompactDiff>>;
  diffBases(sessionId: string, head: string | null, query: string, signal: AbortSignal): Promise<RemoteResult<CompactBases>>;
  localCommits(sessionId: string, head: string | null, base: string | null, signal: AbortSignal): Promise<RemoteResult<CompactCommits>>;
  refresh(sessionId: string, signal: AbortSignal): Promise<CompactRemoteResult<void>>;
}
export interface CompactForgeConnection { readonly panel: CompactForgePanel }

/** Optional service lifecycle and reconnect identity, independent of the summary-only stream contract. */
export function compactForgeConnectionSource(ctx: Context): HostObservable<CompactForgeConnection | undefined> {
  let snapshot: CompactForgeConnection | undefined;
  const listeners = new Set<() => void>();
  const publish = (next?: CompactForgeConnection) => { snapshot = next; for (const listener of listeners) listener(); };
  ctx.inject(['remote.forgePanel'], scope => {
    const panel = scope.get('remote.forgePanel') as CompactForgePanel;
    scope.effect(() => {
      const stop = scope.on('connection/reset', () => publish({ panel }));
      publish({ panel });
      return () => { stop(); publish(); };
    });
  });
  return { getSnapshot: () => snapshot, subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; } };
}

export type CompactSnapshot =
  | { state: 'loading'; root?: string; branch?: string | null; commit?: string | null }
  | { state: 'unavailable' }
  | { state: 'failed'; code?: Extract<CompactRemoteResult<never>, { ok: false }>['error']['code']; root?: string; branch?: string | null; stats?: CompactStats }
  | { state: 'ready'; root: string; branch: string | null; commit?: string | null; diff: CompactDiff };

export function compactFailureMessage(code: string | undefined) {
  switch (code) {
    case 'forgePanel/diff-too-large': return 'compactChangesDiffTooLarge';
    case 'forgePanel/no-fork-point': return 'compactChangesNoForkPoint';
    case 'forgePanel/base-missing': return 'compactChangesBaseMissing';
    case 'forgePanel/commits-missing': return 'compactChangesCommitsMissing';
    case 'forgePanel/commits-not-linear': return 'compactChangesCommitsNotLinear';
    case 'forgePanel/filter-config-failed': return 'compactChangesFilterConfigFailed';
    case 'forgePanel/not-a-checkout': return 'compactChangesNotCheckout';
    case 'forgePanel/diff-failed': return 'compactChangesDiffFailed';
    default: return 'compactChangesFailed';
  }
}

/** Reinspect a followed panel before reading its latest baseline. Refresh is ineffective on an unfollowed Session. */
export async function refreshCompactChanges(connection: CompactForgeConnection, sessionId: string, signal: AbortSignal,
  publish: (snapshot: CompactSnapshot) => void, scope: CompactScope = automaticCompactScope): Promise<void> {
  if (signal.aborted) return;
  const held = connection.panel.follow(sessionId, signal);
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; held.dispose(); } };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    // Start the lazy remote stream and retain the panel through reinspection and the replacement follower's first frame.
    const initial = await held[Symbol.asyncIterator]().next();
    if (signal.aborted) return;
    if (initial.done) { publish({ state: 'unavailable' }); return; }
    const result = await connection.panel.refresh(sessionId, signal);
    if (signal.aborted) return;
    if (!result.ok) { publish({ state: 'failed', code: result.error.code }); return; }
    // A second follower receives the post-refresh baseline even if reinspection published no change.
    // Never read the first follower's cached branch and never drop the last follower between these operations.
    await observeCompactChanges(connection, sessionId, signal, snapshot => {
      dispose();
      publish(snapshot);
    }, scope);
  } catch {
    if (!signal.aborted) publish({ state: 'failed' });
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

/** Follow checkout changes and cancel obsolete reads immediately, including reads that ignore abort until settlement. */
export async function observeCompactChanges(connection: CompactForgeConnection, sessionId: string, signal: AbortSignal,
  publish: (snapshot: CompactSnapshot) => void, scope: CompactScope = automaticCompactScope): Promise<void> {
  if (signal.aborted) return;
  const stream = connection.panel.follow(sessionId, signal);
  let read: AbortController | undefined;
  let generation = 0;
  let shownRoot: string | undefined;
  let checkoutIdentity: string | undefined;
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; stream.dispose(); } read?.abort(); };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    for await (const frame of stream) {
      if (signal.aborted) break;
      const current = ++generation;
      read?.abort();
      read = undefined;
      if (frame.checkout.state !== 'ready') {
        shownRoot = undefined;
        publish({ state: frame.checkout.state === 'pending' ? 'loading' : frame.checkout.state === 'failed' ? 'failed' : 'unavailable' });
        continue;
      }
      const { root, branch, commit } = frame.checkout.checkout;
      const request = new AbortController();
      read = request;
      const identity = JSON.stringify([root, branch, commit]);
      if (shownRoot !== root || checkoutIdentity !== identity) publish({ state: 'loading', root, branch, ...(commit !== undefined ? { commit } : {}) });
      checkoutIdentity = identity;
      if (signal.aborted) break;
      const accept = () => !signal.aborted && !request.signal.aborted && current === generation;
      const stats = scope.kind === 'branch' && scope.base === null && scope.commits === null ? frame.local : null;
      const failure = { state: 'failed' as const, root, branch };
      // Do not await here: a directory/session change must invalidate an in-flight Git read immediately.
      void connection.panel.localDiff(sessionId, scope, request.signal).then(result => {
        if (accept()) {
          shownRoot = result.ok ? root : undefined;
          publish(result.ok ? { state: 'ready', root, branch, ...(commit !== undefined ? { commit } : {}), diff: result.value } : { ...failure, code: result.error.code, ...(result.error.code === 'forgePanel/diff-too-large' && stats ? { stats } : {}) });
        }
      }, () => { if (accept()) publish(failure); });
    }
    if (!signal.aborted) { ++generation; publish({ state: 'unavailable' }); }
  } finally {
    ++generation;
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

export interface CompactLine { kind: 'context' | 'added' | 'deleted' | 'note'; text: string; old?: number; next?: number }
export function compactLines(hunk: CompactHunk): CompactLine[] {
  let old = hunk.oldStart, next = hunk.newStart;
  return hunk.lines.map(line => {
    const text = line.slice(1);
    if (line.startsWith('+')) return { kind: 'added', text, next: next++ };
    if (line.startsWith('-')) return { kind: 'deleted', text, old: old++ };
    if (line.startsWith(' ')) return { kind: 'context', text, old: old++, next: next++ };
    return { kind: 'note', text: line };
  });
}
export interface CompactPair { left?: CompactLine; right?: CompactLine; note?: string }
export function compactPairs(lines: readonly CompactLine[]): CompactPair[] {
  const rows: CompactPair[] = [];
  let left: CompactLine[] = [], right: CompactLine[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(left.length, right.length); index++) rows.push({ left: left[index], right: right[index] });
    left = []; right = [];
  };
  for (const line of lines) {
    if (line.kind === 'deleted') { if (right.length) flush(); left.push(line); }
    else if (line.kind === 'added') right.push(line);
    else { flush(); rows.push(line.kind === 'note' ? { note: line.text } : { left: line, right: line }); }
  }
  flush();
  return rows;
}

export function compactTotals(files: readonly Pick<CompactFile, 'additions' | 'deletions'>[]) {
  return files.reduce((sum, file) => ({ added: sum.added + file.additions, deleted: sum.deleted + file.deletions }), { added: 0, deleted: 0 });
}

// Deliberately plugin-owned and explicitly labelled local marks: never write native Forge's private storage.
const viewedKey = 'dsh-workbench.compact-viewed.v1';
interface SavedMarks { identity: string; files: Record<string, string> }
export function readCompactViewed(storage: Pick<Storage, 'getItem'>, identity: string): Record<string, string> {
  try {
    const data: unknown = JSON.parse(storage.getItem(viewedKey) ?? '[]');
    if (!Array.isArray(data)) return {};
    const saved = data.find((item: SavedMarks) => item?.identity === identity)?.files;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch { return {}; }
}
export function writeCompactViewed(storage: Pick<Storage, 'getItem' | 'setItem'>, identity: string, files: readonly CompactFile[], marks: Record<string, string>): boolean {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(viewedKey) ?? '[]');
    const previous = Array.isArray(parsed) ? parsed.filter(item => item && typeof item.identity === 'string' && item.identity !== identity) : [];
    const retained = Object.fromEntries(files.filter(file => Object.hasOwn(marks, file.path)).slice(0, 300).map(file => [file.path, marks[file.path]]));
    storage.setItem(viewedKey, JSON.stringify([{ identity, files: retained }, ...previous].slice(0, 30)));
    return true;
  } catch { return false; }
}
