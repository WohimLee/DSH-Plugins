/** Keep different directories with the same basename distinguishable without hover. */
export function summaryDirectoryLabel(path: string, paths: readonly string[]): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const peers = [...new Set(paths)].filter(other => other !== path)
    .map(other => other.split(/[\\/]/).filter(Boolean));
  for (let length = 1; length <= parts.length; length++) {
    const suffix = parts.slice(-length).join('/');
    if (!peers.some(other => other.slice(-length).join('/') === suffix)) return suffix;
  }
  return path;
}
