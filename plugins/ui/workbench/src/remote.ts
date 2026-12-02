import type { InvocationDescriptor, RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import type { SshState } from './ssh.js';

export const service = 'workbenchSessions';
export const workspaceSnapshotLimit = 100;
const sessionIds = z.array(z.string().min(1).max(256)).min(1).max(workspaceSnapshotLimit)
  .refine(ids => new Set(ids).size === ids.length);
const snapshotRequest = z.strictObject({ version: z.literal(1), sessionIds });
const snapshotResponse = z.strictObject({ version: z.literal(1), items: z.array(z.strictObject({
  sessionId: z.string().min(1).max(256), workspaceId: z.string().min(1).max(256),
})).max(workspaceSnapshotLimit) });
export type WorkspaceSnapshotRequest = z.infer<typeof snapshotRequest>;
export type WorkspaceSnapshot = z.infer<typeof snapshotResponse>;
export interface WorkbenchSessionsRemote {
  workspaceSnapshot(request: WorkspaceSnapshotRequest, signal?: AbortSignal): Promise<RemoteResult<WorkspaceSnapshot>>;
  sshStatus(signal?: AbortSignal): Promise<RemoteResult<SshState>>;
  sshConnect(target: string, port: number, signal?: AbortSignal): Promise<RemoteResult<SshState>>;
  sshDisconnect(signal?: AbortSignal): Promise<RemoteResult<SshState>>;
  createStandalone(signal?: AbortSignal): Promise<RemoteResult<string>>;
  prepareUngroupedDirectory(signal?: AbortSignal): Promise<RemoteResult<string>>;
  directory(sessionId: string, signal?: AbortSignal): Promise<RemoteResult<string>>;
  setDirectory(sessionId: string, path: string, signal?: AbortSignal): Promise<RemoteResult<string>>;
  pendingSessionDeletions(signal?: AbortSignal): Promise<RemoteResult<string[]>>;
  deleteSession(sessionId: string, signal?: AbortSignal): Promise<RemoteResult<'deleted' | 'restart-required'>>;
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap { workbenchSessions: WorkbenchSessionsRemote }
  interface TypertRemoteMap {
    'workbenchSessions/workspaceSnapshot': WorkbenchSessionsRemote['workspaceSnapshot'];
    'workbenchSessions/sshStatus': WorkbenchSessionsRemote['sshStatus'];
    'workbenchSessions/sshConnect': WorkbenchSessionsRemote['sshConnect'];
    'workbenchSessions/sshDisconnect': WorkbenchSessionsRemote['sshDisconnect'];
    'workbenchSessions/pendingSessionDeletions': WorkbenchSessionsRemote['pendingSessionDeletions'];
    'workbenchSessions/deleteSession': WorkbenchSessionsRemote['deleteSession'];
    'workbenchSessions/prepareUngroupedDirectory': WorkbenchSessionsRemote['prepareUngroupedDirectory'];
  }
  interface RemoteErrorDetailsMap {
    'workbench/denied': undefined;
    'workbench/session-unavailable': undefined;
    'workbench/invalid-directory': undefined;
    'workbench/session-busy': undefined;
    'workbench/delete-unavailable': undefined;
    'workbench/delete-failed': undefined;
  }
}

const parameter = (name: string, max: number): InvocationDescriptor['parameters'][number] => ({
  name, wire: name, source: 'json', codec: { mode: 'strict', typeSymbol: 'string', create: () => z.string().min(1).max(max) },
});
const method = (name: string, parameters: InvocationDescriptor['parameters']): InvocationDescriptor => ({
  id: `dsh-workbench#${service}/${name}`, service, namespace: service, method: name, invocation: { kind: 'direct' }, parameters,
  result: { mode: 'strict', typeSymbol: 'string', create: () => z.string() },
  cancellation: { parameter: 'signal' },
});
const session = parameter('sessionId', 256);
const sshPort: InvocationDescriptor['parameters'][number] = {
  name: 'port', wire: 'port', source: 'json', codec: { mode: 'strict', typeSymbol: 'number', create: () => z.number().int().min(1).max(65535) },
};
const sshResult = z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('idle') }),
  z.strictObject({ phase: z.enum(['connecting', 'connected', 'disconnecting', 'disconnected']), target: z.string(), port: z.number() }),
  z.strictObject({ phase: z.literal('error'), target: z.string().optional(), port: z.number().optional(),
    reason: z.enum(['invalidTarget', 'invalidPort', 'unavailable', 'busy', 'hostKey', 'authentication', 'network', 'timeout', 'failed']) }),
]);
const sshMethod = (name: string, parameters: InvocationDescriptor['parameters'] = []): InvocationDescriptor => ({
  ...method(name, parameters), result: { mode: 'strict', typeSymbol: 'SshState', create: () => sshResult },
});
export const contribution: TypertRemoteContribution = {
  package: 'dsh-workbench',
  descriptors: [method('createStandalone', []), method('prepareUngroupedDirectory', []), method('directory', [session]), method('setDirectory', [session, parameter('path', 4096)]),
    { ...method('workspaceSnapshot', [{ name: 'request', wire: 'request', source: 'json',
      codec: { mode: 'strict', typeSymbol: 'WorkspaceSnapshotRequest', create: () => snapshotRequest } }]),
      result: { mode: 'strict', typeSymbol: 'WorkspaceSnapshot', create: () => snapshotResponse } },
    { ...method('pendingSessionDeletions', []),
      result: { mode: 'strict', typeSymbol: 'string[]', create: () => z.array(z.string().min(1).max(256)) } },
    method('deleteSession', [session]), sshMethod('sshStatus'), sshMethod('sshConnect', [parameter('target', 255), sshPort]), sshMethod('sshDisconnect')],
};
