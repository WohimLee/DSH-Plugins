import type { ContextMessageNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import {
  IconChevronRightOutlineRegular,
  IconGoalOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '../workspace/commands.js';

type Translate = PropsLocale<'workbench'>['t'];
type SubagentStatus = 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal' | 'unknown';
type GoalTriggerData = { kind: 'goal'; round: number };
type SubagentTriggerData = {
  kind: 'subagent';
  senderId: SessionId;
  status: SubagentStatus;
  summary?: string;
};
type SystemTriggerData = GoalTriggerData | SubagentTriggerData;

type SystemTriggerProps = PropsRuntime<'conversation.chat.node', 'turn-trigger'> & PropsLocale<'workbench'> & {
  trigger: SystemTriggerData;
  openAgent: (parentId: SessionId, childId: SessionId) => void;
  useCanOpenAgent: (parentId: SessionId) => boolean;
};

const statusKeys = {
  completed: 'subagentTriggerCompleted',
  aborted: 'subagentTriggerAborted',
  error: 'subagentTriggerFailed',
  'max-tokens': 'subagentTriggerMaxTokens',
  refusal: 'subagentTriggerRefused',
  unknown: 'subagentTriggerEnded',
} as const satisfies Record<SubagentStatus, Parameters<Translate>[0]>;

export function systemTriggerOf(value: unknown): SystemTriggerData | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (source.kind === 'goal') {
    const round = source.round;
    return typeof round === 'number' && Number.isSafeInteger(round) && round > 0
      ? { kind: 'goal', round }
      : null;
  }
  if (source.kind !== 'subagent-settled' || typeof source.senderSessionId !== 'string' || !source.senderSessionId.trim()) return null;
  const reason = source.stopReason;
  const status = typeof reason === 'string' && Object.hasOwn(statusKeys, reason) ? reason as SubagentStatus : 'unknown';
  return {
    kind: 'subagent',
    senderId: source.senderSessionId as SessionId,
    status,
    summary: typeof source.summary === 'string' ? source.summary : undefined,
  };
}

const settlementName = /^Background subagent (.+?) (?:finished(?:[. ]|$)|was stopped before|ran out of room before|declined the task|failed before|ended abnormally)/;
const emptyResultNotices = new Set([
  'It left no closing message.',
  'It sent you a message just before finishing, so its closing message is omitted.',
]);

function messageText(block: ContextMessageNode['content'][number] | undefined): string {
  return block?.type === 'text' ? block.text : '';
}

function settlementResult(content: ContextMessageNode['content']): string {
  // In native settled notices, the first two blocks carry framing, not the result.
  const first = messageText(content[0]);
  const second = messageText(content[1]);
  const framed = settlementName.test(first) && (second === 'Its closing message:' || emptyResultNotices.has(second));
  return (framed ? content.slice(2) : content).map(messageText).filter(text => text.trim()).join('\n');
}

function TriggerClock({ time, t }: { time: number; t: Translate }) {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = t('summaryTimeLocale');
  return <time className="wb-system-trigger-time" dateTime={date.toISOString()} title={date.toLocaleString(locale)}>
    {date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
  </time>;
}

function SubagentTrigger({ node, sessionId, t, useSessions, openAgent, useCanOpenAgent, trigger }: SystemTriggerProps & { trigger: SubagentTriggerData }) {
  const { senderId } = trigger;
  const canOpenAgent = useCanOpenAgent(sessionId);
  const entry = useSessions(state => {
    const catalog = state.projectionsBySession[sessionId]?.values.subagentCatalog
      ?? state.byId[sessionId]?.projectionValues?.subagentCatalog;
    return catalog?.find(agent => agent.id === senderId);
  });
  const title = useSessions(state => state.byId[senderId]?.displayTitle || state.byId[senderId]?.title);
  const recordedName = settlementName.exec(trigger.summary ?? '')?.[1]
    ?? settlementName.exec(messageText(node.data.content[0]))?.[1];
  const name = entry?.label || (entry && 'name' in entry && entry.name) || (recordedName !== senderId && recordedName)
    || title || t('subagentTriggerName');
  const result = settlementResult(node.data.content);
  const label = t(statusKeys[trigger.status], { name });
  return <div data-wb-system-trigger data-wb-subagent-trigger={trigger.status}>
    <div className="wb-system-trigger-row">
      <IconUsersOutlineRegular size={15} aria-hidden="true" />
      {entry && entry.mode !== 'external' && canOpenAgent
        ? <button type="button" data-wb-subagent-open title={t('subagentTriggerOpen', { name })}
          onClick={() => openAgent(sessionId, senderId)}>
          <span>{label}</span><IconChevronRightOutlineRegular size={13} aria-hidden="true" />
        </button>
        : <span>{label}</span>}
      <TriggerClock time={node.data.time} t={t} />
    </div>
    {result && <details data-wb-subagent-result>
      <summary>{t('subagentTriggerResult')}</summary>
      <p>{result}</p>
    </details>}
  </div>;
}

export function SystemTrigger(props: SystemTriggerProps) {
  const { trigger, node, t } = props;
  if (trigger.kind === 'subagent') return <SubagentTrigger {...props} trigger={trigger} />;
  return <div data-wb-system-trigger data-wb-goal-trigger data-wb-goal-round={trigger.round} className="wb-system-trigger-row">
    <IconGoalOutlineRegular size={15} aria-hidden="true" />
    <span>{t('goalTriggerRound', { round: trigger.round })}</span>
    <TriggerClock time={node.data.time} t={t} />
  </div>;
}
