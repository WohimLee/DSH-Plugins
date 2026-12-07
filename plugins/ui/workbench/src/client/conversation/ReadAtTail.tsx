import { useEffect, useRef } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import { acknowledgeRenderedReply, pendingAtRenderedReply } from '../workspace/notifications.js';
import type { TreeStore } from '../workspace/store.js';
import type { SessionId } from '../workspace/commands.js';

const floorTolerance = 2; // CSS pixels, allowing fractional scrollTop under zoom.

function atVisibleFloor(tail: HTMLElement, flow: HTMLElement, scroller: HTMLElement, composer: HTMLElement | null): boolean {
  if (!tail.isConnected || tail.closest('[inert]') || scroller.clientHeight === 0
    || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > floorTolerance) return false;
  const doc = tail.ownerDocument;
  // The native narrow drawer releases pointer events at the start of its
  // exit animation, before the still-visible mask ceases to cover Chat.
  const mask = scroller.closest('[data-sidebar-drawer]')?.querySelector('[data-sidebar-mask]');
  if (mask && Number(doc.defaultView?.getComputedStyle(mask).opacity) > 0) return false;
  const view = scroller.getBoundingClientRect();
  const anchor = tail.getBoundingClientRect();
  const bottom = Math.min(view.bottom, composer?.getBoundingClientRect().top ?? view.bottom, doc.documentElement.clientHeight);
  const y = anchor.top - 1; // the rendered reply immediately above the action strip
  const x = view.left + view.width / 2;
  const hit = doc.elementFromPoint(x, y);
  return anchor.width > 0 && y >= Math.max(0, view.top) && y < bottom && hit !== null && flow.contains(hit);
}

type ReadTailProps = PropsRuntime<'conversation.chat.turnTail'> & InjectFace<{
  hooks: { tree: TreeStore };
  acknowledge: (id: SessionId, seq: number) => void;
}>;

function ReadAtTail({ sessionId, turn, useTree, useChat, useSession, usePanelInfo, acknowledge }: ReadTailProps) {
  const end = turn.end;
  const answer = turn.steps.at(-1)?.data.get('assistant-step');
  const seq = end?.data.reason.kind === 'completed' && answer?.status === 'settled' && answer.finalNode
    && !answer.blocks.some(block => block.kind === 'tool-call')
    && answer.blocks.some(block => (block.kind === 'text' && block.text.trim() !== '') || block.kind === 'image')
    ? end.seq : undefined;
  const latestTurn = useChat(snapshot => snapshot.timeline.turnOrder.at(-1));
  const open = useSession(snapshot => snapshot.openState === 'open');
  const home = usePanelInfo(snapshot => snapshot.activePanelId === null);
  const enabled = useTree(state => seq !== undefined && (pendingAtRenderedReply(state, sessionId, seq)
    || (turn.turn === latestTurn && (state.notificationCursors?.[sessionId]?.renderedReply ?? -1) < seq)));
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const marker = ref.current;
    if (!enabled || !open || !home || seq === undefined || !marker) return;
    const doc = marker.ownerDocument;
    const win = doc.defaultView;
    const tail = marker.closest<HTMLElement>('[data-turn-tail]');
    const flow = tail?.closest<HTMLElement>('[data-chat-flow]');
    const scroller = marker.closest<HTMLElement>('[data-conversation-scroll]');
    const body = scroller?.closest<HTMLElement>('[data-conversation-content]');
    if (!win || !tail || !flow || !scroller || body?.dataset.conversationSession !== sessionId
      || !body.closest('[data-slot="main.conversation"]')) return;
    const composer = scroller.querySelector<HTMLElement>('[data-composer-seat]');
    let frame: number | undefined;
    let wasVisible = false;
    const measure = () => {
      frame = undefined;
      if (doc.visibilityState !== 'visible' || !atVisibleFloor(tail, flow, scroller, composer)) { wasVisible = false; return; }
      if (!wasVisible) { wasVisible = true; schedule(); return; }
      acknowledge(sessionId, seq);
    };
    function schedule() { frame ??= win!.requestAnimationFrame(measure); }
    function visibilityChanged() { wasVisible = false; schedule(); }
    function drawerTransition(event: Event) {
      const target = event.target;
      if (target instanceof Element && target.matches('[data-sidebar-mask]')) schedule();
    }
    scroller.addEventListener('scroll', schedule, { passive: true });
    doc.addEventListener('visibilitychange', visibilityChanged);
    // Dismissing an overlay can uncover the same geometry without any resize.
    doc.addEventListener('click', schedule, true);
    doc.addEventListener('keyup', schedule, true);
    doc.addEventListener('transitionend', drawerTransition, true);
    doc.addEventListener('transitioncancel', drawerTransition, true);
    const resized = new ResizeObserver(schedule);
    resized.observe(flow);
    resized.observe(scroller);
    if (composer) resized.observe(composer);
    const intersected = new IntersectionObserver(schedule, { root: scroller });
    intersected.observe(tail);
    schedule();
    return () => {
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      doc.removeEventListener('visibilitychange', visibilityChanged);
      doc.removeEventListener('click', schedule, true);
      doc.removeEventListener('keyup', schedule, true);
      doc.removeEventListener('transitionend', drawerTransition, true);
      doc.removeEventListener('transitioncancel', drawerTransition, true);
      resized.disconnect();
      intersected.disconnect();
    };
  }, [acknowledge, enabled, home, open, seq, sessionId]);

  return enabled && open && home ? <span ref={ref} aria-hidden="true"
    style={{ position: 'absolute', width: 0, height: 0, pointerEvents: 'none' }} /> : null;
}

export function registerReadAtTail(ctx: Context, tree: TreeStore): void {
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'dsh-workbench:read-at-tail',
    inject: () => ({ hooks: { tree }, acknowledge(id: SessionId, seq: number) {
      // A frame queued by the old slot must not consume a newly selected or hidden chat.
      if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null
        || (ctx.sessions.list.getSnapshot().byId[id]?.retainedBy.mainView ?? 0) === 0) return;
      tree.update(state => acknowledgeRenderedReply(state, id, seq));
    } }),
  }, ReadAtTail));
}
