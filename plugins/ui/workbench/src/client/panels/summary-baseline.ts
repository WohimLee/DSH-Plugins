import { useEffect, useState } from 'react';
import type { SessionId } from '../workspace/commands.js';
import type { ReadSummary, SummaryBaseline } from './summary-source.js';

/** Plugin-local fallback only: no mutation of the host's session/projection cache. */
export function useSummaryBaseline(sessionId: SessionId, connection: number, needed: boolean, read: ReadSummary) {
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ sessionId: SessionId; connection: number; revision: number;
    phase: 'ready' | 'error'; value?: SummaryBaseline }>();
  useEffect(() => {
    if (!needed) return;
    const request = new AbortController();
    void read(sessionId, request.signal).then(value => {
      if (!request.signal.aborted) setLoaded({ sessionId, connection, revision, phase: 'ready', value });
    }, () => {
      if (!request.signal.aborted) setLoaded({ sessionId, connection, revision, phase: 'error' });
    });
    return () => request.abort();
  }, [sessionId, connection, needed, revision, read]);
  const snapshot = needed && loaded?.sessionId === sessionId && loaded.connection === connection && loaded.revision === revision
    ? loaded : undefined;
  return { value: snapshot?.value, pending: needed && !snapshot, retry: () => setRevision(value => value + 1) };
}
