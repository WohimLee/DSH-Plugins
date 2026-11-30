import { createElement, type ComponentType, type ReactNode } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionPendingInteractionBase } from '@deepseek-ai/dsh-client-ui-session/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';

import { matchOrdinaryQuestion } from './question-coexist.js';

/** Public, read-only portion of the selector-narrowed PendingQuestion carrier. */
interface QuestionCarrier extends SessionPendingInteractionBase {
  readonly kind: 'question';
  readonly callId: string;
  readonly dismissal: 'hide';
  readonly questions: readonly { readonly intent?: unknown }[];
  readonly review: readonly unknown[] | undefined;
  dismiss(): Promise<void>;
  getSnapshot(): { readonly closed: boolean };
  subscribe(listener: () => void): () => void;
  liveKeys(): readonly string[];
}
interface DockInteraction extends SessionPendingInteractionBase { readonly precedence: number }

function transferable(value: unknown): value is QuestionCarrier {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Partial<QuestionCarrier>;
  return p.kind === 'question' && typeof p.key === 'string' && typeof p.sessionId === 'string'
    && typeof p.callId === 'string' && p.dismissal === 'hide' && p.review === undefined
    && Array.isArray(p.questions) && p.questions.length > 0 && p.questions.every(q => q.intent === undefined)
    && typeof p.dismiss === 'function' && typeof p.getSnapshot === 'function' && typeof p.subscribe === 'function'
    && typeof p.liveKeys === 'function';
}

/**
 * Hide, never cancel, an ordinary keyed native card, and
 * retain its carrier under a different pending-interaction domain. No request,
 * timer, answer or question draft is reimplemented. Approval/plan/legacy decline.
 */
