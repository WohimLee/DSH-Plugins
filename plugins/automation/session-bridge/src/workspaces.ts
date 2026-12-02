import type { Context } from '@deepseek-ai/cordis';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';

const id = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const placement = z.object({ workspaceId: id });
const domainSpec = defineDomain({
  name: 'session_bridge_workspaces', version: 1, layout: 'per-record',
  tables: { sessions: domainTable<string, z.infer<typeof placement>>(placement) },
});

export interface WorkspacePlacements {
  lookup(sessionIds: readonly string[]): { sessionId: string; workspaceId: string }[];
}

declare module '@deepseek-ai/cordis' {
  interface Context { sessionBridgeWorkspace: WorkspacePlacements }
  interface Events { 'session-bridge/workspace-changed'(): void }
}

export async function openWorkspacePlacements(ctx: Context) {
  const domain = await ctx.storageDomain.open(domainSpec);
  const table = domain.table('sessions');
  const service: WorkspacePlacements = {
    lookup(sessionIds) {
      const ids = z.array(id).min(1).max(100).parse(sessionIds);
      if (new Set(ids).size !== ids.length) throw new Error('Session IDs must be unique.');
      return ids.flatMap(sessionId => {
        const entry = table.get(sessionId);
        return entry ? [{ sessionId, workspaceId: entry.workspaceId }] : [];
      });
    },
  };
  function notify() {
    try { ctx.emit('session-bridge/workspace-changed'); }
    catch (error) { ctx.logger.warn('Session Bridge workspace update notification failed: %s', String(error)); }
  }
  const unprovide = ctx.provide('sessionBridgeWorkspace', service);
  ctx.effect(() => async () => {
    unprovide();
    notify();
    await domain.close();
  });
  notify();
  return async (sessionId: string, workspaceId: string) => {
    await table.put(id.parse(sessionId), placement.parse({ workspaceId }));
    notify();
  };
}
