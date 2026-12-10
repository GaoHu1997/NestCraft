import { attribute, DOC_REL_NS, DRAWING_NS, visitXml, WORD_NS, WP_NS, type Tag } from './xml.ts';

export interface WordFormat { bold?: boolean; italic?: boolean; underline?: boolean; color?: string; sizePt?: number; font?: string; styleId?: string }
export interface WordText { kind: 'text'; id: string; text: string; format: WordFormat }
export interface WordImage { kind: 'image'; relationshipId: string; widthPx?: number; heightPx?: number; alt?: string }
export type WordInline = WordText | WordImage | { kind: 'tab' | 'break' | 'pageBreak' | 'object' };
export interface WordParagraph { kind: 'paragraph'; id: string; inlines: WordInline[]; styleId?: string; alignment?: string; listId?: string; listLevel?: number; editable: boolean }
export interface WordTable { kind: 'table'; rows: WordBlock[][][]; widthsTwips: number[] }
export type WordBlock = WordParagraph | WordTable | { kind: 'unsupported'; name: string };
export interface WordPage { widthTwips?: number; heightTwips?: number; marginsTwips?: Record<string, number> }
export interface WordStyle { id: string; basedOn?: string; name?: string; format: WordFormat; alignment?: string }
export interface TextAnchor { paragraph: WordParagraph; text: WordText; start: number; openEnd: number; closeStart: number; end: number; selfClosing: boolean; name: string }

function value(tag: Tag, name = 'val') { return attribute(tag, name, WORD_NS); }
function wordTag(tag: Tag | undefined, local: string) { return tag?.local === local && WORD_NS.has(tag.uri); }
function flag(tag: Tag) { return !/^(0|off|false|none)$/i.test(value(tag) ?? ''); }
function number(input: string | undefined, max: number) {
  if (input === undefined || !/^\d+$/.test(input)) return undefined;
  const parsed = Number(input);
  return parsed <= max ? parsed : undefined;
}

function readFormat(tag: Tag, format: WordFormat) {
  if (!WORD_NS.has(tag.uri)) return;
  switch (tag.local) {
    case 'b': format.bold = flag(tag); break;
    case 'i': format.italic = flag(tag); break;
    case 'u': format.underline = flag(tag); break;
    case 'color': {
      const color = value(tag);
      if (color && /^[0-9a-f]{6}$/i.test(color)) format.color = `#${color}`;
      break;
    }
    case 'sz': { const half = number(value(tag), 3276); if (half) format.sizePt = half / 2; break; }
    case 'rFonts': format.font = value(tag, 'eastAsia') ?? value(tag, 'ascii') ?? value(tag, 'hAnsi'); break;
    case 'rStyle': format.styleId = value(tag); break;
  }
}

export function readStyles(source: string) {
  const styles = new Map<string, WordStyle>();
  let current: WordStyle | undefined;
  visitXml(source, {
    open(tag, _end, stack) {
      const parent = stack[stack.length - 1];
      if (wordTag(tag, 'style') && wordTag(parent, 'styles')) {
        const id = value(tag, 'styleId');
        if (id) { current = { id, format: {} }; styles.set(id, current); }
      } else if (current && WORD_NS.has(tag.uri)) {
        if (wordTag(parent, 'style') && tag.local === 'name') current.name = value(tag);
        if (wordTag(parent, 'style') && tag.local === 'basedOn') current.basedOn = value(tag);
        if (wordTag(parent, 'rPr')) readFormat(tag, current.format);
        if (wordTag(parent, 'pPr') && tag.local === 'jc') current.alignment = value(tag);
      }
    },
    close(tag) { if (wordTag(tag, 'style')) current = undefined; },
  });
  return styles;
}

interface Frame {
  paragraph?: WordParagraph; format?: WordFormat; cell?: WordBlock[]; row?: WordBlock[][];
  table?: WordTable; anchor?: TextAnchor; drawing?: Omit<WordImage, 'relationshipId' | 'kind'>;
  hidden?: boolean;
}

