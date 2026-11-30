import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { changesKind, observeLocalChanges, type ForgeConnection, type LocalChanges } from './changes.js';
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';

import { AgentIcon, useAgentCatalog, type Refresh } from './Subagents.js';
import type { ScheduledTask, ScheduledTasks } from '../navigation/scheduled-source.js';
import { scheduleFrequency, summaryScheduledTasks, taskNextRunAt } from './scheduled.js';
import type { SessionId } from '../workspace/commands.js';
import type { TreeStore } from '../workspace/store.js';
import { sessionGroups } from '../workspace/tree.js';
import { Glyph } from '../workspace/Glyph.js';
import { summaryDockMinWidth, type SummaryUi } from './summary-state.js';

type HeaderProps = PropsRuntime<'conversation.session.header.utilities'> & PropsLocale<'workbench'> & InjectFace<{
  openChanges: (id: SessionId) => void;
  openScheduledTask: (sessionId: SessionId, id: ScheduledTask['id']) => void;
  refresh: Refresh; openAgent: (id: SessionId) => void; openChat: (id: SessionId) => void; reveal: (path: string) => Promise<void>;
  summaryUi: SummaryUi;
  hooks: {
    tree: TreeStore; nativeShare: HostObservable<boolean>; nativeScheduleDetail: HostObservable<boolean>;
    summary: SummaryUi['source'];
    tabKinds: HostObservable<readonly string[]>; scheduledTasks: HostObservable<ScheduledTasks>;
    forgeConnection: HostObservable<ForgeConnection | undefined>;
  };
}>;

function SummaryGroup({ kind, label, count, children, defaultOpen, sessionId, summaryUi }: {
  kind: string; label: string; count?: number; children: ReactNode; defaultOpen?: boolean;
  sessionId: SessionId; summaryUi: SummaryUi;
}) {
  const [expanded, setExpanded] = useState(() => summaryUi.readGroup(sessionId, kind) ?? defaultOpen ?? false);
  const itemsId = useId();
  return <div className="wb-summary-group" data-summary-group={kind}>
    <button type="button" className="wb-control wb-summary-heading" title={label}
      aria-expanded={expanded} aria-controls={itemsId} onClick={() => {
        summaryUi.writeGroup(sessionId, kind, !expanded);
        setExpanded(!expanded);
      }}>
      <span>{label}</span>{count !== undefined && <small>· {count}</small>}
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="m6 3 5 5-5 5" />
      </svg>
    </button>
    <div id={itemsId} className="wb-summary-items" hidden={!expanded}>{children}</div>
  </div>;
}

function directoryName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function useLocalChanges({ sessionId, useTabKinds, useForgeConnection }: HeaderProps) {
  const provided = useTabKinds(kinds => kinds.includes(changesKind));
  const connection = useForgeConnection(value => value);
  const [snapshot, setSnapshot] = useState<{ connection: ForgeConnection; changes: LocalChanges }>();
  useEffect(() => {
    setSnapshot(undefined);
    if (!provided || !connection) return;
    const request = new AbortController();
    const clear = () => { if (!request.signal.aborted) setSnapshot(undefined); };
    void observeLocalChanges(connection, sessionId, request.signal, changes => {
      if (!request.signal.aborted) setSnapshot(changes && { connection, changes });
    }).then(clear, clear);
    return () => request.abort();
  }, [connection, provided, sessionId]);

  return provided && snapshot && snapshot.connection === connection ? snapshot.changes : undefined;
}

