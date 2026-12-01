import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { record } from './local.js';

const TOOL_TEXT_LIMIT = 16 * 1024;
const TOOL_PREVIEW_SIDE = 6 * 1024;
const RECENT_POLL_MS = 30_000;
const REPEAT_WAIT_MS = 5_000;

// Only the optional host service operations used by this policy are required.
interface JobView {
  readonly id: string;
  readonly owner: Agent['id'];
  readonly status: string;
  readonly startedAt: number;
  readonly progress?: string;
  readonly output: { readonly total: number; readonly earliest: number };
  readonly outputLimitBytes?: number;
}
type JobEvent = { type: 'output'; id: string; owner?: Agent['id']; total: number }
  | { type: 'registered' | 'progress' | 'stopping' | 'removed' | 'settled'; job: JobView };
interface JobRegistry {
  get(id: string, owner: Agent['id']): JobView;
  events: { subscribe(filter: { owner: Agent['id'] }, listener: (event: JobEvent) => void): () => void };
}
interface SpillStore {
  saveText(input: {
    owner: { sessionId: Agent['id'] };
    source: { kind: 'tool'; toolName: string; callId: ToolExecution['callId']; label: string };
    suggestedName: string;
    content: string;
  }): Promise<{ locator: string; retrievalHint: string }>;
}

function ownedJob(jobs: JobRegistry, id: string, agent: Agent): JobView | undefined {
  try {
    const job = jobs.get(id, agent.id);
    return job.owner === agent.id ? job : undefined;
  } catch {
    // Missing, removed, or foreign jobs are handled by the native tool.
    return undefined;
  }
}

function unchangedRunningJob(previous: JobView | undefined, current: JobView | undefined): boolean {
  return previous !== undefined && current !== undefined && previous.status === 'running' && current.status === 'running'
    && previous.id === current.id && previous.startedAt === current.startedAt && previous.progress === current.progress
    && previous.output.total === current.output.total && previous.output.earliest === current.output.earliest;
}

async function waitForJobChange(ctx: Context, jobs: JobRegistry, agent: Agent, job: JobView, signal: AbortSignal): Promise<void> {
  if (signal.aborted || agent.inbox.nextStep.some(message => message.source.kind === 'user')) return;
  let resolve!: () => void;
  const changed = new Promise<void>(done => { resolve = done; });
  const timer = setTimeout(resolve, REPEAT_WAIT_MS);
  const offAbort = () => resolve();
  const offInput = ctx.on('agent/inbox/inserted', ({ agent: subject }) => {
    if (subject === agent && agent.inbox.nextStep.some(message => message.source.kind === 'user')) resolve();
  });
  let offJob: (() => void) | undefined;
  try {
    signal.addEventListener('abort', offAbort, { once: true });
    offJob = jobs.events.subscribe({ owner: agent.id }, event => {
      if (event.type === 'output') {
        if (event.id === job.id && event.owner === agent.id && event.total !== job.output.total) resolve();
      } else if (event.job.id === job.id && event.job.owner === agent.id) {
        resolve();
      }
    });
    if (signal.aborted || !unchangedRunningJob(job, ownedJob(jobs, job.id, agent))) resolve();
    await changed;
  } catch {
    // A registry removed during the wait must not replace the native outcome.
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', offAbort);
    offJob?.();
    offInput();
  }
}

function toolPreview(content: string, jobOutput: boolean, locator: string, retrievalHint: string): string | undefined {
  const status = jobOutput ? content.match(/\n\[status: [^\r\n]*\]$/u)?.[0] : '';
  if (status === undefined) return undefined;
  const payload = Buffer.from(status ? content.slice(0, -status.length) : content);
  if (payload.length <= TOOL_PREVIEW_SIDE * 2) return undefined;
  let head = TOOL_PREVIEW_SIDE;
  while ((payload[head]! & 0xc0) === 0x80) head--;
  let tail = payload.length - TOOL_PREVIEW_SIDE;
  while ((payload[tail]! & 0xc0) === 0x80) tail++;
  const notice = `\n\n[Omitted ${tail - head} bytes. Full formatted result stored at: ${locator}. ${retrievalHint}]\n\n`;
  const preview = payload.toString('utf8', 0, head) + notice + payload.toString('utf8', tail) + status;
  return Buffer.byteLength(preview) <= TOOL_TEXT_LIMIT ? preview : undefined;
}

