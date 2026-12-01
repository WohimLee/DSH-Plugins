import { useMemo } from 'react';
import { languageForPath, useCodeHighlighter, type CodeHighlighter, type HighlightSpan } from '@deepseek-ai/dsh-client-ui-primitives';
import type { CompactHunk, CompactLine } from './compact-changes.js';

export interface CompactHunkSyntax {
  readonly old: ReadonlyMap<number, HighlightSpan[]>;
  readonly next: ReadonlyMap<number, HighlightSpan[]>;
}

/** Keep both source versions separate; patch annotations never enter a grammar. */
export function compactHunkSources(hunk: CompactHunk): { old: string[]; next: string[] } {
  const old: string[] = [], next: string[] = [];
  for (const line of hunk.lines) {
    if (line.startsWith(' ') || line.startsWith('-')) old.push(line.slice(1));
    if (line.startsWith(' ') || line.startsWith('+')) next.push(line.slice(1));
  }
  return { old, next };
}

/** The public color-only arm drops Markdown heading font styles. Add only a heading accent. */
function markdownHeadings(lines: readonly string[], tokens: HighlightSpan[][]): HighlightSpan[][] {
  let fence: { marker: string; length: number } | undefined;
  return tokens.map((spans, index) => {
    const line = lines[index] ?? '';
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      const marker = delimiter[1]!;
      if (fence) {
        if (marker[0] === fence.marker && marker.length >= fence.length && /^\s*$/.test(delimiter[2]!)) fence = undefined;
      } else if (marker[0] !== '`' || !delimiter[2]!.includes('`')) fence = { marker: marker[0]!, length: marker.length };
      return spans;
    }
    if (fence || !/^ {0,3}#{1,6}(?:[\t ]|$)/.test(line)) return spans;
    // Preserve links, strings, comments and all other native scope colors.
    return spans.map(span => span.style.color === 'var(--shiki-foreground)'
      ? { ...span, style: { ...span.style, color: 'var(--wb-syntax-title, var(--shiki-token-keyword))' } } : span);
  });
}

/**
 * Tokenize each contiguous hunk side once. Unknown/loading grammars stay literal.
 * A patch omits lexical context before a hunk: do not carry guessed state across gaps.
 */
export function compactHighlightHunk(hunk: CompactHunk, highlight: CodeHighlighter, language?: string): CompactHunkSyntax {
  const sources = compactHunkSources(hunk);
  const side = (lines: string[], start: number): ReadonlyMap<number, HighlightSpan[]> => {
    if (!lines.length) return new Map();
    // An explicit terminator preserves a final empty source line when the public
    // helper drops Shiki's synthetic final empty token line.
    const highlighted = highlight(`${lines.join('\n')}\n`);
    if (!highlighted) return new Map();
    const tokens = language === 'markdown' || language === 'md' ? markdownHeadings(lines, highlighted) : highlighted;
    return new Map(lines.flatMap((_, index) => tokens[index]?.length ? [[start + index, tokens[index]!] as const] : []));
  };
  return { old: side(sources.old, hunk.oldStart), next: side(sources.next, hunk.newStart) };
}

export function useCompactHunkSyntax(path: string, hunk: CompactHunk): CompactHunkSyntax {
  const language = languageForPath(path);
  const highlight = useCodeHighlighter(language);
  return useMemo(() => compactHighlightHunk(hunk, highlight, language), [hunk, highlight, language]);
}

/** Unified rows use next-side context; split rows may explicitly choose either side. */
export function compactSyntaxAt(syntax: CompactHunkSyntax, line: CompactLine | undefined, side?: 'old' | 'next'): HighlightSpan[] | undefined {
  if (!line || line.kind === 'note') return undefined;
  const selected = side ?? (line.kind === 'deleted' ? 'old' : 'next');
  const number = line[selected];
  return number === undefined ? undefined : syntax[selected].get(number);
}
