import type { OutLink } from '@/api/knowledge-links';

export interface LinkParts { name: string; heading: string | null; display: string | null; selfAnchor?: boolean; }
/** Parse the inside of `[[...]]`; returns null for invalid markers. `[[#标题]]` is a valid self anchor. */
export function parseLinkInner(inner: string): LinkParts | null {
  if (!inner || inner.includes('[[') || inner.includes(']]')) return null;
  const [target, display] = inner.includes('|') ? (inner.split('|', 2) as [string, string]) : [inner, null];
  const hash = target.indexOf('#');
  const name = (hash >= 0 ? target.slice(0, hash) : target).trim();
  const heading = hash >= 0 ? target.slice(hash + 1).trim() || null : null;
  if (!name && !heading) return null;
  if (!name) return { name: '', heading, display: display ? display.trim() : null, selfAnchor: true };
  return { name, heading, display: display ? display.trim() : null };
}

const WALK_LIMIT = 20000;
const normalizeHeading = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

export interface LinkDecorOptions { anchors?: { id: string; text: string }[]; }

/** Wrap `[[wikilink]]` / `![[embed]]` / `[[#本页锚点]]` text nodes without executing anything. */
export function decorateLinks(root: ParentNode, links: OutLink[], options: LinkDecorOptions = {}): number {
  const byRaw = new Map<string, OutLink>();
  for (const link of links) byRaw.set(link.rawTarget, link);
  const doc = (root as Document).ownerDocument ?? (root as unknown as Document);
  const walker = doc.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let guard = 0;
  while (walker.nextNode() && guard++ < WALK_LIMIT) {
    const node = walker.currentNode as Text;
    if (node.nodeValue && node.nodeValue.includes('[[') && !node.parentElement?.closest('a,code,pre')) targets.push(node);
  }
  let count = 0;
  for (const text of targets) {
    const value = text.nodeValue ?? '';
    const parts: (string | HTMLElement)[] = [];
    let cursor = 0;
    while (cursor < value.length) {
      const open = value.indexOf('[[', cursor);
      if (open < 0) { parts.push(value.slice(cursor)); break; }
      const close = value.indexOf(']]', open + 2);
      if (close < 0) { parts.push(value.slice(cursor)); break; }
      const embed = open > cursor && value[open - 1] === '!';
      const partStart = embed ? open - 1 : open;
      parts.push(value.slice(cursor, partStart));
      const inner = value.slice(open + 2, close);
      const parsed = parseLinkInner(inner);
      if (!parsed) { parts.push(value.slice(partStart, close + 2)); cursor = close + 2; continue; }

      if (parsed.selfAnchor && parsed.heading) {
        const wanted = normalizeHeading(parsed.heading);
        const match = (options.anchors ?? []).find(anchor => normalizeHeading(anchor.text) === wanted)
          ?? (options.anchors ?? []).find(anchor => normalizeHeading(anchor.text).includes(wanted));
        if (!match) { parts.push(value.slice(partStart, close + 2)); cursor = close + 2; continue; }
        const anchor = doc.createElement('a');
        anchor.className = 'kb-self-anchor';
        anchor.dataset.selfAnchor = '1';
        anchor.setAttribute('href', `#${match.id}`);
        anchor.textContent = parsed.display || `# ${parsed.heading}`;
        anchor.title = `跳转到本页章节：${parsed.heading}`;
        parts.push(anchor);
        cursor = close + 2;
        count += 1;
        continue;
      }

      const info = byRaw.get(`[[${inner}]]`);
      if (embed && /\.(png|jpe?g|gif|webp)$/i.test(parsed.name)) {
        const figure = doc.createElement('figure');
        figure.className = 'kb-md-embed-figure';
        const image = doc.createElement('img');
        image.className = 'kb-md-embed-image';
        image.dataset.mdSource = parsed.name;
        image.alt = parsed.display && !/^\d+$/.test(parsed.display) ? parsed.display : parsed.name;
        if (parsed.display && /^\d+(?:x\d+)?$/i.test(parsed.display.trim())) image.dataset.mdWidth = parsed.display.trim();
        image.title = `点击放大查看：${parsed.name}`;
        figure.appendChild(image);
        const caption = doc.createElement('figcaption');
        caption.className = 'kb-md-embed-caption';
        caption.textContent = parsed.name;
        figure.appendChild(caption);
        parts.push(figure);
        cursor = close + 2;
        count += 1;
        continue;
      }

      const anchor = doc.createElement('a');
      anchor.className = 'kw-link';
      anchor.setAttribute('role', 'link');
      anchor.tabIndex = 0;
      anchor.dataset.state = info?.state ?? 'unresolved';
      anchor.dataset.name = parsed.name;
      if (parsed.heading) anchor.dataset.heading = parsed.heading;
      if (info?.targetPath) anchor.dataset.targetPath = info.targetPath;
      if (info?.targetNoteId) anchor.dataset.targetNoteId = info.targetNoteId;
      anchor.textContent = parsed.display ?? (parsed.heading ? `${parsed.name} › ${parsed.heading}` : parsed.name);
      anchor.title = info?.state === 'resolved' ? `${info.targetPath ?? parsed.name}` : info?.state === 'ambiguous' ? '同名多个文件，点击选择' : '目标不存在，点击新建';
      parts.push(anchor);
      cursor = close + 2;
      count += 1;
    }
    if (parts.length === 1 && typeof parts[0] === 'string') continue;
    const fragment = doc.createDocumentFragment();
    for (const part of parts) fragment.append(typeof part === 'string' ? doc.createTextNode(part) : part);
    text.replaceWith(fragment);
  }
  return count;
}
