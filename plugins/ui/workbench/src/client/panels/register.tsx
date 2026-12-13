import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { changesKind, forgeConnectionSource, localChangesAddress } from './changes.js';
import { CompactChangesTab } from './CompactChanges.js';
import { compactChangesKind, compactForgeConnectionSource } from './compact-changes.js';
import type { ScheduledTask, ScheduledTasks } from '../navigation/scheduled-source.js';
import { Guide } from './Guide.js';
import { HeaderControls } from './HeaderControls.js';
import { createSummaryUi, type SummaryUi } from './summary-state.js';
import { createSummaryReader } from './summary-source.js';

import { AgentRecord, SubagentsTab, agentsKind, type Refresh } from './Subagents.js';
import { SidebarNotice, type createSidebarNotice } from '../workspace/SidebarNotice.js';
import type { TreeStore } from '../workspace/store.js';
import type { SessionId, WorkspaceCommands } from '../workspace/commands.js';

const guideKey = '@deepseek-ai/dsh-client-ui-sidebar-right/guide';
const scheduleTaskKind = 'scheduleTask';
const scheduleTaskKey = '@deepseek-ai/dsh-client-ui-schedule/task';
function GuideTitle({ t }: PropsLocale<'workbench'>) { return <span>{t('newTab')}</span>; }

type NoticeStore = ReturnType<typeof createSidebarNotice>;

function SummaryFrame({ children, hero, ui, notice, close, t }: PropsLocale<'workbench'> & {
  children: ReactNode; hero: boolean; ui: SummaryUi;
  notice: ReturnType<NoticeStore['source']['getSnapshot']>; close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => !hero && ref.current ? ui.addFrame(ref.current) : undefined, [hero, ui]);
  // Keep one stable host scroll/seat tree across Hero and notice changes.
  return <>
    <div ref={ref} data-workbench-summary-frame>{children}</div>
    {notice && <SidebarNotice notice={notice} close={close} t={t} />}
  </>;
}

// Native ui-schedule exports this page at runtime; Workbench does not depend on loading that plugin.
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap { scheduleTask: { sessionId: SessionId; id: ScheduledTask['id'] } }
  interface SidebarRightResourceParamsMap { 'forge-changes': { readonly path?: string } }
}