function SummaryContents(props: HeaderProps) {
  const { sessionId, useSessions, useSessionStatus, useWorkspaces, useTree, useScheduledTasks, useNativeScheduleDetail,
    openScheduledTask, openChanges, openAgent, openChat, reveal, refresh, summaryUi, t } = props;
  const groupState = { sessionId, summaryUi };
  const state = useSessions(value => value);
  const statuses = useSessionStatus(value => value);
  const { rows, failed } = useAgentCatalog(state, sessionId, statuses, refresh);
  const tree = useTree(value => value);
  const workspaces = useWorkspaces(value => value.items);
  const projects = workspaces.filter(project => project.workspaceId !== tree.ungroupedWorkspaceId);
  const session = state.byId[sessionId];
  const groups = sessionGroups(tree, projects.map(item => ({ id: item.workspaceId, sessionIds: item.sessionIds })),
    session ? [session] : [], new Set());
  const project = projects.find(item => groups.has(item.workspaceId));
  const savedFolders = project && tree.sourceFolders?.[project.workspaceId];
  const folders = project ? [...new Set([project.path, ...(savedFolders ?? [])])].filter(Boolean) : [];
  const chats = state.ids.map(id => state.byId[id]).filter(chat => chat.parentId === sessionId && chat.origin !== 'subagent' && !chat.blank);
  const tasks = useScheduledTasks(value => value);
  const scheduled = summaryScheduledTasks(tasks, sessionId);
  const canOpenTask = useNativeScheduleDetail(value => value);
  const taskTime = new Intl.DateTimeFormat(t('summaryTimeLocale'), { dateStyle: 'medium', timeStyle: 'short' });
  const changes = useLocalChanges(props);
  const changesHeading = useId();
  const changesDescription = useId();
  const [openFailed, setOpenFailed] = useState(false);

  const run = (action: () => void | Promise<void>) => {
    setOpenFailed(false);
    try { void Promise.resolve(action()).catch(() => setOpenFailed(true)); }
    catch { setOpenFailed(true); }
  };
  const retryAgents = failed.length > 0 && <button type="button" className="wb-control" onClick={() => {
    for (const id of failed) void refresh(id).catch(() => {});
  }}>{t('retryCatalog')}</button>;
  return <>
    {scheduled.length > 0 && <SummaryGroup {...groupState} kind="scheduled" label={t('scheduled')} count={scheduled.length} defaultOpen>
      {scheduled.map(task => {
        const active = task.status === 'active';
        const status = t(active ? 'summaryScheduledActive' : 'summaryScheduledPaused');
        const frequency = t(scheduleFrequency(task));
        const next = active ? taskNextRunAt(task) : undefined;
        const nextAt = next === undefined ? NaN : Date.parse(next);
        const stamp = Number.isFinite(nextAt) ? `${t('summaryNextRun')} ${taskTime.format(nextAt)}` : undefined;
        const timing = stamp ? `${frequency} · ${stamp}` : frequency;
        const content = <>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" />
          </svg>
          <span className="wb-summary-task-label"><span title={task.title}>{task.title}</span>
            <small title={timing}>{frequency}{stamp && next && <> · <time data-summary-task-timing dateTime={next}>{stamp}</time></>}</small>
          </span><small>{status}</small>
        </>;
        const row = { 'data-summary-task-id': task.id, 'data-summary-task-status': task.status, title: task.title };
        return canOpenTask ? <button key={task.id} type="button" className="wb-control wb-summary-row" {...row}
          onClick={() => run(() => openScheduledTask(sessionId, task.id))}>{content}</button>
          : <div key={task.id} className="wb-summary-row" {...row}>{content}</div>;
      })}
    </SummaryGroup>}
    {changes && <section data-summary-group="changes" aria-labelledby={changesHeading}>
      <h3 id={changesHeading} className="wb-summary-heading">{t('changes')}</h3>
      <div className="wb-summary-items">
        <button type="button" className="wb-control wb-summary-row wb-summary-changes" data-summary-checkout-root={changes.root}
          aria-label={directoryName(changes.root)} aria-describedby={changesDescription}
          title={`${t('localChangesScope')} · ${changes.root}`} onClick={() => run(() => openChanges(sessionId))}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <rect x="4" y="3" width="16" height="18" rx="3" /><path d="M8 9h8m-4-4v8m-4 4h8" />
          </svg>
          <span data-summary-checkout-label>{directoryName(changes.root)}</span>
          {changes.counts && <span className="wb-summary-value"><b>+{changes.counts.added}</b> <em>−{changes.counts.deleted}</em></span>}
          <span id={changesDescription} hidden>{changes.root}{changes.counts ? ` · +${changes.counts.added} −${changes.counts.deleted}` : ''}</span>
        </button>
      </div>
    </section>}
    {chats.length > 0 && <SummaryGroup {...groupState} kind="chats" label={t('createdChats')} count={chats.length}>
      {chats.map(chat => <button type="button" className="wb-control wb-summary-row" key={chat.id}
        title={chat.displayTitle} onClick={() => run(() => openChat(chat.id))}>
        <Glyph icon="new" /><span>{chat.displayTitle}</span>
      </button>)}
    </SummaryGroup>}
    {rows.length > 0 && <SummaryGroup {...groupState} kind="agents" label={t('agents')} count={rows.length}>
      {rows.map(row => <button type="button" className="wb-control wb-summary-row" key={row.id}
        title={row.title} disabled={row.mode === 'external'} onClick={() => run(() => openAgent(row.id))}>
        <AgentIcon id={row.id} /><span>{row.title}</span>
        <small>{row.mode === 'external' ? t('unavailableRecord') : t(row.group)}</small>
      </button>)}
      {retryAgents}
    </SummaryGroup>}
    {!rows.length && retryAgents}
    {folders.length > 0 && <SummaryGroup {...groupState} kind="project-folders" label={t('summaryProjectFolders')} count={folders.length} defaultOpen>
      {folders.map(path => <button type="button" className="wb-control wb-summary-row" aria-label={path}
        title={path} key={path} onClick={() => run(() => reveal(path))}>
        <Glyph icon="project" /><span>{directoryName(path)}</span>
      </button>)}
    </SummaryGroup>}
    {!scheduled.length && !changes && !chats.length && !rows.length && !failed.length && !folders.length
      && <p className="wb-summary-empty">{t('noItems')}</p>}
    {openFailed && <span role="status">{t('openFailed')}</span>}
  </>;
}

