import { encodeUtf8, NativeZip, utf8Part } from './zip.ts';
import { patchCoordinates, patchTextValue } from './xmlPatch.ts';

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAX_XML_BYTES = 64 * 1_024 * 1_024;
const EMU_PER_INCH = 914_400;

export type NativeGradientStop = { offset: number; color: string };
export type NativeShapeRect = { x: number; y: number; width: number; height: number };
export type NativeFill = { color: string } | { angle: number; stops: NativeGradientStop[] };
export type NativeTextRun = { text: string; fontFamily: string; fontSize: number; bold: boolean; italic: boolean; fill: NativeFill };
export type NativeTextParagraph = { align: CanvasTextAlign; before: number; lineSpacing: number; runs: NativeTextRun[] };
export type NativeSlideElement = {
  id: string;
  name: string;
  origin: 'slide' | 'layout' | 'master';
  editableText: boolean;
  editableBounds: boolean;
  kind: 'shape' | 'picture';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  textBox: { x: number; y: number; width: number; height: number };
  verticalAlign: 'top' | 'center' | 'bottom';
  fill?: NativeFill;
  line?: { color: string; width: number };
  paragraphs: NativeTextParagraph[];
  imagePart?: string;
  imageCrop?: { left: number; top: number; right: number; bottom: number };
};
export type NativeSlideFrame = {
  index: number;
  title: string;
  widthEmu: number;
  heightEmu: number;
  background: NativeFill;
  elements: NativeSlideElement[];
  warnings: string[];
};
export type NativeOpenPowerPoint = {
  readonly slideCount: number;
  readonly slideTitles: string[];
  renderSlide(index: number): Promise<NativeSlideFrame>;
  readImage(partName: string): Promise<Uint8Array>;
  replaceText(slideIndex: number, objectId: string, expected: string, replacement: string): Promise<void>;
  moveShape(slideIndex: number, objectId: string, expected: NativeShapeRect, updated: NativeShapeRect): Promise<void>;
  save(): Promise<Uint8Array>;
};

type SlideIndex = { path: string; title: string };
type Relationship = { id: string; type: string; target: string };
type TextDefaults = {
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  fill: NativeFill;
};
type XmlDocument = { document: Document; root: Element };

function namedChildren(node: Element | null | undefined, namespace: string, name: string): Element[] {
  if (!node) return [];
  return [...node.children].filter(child => child.namespaceURI === namespace && child.localName === name);
}

function namedChild(node: Element | null | undefined, namespace: string, name: string): Element | null {
  return namedChildren(node, namespace, name)[0] ?? null;
}

function descendants(node: Element | null | undefined, namespace: string, name: string): Element[] {
  if (!node) return [];
  return [...node.getElementsByTagNameNS(namespace, name)];
}

function attr(node: Element | null | undefined, name: string, fallback = ''): string {
  return node?.getAttribute(name) ?? fallback;
}

function integerAttr(node: Element | null | undefined, name: string, fallback = 0): number {
  const value = Number(attr(node, name, String(fallback)));
  return Number.isSafeInteger(value) ? value : fallback;
}

function readXml(xml: string, name: string): XmlDocument {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error(`PPTX_XML_DTD_REJECTED:${name}`);
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) throw new Error(`PPTX_XML_INVALID:${name}`);
  const root = document.documentElement;
  if (!root) throw new Error(`PPTX_XML_INVALID:${name}`);
  return { document, root };
}

async function readPart(zip: NativeZip, name: string): Promise<XmlDocument> {
  const bytes = await zip.read(name, MAX_XML_BYTES);
  if (bytes.byteLength > MAX_XML_BYTES) throw new Error(`PPTX_XML_LIMIT:${name}`);
  return readXml(utf8Part(bytes), name);
}

function relationshipPath(source: string): string {
  const slash = source.lastIndexOf('/');
  return `${source.slice(0, slash + 1)}_rels/${source.slice(slash + 1)}.rels`;
}

