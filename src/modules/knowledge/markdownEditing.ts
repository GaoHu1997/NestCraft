import { Schema, type Node as PMNode, type NodeSpec, type Mark } from 'prosemirror-model';
import { addListNodes } from 'prosemirror-schema-list';
import { tableNodes } from 'prosemirror-tables';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toMarkdown } from 'mdast-util-to-markdown';
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { AlignType, RootContent, PhrasingContent, TableRow } from 'mdast';

const simple: Record<string, NodeSpec> = {
  doc: { content: 'block+' }, text: { group: 'inline' },
  paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
  heading: { group: 'block', content: 'inline*', defining: true, attrs: { level: { default: 1 } }, toDOM: node => [`h${node.attrs.level}`, 0], parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: `h${level}`, attrs: { level } })) },
  blockquote: { group: 'block', content: 'block+', defining: true, toDOM: () => ['blockquote', 0], parseDOM: [{ tag: 'blockquote' }] },
  code_block: { group: 'block', content: 'text*', code: true, marks: '', defining: true, attrs: { lang: { default: null }, meta: { default: null } }, toDOM: () => ['pre', ['code', 0]], parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }] },
  horizontal_rule: { group: 'block', toDOM: () => ['hr'], parseDOM: [{ tag: 'hr' }] },
  hard_break: { group: 'inline', inline: true, selectable: false, toDOM: () => ['br'], parseDOM: [{ tag: 'br' }] },
  image: { group: 'inline', inline: true, atom: true, attrs: { url: {}, alt: { default: '' }, title: { default: null } }, toDOM: node => ['span', { class: 'kb-md-image-token', contenteditable: 'false', title: node.attrs.url }, node.attrs.alt || '图片'] },
  protected: { group: 'block', atom: true, selectable: false, attrs: { raw: {} }, toDOM: node => ['div', { class: 'kb-md-protected', contenteditable: 'false' }, ['small', '扩展语法 · 原样保留'], ['pre', node.attrs.raw]] },
};
const lists = addListNodes(new Schema({ nodes: simple }).spec.nodes, 'paragraph block*', 'block');
const nodes = lists.append(tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: { align: { default: null } } }));
const specs: Record<string, NodeSpec> = {};
nodes.forEach((name, spec) => { specs[name] = spec.group === 'block' ? { ...spec, attrs: { ...spec.attrs, origin: { default: null } } } : spec; });
specs.list_item = { ...specs.list_item, attrs: { checked: { default: null } }, toDOM: node => node.attrs.checked === null ? ['li', 0] : ['li', { class: 'kb-md-task' }, ['input', { type: 'checkbox', ...(node.attrs.checked ? { checked: '' } : {}), contenteditable: 'false', tabindex: '-1', 'aria-label': '待办完成状态' }], ['div', 0]] };
export const markdownSchema = new Schema({ nodes: specs, marks: {
  link: { attrs: { url: {}, title: { default: null } }, inclusive: false, toDOM: mark => ['a', { title: mark.attrs.url }, 0] },
  strong: { toDOM: () => ['strong', 0], parseDOM: [{ tag: 'strong' }, { tag: 'b' }] },
  em: { toDOM: () => ['em', 0], parseDOM: [{ tag: 'em' }, { tag: 'i' }] },
  strike: { toDOM: () => ['s', 0], parseDOM: [{ tag: 's' }, { tag: 'del' }] },
  code: { code: true, toDOM: () => ['code', 0], parseDOM: [{ tag: 'code' }] },
} });
const { nodes: n, marks: m } = markdownSchema;
const parse = (text: string) => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
const blockText = (content: RootContent) => toMarkdown({ type: 'root', children: [content] }, { extensions: [gfmToMarkdown()] }).replace(/\n$/, '');
const unsupported = () => { throw new Error('Unsupported Markdown structure'); };

