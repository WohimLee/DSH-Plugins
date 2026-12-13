import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCompatibility } from '../check-compatibility.mjs';

const plugin = range => ({ name: 'dsh-example', version: '1.0.0', engines: { dsh: range } });
const target = '0.3.0-rc.1';

test('check every package even after a mismatch and honor DSH prerelease and engine precedence rules', () => {
  const rows = checkCompatibility([
    plugin('0.2.2-rc.5'),
    { ...plugin(target), peerDependencies: { '@deepseek-ai/dsh': '0.2.2-rc.5' } },
    plugin('>=0.2.0 <0.4.0'),
  ], target);
  assert.deepEqual(rows.map(row => row.unmet), [{ 'engines.dsh': '0.2.2-rc.5' }, undefined, undefined]);
});

test('compatibility checks need an exact runtime, including when the repository has no plugins', () => {
  for (const version of [undefined, 'latest', '^0.3.0']) {
    assert.throws(() => checkCompatibility([], version), /exact DSH version/);
  }
});
