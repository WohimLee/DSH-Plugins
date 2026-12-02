import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { serversPanelId } from './ServersPanel.js';
import { PanelMenu } from './PanelMenu.js';
import { PluginsNavigation } from './PluginsNavigation.js';
import { ScheduledNavigation } from './ScheduledNavigation.js';
import { SidebarNotice, type createSidebarNotice } from '../workspace/SidebarNotice.js';
import { installSidebarResize } from '../appearance/sidebar.js';
import type { NativeScheduleText } from './scheduled-native.js';
import type { ScheduledTasks } from './scheduled-source.js';
import type { scheduleAction } from './scheduled-actions.js';
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type { PanelEntry } from '../integration/panels.js';
import type {} from '../messages.js';

interface ActivityInjected {
  selectPanel: (id: MainPanelId | null) => void;
  openPluginsList: () => boolean;
  nativeScheduleText: NativeScheduleText;
  scheduleAction: ReturnType<typeof scheduleAction>;
  setNotice: ReturnType<typeof createSidebarNotice>['show'];
  hooks: { panels: HostObservable<readonly PanelEntry[]>; scheduledTasks: HostObservable<ScheduledTasks>; notice: ReturnType<typeof createSidebarNotice>['source'] };
}
export type ActivityBarProps = PropsRuntime<'shell.overlay'> & PropsRenderFactories & PropsLocale<'workbench'> & InjectFace<ActivityInjected>;

const pinStorageKey = 'dsh-workbench.panel-pins.v1';
const fixedPanelIds = ['plugins', 'schedules'] as const;

function readPanelPins(): readonly string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(pinStorageKey) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

function HomeIcon() {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" />
  </svg>;
}

export function ActivityBar({ usePanels, usePanelInfo, selectPanel, openPluginsList, renderFactorySlot, t,
  useScheduledTasks, nativeScheduleText, scheduleAction, useRemoteAccess, useNotice, setNotice }: ActivityBarProps) {
  const notice = useNotice(current => current);
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = rail.current?.closest<HTMLElement>('[data-slot="root"] > div');
    if (frame) return installSidebarResize(frame);
  }, []);
  const [pinned, setPinned] = useState(readPanelPins);
  useEffect(() => {
    try { localStorage.setItem(pinStorageKey, JSON.stringify(pinned)); } catch { /* Keep the in-memory preference. */ }
  }, [pinned]);
  const panels = usePanels(snapshot => snapshot);
  const optionalPanels = panels.filter(({ id }) => !fixedPanelIds.some(fixed => fixed === id));
  const selected = usePanelInfo(info => info.activePanelId);
  const plugins = selected === 'plugins' && panels.find(panel => panel.id === 'plugins');
  const scheduled = selected === 'schedules';
  const panelIcon = (id: MainPanelId, size = 19) => id === 'plugins' ? <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
    <rect x="3" y="8" width="6" height="6" rx="1" /><rect x="14" y="3" width="6" height="6" rx="1" />
    <rect x="3" y="16" width="6" height="6" rx="1" /><rect x="11" y="13" width="6" height="6" rx="1" />
  </svg> : renderFactorySlot('sidebar.panel.icon', { id, size, active: selected === id }, {
    fallback: <span aria-hidden="true">◇</span>,
  });
  const panelButton = ({ id, label }: PanelEntry) => <button key={id} type="button" className="dsh-workbench-button"
    data-workbench-panel={id} aria-label={label} title={label} aria-current={selected === id ? 'page' : undefined}
    onClick={() => selectPanel(id)}>{panelIcon(id)}</button>;
  return <>
    {(plugins || scheduled || selected === 'dsh-model-picker' || selected === serversPanelId) && <>
      <div className="wb-window-caption">DSH Desktop</div>
      <div data-workbench-sidebar-resize aria-hidden="true" />
    </>}
    <nav ref={rail} className="dsh-workbench-rail" aria-label={t('navigation')} data-workbench-rail>
      <button type="button" className="dsh-workbench-button" aria-label={t('conversation')} title={t('conversation')}
        aria-current={selected === null ? 'page' : undefined} onClick={() => selectPanel(null)}><HomeIcon /></button>
      {fixedPanelIds.flatMap(id => panels.filter(panel => panel.id === id)).map(panelButton)}
      <PanelMenu panels={optionalPanels} selected={selected} pinned={pinned} panelIcon={id => panelIcon(id, 16)} selectPanel={selectPanel}
        setPinned={(id, enabled) => setPinned(current => enabled
          ? current.includes(id) ? current : [...current, id]
          : current.filter(entry => entry !== id))} t={t} />
      {optionalPanels.some(({ id }) => pinned.includes(id)) && <>
        <div className="wb-panel-divider" role="separator" />
        <div className="dsh-workbench-panel-buttons">
          {optionalPanels.filter(({ id }) => pinned.includes(id)).map(panelButton)}
        </div>
      </>}
    </nav>
    {plugins && <PluginsNavigation label={plugins.label} openList={openPluginsList} t={t} />}
    {scheduled && <ScheduledNavigation {...{ t, useScheduledTasks, scheduleAction, useRemoteAccess, setNotice }} nativeText={nativeScheduleText} />}
    {scheduled && notice && <SidebarNotice notice={notice} close={setNotice} t={t} scheduled />}
  </>;
}
