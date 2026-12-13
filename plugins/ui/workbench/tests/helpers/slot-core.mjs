import { readFile } from 'node:fs/promises';
import { runInThisContext } from 'node:vm';

// The host entry is now separate. Exercise the same client factory Desktop loads.
const url = new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-slots/client'));
const source = await readFile(url, 'utf8');
let slots;
runInThisContext(`(window => {
${source}
})`, { filename: url.pathname })({
  __ModuleLoader__: { load({ factory }) { slots = factory(); } },
});
export const { SlotCore } = slots;