function inline(children: PhrasingContent[], marks: readonly Mark[] = []): PMNode[] {
  return children.flatMap(child => {
    switch (child.type) {
      case 'text': return child.value ? [markdownSchema.text(child.value, marks)] : [];
      case 'inlineCode': return child.value ? [markdownSchema.text(child.value, m.code.create().addToSet(marks))] : [];
      case 'break': return [n.hard_break.create(null, null, marks)];
      case 'strong': case 'emphasis': case 'delete': return inline(child.children, m[child.type === 'strong' ? 'strong' : child.type === 'emphasis' ? 'em' : 'strike'].create().addToSet(marks));
      case 'image': return [n.image.create({ url: child.url, alt: child.alt ?? '', title: child.title ?? null }, null, marks)];
      case 'link': return inline(child.children, m.link.create({ url: child.url, title: child.title ?? null }).addToSet(marks));
      default: return unsupported();
    }
  });
}
function block(child: RootContent, origin: number | null = null): PMNode {
  const attrs = { origin };
  switch (child.type) {
    case 'paragraph': return n.paragraph.create(attrs, inline(child.children));
    case 'heading': return n.heading.create({ ...attrs, level: child.depth }, inline(child.children));
    case 'thematicBreak': return n.horizontal_rule.create(attrs);
    case 'code': return n.code_block.create({ ...attrs, lang: child.lang ?? null, meta: child.meta ?? null }, child.value ? markdownSchema.text(child.value) : null);
    case 'blockquote': return n.blockquote.createChecked(attrs, child.children.map(part => block(part)));
    case 'list': {
      const type = child.ordered ? n.ordered_list : n.bullet_list;
      return type.createChecked({ ...attrs, order: child.start ?? 1 }, child.children.map(item => n.list_item.createChecked({ checked: item.checked ?? null }, item.children.map(part => block(part)))));
    }
    case 'table': return n.table.createChecked(attrs, child.children.map((row, i) => n.table_row.createChecked(null, row.children.map((cell, column) => (i ? n.table_cell : n.table_header).createChecked({ align: child.align?.[column] ?? null }, n.paragraph.create(null, inline(cell.children)))))));
    default: return unsupported();
  }
}

function astInline(parent: PMNode): PhrasingContent[] {
  const root: PhrasingContent[] = [];
  let previous: readonly Mark[] = [];
  let containers: PhrasingContent[][] = [root];
  parent.forEach(child => {
    const marks = child.marks.filter(mark => mark.type !== m.code);
    let shared = 0;
    while (shared < previous.length && shared < marks.length && previous[shared].eq(marks[shared])) shared++;
    containers = containers.slice(0, shared + 1);
    for (const mark of marks.slice(shared)) {
      const children: PhrasingContent[] = [];
      const type = mark.type === m.strike ? 'delete' : mark.type === m.em ? 'emphasis' : mark.type.name;
      const wrapped = type === 'link' ? { type, url: mark.attrs.url, title: mark.attrs.title, children } : { type, children };
      containers[containers.length - 1].push(wrapped as PhrasingContent); containers.push(children);
    }
    const target = containers[containers.length - 1];
    if (child.type === n.image) target.push({ type: 'image', url: child.attrs.url, alt: child.attrs.alt, title: child.attrs.title });
    else if (child.type === n.hard_break) target.push({ type: 'break' });
    else if (child.isText) {
      const type = m.code.isInSet(child.marks) ? 'inlineCode' : 'text';
      const last = target[target.length - 1];
      if (last?.type === type) last.value += child.text!;
      else target.push({ type, value: child.text! });
    }
    previous = marks;
  });
  return root;
}
const childrenOf = <T>(node: PMNode, fn: (child: PMNode, index: number) => T): T[] => { const out: T[] = []; node.forEach((child, _offset, i) => out.push(fn(child, i))); return out; };
function astBlock(node: PMNode): RootContent {
  switch (node.type.name) {
    case 'paragraph': return { type: 'paragraph', children: astInline(node) };
    case 'heading': return { type: 'heading', depth: node.attrs.level, children: astInline(node) };
    case 'blockquote': return { type: 'blockquote', children: childrenOf(node, astBlock) as Extract<RootContent, {type: 'blockquote'}>['children'] };
    case 'code_block': return { type: 'code', lang: node.attrs.lang, meta: node.attrs.meta, value: node.textContent };
    case 'horizontal_rule': return { type: 'thematicBreak' };
    case 'ordered_list': case 'bullet_list': return { type: 'list', ordered: node.type === n.ordered_list, start: node.attrs.order ?? null, children: childrenOf(node, item => ({ type: 'listItem', checked: item.attrs.checked, children: childrenOf(item, astBlock) as Extract<RootContent, {type: 'listItem'}>['children'] })) };
    case 'table': return { type: 'table', align: childrenOf(node.firstChild!, cell => cell.attrs.align as AlignType), children: childrenOf(node, (row): TableRow => ({ type: 'tableRow', children: childrenOf(row, cell => ({ type: 'tableCell', children: astInline(cell.firstChild!) })) })) };
    default: return unsupported();
  }
}

