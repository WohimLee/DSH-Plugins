const textExtensions = /\.(?:md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|m?js|jsx|ts|tsx|py|rs|go|java|c|cc|cpp|h|sh|log|sql)$/i;
const previewByteLimit = 16 * 1024;

/** Read only a bounded UTF-8 prefix of the file selected by the user. Never render it as HTML. */
export async function readAttachmentPreview(file: File): Promise<string | null> {
  if (file.size === 0 || (!file.type.startsWith('text/') && !textExtensions.test(file.name))) return null;
  try {
    const bytes = await file.slice(0, previewByteLimit).arrayBuffer();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: bytes.byteLength < file.size });
    return text.trim() && !text.includes('\0') ? text : null;
  } catch {
    return null;
  }
}

export function canPreviewImage(file: File): boolean {
  return file.size > 0 && file.size <= 12 * 1024 * 1024 && /^(image\/(png|jpeg|webp|gif))$/.test(file.type);
}
