import { useEffect, useRef, type ReactNode } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client';
import type { GoalMark } from './task-status.js';

type Translator = PropsLocale<'workbench'>['t'];
const pendingLabels = { question: 'needsInput', approval: 'needsApproval', 'plan-review': 'needsPlanReview' } as const;
type PendingKind = keyof typeof pendingLabels;
const goalLabels = { paused: 'goalPaused', blocked: 'goalBlocked', complete: 'goalComplete' } as const;
const goalPaths: Record<GoalMark, string> = {
  paused: 'M6.2 5.5v5m3.6-5v5',
  blocked: 'M6.75 3.1 Q8 1 9.25 3.1 L13.5 10.5 Q15.1 13.3 12.3 13.3 H3.7 Q.9 13.3 2.5 10.5 Z M8 5.8v2.8m0 2.15h.01',
  complete: 'm5 8.1 2.05 2.1 4.05-4.05',
};

export function visiblePendingKind(status: SessionStatus | undefined, selected: boolean): PendingKind | undefined {
  const kind = status?.pendingInteraction?.kind;
  if (!selected && (kind === 'question' || kind === 'approval' || kind === 'plan-review')) return kind;
}

export function tailDescription(t: Translator, pending: PendingKind | undefined, unread: boolean, goal: GoalMark | undefined,
  running = false, scheduled = false): string | undefined {
  const status = pending ? t(pendingLabels[pending]) : running ? t('running') : scheduled && !unread && t('sessionScheduled');
  return [status, unread && t('unread'), goal && t(goalLabels[goal])].filter(Boolean).join(' · ') || undefined;
}

function StatusMark({ running, unread, t }: { running: boolean; unread: boolean; t: Translator }) {
  if (running) return <svg role="img" className="wb-status-running" aria-label={t('running')} focusable="false"
    viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="6" cy="6" r="5" opacity=".28" />
    <circle cx="6" cy="6" r="5" pathLength="1" strokeDasharray=".72 .28" strokeLinecap="round" />
  </svg>;
  return unread ? <span role="img" className="wb-status-unread" aria-label={t('unread')} /> : null;
}

function ScheduledMark({ t }: { t: Translator }) {
  const label = t('sessionScheduled');
  return <span role="img" className="wb-status-scheduled" aria-label={label} title={label}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.5V8l-1.9 1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>;
}

function GoalStatus({ goal, t }: { goal: GoalMark; t: Translator }) {
  return <svg className="wb-status-goal" data-goal-phase={goal} role="img" aria-label={t(goalLabels[goal])}
    viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
    <title>{t(goalLabels[goal])}</title>
    {goal !== 'blocked' && <circle cx="8" cy="8" r="6.1" />}
    <path d={goalPaths[goal]} />
  </svg>;
}

export function SessionTail({ scheduled, running, unread, pending, goal, requestGoal, actions, t }: {
  scheduled: boolean; running: boolean; unread: boolean; pending?: PendingKind; goal?: GoalMark; requestGoal?: () => void;
  actions?: { menu: ReactNode; pin?: ReactNode }; t: Translator;
}) {
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!requestGoal || !node.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      requestGoal();
    });
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [requestGoal]);
  const label = pending && t('needsInput');
  const signal = pending ? 'pending' : running || unread ? 'status' : scheduled ? 'scheduled' : undefined;
  return <span ref={node} className="wb-session-tail" data-actions={actions ? true : undefined} data-pending={pending || undefined}
    data-goal-mark={goal} data-tail-signal={signal}>
    {!pending && <>
      {actions && <>
        <span data-wb-tail-slot="touch" aria-hidden="true" />
        <span data-wb-tail-slot="auxiliary" aria-hidden="true" />
      </>}
      <span data-wb-tail-slot="menu" aria-hidden="true" />
      <span data-wb-tail-slot="primary" aria-hidden="true" />
    </>}
    {goal && <GoalStatus goal={goal} t={t} />}
    {pending ? <span className="wb-status-pending" data-pending-interaction={pending} title={label} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4"
        strokeLinecap="round" strokeLinejoin="round" focusable="false"><path d="M2 2h12v9H7l-3 3v-3H2z M6 6a2 2 0 0 1 4 0c0 1-2 1-2 2m0 1.5h.01" /></svg>
      <span>{label}</span>
    </span>
      : scheduled && !running && !unread ? <ScheduledMark t={t} />
      : <StatusMark running={running} unread={unread} t={t} />}
    {actions?.menu}{actions?.pin}
  </span>;
}
