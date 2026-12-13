import SessionStore from '@deepseek-ai/dsh-session-store';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';

export async function createProjectionSession(ctx, id) {
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionData);
  await ctx.plugin(SessionProjectionRegistry);
  const data = await ctx.sessionData.create(id);
  ctx.effect(() => () => data.close());
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  await data.flush();
  ctx.effect(() => ctx.sessions.enter(session));
  ctx.sessions.announce(session);
  return session;
}