function useSummaryLayout(frames: ReturnType<SummaryUi['source']['getSnapshot']>['frames'], trigger: { readonly current: HTMLButtonElement | null }) {
  const [layout, setLayout] = useState<{ frame: HTMLDivElement; wide: boolean }>();
  useLayoutEffect(() => {
    // The same shell survives settling → active; resolve it without filtering by a momentary phase.
    const shell = trigger.current?.closest('[data-phase]');
    const frame = shell && [...frames].find(candidate => candidate.closest('[data-phase]') === shell);
    const body = frame?.closest<HTMLElement>('[data-conversation-content]');
    if (!frame || !body) { setLayout(undefined); return; }
    const measure = (width: number) => {
      const wide = width >= summaryDockMinWidth;
      setLayout(value => value?.frame === frame && value.wide === wide ? value : { frame, wide });
    };
    // The frame uses display:contents when closed; observe the owning column instead.
    measure(body.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { if (entry) measure(entry.contentRect.width); });
    observer.observe(body);
    return () => observer.disconnect();
  }, [frames, trigger]);
  return layout;
}

export function HeaderControls(props: HeaderProps) {
  const { sessionId, useNativeShare, useSummary, summaryUi, openAgent, openChanges, openScheduledTask, openChat, t } = props;
  const [overlaySession, setOverlaySession] = useState<SessionId>();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const nativeShare = useNativeShare(value => value);
  const frames = useSummary(value => value.frames);
  const docked = useSummary(value => value.docked);
  const layout = useSummaryLayout(frames, trigger);
  const overlay = layout?.wide === false && overlaySession === sessionId;
  const open = layout?.wide ? docked : overlay;

  useLayoutEffect(() => {
    setOverlaySession(value => layout?.wide === false && value === sessionId ? value : undefined);
  }, [layout, sessionId]);
  useLayoutEffect(() => {
    if (!overlay) return;
    panel.current?.focus({ preventScroll: true });
    const isInside = (event: Event) => {
      const path = event.composedPath();
      return (panel.current && path.includes(panel.current)) || (trigger.current && path.includes(trigger.current));
    };
    const onOutside = (event: Event) => { if (!isInside(event)) setOverlaySession(undefined); };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !isInside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setOverlaySession(undefined);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusin', onOutside);
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('focusin', onOutside);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [overlay]);

  const toggleSummary = () => {
    if (layout?.wide) summaryUi.setDocked(!docked);
    else if (layout) setOverlaySession(value => value === sessionId ? undefined : sessionId);
  };
  const dismissOverlay = () => { if (overlay) setOverlaySession(undefined); };
  const summary = open && <section id={panelId} ref={panel} tabIndex={-1} className="wb-pinned-summary"
    aria-label={t('summary')} data-workbench-summary data-summary-mode={overlay ? 'overlay' : 'docked'}>
    <SummaryContents key={sessionId} {...props}
      openAgent={id => { openAgent(id); dismissOverlay(); }}
      openChanges={id => { openChanges(id); dismissOverlay(); }}
      openScheduledTask={(id, taskId) => { openScheduledTask(id, taskId); dismissOverlay(); }}
      openChat={id => { openChat(id); dismissOverlay(); }} />
  </section>;
  return <div className="wb-header-controls">
    {!nativeShare && <span className="wb-share" tabIndex={0} title={t('shareUnavailable')}>
      <button type="button" className="wb-control" aria-label={t('share')} disabled>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M12 15V3m-4 4 4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
        </svg>
      </button>
    </span>}
    <button type="button" ref={trigger} className="wb-control" title={t('toggleSummary')} aria-label={t('toggleSummary')}
      aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={toggleSummary}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M5 4h14a2 2 0 0 1 2 2v7H3V6a2 2 0 0 1 2-2ZM3 13v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5M7 8h10" />
      </svg>
    </button>
    {layout && createPortal(summary, layout.frame)}
  </div>;
}