export function registerRightPanels(ctx: Context, tree: TreeStore, commands: WorkspaceCommands, scheduledTasks: HostObservable<ScheduledTasks>, notice: NoticeStore,
  bridgePlacements: HostObservable<ReadonlyMap<string, string>>): void {
  const registry = ctx.sidebarRightTabs;
  const refresh: Refresh = id => ctx.sessions.refreshProjections(id);
  ctx.effect(() => registry.register({ id: agentsKind, kind: agentsKind, title: () => ctx.locale.bind('workbench')('agents') }));
  const retain: Parameters<typeof SubagentsTab>[0]['retain'] = (parentSessionId, childSessionId, mode) =>
    ctx.sessions.retain({ parentSessionId, childSessionId, mode }, { source: 'workbenchRecord', facets: { conversation: true } });
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: agentsKind, locale: 'workbench',
    children: { 'workbench.agent.record': { kind: 'single', scope: 'session' } },
    inject: () => ({ refresh, retain }),
  }, props => <SubagentsTab key={props.sessionId} {...props} />));
  ctx.slots.inject('workbench.agent.record', () => ctx.slots.register({
    name: 'workbench.agent.record',
    inject: () => ({ openWorkspace: ctx.uiWorkspace.openWorkspace.bind(ctx.uiWorkspace) }),
  }, AgentRecord));
  const forgeConnection = forgeConnectionSource(ctx);
  const compactForge = compactForgeConnectionSource(ctx);
  ctx.effect(() => registry.register({ id: compactChangesKind, kind: compactChangesKind, keepMounted: true,
    title: () => ctx.locale.bind('workbench')('compactChangesTitle') }));
  let definitions = registry.entries();
  let kinds = definitions.map(definition => definition.kind);
  const tabKinds: HostObservable<readonly string[]> = {
    getSnapshot: () => {
      const next = registry.entries();
      if (next !== definitions) { definitions = next; kinds = next.map(definition => definition.kind); }
      return kinds;
    },
    subscribe: listener => registry.subscribe(listener),
  };
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: compactChangesKind, locale: 'workbench',
    inject: () => ({ hooks: { compactForge, nativeTabKinds: tabKinds },
      openNativeChanges: (sessionId: SessionId, path?: string) => {
        if (registry.get(changesKind) && ctx.sidebarRight.mounted.getSnapshot() === sessionId)
          ctx.sidebarRight.openResource(localChangesAddress(sessionId), { kind: changesKind, ...(path ? { params: { path } } : {}) });
      },
      openNativeReview: (sessionId: SessionId) => {
        if (registry.get('forge-panel') && ctx.sidebarRight.mounted.getSnapshot() === sessionId) ctx.sidebarRight.openTab('forge-panel');
      },
    }),
  }, props => <CompactChangesTab key={props.sessionId} {...props} />));
  const guideEntries = { getSnapshot: () => registry.guide(), subscribe: (listener: () => void) => registry.subscribe(listener) };
  ctx.slots.inject('sidebar.right.tab.guide', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide', priority: -100, select: () => true, locale: 'workbench',
    inject: () => ({ search: (...args: Parameters<typeof ctx.remote.workspaceFiles.search>) => ctx.remote.workspaceFiles.search(...args),
      hooks: { guideEntries, tabKinds } }),
  }, Guide));
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: guideKey, priority: -100, locale: 'workbench',
  }, GuideTitle));
  const header = 'conversation.session.header.utilities';
  const nativeScheduleDetail = {
    getSnapshot: () => registry.get(scheduleTaskKind)?.id === scheduleTaskKey
      && ctx.slots.entriesOfSlot('sidebar.right.pane.tab').some(entry => entry.options.key === scheduleTaskKey),
    subscribe: (listener: () => void) => {
      const stopRegistry = registry.subscribe(listener);
      const stopSlot = ctx.slots.subscribe('sidebar.right.pane.tab', listener);
      return () => { stopRegistry(); stopSlot(); };
    },
  };
  const nativeShare = {
    getSnapshot: () => ctx.slots.entriesOfSlot(header).some(entry => entry.options.id === 'liveshare-share'),
    subscribe: (listener: () => void) => ctx.slots.subscribe(header, listener),
  };
  const summaryUi = createSummaryUi(ctx);
  const summaryReader = createSummaryReader(ctx);
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame', id: 'dsh-workbench:summary-layout', locale: 'workbench',
    inject: () => ({ hooks: { notice: notice.source } }),
  }, ({ children, hero, t, useNotice }) =>
    <SummaryFrame hero={hero} ui={summaryUi} notice={useNotice(current => current)} close={notice.show} t={t}>{children}</SummaryFrame>));
  ctx.slots.inject(header, () => ctx.slots.register({
    name: header, id: 'dsh-workbench:header', order: -6, locale: 'workbench',
    inject: () => ({
      openChanges: (id: SessionId) => {
        if (ctx.sidebarRight.mounted.getSnapshot() === id) ctx.sidebarRight.openTab(compactChangesKind);
      },
      refresh, openAgent: (id: SessionId) => ctx.sidebarRight.openTab(agentsKind, { params: { workbenchAgentId: id } }),
      openScheduledTask: (sessionId: SessionId, id: ScheduledTask['id']) => {
        if (ctx.sidebarRight.mounted.getSnapshot() === sessionId) ctx.sidebarRight.openTab(scheduleTaskKind, { params: { sessionId, id } });
      },
      openChat: ctx.uiWorkspace.openSession.bind(ctx.uiWorkspace), reveal: commands.reveal, summaryUi, readSummary: summaryReader.read,
      hooks: { nativeShare, nativeScheduleDetail, tabKinds, tree, scheduledTasks, forgeConnection, bridgePlacements,
        summaryConnection: summaryReader.connection, summary: summaryUi.source },
    }),
  }, HeaderControls));
}
