import { createElement, type ComponentType, type ReactNode } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionPendingInteractionBase } from '@deepseek-ai/dsh-client-ui-session/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';

interface NativeUnnamed extends SessionPendingInteractionBase {
  readonly kind: 'question';
  readonly callId: undefined;
  readonly dismissal: 'cancel';
  readonly review: undefined;
  readonly questions: readonly { readonly intent?: unknown }[];
  getSnapshot(): { readonly closed: boolean };
  subscribe(listener: () => void): () => void;
}
function isNativeUnnamed(value: unknown): value is NativeUnnamed {
  if (typeof value !== 'object' || value === null) return false;
  const carrier = value as Partial<NativeUnnamed>;
  return carrier.kind === 'question' && typeof carrier.key === 'string' && typeof carrier.sessionId === 'string'
    && carrier.callId === undefined && carrier.dismissal === 'cancel' && carrier.review === undefined
    && Array.isArray(carrier.questions) && carrier.questions.length > 0
    && carrier.questions.every(question => question.intent === undefined)
    && typeof carrier.getSnapshot === 'function' && typeof carrier.subscribe === 'function';
}

/**
 * Give a native unnamed ordinary card a display-only pending seat above its
 * original seat. Its native request, carrier, draft key, countdown and answer
 * channel remain untouched. Removing our seat immediately restores the native
 * composer presentation, including during plugin unload.
 */
export function registerUnnamedQuestionCoexist(ctx: Context): () => void {
  let active = true;
  let native: StoredEntry | undefined;
  let dockReady = false;
  let reconciling = false;
  let scheduled = false;
  const records = new Map<string, { carrier: NativeUnnamed; remove(): void; stop(): void }>();
  const relinquished = new WeakSet<object>();
  // Original native ordinary seat=1; plan review=2. Approval=0 already loses
  // to the original ordinary seat. Our unbranded display identity lets the
  // default composer win while leaving every native lifecycle verb unchanged.
  const publish = ctx.uiSession.registerPendingInteraction<SessionPendingInteractionBase>(() => 1.25);
  const findNative = (): StoredEntry | undefined => ctx.slots.entries('conversation.composer').find(entry =>
    entry.locale === 'question' && entry.select !== undefined && entry.store !== undefined && entry.inject !== undefined);
  const release = (key: string): void => {
    const record = records.get(key);
    if (record === undefined) return;
    records.delete(key);
    record.stop();
    record.remove();
  };
  const reconcile = (): void => {
    if (!active || !dockReady || native?.select === undefined) return;
    if (reconciling) {
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => { scheduled = false; reconcile(); });
      }
      return;
    }
    reconciling = true;
    try {
      for (const [key, record] of records) if (record.carrier.getSnapshot().closed) release(key);
      for (const [sessionId, status] of ctx.uiSession.sessionStatus.getSnapshot()) {
        if (status.pendingInteraction?.kind !== 'question') continue;
        const carrier = (native.select as (owner: ComposerChainProps) => unknown)({
          sessionId, session: undefined, pendingInteraction: status.pendingInteraction,
        } as ComposerChainProps);
        if (!isNativeUnnamed(carrier) || carrier.getSnapshot().closed || records.has(carrier.key) || relinquished.has(carrier)) continue;
        const record = { carrier, remove: () => {}, stop: () => {} };
        records.set(carrier.key, record);
        record.stop = carrier.subscribe(() => { if (carrier.getSnapshot().closed) release(carrier.key); });
        record.remove = publish({ key: `workbench:unnamed:${carrier.key}`, kind: 'question', sessionId }, async () => {
          // Only relinquish our display seat. Never delegate the native request,
          // and do not immediately recapture it during synchronous status change.
          relinquished.add(carrier);
          release(carrier.key);
        });
      }
    } finally { reconciling = false; }
  };

  const disposeDock = ctx.slots.inject('conversation.input.dock', () => {
    let installed: StoredEntry | undefined;
    let removeDock: (() => void) | undefined;
    const install = (): void => {
      const entry = findNative();
      if (entry === installed) return;
      dockReady = false;
      removeDock?.();
      removeDock = undefined;
      for (const key of [...records.keys()]) release(key);
      installed = entry;
      native = entry;
      if (!active || entry === undefined) return;
      const Component = entry.component as ComponentType<Record<string, unknown>>;
      type DockProps = Record<string, unknown> & {
        sessionId: string;
        useSessionStatus<T>(select: (state: ReadonlyMap<string, { pendingInteraction?: SessionPendingInteractionBase }>) => T): T;
      };
      const Dock = (props: DockProps): ReactNode => {
        const pending = props.useSessionStatus(state => state.get(props.sessionId)?.pendingInteraction);
        const carrier = [...records.values()].find(record => `workbench:unnamed:${record.carrier.key}` === pending?.key)?.carrier;
        return carrier === undefined ? null : <div data-workbench-question-dock="" data-workbench-unnamed-question-dock="">
          {createElement(Component, { ...props, matched: carrier })}
        </div>;
      };
      const register = ctx.slots.register as unknown as (options: object, component: (props: DockProps) => ReactNode) => () => void;
      // Carry the exact native store AND inject face: its keyed questionCard
      // hook continues observing the original carrier under its original key.
      removeDock = register.call(ctx.slots, {
        name: 'conversation.input.dock', id: 'dsh-workbench:unnamed-question', order: -100,
        locale: entry.locale, store: entry.store, inject: entry.inject,
      }, Dock);
      dockReady = true;
      reconcile();
    };
    const stop = ctx.slots.subscribe('conversation.composer', install);
    install();
    return () => { dockReady = false; stop(); removeDock?.(); };
  });
  const stopStatus = ctx.uiSession.sessionStatus.subscribe(reconcile);
  reconcile();
  const dispose = (): void => {
    if (!active) return;
    active = false;
    stopStatus();
    for (const key of [...records.keys()]) release(key);
    disposeDock();
  };
  ctx.effect(() => dispose);
  return dispose;
}
