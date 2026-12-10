import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { launchToolName, readBridgeCreation } from '../../bridge-creation.js';

export const dispatchCue = 'workbench-dispatched-chats';

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'workbench-dispatched-chats': { readonly turn: number };
  }
}

interface CueState {
  readonly calls: ReadonlyMap<string, number>;
  readonly anchor?: number;
  readonly ended: boolean;
}

/** Only provides a place in an open round. The host projection owns all dispatch data. */
export const dispatchCueDefinition: ConversationNodeDefinition<CueState> = {
  kind: dispatchCue,
  target: 'chat',
  match(event) {
    if (event.type === 'tool/call' && event.data.name === launchToolName) {
      return { id: String(event.data.turn), role: 'start' };
    }
    if (event.type === 'tool/result' || event.type === 'turn/end') {
      return { id: String(event.data.turn), role: 'update' };
    }
    return null;
  },
  start(_context, { event }) {
    return { calls: new Map(event.type === 'tool/call' ? [[event.data.callId, event.data.step]] : []), ended: false };
  },
  update({ state }, { event }) {
    if (event.type === 'turn/end') return { ...state, ended: true };
    if (state.anchor !== undefined) return state;
    if (event.type === 'tool/call') return { ...state, calls: new Map(state.calls).set(event.data.callId, event.data.step) };
    if (event.type === 'tool/result' && state.calls.get(event.data.message.toolCallId) === event.data.step
      && readBridgeCreation(event.data.message)?.handoffId !== undefined) return { ...state, anchor: event.seq };
    return state;
  },
  buildViewNode(context): ChatNode<typeof dispatchCue> | null {
    const { state, start } = context;
    const location = start?.location;
    if (state?.anchor === undefined || state.ended || (location?.kind !== 'turn' && location?.kind !== 'step')) return null;
    return {
      key: context.key, id: context.id, target: 'chat', kind: dispatchCue,
      anchorSeq: state.anchor + 0.1, location, visibility: 'visible',
      data: { turn: location.turn.turn }, groupTree: 'turn',
    };
  },
};
