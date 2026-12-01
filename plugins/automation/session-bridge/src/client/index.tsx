import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { RelayMessage } from './RelayMessage.js';
import { relayDefinition } from './relay-definition.js';
import { messages } from './messages.js';
import { styles } from './styles.js';

export const inject = ['slots', 'uiConversation', 'uiWorkspace', 'locale'];
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('sessionBridge', messages));
  ctx.effect(() => {
    const sheet = document.createElement('style');
    sheet.dataset.sessionBridgeStyles = '';
    sheet.textContent = styles;
    document.head.append(sheet);
    return () => sheet.remove();
  });
  ctx.uiConversation.events.register(relayDefinition);
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'session-bridge-relay', locale: 'sessionBridge',
    inject: () => ({ openSource: ctx.uiWorkspace.openSession.bind(ctx.uiWorkspace) }),
  }, RelayMessage));
}
