import { z } from 'zod';
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';

export type Deliveries = Record<string, { messageId: string; bodyHash: string }>;

// Derived solely from committed inbox splices. No second conversation log, and no
// full synchronous history scan per send. This private fold has no Client view.
export const deliveryProjection = {
  key: 'sessionBridgeDeliveries', stateVersion: 1,
  stateSchema: z.record(z.string(), z.object({ messageId: z.string(), bodyHash: z.string() })),
  init: (): Deliveries => ({}),
  apply(state, event) {
    if (event.type !== 'agent/inbox/spliced') return state;
    let next = state;
    for (const message of event.data.inserted) {
      const source = message.source;
      if (source.kind !== 'session-bridge' || !/^[a-f0-9]{64}$/u.test(source.deliveryKey) || !/^[a-f0-9]{64}$/u.test(source.bodyHash)) continue;
      if (next[source.deliveryKey]) continue;
      if (next === state) next = { ...state };
      next[source.deliveryKey] = { messageId: message.id, bodyHash: source.bodyHash };
    }
    return next;
  },
} satisfies ProjectionDefinition<'sessionBridgeDeliveries', Deliveries>;
