// Runs only in the isolated CLI's web profile; it neither supplies a Client nor requests a model.
import { randomUUID } from 'node:crypto';

export const inject = ['workspaceController', 'sessionController', 'agents'];

export async function apply(ctx, config) {
  const { workspace } = await ctx.workspaceController.create({ path: config.path });
  for (const suffix of ['alpha', 'beta']) {
    const sessionId = `markdown-fixture-${suffix}`;
    await ctx.sessionController.create({ workspaceId: workspace.workspaceId, sessionId });
    const session = ctx.agents.get(sessionId).session;
    session.append([
      ['turn/start', { turn: 1 }],
      ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: `Inspect fixture ${suffix}` }],
        source: { kind: 'user' } }, { surfaceOp: 'append' }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
    ]);
    await ctx.sessionController.rename({ sessionId, title: `Fixture ${suffix}` });
  }
}
