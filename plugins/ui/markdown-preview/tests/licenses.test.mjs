import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { thirdPartyNotices } from '../build.mjs';

async function addPackage(workdir, location, manifest, files) {
  const root = join(workdir, location);
  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', ...manifest }));
  await writeFile(join(root, 'dist/package.json'), JSON.stringify({ type: 'module', sideEffects: manifest.sideEffects }));
  await writeFile(join(root, 'dist/index.js'), 'console.log("bundled code");');
  for (const [filename, text] of Object.entries(files)) await writeFile(join(root, filename), text);
}

test('esbuild contributions produce sorted, deduplicated package licenses and notices', async () => {
  await using workdir = await mkdtempDisposable(join(tmpdir(), 'markdown-notices-'));
  const scoped = 'node_modules/.pnpm/scoped-on-disk/node_modules/@scope/zeta';
  const duplicate = 'node_modules/.pnpm/duplicate-on-disk/node_modules/@scope/zeta';
  const alpha = 'node_modules/alpha';
  const older = 'node_modules/nested/node_modules/alpha';
  const shaken = 'node_modules/tree-shaken';
  const original = '  Full license with whitespace and CRLF.\r\n\r\n';
  await addPackage(workdir.path, scoped, { name: '@scope/zeta', version: '2.0.0' }, {
    'LICENCE.md': original, 'NOTICE.txt': 'Original notice.\n',
  });
  await addPackage(workdir.path, duplicate, { name: '@scope/zeta', version: '2.0.0' }, {
    'LICENCE.md': original, 'Notice.extra': 'Notice from second origin.\n',
  });
  await addPackage(workdir.path, alpha, { name: 'alpha', version: '3.0.0' }, { license: 'Alpha license.\n' });
  await addPackage(workdir.path, older, { name: 'alpha', version: '1.0.0' }, { COPYING: 'Older license.\n' });
  await addPackage(workdir.path, shaken, { name: 'tree-shaken', version: '1.0.0', sideEffects: false }, {});
  await addPackage(workdir.path, 'node_modules/react', { name: 'react', version: '18.0.0' }, {});
  await writeFile(join(workdir.path, 'entry.js'), `
${[alpha, duplicate, older, scoped, shaken].map(path => `import './${path}/dist/index.js';`).join('\n')}
import React from 'react';
console.log(React);
`);
  const { metafile } = await build({
    absWorkingDir: workdir.path, entryPoints: ['entry.js'], outfile: 'output.js',
    bundle: true, external: ['react'], metafile: true, write: false, logLevel: 'silent',
  });
  const output = metafile.outputs['output.js'];
  assert.ok(Object.hasOwn(metafile.inputs, `${shaken}/dist/index.js`));
  assert.ok(output.imports.some(entry => entry.path === 'react' && entry.external));
  const notices = await thirdPartyNotices(metafile, workdir.path);
  assert.deepEqual([...notices.matchAll(/^=== (.+) ===$/gm)].map(match => match[1]), [
    '@scope/zeta@2.0.0', 'alpha@1.0.0', 'alpha@3.0.0',
  ]);
  assert.equal(notices.split(original).length, 2);
  assert.ok(notices.includes('--- NOTICE.txt ---\nOriginal notice.\n'));
  assert.ok(notices.includes('--- Notice.extra ---\nNotice from second origin.\n'));
  assert.ok(notices.includes('--- COPYING ---\nOlder license.\n'));
  assert.ok(notices.includes('--- license ---\nAlpha license.\n'));
  for (const path of [workdir.path, 'node_modules', 'scoped-on-disk', 'duplicate-on-disk']) {
    assert.ok(!notices.includes(path), path);
  }
  output.inputs = Object.fromEntries(Object.entries(output.inputs).reverse());
  output.inputs[`${shaken}/dist/index.js`] = { bytesInOutput: 0 };
  assert.equal(await thirdPartyNotices(metafile, workdir.path), notices);
});

test('a contributing package with only SPDX metadata or a notice blocks the build', async () => {
  await using workdir = await mkdtempDisposable(join(tmpdir(), 'markdown-notices-'));
  const location = 'node_modules/missing';
  await addPackage(workdir.path, location, { name: 'missing', version: '1.2.3', license: 'MIT' }, {
    NOTICE: 'Not a license.\n', LICENSE: ' \n',
  });
  const metafile = { outputs: { 'output.js': { inputs: { [`${location}/dist/index.js`]: { bytesInOutput: 1 } } } } };
  await assert.rejects(thirdPartyNotices(metafile, workdir.path), /missing@1\.2\.3.*shipped license file.*"MIT".*exact upstream release/);
});
