// Synthetic Client-only boundary replacement. Never load in a personal profile.
export function refreshFixture(require) {
  const React = require('react');
  const ok = value => ({ ok: true, value });
  const a = 'codex-account-fixture-a', b = 'codex-account-fixture-b';
  let routeMode = 'named';
  const routeIds = () => routeMode === 'qoder' ? ['qoder'] : [a, b];
  const catalog = tag => ({ default: { provider: routeIds()[0], model: `fixture-${tag}` }, routableProviders: routeIds(),
    groups: routeIds().map((id, index) => ({ id,
      name: id === 'qoder' ? 'Qoder' : `Codex · Fixture ${index ? 'B' : 'A'}`, models: [{ id: `fixture-${tag}`, name: `Fixture ${tag}` }],
    })), failures: [] });
  const values = tag => ({ catalog: catalog(tag), connection: routeMode === 'named',
    desktop: { installed: true, canManage: false, accounts: (routeMode === 'named' ? [a, b] : []).map(provider => ({ provider,
      label: provider === a ? 'Fixture A' : 'Fixture B', signedIn: true, modelCount: 1, removable: false })) },
    api: { canManage: true, accounts: [] }, account: { status: 'signed-out', attempt: null,
      links: { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top-up' } },
    deepseek: { canManage: true, accounts: [] },
  });
  window.__refreshFixtureStage = 'factory';
  return { inject: ['remote', 'slots'], apply(ctx) {
    window.__refreshFixtureStage = 'apply';
    const binding = ctx.inject(['remote.session', 'remote.dshModelPickerUsage', 'remote.account'], ctx => {
      window.__refreshFixtureStage = 'injected';
      let deferred = false, tag = 'initial', serial = 0, cardPhase = 'unsupported';
      const pending = [], events = [], listeners = new Set(), restores = [];
      const call = (key, args, result = false) => {
        const id = ++serial;
        events.push({ id, key, at: performance.now(), provider: args[0], deferred });
        const value = key.startsWith('usage:')
          ? { windows: [{ minutes: 10080, remainingPercent: args[0] === b ? 41 : 73 }] }
          : values(tag)[key];
        const wrap = value => ok(result ? { status: 'ready', value } : value);
        if (!deferred) return Promise.resolve(wrap(value));
        return new Promise((resolve, reject) => pending.push({ id, key, provider: args[0], resolve, reject, value, wrap }));
      };
      const replace = (object, method, key, result = false) => {
        const old = Object.getOwnPropertyDescriptor(object, method);
        Object.defineProperty(object, method, { configurable: true, writable: true,
          value: (...args) => call(key, args, result) });
        restores.push(() => old ? Object.defineProperty(object, method, old) : delete object[method]);
      };
      replace(ctx.remote.session, 'modelCatalog', 'catalog');
      for (const [method, key] of [['codexConnection', 'connection'], ['codexDesktop', 'desktop'],
        ['codexApi', 'api'], ['deepSeekApi', 'deepseek']]) replace(ctx.remote.dshModelPickerUsage, method, key);
      replace(ctx.remote.account, 'getState', 'account');
      replace(ctx.remote.dshModelPickerUsage, 'read', 'usage:read');
      replace(ctx.remote.dshModelPickerUsage, 'readResult', 'usage:readResult', true);
      const bridge = {
        arm(next = 'next') { deferred = true; tag = next; return serial; },
        auto() { deferred = false; },
        snapshot() { return { events, pending: pending.map(({ id, key, provider }) => ({ id, key, provider })) }; },
        release(key, mode = 'success', override, provider, ids) {
          const matches = pending.filter(item => item.key === key && (!provider || provider === item.provider)
            && (!ids || ids.includes(item.id)));
          for (const item of matches) {
            pending.splice(pending.indexOf(item), 1);
            events.push({ id: item.id, key, settled: mode, at: performance.now() });
            if (mode === 'reject') item.reject(new Error('synthetic boundary failure'));
            else if (mode === 'error') item.resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'synthetic failure' } });
            else if (mode === 'unsupported') item.resolve(ok({ status: 'unsupported' }));
            else item.resolve(override === undefined ? item.wrap(item.value) : ok(override));
          }
          return matches.length;
        },
        card(phase) { cardPhase = phase; for (const notify of listeners) notify(); },
        routes(mode) { routeMode = mode; for (const notify of listeners) notify(); },
      };
      ctx.remote.$on('llm/models-updated', provider => { events.push({ key: 'host:models-updated', provider, at: performance.now() }); });
      window.__refreshFixture = bridge;
      function Card({ renderCard, refresh = 0 }) {
        const [phase, setPhase] = React.useState(cardPhase);
        const [mode, setMode] = React.useState(routeMode);
        React.useEffect(() => { const update = () => { setPhase(cardPhase); setMode(routeMode); }; listeners.add(update); return () => listeners.delete(update); }, []);
        const card = React.useMemo(() => ({ id: mode === 'qoder' ? 'qoder' : 'fixture', name: mode === 'qoder' ? 'Qoder' : 'Fixture provider', status: 'Connected', tone: 'ready',
          action: 'View connection', details: null, connection: { connected: true, accountCount: 1 },
          refreshState: phase === 'legacy' ? undefined : { revision: refresh, phase },
        }), [refresh, phase, mode]);
        return renderCard?.(card) ?? null;
      }
      ctx.slots.inject('modelPicker.connections', () => ctx.slots.register({ name: 'modelPicker.connections', id: 'refresh-fixture' }, Card));
      return () => { for (const restore of restores.reverse()) restore(); delete window.__refreshFixture; };
    });
    return () => binding.dispose();
  } };
}
