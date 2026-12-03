const unsafeReference = /[\x00-\x1f\x7f\\]/u;

function validReference(value: string): boolean {
  return value !== '' && value === value.trim() && !unsafeReference.test(value);
}

export function webReference(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || !validReference(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Invalid URLs are rendered as text (links) or unavailable (images).
  }
}

function relativePath(value: string): string | undefined {
  if (!validReference(value)) return undefined;
  const path = value.split(/[?#]/u, 1)[0] ?? '';
  if (!path || path.startsWith('/')) return undefined;
  try {
    const parts = path.split('/').map((part) => decodeURIComponent(part));
    if (parts.some((part) => unsafeReference.test(part) || /[/:]/u.test(part))) return undefined;
    const decoded = parts.join('/');
    // The reader, not this component, interprets relative paths and checks permissions.
    if (decoded === decoded.trimStart()) return decoded;
  } catch {
    // A malformed URL escape is not a file reference.
  }
}

export function isRelativeImage(value: string): boolean {
  return relativePath(value) !== undefined;
}

export function isRelativeMarkdown(value: string): boolean {
  const path = relativePath(value);
  return path !== undefined && /\.(?:md|markdown)$/iu.test(path) && !value.split('#', 1)[0]?.includes('?');
}

export function resolvedImageReference(value: string): string | undefined {
  // The Desktop media URL may come only from the authorized host resolver,
  // never from Markdown source. Web media URLs use HTTP(S).
  if (value.startsWith('dsh-app://app/') && validReference(value)) return value;
  return webReference(value);
}
