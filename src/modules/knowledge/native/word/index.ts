import JSZip from 'jszip';
import { readBody, readStyles, type TextAnchor, type WordStyle } from './model.ts';
import { attribute, relationIs, relations, TYPES_NS, visitXml, WORD_NS, type PartRelation } from './xml.ts';

export type { WordBlock, WordFormat, WordImage, WordInline, WordPage, WordParagraph, WordStyle, WordTable, WordText } from './model.ts';
export interface WordTextEdit { id: string; before: string; after: string }
export type WordDocument = Awaited<ReturnType<typeof openWord>>;
type WriteAnchor = Omit<TextAnchor, 'paragraph' | 'text'> & { before: string; editable: boolean };

const MIB = 1024 * 1024;
const BODY_LIMIT = 64 * MIB;
const METADATA_LIMIT = 12 * MIB;
const IMAGE_LIMIT = 64 * MIB;
const DOCX_MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

async function partBytes(archive: JSZip, path: string, limit: number) {
  const item = archive.file(path);
  if (!item) throw new Error(`Word 格式缺少部件：${path}`);
  const source = item as JSZip.JSZipObject & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> };
  const stream = source.internalStream('uint8array');
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    stream.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { stream.pause(); reject(new Error('Word 部件超过安全展开上限。')); return; }
      chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      const output = new Uint8Array(size);
      let start = 0;
      for (const chunk of chunks) { output.set(chunk, start); start += chunk.length; }
      resolve(output);
    });
    stream.resume();
  });
}

async function partText(archive: JSZip, path: string, limit = METADATA_LIMIT) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await partBytes(archive, path, limit));
}

function singlePart(items: Map<string, PartRelation>, type: string) {
  const matches = [...items.values()].filter(item => relationIs(item, type));
  if (matches.length > 1 || (matches.length && !matches[0].path)) throw new Error(`Word 部件关系 ${type} 不明确或不是本地部件。`);
  return matches[0]?.path;
}

