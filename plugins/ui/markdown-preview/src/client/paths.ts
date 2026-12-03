import { fileMediaUrl, isAbsoluteWorkspacePath, parseFileAddress, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path';

/** Markdown-authored local relative path; reject URL/disk schemes even if escaped. */
function localParts(url: string): string[] | undefined {
  const value = url.trim().split(/[?#]/u, 1)[0];
  if (!value || /^[\\/]/u.test(value)) return undefined;
  try {
    const parts = value.split('/').map(part => decodeURIComponent(part));
    if (parts.some(part => /[\\/:\u0000-\u001f\u007f]/u.test(part))) return undefined;
    return parts;
  } catch {
    return undefined;
  }
}

function relativeToDocument(documentPath: string, dest: string): string | undefined {
  const parts = localParts(dest);
  if (parts === undefined || /^[/\\]{2}/u.test(documentPath)) return undefined;
  const normalized = documentPath.replace(/\\/g, '/');
  const result = normalized.split('/').slice(0, -1);
  const floor = isAbsoluteWorkspacePath(normalized) ? 1 : 0;
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (result.length <= floor) return undefined;
      result.pop();
    } else {
      result.push(part);
    }
  }
  return result.join('/') || undefined;
}

export function localImage(base: string, absolutePath: string | undefined, url: string): string | undefined {
  if (!absolutePath || !isAbsoluteWorkspacePath(absolutePath)) return undefined;
  const path = relativeToDocument(absolutePath, url);
  return path === undefined ? undefined : fileMediaUrl(base, path);
}

export function relativeMarkdownAddress(address: string, url: string): string | undefined {
  const parsed = parseFileAddress(address);
  if (parsed?.scope !== 'session') return undefined;
  const path = relativeToDocument(parsed.path, url);
  if (path === undefined || !/\.(?:md|markdown)$/iu.test(path)) return undefined;
  return sessionFileAddress(parsed.sessionId, path);
}
