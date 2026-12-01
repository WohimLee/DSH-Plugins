import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ContentBlock } from '@deepseek-ai/dsh-llm/types';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface';
import { relayMessageText, relaySource, type RelaySource } from '../relay-message.js';

/** Read-only rendering data; raw fields preserve access to the model-visible original. */
export interface RelayData {
  readonly messageId: string;
  readonly seq: number;
  readonly time: number;
  readonly source: RelaySource;
  readonly rawContent: readonly ContentBlock[];
  readonly rawText: string;
  readonly text: string;
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'session-bridge-relay': RelayData;
  }
}

/** Claim only bridge-owned inputs on Chat; Trajectory and every other source stay native. */
export const relayDefinition: ConversationNodeDefinition<RelayData> = {
  kind: 'session-bridge-relay',
  target: 'chat',
  match(event) {
    return event.type === 'user/message' && isAppendSurfaceEvent(event)
      && relaySource(event.data.source) !== null
      ? { id: String(event.data.id), role: 'start', exclusive: true } : null;
  },
  start(_context, match) {
    const event = match.event;
    if (event.type !== 'user/message') throw new Error('Relay rendering requires user/message.');
    const source = relaySource(event.data.source);
    if (source === null) throw new Error('Relay rendering requires a bridge source.');
    return {
      messageId: String(event.data.id), seq: event.seq, time: event.time, source,
      rawContent: event.data.content, ...relayMessageText(event.data.content, source.sessionId),
    };
  },
  update(context) { return context.state; },
  buildViewNode(context): ChatNode<'session-bridge-relay'> | null {
    if (context.state === undefined) return null;
    return {
      key: context.key, id: context.id, target: 'chat', kind: 'session-bridge-relay',
      anchorSeq: context.state.seq, data: context.state, visibility: 'visible',
      location: context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' },
      // Relay inputs stay readable outside process folding without impersonating a human exchange.
      groupTree: 'input',
    };
  },
};