/** Apply result retention and bounded no-progress waits only to model-owned desktop routes. */
export function installDesktopContextPolicy(ctx: Context, routeSignal: (provider: string) => AbortSignal | undefined): void {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());
  const recent = new WeakMap<Agent, { job: JobView; route: AbortSignal; at: number }>();

  function routeFor(exec: Readonly<ToolExecution>): AbortSignal | undefined {
    if (!exec.agent || exec.parent !== undefined) return;
    const provider = exec.agent.session.requestHeader()?.config.provider ?? exec.agent.options.provider;
    const route = provider ? routeSignal(provider) : undefined;
    if (route && !route.aborted && !lifetime.signal.aborted) return route;
  }

  ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent;
    if (exec.name !== 'job_output' || !agent || exec.parent !== undefined) return next();
    const previous = recent.get(agent);
    recent.delete(agent);
    const args = record(exec.arguments);
    const route = routeFor(exec);
    const jobs: JobRegistry | undefined = ctx.get('jobs');
    if (!route || !jobs || typeof args.job_id !== 'string' || args.wait !== undefined || args.timeout_ms !== undefined) return next();
    const id = args.job_id;
    const signal = AbortSignal.any([exec.signal, route, lifetime.signal]);
    let before = ownedJob(jobs, id, agent);
    if (before && previous?.route === route && Date.now() - previous.at <= RECENT_POLL_MS && unchangedRunningJob(previous.job, before)) {
      await waitForJobChange(ctx, jobs, agent, before, signal);
      before = ownedJob(jobs, id, agent);
    }
    const result = await next();
    if (result.isError || signal.aborted || !before) return result;
    const value = record(result.value);
    const after = ownedJob(jobs, id, agent);
    const resultJob = record(value.job);
    if (typeof value.text === 'string' && resultJob.id === id && resultJob.status === 'running'
      && after && unchangedRunningJob(before, after)) {
      recent.set(agent, { job: after, route, at: Date.now() });
    }
    return result;
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    const route = routeFor(exec);
    if (!route || result.isError || decision.kind !== 'accept' || decision.content !== undefined || Object.hasOwn(decision, 'value')
      || (exec.name !== 'bash' && exec.name !== 'job_output') || exec.signal.aborted) return decision;
    const store: SpillStore | undefined = ctx.get('spillStore');
    const owner = exec.agent?.id;
    const [block] = result.content;
    if (!store || !owner || result.content.length !== 1 || block?.type !== 'text' || Buffer.byteLength(block.text) <= TOOL_TEXT_LIMIT
      || /\[(?:output truncated|some output was dropped from memory); full output:|Full formatted result stored at:/.test(block.text)) return decision;

    // The native job tool may already enforce a stricter producer-owned limit.
    if (exec.name === 'job_output') {
      const id = record(exec.arguments).job_id;
      const jobs: JobRegistry | undefined = ctx.get('jobs');
      const job = jobs && typeof id === 'string' && exec.agent ? ownedJob(jobs, id, exec.agent) : undefined;
      if (!job || (job.outputLimitBytes !== undefined && job.outputLimitBytes <= TOOL_TEXT_LIMIT)
        || !/\n\[status: [^\r\n]*\]$/u.test(block.text)) return decision;
    }
    try {
      const spill = await store.saveText({
        owner: { sessionId: owner },
        source: { kind: 'tool', toolName: exec.name, callId: exec.callId, label: 'result' },
        suggestedName: `${exec.name}.txt`,
        content: block.text,
      });
      if (exec.signal.aborted || route.aborted || lifetime.signal.aborted) return decision;
      const preview = toolPreview(block.text, exec.name === 'job_output', spill.locator, spill.retrievalHint);
      return preview === undefined ? decision : { kind: 'accept', content: [{ type: 'text', text: preview }],
        additionalContexts: decision.additionalContexts };
    } catch {
      // Keep the original output whenever the host cannot produce a recovery file.
      return decision;
    }
  }, { prepend: true });
}
