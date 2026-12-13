import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type { ModelPickerConnectionCard, PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodexApiChange } from '../remote.js';
import { groupProviders } from './model.js';
import { ConnectionRow, ProviderIcon, RemoveProviderDialog } from './connection-card.js';
import { ApiAccounts, CodexDesktopAccounts, DesktopDetection } from './connection-setup.js';
import { CardUsage } from './card-usage.js';
import { ManagementIcon } from './icons.js';
import { createReadUsage } from './usage.js';
import { empty, type ManagementCache, type Snapshot } from './management-cache.js';
import { bounded, refreshPhase, refreshTimeout, stableUsageAccount, usageReader, type ReadPhase } from './refresh-state.js';

type Props = PropsLocale<'modelPicker'> & PropsRenderSlots<'modelPicker.connections'> & { ctx: Context; language: string; cache: ManagementCache };
type Translate = PropsLocale<'modelPicker'>['t'];
type Groups = ReturnType<typeof groupProviders>;
type Method = 'desktop' | 'api';
type Page = { kind: 'overview' } | { kind: 'provider'; id: string };
type Setup = { id: string; method: Method; initialCount: number | undefined; from: Page };
const known = new Map([['codex', 'Codex'], ['qoder', 'Qoder'], ['grok', 'Grok'], ['deepseek', 'DeepSeek']]);
const methods = ['desktop', 'api'] as const;
const defaultPage: Page = { kind: 'overview' };
const coreReads = ['catalog', 'connection', 'desktop', 'api', 'account', 'deepseek'] as const;

function modelLabel(t: Translate, count: number) {
  return t(count === 1 ? 'modelCountOne' : 'modelCount', { count });
}

function countModels(group: Groups[number]) {
  return new Set(group.routes.flatMap(route => route.models.map(model => model.id))).size;
}

function RegisterConnection({ card, report, remove }: {
  card: ModelPickerConnectionCard;
  report: (card: ModelPickerConnectionCard) => void;
  remove: (id: string) => void;
}) {
  useEffect(() => { report(card); }, [card, report]);
  useEffect(() => () => remove(card.id), [card.id, remove]);
  return null;
}

function MethodHeading({ method, t }: { method: Method; t: Translate }) {
  return <div className="dsh-method-heading">
    <span className="dsh-method-icon"><ManagementIcon name={method === 'desktop' ? 'desktop' : 'key'} /></span>
    <div><h2>{t(method)}</h2><p>{t(method === 'desktop' ? 'desktopDescription' : 'apiDescription')}</p></div>
  </div>;
}

