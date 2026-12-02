import { useRef, useState, type ReactNode } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { PanelEntry } from '../integration/panels.js';

export function PanelMenu({ panels, selected, pinned, setPinned, panelIcon, selectPanel, t }: {
  panels: readonly PanelEntry[];
  selected: MainPanelId | null;
  pinned: readonly string[];
  panelIcon: (id: MainPanelId) => ReactNode;
  setPinned: (id: string, pinned: boolean) => void;
  selectPanel: (id: MainPanelId) => void;
} & PropsLocale<'workbench'>) {
  const button = useRef<HTMLButtonElement>(null);
  const [menuTop, setMenuTop] = useState<number | null>(null);
  const open = menuTop !== null && panels.length > 0;
  const onDismiss = () => { setMenuTop(null); button.current?.focus(); };
  return <div className="wb-panel-menu" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setMenuTop(null);
  }} onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    onDismiss();
  }}>
    <button type="button" className="dsh-workbench-button" ref={button} title={t('morePanels')}
      aria-label={t('morePanels')} aria-expanded={open} disabled={!panels.length} onClick={event => {
        const top = event.currentTarget.getBoundingClientRect().top;
        setMenuTop(open ? null : Math.min(top, window.innerHeight / 2));
      }}>
      <span aria-hidden="true">•••</span>
    </button>
    {open && menuTop !== null && <div className="wb-panel-popup" style={{
      top: menuTop, bottom: 'auto', maxBlockSize: `min(60dvh, calc(100dvh - ${menuTop + 12}px))`,
    }}>
      {panels.map(({ id, label }) => {
        const isPinned = pinned.includes(id);
        return <div className="wb-panel-menu-row" key={id}>
          <button type="button" className="wb-control" aria-current={id === selected ? 'page' : undefined}
            onClick={() => { selectPanel(id); onDismiss(); }}><span aria-hidden="true">{panelIcon(id)}</span><span>{label}</span></button>
          <button type="button" className="wb-control" aria-pressed={isPinned} title={t('pinLauncher')}
            aria-label={t('pinLauncher') + ' · ' + label} onClick={() => setPinned(id, !isPinned)}>
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill={isPinned ? 'currentColor' : 'none'}
               stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
               <path d="m15 3 6 6-3 1-3 4v3l-2 2-8-8 2-2h3l4-3 1-3Z" />
               <path d="m9 15-6 6" />
             </svg>
          </button>
        </div>;
      })}
    </div>}
  </div>;
}
