import { useLayoutEffect, useRef } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { PropsRuntime, InjectFace } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type { SessionId } from '../workspace/commands.js';
import type { TreeStore } from '../workspace/store.js';
import { acknowledgeForegroundNotification } from '../workspace/notifications.js';

const slot = 'conversation.session.header.utilities';
type ForegroundReadProps = PropsRuntime<typeof slot> & InjectFace<{
  tree: TreeStore;
  bind: (id: SessionId, confirm: () => void) => () => void;
  inMain: (id: SessionId) => boolean;
}>;

function ForegroundRead({ sessionId, useSession, useChat, usePanelInfo, tree, bind, inMain }: ForegroundReadProps) {
  const ready = useSession(session => session.openState === 'open' && !session.removed);
  const home = usePanelInfo(info => info.activePanelId === null);
  const seq = useChat(({ timeline }) => {
    const latest = timeline.turnOrder.at(-1);
    const turn = latest === undefined ? undefined : timeline.turns.get(latest);
    return turn?.end?.seq ?? turn?.start?.seq ?? -1;
  });
  const marker = useRef<HTMLSpanElement>(null);
  const updateTimeline = useRef<(seq: number) => void>(undefined);

  useLayoutEffect(() => {
    const anchor = marker.current;
    const main = anchor?.closest<HTMLElement>('[data-slot="main.conversation"]');
    const doc = anchor?.ownerDocument;
    const win = doc?.defaultView;
    if (!ready || !home || !anchor || !main || !doc || !win) return;
    const conversation = () => Array.from(main.querySelectorAll<HTMLElement>('[data-conversation-content]'))
      .find(node => node.dataset.conversationSession === sessionId);
    let chat = conversation()?.querySelector('[data-chat-flow]');
    let active = false;
    const confirm = (viewed: number, explicit = false) => {
      const body = conversation();
      if (!anchor.isConnected || !inMain(sessionId) || doc.visibilityState !== 'visible' || !doc.hasFocus()
        || !body?.getClientRects().length || body.closest('[inert]') || !chat || !body.contains(chat)) {
        active = false;
        return;
      }
      const allowManual = explicit || !active;
      active = true;
      tree.update(state => acknowledgeForegroundNotification(state, sessionId, viewed, allowManual));
    };
    // The timeline advances without replacing this activation, so a manual
    // mark stays in place while the current conversation receives new events.
    let viewed = -1;
    const update = (next: number) => { viewed = next; confirm(viewed); };
    const onFocus = () => confirm(viewed);
    const onBlur = () => { active = false; };
    const onInteraction = (event: Event) => {
      const keyboard = event instanceof win.KeyboardEvent ? event : undefined;
      if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof win.Node)
        || !conversation()?.contains(event.target)) return;
      if (event instanceof win.MouseEvent && (event.button !== 0 || event.ctrlKey)) return;
      if (keyboard && (keyboard.altKey || keyboard.ctrlKey || keyboard.metaKey
        || keyboard.key === 'Tab' || keyboard.key === 'Escape' || keyboard.key === 'Shift')) return;
      confirm(viewed, true);
    };
    const detach = bind(sessionId, () => confirm(viewed, true));
    const stop = tree.subscribe(onFocus);
    // Switching Chat/Trajectory can replace the viewport while leaving
    // the header mounted. Track only the Chat view's arrival and departure.
    const observer = new MutationObserver(() => {
      if (chat && main.contains(chat)) return;
      const next = conversation()?.querySelector('[data-chat-flow]');
      if (next === chat) return;
      chat = next;
      onFocus();
    });
    observer.observe(main, { childList: true, subtree: true });
    win.addEventListener('focus', onFocus);
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onFocus);
    for (const type of ['pointerdown', 'keydown', 'wheel']) main.addEventListener(type, onInteraction, true);
    updateTimeline.current = update;
    return () => {
      updateTimeline.current = undefined;
      observer.disconnect();
      detach();
      stop();
      win.removeEventListener('focus', onFocus);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onFocus);
      for (const type of ['pointerdown', 'keydown', 'wheel']) main.removeEventListener(type, onInteraction, true);
    };
  }, [sessionId, ready, home, tree, bind, inMain]);
  useLayoutEffect(() => { updateTimeline.current?.(seq); }, [sessionId, ready, home, seq]);
  return <span hidden ref={marker} />;
}

export function registerForegroundRead(ctx: Context, tree: TreeStore): (id: SessionId) => void {
  const confirms = new Map<SessionId, () => void>();
  const bind = (id: SessionId, confirm: () => void) => {
    confirms.set(id, confirm);
    return () => { if (confirms.get(id) === confirm) confirms.delete(id); };
  };
  const inMain = (id: SessionId) => ctx.layout.panelInfo.getSnapshot().activePanelId === null
    && (ctx.sessions.list.getSnapshot().byId[id]?.retainedBy.mainView ?? 0) > 0;
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: 'dsh-workbench:foreground-read',
    inject: () => ({ tree, bind, inMain }),
  }, ForegroundRead));
  return id => confirms.get(id)?.();
}
