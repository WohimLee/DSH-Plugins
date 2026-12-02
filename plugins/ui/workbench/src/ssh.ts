import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

export const sshFailures = ['invalidTarget', 'invalidPort', 'unavailable', 'busy', 'hostKey', 'authentication', 'network', 'timeout', 'failed'] as const;
type Failure = typeof sshFailures[number];
export type SshState = { phase: 'idle' } | { phase: 'connecting' | 'connected' | 'disconnecting' | 'disconnected'; target: string; port: number }
  | { phase: 'error'; reason: Failure; target?: string; port?: number };

export function sshTarget(input: string): string | undefined {
  if (input.length > 255 || /[\x00-\x20\x7f]/.test(input)) return;
  const match = /^([a-zA-Z0-9_][a-zA-Z0-9_.-]*)@(.+)$/.exec(input);
  if (!match) return;
  const [, user, host] = match;
  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (isIP(unbracketed) !== 6 && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(host)) return;
  return `${user}@${unbracketed}`;
}

export const connectArgs = (socket: string, target: string, port: number) => [
  '-F', '/dev/null', '-p', String(port), '-N', '-T', '-n', '-S', socket,
  '-o', 'ControlMaster=ask', '-o', 'ControlPersist=no', '-o', 'ForkAfterAuthentication=no',
  '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'UpdateHostKeys=no',
  '-o', 'VerifyHostKeyDNS=no', '-o', 'KnownHostsCommand=none', '-o', 'CheckHostIP=no',
  '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', '-o', 'CanonicalizeHostname=no',
  '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', '-o', 'ClearAllForwardings=yes',
  '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'Tunnel=no',
  '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
  '--', target,
];
const checkArgs = (socket: string) => ['-F', '/dev/null', '-S', socket, '-O', 'check', '--', 'unused.invalid'];

type Exit = { code: number | null; diagnostic: string; missing?: boolean };
interface Process { done: Promise<Exit>; stop(): void }
export type SshRunner = (args: readonly string[], signal: AbortSignal) => Process;
const run: SshRunner = (args, signal) => {
  const child = spawn('/usr/bin/ssh', args, {
    stdio: ['ignore', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL',
    env: { ...process.env, LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' },
  });
  let diagnostic = '';
  let missing = false;
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-4096); });
  child.on('error', (error: NodeJS.ErrnoException) => { missing = error.code === 'ENOENT'; });
  return {
    done: new Promise(resolve => child.once('close', code => resolve({ code, diagnostic, missing }))),
    stop: () => { child.kill('SIGKILL'); },
  };
};

function failure(exit: Exit): Failure {
  if (exit.missing) return 'unavailable';
  if (/host key verification failed|remote host identification has changed|no .* host key is known/i.test(exit.diagnostic)) return 'hostKey';
  if (/permission denied|too many authentication failures|no supported authentication methods/i.test(exit.diagnostic)) return 'authentication';
  if (/timed out/i.test(exit.diagnostic)) return 'timeout';
  if (/could not resolve|connection refused|no route to host|network is unreachable/i.test(exit.diagnostic)) return 'network';
  return 'failed';
}

interface Attempt {
  controller: AbortController;
  settled: Promise<void>;
}

export class SshConnection {
  private current?: Attempt;
  private state: SshState = { phase: 'idle' };
  private disposed = false;
  constructor(private readonly runner = run, private readonly supported = process.platform !== 'win32') {}

  status(): SshState { return this.state; }

  connect(input: string, port: number): SshState {
    if (this.disposed || !this.supported) return { phase: 'error', reason: 'unavailable' };
    if (this.current) return { phase: 'error', reason: 'busy' };
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { phase: 'error', reason: 'invalidPort' };
    const target = sshTarget(input);
    if (!target) return { phase: 'error', reason: 'invalidTarget' };
    const controller = new AbortController();
    const attempt = { controller, settled: Promise.resolve() };
    this.current = attempt;
    this.state = { phase: 'connecting', target, port };
    attempt.settled = this.monitor(target, port, controller.signal).finally(() => { this.current = undefined; });
    return this.state;
  }

  async disconnect(): Promise<SshState> {
    const attempt = this.current;
    if (!attempt) return this.state;
    if (this.state.phase === 'connecting' || this.state.phase === 'connected') {
      this.state = { phase: 'disconnecting', target: this.state.target, port: this.state.port };
    }
    attempt.controller.abort();
    await attempt.settled;
    return this.state;
  }

  dispose(): Promise<SshState> {
    this.disposed = true;
    return this.disconnect();
  }

  private async monitor(target: string, port: number, signal: AbortSignal): Promise<void> {
    let directory: string | undefined;
    let socket: string | undefined;
    let child: Process | undefined;
    let next: SshState = { phase: 'error', reason: 'failed', target, port };
    try {
      // Short fixed prefix: OpenSSH appends a temporary suffix on Unix before binding.
      directory = await mkdtemp('/tmp/dsh-wb-ssh-');
      socket = `${directory}/master`;
      signal.throwIfAborted();
      child = this.runner(connectArgs(socket, target, port), signal);
      const finished = child.done.then(exit => ({ exit }));
      const timeout = AbortSignal.timeout(15_000);
      const probe = new AbortController();
      const readySignal = AbortSignal.any([signal, timeout, probe.signal]);
      let checking: Promise<{ ready: boolean }> | undefined;
      try {
        for (;;) {
          checking = delay(120, undefined, { signal: readySignal }).then(async () => {
            readySignal.throwIfAborted();
            const check = this.runner(checkArgs(socket!), readySignal);
            return { ready: (await check.done).code === 0 };
          });
          const result = await Promise.race([finished, checking]);
          if ('exit' in result) { next = { phase: 'error', reason: failure(result.exit), target, port }; return; }
          readySignal.throwIfAborted();
          if (result.ready) break;
        }
      } catch (error) {
        if (timeout.aborted && !signal.aborted) { next = { phase: 'error', reason: 'timeout', target, port }; return; }
        throw error;
      } finally {
        probe.abort();
        await checking?.catch(() => {});
      }
      this.state = { phase: 'connected', target, port };
      await child.done;
      next = { phase: 'disconnected', target, port };
    } catch {
      // Never return OpenSSH diagnostics to clients or logs.
    } finally {
      child?.stop();
      await child?.done;
      // Only remove the private directory created for this attempt, including any unfinished socket name.
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      this.state = signal.aborted ? { phase: 'disconnected', target, port } : next;
    }
  }
}
