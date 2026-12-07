import type { Context } from '@deepseek-ai/cordis';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';

const creation = z.object({
  sessionId: z.string(),
  title: z.string().nullable(),
  named: z.boolean(),
  workspaceAttached: z.boolean().nullable(),
  sidebarPlacementStored: z.boolean().nullable().optional(),
  notice: z.string().nullable(),
});
const reservation = z.object({
  sessionId: z.string(),
  fingerprint: z.string(),
  created: creation.optional(),
});
const spec = defineDomain({
  name: 'session_bridge_launches', version: 1, layout: 'per-record',
  tables: { launches: domainTable<string, z.infer<typeof reservation>>(reservation) },
});

export type Creation = z.infer<typeof creation>;
export async function openSessionLaunches(ctx: Context) {
  const domain = await ctx.storageDomain.open(spec);
  ctx.effect(() => async () => { await domain.close(); });
  return domain.table('launches');
}

export type SessionLaunches = Awaited<ReturnType<typeof openSessionLaunches>>;