/** Only edited blocks are serialized. All other blocks and their intervening layout come from the original file. */
export function importMarkdown(source: string) {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = source.slice(bom.length);
  const eol = text.match(/\r\n|\n|\r/)?.[0] ?? '\n';
  const blocks: { node: PMNode; start: number; end: number; raw: string }[] = [];
  const ast = parse(text);
  if (ast.children.length > 4000) throw new Error('正文块数超过排版编辑上限');
  let previousEnd = 0;
  for (const part of ast.children) {
    const start = part.position?.start.offset, end = part.position?.end.offset;
    if (start === undefined || end === undefined || start < previousEnd || end < start || end > text.length || !/^\s*$/.test(text.slice(previousEnd, start))) throw new Error('无法校验 Markdown 原件片段');
    const raw = text.slice(start, end), origin = blocks.length;
    let node: PMNode;
    try {
      // Keep nonstandard block syntax and document-specific references safe, even if
      // a CommonMark parser would otherwise treat them as ordinary text.
      if (/^(?: {0,3}(?:::|\$\$|---\s*\r?$|\+\+\+\s*\r?$)| {0,3}\[!)/m.test(raw) || /\[\[|\]\[|<\/?[A-Za-z]|\$[^\s$][^\r\n]*?\$/.test(raw)) unsupported();
      node = block(part, origin);
      const canonical = blockText(astBlock(node));
      const reparsed = parse(canonical).children;
      if (reparsed.length !== 1 || !block(reparsed[0], origin).eq(node)) unsupported();
    } catch { node = n.protected.create({ raw, origin }); }
    blocks.push({ node, start, end, raw }); previousEnd = end;
  }
  if (!/^\s*$/.test(text.slice(previousEnd))) throw new Error('无法校验 Markdown 文件尾');
  const doc = n.doc.createChecked(null, blocks.length ? blocks.map(item => item.node) : [n.paragraph.create()]);
  const protectedIds = blocks.filter(item => item.node.type === n.protected).map(item => item.node.attrs.origin as number);
  const changedText = new WeakMap<PMNode, string>();
  const retainsProtected = (next: PMNode) => {
    const ids = childrenOf(next, node => node.type === n.protected && node.eq(blocks[node.attrs.origin]?.node) ? node.attrs.origin : null).filter(id => id !== null);
    let total = 0; next.descendants(node => { if (node.type === n.protected) total++; });
    return total === ids.length && ids.length === protectedIds.length && ids.every((id, i) => id === protectedIds[i]);
  };
  function serialize(next: PMNode): string {
    if (doc.eq(next)) return source;
    if (protectedIds.length && !retainsProtected(next)) throw new Error('扩展语法块必须原样保留');
    const used = new Set<number>();
    const output: string[] = [bom, text.slice(0, blocks[0]?.start ?? text.length)];
    let previous = -1, count = 0;
    next.forEach(node => {
      if (node.type === n.paragraph && !node.content.size) return;
      const id: number = node.attrs.origin ?? -1;
      const original = !used.has(id) ? blocks[id] : undefined;
      let rendered = original?.node === node || original?.node.eq(node) ? original?.raw : changedText.get(node);
      if (rendered === undefined) {
        rendered = blockText(astBlock(node)).replace(/\n/g, eol);
        changedText.set(node, rendered);
      }
      if (count++) {
        const gap = original && previous >= 0 && id === previous + 1 ? text.slice(blocks[previous].end, original.start) : null;
        output.push(gap ?? eol + eol);
      }
      output.push(rendered);
      previous = original ? id : -1;
      if (original) used.add(id);
    });
    const suffix = blocks.length ? text.slice(blocks[blocks.length - 1].end) : '';
    output.push(suffix || (count && !blocks.length ? eol : ''));
    return output.join('');
  }
  return { doc, serialize, retainsProtected, hasProtected: protectedIds.length > 0 };
}

