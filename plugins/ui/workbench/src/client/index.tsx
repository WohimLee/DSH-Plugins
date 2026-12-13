import type { Context } from '@deepseek-ai/cordis';
import type { MessageImagesProps } from '@deepseek-ai/dsh-client-ui-chat/client';

import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { registerServersPanel } from './navigation/ServersPanel.js';
import { ActivityBar } from './navigation/ActivityBar.js';
import { bridgeWorkspaces } from './workspace/bridge-workspaces.js';
import { scheduledSource } from './navigation/scheduled-source.js';
import { scheduleAction } from './navigation/scheduled-actions.js';
import { SourcePicker } from './integration/SourcePicker.js';
import { sessionSources } from './integration/sessionSources.js';
import { ExternalTree } from './workspace/ExternalTree.js';
import { panelSource } from './integration/panels.js';
import { registerZoom } from './appearance/zoom.js';
import { installAppearance } from './appearance/install.js';
import { messages } from './messages.js';
import { QuestionReply } from './conversation/QuestionReply.js';
import { registerForegroundRead } from './conversation/ForegroundRead.js';
import { registerTurnTriggers } from './conversation/turn-trigger-register.js';
import { registerDispatchedChats } from './conversation/DispatchedChats.js';
import { createDispatchStatusReader } from './conversation/dispatch-status.js';
import { registerQuestionCoexist } from './conversation/question-coexist-register.js';
import { registerUnnamedQuestionCoexist } from './conversation/unnamed-question-register.js';
import { LocalFilePreview } from './conversation/LocalFilePreview.js';
import { registerRightPanels } from './panels/register.js';
import { contribution } from '../remote.js';
import { createDrafts } from './workspace/drafts.js';
import { workspaceCommands, type SessionId } from './workspace/commands.js';
import { SectionAction } from './workspace/SectionAction.js';
import { WorkspaceTree } from './workspace/WorkspaceTree.js';
import { createSidebarNotice } from './workspace/SidebarNotice.js';
import { createTreeStore } from './workspace/store.js';
import { createViewToggle, registerWorkspaceView } from './workspace/view.js';

export const inject = ['slots', 'layout', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace', 'uiConversation', 'locale', 'remoteAccess', 'sessions', 'workspaces', 'sidebarRight', 'sidebarRightTabs', 'remote', 'remote.workspace', 'remote.workspaceFiles', 'remote.desktopFiles', 'remote.session', 'remote.directoryPicker'];

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(contribution);
  try {
    const binding = ctx.inject(['remote.workbenchSessions'], assemble);
    return async () => { try { await binding.dispose(); } finally { await unmount(); } };
  } catch (error) {
    await unmount();
    throw error;
  }
}

function assemble(ctx: Context): void {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());
  const drafts = createDrafts();
  const sources = sessionSources(ctx);
  ctx.effect(() => ctx.locale.register('workbench', messages));
  ctx.effect(() => installAppearance());
  const bridgePlacements = bridgeWorkspaces(ctx);
  const tree = createTreeStore(ctx, bridgePlacements);
  const confirmRepeatOpen = registerForegroundRead(ctx, tree);
  const openSession = (id: SessionId) => {
    confirmRepeatOpen(id);
    ctx.uiWorkspace.openSession(id);
  };
  const activity = createViewToggle();
  const scheduledTasks = scheduledSource(ctx);
  const notice = createSidebarNotice(ctx);
  registerRightPanels(ctx, tree, workspaceCommands(ctx, lifetime.signal), scheduledTasks, notice, bridgePlacements);
  registerZoom(ctx);
  registerQuestionCoexist(ctx);
  registerUnnamedQuestionCoexist(ctx);
  registerTurnTriggers(ctx);
  registerDispatchedChats(ctx, openSession, createDispatchStatusReader(ctx));
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'dsh-workbench:local-file-preview', order: 100, locale: 'workbench',
  }, LocalFilePreview));
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'question-reply', priority: -100, locale: 'workbench',
  }, QuestionReply));
  ctx.slots.inject('conversation.chat.user.images', () => ctx.slots.register({
    name: 'conversation.chat.user.images', priority: 90,
  }, ({ images, loadImage, align, renderFactorySlot }: MessageImagesProps) =>
    renderFactorySlot('conversation.images.content', { images, loadImage, align, compact: true })));
  registerServersPanel(ctx);
  const panels = panelSource(ctx);
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'dsh-workbench:activity', order: -100, locale: 'workbench',
    inject: () => ({
      selectPanel: ctx.layout.selectPanel.bind(ctx.layout),
      openPluginsList: () => {
        const navigation = ctx.get('pluginNavigation') as { openList(): void } | undefined;
        if (!navigation) return false;
        navigation.openList();
        return true;
      },
      nativeScheduleText: ctx.locale.bind('schedule.manager'),
      scheduleAction: scheduleAction(ctx),
      setNotice: notice.show,
      hooks: { panels, scheduledTasks, notice: notice.source },
    }),
  }, ActivityBar));
  const view = registerWorkspaceView(ctx, () => ctx.slots.register({
    name: 'sidebar.workspaces', priority: -100, locale: 'workbench',
    inject: () => ({
      updateTree: tree.update,
      openSession,
      commands: workspaceCommands(ctx, lifetime.signal),
      drafts,
      setNotice: notice.show,
      async setPinned(id: Parameters<typeof ctx.workspaces.pinSession>[0], pin: boolean) {
        if (pin) await ctx.workspaces.pinSession(id);
        else await ctx.workspaces.unpinSession(id);
        tree.promote(id);
      },
      hooks: { tree, sources, activity, draft: drafts, scheduledTasks, bridgePlacements },
    }),
  }, ({ useSources, ...props }) => {
    const state = useSources(current => current);
    return state.selected === 'codex' && state.codex ? <ExternalTree {...props} source={state.codex} /> : <WorkspaceTree {...props} />;
  }), () => sources.select('dsh'));
  ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
    name: 'sidebar.session.action', id: 'dsh-workbench:new-section', locale: 'workbench',
    inject: () => ({
      newSection: () => { activity.set(false); drafts.begin({ kind: 'section' }); },
      search: (...args: Parameters<typeof ctx.sessions.search>) => ctx.sessions.search(...args),
      openSession,
      toggleActivity: () => activity.set(!activity.getSnapshot()),
      hooks: { sources, nativeView: view.native, activity, tree },
    }),
  }, ({ useSources, useNativeView, useTree, useActivity, ...props }) => {
    const activityOpen = useActivity(current => current);
    const unread = useTree(current => current.unread);
    const archived = props.useWorkspaces(current => current.archivedSessionIds);
    const sessions = props.useSessions(current => current);
    const pending = sessions.ids.some(id => {
      const chat = sessions.byId[id];
      return unread?.includes(id) && !archived.includes(id) && chat.origin !== 'subagent' && (!chat.blank || !!chat.title);
    });
    const source = useSources(state => state.selected);
    const native = useNativeView(current => current);
    return source === 'dsh' ? <SectionAction {...props} activityOpen={activityOpen} pending={pending} inline={!native} /> : null;
  }));
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
    name: 'sidebar.brand.name', priority: -100, locale: 'workbench',
    inject: () => ({ hooks: { sources }, select: (source: 'dsh' | 'codex') => {
      if (source === 'codex') view.showWorkbench();
      sources.select(source);
    } }),
  }, SourcePicker));
}
