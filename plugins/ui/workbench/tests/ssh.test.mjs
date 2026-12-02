import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SshConnection, connectArgs, sshTarget } from '../lib/ssh.js';

function fixture() {
  const calls = [];
  let ready = false;
  const connection = new SshConnection((args, signal) => {
    let settled = false;
    const { promise: done, resolve } = Promise.withResolvers();
    const exit = (code, diagnostic = '', missing = false) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', stop);
      resolve({ code, diagnostic, missing });
    };
    const stop = () => exit(null);
    signal.addEventListener('abort', stop, { once: true });
    calls.push({ args, signal, exit });
    if (args.includes('-O')) exit(ready ? 0 : 255);
    return { done, stop };
  }, true);
  return { connection, calls, authenticate: () => { ready = true; } };
}

async function until(predicate) {
  for (let index = 0; !predicate(); index++) {
    assert.ok(index < 200, 'condition not reached');
    await delay(10);
  }
}

test('only accepts a single SSH target, never SSH options, command, path or port', () => {
  for (const bad of ['ssh.example', '-F', '-Jjump', 'x -v', 'x\n', 'x\0', 's://x', 'x:22', 'x;id', 'x$(id)', 'x@-y', 'x@y@z', 'x/y', 'x'.repeat(256)]) {
    assert.equal(sshTarget(bad), undefined, bad);
  }
  for (const good of ['user@ssh.example', 'user@127.0.0.1', 'user@::1', 'user@[::1]']) assert.ok(sshTarget(good));
  assert.equal(sshTarget('user@[::1]'), 'user@::1');
});

test('connection policy is command-free, noninteractive, strict and disables configured side channels', () => {
  const args = connectArgs('/tmp/synthetic/master', 'user@build.invalid', 2222);
  assert.deepEqual(args.slice(0, 4), ['-F', '/dev/null', '-p', '2222']);
  assert.deepEqual(args.slice(-2), ['--', 'user@build.invalid']);
  for (const flag of ['-N', '-T', '-n', 'BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'VerifyHostKeyDNS=no', 'KnownHostsCommand=none',
    'ProxyCommand=none', 'ProxyJump=none', 'PermitLocalCommand=no', 'RemoteCommand=none', 'ClearAllForwardings=yes', 'ForwardAgent=no', 'ForwardX11=no', 'Tunnel=no', 'ControlMaster=ask', 'ControlPersist=no', 'ForkAfterAuthentication=no']) assert.ok(args.includes(flag), flag);
});

test('running child is not authenticated until local control check succeeds; cancel, re-open and disconnect cleanly', async t => {
  const { connection, calls, authenticate } = fixture();
  t.after(() => connection.dispose());
  assert.equal(connection.connect('user@build.invalid', 22).phase, 'connecting');
  assert.deepEqual(connection.connect('user@other.invalid', 22), { phase: 'error', reason: 'busy' });
  await until(() => calls.length >= 2);
  assert.equal(connection.status().phase, 'connecting');
  const socket = calls[0].args[calls[0].args.indexOf('-S') + 1];
  const directory = dirname(socket);
  assert.ok(socket.length < 60);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.deepEqual(calls[1].args, ['-F', '/dev/null', '-S', socket, '-O', 'check', '--', 'unused.invalid']);
  const first = connection.disconnect();
  assert.equal(connection.status().phase, 'disconnecting');
  assert.deepEqual(connection.connect('user@other.invalid', 22), { phase: 'error', reason: 'busy' });
  assert.equal((await connection.disconnect()).phase, 'disconnected');
  assert.equal((await first).phase, 'disconnected');
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  assert.equal(connection.connect('user@other.invalid', 22).phase, 'connecting');
  authenticate();
  await until(() => connection.status().phase === 'connected');
  const master = calls.find(call => call.args.at(-1) === 'user@other.invalid');
  master.exit(255, 'secret path');
  await until(() => connection.status().phase === 'disconnected');
  assert.deepEqual(connection.status(), { phase: 'disconnected', target: 'user@other.invalid', port: 22 });
});

test('errors are classified without exposing raw OpenSSH diagnostics or spawning on invalid input', async t => {
  for (const [message, reason] of [['Host key verification failed.', 'hostKey'], ['Permission denied (publickey).', 'authentication'], ['Connection refused', 'network'], ['Connection timed out', 'timeout'], ['unknown', 'failed']]) {
    const { connection, calls } = fixture();
    t.after(() => connection.dispose());
    assert.deepEqual(connection.connect('-Jx', 22), { phase: 'error', reason: 'invalidTarget' });
    for (const port of [0, 65536, 1.5, NaN, '22']) {
      assert.deepEqual(connection.connect('user@build.invalid', port), { phase: 'error', reason: 'invalidPort' });
    }
    assert.equal(calls.length, 0);
    connection.connect('user@build.invalid', 22);
    await until(() => calls.length === 1);
    calls[0].exit(255, '/private/path: ' + message);
    await until(() => connection.status().phase === 'error');
    assert.deepEqual(connection.status(), { phase: 'error', reason, target: 'user@build.invalid', port: 22 });
  }
});

test('early master exit cancels and awaits an in-flight check before removing private artifacts', async t => {
  const { promise: masterDone, resolve: finishMaster } = Promise.withResolvers();
  const { promise: checkDone, resolve: finishCheck } = Promise.withResolvers();
  let socket, probeSignal;
  const connection = new SshConnection((args, signal) => {
    socket = args[args.indexOf('-S') + 1];
    if (args.includes('-O')) { probeSignal = signal; return { done: checkDone, stop() {} }; }
    return { done: masterDone, stop() {} };
  }, true);
  t.after(async () => { finishMaster({ code: 255, diagnostic: '' }); finishCheck({ code: null }); await connection.dispose(); });
  connection.connect('user@early.invalid', 2222);
  await until(() => probeSignal);
  const directory = dirname(socket);
  await writeFile(`${socket}.synthetic`, 'unfinished control socket fixture');
  finishMaster({ code: 255, diagnostic: 'Connection refused' });
  await until(() => probeSignal.aborted);
  assert.equal(connection.status().phase, 'connecting');
  assert.ok((await stat(directory)).isDirectory());
  finishCheck({ code: null });
  await until(() => connection.status().phase === 'error');
  assert.deepEqual(connection.status(), { phase: 'error', reason: 'network', target: 'user@early.invalid', port: 2222 });
  await assert.rejects(stat(directory), { code: 'ENOENT' });
});

test('disposal before spawn or after authentication leaves no child and cannot be restarted', async () => {
  const early = fixture();
  early.connection.connect('user@early.invalid', 22);
  await early.connection.dispose();
  assert.equal(early.calls.length, 0);
  assert.deepEqual(early.connection.connect('user@other.invalid', 22), { phase: 'error', reason: 'unavailable' });
  const late = fixture();
  late.connection.connect('user@late.invalid', 22);
  late.authenticate();
  await until(() => late.connection.status().phase === 'connected');
  const finishing = late.connection.dispose();
  assert.deepEqual(late.connection.connect('user@other.invalid', 22), { phase: 'error', reason: 'unavailable' });
  assert.equal((await finishing).phase, 'disconnected');
  assert.ok(late.calls[0].signal.aborted);
});
