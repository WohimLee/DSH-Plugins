import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Glyph } from '../workspace/Glyph.js';
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives';
import { useCompactHunkSyntax, compactSyntaxAt, type CompactHunkSyntax } from './compact-syntax.js';
import type { SessionId } from '../workspace/commands.js';
import { compactChangesStyles } from '../appearance/compact-changes.js';
import {
  automaticCompactScope, compactFailureMessage, compactScopeIdentity, compactFileWindow, compactLines, compactPairs, compactTotals, observeCompactChanges, refreshCompactChanges, readCompactViewed, writeCompactViewed,
  type CompactScope, type CompactBases, type CompactCommits, type CompactDiff, type CompactFile, type CompactForgeConnection, type CompactHunk, type CompactLine, type CompactSnapshot,
} from './compact-changes.js';

type Translate = PropsLocale<'workbench'>['t'];
export interface CompactChangesInjected {
  hooks: { compactForge: HostObservable<CompactForgeConnection | undefined>; nativeTabKinds: HostObservable<readonly string[]> };
  openNativeChanges: (sessionId: SessionId, path?: string) => void;
  openNativeReview: (sessionId: SessionId) => void;
}
export type CompactChangesProps = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'sessionId' | 'useTabInfo'>
  & PropsLocale<'workbench'> & InjectFace<CompactChangesInjected>;

function Counts({ files }: { files: Parameters<typeof compactTotals>[0] }) {
  const totals = compactTotals(files);
  return <span className="wb-compact-counts"><b>+{totals.added}</b> <em>−{totals.deleted}</em></span>;
}
function syntaxCode(line: CompactLine | undefined, syntax: CompactHunkSyntax, language?: string, side?: 'old' | 'next') {
  const spans = compactSyntaxAt(syntax, line, side);
  return <code data-wb-syntax="" data-language={language}>{spans?.map((span, index) => <span key={index} style={span.style}>{span.text}</span>) ?? line?.text ?? '\u00a0'}</code>;
}
function lineCells(line: CompactLine | undefined, syntax: CompactHunkSyntax, language?: string, side?: 'old' | 'next') {
  return <>
    {side ? <td className="wb-compact-number">{line?.[side]}</td> : <>
      <td className="wb-compact-number" data-old={line?.old} data-next={line?.next} title={`${line?.old ?? '—'} → ${line?.next ?? '—'}`}>{line?.next ?? line?.old}</td>
    </>}
    <td className="wb-compact-sign" aria-hidden="true">{line?.kind === 'added' ? '+' : line?.kind === 'deleted' ? '−' : ''}</td>
    <td className="wb-compact-code">{syntaxCode(line, syntax, language, side)}</td>
  </>;
}
function Hunk({ path, hunk, split, wrap, t }: { path: string; hunk: CompactHunk; split: boolean; wrap: boolean; t: Translate }) {
  const syntax = useCompactHunkSyntax(path, hunk);
  const language = languageForPath(path);
  const lines = useMemo(() => compactLines(hunk), [hunk]);
  const pairs = useMemo(() => split ? compactPairs(lines) : [], [lines, split]);
  return <>
    <span className="wb-compact-sr">@@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</span>
    <div className="wb-compact-diff" data-wrap={wrap} data-split={split} tabIndex={0} role="region" aria-label={t('compactChangesCode')}>
      <table role="presentation"><tbody>{split ? pairs.map((pair, index) => pair.note
        ? <tr key={index}><td colSpan={6} className="wb-compact-hunk">{pair.note}</td></tr>
        : <tr key={index}>
          <td className="wb-compact-number" data-line={pair.left?.kind}>{pair.left?.old}</td>
          <td className="wb-compact-sign" data-line={pair.left?.kind} aria-hidden="true">{pair.left?.kind === 'deleted' ? '−' : ''}</td>
          <td className="wb-compact-code" data-line={pair.left?.kind}>{syntaxCode(pair.left, syntax, language, 'old')}</td>
          <td className="wb-compact-number" data-line={pair.right?.kind}>{pair.right?.next}</td>
          <td className="wb-compact-sign" data-line={pair.right?.kind} aria-hidden="true">{pair.right?.kind === 'added' ? '+' : ''}</td>
          <td className="wb-compact-code" data-line={pair.right?.kind}>{syntaxCode(pair.right, syntax, language, 'next')}</td>
        </tr>) : lines.map((line, index) => line.kind === 'note'
          ? <tr key={index}><td colSpan={3} className="wb-compact-hunk">{line.text}</td></tr>
          : <tr key={index} data-line={line.kind}>{lineCells(line, syntax, language)}</tr>)}
      </tbody></table>
    </div>
  </>;
}

