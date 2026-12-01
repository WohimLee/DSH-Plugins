import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsLocale, PropsRenderFactories, PropsRuntime, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import { useSyncExternalStore, type ComponentType } from 'react';
import { agentsKind } from '../panels/Subagents.js';
import { ScheduledTrigger } from './ScheduledTrigger.js';
import { readScheduledPrompts } from './scheduled-trigger-data.js';
import { SystemTrigger, systemTriggerOf } from './SystemTrigger.js';

type TriggerProps = PropsRuntime<'conversation.chat.node', 'turn-trigger'> & PropsLocale<'workbench'> & PropsRenderFactories;
type NativeProps = Pick<ChatNodeViewProps<'turn-trigger'>, 'node' | 't'>;
type OpenAgent = (parentId: SessionId, childId: SessionId) => void;

const seat = 'conversation.chat.node';

/** Keep DSH's event placement and delegate every other source to its original renderer. */
export function registerTurnTriggers(ctx: Context): void {
  ctx.slots.inject(seat, () => {
    let current: StoredEntry | undefined;
    let remove: (() => void) | undefined;
    const mounted = ctx.sidebarRight.mounted;
    const useCanOpenAgent = (parentId: SessionId) => useSyncExternalStore(
      mounted.subscribe, () => mounted.getSnapshot() === parentId, () => false,
    );
    const openAgent: OpenAgent = (parentId, childId) => {
      if (mounted.getSnapshot() !== parentId) return;
      ctx.sidebarRight.openTab(agentsKind, { params: { workbenchAgentId: childId } });
    };
    const sync = (): void => {
      const native = ctx.slots.entries(seat).find(entry => entry.options.key === 'turn-trigger'
        && entry.locale === 'chat' && !entry.store && !entry.inject && !entry.children);
      if (native === current) return;
      current = native;
      remove?.();
      remove = undefined;
      if (native === undefined) return;
      const Native = native.component as ComponentType<NativeProps>;
      const nativeText = ctx.locale.bind('chat');
      const TurnTrigger = (props: TriggerProps) => {
        const { node, t } = props;
        const prompts = readScheduledPrompts(node.data);
        if (prompts !== null) return <ScheduledTrigger prompts={prompts} time={node.data.time} t={t} />;
        const trigger = systemTriggerOf(node.data.source);
        if (trigger !== null) return <SystemTrigger {...props} trigger={trigger} openAgent={openAgent} useCanOpenAgent={useCanOpenAgent} />;
        return <Native node={node} t={nativeText} />;
      };
      remove = ctx.slots.register({
        name: seat, key: 'turn-trigger', priority: -1, locale: 'workbench',
      }, TurnTrigger);
    };
    const unsubscribe = ctx.slots.subscribe(seat, sync);
    sync();
    return () => { unsubscribe(); remove?.(); };
  });
}
