import { useEffect, useRef, useState } from 'react';
import { UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Glyph } from '../workspace/Glyph.js';

// The rc.5 questions Client declares this projected node but does not expose its
// declaration from its public Client entry. Mirror the slot payload, not the events.
interface QuestionReplyData {
  readonly callId: string;
  readonly outcome: 'answered';
  readonly questions: readonly { readonly id: string; readonly question: string; readonly header?: string }[];
  readonly answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[];
  readonly text: string;
  readonly time: number;
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'question-reply': QuestionReplyData }
}

type Props = PropsRuntime<'conversation.chat.node', 'question-reply'> & PropsLocale<'workbench'>;

export function QuestionReply({ node: { data, groupTree }, t }: Props) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  const copyTimeout = useRef<ReturnType<typeof setTimeout>>();
  const copyRequest = useRef(0);
  const copyInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => {
    copyRequest.current++;
    clearTimeout(copyTimeout.current);
  }, []);
  const byId = new Map(data.answers.map(answer => [answer.id, answer]));
  const entries = data.questions.map(question => {
    const answer = byId.get(question.id);
    const custom = answer?.custom?.trim();
    const values = [...(answer?.selected ?? []), ...(custom ? [custom] : [])];
    return { ...question, value: values.length ? values.join(', ') : t('questionReplySkipped'), skipped: values.length === 0 };
  });
  const count = entries.length;
  const date = new Date(data.time);
  const time = Number.isFinite(date.getTime()) ? date : null;
  const locale = t('summaryTimeLocale');
  const copy = async () => {
    const request = ++copyRequest.current;
    clearTimeout(copyTimeout.current);
    const text = count === 0 ? data.text : entries.map(entry => {
      const heading = entry.header && entry.header !== entry.question ? `${entry.header} — ${entry.question}` : entry.question;
      return `${heading}\n${entry.skipped ? entry.value : `${t('questionReplyAnswerLabel')} ${entry.value}`}`;
    }).join('\n\n');
    let status: 'copied' | 'failed';
    try {
      if (typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const input = copyInput.current;
        if (!input) throw new Error('Copy field unavailable');
        const active = document.activeElement;
        input.value = text;
        try {
          input.focus({ preventScroll: true });
          input.select();
          if (!document.execCommand('copy')) throw new Error('Copy unavailable');
        } finally {
          input.value = '';
          if (active instanceof HTMLElement) active.focus({ preventScroll: true });
        }
      }
      status = 'copied';
    } catch {
      status = 'failed';
    }
    if (request !== copyRequest.current) return;
    setCopyStatus(status);
    if (status === 'copied') copyTimeout.current = setTimeout(() => setCopyStatus(undefined), 1500);
  };
  const body = count > 0 ? <dl className="wb-question-reply-body">{entries.map(entry => <div key={entry.id}>
    <dt data-wb-question-prompt>{entry.question}</dt>
    <dd data-wb-question-answer>{entry.value}</dd>
  </div>)}</dl> : <p className="wb-question-reply-body" data-wb-question-answer>{data.text || t('questionReplySkipped')}</p>;
  const actions = <div className="wb-question-reply-actions">
    {time && <time dateTime={time.toISOString()}>{time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })}</time>}
    <button type="button" aria-label={t('questionReplyCopy')} title={t('questionReplyCopy')} onClick={() => void copy()}><Glyph icon="copy" /></button>
    <span role="status">{copyStatus === 'copied' ? t('questionReplyCopied') : copyStatus === 'failed' ? t('questionReplyCopyFailed') : ''}</span>
    <textarea className="wb-question-reply-copy-field" ref={copyInput} readOnly tabIndex={-1} aria-hidden="true" />
  </div>;

  // The host projects answers to a pending call as conversation inputs.
  if (count > 0 && (groupTree === 'input' || groupTree === 'exchange')) {
    return <div data-wb-late-question-reply={data.callId} role="group" aria-label={t('questionReplyRecorded')}>
      <UserMessageBubble data-message-bubble="">{body}</UserMessageBubble>
      {actions}
    </div>;
  }

  return <details data-wb-question-reply={data.callId}>
    <summary>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6"/><path d="M6.2 6.15a1.8 1.8 0 0 1 3.6 0c0 1.2-1.8 1.45-1.8 2.6m0 2.1h.01"/>
      </svg>
      <span>{count === 0 ? t('questionReplyRecorded') : count === 1 ? t('questionReplyOne') : t('questionReplyMany').replace('{count}', count.toLocaleString(locale))}</span>
      <svg className="wb-question-reply-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 4 4 4-4 4"/>
      </svg>
    </summary>
    {body}
    {actions}
  </details>;
}