function contentTypes(source: string) {
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  visitXml(source, { open(tag, _end, stack) {
    if (!stack.length && (tag.uri !== TYPES_NS || tag.local !== 'Types')) throw new Error('缺少 Word 内容类型表。');
    if (tag.uri !== TYPES_NS || stack.length !== 1) return;
    const type = attribute(tag, 'ContentType') ?? '';
    if (/macroenabled|vbaproject|activex/i.test(type)) throw new Error('不支持含活动组件的 Word 文件。');
    const key = tag.local === 'Override' ? attribute(tag, 'PartName')?.replace(/^\//, '') : attribute(tag, 'Extension')?.toLowerCase();
    const target = tag.local === 'Override' ? overrides : defaults;
    if (!key || !type || target.has(key)) throw new Error('Word 内容类型表含缺失或重复的条目。');
    target.set(key, type);
  } });
  return (path: string) => overrides.get(path) ?? defaults.get(path.split('.').pop()?.toLowerCase() ?? '');
}

function settingsLock(source: string) {
  let result: string | undefined;
  visitXml(source, { open(tag) {
    if (!WORD_NS.has(tag.uri)) return;
    const enabled = (key: string) => !/^(0|false|off)$/i.test(attribute(tag, key, WORD_NS) ?? '');
    if (tag.local === 'writeProtection' || (tag.local === 'documentProtection' && enabled('enforcement'))) result = 'Word 文档启用了保护，不能写入。';
    if (tag.local === 'trackRevisions' && enabled('val')) result = 'Word 文档已启用跟踪修订，不能直接写入。';
  } });
  return result;
}

function escapedRun(anchor: WriteAnchor, source: string, text: string) {
  if (/[^\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text)) throw new Error('行内文字含无效字符；换行与制表符不是行内文本。');
  let opening = source.slice(anchor.start, anchor.openEnd).replace(/\/>$/, '>');
  if (/^\s|\s$/u.test(text)) {
    if (/\sxml:space\s*=/.test(opening)) opening = opening.replace(/(\sxml:space\s*=\s*)(["'])[^"']*\2/, '$1$2preserve$2');
    else opening = `${opening.slice(0, -1)} xml:space="preserve">`;
  }
  const content = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const closing = anchor.selfClosing ? `</${anchor.name}>` : source.slice(anchor.closeStart, anchor.end);
  return opening + content + closing;
}

function applyTextEdits(source: string, anchors: Map<string, WriteAnchor>, edits: readonly WordTextEdit[]) {
  const used = new Set<string>();
  const changes: { anchor: WriteAnchor; replacement: string }[] = [];
  let addedLength = 0;
  for (const edit of edits) {
    const anchor = anchors.get(edit.id);
    if (!anchor || used.has(edit.id) || anchor.before !== edit.before) throw new Error('Word 编辑锚点与当前基线不一致。');
    used.add(edit.id);
    if (edit.after === edit.before) continue;
    if (!anchor.editable) throw new Error('该段落含域、保护标记或复杂对象，不能安全改写。');
    if (typeof edit.after !== 'string' || edit.after.length > 1_000_000) throw new Error('单次行内编辑超过允许范围。');
    const replacement = escapedRun(anchor, source, edit.after);
    addedLength += Math.max(0, replacement.length - (anchor.end - anchor.start));
    if (source.length + addedLength > BODY_LIMIT) throw new Error('编辑后的 Word 正文超过支持的范围。');
    changes.push({ anchor, replacement });
  }
  if (!changes.length) return source;
  changes.sort((left, right) => left.anchor.start - right.anchor.start);
  const fragments: string[] = [];
  let offset = 0;
  for (const { anchor, replacement } of changes) {
    if (anchor.start < offset || anchor.start >= anchor.end) throw new Error('Word 编辑锚点不能无损应用。');
    fragments.push(source.slice(offset, anchor.start), replacement);
    offset = anchor.end;
  }
  fragments.push(source.slice(offset));
  return fragments.join('');
}

export async function openWord(bytes: Uint8Array) {
  if (bytes.byteLength < 22 || bytes.byteLength > 512 * MIB) throw new Error('Word 文件长度不在内核支持范围内。');
  const original = new Uint8Array(bytes);
  const archive = await JSZip.loadAsync(original);
  const entries = Object.values(archive.files);
  if (entries.length > 16_384) throw new Error('Word 文档部件数超过支持范围。');
  let totalExpanded = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    const originalName = entry.unsafeOriginalName;
    const data = entry as JSZip.JSZipObject & { _data?: { compressedSize?: number; uncompressedSize?: number; crc32?: number } };
    if ((originalName !== undefined && originalName !== entry.name) || !entry.name || entry.name.startsWith('/') || /[\\\x00-\x1f]|(?:^|\/)(?:activex|vbaproject\.bin)(?:\/|$)/i.test(entry.name)) throw new Error('不支持含活动组件或非法部件名的 Word 文件。');
    const compressed = data._data?.compressedSize;
    const expanded = data._data?.uncompressedSize;
    if (compressed === undefined || expanded === undefined || expanded > 128 * MIB || expanded > Math.max(64 * MIB, compressed * 512)) throw new Error('Word 部件的声明长度超出安全范围。');
    totalExpanded += expanded;
    if (totalExpanded > 512 * MIB) throw new Error('Word 文档总体展开长度超出安全范围。');
    const mode = entry.unixPermissions;
    if (typeof mode === 'number' && (mode & 0o170000) === 0o120000) throw new Error('不支持含符号链接的 Word 包。');
  }
  const [rootXml, typesXml] = await Promise.all([partText(archive, '_rels/.rels'), partText(archive, '[Content_Types].xml')]);
  const typeOf = contentTypes(typesXml);
  const main = singlePart(relations(rootXml, ''), 'officeDocument') ?? '';
  if (!main || typeOf(main) !== DOCX_MAIN) throw new Error('不是支持的 DOCX 正文格式。');
  const divider = main.lastIndexOf('/');
  const relsPath = `${main.slice(0, divider + 1)}_rels/${main.slice(divider + 1)}.rels`;
  const [source, related] = await Promise.all([partText(archive, main, BODY_LIMIT), archive.file(relsPath) ? partText(archive, relsPath).then(xml => relations(xml, main)) : new Map<string, PartRelation>()]);
  const model = readBody(source);
  const anchors = new Map<string, WriteAnchor>();
  for (const [id, { paragraph, text, ...range }] of model.anchors) anchors.set(id, { ...range, before: text.text, editable: paragraph.editable });
  model.anchors.clear();
  const settings = singlePart(related, 'settings');
  const stylePart = singlePart(related, 'styles');
  const [settingsReason, styles] = await Promise.all([settings && partText(archive, settings).then(settingsLock), stylePart ? partText(archive, stylePart).then(readStyles) : new Map<string, WordStyle>()]);
  const readOnlyReason = settingsReason || model.lockReason || (entries.some(entry => /^_xmlsignatures\//i.test(entry.name)) ? '已签名 Word 文档仅可阅读。' : undefined);

  async function media(id: string) {
    const item = related.get(id);
    if (!item?.path || !relationIs(item, 'image')) return null;
    const mime = typeOf(item.path);
    if (!mime || !['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'].includes(mime)) return null;
    return { mime, bytes: await partBytes(archive, item.path, IMAGE_LIMIT) };
  }

  async function save(edits: readonly WordTextEdit[]) {
    if (edits.length && readOnlyReason) throw new Error(readOnlyReason);
    const xml = applyTextEdits(source, anchors, edits);
    if (xml === source) return original.slice();
    const checked = readBody(xml);
    if (anchors.size !== checked.anchors.size || edits.some(edit => checked.anchors.get(edit.id)?.text.text !== edit.after)) throw new Error('写回校验失败，未生成 Word 覆盖内容。');
    const output = await JSZip.loadAsync(original);
    const part = archive.file(main)!;
    output.file(main, xml, { createFolders: false, date: part.date, comment: part.comment, unixPermissions: part.unixPermissions, dosPermissions: part.dosPermissions });
    return output.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  return { blocks: model.blocks, page: model.page, styles, readOnlyReason, media, save };
}
