import type { Context } from '@deepseek-ai/cordis';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useState } from 'react';
import type { WorkbenchDispatch } from '../../summary-types.js';
import type { SessionId } from '../workspace/commands.js';
import { Glyph } from '../workspace/Glyph.js';
import { dispatchCue, dispatchCueDefinition } from './dispatch-cue.js';
import { useDispatchReply, useDispatchStatus, type ReadDispatchStatus } from './dispatch-status.js';

type TailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'workbench'>;
type LiveProps = PropsRuntime<'conversation.chat.node', typeof dispatchCue> & PropsLocale<'workbench'>;
type DispatchListProps = Pick<TailProps, 'useProjection' | 'useSessions' | 'useWorkspaces' | 'useSessionAccess' | 't'> & {
  turn: number;
  openSession: (id: SessionId) => void;
  readStatus: ReadDispatchStatus;
};

function DispatchedRow({ entry, useSessions, useWorkspaces, useSessionAccess, openSession, readStatus, t }:
  Omit<DispatchListProps, 'turn' | 'useProjection'> & { entry: WorkbenchDispatch }) {
  const id = entry.sessionId as SessionId;
  const session = useSessions(state => state.ids.includes(id) ? state.byId[id] : undefined);
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(id));
  const canRead = useSessionAccess(id, 'session/projections');
  const canReadReply = useSessionAccess(id, 'session/events');
  const canOpen = useSessionAccess(id, 'session/follow');
  const known = session !== undefined && !archived && session.origin !== 'subagent';
  const available = known && canOpen;
  const { phase, replySeq, generation } = useDispatchStatus(readStatus, known && canRead, entry);
  const preview = useDispatchReply(readStatus.readReply, id,
    available && canReadReply && phase === 'completed' ? replySeq : undefined, generation);
  const [openFailed, setOpenFailed] = useState(false);
  const title = session?.displayTitle || entry.title || t('dispatchedChatUntitled');
  const label = archived ? t('dispatchedChatArchived') : !available ? t('dispatchedChatUnavailable') : t(`dispatchStatus_${phase}`);
  return <li>
    <button className="wb-dispatched-row" type="button" data-dispatched-session={id}
      data-dispatch-status={available ? phase : 'unavailable'}
      disabled={!available} title={title} onClick={() => {
        setOpenFailed(false);
        try { openSession(id); } catch { setOpenFailed(true); }
      }}>
      <span className="wb-dispatched-icon"><Glyph icon="conversation" /></span>
      <span className="wb-dispatched-copy">
        <span className="wb-dispatched-title">{title}</span>
        <span className="wb-dispatched-status" aria-live="polite"
          aria-label={preview ? `${label} · ${preview}` : undefined}>{preview ?? label}</span>
      </span>
    </button>
    {openFailed && <small role="status">{t('dispatchedChatUnavailable')}</small>}
  </li>;
}

function DispatchedChats({ turn, useProjection, ...props }: DispatchListProps) {
  const dispatches = useProjection('workbenchCreatedChats')?.dispatches;
  const entries = dispatches?.filter(entry => entry.turn === turn);
  if (!entries?.length) return null;
  return <ul data-workbench-dispatched-chats={turn} aria-label={props.t('dispatchedChats')}>
    {entries.map(entry => <DispatchedRow key={entry.messageId} entry={entry} {...props} />)}
  </ul>;
}

export function registerDispatchedChats(ctx: Context, openSession: DispatchListProps['openSession'], readStatus: ReadDispatchStatus): void {
  ctx.uiConversation.events.register(dispatchCueDefinition);
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: dispatchCue, locale: 'workbench',
  }, ({ node, ...props }: LiveProps) => <DispatchedChats {...props} turn={node.data.turn} openSession={openSession} readStatus={readStatus} />));
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: dispatchCue, locale: 'workbench',
  }, ({ turn, ...props }: TailProps) => <DispatchedChats {...props} turn={turn.turn} openSession={openSession} readStatus={readStatus} />));
}