const FileDiff = memo(function FileDiff({ file, split, wrap, viewed, mark, openNative, nativeAvailable, register, t }: {
  file: CompactFile; split: boolean; wrap: boolean; viewed?: string; mark: (file: CompactFile, viewed: boolean) => void;
  openNative: (path: string) => void; nativeAvailable: boolean; register: (path: string, element: HTMLElement | null) => void; t: Translate;
}) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const changed = !!viewed && viewed !== file.digest;
  return <section className="wb-compact-file" data-compact-file={file.path} ref={element => register(file.path, element)}>
    <header>
      <button type="button" className="wb-compact-file-toggle" aria-expanded={expanded} aria-controls={bodyId}
        onClick={() => setExpanded(value => !value)} title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>
        <span className="wb-compact-status" data-status={file.status} aria-hidden="true">{file.status === 'modified' ? 'M↓' : file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'R'}</span>
        <svg className="wb-compact-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={expanded ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'} /></svg>
        <span className="wb-compact-path"><span className="wb-compact-directory">{file.path.slice(0, file.path.lastIndexOf('/') + 1)}</span>{file.path.slice(file.path.lastIndexOf('/') + 1)}{file.previousPath && <small>← {file.previousPath}</small>}</span>
      </button>
      <Counts files={[file]} />
      <label className="wb-compact-viewed" title={t('compactChangesViewedNote')}>
        <input type="checkbox" checked={viewed === file.digest} onChange={event => {
          mark(file, event.target.checked);
        }} /><Glyph icon="read" /><span className="wb-compact-sr">{t('compactChangesViewed')}</span>
      </label>
      <button type="button" className="wb-compact-file-native" disabled={!nativeAvailable} aria-label={t('compactChangesNative')} title={t('compactChangesNative')} onClick={() => openNative(file.path)}><Glyph icon="more" /></button>
    </header>
    {changed && <p className="wb-compact-note">{t('compactChangesViewedChanged')}</p>}
    <div id={bodyId} hidden={!expanded}>
      {file.binary || file.oversized || !file.hunks.length
        ? <p className="wb-compact-state">{t(file.binary ? 'compactChangesBinary' : file.oversized ? 'compactChangesOversized' : 'compactChangesMetadataOnly')}</p>
        : file.hunks.map((hunk, index) => {
          const previous = file.hunks[index - 1];
          const gap = Math.max(0, Math.min(hunk.oldStart - (previous ? previous.oldStart + previous.oldLines : 1),
            hunk.newStart - (previous ? previous.newStart + previous.newLines : 1)));
          return <div key={index}>{gap > 0 && <div className="wb-compact-gap">⋯ {t('compactChangesContextGap')} · {gap}</div>}
            <Hunk path={file.path} hunk={hunk} split={split} wrap={wrap} t={t} /></div>;
        })}
    </div>
  </section>;
});

