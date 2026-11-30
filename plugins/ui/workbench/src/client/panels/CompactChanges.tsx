import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '../workspace/commands.js';
import { compactChangesStyles } from '../appearance/compact-changes.js';
import {
  compactLines, compactPairs, compactTotals, observeCompactChanges, refreshCompactChanges, readCompactViewed, writeCompactViewed,
  type CompactDiff, type CompactFile, type CompactForgeConnection, type CompactHunk, type CompactLine, type CompactSnapshot,
} from './compact-changes.js';

type Translate = PropsLocale<'workbench'>['t'];
export interface CompactChangesInjected {
  hooks: { compactForge: HostObservable<CompactForgeConnection | undefined>; nativeTabKinds: HostObservable<readonly string[]> };
  openNativeChanges: (sessionId: SessionId, path?: string) => void;
  openNativeReview: (sessionId: SessionId) => void;
}
export type CompactChangesProps = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'sessionId' | 'useTabInfo'>
  & PropsLocale<'workbench'> & InjectFace<CompactChangesInjected>;

function Counts({ files }: { files: readonly CompactFile[] }) {
  const totals = compactTotals(files);
  return <span className="wb-compact-counts"><b>+{totals.added}</b> <em>−{totals.deleted}</em></span>;
}
function lineCells(line: CompactLine | undefined, side?: 'old' | 'next') {
  return <>
    {side ? <td className="wb-compact-number">{line?.[side]}</td> : <>
      <td className="wb-compact-number">{line?.old}</td><td className="wb-compact-number">{line?.next}</td>
    </>}
    <td className="wb-compact-sign" aria-hidden="true">{line?.kind === 'added' ? '+' : line?.kind === 'deleted' ? '−' : ''}</td>
    <td className="wb-compact-code"><code>{line?.text || '\u00a0'}</code></td>
  </>;
}
function Hunk({ hunk, split, wrap, t }: { hunk: CompactHunk; split: boolean; wrap: boolean; t: Translate }) {
  const lines = useMemo(() => compactLines(hunk), [hunk]);
  const pairs = useMemo(() => split ? compactPairs(lines) : [], [lines, split]);
  return <>
    <div className="wb-compact-hunk">@@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</div>
    <div className="wb-compact-diff" data-wrap={wrap} data-split={split} tabIndex={0} role="region" aria-label={t('compactChangesCode')}>
      <table role="presentation"><tbody>{split ? pairs.map((pair, index) => pair.note
        ? <tr key={index}><td colSpan={6} className="wb-compact-hunk">{pair.note}</td></tr>
        : <tr key={index}>
          <td className="wb-compact-number" data-line={pair.left?.kind}>{pair.left?.old}</td>
          <td className="wb-compact-sign" data-line={pair.left?.kind} aria-hidden="true">{pair.left?.kind === 'deleted' ? '−' : ''}</td>
          <td className="wb-compact-code" data-line={pair.left?.kind}><code>{pair.left?.text || '\u00a0'}</code></td>
          <td className="wb-compact-number" data-line={pair.right?.kind}>{pair.right?.next}</td>
          <td className="wb-compact-sign" data-line={pair.right?.kind} aria-hidden="true">{pair.right?.kind === 'added' ? '+' : ''}</td>
          <td className="wb-compact-code" data-line={pair.right?.kind}><code>{pair.right?.text || '\u00a0'}</code></td>
        </tr>) : lines.map((line, index) => line.kind === 'note'
          ? <tr key={index}><td colSpan={4} className="wb-compact-hunk">{line.text}</td></tr>
          : <tr key={index} data-line={line.kind}>{lineCells(line)}</tr>)}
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
        <span aria-hidden="true">{expanded ? '⌄' : '›'} </span>{file.path}
        {file.previousPath && <small>← {file.previousPath}</small>}
      </button>
      <Counts files={[file]} />
      <label className="wb-compact-viewed" title={t('compactChangesViewedNote')}>
        <input type="checkbox" checked={viewed === file.digest} onChange={event => {
          mark(file, event.target.checked);
        }} />{t('compactChangesViewed')}
      </label>
    </header>
    {changed && <p className="wb-compact-note">{t('compactChangesViewedChanged')}</p>}
    <div id={bodyId} hidden={!expanded}>
      {file.binary || file.oversized || !file.hunks.length
        ? <p className="wb-compact-state">{t(file.binary ? 'compactChangesBinary' : file.oversized ? 'compactChangesOversized' : 'compactChangesMetadataOnly')}</p>
        : file.hunks.map((hunk, index) => <Hunk key={index} hunk={hunk} split={split} wrap={wrap} t={t} />)}
      <div className="wb-compact-file-actions"><button type="button" disabled={!nativeAvailable} onClick={() => openNative(file.path)}>{t('compactChangesNative')}</button></div>
    </div>
  </section>;
});

