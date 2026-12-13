import { goalMark, taskGoal, type GoalMark } from './task-status.js';
import { useEffect, useRef, useState } from 'react';
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId, WorkspaceCommands } from './commands.js';
import { tailDescription, SessionTail, visiblePendingKind } from './SessionTail.js';
import type { NotificationCursor } from './notifications.js';

type Translator = PropsLocale<'workbench'>['t'];
type Chat = SessionListState['byId'][SessionId];

function ActivityRow({ chat, project, status, unread, running, active, scheduled, goal, requestGoal, preview, open, t }: {
  chat: Chat; project?: string; status?: SessionStatus; unread: boolean; running: boolean; active: boolean; scheduled: boolean;
  goal?: GoalMark; requestGoal?: () => void;
  preview: WorkspaceCommands['replyPreview']; open: (id: SessionId) => void; t: Translator;
}) {
  const row = useRef<HTMLButtonElement>(null);
  const pending = visiblePendingKind(status, active);
  const [text, setText] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void preview(chat.id, controller.signal).then(result => {
        if (!controller.signal.aborted) setText(result);
      }).catch(() => {});
    });
    if (row.current) observer.observe(row.current);
    return () => { controller.abort(); observer.disconnect(); };
  }, [chat.id, chat.updatedAt, running, preview]);
  return <button ref={row} className="wb-activity-row" aria-current={active || undefined}
    aria-description={tailDescription(t, pending, unread, goal, running, scheduled)} onClick={() => open(chat.id)}>
    <span className="wb-activity-line">
      <span className="wb-activity-heading">
        {unread && (running || pending) && <span className="wb-status-unread" data-wb-activity-unread aria-hidden="true" />}
        <span title={chat.displayTitle}>{chat.displayTitle}</span><small title={project}>{project}</small>
      </span>
      <SessionTail scheduled={scheduled} running={running} unread={unread} pending={pending} goal={goal} requestGoal={requestGoal} t={t} />
    </span>
    {text && <span className="wb-activity-preview">{text}</span>}
  </button>;
}

export function ActivityList({ sessions, statuses, runningTasks, archived, unread, notifications, active, projects, scheduledSessions, open, preview, requestGoal, t }: {
  sessions: SessionListState; statuses: SessionStatusSnapshot; runningTasks: ReadonlySet<SessionId>; archived: ReadonlySet<SessionId>;
  unread: readonly string[]; notifications?: Record<string, NotificationCursor>; active?: SessionId; projects: ReadonlyMap<string, string>; scheduledSessions: ReadonlySet<string>;
  open: (id: SessionId) => void; preview: WorkspaceCommands['replyPreview']; requestGoal: (id: SessionId) => void; t: Translator;
}) {
  const groups = new Map<string, Chat[]>();
  const priority: Chat[] = [];
  const today = new Date().toDateString();
  for (const chat of sessions.ids.map(id => sessions.byId[id]).sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (archived.has(chat.id) || chat.origin === 'subagent' || (chat.blank && !chat.title)) continue;
    if (unread.includes(chat.id) || runningTasks.has(chat.id)) priority.push(chat);
    else {
      const date = new Date(chat.updatedAt);
      const label = date.toDateString() === today ? t('today') : date.toLocaleDateString();
      const rows = groups.get(label);
      if (rows) rows.push(chat);
      else groups.set(label, [chat]);
    }
  }
  const sections: [string, Chat[]][] = [...groups];
  if (priority.length) sections.unshift([t('priority'), priority]);
  return <div className="wb-tree" data-workbench-activity-list aria-label={t('viewActivity')}>
    {!sections.length && <p className="wb-tree-error">{t('noActivity')}</p>}
    {sections.map(([label, chats]) => <section key={label} className="wb-tree-section">
      <h3>{label}</h3>
      {chats.map(chat => {
        const goal = taskGoal(sessions, chat.id);
        const hasUnread = unread.includes(chat.id);
        return <ActivityRow key={chat.id} chat={chat} project={projects.get(chat.id) ?? t('ungrouped')}
          status={statuses.get(chat.id)} running={runningTasks.has(chat.id)} unread={hasUnread}
          goal={goalMark(goal, hasUnread && notifications?.[chat.id]?.goalPending)} requestGoal={goal === undefined ? () => requestGoal(chat.id) : undefined}
          active={chat.id === active} scheduled={scheduledSessions.has(chat.id)} open={open} preview={preview} t={t} />;
      })}
    </section>)}
  </div>;
}
