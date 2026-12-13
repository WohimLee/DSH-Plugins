import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import semver from 'semver';
import { ROOT, scanPlugins } from './plugin-lib.mjs';

// Use the same evaluator as the pinned CLI. Never load a plugin or grant an exemption.
const host = createRequire(import.meta.resolve('@deepseek-ai/dsh/package.json'));
const { evaluatePluginCompatibility } = host('@deepseek-ai/dsh-app-boot');

export function checkCompatibility(manifests, target) {
  if (!semver.valid(target)) throw new Error('Usage: pnpm check:compatibility --target <exact DSH version>');
  return manifests.map(manifest => ({
    name: manifest.name,
    version: manifest.version,
    requirement: manifest.engines?.dsh,
    unmet: evaluatePluginCompatibility(manifest, {}, target)?.requirements,
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(ROOT, 'scripts/check-compatibility.mjs')) {
  try {
    const { values } = parseArgs({ options: { target: { type: 'string' } } });
    const rows = checkCompatibility((await scanPlugins()).map(plugin => plugin.manifest), values.target);
    console.log(`DSH ${values.target} · repository manifests only · no runtime tests`);
    for (const row of rows) {
      const result = row.unmet ? 'BLOCKED' : 'MATCH';
      console.log(`${result} ${row.name}@${row.version} engines.dsh=${row.requirement}`);
    }
    if (rows.some(row => row.unmet)) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