export function registerQuestionCoexist(ctx: Context): () => void {
  const records = new Map<string, { carrier: QuestionCarrier; presentation: QuestionCarrier; order: number; remove(): void; stop(): void }>();
  let nextOrder = 0;
  const drainOrders = new Map<string, number>();
  let revision = 0;
  const listeners = new Set<() => void>();
  const changes = { getSnapshot: () => revision, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; } };
  const changed = (): void => { revision++; for (const fn of [...listeners]) fn(); };
  const declined = new WeakSet<object>();
  let active = true;
  let reconciling = false;
  // Preserve native relative ordering (plan=2 > ordinary=1 > approval=0).
  // A still-native ordinary card must beat our wrapper so newer cards can be
  // discovered and transferred; otherwise the wrapper would mask it forever.
  const publish = ctx.uiSession.registerPendingInteraction<DockInteraction>(interaction => interaction.precedence);
  let scheduled = false;
  const scheduleReconcile = (): void => {
    if (scheduled || !active) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; reconcile(); });
  };
  const findNative = (): StoredEntry | undefined => ctx.slots.entries('conversation.composer').find(e =>
    e.locale === 'question' && e.select !== undefined && e.store !== undefined && e.inject !== undefined);
  const release = (key: string, reveal: boolean): void => {
    const record = records.get(key);
    if (record === undefined) return;
    records.delete(key);
    record.stop();
    record.remove();
    changed();
    if (reveal && !record.carrier.getSnapshot().closed) {
      const panels = ctx.get('userQuestionPanels') as { reveal(sessionId: string, callId: string): boolean } | undefined;
      panels?.reveal(record.carrier.sessionId, record.carrier.callId);
    }
  };
  const reconcile = (): void => {
    if (!active) return;
    if (reconciling) { scheduleReconcile(); return; }
    const native = findNative();
    if (native === undefined) return;
    reconciling = true;
    try {
      for (const [sessionId, status] of ctx.uiSession.sessionStatus.getSnapshot()) {
        const carrier = matchOrdinaryQuestion(native, { sessionId, session: undefined, pendingInteraction: status.pendingInteraction } as ComposerChainProps);
        if (!transferable(carrier) || declined.has(carrier) || carrier.getSnapshot().closed) { drainOrders.delete(sessionId); continue; }
        // Native tool-row reveal may republish an already transferred carrier;
        // refresh its wrapper order and hide that seat again, without a new draft.
        const explicitReveal = records.has(carrier.key);
        if (explicitReveal) release(carrier.key, false);
        // A native burst drains newest first. Preserve that order, but an
        // explicit re-publication of an existing carrier always becomes newest.
        const drainOrder = drainOrders.get(sessionId);
        const order = explicitReveal || drainOrder === undefined ? ++nextOrder : drainOrder - 0.000001;
        drainOrders.set(sessionId, order);
        const wrapper = { key: `workbench:${carrier.key}`, kind: 'question', sessionId, precedence: 0.5 + 0.25 * order / (order + 1) };
        // The Close button now withdraws our dock/domain, not the already-hidden
        // native seat. Bind all other methods to the original branded carrier.
        const presentation = new Proxy(carrier, { get(target, property) {
          if (property === 'dismiss') return async () => { release(target.key, false); };
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        } });
        const record = { carrier, presentation, order, remove: () => {}, stop: () => {} };
        records.set(carrier.key, record);
        record.stop = carrier.subscribe(() => { if (carrier.getSnapshot().closed) release(carrier.key, false); });
        record.remove = publish(wrapper, async () => { release(carrier.key, true); });
        changed();
        // Hiding retains the original request and its native countdown/draft.
        void carrier.dismiss().then(scheduleReconcile, () => {
          if (records.get(carrier.key) !== record) return;
          declined.add(carrier);
          release(carrier.key, true);
        });
      }
    } finally { reconciling = false; }
  };

  // The public registry metadata is render-erased. Delegating the component and
  // its original store/inject together restores that exact framework-owned face.
  // Do NOT copy `children`: the generic question branch renders no child slots.
  const disposeDock = ctx.slots.inject('conversation.input.dock', () => {
    let installed: StoredEntry | undefined;
    let removeDock: (() => void) | undefined;
    const install = (): void => {
      const native = findNative();
      if (native === installed) return;
      removeDock?.();
      removeDock = undefined;
      installed = native;
      for (const key of [...records.keys()]) release(key, false);
      if (native === undefined || !active) return;
      const Component = native.component as ComponentType<Record<string, unknown>>;
      type DockProps = Record<string, unknown> & {
        sessionId: string;
        useSessionStatus<T>(select: (state: ReadonlyMap<string, { pendingInteraction?: SessionPendingInteractionBase }>) => T): T;
        useCoexistRevision<T>(select: (revision: number) => T): T;
      };
      const Dock = (props: DockProps): ReactNode => {
        props.useCoexistRevision(value => value);
        const pending = props.useSessionStatus(s => s.get(props.sessionId)?.pendingInteraction);
        const carrier = [...records.values()].find(r => `workbench:${r.carrier.key}` === pending?.key)?.presentation;
        return carrier === undefined ? null : <div data-workbench-question-dock="">
          {createElement(Component, { ...props, matched: carrier })}
        </div>;
      };
      const register = ctx.slots.register as unknown as (options: object, component: (props: DockProps) => ReactNode) => () => void;
      removeDock = register.call(ctx.slots, { name: 'conversation.input.dock', id: 'dsh-workbench:ordinary-question', order: -100,
        locale: native.locale, store: native.store, inject: (...args: never[]) => {
          const face = native.inject?.(...args) ?? {};
          return { ...face, hooks: { ...(face.hooks as object | undefined), coexistRevision: changes } };
        } }, Dock);
      reconcile();
    };
    const stopNative = ctx.slots.subscribe('conversation.composer', install);
    install();
    return () => { stopNative(); removeDock?.(); };
  });
  const stopStatus = ctx.uiSession.sessionStatus.subscribe(reconcile);
  reconcile();
  const dispose = (): void => {
    if (!active) return;
    active = false;
    stopStatus();
    // Restore oldest first so the most recent native card wins its equal-
    // precedence seat again, matching the pre-transfer visible question.
    for (const record of [...records.values()].sort((a, b) =>
      a.order - b.order)) release(record.carrier.key, true);
    disposeDock();
  };
  ctx.effect(() => dispose);
  return dispose;
}
