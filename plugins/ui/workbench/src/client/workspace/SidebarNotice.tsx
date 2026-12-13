import { useLayoutEffect, useRef } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { Glyph } from './Glyph.js';
import type { ScheduledActionFailure } from '../navigation/scheduled-actions.js';

type NoticeKey = 'saveFailed' | 'pinFailed' | 'invalidMove' | 'actionFailed' | 'deleteFailed' | 'deletePending' | 'externalOpenFailed' | ScheduledActionFailure;
type Notice = { key: NoticeKey; fading: boolean };
const visibleMs = 5000;
export const noticeFadeMs = 180;

export function createSidebarNotice(ctx: Context) {
  let notice: Notice | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next?: Notice) => {
    notice = next;
    for (const listener of listeners) listener();
  };
  const source: HostObservable<Notice | undefined> = {
    getSnapshot: () => notice,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  let disposed = false;
  const show = (key?: NoticeKey) => {
    if (disposed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    publish(key === undefined ? undefined : { key, fading: false });
    if (key === undefined) return;
    timer = setTimeout(() => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { show(); return; }
      publish({ key, fading: true });
      timer = setTimeout(() => show(), noticeFadeMs);
    }, visibleMs);
  };
  ctx.effect(() => () => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
  });
  return { source, show };
}

export function SidebarNotice({ notice, close, t, scheduled }: PropsLocale<'workbench'> & { notice: Notice; close: () => void; scheduled?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement>(undefined);
  useLayoutEffect(() => {
    const control = button.current;
    return () => {
      if (control === document.activeElement && restore.current?.isConnected) restore.current.focus({ preventScroll: true });
    };
  }, []);
  return <aside className="wb-sidebar-notice" data-workbench-sidebar-notice data-scheduled-notice={scheduled || undefined} data-fading={notice.fading || undefined}>
    <p role={notice.key === 'deletePending' ? 'status' : 'alert'}>{t(notice.key)}</p>
    <button type="button" ref={button} aria-label={t('close')} onClick={() => close()}
      onFocus={event => { restore.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : undefined; }}>
      <Glyph icon="close" />
    </button>
  </aside>;
}
