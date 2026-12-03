import assert from 'node:assert/strict';
import test from 'node:test';
import { tabReaders } from '../lib/client/reader.js';
import { sourceRows } from '../lib/client/source.js';
import { localImage, relativeMarkdownAddress } from '../lib/client/paths.js';

const sourceText = rows => rows.map(row => row.map(part => part.text).join('')).join('\n');

test('independent modes and scroll memory for even identical files in two tabs', () => {
  const get = tabReaders();
  const firstId = new AbortController().signal;
  const first = get(firstId);
  const other = get(new AbortController().signal);
  const observed = [];
  const dispose = first.subscribe(() => observed.push(first.getMode()));
  first.remember('preview', 187.5);
  first.toggle();
  first.remember('source', 41);
  first.remember('source', NaN);
  first.toggle();
  dispose();
  first.toggle();
  assert.deepEqual(observed, ['source', 'preview']);
  assert.equal(get(firstId), first);
  assert.equal(first.offset('preview'), 187.5);
  assert.equal(first.offset('source'), 41);
  assert.equal(other.getMode(), 'preview');
  assert.equal(other.offset('preview'), 0);
});

test('source highlighter keeps Markdown literal, mixed text, blank lines and indentation', () => {
  const input = '# 标题 <div> &lt;\n\n    code\n\n[链接](./relative.md)\n';
  const rows = sourceRows(input);
  assert.equal(sourceText(rows), input);
  assert.equal(rows[0][0].mark, 'heading');
  assert.ok(rows[4].some(segment => segment.mark === 'link'));
  assert.equal(sourceText(sourceRows(input.replaceAll('\n', '\r\n'))), input);
  assert.equal(sourceText(sourceRows('')),'');
});

test('large source falls back to intact plaintext without a second rendering framework', () => {
  const input = '# Long\n' + 'x'.repeat(160_001);
  const rows = sourceRows(input);
  assert.equal(sourceText(rows), input);
  assert.ok(rows.flat().every(segment => segment.mark === undefined));
});

test('relative images and linked Markdown reuse the existing authenticated file routes', () => {
  const base = 'dsh-app://app/';
  assert.equal(localImage(base, '/work/sub/index.md', './part%20one.png'), 'dsh-app://app/api/file?path=%2Fwork%2Fsub%2Fpart%20one.png');
  assert.equal(localImage('https://example.test/prefix/', '/work/docs/index.md', '../a.png'), 'https://example.test/prefix/api/file?path=%2Fwork%2Fa.png');
  const address = 'dsh-resource://file/session/session-1/docs/index.md';
  assert.equal(relativeMarkdownAddress(address, '../target.markdown#example'), 'dsh-resource://file/session/session-1/target.markdown');
  assert.equal(relativeMarkdownAddress(address, '../../outside.md'), undefined);
  assert.equal(relativeMarkdownAddress(address, 'target.txt'), undefined);
  for (const input of ['javascript:hello.md', 'file%3Afoo.md', '/else.md', '//somewhere/a.png', '%2Fescape.md', 'bad%zz.md', 'nul%00.md', '..%5Celse.md']) {
    assert.equal(localImage(base, '/work/index.md', input), undefined, input);
    assert.equal(relativeMarkdownAddress(address, input), undefined, input);
  }
});
