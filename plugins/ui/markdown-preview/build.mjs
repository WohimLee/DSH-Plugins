import { build } from 'esbuild';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const licenseName = /^(?:licen[cs]e|copying|unlicense)(?:$|[._-])/i;
const noticeName = /^(?:notice|copyright)(?:$|[._-])/i;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export async function thirdPartyNotices(metafile, absWorkingDir) {
  const roots = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      if (bytesInOutput === 0) continue;
      const parts = resolve(absWorkingDir, input).split(sep);
      // pnpm paths can contain several node_modules segments; the innermost owns the input.
      const packageStart = parts.lastIndexOf('node_modules') + 1;
      if (!packageStart) continue;
      const packageEnd = packageStart + (parts[packageStart].startsWith('@') ? 2 : 1);
      roots.add(parts.slice(0, packageEnd).join(sep));
    }
  }

  const packages = new Map();
  for (const root of roots) {
    const { name, version, license } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
    if (!name || !version) throw new Error(`Missing package name or version in ${root}`);
    const id = `${name}@${version}`;
    if (!packages.has(id)) packages.set(id, { name, version, documents: new Set() });
    const { documents } = packages.get(id);
    let hasLicense = false;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const filename = entry.name;
      const isLicense = licenseName.test(filename);
      if (!entry.isFile() || (!isLicense && !noticeName.test(filename))) continue;
      const text = await readFile(resolve(root, filename), 'utf8');
      hasLicense ||= isLicense && text.trim().length > 0;
      documents.add(`--- ${filename} ---\n${text}`);
    }
    if (!hasLicense) {
      throw new Error(`Bundled package ${id} has no nonempty shipped license file (package.json license: ${JSON.stringify(license) ?? 'not declared'}). Inspect the exact upstream release before distributing.`);
    }
  }

  const sections = [...packages.values()]
    .sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version))
    .map(({ name, version, documents }) => `=== ${name}@${version} ===\n\n${[...documents].sort(compare).join('\n\n')}`);
  return ['Third-party license and notice texts for dependencies bundled by esbuild.', ...sections].join('\n\n') + '\n';
}

async function main() {
  const absWorkingDir = fileURLToPath(new URL('.', import.meta.url));
  const require = createRequire(import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
  const { metafile, outputFiles } = await build({
    absWorkingDir, entryPoints: ['src/client/index.tsx'], outfile: 'lib/client.js', bundle: true,
    format: 'cjs', platform: 'browser', target: 'es2022', loader: { '.css': 'text' }, legalComments: 'linked',
    external: ['react', 'react-dom', 'react/jsx-runtime'], metafile: true, write: false,
    banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
    footer: { js: 'return module.exports;}});' },
  });
  const notices = await thirdPartyNotices(metafile, absWorkingDir);
  const compiler = resolve(dirname(require.resolve('typescript/package.json')), 'bin/tsc');
  execFileSync(process.execPath, [compiler, '-p', 'tsconfig.json'], { cwd: absWorkingDir, stdio: 'inherit' });
  for (const output of outputFiles) await writeFile(output.path, output.contents);
  await writeFile(resolve(absWorkingDir, 'lib/THIRD-PARTY-NOTICES.txt'), notices);
}

if (import.meta.main) await main();
