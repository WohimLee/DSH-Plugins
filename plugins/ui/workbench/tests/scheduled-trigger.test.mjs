import assert from 'node:assert/strict';
import test from 'node:test';
import { readScheduledPrompts } from '../src/client/conversation/scheduled-trigger-data.ts';

const origin = 'This is a scheduled message from the user';
const time = '2026-12-01T07:00:00.000Z';
const input = (text, source = { kind: 'schedule' }) => ({
  source,
  content: [{ type: 'text', text }],
});
const single = (prompt, occurrence = time) => [
  '[SCHEDULE REMINDER]', origin, 'schedule_id_json: "synthetic-id"',
  `occurrence_at: ${occurrence}`, `reminder_prompt_json: ${JSON.stringify(prompt)}`,
].join('\n');
const batch = entries => [
  '[SCHEDULE REMINDER BATCH]', origin, `reminders_json: ${JSON.stringify(entries)}`,
].join('\n');

test('extracts the exact recorded schedule prompt from single delivery framing', () => {
  const prompt = '核对分支\n  "保留缩进" \\n\n明天复查  ';
  assert.deepEqual(readScheduledPrompts(input(single(prompt))), [prompt]);
});

test('extracts every batch prompt in recorded order', () => {
  assert.deepEqual(readScheduledPrompts(input(batch([
    { schedule_id: 'first', occurrence_at: time, reminder_prompt: '第一条\n下一行' },
    { schedule_id: 'second', occurrence_at: time, reminder_prompt: '第二条' },
  ]))), ['第一条\n下一行', '第二条']);
});

test('leaves foreign, malformed and partly unknown notices to the native renderer', () => {
  assert.equal(readScheduledPrompts(input(single('example'), { kind: 'user' })), null);
  assert.equal(readScheduledPrompts(input(single('example', 'not a date'))), null);
  assert.equal(readScheduledPrompts(input(single('example').replace(origin, 'different producer'))), null);
  assert.equal(readScheduledPrompts(input(single('example') + '\nmore metadata')), null);
  assert.equal(readScheduledPrompts(input(single('  '))), null);
  assert.equal(readScheduledPrompts(input(batch([
    { schedule_id: 'first', occurrence_at: time, reminder_prompt: 'example' },
    { schedule_id: 'second', occurrence_at: time },
  ]))), null);
  assert.equal(readScheduledPrompts(input(batch([]))), null);
  assert.equal(readScheduledPrompts({
    ...input(single('example')),
    content: [{ type: 'text', text: single('example') }, { type: 'text', text: 'another block' }],
  }), null);
});
