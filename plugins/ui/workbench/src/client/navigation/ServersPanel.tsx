import { useEffect, useRef, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SshState } from '../../ssh.js';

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
  const [dismissed, setDismissed] = useState(false);
  const [state, setState] = useState<SshState>();
  const [failure, setFailure] = useState<'sshUnavailable' | `ssh_${Extract<SshState, { phase: 'error' }>['reason']}`>();
  const [pending, setPending] = useState(false);
  const lifetime = useRef<AbortController>();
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
    setDismissed(false);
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
      else setState(result.value);
    } catch {
      if (!signal.aborted) { setState(undefined); setFailure('sshUnavailable'); }
    } finally {
      operation.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  const active = state?.phase === 'connecting' || state?.phase === 'connected' || state?.phase === 'disconnecting';
  const hostError = !dismissed && state?.phase === 'error' ? `ssh_${state.reason}` as const : undefined;
  return <section className="wb-servers" aria-labelledby="wb-servers-heading" data-workbench-servers>
    <style>{`
      .wb-servers { box-sizing: border-box; height: 100%; overflow: auto; padding: clamp(20px, 6vw, 64px); }
      .wb-servers > div { max-width: 36rem; margin-inline: auto; color: var(--dsw-alias-label-primary, inherit); }
      .wb-servers h1 { display: flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 600; }
      .wb-servers p { margin-block: 10px; color: var(--dsw-alias-label-secondary, inherit); font-size: 14px; overflow-wrap: anywhere; }
      .wb-servers form { margin-block: 20px; display: grid; gap: 8px; }
      .wb-servers label { font-size: 14px; font-weight: 500; }
      .wb-servers input { font: inherit; min-width: 0; padding: 7px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-primary, #8884); color: inherit; background: var(--dsw-alias-background-hover, #8882); }
      .wb-servers input:focus-visible { outline: 2px solid var(--dsw-alias-accent-primary, #4c95f6); }
      .wb-servers .wb-control { justify-self: start; }
    `}</style>
    <div>
      <h1 id="wb-servers-heading"><RackIcon size={21} />{t('servers')}</h1>
      <p>{t('sshDescription')}</p>
      <form onSubmit={event => { event.preventDefault(); if (active || target.trim()) void act(active); }}>
        <label htmlFor="wb-ssh-target">{t('sshTarget')}</label>
        <input id="wb-ssh-target" placeholder="user@server.example" autoComplete="off" spellCheck={false} maxLength={255}
          disabled={!allowed || active || pending} value={active ? state.target : target} onChange={event => { setTarget(event.target.value); setFailure(undefined); setDismissed(true); }} />
        <label htmlFor="wb-ssh-port">{t('sshPort')}</label>
        <input id="wb-ssh-port" inputMode="numeric" autoComplete="off" maxLength={5} placeholder="22"
          disabled={!allowed || active || pending} value={active ? state.port : portInput}
          onChange={event => { setPortInput(event.target.value); setFailure(undefined); setDismissed(true); }} />
        <button type="submit" className="wb-control" disabled={!allowed || !state || pending || state.phase === 'disconnecting' || (!active && !target.trim())}>
          {t(state?.phase === 'connecting' ? 'sshCancel' : active ? 'sshDisconnect' : 'sshConnect')}
        </button>
      </form>
      <p role="status" data-ssh-phase={allowed ? state?.phase : undefined}>
        {!allowed ? t('sshDenied') : hostError ? t(hostError) : state && state.phase !== 'error' ? t(`ssh_${state.phase}`) : t('sshChecking')}
      </p>
      {allowed && failure && <p role="alert">{t(failure)}</p>}
    </div>
  </section>;
}