function resolveTarget(source: string, target: string): string {
  if (!target || target.includes('\\') || target.includes('\0') || /^[a-z][a-z\d+.-]*:/i.test(target)) throw new Error('PPTX_RELATIONSHIP_TARGET_UNSAFE');
  const components = target.split(/[?#]/, 1)[0].split('/');
  const result = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const raw of components) {
    const component = decodeURIComponent(raw);
    if (/[\\/\x00-\x1f:]/.test(component)) throw new Error('PPTX_RELATIONSHIP_TARGET_UNSAFE');
    if (!component || component === '.') continue;
    if (component === '..') {
      if (!result.length) throw new Error('PPTX_RELATIONSHIP_TARGET_UNSAFE');
      result.pop();
    } else {
      result.push(component);
    }
  }
  const path = result.join('/');
  if (!path || path.startsWith('../')) throw new Error('PPTX_RELATIONSHIP_TARGET_UNSAFE');
  return path;
}

function parseRelationships(source: string, root: Element): Map<string, Relationship> {
  const result = new Map<string, Relationship>();
  for (const child of namedChildren(root, PR, 'Relationship')) {
    const id = attr(child, 'Id');
    const type = attr(child, 'Type');
    const target = attr(child, 'Target');
    if (!id || !type || !target || result.has(id)) throw new Error('PPTX_RELATIONSHIP_INVALID');
    if (attr(child, 'TargetMode') === 'External') throw new Error('PPTX_EXTERNAL_RELATIONSHIP_REJECTED');
    result.set(id, { id, type, target: resolveTarget(source, target) });
  }
  return result;
}

async function loadRelationships(zip: NativeZip, source: string): Promise<Map<string, Relationship>> {
  const name = relationshipPath(source);
  if (!zip.has(name)) return new Map();
  return parseRelationships(source, (await readPart(zip, name)).root);
}

function getRelation(relations: Map<string, Relationship>, id: string, suffix: string): Relationship {
  const relation = relations.get(id);
  if (!relation || !relation.type.endsWith(suffix)) throw new Error(`PPTX_RELATIONSHIP_MISSING:${suffix}`);
  return relation;
}

function themeColors(root: Element | null, mappings: (Element | null)[]): Map<string, string> {
  const colors = new Map<string, string>();
  const scheme = namedChild(namedChild(root, A, 'themeElements'), A, 'clrScheme');
  if (!scheme) return colors;
  for (const slot of [...scheme.children]) {
    const color = slot.firstElementChild;
    if (!color) continue;
    const key = slot.localName;
    const value = color.localName === 'sysClr' ? attr(color, 'lastClr') : attr(color, 'val');
    if (/^[\da-f]{6}$/i.test(value)) colors.set(key, `#${value}`);
  }
  for (const mapping of mappings) {
    for (const item of Array.from(mapping?.attributes ?? [])) {
      const value = colors.get(item.value);
      if (value) colors.set(item.localName, value);
    }
  }
  return colors;
}

function colorFromNode(node: Element | null, theme: Map<string, string>): string | null {
  if (!node) return null;
  const kind = node.localName;
  const raw = kind === 'srgbClr' ? attr(node, 'val') : kind === 'sysClr' ? attr(node, 'lastClr') : theme.get(attr(node, 'val'))?.slice(1);
  if (!raw || !/^[\da-f]{6}$/i.test(raw)) return null;
  let rgb = [0, 2, 4].map(index => Number.parseInt(raw.slice(index, index + 2), 16) / 255);
  for (const transform of [...node.children]) {
    const amount = integerAttr(transform, 'val') / 100_000;
    if (transform.localName === 'lumMod' || transform.localName === 'lumOff') {
      const maximum = Math.max(...rgb);
      const minimum = Math.min(...rgb);
      const lightness = (maximum + minimum) / 2;
      const next = Math.max(0, Math.min(1, transform.localName === 'lumMod' ? lightness * amount : lightness + amount));
      const chroma = maximum - minimum;
      const saturation = chroma ? chroma / (1 - Math.abs(2 * lightness - 1)) : 0;
      const nextChroma = (1 - Math.abs(2 * next - 1)) * saturation;
      rgb = rgb.map(channel => next - nextChroma / 2 + (chroma ? (channel - minimum) / chroma * nextChroma : 0));
    }
  }
  return `#${rgb.map(channel => Math.max(0, Math.min(255, Math.round(channel * 255))).toString(16).padStart(2, '0')).join('')}`;
}

function parseFill(node: Element | null, theme: Map<string, string>, fallback = '#000000'): NativeFill | undefined {
  if (!node) return undefined;
  const gradient = namedChild(node, A, 'gradFill');
  if (gradient) {
    const stops: NativeGradientStop[] = [];
    for (const stop of descendants(namedChild(gradient, A, 'gsLst'), A, 'gs')) {
      const color = colorFromNode(stop.firstElementChild, theme);
      if (color) stops.push({ offset: integerAttr(stop, 'pos') / 100_000, color });
    }
    if (stops.length > 1) return { angle: integerAttr(namedChild(gradient, A, 'lin'), 'ang') / 60_000, stops };
  }
  const solid = namedChild(node, A, 'solidFill');
  const color = colorFromNode(solid?.firstElementChild ?? null, theme);
  if (color) return { color };
  if (namedChild(node, A, 'noFill')) return { color: 'transparent' };
  if (namedChild(node, A, 'pattFill')) return { color: fallback };
  return undefined;
}

function boundsFor(node: Element, inherited: Element | null): { x: number; y: number; width: number; height: number; rotation: number } {
  const transform = namedChild(namedChild(node, P, 'spPr'), A, 'xfrm')
    ?? namedChild(namedChild(node, P, 'grpSpPr'), A, 'xfrm')
    ?? (namedChild(node, P, 'xfrm'));
  const inheritedTransform = inherited ? namedChild(namedChild(inherited, P, 'spPr'), A, 'xfrm') : null;
  const source = transform ?? inheritedTransform;
  const offset = namedChild(source, A, 'off');
  const extent = namedChild(source, A, 'ext');
  return {
    x: integerAttr(offset, 'x'),
    y: integerAttr(offset, 'y'),
    width: integerAttr(extent, 'cx'),
    height: integerAttr(extent, 'cy'),
    rotation: integerAttr(source, 'rot') / 60_000,
  };
}

function placeholder(node: Element): Element | null {
  return namedChild(namedChild(namedChild(node, P, 'nvSpPr'), P, 'nvPr'), P, 'ph');
}

function findPlaceholder(node: Element, candidates: Element[]): Element | null {
  const own = placeholder(node);
  if (!own) return null;
  const index = attr(own, 'idx');
  const type = attr(own, 'type');
  return candidates.find(candidate => {
    const other = placeholder(candidate);
    return Boolean(other && (index ? attr(other, 'idx') === index : type === attr(other, 'type')));
  }) ?? null;
}

function fontDefault(rPr: Element | null, schemeDefault: string, defaultSize: number, theme: Map<string, string>): TextDefaults {
  const font = namedChild(rPr, A, 'latin') ?? namedChild(rPr, A, 'ea');
  const fill = parseFill(rPr, theme, schemeDefault) ?? { color: schemeDefault };
  return {
    fontFamily: attr(font, 'typeface', 'Microsoft YaHei'),
    fontSize: integerAttr(rPr, 'sz', defaultSize * 100) / 100,
    bold: attr(rPr, 'b') === '1',
    italic: attr(rPr, 'i') === '1',
    fill,
  };
}

function inheritedFont(rPr: Element | null, base: TextDefaults, schemeDefault: string, theme: Map<string, string>): TextDefaults {
  const font = namedChild(rPr, A, 'latin') ?? namedChild(rPr, A, 'ea');
  return {
    fontFamily: attr(font, 'typeface', base.fontFamily),
    fontSize: integerAttr(rPr, 'sz', base.fontSize * 100) / 100,
    bold: rPr?.hasAttribute('b') ? attr(rPr, 'b') === '1' : base.bold,
    italic: rPr?.hasAttribute('i') ? attr(rPr, 'i') === '1' : base.italic,
    fill: parseFill(rPr, theme, schemeDefault) ?? base.fill,
  };
}

function textParagraphs(shape: Element, inherited: Element | null, theme: Map<string, string>, color: string): NativeTextParagraph[] {
  const textBody = namedChild(shape, P, 'txBody');
  const inheritedBody = inherited ? namedChild(inherited, P, 'txBody') : null;
  const paragraphs = namedChildren(textBody, A, 'p');
  if (!paragraphs.length) return [];
  const defaults = new Map<number, Element>();
  const listStyle = namedChild(inheritedBody, A, 'lstStyle');
  for (let level = 1; level <= 9; level++) {
    const entry = namedChild(listStyle, A, `lvl${level}pPr`);
    const character = namedChild(entry, A, 'defRPr');
    if (character) defaults.set(level, character);
  }
  return paragraphs.map((paragraph, ordinal) => {
    const pPr = namedChild(paragraph, A, 'pPr');
    const level = Math.max(1, Math.min(9, integerAttr(pPr, 'lvl', 0) + 1));
    const inheritedStyle = defaults.get(level) ?? defaults.get(1) ?? null;
    const ownList = namedChild(namedChild(textBody, A, 'lstStyle'), A, `lvl${level}pPr`);
    const inheritedParagraph = namedChildren(inheritedBody, A, 'p')[ordinal] ?? null;
    const inheritedPPr = namedChild(inheritedParagraph, A, 'pPr');
    const alignment = attr(pPr, 'algn', attr(ownList, 'algn', attr(inheritedPPr, 'algn', 'l')));
    const align: CanvasTextAlign = alignment === 'ctr' ? 'center' : alignment === 'r' ? 'right' : 'left';
    const before = integerAttr((namedChild(pPr, A, 'spcBef') ?? namedChild(ownList, A, 'spcBef'))?.firstElementChild, 'val') / 100;
    const lineSpacingNode = (namedChild(pPr, A, 'lnSpc') ?? namedChild(ownList, A, 'lnSpc'))?.firstElementChild ?? null;
    const lineSpacing = lineSpacingNode?.localName === 'spcPct' ? Math.max(0.5, integerAttr(lineSpacingNode, 'val', 100_000) / 100_000) : 1.12;
    const runs: NativeTextRun[] = [];
    let defaultCharacter = fontDefault(inheritedStyle, color, 20, theme);
    for (const properties of [inheritedPPr, ownList, pPr]) defaultCharacter = inheritedFont(namedChild(properties, A, 'defRPr'), defaultCharacter, color, theme);
    for (const run of [...paragraph.children]) {
      if (run.namespaceURI !== A) continue;
      if (run.localName === 'br') runs.push({ text: '\n', ...defaultCharacter });
      if (run.localName !== 'r' && run.localName !== 'fld') continue;
      const runText = namedChild(run, A, 't')?.textContent ?? '';
      if (runText) runs.push({ text: runText, ...inheritedFont(namedChild(run, A, 'rPr'), defaultCharacter, color, theme) });
    }
    return { align, before, lineSpacing, runs };
  });
}

function objectIdentity(node: Element): { id: string; name: string } {
  const nv = namedChild(node, P, 'nvSpPr') ?? namedChild(node, P, 'nvPicPr') ?? namedChild(node, P, 'nvGraphicFramePr');
  const identity = namedChild(nv, P, 'cNvPr');
  return { id: attr(identity, 'id'), name: attr(identity, 'name') };
}

function namedVisuals(root: Element): Element[] {
  const tree = namedChild(namedChild(root, P, 'cSld'), P, 'spTree');
  if (!tree) return [];
  return [...tree.children].filter(child => child.namespaceURI === P && (child.localName === 'sp' || child.localName === 'pic'));
}

function slideTitle(slide: Element): string {
  const title = namedVisuals(slide).find(node => {
    const role = attr(placeholder(node), 'type');
    return role === 'title' || role === 'ctrTitle';
  });
  return title ? objectParagraphText(title) : '';
}

function slideBackground(roots: Element[], theme: Map<string, string>): NativeFill {
  for (const root of roots) {
    const background = namedChild(namedChild(root, P, 'cSld'), P, 'bg');
    const properties = namedChild(background, P, 'bgPr');
    const fill = parseFill(properties, theme);
    if (fill) return fill;
    const reference = namedChild(background, P, 'bgRef');
    if (reference) {
      const color = colorFromNode(reference.firstElementChild, theme);
      if (color) return { color };
    }
  }
  return { color: '#ffffff' };
}

type RenderPart = { root: Element; origin: NativeSlideElement['origin']; relationships: Map<string, Relationship>; visible: boolean };

function objectNodes(parts: RenderPart[], theme: Map<string, string>, readOnly: boolean): NativeSlideElement[] {
  const elements: NativeSlideElement[] = [];
  const definitions: Element[] = [];
  for (const { root, origin, relationships, visible } of parts) {
    const candidates = namedVisuals(root);
    for (const node of candidates) {
      if (!visible || (origin !== 'slide' && placeholder(node))) continue;
      const identity = objectIdentity(node);
      if (!identity.id) continue;
      const inherited = findPlaceholder(node, definitions);
      const position = boundsFor(node, inherited);
      if (position.width <= 0 || position.height <= 0) continue;
      const styleRoot = namedChild(node, P, 'spPr') ?? inherited;
      const fill = parseFill(styleRoot, theme);
      const lineNode = namedChild(styleRoot, A, 'ln');
      const linePaint = parseFill(lineNode, theme);
      const paragraphs = textParagraphs(node, inherited, theme, '#000000');
      const picture = node.localName === 'pic';
      const editable = !readOnly && !picture && origin === 'slide';
      const anchor = attr(namedChild(namedChild(node, P, 'txBody'), A, 'bodyPr'), 'anchor', attr(namedChild(namedChild(inherited, P, 'txBody'), A, 'bodyPr'), 'anchor', 't'));
      elements.push({
        ...identity,
        origin,
        editableText: editable && editableTextNode(node) !== null,
        editableBounds: editable && Boolean(namedChild(namedChild(node, P, 'spPr'), A, 'xfrm')) && !(shapeLock(node, 'noMove') && shapeLock(node, 'noResize')),
        kind: picture ? 'picture' : 'shape',
        ...position,
        textBox: picture ? { x: position.x, y: position.y, width: position.width, height: position.height } : textBounds(node, position),
        verticalAlign: anchor === 'ctr' ? 'center' : anchor === 'b' ? 'bottom' : 'top',
        x: position.x,
        y: position.y,
        width: position.width,
        height: position.height,
        fill,
        line: linePaint && 'color' in linePaint && linePaint.color !== 'transparent' ? { color: linePaint.color, width: Math.max(1, integerAttr(lineNode, 'w', 9525)) } : undefined,
        paragraphs,
        imagePart: picture ? picturePath(node, relationships) : undefined,
        imageCrop: picture ? pictureCrop(node) : undefined,
      });
    }
    definitions.unshift(...candidates);
  }
  return elements;
}

function picturePath(element: Element, relationships: Map<string, Relationship>): string | undefined {
  const blip = namedChild(namedChild(element, P, 'blipFill'), A, 'blip') ?? descendants(element, A, 'blip')[0] ?? null;
  if (!blip) return undefined;
  const id = attrNS(blip, R, 'embed');
  const image = relationships.get(id);
  return image?.type.endsWith('/image') && image.target ? image.target : undefined;
}

function pictureCrop(element: Element): NativeSlideElement['imageCrop'] {
  const crop = namedChild(namedChild(element, P, 'blipFill'), A, 'srcRect');
  if (!crop) return undefined;
  return {
    left: integerAttr(crop, 'l') / 100_000,
    top: integerAttr(crop, 't') / 100_000,
    right: integerAttr(crop, 'r') / 100_000,
    bottom: integerAttr(crop, 'b') / 100_000,
  };
}

function objectParagraphText(shape: Element): string {
  return descendants(namedChild(shape, P, 'txBody'), A, 't').map(node => node.textContent ?? '').join('');
}

function editableTextNode(shape: Element): Element | null {
  const body = namedChild(shape, P, 'txBody');
  const texts = descendants(body, A, 't');
  if (texts.length !== 1 || namedChildren(body, A, 'p').length !== 1 || texts[0].parentElement?.localName !== 'r'
    || texts[0].parentElement.namespaceURI !== A || texts[0].parentElement.parentElement?.parentElement !== body
    || descendants(shape, A, 'br').length > 0 || shapeLock(shape, 'noTextEdit')) return null;
  return texts[0];
}

function shapeLock(shape: Element, property: string): boolean {
  return descendants(shape, A, 'spLocks').some(lock => ['true', '1'].includes(attr(lock, property)));
}

function textBounds(shape: Element, position: { x: number; y: number; width: number; height: number }): NativeSlideElement['textBox'] {
  const body = namedChild(namedChild(shape, P, 'txBody'), A, 'bodyPr');
  const left = integerAttr(body, 'lIns', 91440);
  const right = integerAttr(body, 'rIns', 91440);
  const top = integerAttr(body, 'tIns', 45720);
  const bottom = integerAttr(body, 'bIns', 45720);
  return {
    x: position.x + left,
    y: position.y + top,
    width: Math.max(1, position.width - left - right),
    height: Math.max(1, position.height - top - bottom),
  };
}

export async function openNativePowerPoint(input: Uint8Array): Promise<NativeOpenPowerPoint> {
  const zip = NativeZip.open(input);
  if (!zip.has('[Content_Types].xml') || !zip.has('ppt/presentation.xml')) throw new Error('PPTX_PACKAGE_INVALID');
  const contentTypes = utf8Part(await zip.read('[Content_Types].xml', MAX_XML_BYTES));
  if (/macroEnabled|vbaProject|vbaData/i.test(contentTypes) || zip.names().some(name => /(^|\/)(vbaProject\.bin|activeX)(\/|\.|$)/i.test(name))) throw new Error('PPTX_ACTIVE_CONTENT_REJECTED');
  const presentationPath = 'ppt/presentation.xml';
  const presentation = await readPart(zip, presentationPath);
  const presentationRels = await loadRelationships(zip, presentationPath);
  const slideSize = namedChild(presentation.root, P, 'sldSz');
  const widthEmu = integerAttr(slideSize, 'cx', 12_192_000);
  const heightEmu = integerAttr(slideSize, 'cy', 6_858_000);
  if (widthEmu <= 0 || heightEmu <= 0) throw new Error('PPTX_SLIDE_SIZE_INVALID');
  const slideNodes = namedChildren(namedChild(presentation.root, P, 'sldIdLst'), P, 'sldId');
  if (!slideNodes.length || slideNodes.length > 5_000) throw new Error('PPTX_SLIDE_COUNT_INVALID');
  const slides: SlideIndex[] = [];
  const signed = zip.names().some(name => name.toLowerCase().startsWith('_xmlsignatures/')) || /digital-signature/i.test(contentTypes);
  const protectedFile = namedChild(presentation.root, P, 'modifyVerifier') !== null;
  const knownMedia = new Set<string>();
  for (let index = 0; index < slideNodes.length; index++) {
    const relationship = getRelation(presentationRels, attrNS(slideNodes[index], R, 'id'), '/slide');
    if (!zip.has(relationship.target)) throw new Error('PPTX_SLIDE_PART_MISSING');
    slides.push({ path: relationship.target, title: `幻灯片 ${index + 1}` });
  }

  const frameCache = new Map<number, NativeSlideFrame>();
  async function renderSlide(index: number): Promise<NativeSlideFrame> {
    if (!Number.isInteger(index) || index < 0 || index >= slides.length) throw new RangeError('PPTX_SLIDE_INDEX_INVALID');
    const cached = frameCache.get(index);
    if (cached) return cached;
    const slide = slides[index];
    const slideDoc = await readPart(zip, slide.path);
    const slideRels = await loadRelationships(zip, slide.path);
    const layout = [...slideRels.values()].find(relation => relation.type.endsWith('/slideLayout'));
    const layoutDoc = layout ? await readPart(zip, layout.target) : null;
    const layoutRels = layout ? await loadRelationships(zip, layout.target) : new Map<string, Relationship>();
    const master = layout ? [...layoutRels.values()].find(relation => relation.type.endsWith('/slideMaster')) : undefined;
    const masterDoc = master ? await readPart(zip, master.target) : null;
    const masterRels = master ? await loadRelationships(zip, master.target) : new Map<string, Relationship>();
    const theme = [...masterRels.values()].find(relation => relation.type.endsWith('/theme'));
    const themeDoc = theme ? await readPart(zip, theme.target) : null;
    const colors = themeColors(themeDoc?.root ?? null, [namedChild(masterDoc?.root, P, 'clrMap'),
      namedChild(namedChild(layoutDoc?.root, P, 'clrMapOvr'), A, 'overrideClrMapping'),
      namedChild(namedChild(slideDoc.root, P, 'clrMapOvr'), A, 'overrideClrMapping')]);
    const layers: RenderPart[] = [];
    const inheritedGraphics = attr(slideDoc.root, 'showMasterSp') !== '0';
    if (masterDoc) layers.push({ root: masterDoc.root, origin: 'master', relationships: masterRels, visible: inheritedGraphics && attr(layoutDoc?.root, 'showMasterSp') !== '0' });
    if (layoutDoc) layers.push({ root: layoutDoc.root, origin: 'layout', relationships: layoutRels, visible: inheritedGraphics });
    layers.push({ root: slideDoc.root, origin: 'slide', relationships: slideRels, visible: true });
    const elements = objectNodes(layers, colors, signed || protectedFile);
    const warnings = new Set<string>();
    for (const { root, visible } of layers) {
      if (!visible) continue;
      const tree = namedChild(namedChild(root, P, 'cSld'), P, 'spTree');
      for (const item of Array.from(tree?.children ?? [])) {
        if (!['nvGrpSpPr', 'grpSpPr', 'sp', 'pic', 'extLst'].includes(item.localName)) warnings.add(`暂未绘制：${item.localName}`);
      }
    }
    for (const element of elements) {
      if (element.imagePart) {
        if (!/^ppt\/media\/[^/]+\.(?:png|jpe?g|gif|webp|bmp)$/i.test(element.imagePart)) {
          element.imagePart = undefined;
          warnings.add('仅显示已支持的本地位图预览');
        } else knownMedia.add(element.imagePart);
      }
    }
    slide.title = slideTitle(slideDoc.root) || elements.filter(element => element.origin === 'slide' && element.paragraphs.some(paragraph => paragraph.runs.length))
      .sort((left, right) => largestFont(right) - largestFont(left))[0]?.paragraphs[0]?.runs.map(run => run.text).join('') || slide.title;
    const background = slideBackground(layers.map(part => part.root).reverse(), colors);
    const frame = { index, title: slide.title, widthEmu, heightEmu, background, elements, warnings: [...warnings] };
    frameCache.set(index, frame);
    return frame;
  }

  async function editTarget(slideIndex: number, objectId: string) {
    if (signed) throw new Error('PPTX_SIGNED_DOCUMENT_READ_ONLY');
    if (protectedFile) throw new Error('PPTX_PROTECTED_DOCUMENT_READ_ONLY');
    const slide = slides[slideIndex];
    if (!slide) throw new RangeError('PPTX_SLIDE_INDEX_INVALID');
    const original = utf8Part(await zip.read(slide.path, MAX_XML_BYTES));
    const document = readXml(original, slide.path);
    const matches = namedVisuals(document.root).filter(node => objectIdentity(node).id === objectId && node.localName === 'sp');
    if (matches.length !== 1) throw new Error('PPTX_TEXT_OBJECT_MISSING');
    return { original, shape: matches[0], path: slide.path };
  }

  async function replaceText(slideIndex: number, objectId: string, expected: string, replacement: string): Promise<void> {
    const { original, shape, path } = await editTarget(slideIndex, objectId);
    const current = objectParagraphText(shape);
    if (current !== expected) throw new Error('PPTX_TEXT_BASE_MISMATCH');
    const text = editableTextNode(shape);
    if (!text) throw new Error('PPTX_TEXT_OBJECT_COMPLEX_UNSUPPORTED');
    if (replacement !== expected) {
      zip.set(path, encodeUtf8(patchTextValue(original, text, replacement)));
      frameCache.delete(slideIndex);
    }
  }

  async function moveShape(slideIndex: number, objectId: string, expected: NativeShapeRect, updated: NativeShapeRect): Promise<void> {
    const { original, shape, path } = await editTarget(slideIndex, objectId);
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (!Number.isSafeInteger(updated[key]) || Math.abs(updated[key]) > 27_273_042_316_900 || (['width', 'height'].includes(key) && updated[key] <= 0)) throw new Error('PPTX_SHAPE_RECT_INVALID');
    }
    const moving = expected.x !== updated.x || expected.y !== updated.y;
    const resizing = expected.width !== updated.width || expected.height !== updated.height;
    if ((moving && shapeLock(shape, 'noMove')) || (resizing && shapeLock(shape, 'noResize'))) throw new Error('PPTX_SHAPE_LOCKED');
    const transform = namedChild(namedChild(shape, P, 'spPr'), A, 'xfrm');
    const offset = namedChild(transform, A, 'off');
    const extent = namedChild(transform, A, 'ext');
    if (!offset || !extent) throw new Error('PPTX_SHAPE_TRANSFORM_INHERITED');
    const current = boundsFor(shape, null);
    if ((['x', 'y', 'width', 'height'] as const).some(key => current[key] !== expected[key])) throw new Error('PPTX_SHAPE_BASE_MISMATCH');
    let xml = original;
    if (moving) xml = patchCoordinates(xml, offset, { x: updated.x, y: updated.y });
    if (resizing) xml = patchCoordinates(xml, extent, { cx: updated.width, cy: updated.height });
    if (moving || resizing) {
      zip.set(path, encodeUtf8(xml));
      frameCache.delete(slideIndex);
    }
  }

  let pending = Promise.resolve();
  function queue(operation: () => Promise<void>) {
    const change = pending.then(operation);
    pending = change.catch(() => undefined);
    return change;
  }
  return {
    slideCount: slides.length,
    get slideTitles() { return slides.map(slide => slide.title); },
    renderSlide: index => pending.then(() => renderSlide(index)),
    async readImage(partName) {
      if (!knownMedia.has(partName)) throw new Error('PPTX_IMAGE_PART_UNSAFE');
      const bytes = await zip.read(partName);
      const starts = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte);
      if (!(starts(137, 80, 78, 71, 13, 10, 26, 10) || starts(255, 216, 255) || starts(71, 73, 70, 56) || starts(66, 77)
        || (starts(82, 73, 70, 70) && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80))) throw new Error('PPTX_IMAGE_ENCODING_UNSUPPORTED');
      return bytes;
    },
    replaceText: (...args) => queue(() => replaceText(...args)),
    moveShape: (...args) => queue(() => moveShape(...args)),
    save: () => pending.then(() => zip.write()),
  };
}

