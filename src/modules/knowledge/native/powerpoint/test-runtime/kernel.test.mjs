import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { drawNativeSlide, openNativePowerPoint } from '../index.ts';

globalThis.DOMParser = new JSDOM('').window.DOMParser;
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = items => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, path]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${path}"/>`).join('')}</Relationships>`;
const shape = (id, value) => `<p:sp><p:nvSpPr><p:cNvPr id='${id}' name='Object ${id}'/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x='30000' y = "80000"/><a:ext cx="6000000" cy="1000000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz='2200'/><a:t>${value}</a:t></a:r></a:p></p:txBody></p:sp>`;
const xmlSlide = elements => `<?xml version="1.0" encoding="utf-8"?>\r\n<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree><!-- 两个对象故意同名同文，标签顺序不能变 -->${elements}</p:spTree></p:cSld></p:sld>`;
const mainSlide = xmlSlide(shape(17, '初始 &amp; 文本') + shape(21, '初始 &amp; 文本'));
const presentationPath = 'ppt/presentation.xml';
const slidePath = 'ppt/slides/slide3.xml';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(replacements = {}) {
  const archive = new JSZip();
  archive.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>');
  archive.file('_rels/.rels', relationships([['root', 'officeDocument', presentationPath]]));
  archive.file(presentationPath, `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId id="260" r:id="third"/><p:sldId id="259" r:id="first"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
  archive.file('ppt/_rels/presentation.xml.rels', relationships([['first', 'slide', 'slides/slide1.xml'], ['third', 'slide', 'slides/slide3.xml']]));
  archive.file(slidePath, mainSlide);
  archive.file('ppt/slides/slide1.xml', xmlSlide(shape(17, '另一张幻灯片')));
  archive.file('ppt/media/image1.png', Uint8Array.from([89, 98, 101, 121]));
  for (const [name, value] of Object.entries(replacements)) archive.file(name, value);
  archive.comment = '注释保留';
  return Buffer.from(await archive.generateAsync({ type: 'uint8array', compression: 'DEFLATE', streamFiles: true }));
}

test('演示顺序、有界惰性读取和无更改保存', async () => {
  const bytes = await fixture();
  const deck = await openNativePowerPoint(bytes);
  assert.equal(deck.slideCount, 2);
  assert.equal((await deck.renderSlide(0)).elements[1].id, '21');
  assert.equal((await deck.renderSlide(1)).elements[0].paragraphs[0].runs[0].text, '另一张幻灯片');
  await assert.rejects(deck.renderSlide(2), /INDEX_INVALID/);
  await assert.rejects(deck.readImage('ppt/media/image1.png'), /IMAGE_PART_UNSAFE/);
  assert.deepEqual(Buffer.from(await deck.save()), bytes);
});

test('同文不同对象的最小文本补丁，原始快照和其他部件不变', async () => {
  const bytes = await fixture();
  const originalHash = digest(bytes);
  const deck = await openNativePowerPoint(bytes);
  await assert.rejects(deck.replaceText(0, '21', '过期基线', '新'), /BASE_MISMATCH/);
  await deck.replaceText(0, '21', '初始 & 文本', '<新的> & 标题');
  const output = await deck.save();
  const saved = await JSZip.loadAsync(output, { checkCRC32: true });
  const expected = mainSlide.replace(shape(21, '初始 &amp; 文本'), shape(21, '&lt;新的&gt; &amp; 标题'));
  assert.equal(await saved.file(slidePath).async('string'), expected);
  assert.equal(saved.comment, '注释保留');
  assert.equal(digest(bytes), originalHash);
  const after = await openNativePowerPoint(output);
  assert.deepEqual((await after.renderSlide(0)).elements.map(element => element.paragraphs[0].runs[0].text), ['初始 & 文本', '<新的> & 标题']);
});

test('文本和移动缩放排队保存、对象坐标基线冲突、锁定与非法输入拒绝', async () => {
  const bytes = await fixture();
  const deck = await openNativePowerPoint(bytes);
  const frame = await deck.renderSlide(0);
  const bounds = frame.elements[0];
  const moved = { ...bounds, x: 53113, width: 4115182 };
  await Promise.all([deck.replaceText(0, '17', '初始 & 文本', '改文'), deck.moveShape(0, '17', bounds, moved)]);
  await assert.rejects(deck.moveShape(0, '17', bounds, moved), /BASE_MISMATCH/);
  await assert.rejects(deck.moveShape(0, '17', moved, { ...moved, width: -1 }), /RECT_INVALID/);
  await assert.rejects(deck.replaceText(0, '17', '改文', '\u0001'), /REPLACEMENT_INVALID/);
  const after = await openNativePowerPoint(await deck.save());
  const item = (await after.renderSlide(0)).elements[0];
  assert.deepEqual([item.x, item.width, item.paragraphs[0].runs[0].text], [moved.x, moved.width, '改文']);
  const signed = await openNativePowerPoint(await fixture({ '_xmlsignatures/sig1.xml': '<sig/>' }));
  assert.equal((await signed.renderSlide(0)).elements[0].editableText, false);
  await assert.rejects(signed.replaceText(0, '21', '初始 & 文本', '新'), /SIGNED_DOCUMENT_READ_ONLY/);
  const locked = await openNativePowerPoint(await fixture({ [slidePath]: mainSlide.replace('<p:cNvSpPr/>', '<p:cNvSpPr><a:spLocks noMove="true" noResize="1" noTextEdit="true"/></p:cNvSpPr>') }));
  const item0 = (await locked.renderSlide(0)).elements[0];
  assert.deepEqual([item0.editableText, item0.editableBounds], [false, false]);
  await assert.rejects(locked.moveShape(0, item0.id, item0, moved), /SHAPE_LOCKED/);
  await assert.rejects(locked.replaceText(0, item0.id, '初始 & 文本', '新'), /COMPLEX_UNSUPPORTED/);
});

test('复杂文本、DTD、宏与无效 ZIP 明确拒绝', async () => {
  const complex = await openNativePowerPoint(await fixture({ [slidePath]: mainSlide.replace('<a:rPr sz=', '<a:t>多段</a:t><a:rPr sz=') }));
  await assert.rejects(complex.replaceText(0, '17', '多段初始 & 文本', '新'), /COMPLEX_UNSUPPORTED/);
  const dtd = await openNativePowerPoint(await fixture({ [slidePath]: mainSlide.replace('<p:sld ', '<!DOCTYPE untrusted><p:sld ') }));
  await assert.rejects(dtd.renderSlide(0), /DTD_REJECTED/);
  await assert.rejects(openNativePowerPoint(await fixture({ 'ppt/vbaProject.bin': 'macro' })), /ACTIVE_CONTENT_REJECTED/);
  await assert.rejects(openNativePowerPoint(Uint8Array.of(1, 2, 3)), /ZIP_DIRECTORY_INVALID/);
});

test('指定样件：66 页、两项媒体、金色渐变像素、保存重开及全包逐部件保真', { skip: !process.env.CR150_SPECIMEN_PPTX }, async () => {
  const bytes = await readFile(process.env.CR150_SPECIMEN_PPTX);
  const originalHash = digest(bytes);
  assert.equal(originalHash, 'da44d41309e08e5b31e4103a5fa0a1a51d6bf1b62b6fda59064a7f44c71a2b21');
  const deck = await openNativePowerPoint(bytes);
  assert.equal(deck.slideCount, 66);
  const frame = await deck.renderSlide(0);
  const title = frame.elements.find(element => element.origin === 'slide' && element.id === '19');
  const text = title.paragraphs[0].runs[0];
  assert.equal(text.text, '低利率时代资产配置和投资策略展望');
  assert.equal(text.fill.stops.length, 2);
  assert.notEqual(text.fill.stops[0].color, text.fill.stops[1].color);
  const canvas = createCanvas(1280, 720);
  const context = canvas.getContext('2d');
  const images = new Map();
  for (const element of frame.elements.filter(element => element.kind === 'picture')) images.set(element.imagePart, await loadImage(Buffer.from(await deck.readImage(element.imagePart))));
  assert.equal(images.size, 2);
  await drawNativeSlide(context, frame, { width: canvas.width, height: canvas.height, images });
  const ratio = canvas.width / frame.widthEmu;
  const pixels = context.getImageData(Math.ceil(title.x * ratio), Math.ceil(title.y * ratio), Math.floor(title.width * ratio), Math.floor(title.height * ratio)).data;
  const shades = new Set();
  let ink = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const [red, green, blue] = pixels.subarray(at, at + 3);
    if (red > green + 15 && green > blue + 30 && red > 85 && blue < 100) {
      shades.add(`${red}:${green}:${blue}`);
      ink++;
    }
  }
  assert.ok(ink > 500 && shades.size >= 5, `金色像素 ${ink}，色阶 ${shades.size}`);
  await deck.replaceText(0, '19', text.text, '封面标题：保存重开验证');
  const output = await deck.save();
  const reopened = await openNativePowerPoint(output);
  assert.equal(reopened.slideCount, 66);
  const updated = (await reopened.renderSlide(0)).elements.find(element => element.id === '19').paragraphs[0].runs[0];
  assert.equal(updated.text, '封面标题：保存重开验证');
  assert.deepEqual(updated.fill, text.fill);
  const original = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const restored = await JSZip.loadAsync(output, { checkCRC32: true });
  assert.deepEqual(Object.keys(restored.files).sort(), Object.keys(original.files).sort());
  const changed = [];
  for (const [name, part] of Object.entries(original.files)) {
    if (part.dir) continue;
    if (digest(await part.async('uint8array')) !== digest(await restored.file(name).async('uint8array'))) changed.push(name);
  }
  assert.deepEqual(changed, ['ppt/slides/slide1.xml']);
  const originalSlide = await original.file(changed[0]).async('string');
  const restoredSlide = await restored.file(changed[0]).async('string');
  assert.equal(restoredSlide, originalSlide.replace(text.text, '封面标题：保存重开验证'));
  assert.equal(digest(bytes), originalHash);
  assert.equal(digest(await readFile(process.env.CR150_SPECIMEN_PPTX)), originalHash);
  console.log(JSON.stringify({ slides: deck.slideCount, size: bytes.byteLength, originalHash, count: Object.keys(original.files).length, changed, titleFill: text.fill, goldenPixels: ink, shades: shades.size }));
});
