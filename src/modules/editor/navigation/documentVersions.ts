/** Monotonic LSP document versions shared by sync and navigation requests. */
const versions = new Map<string, number>();

function keyOf(rootUri: string, docPath: string): string {
  return `${rootUri}::${docPath}`;
}

export function nextLspDocumentVersion(rootUri: string, docPath: string, closed = false): number {
  const key = keyOf(rootUri, docPath);
  const current = versions.get(key) ?? 0;
  if (closed) {
    versions.delete(key);
    return current || 1;
  }
  const next = current + 1;
  versions.set(key, next);
  return next;
}

export function currentLspDocumentVersion(rootUri: string, docPath: string): number {
  return versions.get(keyOf(rootUri, docPath)) ?? 1;
}