interface ViewOptions { split: boolean; wrap: boolean; filter: string; selected: string }
const scopeLabels = { branch: 'compactChangesBranch', uncommitted: 'compactChangesUncommitted', unstaged: 'compactChangesUnstaged', staged: 'compactChangesStaged' } as const;
function Comparison({ connection, sessionId, scope, setScope, visible, checkoutKey, revision, t }: {
  connection?: CompactForgeConnection; sessionId: SessionId; scope: CompactScope; setScope: (scope: CompactScope) => void; visible: boolean; checkoutKey: string; revision: number; t: Translate;
}) {
  const [query, setQuery] = useState('');
  const [bases, setBases] = useState<CompactBases>();
  const [commits, setCommits] = useState<CompactCommits>();
  const [failed, setFailed] = useState(false);
  const base = scope.kind === 'branch' ? scope.base : null;
  useEffect(() => {
    setBases(undefined); setCommits(undefined); setFailed(false);
    if (!visible || !connection || scope.kind !== 'branch') return;
    const request = new AbortController();
    void connection.panel.diffBases(sessionId, null, query, request.signal).then(result => {
      if (!request.signal.aborted) { if (result.ok) setBases(result.value); else setFailed(true); }
    }, () => { if (!request.signal.aborted) setFailed(true); });
    void connection.panel.localCommits(sessionId, null, base, request.signal).then(result => {
      if (!request.signal.aborted) { if (result.ok) setCommits(result.value); else setFailed(true); }
    }, () => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [connection, sessionId, base, query, visible, scope.kind, checkoutKey, revision]);
  return <details className="wb-compact-comparison">
    <summary title={t('compactChangesComparison')}>{t(scopeLabels[scope.kind])} <span aria-hidden="true">⌄</span></summary>
    <div className="wb-compact-popover">
      <select aria-label={t('compactChangesScope')} value={scope.kind} onChange={event => setScope(event.target.value === 'branch'
        ? automaticCompactScope : { kind: event.target.value as 'uncommitted' | 'unstaged' | 'staged' })}>
        {Object.entries(scopeLabels).map(([kind, label]) => <option key={kind} value={kind}>{t(label)}</option>)}
      </select>
      {scope.kind === 'branch' && <>
        <input type="search" aria-label={t('compactChangesBaseSearch')} placeholder={t('compactChangesBaseSearch')} value={query} onChange={event => setQuery(event.target.value)} />
        <select aria-label={t('compactChangesBase')} value={scope.base ?? ''} onChange={event => setScope({ kind: 'branch', base: event.target.value || null, commits: null })}>
          <option value="">{t('compactChangesAutomatic')}{bases?.automatic ? ` · ${bases.automatic.name}` : ''}</option>
          {scope.base && ![...(bases?.local ?? []), ...(bases?.remote ?? [])].some(item => item.ref === scope.base) && <option value={scope.base}>{scope.base}</option>}
          {[...(bases?.remote ?? []), ...(bases?.local ?? [])].map(item => <option key={item.ref} value={item.ref}>{item.name}</option>)}
        </select>
        <select aria-label={t('compactChangesCommits')} value={scope.commits?.from ?? ''} onChange={event => setScope({ ...scope, commits: event.target.value ? { from: event.target.value, to: event.target.value } : null })}>
          <option value="">{t('compactChangesWholeScope')}</option>
          {scope.commits && !commits?.commits.some(commit => commit.sha === scope.commits?.from) && <option value={scope.commits.from}>{scope.commits.from.slice(0, 8)}</option>}
          {[...(commits?.commits ?? [])].reverse().map(commit => <option key={commit.sha} value={commit.sha}>{commit.sha.slice(0, 8)} {commit.title}</option>)}
        </select>
        {commits && !commits.commits.length && <p>{t('compactChangesNoCommits')}</p>}
      </>}
      {failed && <p role="status">{t('compactChangesOptionsFailed')}</p>}
    </div>
  </details>;
}

function Preview({ sessionId, root, branch, diff, scope, t, openNative, nativeAvailable, options, setOptions }: {
  sessionId: SessionId; root: string; branch: string | null; diff: CompactDiff; scope: CompactScope; t: Translate;
  openNative: (path?: string) => void;
  options: ViewOptions; setOptions: (next: ViewOptions) => void; nativeAvailable: boolean;
}) {
  const { split, wrap, filter } = options;
  const identity = compactScopeIdentity(sessionId, root, diff.base, scope);
  const [saved, setSaved] = useState<{ identity: string; marks: Record<string, string> }>({ identity, marks: {} });
  const [saveFailed, setSaveFailed] = useState(false);
  const marks = saved.identity === identity ? saved.marks : {};
  const files = diff.files.filter(file => `${file.path}\n${file.previousPath ?? ''}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  const windowed = compactFileWindow(files, options.selected);
  const sections = useRef(new Map<string, HTMLElement>());
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => { if (windowed.large && scroll.current) scroll.current.scrollTop = 0; }, [windowed.large, files[windowed.selected]?.path]);
  const register = (path: string, element: HTMLElement | null) => { if (element) sections.current.set(path, element); else sections.current.delete(path); };
  useEffect(() => {
    const load = () => { try { setSaved({ identity, marks: readCompactViewed(localStorage, identity) }); } catch { setSaved({ identity, marks: {} }); } };
    load(); window.addEventListener('storage', load);
    return () => window.removeEventListener('storage', load);
  }, [identity]);
  const mark = (file: CompactFile, viewed: boolean) => {
    const next = Object.fromEntries([...Object.entries(marks).filter(([path]) => path !== file.path), ...(viewed ? [[file.path, file.digest]] : [])]);
    let success = false;
    try { success = writeCompactViewed(localStorage, identity, diff.files, next); } catch { /* unavailable storage */ }
    setSaveFailed(!success); if (success) setSaved({ identity, marks: next });
  };
  const selectFile = (path: string) => {
    setOptions({ ...options, selected: path });
    if (!windowed.large) sections.current.get(path)?.scrollIntoView({ block: 'start' });
  };
  const comparison = scope.kind === 'branch' ? `${branch ?? 'HEAD'} → ${diff.base ?? '—'}${scope.commits ? ` · ${scope.commits.from.slice(0, 8)}` : ''}`
    : `${t(scopeLabels[scope.kind])} → ${scope.kind === 'unstaged' ? 'Index' : 'HEAD'}`;
  return <>
    {windowed.large && <div className="wb-compact-filebar">
      <button type="button" aria-label={t('compactChangesPreviousFile')} disabled={!files.length || windowed.selected === 0}
        onClick={() => selectFile(files[windowed.selected - 1].path)}>‹</button>
      <select aria-label={t('compactChangesAllFiles')} value={files[windowed.selected]?.path ?? ''} onChange={event => selectFile(event.target.value)}>
        {!files.length && <option value="">{t('compactChangesAllFiles')} (0)</option>}
        {files.map((file, index) => <option key={file.path} value={file.path}>{index + 1}/{files.length} · {file.path}</option>)}
      </select>
      <button type="button" aria-label={t('compactChangesNextFile')} disabled={!files.length || windowed.selected >= files.length - 1}
        onClick={() => selectFile(files[windowed.selected + 1].path)}>›</button>
      {windowed.large && <span title={t('compactChangesLargeDiff')}>1 / {files.length}</span>}
    </div>}
    {saveFailed && <p role="status" className="wb-compact-note">{t('compactChangesSaveFailed')}</p>}
    <div className="wb-compact-scroll" ref={scroll}>
      {!files.length && <div className="wb-compact-state"><p>{t(diff.files.length ? 'compactChangesNoMatch' : 'compactChangesEmptyComparison')}</p>
        <code title={`${root} · ${comparison}`}>{comparison}</code></div>}
      {windowed.files.map(file => <FileDiff key={file.path} file={file} split={split} wrap={wrap} viewed={marks[file.path]}
        mark={mark} openNative={openNative} nativeAvailable={nativeAvailable} register={register} t={t} />)}
      {diff.omitted > 0 && <p className="wb-compact-omitted">{t('compactChangesOmitted')}: {diff.omitted}</p>}
    </div>
  </>;
}

/** Summary-only plugin page. All comparisons stay inside this Session's checkout. */
export function CompactChangesTab({ sessionId, useTabInfo, useCompactForge, useNativeTabKinds, openNativeChanges, openNativeReview, t }: CompactChangesProps) {
  const { tab } = useTabInfo();
  const connection = useCompactForge(current => current);
  const nativeAvailable = useNativeTabKinds(kinds => kinds.includes('forge-changes'));
  const reviewAvailable = useNativeTabKinds(kinds => kinds.includes('forge-panel'));
  const [revision, setRevision] = useState(0);
  const pendingRefresh = useRef(false);
  const [scope, setScope] = useState<CompactScope>(automaticCompactScope);
  const scopeKey = JSON.stringify(scope);
  const [options, setOptions] = useState<ViewOptions>({ split: false, wrap: false, filter: '', selected: '' });
  const [filterOpen, setFilterOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ sessionId: SessionId; scopeKey: string; connection: CompactForgeConnection; snapshot: CompactSnapshot }>();
  const checkout = useRef<{ root: string; branch?: string | null; commit?: string | null }>(undefined);
  const refresh = () => { pendingRefresh.current = true; setRevision(value => value + 1); };
  useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions]);
  useEffect(() => {
    const reinspect = pendingRefresh.current; pendingRefresh.current = false;
    if (!connection || !tab.visible || tab.signal.aborted) return;
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort(); tab.signal.addEventListener('abort', cancel, { once: true });
    const publish = (snapshot: CompactSnapshot) => {
      if (lifetime.signal.aborted) return;
      if ((snapshot.state === 'loading' && snapshot.root) || snapshot.state === 'ready') {
        const root = snapshot.root!;
        const branch = snapshot.branch;
        const changedCheckout = checkout.current && (checkout.current.root !== root
          || (branch !== undefined && checkout.current.branch !== undefined && checkout.current.branch !== branch));
        checkout.current = { root, branch: branch !== undefined ? branch : checkout.current?.branch,
          commit: snapshot.commit !== undefined ? snapshot.commit : checkout.current?.commit };
        if (changedCheckout && JSON.stringify(scope) !== JSON.stringify(automaticCompactScope)) {
          setLoaded(undefined); setScope(automaticCompactScope); lifetime.abort(); return;
        }
      }
      setLoaded(previous => {
        if (snapshot.state === 'loading' && snapshot.root && previous?.sessionId === sessionId && previous.scopeKey === scopeKey
          && previous.connection === connection && previous.snapshot.state === 'ready' && previous.snapshot.root === snapshot.root) return previous;
        return { sessionId, scopeKey, connection, snapshot };
      });
    };
    const observe = reinspect ? refreshCompactChanges : observeCompactChanges;
    void observe(connection, sessionId, lifetime.signal, publish, scope).catch(() => publish({ state: 'failed' }));
    return () => { tab.signal.removeEventListener('abort', cancel); lifetime.abort(); };
  }, [sessionId, connection, scopeKey, revision, tab.visible, tab.signal]);
  const snapshot = loaded?.sessionId === sessionId && loaded.scopeKey === scopeKey && loaded.connection === connection ? loaded.snapshot : undefined;
  const ready = snapshot?.state === 'ready' ? snapshot : undefined;
  const failed = snapshot?.state === 'failed' ? snapshot : undefined;
  const statsFiles = ready?.diff.files ?? failed?.stats?.files;
  const statsBase = failed?.stats?.base;
  const state = connection ? snapshot?.state ?? 'loading' : 'unavailable';
  return <section data-wb-compact-changes aria-label={t('compactChangesTitle')}>
    <style>{compactChangesStyles}</style>
    <div className="wb-compact-top">
      <div className="wb-compact-toolbar">
        <span className="wb-compact-pill"><Glyph icon="fork" /><Comparison connection={connection} sessionId={sessionId} scope={scope} setScope={setScope} visible={tab.visible} checkoutKey={JSON.stringify(checkout.current)} revision={revision} t={t} />
          {statsFiles && <Counts files={statsFiles} />}</span>
        <span className="wb-compact-identity" title={statsBase ? `${failed?.root} · ${failed?.branch ?? 'HEAD'} → ${statsBase}` : ready ? `${ready.root} · ${ready.branch ?? 'HEAD'} → ${ready.diff.base ?? '—'}${scope.kind === 'branch' && scope.commits ? ` · ${scope.commits.from}` : ''}` : ''}>
          {statsBase ? `${failed?.branch ?? 'HEAD'} → ${statsBase}` : ready ? <>{ready.branch ?? 'HEAD'} → {ready.diff.base ?? (scope.kind === 'staged' ? 'HEAD' : scope.kind === 'unstaged' ? 'Index' : 'HEAD')}{scope.kind === 'branch' && scope.commits ? ` · ${scope.commits.from.slice(0, 8)}` : ''}</> : t('compactChangesBase')}</span>
        <span className="wb-compact-icon-group">
          <button type="button" aria-label={t('compactChangesFilter')} title={t('compactChangesFilter')} aria-expanded={filterOpen} aria-pressed={!!options.filter} onClick={() => { if (filterOpen) setOptions({ ...options, filter: '' }); setFilterOpen(value => !value); }}><Glyph icon="search" /></button>
          <button type="button" aria-label={t('compactChangesRefresh')} title={t('compactChangesRefresh')} disabled={!connection} onClick={refresh}><Glyph icon="run" /></button>
          <button type="button" aria-label={t('compactChangesWrap')} title={t('compactChangesWrap')} aria-pressed={options.wrap} onClick={() => setOptions({ ...options, wrap: !options.wrap })}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M3 5h14M3 9h11a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M3 13h3" /></svg></button>
          <button type="button" aria-label={t(options.split ? 'compactChangesSingle' : 'compactChangesSplit')} title={t(options.split ? 'compactChangesSingle' : 'compactChangesSplit')} aria-pressed={options.split} onClick={() => setOptions({ ...options, split: !options.split })}><Glyph icon="list" /></button>
          <details className="wb-compact-more"><summary aria-label={t('compactChangesMore')} title={t('compactChangesMore')}><Glyph icon="more" /></summary>
            <div className="wb-compact-popover">
              <strong title={ready?.root}>{ready?.root}</strong>
              <button type="button" disabled={!nativeAvailable} onClick={() => openNativeChanges(sessionId)}>{t('compactChangesNative')}</button>
              <button type="button" disabled={!reviewAvailable} onClick={() => openNativeReview(sessionId)}>{t('compactChangesReview')}</button>
              <p>{t('compactChangesReviewNote')}</p><p>{t('compactChangesViewedNote')}</p>
            </div>
          </details>
        </span>
      </div>
      {statsBase && <small className="wb-compact-recent-stats">{t('compactChangesRecentStats')}</small>}
      {filterOpen && <input className="wb-compact-search" type="search" aria-label={t('compactChangesFilter')} placeholder={t('compactChangesFilter')} value={options.filter} onChange={event => setOptions({ ...options, filter: event.target.value })} />}
    </div>
    {ready ? <Preview sessionId={sessionId} root={ready.root} branch={ready.branch} diff={ready.diff} scope={scope} t={t}
      options={options} setOptions={setOptions} nativeAvailable={nativeAvailable} openNative={path => openNativeChanges(sessionId, path)} />
      : <p className="wb-compact-state" role="status">{t(state === 'loading' ? 'compactChangesLoading' : state === 'failed' ? compactFailureMessage(failed?.code) : 'compactChangesUnavailable')}</p>}
  </section>;
}
