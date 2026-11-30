import type { ReactNode } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionStatus } from '@deepseek-ai/dsh-client-ui-session/client';

type Translator = PropsLocale<'workbench'>['t'];
const pendingLabels = { question: 'needsInput', approval: 'needsApproval', 'plan-review': 'needsPlanReview' } as const;
type PendingKind = keyof typeof pendingLabels;
const pendingIcons: Record<PendingKind, string> = {
  question: 'M2 2h12v9H7l-3 3v-3H2z M6 6a2 2 0 0 1 4 0c0 1-2 1-2 2m0 1.5h.01',
  approval: 'M8 1 14 4v4c0 4-6 7-6 7s-6-3-6-7V4z M5 8l2 2 4-4',
  'plan-review': 'M4 1h6l3 3v11H4z M7 7h3m-3 3h3m-3 3h3',
};

export function visiblePendingKind(status: SessionStatus | undefined, selected: boolean): PendingKind | undefined {
  const kind = status?.pendingInteraction?.kind;
  if (!selected && (kind === 'question' || kind === 'approval' || kind === 'plan-review')) return kind;
}

export function pendingLabel(kind: PendingKind, t: Translator): string {
  return t(pendingLabels[kind]);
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

export function SessionTail({ scheduled, running, unread, pending, actions, t }: {
  scheduled: boolean; running: boolean; unread: boolean; pending?: PendingKind;
  actions?: { menu: ReactNode; pin?: ReactNode }; t: Translator;
}) {
  const label = pending && pendingLabel(pending, t);
  return <span className="wb-session-tail" data-actions={actions ? true : undefined} data-pending={pending || undefined}>
    {!pending && <>
      {actions && <>
        <span data-wb-tail-slot="touch" aria-hidden="true" />
        <span data-wb-tail-slot="auxiliary" aria-hidden="true" />
      </>}
      <span data-wb-tail-slot="menu" aria-hidden="true" />
      <span data-wb-tail-slot="primary" aria-hidden="true" />
    </>}
    {pending ? <span className="wb-status-pending" data-pending-interaction={pending} title={label} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4"
        strokeLinecap="round" strokeLinejoin="round" focusable="false"><path d={pendingIcons[pending]} /></svg>
      <span>{label}</span>
    </span>
      : scheduled && !running && !unread ? <ScheduledMark t={t} />
      : <StatusMark running={running} unread={unread} t={t} />}
    {actions?.menu}{actions?.pin}
  </span>;
}
