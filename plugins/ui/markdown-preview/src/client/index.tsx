import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type { DocumentPreviewProps } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { MarkdownProse, previewCss } from './Preview.js';
import { localImage, relativeMarkdownAddress } from './paths.js';
import { tabReaders } from './reader.js';
import { MarkdownSource } from './source.js';
import readerCss from './reader.css';

const ID = 'dsh-markdown-preview/markdown';
const NS = 'dshMarkdownPreview';
const en = {
  viewer: 'Markdown+', viewSource: 'View source', viewPreview: 'View preview',
  sourceRegion: 'Markdown source (read-only)', previewRegion: 'Markdown preview',
  imageUnavailable: 'Image unavailable', empty: 'This file is empty.',
};
const zh = {
  viewer: 'Markdown+', viewSource: '查看源码', viewPreview: '查看预览',
  sourceRegion: 'Markdown 源码（只读）', previewRegion: 'Markdown 预览',
  imageUnavailable: '图片不可用', empty: '此文件为空。',
};

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { dshMarkdownPreview: keyof typeof en }
}

export const inject = ['documentPreviews', 'slots', 'locale'];

export function apply(ctx: Context): void {
  const readers = tabReaders();
  const t = ctx.locale.bind(NS);

  function Toggle({ useTabInfo, content, t: label }: PropsRuntime<'sidebar.right.tab.document.action'> & PropsLocale<typeof NS>) {
    const { tab } = useTabInfo();
    const reader = readers(tab.signal);
    const mode = useSyncExternalStore(reader.subscribe, reader.getMode);
    if (content.kind !== 'text') return null;
    const title = label(mode === 'preview' ? 'viewSource' : 'viewPreview');
    return <button type="button" className="dsh-mdp-control" aria-label={title} title={title} onClick={() => reader.toggle()}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {mode === 'preview' ? <path d="m6 4-4 4 4 4m4-8 4 4-4 4" />
          : <><path d="M1.4 8s2.4-3.6 6.6-3.6S14.6 8 14.6 8s-2.4 3.6-6.6 3.6S1.4 8 1.4 8Z" /><circle cx="8" cy="8" r="1.4" /></>}
      </svg>
      {title}
    </button>;
  }

  function Document({ useTabInfo, useResource, resourceAddress, content, scrollportRef, t: label }: DocumentPreviewProps & PropsLocale<typeof NS>) {
    const { tab } = useTabInfo();
    const actions = useRef(tab.actions);
    useLayoutEffect(() => { actions.current = tab.actions; }, [tab.actions]);
    const reader = readers(tab.signal);
    const mode = useSyncExternalStore(reader.subscribe, reader.getMode);
    const absolutePath = useResource<'file'>(resourceAddress).value?.absolutePath;
    const port = useRef<HTMLDivElement | null>(null);
    const restoring = useRef(false);
    const bind = useCallback((element: HTMLDivElement | null): void => {
      port.current = element;
      scrollportRef(element);
    }, [scrollportRef]);
    // The host has one remembered offset. Reapply this view's offset on mount,
    // switch, reload and paging, including after the owner's passive restore.
    useLayoutEffect(() => {
      const element = port.current;
      if (element === null) return;
      restoring.current = true;
      const top = reader.offset(mode);
      element.scrollTop = top;
      const frame = requestAnimationFrame(() => {
        if (port.current === element) element.scrollTop = top;
        restoring.current = false;
      });
      return () => {
        cancelAnimationFrame(frame);
        restoring.current = false;
      };
    }, [content, mode, reader]);

    const resolveImage = useCallback((url: string): string | undefined =>
      localImage(document.baseURI, absolutePath, url), [absolutePath]);
    const relativeFileTarget = useCallback((url: string): (() => void) | undefined => {
      const address = relativeMarkdownAddress(resourceAddress, url);
      return address === undefined ? undefined : () => actions.current.openResource(address);
    }, [resourceAddress]);
    if (content.kind !== 'text') return null;
    return <div key={mode} ref={bind} className="dsh-mdp-scroll" data-dsh-markdown-preview={mode}
      tabIndex={0} role="region" aria-label={label(mode === 'source' ? 'sourceRegion' : 'previewRegion')}
      data-dsh-mdp-more={content.eof ? undefined : ''}
      onScroll={event => {
        const element = event.currentTarget;
        if (restoring.current || event.target !== element || element !== port.current) return;
        const top = element.scrollTop;
        const max = Math.max(0, element.scrollHeight - element.clientHeight);
        // Layout can clamp an offset after the contents shrink. Keep the
        // desired position until the reader scrolls or the contents grow back.
        if (top >= max - 1 && top < reader.offset(mode)) return;
        reader.remember(mode, top);
      }}>
      {mode === 'source' ? <MarkdownSource text={content.text} />
        : <div className="dsh-mdp-document">{content.eof && content.text === ''
          ? <p className="dsh-mdp-empty">{label('empty')}</p>
          : <MarkdownProse text={content.text} resolveImage={resolveImage}
            relativeFileTarget={relativeFileTarget} unavailableImageLabel={label('imageUnavailable')} />}</div>}
    </div>;
  }

  ctx.effect(() => ctx.locale.register(NS, { en, zh }));
  if (typeof document !== 'undefined') ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.dshMarkdownPreview = '';
    style.textContent = `${readerCss}\n${previewCss}`;
    document.head.append(style);
    return () => style.remove();
  });
  ctx.effect(() => ctx.documentPreviews.register({
    id: ID, extensions: ['md', 'markdown'], title: () => t('viewer'), loading: 'text-pages',
  }));
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: ID, locale: NS,
  }, Document)));
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.action', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.action', key: ID, locale: NS,
  }, Toggle)));
}
