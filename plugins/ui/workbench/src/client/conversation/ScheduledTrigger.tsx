import { useId, useLayoutEffect, useRef, useState } from 'react';
import { IconChevronDownOutlineRegular, IconClockOutlineRegular, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';

type ScheduledTriggerProps = PropsLocale<'workbench'> & {
  readonly prompts: readonly string[];
  readonly time: number;
};

export function ScheduledTrigger({ prompts, time, t }: ScheduledTriggerProps) {
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const element = body.current;
    if (!element || expanded) return;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, prompts]);

  const locale = t('summaryTimeLocale');
  const date = new Date(time);
  const validTime = Number.isFinite(date.getTime());

  return <section data-wb-scheduled-trigger aria-label={t('scheduledTriggerSource')}>
    <div className="wb-scheduled-trigger-stack">
      <div className="wb-scheduled-trigger-attribution">
        <IconClockOutlineRegular size={14} aria-hidden />
        <span>{t('scheduledTriggerSource')}</span>
        {validTime && <time dateTime={date.toISOString()} title={date.toLocaleString(locale)}>
          {date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
        </time>}
      </div>
      <UserMessageBubble data-message-bubble="">
        <div id={bodyId} ref={body} className="wb-scheduled-trigger-body" data-collapsed={!expanded ? '' : undefined}>
          {prompts.map((prompt, index) => <div data-wb-scheduled-prompt key={index}>{prompt}</div>)}
        </div>
        {(overflow || expanded) && <button
          type="button"
          data-wb-scheduled-expand
          aria-controls={bodyId}
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
        >
          {t(expanded ? 'scheduledTriggerCollapse' : 'scheduledTriggerExpand')}
          <IconChevronDownOutlineRegular size={12} aria-hidden />
        </button>}
      </UserMessageBubble>
    </div>
  </section>;
}
