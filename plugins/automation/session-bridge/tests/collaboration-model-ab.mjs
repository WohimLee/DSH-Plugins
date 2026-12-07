import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { CodexAdapter } from '../../../runtime/codex/lib/index.js';

// Explicit live-model probe. Feed it only requests exported by the isolated host test.
// Use a configured Codex login through its own adapter. Never execute proposed tools.
const [fixture, codexHome, model, reasoningEffort, group] = process.argv.slice(2);
assert.ok(fixture && codexHome && isAbsolute(codexHome) && model && reasoningEffort,
  'Usage: node collaboration-model-ab.mjs <isolated request export> <absolute Codex profile> <model> <effort> [group]');
const pairs = JSON.parse(await readFile(fixture, 'utf8')).filter(pair => !group || pair.group === group);
assert.ok(pairs.length, 'no matching prompt pairs');
const adapter = new CodexAdapter({ codexHome });
try {
  assert.ok(await adapter.connected(), 'the configured Codex profile is unavailable');
  for (const [index, pair] of pairs.entries()) {
    const order = index % 2 === 0 ? ['control', 'candidate'] : ['candidate', 'control'];
    const result = {};
    for (const variant of order) {
      const calls = [];
      let failure;
      for await (const chunk of adapter.stream({
        provider: 'codex', model, reasoningEffort,
        messages: pair[variant].messages,
        tools: pair[variant].tools,
        signal: AbortSignal.timeout(45_000),
      })) {
        if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') calls.push(chunk.block.name);
        if (chunk.type === 'finish' && ['error', 'aborted'].includes(chunk.reason.kind)) {
          failure = chunk.reason.failure.code;
        }
      }
      result[variant] = { calls, ...(failure === undefined ? {} : { failure }) };
    }
    console.log(JSON.stringify({ group: pair.group, name: pair.name, expected: pair.expected, model, reasoningEffort, ...result }));
  }
} finally {
  adapter.dispose();
}
