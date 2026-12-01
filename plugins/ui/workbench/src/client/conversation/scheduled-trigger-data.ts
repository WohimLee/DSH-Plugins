import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';

type ScheduledTriggerInput = Pick<ChatNode<'turn-trigger'>['data'], 'content' | 'source'>;

const origin = 'This is a scheduled message from the user';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(value: string | undefined, prefix: string): unknown {
  if (value === undefined || !value.startsWith(prefix)) return undefined;
  try {
    return JSON.parse(value.slice(prefix.length)) as unknown;
  } catch {
    return undefined;
  }
}

function validReminder(id: unknown, time: unknown, prompt: unknown): prompt is string {
  return typeof id === 'string' && id.trim() !== ''
    && typeof time === 'string' && Number.isFinite(Date.parse(time))
    && typeof prompt === 'string' && prompt.trim() !== '';
}

/** Extract the instructions actually sent by the host's single or batch formatter. */
export function readScheduledPrompts({ content, source }: ScheduledTriggerInput): readonly string[] | null {
  if (!isRecord(source) || source.kind !== 'schedule' || content.length !== 1) return null;
  const block = content[0];
  if (block?.type !== 'text') return null;

  const lines = block.text.split('\n');
  if (lines[1] !== origin) return null;
  if (lines[0] === '[SCHEDULE REMINDER]' && lines.length === 5) {
    const id = readJson(lines[2], 'schedule_id_json: ');
    const timePrefix = 'occurrence_at: ';
    const time = lines[3].startsWith(timePrefix) ? lines[3].slice(timePrefix.length) : undefined;
    const prompt = readJson(lines[4], 'reminder_prompt_json: ');
    return validReminder(id, time, prompt) ? [prompt] : null;
  }

  if (lines[0] !== '[SCHEDULE REMINDER BATCH]' || lines.length !== 3) return null;
  const batch = readJson(lines[2], 'reminders_json: ');
  if (!Array.isArray(batch) || batch.length === 0) return null;
  const prompts: string[] = [];
  for (const entry of batch as unknown[]) {
    if (!isRecord(entry) || !validReminder(entry.schedule_id, entry.occurrence_at, entry.reminder_prompt)) return null;
    prompts.push(entry.reminder_prompt);
  }
  return prompts;
}