interface ViewOptions { split: boolean; wrap: boolean; filter: string }
function Preview({ sessionId, root, branch, diff, t, openNative, openReview, nativeAvailable, reviewAvailable, refresh, options, setOptions }: {
  sessionId: SessionId; root: string; branch: string | null; diff: CompactDiff; t: Translate;
  openNative: (path?: string) => void; openReview: () => void; refresh: () => void;
  options: ViewOptions; setOptions: (next: ViewOptions) => void; nativeAvailable: boolean; reviewAvailable: boolean;
}) {
  const { split, wrap, filter } = options;
  const setSplit = (split: boolean) => setOptions({ ...options, split });
  const setWrap = (wrap: boolean) => setOptions({ ...options, wrap });
  const setFilter = (filter: string) => setOptions({ ...options, filter });
  const identity = JSON.stringify([sessionId, root, diff.base]);
  const [saved, setSaved] = useState<{ identity: string; marks: Record<string, string> }>(() => {
    let marks = {};
    try { marks = readCompactViewed(localStorage, identity); } catch { /* unavailable browser storage */ }
    return { identity, marks };
  });
  const [saveFailed, setSaveFailed] = useState(false);
  const marks = saved.identity === identity ? saved.marks : {};
  const files = diff.files.filter(file => `${file.path}\n${file.previousPath ?? ''}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  const sections = useRef(new Map<string, HTMLElement>());
  const register = (path: string, element: HTMLElement | null) => { if (element) sections.current.set(path, element); else sections.current.delete(path); };
  useEffect(() => {
    const load = () => {
      try { setSaved({ identity, marks: readCompactViewed(localStorage, identity) }); } catch { setSaved({ identity, marks: {} }); }
    };
    load();
    window.addEventListener('storage', load);
    return () => window.removeEventListener('storage', load);
  }, [identity]);
  const mark = (file: CompactFile, viewed: boolean) => {
    const next = Object.fromEntries([
      ...Object.entries(marks).filter(([path]) => path !== file.path),
      ...(viewed ? [[file.path, file.digest]] : []),
    ]);
    let success = false;
    try { success = writeCompactViewed(localStorage, identity, diff.files, next); } catch { /* storage unavailable */ }
    setSaveFailed(!success);
    if (success) setSaved({ identity, marks: next });
  };
  const filterId = useId();
  return <>
    <div className="wb-compact-top">
      <div className="wb-compact-repo"><strong title={root}>{root.split(/[\\/]/).filter(Boolean).at(-1) || root}</strong>
        <span>{diff.files.length}</span><Counts files={diff.files} /></div>
      <div className="wb-compact-base"><span>{t('compactChangesBase')}</span><code title={diff.base ?? ''}>{diff.base ?? '—'}</code>
        {branch && <><span>←</span><code title={branch}>{branch}</code></>}</div>
      <div className="wb-compact-tools">
        <span><button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>{t('compactChangesSingle')}</button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>{t('compactChangesSplit')}</button></span>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{t('compactChangesWrap')}</button>
        <button type="button" onClick={refresh}>{t('compactChangesRefresh')}</button>
        <button type="button" disabled={!nativeAvailable} onClick={() => openNative()}>{t('compactChangesNative')}</button>
        <button type="button" disabled={!reviewAvailable} onClick={openReview}>{t('compactChangesReview')}</button>
      </div>
      <div className="wb-compact-filter"><input id={filterId} type="search" value={filter} onChange={event => setFilter(event.target.value)}
        aria-label={t('compactChangesFilter')} placeholder={t('compactChangesFilter')} />
        <select aria-label={t('compactChangesAllFiles')} value="" onChange={event => {
          sections.current.get(event.target.value)?.scrollIntoView({ block: 'start' });
        }}><option value="">{t('compactChangesAllFiles')} ({files.length})</option>
          {files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}</select>
      </div>
      <p className="wb-compact-note">{t('compactChangesReviewNote')}</p>
      <p className="wb-compact-note">{t('compactChangesViewedNote')}</p>
      {saveFailed && <p role="status" className="wb-compact-note">{t('compactChangesSaveFailed')}</p>}
    </div>
    <div className="wb-compact-scroll">
      {!files.length && <p className="wb-compact-state">{t(diff.files.length ? 'compactChangesNoMatch' : 'compactChangesEmpty')}</p>}
      {files.map(file => <FileDiff key={file.path} file={file} split={split} wrap={wrap} viewed={marks[file.path]}
        mark={mark} openNative={openNative} nativeAvailable={nativeAvailable} register={register} t={t} />)}
      {diff.omitted > 0 && <p className="wb-compact-omitted">{t('compactChangesOmitted')}: {diff.omitted}</p>}
    </div>
  </>;
}

/** Summary-only plugin page. Native Forge's resource viewer and review state are not replaced. */
export function CompactChangesTab({ sessionId, useTabInfo, useCompactForge, useNativeTabKinds, openNativeChanges, openNativeReview, t }: CompactChangesProps) {
  const { tab } = useTabInfo();
  const connection = useCompactForge(current => current);
  const nativeAvailable = useNativeTabKinds(kinds => kinds.includes('forge-changes'));
  const reviewAvailable = useNativeTabKinds(kinds => kinds.includes('forge-panel'));
  const [revision, setRevision] = useState(0);
  const pendingRefresh = useRef(false);
  const [options, setOptions] = useState<ViewOptions>({ split: false, wrap: false, filter: '' });
  const [loaded, setLoaded] = useState<{ sessionId: SessionId; connection: CompactForgeConnection; snapshot: CompactSnapshot }>();
  const refresh = () => { pendingRefresh.current = true; setRevision(value => value + 1); };
  useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions]);
  useEffect(() => {
    const reinspect = pendingRefresh.current;
    pendingRefresh.current = false;
    if (!connection || !tab.visible || tab.signal.aborted) return;
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    tab.signal.addEventListener('abort', cancel, { once: true });
    const publish = (snapshot: CompactSnapshot) => {
      if (!lifetime.signal.aborted) setLoaded(previous => {
        // Reopening this tab or refreshing the same checkout must not reset view options or viewed UI.
        // A pending/other checkout frame has no matching root and therefore still clears stale data immediately.
        if (snapshot.state === 'loading' && snapshot.root && previous?.sessionId === sessionId
          && previous.connection === connection && previous.snapshot.state === 'ready' && previous.snapshot.root === snapshot.root) return previous;
        return { sessionId, connection, snapshot };
      });
    };
    const observe = reinspect ? refreshCompactChanges : observeCompactChanges;
    void observe(connection, sessionId, lifetime.signal, publish).catch(() => publish({ state: 'failed' }));
    return () => { tab.signal.removeEventListener('abort', cancel); lifetime.abort(); };
  }, [sessionId, connection, revision, tab.visible, tab.signal]);
  const snapshot = loaded?.sessionId === sessionId && loaded.connection === connection ? loaded.snapshot : undefined;
  const state = connection ? snapshot?.state ?? 'loading' : 'unavailable';
  return <section data-wb-compact-changes aria-label={t('compactChangesTitle')}>
    <style>{compactChangesStyles}</style>
    {snapshot?.state === 'ready' ? <Preview sessionId={sessionId} root={snapshot.root} branch={snapshot.branch} diff={snapshot.diff} t={t}
      options={options} setOptions={setOptions} nativeAvailable={nativeAvailable} reviewAvailable={reviewAvailable} openNative={path => openNativeChanges(sessionId, path)} openReview={() => openNativeReview(sessionId)} refresh={refresh} />
      : <><div className="wb-compact-top"><div className="wb-compact-tools">
        <button type="button" onClick={refresh} disabled={!connection}>{t('compactChangesRefresh')}</button>
        <button type="button" disabled={!nativeAvailable} onClick={() => openNativeChanges(sessionId)}>{t('compactChangesNative')}</button>
        <button type="button" disabled={!reviewAvailable} onClick={() => openNativeReview(sessionId)}>{t('compactChangesReview')}</button>
      </div></div><p className="wb-compact-state" role="status">{t(state === 'loading' ? 'compactChangesLoading' : state === 'failed' ? 'compactChangesFailed' : 'compactChangesUnavailable')}</p></>}
  </section>;
}
