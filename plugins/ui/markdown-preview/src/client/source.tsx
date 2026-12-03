import { memo, useMemo } from 'react';
import { createLowlight } from 'lowlight';
import markdown from 'highlight.js/lib/languages/markdown';

const highlighter = createLowlight({ markdown });
// Parsing remains optional for very large accumulated inputs; the source remains readable.
const MAX_HIGHLIGHT_CHARS = 160_000;

type Mark = 'heading' | 'link' | 'code' | 'emphasis' | 'symbol';
type Segment = { text: string; mark?: Mark };
const classes: Record<string, Mark> = {
  'hljs-section': 'heading', 'hljs-link': 'link', 'hljs-string': 'link',
  'hljs-code': 'code', 'hljs-quote': 'emphasis', 'hljs-emphasis': 'emphasis',
  'hljs-strong': 'emphasis', 'hljs-bullet': 'symbol', 'hljs-symbol': 'symbol',
};

export function sourceRows(text: string): Segment[][] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const plain = (): Segment[][] => normalized.split('\n').map(value => [{ text: value }]);
  if (normalized.length > MAX_HIGHLIGHT_CHARS) return plain();
  const rows: Segment[][] = [[]];
  const append = (value: string, mark?: Mark): void => {
    const parts = value.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) rows.push([]);
      if (parts[i] !== '') rows[rows.length - 1].push({ text: parts[i], mark });
    }
  };
  try {
    type Node = ReturnType<typeof highlighter.highlight>['children'][number];
    const visit = (node: Node, inherited?: Mark): void => {
      if (node.type === 'text') { append(node.value, inherited); return; }
      if (node.type !== 'element') return;
      const tokens = node.properties.className;
      const mark = Array.isArray(tokens) ? tokens.map(token => classes[String(token)]).find(Boolean) : undefined;
      for (const child of node.children) visit(child, mark ?? inherited);
    };
    for (const node of highlighter.highlight('markdown', normalized).children) visit(node);
    return rows;
  } catch {
    return plain();
  }
}

export const MarkdownSource = memo(function MarkdownSource({ text }: { text: string }) {
  const rows = useMemo(() => sourceRows(text), [text]);
  const gutter = `${Math.max(2, String(rows.length).length)}ch`;
  return <div className="dsh-mdp-source" style={{ gridTemplateColumns: `${gutter} minmax(0, 1fr)` }}>
    {rows.map((parts, index) => <div className="dsh-mdp-line" key={index} data-dsh-markdown-source-line={index + 1}>
      <span className="dsh-mdp-gutter" aria-hidden="true">{index + 1}</span>
      <span className="dsh-mdp-source-text">
        {parts.map((part, at) => part.mark === undefined ? part.text
          : <span key={at} data-dsh-mdp-mark={part.mark}>{part.text}</span>)}
        {index < rows.length - 1 ? '\n' : ''}
      </span>
    </div>)}
  </div>;
});
