/** BUG-055: navigation metadata is inert; only checked, library-relative paths reach IPC. */
export interface DocumentLink {
  name: string; heading: string | null; state: string; targetPath: string | null; targetNoteId: string | null;
  syntax?: 'wiki' | 'markdown';
}
export interface RelativeDocumentLink { path: string; heading: string | null; }
const blockedComponent = /^(?:\.git|node_modules|\.cards|\.ai-md)$/i;
const reservedName = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const segmentAllowed = (part: string) => !!part && part.trim() === part && !part.endsWith('.')
  && !/[<>:"\\|?*\u0000-\u001f\u007f]/.test(part) && !blockedComponent.test(part)
  && !part.toLowerCase().startsWith('.nestcraft-kb-save-') && !reservedName.test(part);

/** Validate already decoded canonical paths from the backend (never decode these twice). */
export function isLibraryDocumentPath(path: string): boolean {
  return !!path && path.length <= 8192 && !path.startsWith('/') && path.split('/').length <= 32
    && path.split('/').every(part => part !== '.' && part !== '..' && segmentAllowed(part));
}

/** A Markdown href is relative to the SOURCE directory, not the web page or wiki index. */
export function resolveRelativeDocumentLink(href: string, sourcePath: string): RelativeDocumentLink {
  if (href.length > 8192 || /[\u0000-\u001f\u007f]/.test(href)) throw new Error('链接地址无效');
  const hash = href.indexOf('#');
  const pathPart = hash < 0 ? href : href.slice(0, hash);
  let heading: string | null = null;
  try { heading = hash < 0 ? null : decodeURIComponent(href.slice(hash + 1)) || null; }
  catch { throw new Error('链接标题编码无效'); }
  if (!pathPart) return { path: '', heading };
  if (!isLibraryDocumentPath(sourcePath)) throw new Error('来源文档路径无法核对');
  if (/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(pathPart) || pathPart.includes('?')) throw new Error('仅支持知识库内部相对链接');
  const stack = sourcePath.split('/').slice(0, -1);
  for (const raw of pathPart.split('/')) {
    let part: string;
    try { part = decodeURIComponent(raw); } catch { throw new Error('链接路径编码无效'); }
    if (part.includes('/') || part.includes('\\')) throw new Error('链接含编码路径分隔符');
    if (part === '.') continue;
    if (part === '..') { if (!stack.length) throw new Error('链接不能越出知识库根目录'); stack.pop(); continue; }
    if (!segmentAllowed(part)) throw new Error('链接指向受限或无效的文件路径');
    stack.push(part);
  }
  const path = stack.join('/');
  if (!isLibraryDocumentPath(path)) throw new Error('链接路径无效');
  return { path, heading };
}

const normalizeHeading = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const headingSlug = (text: string) => normalizeHeading(text).replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '');
/** Exact ids include footnotes; title/slug matching is limited to actual headings. */
export function findDocumentAnchor(root: ParentNode, fragment: string): HTMLElement | null {
  if (!fragment) return null;
  const elements = [...root.querySelectorAll<HTMLElement>('[id],h1,h2,h3,h4,h5,h6')];
  const exact = elements.find(el => el.id === fragment);
  if (exact) return exact;
  const headings = elements.filter(el => /^H[1-6]$/.test(el.tagName));
  const title = normalizeHeading(fragment);
  const textMatch = headings.find(el => normalizeHeading(el.textContent ?? '') === title);
  if (textMatch) return textMatch;
  const used = new Map<string, number>();
  return headings.find(el => {
    const stem = headingSlug(el.textContent ?? ''), count = used.get(stem) ?? 0;
    used.set(stem, count + 1);
    return (count ? `${stem}-${count}` : stem) === title || el.id.toLowerCase() === title;
  }) ?? null;
}
