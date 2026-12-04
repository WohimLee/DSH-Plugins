import type { UsageResult } from '../remote.js';
import type { ReadUsage, Usage } from './usage.js';

export const refreshTimeout = 20_000;
export type ReadPhase = 'pending' | 'success' | 'error' | 'unsupported' | 'unconfirmed';
export type RefreshPhase = 'loading' | 'success' | 'partial' | 'failed';

/** CLI/platform logins and Qoder PAT replacement can change identity under one route ID. */
export function stableUsageAccount(provider: string): boolean {
  return /^(?:codex-account-|deepseek-api-account-)/.test(provider);
}

/** Only the finite set captured at refresh start participates in its result. */
export function refreshPhase(results: Readonly<Record<string, ReadPhase>>): RefreshPhase {
  const states = Object.values(results);
  if (states.some(state => state === 'pending')) return 'loading';
  const failed = states.filter(state => state === 'error' || state === 'unconfirmed').length;
  if (!failed) return 'success';
  return states.some(state => state === 'success') ? 'partial' : 'failed';
}

/** Bound even APIs without cancellation; late results cannot commit through this promise. */
export function bounded<T>(read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal,
  timeout = refreshTimeout): Promise<T> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    const finish = (error: boolean, value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) { controller.abort(); reject(value); }
      else resolve(value as T);
    };
    const abort = () => finish(true, new Error('Cancelled'));
    const timer = setTimeout(() => finish(true, new Error('Timed out')), timeout);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    Promise.resolve().then(() => { controller.signal.throwIfAborted(); return read(controller.signal); }).then(
      value => finish(false, value), error => finish(true, error));
  });
}

/** Per-load deduplication. Aborting a view does not abort another view's shared read. */
export function usageReader(read: ReadUsage, values: Map<string, Usage>, signal: AbortSignal,
  allowed: (provider: string) => boolean = () => true): ReadUsage {
  const pending = new Map<string, Promise<UsageResult>>();
  return (provider, viewSignal) => {
    if (viewSignal.aborted || signal.aborted) return Promise.resolve({ status: 'error' });
    let promise = pending.get(provider);
    if (!promise) {
      promise = bounded(inner => read(provider, inner), signal).catch((): UsageResult => ({ status: 'error' }))
        .then(result => {
          if (signal.aborted || !allowed(provider)) return { status: 'error' } as const;
          if (result.status === 'ready' && stableUsageAccount(provider)) values.set(provider, result.value);
          return result;
        });
      pending.set(provider, promise);
    }
    return promise;
  };
}
