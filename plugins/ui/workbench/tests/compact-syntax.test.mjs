import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformSync } from 'esbuild';
import { compactLines } from '../src/client/panels/compact-changes.ts';

// Exercise pure mapping without loading the browser's platform singleton in Node.
const source = await readFile(new URL('../src/client/panels/compact-syntax.tsx', import.meta.url), 'utf8');
const isolated = source
  .replace("import { useMemo } from 'react';", 'const useMemo = callback => callback();')
  .replace(/import \{[^\n]+\} from '@deepseek-ai\/dsh-client-ui-primitives';/, 'const languageForPath = () => undefined; const useCodeHighlighter = () => () => undefined;');
const { code } = transformSync(isolated, { loader: 'tsx', format: 'esm' });
const { compactHunkSources, compactHighlightHunk, compactSyntaxAt } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const hunk = (lines, oldStart = 8, newStart = 12) => ({ oldStart, newStart, oldLines: 0, newLines: 0, lines });
const plain = text => text.split('\n').slice(0, -1).map(text => [{ text, style: { color: 'var(--shiki-foreground)' } }]);

test('syntax uses only the public platform highlighter import', () => {
  assert.match(source, /from '@deepseek-ai\/dsh-client-ui-primitives'/);
  assert.doesNotMatch(source, /from ['"][^'"]*(?:\/src\/|shiki|highlight\.js)/);
});

test('old/new fragments preserve tabs, empty lines and literal text but exclude annotations', () => {
  const input = hunk([' \tcontext', '-old <script>', '+new <script>', '+', ' ', '\\ No newline at end of file']);
  assert.deepEqual(compactHunkSources(input), {
    old: ['\tcontext', 'old <script>', ''], next: ['\tcontext', 'new <script>', '', ''],
  });
  const calls = [];
  const syntax = compactHighlightHunk(input, text => { calls.push(text); return plain(text); });
  assert.deepEqual(calls, ['\tcontext\nold <script>\n\n', '\tcontext\nnew <script>\n\n\n']);
  const lines = compactLines(input);
  assert.equal(compactSyntaxAt(syntax, lines[1])[0].text, 'old <script>');
  assert.equal(compactSyntaxAt(syntax, lines[2])[0].text, 'new <script>');
  assert.equal(compactSyntaxAt(syntax, lines[0], 'old')[0].text, '\tcontext');
  assert.equal(compactSyntaxAt(syntax, lines[0], 'next')[0].text, '\tcontext');
  assert.equal(compactSyntaxAt(syntax, lines[1], 'next'), undefined);
  assert.equal(compactSyntaxAt(syntax, lines.at(-1)), undefined);
  assert.equal(compactSyntaxAt(syntax, undefined), undefined);
});

test('loading and unsupported grammars retain raw fallback and zero-line sides do not tokenize', () => {
  let count = 0;
  const syntax = compactHighlightHunk(hunk(['+new']), () => { count++; return undefined; });
  assert.equal(count, 1);
  assert.equal(syntax.old.size, 0);
  assert.equal(syntax.next.size, 0);
});

test('a whole side is tokenized once so multiline constructs are not reset per row or mixed', () => {
  const calls = [];
  const input = hunk([' /*', '-old comment', '+new comment', ' */']);
  compactHighlightHunk(input, text => { calls.push(text); return plain(text); });
  assert.deepEqual(calls, ['/*\nold comment\n*/\n', '/*\nnew comment\n*/\n']);
  compactHighlightHunk(hunk(['+separate'], 100, 120), text => { calls.push(text); return plain(text); });
  assert.equal(calls.at(-1), 'separate\n');
});

test('Markdown heading accent preserves native link colors and skips fenced heading-looking code', () => {
  const input = hunk(['+# Heading [link](target)', '+```ts', '+# code', '+```', '+# Heading again']);
  const syntax = compactHighlightHunk(input, text => plain(text).map((spans, index) => index === 0
    ? [...spans, { text: '(target)', style: { color: 'var(--shiki-token-link)' } }] : spans), 'markdown');
  assert.equal(syntax.next.get(12)[0].style.color, 'var(--wb-syntax-title, var(--shiki-token-keyword))');
  assert.equal(syntax.next.get(12)[1].style.color, 'var(--shiki-token-link)');
  assert.equal(syntax.next.get(14)[0].style.color, 'var(--shiki-foreground)');
  assert.equal(syntax.next.get(16)[0].style.color, 'var(--wb-syntax-title, var(--shiki-token-keyword))');
});

test('heading-looking source in TypeScript does not receive Markdown post-processing', () => {
  const syntax = compactHighlightHunk(hunk(['+# not markdown']), plain, 'typescript');
  assert.equal(syntax.next.get(12)[0].style.color, 'var(--shiki-foreground)');
});