function attrNS(node: Element, namespace: string, local: string): string {
  return node.getAttributeNS(namespace, local) ?? '';
}

function largestFont(element: NativeSlideElement): number {
  return element.paragraphs.reduce((maximum, paragraph) => paragraph.runs.reduce((size, run) => Math.max(size, run.fontSize), maximum), 0);
}

function canvasGradient(context: CanvasRenderingContext2D, fill: NativeFill, x: number, y: number, width: number, height: number): CanvasGradient | string {
  if ('color' in fill) return fill.color;
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const radians = fill.angle * Math.PI / 180;
  const horizontal = Math.cos(radians);
  const vertical = Math.sin(radians);
  const radius = (Math.abs(width * horizontal) + Math.abs(height * vertical)) / 2;
  const gradient = context.createLinearGradient(centerX - radius * horizontal, centerY - radius * vertical, centerX + radius * horizontal, centerY + radius * vertical);
  for (const stop of fill.stops) gradient.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color);
  return gradient;
}

export async function drawNativeSlide(
  context: CanvasRenderingContext2D,
  frame: NativeSlideFrame,
  options: { width: number; height: number; images?: ReadonlyMap<string, CanvasImageSource> },
): Promise<void> {
  if (!Number.isFinite(options.width) || !Number.isFinite(options.height) || options.width <= 0 || options.height <= 0) throw new Error('PPTX_VIEWPORT_INVALID');
  const emuToPixel = 96 / EMU_PER_INCH;
  const slideWidth = frame.widthEmu * emuToPixel;
  const slideHeight = frame.heightEmu * emuToPixel;
  const ratio = Math.min(options.width / slideWidth, options.height / slideHeight);
  const width = slideWidth * ratio;
  const height = slideHeight * ratio;
  const left = (options.width - width) / 2;
  const top = (options.height - height) / 2;
  context.clearRect(0, 0, options.width, options.height);
  context.save();
  context.translate(left, top);
  context.scale(ratio, ratio);
  context.fillStyle = canvasGradient(context, frame.background, 0, 0, slideWidth, slideHeight);
  context.fillRect(0, 0, slideWidth, slideHeight);
  context.beginPath();
  context.rect(0, 0, slideWidth, slideHeight);
  context.clip();
  for (const original of frame.elements) {
    const element = { ...original, x: original.x * emuToPixel, y: original.y * emuToPixel, width: original.width * emuToPixel, height: original.height * emuToPixel,
      textBox: { x: original.textBox.x * emuToPixel, y: original.textBox.y * emuToPixel, width: original.textBox.width * emuToPixel, height: original.textBox.height * emuToPixel } };
    context.save();
    context.translate(element.x + element.width / 2, element.y + element.height / 2);
    if (element.rotation) context.rotate(element.rotation * Math.PI / 180);
    const x = -element.width / 2;
    const y = -element.height / 2;
    if (element.kind === 'picture') {
      const image = element.imagePart ? options.images?.get(element.imagePart) : undefined;
      if (image) {
        const crop = element.imageCrop;
        const imageWidth = 'width' in image && typeof image.width === 'number' ? image.width : 0;
        const imageHeight = 'height' in image && typeof image.height === 'number' ? image.height : 0;
        if (imageWidth && imageHeight && crop) context.drawImage(image, imageWidth * crop.left, imageHeight * crop.top, imageWidth * (1 - crop.left - crop.right), imageHeight * (1 - crop.top - crop.bottom), x, y, element.width, element.height);
        else context.drawImage(image, x, y, element.width, element.height);
      }
    } else {
      if (element.fill && (!('color' in element.fill) || element.fill.color !== 'transparent')) {
        context.fillStyle = canvasGradient(context, element.fill, x, y, element.width, element.height);
        context.fillRect(x, y, element.width, element.height);
      }
      if (element.line) {
        context.strokeStyle = element.line.color;
        context.lineWidth = element.line.width * emuToPixel;
        context.strokeRect(x, y, element.width, element.height);
      }
      const textX = x + element.textBox.x - element.x;
      const textY = y + element.textBox.y - element.y;
      const textWidth = element.textBox.width;
      const textHeight = element.textBox.height;
      const allTextHeight = element.paragraphs.reduce((total, paragraph) => total + paragraph.runs.reduce((max, run) => Math.max(max, run.fontSize * 1.4), 18) * paragraph.lineSpacing + paragraph.before, 0);
      let cursorY = textY + Math.max(0, textHeight - allTextHeight * 96 / 72) * (element.verticalAlign === 'center' ? 0.5 : element.verticalAlign === 'bottom' ? 1 : 0);
      for (const paragraph of element.paragraphs) {
        cursorY += paragraph.before * 96 / 72;
        const lineHeight = paragraph.runs.reduce((maximum, run) => Math.max(maximum, run.fontSize * 1.4), 18) * 96 / 72 * paragraph.lineSpacing;
        const lines: { run: NativeTextRun; text: string }[][] = [[]];
        let used = 0;
        for (const run of paragraph.runs) {
          context.font = canvasFont(run);
          for (const part of run.text) {
            if (part === '\n') {
              lines.push([]);
              used = 0;
              continue;
            }
            if (used + context.measureText(part).width > textWidth && used) {
              lines.push([]);
              used = 0;
            }
            const line = lines[lines.length - 1];
            const tail = line[line.length - 1];
            if (tail?.run === run) tail.text += part;
            else line.push({ run, text: part });
            used += context.measureText(part).width;
          }
        }
        for (const line of lines) {
          const fullWidth = line.reduce((sum, part) => {
            context.font = canvasFont(part.run);
            return sum + context.measureText(part.text).width;
          }, 0);
          let cursorX = paragraph.align === 'center' ? textX + (textWidth - fullWidth) / 2 : paragraph.align === 'right' ? textX + textWidth - fullWidth : textX;
          for (const part of line) {
            context.font = canvasFont(part.run);
            context.textAlign = 'left';
            context.textBaseline = 'top';
            context.fillStyle = canvasGradient(context, part.run.fill, cursorX, cursorY, Math.max(1, fullWidth), lineHeight);
            context.fillText(part.text, cursorX, cursorY);
            cursorX += context.measureText(part.text).width;
          }
          cursorY += lineHeight;
        }
      }
    }
    context.restore();
  }
  context.restore();
}

function canvasFont(run: NativeTextRun): string {
  return `${run.italic ? 'italic ' : ''}${run.bold ? 'bold ' : ''}${run.fontSize * 96 / 72}px "${run.fontFamily.replace(/["\\]/g, '')}", "Microsoft YaHei", sans-serif`;
}
