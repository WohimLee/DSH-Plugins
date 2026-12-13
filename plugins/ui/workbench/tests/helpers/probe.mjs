import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { dispatchedChatsFixture } from './dispatched-chats.mjs';

// An independent plugin exercises public Host services and Client slots. All
// session events are synthetic; the fixture never requests a model.
export async function createProbe(temp, runtimeVersion, { unreadRecoveryOnly = false } = {}) {
  const directory = join(temp, 'probe');
  await mkdir(join(directory, 'lib'), { recursive: true });
  const workspace = join(temp, 'workspace');
  await mkdir(workspace);
  const deletionPath = join(temp, 'deletion-workspace');
  await mkdir(deletionPath);
  await writeFile(join(workspace, 'workbench-fixture.md'), '# Workspace search and preview fixture\n');
  const child = join(workspace, 'child-project');
  await mkdir(child);
  const summaryCwd = join(temp, 'execution', 'workspace');
  const summaryNextCwd = join(temp, 'execution-next', 'workspace');
  await mkdir(summaryCwd, { recursive: true });
  await mkdir(summaryNextCwd, { recursive: true });
  const pkg = {
    name: 'dsh-workbench-probe', version: '0.0.0', private: true, type: 'module',
    engines: { dsh: runtimeVersion }, main: './lib/index.js',
    exports: { '.': './lib/index.js', './client': './lib/client.js', './package.json': './package.json' },
    files: ['lib', 'cordis.patch.yml'],
    peerDependencies: { '@deepseek-ai/cordis': '4.1.0', react: '18.3.1' },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-sidebar-right', '@deepseek-ai/dsh-api-session-controller'] } },
  };
  await writeFile(join(directory, 'package.json'), JSON.stringify(pkg, null, 2));
  await writeFile(join(directory, 'cordis.patch.yml'), stringify([
    { id: 'workspace-controller', config: { documentsDirectory: join(temp, 'documents') } },
    { insert: [{ id: 'dsh-workbench-probe:main', name: pkg.name,
      config: { path: workspace, activity: join(temp, 'activity'), deletionPath, deletionLocations: join(temp, 'deletion-locations.json'), unreadRecoveryOnly, summaryCwd, summaryNextCwd } }] },
  ]));
  const assistantMarkdown = [
    'Activity preview fixture',
    '',
    '校准示例：`main` 里的项目与会话。',
    '',
    '```',
    'workspace/',
    '├── README.md  # 仓库入口',
    '└── src/       # 源代码',
    '```',
    '',
    '```javascript',
    'const sample = "项目与会话";',
    '```',
  ].join('\n');
  await writeFile(join(directory, 'lib/index.js'), `
import { existsSync, readFileSync, unwatchFile, watchFile } from 'node:fs';
import { realpath, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
${dispatchedChatsFixture.toString()}
export const inject = ['workspaceController', 'sessionController', 'agents', 'sessions', 'sessionPersistence', 'attachments', 'schedule', 'userQuestions', 'approval', 'workingDirectory'];
export async function apply(ctx, config) {
  const { workspace } = await ctx.workspaceController.create({ path: config.path });
  const image = await ctx.attachments.saveImage({
    data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAAAAAC8b2d3AAABmklEQVR4nO3QIQEAIBAAMTIRm5REQEzw4hZh6wy3h1u/g15+B70UiApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQFQgKhAViApEBaICUYGoQHQBKT9yRhuTXu0AAAAASUVORK5CYII=', 'base64'),
    mediaType: 'image/png', name: 'workbench-image.png',
  });
  const imageContent = { type: 'image', attachment: image };
  const activityCalls = ['read', 'fixture_lookup', 'bash', 'edit'].map(name => ({
    type: 'tool-call', id: randomUUID(), name, arguments: '{}',
  }));
  const extras = config.unreadRecoveryOnly ? ['history'] : Array.from({ length: 10 }, (_, index) => 'extra-' + index);
  for (const suffix of [...extras, 'alpha', 'beta']) {
    const sessionId = 'workbench-test-' + suffix;
    await ctx.sessionController.create(suffix === 'history' ? { cwd: config.path, sessionId } : { workspaceId: workspace.workspaceId, sessionId });
    const session = ctx.agents.get(sessionId)?.session;
    if (session && !session.ownEvents().some(event => event.type === 'turn/start')) session.append([
      ['turn/start', { turn: 1 }],
      ...(suffix === 'alpha' ? [
        ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: 'Review the edited files' }, imageContent], source: { kind: 'user' } }, { surfaceOp: 'append' }],
        ['step/start', { turn: 1, step: 1 }],
        ['assistant/message', { turn: 1, step: 1, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: { id: randomUUID(), role: 'assistant',
          content: activityCalls, source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } } }, { surfaceOp: 'append' }],
        ...activityCalls.flatMap(({ id: callId, name, arguments: args }) => [
          ['tool/call', { turn: 1, step: 1, callId, name, arguments: args }],
          ['tool/result', { turn: 1, step: 1, message: { id: randomUUID(), role: 'tool', toolCallId: callId,
            content: [{ type: 'text', text: 'Tool result fixture' }], source: { kind: 'tool', callId }, isError: false } }, { surfaceOp: 'append' }],
        ]),
        ['step/end', { turn: 1, step: 1 }],
        ['step/start', { turn: 1, step: 2 }],
        ['assistant/message', { turn: 1, step: 2, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: { id: randomUUID(), role: 'assistant',
          content: [{ type: 'text', text: ${JSON.stringify(assistantMarkdown)} }, imageContent], source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } } }, { surfaceOp: 'append' }],
        ['step/end', { turn: 1, step: 2 }],
        ['workspace/changes', { turn: 1 }],
      ] : []),
      ['turn/end', { turn: 1, reason: suffix === 'alpha' ? { kind: 'completed' } : { kind: 'aborted', reason: { kind: 'user' } } }],
    ]);
    await ctx.sessionController.rename({ sessionId, title: 'Workbench ' + suffix });
  }
  const recordSubagent = async (stage) => {
    const [operation, sessionId = 'workbench-test-beta'] = stage.split(':');
    if (['start-goal', 'pause-goal', 'block-goal', 'complete-goal', 'clear-goal'].includes(operation)) {
      const result = await ctx.sessionController.resolveAgent(sessionId);
      if ('error' in result) throw new Error('Missing goal fixture session');
      const session = result.agent.session;
      const change = { kind: 'goal/change', version: 1 };
      const prior = session.ownEvents().findLast(event => event.type === 'goal/change')?.data;
      if (prior?.goal && !prior.goal.id.startsWith('workbench-task-status-')) throw new Error('Unexpected non-fixture goal');
      const goal = prior?.goal;
      if (!goal && (operation === 'start-goal' || operation === 'pause-goal')) {
        const now = Date.now();
        const definition = { id: 'workbench-task-status-' + randomUUID(), objective: 'Keep the Workbench fixture goal unfinished', maxGoalRounds: 10 };
        const snapshot = (operation, phase, revision) => ['goal/change', {
          ...change, operation, roundsStarted: 0, createdAt: now, updatedAt: now,
          goal: { ...definition, phase, revision },
        }];
        // Seed the real goal projection without activating its continuation driver.
        session.append([snapshot('create', 'active', 1),
          ...(operation === 'pause-goal' ? [snapshot('pause', 'paused', 2)] : [])]);
      } else {
        if (!goal) throw new Error('Missing fixture goal snapshot');
        const { id, revision, objective, maxGoalRounds, phase } = goal;
        const { createdAt, roundsStarted } = prior;
        if (operation === 'clear-goal') {
          session.append('goal/change', {
            ...change, operation: 'clear', cleared: { id, revision: revision + 1 }, clearedAt: Date.now(),
          });
        } else {
          const [mutation, nextPhase] = {
            'pause-goal': ['pause', 'paused'], 'block-goal': ['block', 'blocked'], 'complete-goal': ['complete', 'complete'],
          }[operation] ?? [];
          if (!mutation || (mutation !== 'complete' && phase !== 'active') || phase === 'complete') {
            throw new Error('Unexpected fixture transition: ' + phase + ' → ' + operation);
          }
          session.append('goal/change', {
            ...change, operation: mutation, createdAt, roundsStarted, updatedAt: Date.now(),
            goal: { id, revision: revision + 1, objective, maxGoalRounds, phase: nextPhase,
              ...(nextPhase === 'blocked' ? { blockedReason: { code: 'fixture-blocker', message: 'Waiting for fixture input' } } : {}) },
          });
        }
      }
      await ctx.sessions.flush(session);
      return;
    }
    const id = 'workbench-child-record';
    if (stage === 'done') {
      const agent = ctx.agents.get(id);
      agent.session.append([
        ['step/end', { turn: 1, step: 1 }],
        ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ]);
      delete agent.status;
      ctx.emit('agent/status', { agent, status: agent.status });
      return;
    }
    const result = await ctx.sessionController.resolveAgent('workbench-test-beta');
    if ('error' in result) throw new Error('Missing fixture parent');
    const parent = result.agent.session;
    if (parent && !parent.ownEvents().some(event => event.type === 'subagent/catalog')) {
      const label = 'Inspect workbench fixture';
      const { agent } = await ctx.agents.create({ sessionId: id, meta: { parentSession: parent.id, origin: 'subagent', cwd: config.path } });
      const record = agent.session;
      record.append([
        ['session/title', { title: label, source: { kind: 'fallback' }, messageSeqs: [] }],
        ['subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'spawn', label }],
        ['turn/start', { turn: 1 }],
        ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: 'Inspect the sample directory' }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
        ['step/start', { turn: 1, step: 1 }],
        ['request/header', { header: { config: { provider: 'fixture', model: 'Fixture model', reasoningEffort: 'high' } }, reason: 'initial' }],
        ['assistant/message', { turn: 1, step: 1, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: { id: randomUUID(), role: 'assistant',
          content: [{ type: 'text', text: '**Directory checked**' }], source: { kind: 'model', provider: 'fixture', model: 'Fixture model' } } }, { surfaceOp: 'append' }],
      ]);
      parent.append('subagent/catalog', { version: 1, childId: id, childCreatedAt: Date.now(), mode: 'one-shot', label });
      Object.defineProperty(agent, 'status', { configurable: true, value: 'running' });
      ctx.emit('agent/status', { agent, status: agent.status });
    }
  };
  async function recordUnreadTurn({ action, sessionId, reply, completeGoal }) {
    const result = await ctx.sessionController.resolveAgent(sessionId);
    if ('error' in result) throw new Error('Missing unread fixture session: ' + sessionId);
    const { agent } = result;
    const { session } = agent;
    const lastTurn = session.ownEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0;
    if (action === 'start') {
      const turn = lastTurn + 1;
      // Supply the same lifecycle signal seen by uiSession, but do not admit a
      // model request. Completion itself goes through the real Session log.
      Object.defineProperty(agent, 'status', { configurable: true, value: 'running' });
      ctx.emit('agent/status', { agent, status: agent.status });
      session.append([
        ['turn/start', { turn }],
        ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: 'Request for ' + reply }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
        ['step/start', { turn, step: 1 }],
      ]);
    } else if (action === 'finish') {
      if (agent.status !== 'running' || session.ownEvents().some(event => event.type === 'turn/end' && event.data.turn === lastTurn)) {
        throw new Error('Unread fixture must finish an open turn');
      }
      session.append([
        ['assistant/message', { turn: lastTurn, step: 1, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: {
          id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: reply }], source: { kind: 'model', provider: 'fixture', model: 'Fixture model' },
        } }, { surfaceOp: 'append' }],
        ['step/end', { turn: lastTurn, step: 1 }],
      ]);
      if (completeGoal) await recordSubagent('complete-goal:' + sessionId);
      session.append('turn/end', { turn: lastTurn, reason: { kind: 'completed' } });
      delete agent.status;
      ctx.emit('agent/status', { agent, status: agent.status });
    } else throw new Error('Unknown unread fixture action: ' + action);
    await ctx.sessions.flush(session);
    return { turn: action === 'start' ? lastTurn + 1 : lastTurn };
  }
  if (config.unreadRecoveryOnly) {
    const betaId = 'workbench-test-beta';
    const beta = await ctx.sessionController.resolveAgent(betaId);
    if ('error' in beta) throw new Error('Missing scrollable unread fixture');
    if (!beta.agent.session.ownEvents().some(event => event.type === 'assistant/message')) {
      const reply = Array.from({ length: 45 }, (_, index) => 'Previously read history paragraph ' + (index + 1)).join('\\n\\n');
      await recordUnreadTurn({ action: 'start', sessionId: betaId, reply: 'scrollable history' });
      await recordUnreadTurn({ action: 'finish', sessionId: betaId, reply });
    }
    const sessionId = 'workbench-test-history';
    const result = await ctx.sessionController.resolveAgent(sessionId);
    if ('error' in result) throw new Error('Missing historical Goal fixture');
    if (!result.agent.session.ownEvents().some(event => event.type === 'goal/change')) {
      await recordSubagent('start-goal:' + sessionId);
      const reply = 'Historical Goal fixture reply';
      await recordUnreadTurn({ action: 'start', sessionId, reply });
      await recordUnreadTurn({ action: 'finish', sessionId, reply, completeGoal: true });
    }
  }
  let scheduledFixture;
  async function updateScheduledFixture(action) {
    if (action === 'create') {
      scheduledFixture = await ctx.schedule.create({
        title: 'Session clock fixture', prompt: 'Future test task.',
        timing: { kind: 'at', at: new Date(Date.now() + 24 * 60 * 60_000).toISOString() },
        target: { kind: 'session', sessionId: 'workbench-test-alpha' },
      });
    } else if (scheduledFixture && action.startsWith('target:')) {
      const sessionId = action.slice('target:'.length);
      const target = sessionId === 'new' ? { kind: 'new' } : { kind: 'session', sessionId };
      await ctx.schedule.edit({ id: scheduledFixture.id, action: 'update', patch: { target } });
    } else if (scheduledFixture) {
      await ctx.schedule.edit(action === 'delete'
        ? { id: scheduledFixture.id, action: 'delete' }
        : { id: scheduledFixture.id, action: 'update', patch: { active: action === 'resume' } });
    }
  }
  async function requestInteraction(kind, sessionId) {
    const result = await ctx.sessionController.resolveAgent(sessionId);
    if ('error' in result) throw new Error('Missing pending-interaction fixture session: ' + sessionId);
    const { agent } = result;
    let answer;
    if (kind === 'approval') {
      // The native approval service requires an open turn for the audit pair.
      // No tool is invoked and no model request is made by this fixture.
      const session = agent.session;
      const turn = (session.ownEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1;
      session.append('turn/start', { turn });
      try {
        answer = await ctx.approval.request({ agent, toolName: 'fixture_approval', reason: 'Allow the fixture action?' });
      } finally {
        session.append('turn/end', { turn, reason: { kind: 'completed' } });
      }
    } else {
      const question = kind === 'plan-review' ? {
        id: 'plan-review', question: 'Approve the fixture plan?',
        detail: '# Workbench fixture plan\\n\\nCheck the sidebar, then confirm the result.',
        options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      } : {
        id: 'pending-question', question: 'Choose the fixture account',
        options: [{ label: 'Personal' }, { label: 'Work' }],
      };
      // Plan mode submits this same native review intent to userQuestions.ask.
      answer = await ctx.userQuestions.ask({ agent, questions: [question] });
    }
    const answerPath = config.activity + '.pending-answer';
    await writeFile(answerPath + '.tmp', JSON.stringify(answer));
    await rename(answerPath + '.tmp', answerPath);
  }
  async function recordQuestionReply(kind) {
    const agent = ctx.agents.get('workbench-test-alpha');
    const { session } = agent;
    const turn = (session.ownEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1;
    const userMessage = (text, source = { kind: 'user' }) => ['user/message', {
      id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source,
    }, { surfaceOp: 'append' }];
    const callId = randomUUID();
    const name = 'ask_user_question';
    // request/header is the official projection's timed-schema discriminator:
    // ask_user_question.parameters.properties must declare timeout. This is
    // a synthetic model request, not a forged projection or running model.
    const questionToolSchema = { name, description: 'Synthetic timed question fixture', parameters: {
      type: 'object', properties: {
        questions: { type: 'array', items: { type: 'object', properties: {
          id: { type: 'string' }, question: { type: 'string' }, multi_select: { type: 'boolean' },
          options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] } },
        }, required: ['id', 'question'] } }, timeout: { type: 'integer' },
      }, required: ['questions'],
    } };
    const requestHeader = ['request/header', {
      header: { config: { provider: 'fixture', model: 'Fixture model' }, tools: [questionToolSchema] }, reason: 'initial',
    }];
    const questionCall = args => [
      ['assistant/message', { turn, step: 1, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: {
        id: randomUUID(), role: 'assistant', content: [{ type: 'tool-call', id: callId, name, arguments: args }],
        source: { kind: 'model', provider: 'fixture', model: 'Fixture model' },
      } }, { surfaceOp: 'append' }],
      ['tool/call', { turn, step: 1, callId, name, arguments: args }],
    ];
    const questionResult = answer => ['tool/result', { turn, step: 1, message: {
      id: randomUUID(), role: 'tool', toolCallId: callId, content: [{ type: 'text', text: JSON.stringify(answer) }],
      source: { kind: 'tool', callId }, isError: false,
    } }, { surfaceOp: 'append' }];
    if (kind === 'late') {
      // Mirror UserQuestionService.answer's persisted steered user message.
      const questions = [
        { id: 'account', header: 'Account', question: 'Which account should be used for this recorded action?',
          options: [{ label: 'Personal account' }, { label: 'Work account' }] },
        { id: 'reference', question: 'Which reference should the running task keep after this reply?' },
        { id: 'notes', question: 'Any additional notes?' },
      ];
      const answers = [
        { id: 'account', selected: ['Work account'] },
        { id: 'reference', selected: [], custom: '自定义参考 ' + 'receipt-path-'.repeat(18) + 'end' },
        { id: 'notes', selected: [] },
      ];
      session.append([
        ['turn/start', { turn }],
        userMessage('Before the recorded question reply'),
        ['step/start', { turn, step: 1 }],
        requestHeader,
        ...questionCall(JSON.stringify({ timeout: 1, questions })),
        questionResult({ pending: true, callId }),
        ['step/end', { turn, step: 1 }],
        ['step/start', { turn, step: 2 }],
        userMessage(JSON.stringify({ kind: 'answer_to_pending_question', tool: name, callId, questions, answers }),
          { kind: 'user-question-reply', callId, outcome: 'answered' }),
        userMessage('After the recorded question reply'),
        ['step/end', { turn, step: 2 }],
        ['turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } }],
      ]);
    } else if (kind === 'foreground') {
      const questions = [
        { id: 'regions', question: 'Which fixture regions should be included?', multiSelect: true,
          options: [{ label: 'North region' }, { label: 'South region' }, { label: 'West region' }] },
        { id: 'reference', question: 'Which exact reference should be preserved?' },
      ];
      const args = JSON.stringify({ timeout: 120, questions: questions.map(({ multiSelect, ...question }) => ({ ...question, multi_select: multiSelect })) });
      session.append([
        ['turn/start', { turn }],
        userMessage('Start the foreground question fixture'),
        ['step/start', { turn, step: 1 }],
        requestHeader,
        ...questionCall(args),
      ]);
      // Use the real foreground card and the real returned answer, then log
      // the same tool result the native executor would log. No model runs.
      const answer = await ctx.userQuestions.askTimed({ agent, questions }, callId, 120000);
      session.append([
        questionResult(answer),
        ['step/end', { turn, step: 1 }],
        ['step/start', { turn, step: 2 }],
        ['assistant/message', { turn, step: 2, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: {
          id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: 'The recorded answers were received.' }],
          source: { kind: 'model', provider: 'fixture', model: 'Fixture model' },
        } }, { surfaceOp: 'append' }],
        ['step/end', { turn, step: 2 }],
        ['turn/end', { turn, reason: { kind: 'completed' } }],
      ]);
    }
    await ctx.sessions.flush(session);
  }
  const summaryParents = ['workbench-summary-owner', 'workbench-summary-test', 'workbench-summary-review'];
  let disposeSummaryPlacement;
  const summaryPlacement = () => {
    disposeSummaryPlacement?.();
    disposeSummaryPlacement = ctx.provide('sessionBridgeWorkspace', {
      lookup: ids => ids.filter(id => summaryParents.includes(id) || id === 'workbench-summary-cached').map(sessionId => ({ sessionId, workspaceId: workspace.workspaceId })),
    });
  };
  ctx.effect(() => () => disposeSummaryPlacement?.());
  if (existsSync(config.activity + '.summary-seeded')) summaryPlacement();
  async function summaryContext(action) {
    const paths = { project: await realpath(config.path), cwd: await realpath(config.summaryCwd), next: await realpath(config.summaryNextCwd) };
    if (action === 'seed') {
      for (const [index, sessionId] of summaryParents.entries()) {
        await ctx.sessionController.create({ cwd: paths.cwd, sessionId });
        await ctx.sessionController.rename({ sessionId, title: ['Summary owner', 'Summary test', 'Summary review'][index] });
        const session = ctx.agents.get(sessionId).session;
        session.append([
          ['turn/start', { turn: 1 }],
          ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: 'Synthetic ordinary independent summary session' }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
          ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
        ]);
        await ctx.sessions.flush(session);
      }
      const parent = ctx.agents.get(summaryParents[0]).session;
      for (const [id, title] of [['blank', 'Summary blank created'], ['failed', 'Summary failed target'], ['user-json', 'Summary user JSON target']]) {
        await ctx.sessionController.create({ cwd: paths.cwd, sessionId: 'workbench-summary-' + id });
        await ctx.sessionController.rename({ sessionId: 'workbench-summary-' + id, title });
      }
      const native = await ctx.agents.create({ sessionId: 'workbench-summary-native', meta: { cwd: paths.cwd, parentSession: parent.id } });
      await ctx.sessionController.rename({ sessionId: native.agent.id, title: 'Summary native created' });
      const child = await ctx.agents.create({ sessionId: 'workbench-summary-child', meta: { cwd: paths.cwd, parentSession: parent.id, origin: 'subagent' } });
      child.agent.session.append('subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'spawn', label: 'Summary real child' });
      parent.append('subagent/catalog', { version: 1, childId: child.agent.id, childCreatedAt: Date.now(), mode: 'one-shot', label: 'Summary real child' });
      const output = sessionId => JSON.stringify({ sessionId, named: true, title: 'Synthetic created result', workspaceAttached: false, sidebarPlacementStored: true, notice: null });
      parent.append([
        ['turn/start', { turn: 2 }],
        ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: output('workbench-summary-user-json') }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
        ['step/start', { turn: 2, step: 1 }],
        ['assistant/message', { turn: 2, step: 1, usage: { inputTokens: 4, outputTokens: 2 }, stream: [], message: {
          id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'Fixture model' },
          content: ['blank', 'native', 'failed'].map(suffix => ({ type: 'tool-call', id: 'summary-create-' + suffix, name: 'session_bridge_create', arguments: '{}' })),
        } }, { surfaceOp: 'append' }],
        ...[['blank', false], ['native', false], ['failed', true]].flatMap(([suffix, isError]) => {
          const callId = 'summary-create-' + suffix;
          return [
            ['tool/call', { turn: 2, step: 1, callId, name: 'session_bridge_create', arguments: '{}' }],
            ['tool/result', { turn: 2, step: 1, message: { id: randomUUID(), role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, isError, content: [{ type: 'text', text: output('workbench-summary-' + suffix) }] } }, { surfaceOp: 'append' }],
          ];
        }),
        ['step/end', { turn: 2, step: 1 }],
        ['turn/end', { turn: 2, reason: { kind: 'completed' } }],
      ]);
      await ctx.sessions.flush(parent);
      await ctx.sessions.flush(native.agent.session);
      await ctx.sessions.flush(child.agent.session);
      summaryPlacement();
      await writeFile(config.activity + '.summary-seeded', 'seeded');
    } else if (action === 'seed-hot') {
      const sessionId = 'workbench-summary-cached';
      await ctx.sessionController.create({ cwd: paths.cwd, sessionId });
      await ctx.sessionController.rename({ sessionId, title: 'Summary cached parent' });
      const session = ctx.agents.get(sessionId).session;
      const allowed = new Set(['turn/start', 'turn/end', 'step/start', 'step/end', 'user/message', 'assistant/message', 'tool/call', 'tool/result']);
      session.append(ctx.agents.get(summaryParents[0]).session.ownEvents().filter(event => allowed.has(event.type)).map(event => [event.type, event.data,
        ...(['user/message', 'assistant/message', 'tool/result'].includes(event.type) ? [{ surfaceOp: 'append' }] : [])]));
      await ctx.sessions.flush(session);
    } else if (action === 'change-directory') {
      const agent = ctx.agents.get(summaryParents[0]);
      await ctx.workingDirectory.set(agent, paths.next, new AbortController().signal);
      await ctx.sessions.flush(agent.session);
    } else if (action === 'remove-placement') {
      disposeSummaryPlacement?.(); disposeSummaryPlacement = undefined;
    } else if (action === 'restore-placement') summaryPlacement();
    else throw new Error('Unknown Summary fixture action: ' + action);
    return { ...paths, workspaceId: workspace.workspaceId };
  }
  let lastActivityEvent;
  const recordActivity = () => {
    const { id, text, eventId } = JSON.parse(readFileSync(config.activity, 'utf8'));
    // fs polling may notify twice for a truncate/write; each issued event is consumed once.
    if (eventId && lastActivityEvent === eventId) return;
    lastActivityEvent = eventId;
    if (id === 'dispatched-chats-fixture') {
      const report = async value => {
        const path = config.activity + '.dispatched-chats';
        await writeFile(path + '.tmp', JSON.stringify({ eventId, ...value }));
        await rename(path + '.tmp', path);
      };
      void dispatchedChatsFixture(ctx, config, JSON.parse(text), randomUUID)
        .then(() => report({}), error => report({ error: String(error) }));
      return;
    }
    if (id === 'summary-context-fixture') {
      const report = async value => {
        const path = config.activity + '.summary-context';
        await writeFile(path + '.tmp', JSON.stringify({ eventId, ...value }));
        await rename(path + '.tmp', path);
      };
      void summaryContext(text).then(report, error => report({ error: String(error) }));
      return;
    }
    if (id === 'pending-interaction-fixture') {
      const [kind, sessionId] = text.split(':', 2);
      void requestInteraction(kind, sessionId).catch(error => ctx.logger.warn('Pending interaction fixture failed: %s', error));
      return;
    }
    if (id === 'schedule-clock-fixture') {
      void updateScheduledFixture(text).catch(error => ctx.logger.warn('Scheduled clock fixture failed: %s', error));
      return;
    }
    if (id === 'question-reply-fixture') {
      void recordQuestionReply(text).catch(error => ctx.logger.warn('Question reply fixture failed: %s', error));
      return;
    }
    if (id === 'unread-turn-fixture') {
      const report = async value => {
        const path = config.activity + '.unread-turn';
        await writeFile(path + '.tmp', JSON.stringify({ eventId, ...value }));
        await rename(path + '.tmp', path);
      };
      void recordUnreadTurn(JSON.parse(text))
        .then(report, error => report({ error: String(error) }))
        .catch(error => ctx.logger.warn('Unread turn fixture failed: %s', error));
      return;
    }
    if (id === 'turn-error-fixture') {
      const session = ctx.agents.get('workbench-test-alpha').session;
      const turn = (session.ownEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1;
      // A synthetic durable failure exercises the real terminal Chat node without sending a request.
      session.append([
        ['turn/start', { turn }],
        ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text: 'Show the model service status' }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
        ['step/start', { turn, step: 1 }],
        ['step/end', { turn, step: 1 }],
        ['turn/end', { turn, reason: { kind: 'error', error: { code: 'SERVER', message: text } } }],
      ]);
      return;
    }
    if (id === 'question-card-fixture') {
      const agent = ctx.agents.get('workbench-test-alpha');
      const options = [
        { label: 'Personal', description: 'Use the personal account.' },
        { label: 'Work', description: 'Use the work account.' },
      ];
      const questions = text === 'comparison' ? [{
        id: 'comparison', header: 'Question', question: '你希望用哪个窗口宽度对比 Codex 和 DSH 的提问卡片？',
        options: ['按你截图里的宽度（推荐）', '按窄窗口宽度', '宽窗和窄窗都看'].map(label => ({ label })),
      }] : [{ id: 'account', header: '账号', question: '选择用于本次操作的账号', options }];
      if (text === 'batch') questions.push({ id: 'backup', question: 'Choose backup accounts', multiSelect: true, options });
      void ctx.userQuestions.ask({ agent, questions })
        .then(async answer => {
          const answerPath = config.activity + '.answer';
          await writeFile(answerPath + '.tmp', JSON.stringify(answer));
          await rename(answerPath + '.tmp', answerPath);
        })
        .catch(error => ctx.logger.warn('Question card fixture failed: %s', error));
      return;
    }
    if (id === 'running-fixture') {
      const agent = ctx.agents.get('workbench-test-beta');
      if (!agent) return;
      // Publish a controlled status transition without contacting a model.
      if (text === 'running') Object.defineProperty(agent, 'status', { configurable: true, value: 'running' });
      else delete agent.status;
      ctx.emit('agent/status', { agent, status: agent.status });
      return;
    }
    if (id === 'subagent-fixture') {
      const fixtureStatus = id => {
        const agent = ctx.agents.get(id);
        return agent ? agent.status ?? 'idle' : 'missing';
      };
      void recordSubagent(text).then(() => writeFile(config.activity + '.subagent-status', JSON.stringify({
        eventId, parent: fixtureStatus('workbench-test-beta'), child: fixtureStatus('workbench-child-record'),
      }))).catch(error => ctx.logger.warn('Subagent fixture failed: %s', error));
      return;
    }
    if (id === 'session-deletion-fixture') {
      void (async () => {
        const locations = {};
        for (const mode of ['cold', 'live']) {
          const sessionId = 'workbench-delete-' + mode;
          const handle = await ctx.agents.create({ sessionId, meta: { cwd: config.deletionPath } });
          const session = handle.agent.session;
          session.append([
            ['turn/start', { turn: 1 }],
            ['turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }],
          ]);
          await ctx.sessionController.rename({ sessionId, title: 'Delete fixture ' + mode });
          await ctx.sessions.flush(session);
          if (mode === 'cold') await handle.dispose();
          locations[mode] = (await ctx.sessionPersistence.stat(sessionId)).location.path;
        }
        await writeFile(config.deletionLocations, JSON.stringify(locations));
      })().catch(error => ctx.logger.warn('Deletion fixture failed: %s', error));
      return;
    }
    const session = ctx.agents.get(id)?.session;
    if (!session) return;
    const turn = (session.ownEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1;
    session.append([
      ['turn/start', { turn }],
      ['user/message', { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }, { surfaceOp: 'append' }],
      ['turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } }],
    ]);
  };
  ctx.effect(() => {
    watchFile(config.activity, { interval: 100 }, (current, previous) => {
      if (current.isFile() && current.mtimeMs !== previous.mtimeMs) recordActivity();
    });
    return () => unwatchFile(config.activity);
  });
}
`);
  await writeFile(join(directory, 'lib/client.js'), `window.__ModuleLoader__.load({id:'dsh-workbench-probe',factory:require=>{
const React = require('react');
return {inject:['slots','sidebarRightTabs','sessions'],apply(ctx){
 ctx.effect(() => {
   window.__workbenchSummaryProbe = {
     projection: id => ctx.sessions.list.getSnapshot().projectionsBySession[id],
     refresh: id => ctx.sessions.refreshProjections(id),
   };
   return () => { delete window.__workbenchSummaryProbe; };
 });
 // Register on demand so tests cover both absent and available providers.
 let disposeForge;
 ctx.effect(()=>{
   const configure = event => {
     disposeForge?.();
     disposeForge = undefined;
     if (!event.detail) return;
     const paths = event.detail;
      let revision = 0;
      const reads = [];
      const changed = () => { revision++; };
      window.addEventListener('workbench-probe-forge-update', changed);
      window.__workbenchProbeForge = { reads, refreshes: [], baseReads: [], commitReads: [], large: false,
         roots: {}, holdOptions: false, pendingOptions: [],
         releaseOptions() { for (const resolve of this.pendingOptions.splice(0)) resolve(); } };
       const settleOptions = async value => {
         if (window.__workbenchProbeForge.holdOptions) await new Promise(resolve => window.__workbenchProbeForge.pendingOptions.push(resolve));
         return { ok: true, value };
       };
      const file = (path, patch = {}) => ({ path, previousPath: null, status: 'modified', binary: false,
        oversized: false, untracked: false, additions: 0, deletions: 0, digest: path + ':stable',
        hunks: [], layer: 'implementation', ...patch });
      const diff = () => ({ base: 'origin/workbench-fixture-base', omitted: 2, files: [
        file('src/long-lines.ts', { additions: 9, deletions: 2, digest: 'long-lines:' + revision,
          hunks: [{ oldStart: 10, oldLines: 3, newStart: 10, newLines: 10, lines: [
            ' shared context', '-' + 'old-value '.repeat(90) + 'OLD_LINE_END_MARKER', '-old companion',
            '+' + 'new-value '.repeat(90) + 'NEW_LINE_END_MARKER',
            ...Array.from({ length: 8 }, (_, index) => revision && index === 7 ? '+REFRESHED_DIFF_MARKER' : '+new companion ' + index),
          ] }, { oldStart: 40, oldLines: 6, newStart: 47, newLines: 6, lines: [
            ' export const title = "中文 syntax string";',
            ' /* multiline comment begins',
            ' const fake = "still comment";',
            ' comment ends */',
            ' const literal = "<img src=x onerror=globalThis.__unsafeDiff=1>";',
            ' export function ready(): boolean { return true; }',
          ] }] }),
        file('src/second.ts', { previousPath: 'src/previous.ts', status: 'renamed', additions: 3, deletions: 1,
          hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 3,
            lines: ['-second old', '+second new', '+second extra one', '+second extra two'] }] }),
        file('assets/fixture.bin', { binary: true }),
        file('docs/renamed.md', { previousPath: 'docs/original.md', status: 'renamed' }),
        file('generated/oversized.txt', { status: 'added', oversized: true, untracked: true }),
      ] });
     // Distinct paths, totals and markers detect reading the wrong comparison.
      const fromSha = 'a'.repeat(40), headSha = 'b'.repeat(40);
      const scopedDiff = scope => {
        if (!scope || typeof scope !== 'object') throw new Error('Missing localDiff scope');
        if (!['branch', 'uncommitted', 'unstaged', 'staged'].includes(scope.kind)) throw new Error('Invalid localDiff kind');
        if (scope.kind === 'branch') {
          if (!Object.hasOwn(scope, 'base') || !Object.hasOwn(scope, 'commits')) throw new Error('Incomplete branch scope');
          if (scope.base !== null && !['refs/remotes/origin/main', 'refs/heads/main'].includes(scope.base)) throw new Error('Invalid branch base');
          if (scope.commits && (![fromSha, headSha].includes(scope.commits.from) || ![fromSha, headSha].includes(scope.commits.to))) throw new Error('Invalid commit range');
        } else if (Object.keys(scope).some(key => key !== 'kind')) throw new Error('Unexpected non-branch scope field');
        const base = scope.kind === 'branch' ? scope.base ?? 'origin/workbench-fixture-base' : null;
        const marker = scope.kind !== 'branch' ? scope.kind.toUpperCase()
          : scope.commits ? 'COMMIT_RANGE' : scope.base ? 'EXPLICIT_BASE' : null;
        if (marker) {
          const count = scope.kind === 'staged' ? 2 : scope.kind === 'unstaged' ? 3 : scope.kind === 'uncommitted' ? 4 : scope.commits ? 2 : 1;
          return { base, omitted: 0, files: Array.from({ length: count }, (_, index) =>
            file('scope/' + marker.toLowerCase() + '-' + index + '.ts', { additions: index + 1, deletions: 1,
              digest: marker + ':' + index, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1,
                lines: ['-previous ' + marker, '+' + marker + '_MARKER_' + index] }] })) };
        }
        const result = diff();
        if (window.__workbenchProbeForge.large) result.files.push(...Array.from({ length: 24 }, (_, index) =>
          file('large/file-' + index + '.ts', { additions: 300, hunks: [0, 1].map(hunk => ({
            oldStart: hunk * 200 + 1, oldLines: 0, newStart: hunk * 200 + 1, newLines: 150,
            lines: Array.from({ length: 150 }, (_, line) => hunk === 0 && line === 0
              ? '+LARGE_DIFF_MARKER_' + index : '+large file ' + index + ' hunk ' + hunk + ' line ' + line),
          })) })));
        return result;
      };
      const release = ctx.provide('remote.forgePanel', {
        async diffBases(sessionId, head, query, signal) {
          if (head !== null) throw new Error('Expected current checkout for branch search');
          window.__workbenchProbeForge.baseReads.push({ sessionId, query, aborted: signal.aborted, revision });
          const match = item => item.name.toLowerCase().includes(query.toLowerCase());
          return settleOptions({ automatic: { name: 'origin/workbench-fixture-base', worktree: false },
            remote: [{ ref: 'refs/remotes/origin/main', name: 'origin/main' }].filter(match),
            local: [{ ref: 'refs/heads/main', name: 'main' }].filter(match) });
        },
        async localCommits(sessionId, head, base, signal) {
          if (head !== null) throw new Error('Expected current checkout for commits');
          window.__workbenchProbeForge.commitReads.push({ sessionId, base, aborted: signal.aborted, revision });
          if (base !== null && !['refs/remotes/origin/main', 'refs/heads/main'].includes(base)) throw new Error('Invalid localCommits base');
          return settleOptions({ headSha, truncated: false, commits: [
            { sha: headSha, parent: fromSha, title: 'Fixture latest change r' + revision, author: 'Fixture', authoredAt: '2026-11-30T01:00:00Z' },
            { sha: fromSha, parent: 'c'.repeat(40), title: 'Fixture earlier change r' + revision, author: 'Fixture', authoredAt: '2026-11-29T01:00:00Z' },
          ] });
        },
       async localDiff(sessionId, scope, signal) {
          reads.push({ sessionId, scope, aborted: signal.aborted, revision });
          return { ok: true, value: scopedDiff(scope) };
        },
        async refresh(sessionId, signal) {
          window.__workbenchProbeForge.refreshes.push({ sessionId, aborted: signal.aborted });
          return { ok: true, value: undefined };
        },
        follow(sessionId, signal) {
         const stopped = Promise.withResolvers();
         signal.addEventListener('abort', stopped.resolve, { once: true });
         return {
           async *[Symbol.asyncIterator]() {
             const root = window.__workbenchProbeForge.roots[sessionId] ?? paths[sessionId];
             yield root ? { checkout:{state:'ready',checkout:{root,branch:'fixture/compact-preview'}},
                local:{base:'origin/workbench-fixture-base',files:diff().files.map(({path,additions,deletions,binary})=>({path,additions,deletions,binary}))} }
               : { checkout:{state:'none'}, local:null };
             if (!signal.aborted) await stopped.promise;
           },
           dispose() { signal.removeEventListener('abort', stopped.resolve); stopped.resolve(); },
         };
       },
     });
     const unregister = ctx.sidebarRightTabs.register({id:'workbench-probe-forge',kind:'forge-changes',patterns:['dsh-resource://forge-changes/**'],title:()=> 'Fixture Git diff'});
     const unregisterReview = ctx.sidebarRightTabs.register({id:'workbench-probe-review',kind:'forge-panel',title:()=> 'Fixture native review'});
      disposeForge = () => { unregisterReview(); unregister(); release();
        window.removeEventListener('workbench-probe-forge-update', changed); delete window.__workbenchProbeForge; };
   };
   window.addEventListener('workbench-probe-forge',configure);
   return () => { window.removeEventListener('workbench-probe-forge',configure); disposeForge?.(); };
 });
 ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({name:'sidebar.right.pane.tab',key:'workbench-probe-forge'},()=>React.createElement('div',null,'Fixture Git diff body')));
ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({name:'sidebar.right.pane.tab',key:'workbench-probe-review'},()=>React.createElement('div',null,'Fixture native review body')));
 ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'workbench-probe'},()=>React.createElement('h1',{'data-workbench-probe':''},'Workbench extension probe')));
ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'workbench-probe',label:'Workbench probe',order:999},()=>React.createElement('span',null,'◇')));
// Only the Model Picker panel contract is needed here. Its actual UI is tested by that plugin.
function ModelsFixture() {
  const [selected, select] = React.useState(false);
  return React.createElement('main', {className:'dsh-model-management','data-workbench-models-fixture':'',style:{height:'100%',minHeight:0,display:'grid'}},
     React.createElement('nav', {className:'dsh-model-management-nav','aria-label':'Fixture models'}),
    React.createElement('div', {className:'dsh-model-management-body',style:{height:'100%',boxSizing:'border-box',overflow:'auto'}},
      React.createElement('button', {type:'button','aria-pressed':selected,onClick:()=>select(value=>!value)},'Fixture provider'),
      React.createElement('div', {style:{height:'120vh'},'aria-hidden':true})));
}
ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'dsh-model-picker'},ModelsFixture));
ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'dsh-model-picker',label:'Model management fixture',order:998},()=>React.createElement('span',null,'◇')));
}};}});`);
  return directory;
}
