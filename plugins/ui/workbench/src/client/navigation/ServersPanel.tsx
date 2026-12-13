import { useEffect, useRef, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SshState } from '../../ssh.js';
import { serversStyles } from './servers-styles.js';

type Page = 'overview' | 'add' | 'detail';

function NavigationIcon({ name }: { name: 'overview' | 'add' | 'next' | 'back' }) {
  const path = { overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    add: 'M12 5v14M5 12h14', next: 'm9 6 6 6-6 6', back: 'm15 6-6 6 6 6' }[name];
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

export const serversPanelId = 'dsh-workbench:servers' as MainPanelId;

function RackIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="7" rx="1.5" /><rect x="3" y="13" width="18" height="7" rx="1.5" />
    <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" />
  </svg>;
}

export function registerServersPanel(ctx: Context) {
  const label = ctx.locale.bind('workbench');
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: serversPanelId, locale: 'workbench' },
    props => <ServersPanel {...props} remote={ctx.remote.workbenchSessions} />));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: serversPanelId,
    label: () => label('servers'), order: 20 }, ({ size }) => <RackIcon size={size} />));
}

type Props = PropsRuntime<'main'> & PropsLocale<'workbench'> & { remote: Context['remote']['workbenchSessions'] };

function ServersPanel({ t, remote, useRemoteAccess }: Props) {
  const allowed = useRemoteAccess('workbenchSessions/sshConnect');
  const [target, setTarget] = useState('');
  const [portInput, setPortInput] = useState('22');
  const port = portInput.trim() === '' ? 22 : /^[0-9]{1,5}$/.test(portInput) ? Number(portInput) : NaN;
  const [page, setPage] = useState<Page>('overview');
  const [addFrom, setAddFrom] = useState<Page>('overview');
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const previousPage = useRef<Page>('overview');
  const [state, setState] = useState<SshState>();
  const [failure, setFailure] = useState<'sshUnavailable' | `ssh_${Extract<SshState, { phase: 'error' }>['reason']}`>();
  const [pending, setPending] = useState(false);
  const lifetime = useRef<AbortController>(undefined);
  const operation = useRef(false);
  const revision = useRef(0);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    lifetime.current = controller;
    setPending(false);
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const epoch = revision.current;
      try {
        if (!operation.current) {
          const result = await remote.sshStatus(controller.signal);
          if (!controller.signal.aborted && revision.current === epoch) {
            if (!result.ok) throw new Error();
            setState(result.value);
            setFailure(previous => previous === 'sshUnavailable' ? undefined : previous);
          }
        }
      } catch {
        if (!controller.signal.aborted && revision.current === epoch) {
          setState(undefined);
          setFailure('sshUnavailable');
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 600);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [allowed, remote]);

  async function act(disconnect: boolean) {
    const signal = lifetime.current?.signal;
    if (!allowed || !signal || signal.aborted || operation.current) return;
    if (!disconnect && (!Number.isInteger(port) || port < 1 || port > 65535)) { setFailure('ssh_invalidPort'); return; }
    operation.current = true;
    revision.current += 1;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await (disconnect ? remote.sshDisconnect(signal) : remote.sshConnect(target.trim(), port, signal));
      if (signal.aborted) return;
      if (!result.ok) throw new Error();
      if (result.value.phase === 'error' && !result.value.target) setFailure(`ssh_${result.value.reason}`);
      else {
        setState(result.value);
        if (!disconnect && result.value.phase === 'connecting') setPage('detail');
      }
    } catch {
      if (!signal.aborted) { setState(undefined); setFailure('sshUnavailable'); }
    } finally {
      operation.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  const active = state?.phase === 'connecting' || state?.phase === 'connected' || state?.phase === 'disconnecting';
  const connection = allowed && state && 'target' in state && state.target && state.port !== undefined
    ? { ...state, target: state.target, port: state.port } : undefined;
  const view = !allowed || (page === 'detail' && !connection) ? 'overview' : page;
  const unavailable = failure === 'sshUnavailable';
  const status = !allowed ? t('sshDenied') : unavailable ? t('sshUnavailable') : !state ? t('sshChecking')
    : state.phase === 'idle' ? t('sshNoConnections')
    : state.phase === 'error' ? t('sshFailedStatus') : t(`ssh_${state.phase}`);

  useEffect(() => {
    if (previousPage.current === view) return;
    previousPage.current = view;
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [view]);

  function navigate(next: Page) {
    setFailure(previous => previous === 'sshUnavailable' ? previous : undefined);
    setPage(next);
  }

  function openAdd(retry = false) {
    if (view === 'add') return;
    setAddFrom(view);
    setTarget(retry ? connection?.target ?? '' : '');
    setPortInput(retry && connection ? String(connection.port) : '22');
    navigate('add');
  }

  const current = (item: Page) => view === item ? 'page' as const : undefined;
  const statusLine = <p role="status" data-ssh-phase={allowed ? state?.phase : undefined}>{status}</p>;
  const addDisabled = !allowed || active || pending;
  const backButton = (next: Page) => <button type="button" className="wb-control" disabled={pending} onClick={() => navigate(next)}>
    <NavigationIcon name="back" />{t(next === 'overview' ? 'sshBackOverview' : 'back')}
  </button>;
  return <section className="wb-servers" aria-labelledby="wb-servers-heading" data-workbench-servers>
    <style>{serversStyles}</style>
    <nav className="wb-servers-nav" aria-label={t('servers')}>
      <h2>{t('servers')}</h2>
      <button type="button" className="wb-control" aria-current={current('overview')} disabled={pending} onClick={() => navigate('overview')}>
        <NavigationIcon name="overview" />{t('sshOverview')}
      </button>
      <button type="button" className="wb-control" aria-current={current('add')} disabled={addDisabled} onClick={() => openAdd()}>
        <NavigationIcon name="add" />{t('sshAddServer')}
      </button>
      {connection && <>
        <p>{t('sshConnections')}</p>
        <button type="button" className="wb-control" aria-current={current('detail')} disabled={pending} onClick={() => navigate('detail')}>
          <RackIcon size={15} /><span>{connection.target}</span>
        </button>
      </>}
    </nav>
    <div className="wb-servers-body" ref={body}>
      <div className="wb-servers-inner">
        {view === 'add' ? <>
          <header className="wb-servers-header"><h1 ref={heading} tabIndex={-1} id="wb-servers-heading">{t('sshAddServer')}</h1></header>
          <form className="wb-servers-card" onSubmit={event => {
            event.preventDefault();
            if (!addDisabled && state && target.trim()) void act(false);
          }}>
            <h2>{t('sshConnectionDetails')}</h2>
            <p>{t('sshDescription')}</p>
            <div className="wb-servers-fields">
              <label htmlFor="wb-ssh-target">{t('sshTarget')}
                <input id="wb-ssh-target" placeholder="user@server.example" autoComplete="off" spellCheck={false} maxLength={255}
                  disabled={addDisabled} value={target} onChange={event => { setTarget(event.target.value); setFailure(previous => previous === 'sshUnavailable' ? previous : undefined); }} />
              </label>
              <label htmlFor="wb-ssh-port">{t('sshPort')}
                <input id="wb-ssh-port" inputMode="numeric" autoComplete="off" maxLength={5} placeholder="22"
                  disabled={addDisabled} value={portInput} onChange={event => { setPortInput(event.target.value); setFailure(previous => previous === 'sshUnavailable' ? previous : undefined); }} />
              </label>
            </div>
            {(!state || active) && statusLine}
            {failure && !unavailable && <p role="alert">{t(failure)}</p>}
            <footer>
              {backButton(addFrom === 'detail' && !connection ? 'overview' : addFrom)}
              <button type="submit" className="wb-control" data-emphasis="true" disabled={addDisabled || !state || !target.trim()}>
                {t('sshConnect')}
              </button>
            </footer>
          </form>
        </> : view === 'detail' && connection ? <>
          <header className="wb-servers-header">
            <div className="wb-servers-identity"><RackIcon size={24} /><div>
              <h1 ref={heading} tabIndex={-1} id="wb-servers-heading">{connection.target}</h1>
              <p>{t('sshConnectionDetails')}</p>
            </div></div>
            {backButton('overview')}
          </header>
          <section className="wb-servers-card" aria-label={t('sshConnectionDetails')}>
            <h2>{t('sshConnectionStatus')}</h2>
            {statusLine}
            {connection.phase === 'error' && <p role="alert">{t(`ssh_${connection.reason}`)}</p>}
            {failure && <p role="alert">{t(failure)}</p>}
            <dl><dt>{t('sshConnectionPort')}</dt><dd>{connection.port}</dd></dl>
            <footer>
              {active ? <button type="button" className="wb-control" disabled={pending || connection.phase === 'disconnecting'} onClick={() => void act(true)}>
                {t(connection.phase === 'connecting' ? 'sshCancel' : 'sshDisconnect')}
              </button> : <button type="button" className="wb-control" disabled={pending} onClick={() => openAdd(true)}>{t('sshRetry')}</button>}
            </footer>
          </section>
        </> : <>
          <header className="wb-servers-header"><h1 ref={heading} tabIndex={-1} id="wb-servers-heading">{t('servers')}</h1></header>
          <section className="wb-servers-list" aria-label={t('sshConnections')}>
            <h2>{t('sshConnections')}</h2>
            {connection ? <button type="button" className="wb-servers-row" onClick={() => navigate('detail')}>
              <span className="wb-servers-identity"><RackIcon size={24} /><span><strong>{connection.target}</strong>
                <small>{t('sshPortValue', { port: connection.port })}</small></span></span>
              <span className="wb-servers-row-status" data-ssh-phase={connection.phase}>{status}</span>
              <NavigationIcon name="next" />
            </button> : statusLine}
          </section>
        </>}
      </div>
    </div>
  </section>;
}