export function readBody(source: string) {
  const blocks: WordBlock[] = [];
  const anchors = new Map<string, TextAnchor>();
  const page: WordPage = {};
  const frames: Frame[] = [];
  let bodySeen = false;
  let lockReason: string | undefined;
  let paragraphNumber = 0;
  let fieldDepth = 0;
  visitXml(source, {
    open(tag, end, stack) {
      const parentTag = stack[stack.length - 1];
      const prior = frames[frames.length - 1];
      const frame: Frame = { ...prior };
      frames.push(frame);
      if (!stack.length && !wordTag(tag, 'document')) throw new Error('Word 正文缺少文档根节点。');
      if (wordTag(tag, 'body') && wordTag(parentTag, 'document')) {
        if (bodySeen) throw new Error('Word 文档含有多个正文。');
        bodySeen = true;
        return;
      }
      if (frame.hidden) return;
      const name = WORD_NS.has(tag.uri) ? tag.local : undefined;
      if (name === 'permStart' || name === 'permEnd') lockReason = 'Word 文档含受限编辑范围，当前仅可阅读。';
      if (frame.anchor) frame.paragraph!.editable = false;
      const directContainer = wordTag(parentTag, 'body') ? blocks : (wordTag(parentTag, 'tc') ? frame.cell : undefined);
      if (directContainer) {
        if (name === 'p') {
          const paragraph: WordParagraph = { kind: 'paragraph', id: `p${++paragraphNumber}`, editable: fieldDepth === 0, inlines: [] };
          directContainer.push(paragraph);
          frame.paragraph = paragraph;
          frame.format = undefined;
          return;
        }
        if (name === 'tbl') {
          frame.table = { kind: 'table', rows: [], widthsTwips: [] };
          directContainer.push(frame.table);
          return;
        }
        if (name !== 'sectPr' && name !== 'tcPr' && name !== 'bookmarkStart' && name !== 'bookmarkEnd' && name !== 'permStart' && name !== 'permEnd') {
          directContainer.push({ kind: 'unsupported', name: tag.local });
          frame.hidden = true;
          return;
        }
      }
      if (name === 'tr' && frame.table && wordTag(parentTag, 'tbl')) { frame.row = []; frame.table.rows.push(frame.row); }
      if (name === 'tc' && frame.row && wordTag(parentTag, 'tr')) { frame.cell = []; frame.row.push(frame.cell); }
      if (name === 'gridCol' && frame.table && wordTag(parentTag, 'tblGrid')) frame.table.widthsTwips.push(number(value(tag, 'w'), 100_000) ?? 0);
      if (wordTag(parentTag, 'sectPr') && wordTag(stack[stack.length - 2], 'body')) {
        if (name === 'pgSz') { page.widthTwips = number(value(tag, 'w'), 100_000); page.heightTwips = number(value(tag, 'h'), 100_000); }
        if (name === 'pgMar') {
          const margins: Record<string, number> = {};
          for (const side of ['top', 'right', 'bottom', 'left']) { const margin = number(value(tag, side), 100_000); if (margin !== undefined) margins[side] = margin; }
          page.marginsTwips = margins;
        }
      }
      const paragraph = frame.paragraph;
      if (!paragraph) return;
      if (wordTag(parentTag, 'pPr')) {
        if (name === 'pStyle') paragraph.styleId = value(tag);
        if (name === 'jc') paragraph.alignment = value(tag);
      }
      if (wordTag(parentTag, 'numPr')) {
        if (name === 'ilvl') paragraph.listLevel = number(value(tag), 8);
        if (name === 'numId') paragraph.listId = value(tag);
      }
      if (name === 'r') frame.format = {};
      if (name === 'r' && !wordTag(parentTag, 'p')) paragraph.editable = false;
      if (frame.format && wordTag(parentTag, 'rPr')) readFormat(tag, frame.format);
      if (name === 'fldChar') {
        if (value(tag, 'fldCharType') === 'begin') fieldDepth++;
        if (value(tag, 'fldCharType') === 'end') fieldDepth = Math.max(0, fieldDepth - 1);
      }
      if ((wordTag(parentTag, 'p') && name !== 'r' && name !== 'pPr') ||
          (wordTag(parentTag, 'r') && !['rPr', 't', 'drawing', 'br', 'cr', 'tab'].includes(name ?? '')) || fieldDepth) paragraph.editable = false;
      if (name === 'del' || name === 'moveFrom' || name === 'object' || tag.local === 'AlternateContent' || name === 'pict' || name === 'txbxContent') {
        if (name !== 'del' && name !== 'moveFrom') paragraph.inlines.push({ kind: 'object' });
        frame.hidden = true;
        return;
      }
      if (name === 'br' || name === 'cr') paragraph.inlines.push({ kind: value(tag, 'type') === 'page' ? 'pageBreak' : 'break' });
      if (name === 'tab' && wordTag(parentTag, 'r')) paragraph.inlines.push({ kind: 'tab' });
      if (name === 'drawing') frame.drawing = {};
      if (frame.drawing && WP_NS.has(tag.uri)) {
        if (tag.local === 'extent') {
          const width = number(attribute(tag, 'cx'), 2_147_483_647);
          const height = number(attribute(tag, 'cy'), 2_147_483_647);
          if (width) frame.drawing.widthPx = width / 9525;
          if (height) frame.drawing.heightPx = height / 9525;
        } else if (tag.local === 'docPr') frame.drawing.alt = attribute(tag, 'descr') ?? attribute(tag, 'name');
      }
      if (frame.drawing && DRAWING_NS.has(tag.uri) && tag.local === 'blip') {
        const relationshipId = attribute(tag, 'embed', DOC_REL_NS);
        paragraph.inlines.push(relationshipId ? { kind: 'image', relationshipId, ...frame.drawing } : { kind: 'object' });
      }
      if (name === 't' && wordTag(parentTag, 'r') && frame.format) {
        const id = `t${anchors.size + 1}`;
        const text: WordText = { kind: 'text', id, text: '', format: frame.format };
        paragraph.inlines.push(text);
        frame.anchor = { paragraph, text, start: source.lastIndexOf('<', end - 1), openEnd: end, closeStart: end, end, selfClosing: tag.isSelfClosing, name: tag.name };
        anchors.set(id, frame.anchor);
      }
    },
    text(value) { const current = frames[frames.length - 1]; if (current?.anchor && !current.hidden) current.anchor.text.text += value; },
    opaque() { const anchor = frames[frames.length - 1]?.anchor; if (anchor) anchor.paragraph.editable = false; },
    close(tag, end) {
      const frame = frames.pop();
      if (wordTag(tag, 't') && frame?.anchor && !frame.hidden) {
        frame.anchor.end = end;
        if (!tag.isSelfClosing) frame.anchor.closeStart = source.lastIndexOf('</', end - 1);
      }
    },
  });
  if (!bodySeen) throw new Error('Word 文档缺少正文。');
  return { blocks, anchors, page, lockReason };
}
