import { memo, useCallback, useId, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isRelativeImage, isRelativeMarkdown, resolvedImageReference, webReference } from './references.js';
import previewCss from './preview.css';

export { previewCss };

interface MarkdownProseProps {
  text: string;
  resolveImage: (url: string) => string | undefined;
  relativeFileTarget?: (url: string) => (() => void) | undefined;
  unavailableImageLabel: string;
}

function splitFrontmatter(text: string): { yaml?: string; body: string } {
  const start = /^\uFEFF?---[ \t]*(?:\r\n|\n|\r)/u.exec(text);
  if (!start) return { body: text.replace(/^\uFEFF/u, '') };
  const rest = text.slice(start[0].length);
  const end = /(?:^|\r\n|\n|\r)(?:---|\.\.\.)[ \t]*(?:\r\n|\n|\r|$)/u.exec(rest);
  if (!end) return { body: text.replace(/^\uFEFF/u, '') };
  return { yaml: rest.slice(0, end.index), body: rest.slice(end.index + end[0].length) };
}

// The subset of the rendered tree used to assign document-local heading and GFM footnote IDs.
interface ProseNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: ProseNode[];
}

function visit(node: ProseNode, fn: (element: ProseNode, properties: Record<string, unknown>) => void): void {
  if (node.type === 'element' && node.properties) fn(node, node.properties);
  node.children?.forEach((child) => visit(child, fn));
}

function headingText(node: ProseNode): string {
  if (node.type === 'text') return node.value ?? '';
  if (node.tagName === 'img' && typeof node.properties?.alt === 'string') return node.properties.alt;
  return node.children?.map(headingText).join('') ?? '';
}

function decodeFragment(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function documentAnchors(scope: string): (tree: ProseNode) => void {
  return (tree) => {
    const ids = new Map<string, string>([['', scope]]);
    const assign = (node: ProseNode, properties: Record<string, unknown>, id: string): void => {
      const scoped = `${scope}-${id}`;
      ids.set(id, scoped);
      properties.id = scoped;
      // A jump moves keyboard focus. Existing footnote links already take focus.
      if (node.tagName !== 'a') properties.tabIndex = -1;
    };
    // GFM footnotes already have generated references; reserve them before assigning heading slugs.
    const existing = new Set<ProseNode>();
    visit(tree, (node, properties) => {
      if (typeof properties.id === 'string') {
        existing.add(node);
        assign(node, properties, properties.id);
      }
    });
    const nextSuffix = new Map<string, number>();
    visit(tree, (node, properties) => {
      if (existing.has(node) || !/^h[1-6]$/u.test(node.tagName ?? '')) return;
      const base = headingText(node).trim().toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/gu, '-');
      if (!base) return;
      let id = base;
      if (ids.has(id)) {
        let suffix = nextSuffix.get(base) ?? 1;
        do { id = `${base}-${suffix++}`; } while (ids.has(id));
        nextSuffix.set(base, suffix);
      }
      assign(node, properties, id);
    });
    visit(tree, (node, properties) => {
      if (node.tagName === 'a' && typeof properties.href === 'string' && properties.href.startsWith('#')) {
        const fragment = properties.href.slice(1);
        const decoded = decodeFragment(fragment);
        const id = ids.get(fragment) ?? (decoded === undefined ? undefined : ids.get(decoded));
        properties.href = id === undefined ? undefined : `#${encodeURIComponent(id)}`;
      }
      const refs = properties.ariaDescribedBy;
      if (typeof refs === 'string' || Array.isArray(refs)) {
        properties.ariaDescribedBy = (typeof refs === 'string' ? refs.split(/\s+/u) : refs)
          .flatMap((id: unknown) => typeof id === 'string' && ids.has(id) ? [ids.get(id)] : []);
      }
    });
  };
}

function ProseImage({ source, alt, title, unavailableLabel }: {
  source?: string;
  alt: string;
  title?: string;
  unavailableLabel: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!source || failed) {
    const label = alt ? `${alt} — ${unavailableLabel}` : unavailableLabel;
    return <span className="dsh-mdp-missing-image" role="img" aria-label={label}>{label}</span>;
  }
  return <img alt={alt} title={title} src={source} loading="lazy" decoding="async"
    referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export const MarkdownProse = memo(function MarkdownProse({ text, resolveImage, relativeFileTarget, unavailableImageLabel }: MarkdownProseProps) {
  const scope = `dsh-mdp-${useId()}`;
  const rootRef = useRef<HTMLElement>(null);
  const { yaml, body } = splitFrontmatter(text);

  const jump = useCallback((event: MouseEvent<HTMLAnchorElement>, fragment: string): void => {
    event.preventDefault();
    const root = rootRef.current;
    const id = decodeFragment(fragment);
    const target = id === undefined ? null : root?.ownerDocument.getElementById(id);
    if (!target || !root?.contains(target)) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, []);

  const components = useMemo<Components>(() => ({
    a({ node: _node, href, children, title, ...props }) {
      if (href?.startsWith('#')) {
        return <a {...props} title={title} href={href} onClick={(event) => jump(event, href.slice(1))}>{children}</a>;
      }
      const external = href && webReference(href);
      if (external) {
        return <a title={title} href={external} target="_blank" rel="noopener noreferrer"
          referrerPolicy="no-referrer">{children}</a>;
      }
      const open = href && isRelativeMarkdown(href) ? relativeFileTarget?.(href) : undefined;
      if (open) {
        // No browser href: workspace paths must never resolve against the app URL.
        return <button type="button" role="link" className="dsh-mdp-file-link" title={title}
          onClick={open}>{children}</button>;
      }
      return <span title={title}>{children}</span>;
    },
    img({ alt = '', src, title }) {
      const external = typeof src === 'string' ? webReference(src) : undefined;
      const resolved = !external && typeof src === 'string' && isRelativeImage(src) ? resolveImage(src) : undefined;
      const source = external ?? (resolved ? resolvedImageReference(resolved) : undefined);
      return <ProseImage key={source} source={source} alt={alt} title={title} unavailableLabel={unavailableImageLabel} />;
    },
    table({ node: _node, ...props }) {
      return <div className="dsh-mdp-table" tabIndex={0}><table {...props} /></div>;
    },
    pre({ node: _node, ...props }) {
      return <pre {...props} tabIndex={0} />;
    },
  }), [jump, relativeFileTarget, resolveImage, unavailableImageLabel]);

  return <article className="dsh-mdp-prose" ref={rootRef} id={scope} tabIndex={-1}>
    {yaml?.length ? <pre className="dsh-mdp-frontmatter"><code>{yaml}</code></pre> : null}
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[[documentAnchors, scope]]}
      urlTransform={(url, key) => {
        if (webReference(url)) return url;
        if (key === 'href' && (url.startsWith('#') || isRelativeMarkdown(url))) return url;
        if (key === 'src' && isRelativeImage(url)) return url;
        return undefined;
      }} components={components}>{body}</ReactMarkdown>
  </article>;
});
