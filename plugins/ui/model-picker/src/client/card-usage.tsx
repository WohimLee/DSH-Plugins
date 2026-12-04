import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useId, useState } from 'react';
import { routeName, type ProviderGroup } from './model.js';
import { usageDetails, usagePercent, type ReadUsage, type Usage } from './usage.js';

type UsageProps = PropsLocale<'modelPicker'> & {
  language: string; readUsage: ReadUsage; refresh: number; name: string; unavailable: string;
  cached: Map<string, Usage>; usageRevision: number; preferred?: string; selectAccount: (id: string) => void;
};

export function CardUsage({ group, accountNames, includeDeepSeekAccount, ...props }:
UsageProps & { group?: ProviderGroup; accountNames?: readonly { id: string; name: string }[]; includeDeepSeekAccount: boolean }) {
  const accounts = group?.routes.map(route => ({
    id: route.id,
    name: accountNames?.find(account => account.id === route.id)?.name ?? routeName(route, props.t),
  })) ?? [];
  if (includeDeepSeekAccount && !accounts.some(account => account.id === 'deepseek-account')) {
    accounts.unshift({ id: 'deepseek-account', name: props.t('deepseekAccount') });
  }
  const account = accounts.find(account => account.id === props.preferred)
    ?? accounts.find(account => account.id === 'deepseek-account') ?? accounts[0];

  return <div className="dsh-connection-usage-controls">
    {accounts.length > 1 && <select aria-label={props.t('accountFor', { name: props.name })}
      value={account.id} title={account.name} onChange={event => props.selectAccount(event.currentTarget.value)}>
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select>}
    <UsageRing key={`${account?.id}:${props.usageRevision}:${props.refresh}`} provider={account?.id} {...props} />
  </div>;
}

function UsageRing({ provider, name, readUsage, refresh, t, language, unavailable, cached }: UsageProps & { provider?: string }) {
  const id = useId();
  const [usage, setUsage] = useState<Usage | undefined>(() => provider ? cached.get(provider) : undefined);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'unsupported'>(provider ? 'loading' : 'unsupported');

  useEffect(() => {
    if (!provider) return;
    const controller = new AbortController();
    setStatus('loading');
    void readUsage(provider, controller.signal).catch(() => ({ status: 'error' } as const)).then(result => {
      if (controller.signal.aborted) return;
      if (result.status === 'ready') setUsage(result.value);
      setStatus(result.status);
    });
    return () => controller.abort();
  }, [provider, readUsage, refresh]);

  const percent = usage ? usagePercent(usage) : undefined;
  const details = usage ? usageDetails(usage, t, language) : [];
  const lines = [...(details.length ? details : [status === 'loading' ? t('loading') : unavailable]),
    ...(usage && status !== 'ready' ? [t(status === 'loading' ? 'usageUpdating' : 'usageStale')] : []),
    ...(status === 'error' ? [t('usageRefreshFailed')] : [])];

  const summary = usage ? usageDetails(usage, t, language, false)[0] ?? unavailable : lines[0];

  return <div className="dsh-connection-usage" data-usage-state={status}>
    <button type="button" className="dsh-connection-usage-button" aria-label={t('usageFor', { name })}
      aria-describedby={id} data-remaining={percent}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle className="dsh-connection-usage-track" cx="10" cy="10" r="8" />
        {percent !== undefined && percent > 0 && <circle className="dsh-connection-usage-arc"
          cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${percent} 100`} />}
      </svg>
      <span>{summary}{usage && status !== 'ready' && <small className="dsh-usage-freshness"> · {t(status === 'loading' ? 'usageUpdating' : 'usageStale')}</small>}</span>
    </button>
    <div id={id} className="dsh-connection-usage-tooltip" role="tooltip">
      {lines.map((line, index) => <span key={index}>{line}</span>)}
    </div>
  </div>;
}
