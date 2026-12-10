import { SaxesParser, type SaxesTagNS } from 'saxes';

export const WORD_NS = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
export const DRAWING_NS = new Set(['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main']);
export const WP_NS = new Set(['http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing']);
export const DOC_REL_NS = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships']);
export const PACK_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
export type Tag = SaxesTagNS;

export function attribute(tag: Tag, name: string, namespaces?: Set<string>): string | undefined {
  if (!namespaces) {
    const item = tag.attributes[name];
    return item && !item.uri ? item.value : undefined;
  }
  for (const item of Object.values(tag.attributes)) {
    if (item.local === name && namespaces.has(item.uri)) return item.value;
  }
  return undefined;
}

export interface XmlVisitor {
  open(tag: Tag, end: number, stack: readonly Tag[]): void;
  close?(tag: Tag, end: number, stack: readonly Tag[]): void;
  text?(value: string): void;
  opaque?(): void;
}

export function visitXml(source: string, visitor: XmlVisitor) {
  const parser = new SaxesParser({ xmlns: true, position: true });
  const stack: Tag[] = [];
  let elements = 0;
  parser.on('error', () => { throw new Error('Word XML 格式错误。'); });
  parser.on('doctype', () => { throw new Error('不能处理带有文档类型声明的 Word XML。'); });
  parser.on('xmldecl', declaration => {
    if (declaration.encoding && !/^utf-?8$/i.test(declaration.encoding)) throw new Error('Word 内核当前只支持 UTF-8 文档部件。');
  });
  parser.on('opentag', tag => {
    if (stack.length >= 128 || ++elements > 2_000_000) throw new Error('Word XML 结构超过内核支持的范围。');
    visitor.open(tag, parser.position, stack);
    stack.push(tag);
  });
  parser.on('closetag', tag => {
    stack.pop();
    visitor.close?.(tag, parser.position, stack);
  });
  parser.on('text', value => visitor.text?.(value));
  parser.on('cdata', value => { visitor.opaque?.(); visitor.text?.(value); });
  parser.on('comment', () => visitor.opaque?.());
  parser.on('processinginstruction', () => visitor.opaque?.());
  parser.write(source).close();
}

export function relatedPart(base: string, target: string) {
  if (!target || /[\\?#\x00-\x1f]|%2f|%5c|^[a-z][a-z\d+.\-]*:|^\/\//i.test(target)) throw new Error('Word 部件不含可用的本地关系。');
  const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const encoded of target.replace(/^\//, '').split('/')) {
    const segment = decodeURIComponent(encoded);
    if (segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) throw new Error('Word 部件关系超出文档包。');
      parts.pop();
    } else {
      if (!segment || /[\\/:?#\x00-\x1f]/.test(segment)) throw new Error('无效的 Word 部件关系。');
      parts.push(segment);
    }
  }
  return parts.join('/');
}

export interface PartRelation { type: string; path?: string }

export function relations(source: string, base: string): Map<string, PartRelation> {
  const result = new Map<string, PartRelation>();
  visitXml(source, { open(tag, _end, stack) {
    if (!stack.length && (tag.uri !== PACK_REL_NS || tag.local !== 'Relationships')) throw new Error('Word 包关系根节点无效。');
    if (tag.uri !== PACK_REL_NS || tag.local !== 'Relationship' || stack.length !== 1) return;
    const id = attribute(tag, 'Id');
    const type = attribute(tag, 'Type');
    const target = attribute(tag, 'Target');
    if (!id || !type || !target || result.has(id)) throw new Error('Word 部件关系缺失或重复。');
    const mode = attribute(tag, 'TargetMode') ?? 'Internal';
    if (mode !== 'Internal' && mode !== 'External') throw new Error('Word 文档含未知关系类型。');
    result.set(id, { type, path: mode === 'Internal' ? relatedPart(base, target) : undefined });
  } });
  return result;
}

export function relationIs(relation: PartRelation, type: string) {
  return [...DOC_REL_NS].some(prefix => relation.type === `${prefix}/${type}`);
}