export function ModelManagement({ ctx, t, renderSlot, language, cache }: Props) {
  const [snapshot, setSnapshot] = useState(cache.snapshot);
  useEffect(() => {
    cache.activeViews++;
    return () => { cache.activeViews--; };
  }, [cache]);
  const [results, setResults] = useState<Record<string, ReadPhase>>(() => Object.fromEntries(coreReads.map(key => [key, 'pending'])));
  const [starting, setStarting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [hostRevision, setHostRevision] = useState(0);
  const [preferred, setPreferred] = useState(() => new Map(cache.preferred));
  const [usageRevision, setUsageRevision] = useState(cache.usageRevision);
  const [completedAt, setCompletedAt] = useState<number>();
  const [manual, setManual] = useState(false);
  const phase = starting ? 'loading' : refreshPhase(results);
  const checking = phase === 'loading';
  const [page, setPage] = useState<Page>(defaultPage);
  const [setup, setSetup] = useState<Setup>();
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [contributions, setContributions] = useState<ReadonlyMap<string, ModelPickerConnectionCard>>(new Map());
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef(false);
  const pendingCatalog = useRef<string>(undefined);
  const setupStarted = useRef(false);
  const load = useMemo(() => new AbortController(), [ctx, refresh, hostRevision]);
  const loadRef = useRef(load);
  loadRef.current = load;
  const readUsage = useMemo(() => {
    const version = cache.usageRevision;
    return usageReader(createReadUsage(ctx), cache.usage, load.signal, provider =>
      (stableUsageAccount(provider) || version === cache.usageRevision)
      && (provider === 'deepseek-account' ? cache.snapshot.deepseekSignedIn
        : cache.snapshot.groups.some(group => group.routes.some(route => route.id === provider))));
  }, [ctx, cache, load, usageRevision]);
  const usageReadRef = useRef(readUsage);
  usageReadRef.current = readUsage;
  const delayedUsage = useRef(new Set<string>());
  const scope = useRef<{ providers: string[]; usage: string[] }>({ providers: [], usage: [] });
  const scopeNames = useRef<Record<string, string>>({});
  const refreshConnections = useCallback(() => {
    // Successful account mutations invalidate old DTOs before a new read can render them.
    loadRef.current.abort();
    cache.clear();
    setSnapshot(empty);
    setPreferred(new Map());
    scope.current = { providers: [], usage: [] };
    setStarting(true);
    setManual(false);
    setRefresh(value => value + 1);
  }, [cache]);

  const checkConnections = useCallback(() => {
    // Entering a setup screen is discovery, not an account mutation. Keep the
    // existing configuration component mounted so its in-progress draft survives.
    scope.current = { providers: [], usage: [] };
    setStarting(true); setManual(false); setRefresh(value => value + 1);
  }, []);

  const report = useCallback((card: ModelPickerConnectionCard) => {
    setContributions(cards => cards.get(card.id) === card ? cards : new Map(cards).set(card.id, card));
  }, []);
  const remove = useCallback((id: string) => {
    setContributions(cards => {
      if (!cards.has(id)) return cards;
      const next = new Map(cards);
      next.delete(id);
      return next;
    });
  }, []);
  const slot = useMemo(() => renderSlot('modelPicker.connections', {
    renderCard: card => <RegisterConnection key={card.id} {...{ card, report, remove }} />,
    refresh,
  }), [renderSlot, refresh, report, remove]);

  useEffect(() => {
    const initial: Record<string, ReadPhase> = Object.fromEntries(coreReads.map(key => [key, 'pending']));
    for (const id of scope.current.providers) initial[`provider:${id}`] = 'pending';
    for (const id of scope.current.usage) initial[`usage:${id}`] = 'pending';
    setResults(initial);
    setStarting(false);
    setCompletedAt(undefined);
    const complete = (key: string, value: ReadPhase) => {
      if (load.signal.aborted) return;
      setResults(previous => previous[key] !== 'pending' ? previous : { ...previous, [key]: value });
    };
    const patch = (value: Partial<Snapshot>) => {
      if (load.signal.aborted) return;
      cache.snapshot = { ...cache.snapshot, ...value };
      const allowed = new Set(cache.snapshot.groups.flatMap(group => group.routes.map(route => route.id)));
      if (cache.snapshot.deepseekSignedIn) allowed.add('deepseek-account');
      for (const id of cache.usage.keys()) if (!allowed.has(id)) cache.usage.delete(id);
      for (const [id, account] of cache.preferred) if (!allowed.has(account)) cache.preferred.delete(id);
      setSnapshot(cache.snapshot);
    };
    const taskPending = new Set<string>();
    const taskDirty = new Set<string>();
    const task = async <T,>(key: string, read: (signal: AbortSignal) => Promise<T>,
      apply: (result: T) => ReadPhase) => {
      if (load.signal.aborted) return;
      if (taskPending.has(key)) { taskDirty.add(key); return; }
      taskPending.add(key);
      try {
        const value = await bounded(read, load.signal);
        if (!load.signal.aborted) complete(key, apply(value));
      } catch {
        if (load.signal.aborted) return;
        if (key === 'catalog') patch({ catalogError: true });
        complete(key, 'error');
      } finally {
        taskPending.delete(key);
        if (taskDirty.delete(key) && !load.signal.aborted) void task(key, read, apply);
      }
    };
    let catalogPending = false;
    let catalogDirty = false;
    const readCatalog = () => {
      if (load.signal.aborted) return;
      if (catalogPending) { catalogDirty = true; return; }
      catalogPending = true;
      void task('catalog', () => ctx.remote.models.catalog(), result => {
        if (!result.ok) { patch({ catalogError: true }); return 'error'; }
        patch({ groups: groupProviders(result.value.groups.filter(group => group.models.length > 0)),
          failures: result.value.failures, catalogError: false });
        return result.value.failures.length ? 'error' : 'success';
      }).finally(() => {
        catalogPending = false;
        if (catalogDirty && !load.signal.aborted) { catalogDirty = false; readCatalog(); }
      });
    };
    readCatalog();
    const readBasics = () => {
    void task('connection', () => ctx.remote.dshModelPickerUsage.codexConnection(), result => {
      if (!result.ok) return 'error';
      patch({ codex: result.value });
      return result.value === null ? 'unsupported' : 'success';
    });
    void task('desktop', signal => ctx.remote.dshModelPickerUsage.codexDesktop(signal), result => {
      if (!result.ok) return 'error';
      patch({ codexDesktop: result.value });
      return result.value === null ? 'unsupported' : 'success';
    });
    void task('api', signal => ctx.remote.dshModelPickerUsage.codexApi(signal), result => {
      if (!result.ok) return 'error';
      patch({ codexApi: result.value });
      return result.value === null ? 'unsupported' : 'success';
    });
    void task('account', async () => ctx.get('remote.account')?.getState(), result => {
      if (!result) return 'unsupported';
      if (!result.ok) return 'error';
      patch({ deepseekSignedIn: result.value?.status === 'credential-stored' });
      return 'success';
    });
    void task('deepseek', signal => ctx.remote.dshModelPickerUsage.deepSeekApi(signal), result => {
      if (!result.ok) return 'error';
      patch({ deepseekApi: result.value });
      return result.value === null ? 'unsupported' : 'success';
    });
    };
    readBasics();
    delayedUsage.current.clear();
    for (const id of scope.current.usage) {
      // Qoder's explicit connection probe emits models-updated even for the same
      // identity. Read its frozen Usage selection after that probe, using the
      // latest independent reader, rather than inevitably failing the old one.
      if ((id === 'qoder' || id.startsWith('qoder-account-')) && scope.current.providers.includes('qoder')
        && contributions.get('qoder')?.refreshState) {
        delayedUsage.current.add(id);
        continue;
      }
      void readUsage(id, load.signal).then(result => complete(`usage:${id}`,
        result.status === 'ready' ? 'success' : result.status === 'unsupported' ? 'unsupported' : 'error'));
    }
    // Contributions without cancellation/terminal reporting cannot keep a refresh spinning forever.
    const deadline = setTimeout(() => {
      if (load.signal.aborted) return;
      setResults(previous => Object.fromEntries(Object.entries(previous).map(([key, value]) =>
        [key, value === 'pending' ? 'error' : value])));
    }, refreshTimeout);
    let catalogTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleCatalog = () => {
      // The Host may have changed a default CLI/platform identity under the same route.
      // This starts an independent Usage load, not a new/extended global refresh.
      setUsageRevision(cache.usageRevision);
      if (catalogTimer) return;
      catalogTimer = setTimeout(() => { catalogTimer = undefined; readCatalog(); readBasics(); }, 60);
    };
    const disposers = [
      ctx.remote.$on('llm/adapters-updated', scheduleCatalog),
      ctx.remote.$on('llm/models-updated', scheduleCatalog),
      ctx.on('connection/reset', () => {
        load.abort(); cache.clear(); setSnapshot(empty); setPreferred(new Map()); setContributions(new Map());
        scope.current = { providers: [], usage: [] }; setManual(false); setStarting(true);
        setHostRevision(value => value + 1);
      }),
    ];
    return () => {
      load.abort(); clearTimeout(deadline); clearTimeout(catalogTimer);
      for (const dispose of disposers) dispose();
    };
  // Usage identity changes load independently and never expand this finite epoch.
  }, [ctx, cache, load]);

  useEffect(() => {
    setResults(previous => {
      let next = previous;
      for (const id of scope.current.providers) {
        const key = `provider:${id}`;
        if (previous[key] !== 'pending') continue;
        const card = contributions.get(id);
        const state = card?.refreshState;
        const value = !card || !state ? 'unconfirmed'
          : state.revision === refresh && state.phase !== 'pending' ? state.phase : undefined;
        if (value) next = { ...next, [key]: value };
      }
      return next;
    });
    const qoder = contributions.get('qoder')?.refreshState;
    if (qoder?.revision === refresh && qoder.phase !== 'pending') {
      for (const id of delayedUsage.current) {
        delayedUsage.current.delete(id);
        void usageReadRef.current(id, load.signal).then(result => {
          if (load.signal.aborted) return;
          setResults(previous => previous[`usage:${id}`] !== 'pending' ? previous : { ...previous,
            [`usage:${id}`]: result.status === 'ready' ? 'success' : result.status === 'unsupported' ? 'unsupported' : 'error' });
        });
      }
    }
  }, [contributions, refresh, load]);

  useEffect(() => {
    if (!checking) setCompletedAt(previous => previous ?? Date.now());
  }, [checking]);

  const cards = new Map<string, ModelPickerConnectionCard>(contributions);
  for (const [id, card] of cards) {
    const routes = snapshot.groups.find(group => group.id === id)?.routes;
    if (routes?.length && card.connection && !card.connection.connected
      && (card.refreshState?.phase === 'pending' || card.refreshState?.phase === 'error')) {
      // The cached catalog is last-known connection evidence, not a fresh sign-in result.
      cards.set(id, { ...card, status: t(card.refreshState.phase === 'pending' ? 'checkingConnection' : 'connectionFailed'),
        tone: 'neutral', connection: { ...card.connection, connected: true, accountCount: routes.length } });
    }
  }
  const codexModels = snapshot.groups.find(group => group.id === 'codex');
  const deepseekModels = snapshot.groups.find(group => group.id === 'deepseek');
  const signedInCodex = snapshot.codexDesktop?.accounts.filter(account => account.signedIn).length ?? Number(snapshot.codex === true);
  const boundCodexApi = snapshot.codexApi?.accounts.filter(account => account.connected).length ?? 0;
  const codexConnected = signedInCodex + boundCodexApi > 0 || !!codexModels;
  const deepseekDesktop = snapshot.deepseekSignedIn || !!deepseekModels?.routes.some(route => route.id === 'deepseek-account');
  const deepseekDefault = !!deepseekModels?.routes.some(route => route.id === 'deepseek-official');
  const boundDeepSeekApi = snapshot.deepseekApi?.accounts.filter(account => account.connected).length ?? 0;

  async function changeCodexApi(change: CodexApiChange, signal: AbortSignal) {
    const result = await ctx.remote.dshModelPickerUsage.changeCodexApi(change, signal);
    return result.ok ? result.value : 'unavailable';
  }
  async function changeDeepSeekApi(change: CodexApiChange, signal: AbortSignal) {
    const result = await ctx.remote.dshModelPickerUsage.changeDeepSeekApi(change, signal);
    return result.ok ? result.value : 'unavailable';
  }

  const managedCodexDesktop = snapshot.codexDesktop?.accounts.filter(account => account.removable) ?? [];
  const managedCodexApi = snapshot.codexApi?.canManage ? snapshot.codexApi.accounts : [];
  const managedDeepSeekApi = snapshot.deepseekApi?.canManage ? snapshot.deepseekApi.accounts : [];

  cards.set('codex', {
    id: 'codex', name: 'Codex', action: t('viewConnection'),
    status: t(codexConnected ? 'connected' : 'codexDisconnected'),
    tone: codexConnected ? 'ready' : 'warning',
    description: signedInCodex ? t('codexLocal') : undefined,
    hasExternalConnection: snapshot.codexDesktop
      ? snapshot.codexDesktop.accounts.some(account => !account.removable && account.signedIn)
      : snapshot.codex === true,
    removeConnection: managedCodexDesktop.length + managedCodexApi.length > 0 ? async () => {
      const results = await Promise.allSettled([
        ...managedCodexDesktop.map(account => ctx.remote.dshModelPickerUsage.changeCodexDesktop(
          { kind: 'remove', provider: account.provider })),
        ...managedCodexApi.map(account => ctx.remote.dshModelPickerUsage.changeCodexApi(
          { kind: 'remove', provider: account.provider })),
      ]);
      return results.every(result => result.status === 'fulfilled' && result.value.ok
        && (result.value.value === 'ok' || result.value.value === 'notFound'));
    } : undefined,
    footer: codexModels ? modelLabel(t, countModels(codexModels)) : undefined,
    details: null,
    connection: {
      connected: codexConnected,
      accountCount: signedInCodex + boundCodexApi,
      desktop: <CodexDesktopAccounts {...{ ctx, t, checking }} refresh={refreshConnections}
        state={snapshot.codexDesktop} legacy={snapshot.codex} />,
      api: <ApiAccounts {...{ t }} state={snapshot.codexApi} change={changeCodexApi} refresh={refreshConnections}
        keyLabel={t('openaiApiKey')} />,
      setup: {
        desktop: snapshot.codexDesktop?.canManage ? <CodexDesktopAccounts {...{ ctx, t, checking }} refresh={refreshConnections}
          state={snapshot.codexDesktop} legacy={snapshot.codex} configure onBusy={setChanging} /> : undefined,
        api: snapshot.codexApi?.canManage ? <ApiAccounts {...{ t }} state={snapshot.codexApi} change={changeCodexApi}
          refresh={refreshConnections} keyLabel={t('openaiApiKey')} configure onBusy={setChanging} /> : undefined,
      },
    },
  });
  cards.set('deepseek', {
    id: 'deepseek', name: 'DeepSeek', action: t('viewConnection'), status: t('providerAvailable'), tone: 'ready',
    footer: deepseekModels ? modelLabel(t, countModels(deepseekModels)) : undefined,
    hasExternalConnection: deepseekDesktop || deepseekDefault,
    removeConnection: managedDeepSeekApi.length > 0 ? async () => {
      const results = await Promise.allSettled(managedDeepSeekApi.map(account => ctx.remote.dshModelPickerUsage.changeDeepSeekApi(
        { kind: 'remove', provider: account.provider })));
      return results.every(result => result.status === 'fulfilled' && result.value.ok
        && (result.value.value === 'ok' || result.value.value === 'notFound'));
    } : undefined,
    details: null,
    connection: {
      connected: deepseekDesktop || deepseekDefault || boundDeepSeekApi > 0,
      accountCount: Number(deepseekDesktop) + Number(deepseekDefault) + boundDeepSeekApi,
      desktop: <div className="dsh-connection-method-content">
        <DesktopDetection installed={null} signedIn={deepseekDesktop} t={t} />
        {deepseekDesktop && <strong>{t('deepseekAccount')}</strong>}
        <p>{t(deepseekDesktop ? 'deepseekNativeAccount' : 'deepseekNativeSignIn')}</p>
      </div>,
      api: <>
        {deepseekDefault && <div className="dsh-connection-method-content">
          <strong>{t('deepseekDefaultKey')}</strong><p>{t('deepseekExistingKey')}</p>
        </div>}
        {snapshot.deepseekApi && (snapshot.deepseekApi.accounts.length > 0 || !deepseekDefault) && <ApiAccounts {...{ t }}
          state={snapshot.deepseekApi} change={changeDeepSeekApi} refresh={refreshConnections} keyLabel={t('apiKey')} />}
      </>,
      setup: { api: snapshot.deepseekApi?.canManage ? <ApiAccounts {...{ t }} state={snapshot.deepseekApi}
        change={changeDeepSeekApi} refresh={refreshConnections} keyLabel={t('apiKey')} configure onBusy={setChanging} /> : undefined },
    },
  });

  for (const group of snapshot.groups) {
    if (cards.has(group.id)) continue;
    cards.set(group.id, {
      id: group.id, name: group.name, action: t('viewConnection'), status: t('providerAvailable'), tone: 'ready',
      footer: modelLabel(t, countModels(group)),
      details: null,
      connection: { connected: true, accountCount: group.routes.length },
    });
  }
  const providers = new Map(known);
  for (const card of cards.values()) providers.set(card.id, card.name);
  const connected = [...providers.keys()].filter(id => {
    const card = cards.get(id);
    return card && (card.connection?.connected ?? card.tone === 'ready');
  });
  const key = setup ? 'add' : page.kind === 'overview' ? 'overview' : page.id;
  const currentConnected = page.kind !== 'provider' || connected.includes(page.id);
  const visibleCard = page.kind === 'provider' ? cards.get(page.id) : undefined;
  const visibleGroup = visibleCard && snapshot.groups.find(group => group.id === visibleCard.id);
  const removingCard = removing ? cards.get(removing) : undefined;
  const adding = setup ? cards.get(setup.id) : undefined;
  const setupBusy = !!setup && (changing || adding?.connection?.busy === true);
  const addedCount = adding?.connection?.accountCount ?? (adding?.tone === 'ready' ? 1 : undefined);
  const setupId = setup?.id;
  const setupMethod = setup?.method;

  function startRefresh() {
    if (checking) return;
    const ids = page.kind === 'provider' ? [page.id] : connected;
    scope.current = {
      providers: ids.filter(id => contributions.has(id)),
      usage: ids.flatMap(id => {
        const routes = snapshot.groups.find(group => group.id === id)?.routes.map(route => route.id) ?? [];
        if (id === 'deepseek' && snapshot.deepseekSignedIn && !routes.includes('deepseek-account')) routes.unshift('deepseek-account');
        const selected = preferred.get(id);
        const account = selected && routes.includes(selected) ? selected
          : routes.find(route => route === 'deepseek-account') ?? routes[0];
        return account ? [account] : [];
      }),
    };
    scopeNames.current = {};
    for (const id of ids) {
      scopeNames.current[`provider:${id}`] = providers.get(id) ?? id;
      for (const route of snapshot.groups.find(group => group.id === id)?.routes ?? []) {
        scopeNames.current[`usage:${route.id}`] = `${providers.get(id) ?? id} · ${t('usage')}`;
      }
    }
    scopeNames.current['usage:deepseek-account'] = `DeepSeek · ${t('usage')}`;
    setManual(true);
    setStarting(true);
    setRefresh(value => value + 1);
  }

  function navigate(next: Page) {
    pendingFocus.current = true;
    setPage(next);
    setSetup(undefined);
  }

  function openSetup(id?: string, method: Method = 'desktop') {
    const provider = id ?? [...providers.keys()].find(item => !connected.includes(item) && cards.has(item))
      ?? [...providers.keys()].find(item => !connected.includes(item)) ?? 'codex';
    const card = cards.get(provider);
    pendingFocus.current = true;
    setupStarted.current = false;
    setSetup({ id: provider, method, initialCount: card?.connection?.accountCount ?? (connected.includes(provider) ? 1 : 0), from: page });
  }

  useEffect(() => {
    if (setupId && setupId !== 'grok' && setupMethod === 'desktop') checkConnections();
  }, [setupId, setupMethod, checkConnections]);

  useEffect(() => {
    if (setup && setupStarted.current && addedCount !== undefined && addedCount > (setup.initialCount ?? 0)) {
      pendingFocus.current = true;
      setPage({ kind: 'provider', id: setup.id });
      setSetup(undefined);
    }
  }, [setup, addedCount]);

  useEffect(() => {
    if (!setup && !checking && !currentConnected) {
      pendingFocus.current = true;
      setPage(defaultPage);
    }
  }, [checking, currentConnected, setup]);

  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    if (body.current) body.current.scrollTop = 0;
    const id = pendingCatalog.current;
    pendingCatalog.current = undefined;
    if (id && body.current) {
      const catalog = body.current.querySelector<HTMLDetailsElement>(`[data-model-catalog="${CSS.escape(id)}"]`);
      const summary = catalog?.querySelector('summary');
      if (catalog && summary) {
        catalog.open = true;
        summary.focus();
        return;
      }
    }
    heading.current?.focus();
  }, [key]);

  function providerUsage(id: string, name: string) {
    return <CardUsage group={snapshot.groups.find(group => group.id === id)} {...{ name, readUsage, refresh, t, language }}
      cached={cache.usage} usageRevision={usageRevision} preferred={preferred.get(id)} selectAccount={account => {
        cache.preferred.set(id, account);
        setPreferred(new Map(cache.preferred));
      }}
      accountNames={cards.get(id)?.connection?.accounts}
      includeDeepSeekAccount={id === 'deepseek' && snapshot.deepseekSignedIn}
      unavailable={t(id === 'grok' ? 'usageInXaiConsole' : 'unavailable')} />;
  }

  function methodContent(card: ModelPickerConnectionCard | undefined, method: Method, configuring = false): ReactNode {
    if (!card) return <p>{t('connectionPluginRequired')}</p>;
    return (configuring ? card.connection?.setup?.[method] : undefined) ?? card.connection?.[method]
      ?? (method === 'api' && !card.connection && card.id === 'grok' ? card.details : null)
      ?? <p>{t('unsupportedMethod')}</p>;
  }

  const failedReads = Object.entries(results).filter(([, result]) => result === 'error' || result === 'unconfirmed');
  const readLabels: Record<string, string> = {
    catalog: t('availableCatalog'), connection: `Codex · ${t('signIn')}`, desktop: `Codex · ${t('desktop')}`,
    api: `Codex · ${t('api')}`, account: t('deepseekAccount'), deepseek: `DeepSeek · ${t('api')}`,
    ...scopeNames.current,
  };
  const refreshButton = <button type="button" onClick={startRefresh} disabled={checking}
    data-refreshing={checking ? 'true' : 'false'} aria-busy={checking}>
    <ManagementIcon name="refresh" />{t(checking ? 'refreshing' : 'refreshConnections')}
  </button>;
  const feedback = <div className="dsh-model-refresh-status" data-phase={phase} role="status" aria-live="polite">
    <span>{t(checking ? 'refreshing' : phase === 'success' ? manual ? 'refreshDone' : 'connectionsLoaded'
      : phase === 'partial' ? 'refreshPartial' : 'refreshFailed')}</span>
    {!checking && completedAt && <time dateTime={new Date(completedAt).toISOString()}>
      {t('checkedAt', { time: new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(completedAt) })}
    </time>}
    {manual && <small>{t('refreshScope')}</small>}
    {!checking && failedReads.length > 0 && <p>{t('refreshProblems', { names: failedReads.map(([key, state]) =>
      `${readLabels[key] ?? t('provider')}${state === 'unconfirmed' ? ` (${t('refreshUnconfirmed')})` : ''}`).join(' · ') })}</p>}
  </div>;

  return <main className="dsh-model-management" aria-label={t('management')}>
    <nav className="dsh-model-management-nav" aria-label={t('management')}>
      <h2>{t('models')}</h2>
      <button type="button" disabled={setupBusy} aria-current={key === 'overview' ? 'page' : undefined}
        onClick={() => navigate(defaultPage)}>
        <ManagementIcon name="overview" />{t('overview')}
      </button>
      <button type="button" disabled={setupBusy} aria-current={key === 'add' ? 'page' : undefined}
        onClick={() => { if (!setup) openSetup(); }}>
        <ManagementIcon name="add" />{t('addProvider')}
      </button>
      {connected.length > 0 && <p>{t('providers')}</p>}
      {connected.map(id => <button type="button" key={id} disabled={setupBusy} aria-current={key === id ? 'page' : undefined}
        onClick={() => navigate({ kind: 'provider', id })}>
        <ProviderIcon id={id} />{providers.get(id)}
      </button>)}
    </nav>
    <div className="dsh-model-management-body" ref={body}>
      <div className="dsh-model-management-inner">
        {setup ? <>
          <header className="dsh-model-management-header"><h1 ref={heading} tabIndex={-1}>{t('addProvider')}</h1></header>
          <section className="dsh-connection-setup">
            <div className="dsh-connection-setup-fields">
              <label>{t('provider')}<span className="dsh-setup-select"><select disabled={setupBusy} aria-label={t('provider')} value={setup.id} onChange={event => {
                const id = event.currentTarget.value;
                const card = cards.get(id);
                setupStarted.current = false;
                setSetup({ ...setup, id, initialCount: card?.connection?.accountCount ?? (connected.includes(id) ? 1 : 0) });
              }}>
                {[...providers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select><ManagementIcon name="chevron" /></span></label>
              <label>{t('connectionMethod')}<span className="dsh-setup-select"><select disabled={setupBusy} aria-label={t('connectionMethod')} value={setup.method} onChange={event => {
                const method = event.currentTarget.value === 'api' ? 'api' : 'desktop';
                setupStarted.current = false;
                setSetup({ ...setup, method });
              }}>{methods.map(method => <option key={method} value={method}>{t(method)}</option>)}</select><ManagementIcon name="chevron" /></span></label>
            </div>
            <div className="dsh-connection-setup-method" key={setup.id + ':' + setup.method}
              onSubmitCapture={() => { setupStarted.current = true; }}
              onClickCapture={event => {
                if (event.target instanceof Element && event.target.closest('[data-provider-login]')) setupStarted.current = true;
              }}>
              <h2>{t(setup.method === 'desktop' ? 'desktopDetection' : 'apiConfiguration')}</h2>
              {methodContent(adding, setup.method, true)}
              {!adding?.connection && adding?.details && !(setup.method === 'api' && adding.id === 'grok') && adding.details}
            </div>
            <footer>
              <button type="button" disabled={setupBusy} onClick={() => navigate(setup.from)}>{t('cancel')}</button>
            </footer>
          </section>
        </> : page.kind === 'provider' && visibleCard ? <>
          <header className="dsh-model-management-header dsh-provider-header">
            <div><ProviderIcon id={page.id} /><div>
              <h1 tabIndex={-1} ref={heading}>{visibleCard.name}</h1>
              <p>{t('connectionAccounts')}{visibleCard.footer && <> · {visibleCard.footer}</>}</p>
            </div></div>
            {refreshButton}
          </header>
          {feedback}
          <div className="dsh-connection-method-stack" key={visibleCard.id}>
            <section className="dsh-connection-usage-summary" aria-label={t('usage')}>
              <h2>{t('usage')}</h2>
              {providerUsage(visibleCard.id, visibleCard.name)}
            </section>
            {visibleGroup && <button type="button" className="dsh-model-catalog-jump" onClick={() => {
              pendingCatalog.current = visibleGroup.id;
              navigate(defaultPage);
            }}><ManagementIcon name="layers" />{t('viewAvailableModels')}</button>}
            {methods.map(method => <section className="dsh-connection-method" key={method} aria-label={t(method)}>
              <header><MethodHeading method={method} t={t} />
                {visibleCard.connection?.setup?.[method] && <button type="button" data-emphasis="true"
                  aria-label={t(method === 'desktop' ? 'addDesktopAccount' : 'addApiAccount')}
                  onClick={() => openSetup(visibleCard.id, method)}><ManagementIcon name="add" size={14} />{t('addAccount')}</button>}
              </header>
              {methodContent(visibleCard, method)}
            </section>)}
            {!visibleCard.connection && visibleCard.id !== 'grok' && visibleCard.details}
          </div>
        </> : <>
          <header className="dsh-model-management-header">
            <h1 ref={heading} tabIndex={-1}>{t('management')}</h1>
            {refreshButton}
          </header>
          {feedback}
          <section className="dsh-model-management-section" aria-label={t('desktopConnections')}>
            <h2>{t('desktopConnections')}</h2>
            {connected.length === 0 && <p role="status">{t(checking ? 'checkingConnection' : phase === 'failed' || phase === 'partial' ? 'connectionFailed' : 'noConnections')}</p>}
            {connected.length > 0 && <div className="dsh-connection-list">
              {connected.map(id => {
                const card = cards.get(id)!;
                return <ConnectionRow key={id} {...card} usage={providerUsage(id, card.name)}
                  open={() => navigate({ kind: 'provider', id })}
                  removeLabel={t('remove')} removeName={t('removeProvider', { name: card.name })}
                  removeUnavailable={t('removeUnavailable')}
                  remove={card.removeConnection && !card.connection?.busy ? () => setRemoving(id) : undefined} />;
              })}
            </div>}
          </section>
          <section className="dsh-model-management-section" aria-label={t('availableCatalog')}>
            <h2>{t('availableCatalog')}</h2>
            {snapshot.catalogError && <p role="alert">{t('catalogFailed')}</p>}
            {snapshot.failures.map(failure => <p role="status" key={failure.id}>{failure.name} · {failure.message}</p>)}
            {!snapshot.catalogError && !checking && snapshot.groups.length === 0 && snapshot.failures.length === 0 && <p>{t('empty')}</p>}
            {snapshot.groups.length > 0 && <div className="dsh-model-management-catalog">
              {snapshot.groups.map(group => <details key={group.id} data-model-catalog={group.id}>
                <summary><ManagementIcon name="layers" /><span>{group.name}</span>
                  <span>{modelLabel(t, countModels(group))}</span><ManagementIcon name="chevron" />
                </summary>
                {group.routes.map(route => <div key={route.id} className="dsh-model-management-route">
                  {group.routes.length > 1 && <h3>{route.name}</h3>}
                  <ul>{route.models.map(model => <li key={model.id}>
                    <strong>{model.name}</strong>
                    {model.description && <p>{model.description}</p>}
                    {model.reasoning && <p>{t('effortLevels', { levels: model.reasoning.efforts.map(e => e.name).join(' / ') })}</p>}
                  </li>)}</ul>
                </div>)}
              </details>)}
            </div>}
          </section>
        </>}
      </div>
      {removingCard && <RemoveProviderDialog card={removingCard} t={t} close={removed => {
        setRemoving(undefined);
        if (removed) heading.current?.focus();
      }} refresh={refreshConnections} />}
      <div className="dsh-model-legacy-connections" key={hostRevision} hidden={!setup || !!adding}>{slot}</div>
    </div>
  </main>;
}
