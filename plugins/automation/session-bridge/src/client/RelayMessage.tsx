import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { RelayData } from './relay-definition.js';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'session-bridge-relay': RelayData }
}
export type RelayProps = PropsRuntime<'conversation.chat.node', 'session-bridge-relay'> & PropsLocale<'sessionBridge'> & PropsRenderFactories & {
  openSource: (id: SessionId) => void;
};

function AgentIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true"><rect x="3" y="4" width="10" height="9" rx="3"/><path d="M8 1v3M1 8h2m10 0h2M6 10h4"/><circle cx="6" cy="7" r=".5"/><circle cx="10" cy="7" r=".5"/></svg>;
}

export function RelayMessage({ node: { data }, t, useSessions, useWorkspaces, renderFactorySlot, openSource }: RelayProps) {
  const sourceId = data.source.sessionId as SessionId;
  const source = useSessions(state => state.byId[sourceId]);
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sourceId));
  const canOpen = source !== undefined && !archived;
  const label = source?.displayTitle || source?.title || sourceId;
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  const body = useRef<HTMLDivElement>(null);
  const copyInput = useRef<HTMLTextAreaElement>(null);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = useRef(0);
  const bodyId = useId();
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(element).lineHeight);
      setOverflow(element.scrollHeight > line * 2 + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [data.text]);
  useEffect(() => () => { request.current++; clearTimeout(timeout.current); }, []);
  const copy = async () => {
    const current = ++request.current;
    clearTimeout(timeout.current);
    let result: 'copied' | 'failed' = 'copied';
    try {
      if (typeof navigator.clipboard?.writeText === 'function') await navigator.clipboard.writeText(data.text);
      else {
        const input = copyInput.current;
        if (!input) throw new Error('Copy field unavailable');
        const active = document.activeElement;
        input.value = data.text;
        try {
          input.focus({ preventScroll: true }); input.select();
          if (!document.execCommand('copy')) throw new Error('Copy unavailable');
        } finally {
          input.value = '';
          if (active instanceof HTMLElement) active.focus({ preventScroll: true });
        }
      }
    } catch { result = 'failed'; }
    if (request.current !== current) return;
    setCopyStatus(result);
    if (result === 'copied') timeout.current = setTimeout(() => setCopyStatus(undefined), 1500);
  };
  const date = new Date(data.time);
  const validTime = Number.isFinite(date.getTime());
  const sourceTitle = `${canOpen ? t('openSource') : t('sourceUnavailable')} · ${sourceId}`;
  return <section data-session-bridge-relay={data.messageId} aria-label={t('from')}>
    <div className="sb-relay-stack">
      <div className="sb-relay-attribution">
        <AgentIcon/><span>{t('from')}</span>
        {canOpen ? <button type="button" data-relay-source title={sourceTitle} aria-label={`${t('openSource')} · ${label}`} onClick={() => openSource(sourceId)}>{label}</button>
          : <span data-relay-source title={sourceTitle}>{label}</span>}
      </div>
      <div data-message-bubble="" data-relay-bubble>
        <div id={bodyId} ref={body} data-relay-body data-collapsed={!expanded ? '' : undefined}>
          {renderFactorySlot('conversation.user.text', { text: data.text, facts: {}, interactive: false })}
        </div>
        {(overflow || expanded) && <button type="button" data-relay-expand aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(value => !value)}>
          {expanded ? t('less') : t('more')}
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={expanded ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'}/></svg>
        </button>}
      </div>
      <div className="sb-relay-actions">
        {validTime && <time dateTime={date.toISOString()} title={date.toLocaleString(t('timeLocale'))}>{date.toLocaleString(t('timeLocale'), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>}
        <button type="button" data-relay-copy aria-label={t('copy')} title={t('copy')} onClick={() => void copy()}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true"><rect x="2" y="5" width="9" height="9" rx="2"/><path d="M5 5V4a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1"/></svg>
        </button>
        <span role="status">{copyStatus === 'copied' ? t('copied') : copyStatus === 'failed' ? t('copyFailed') : ''}</span>
        <textarea className="sb-relay-copy-field" ref={copyInput} readOnly tabIndex={-1} aria-hidden="true" />
      </div>
    </div>
  </section>;
}
