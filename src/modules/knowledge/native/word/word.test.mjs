import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { openWord } from './index.ts';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const relationTypes = `${r}/`;

async function fixture({ field = false, protection = false, signature = false } = {}) {
  const zip = new JSZip();
  zip.file('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="office" Type="${relationTypes}officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('word/styles.xml', `<w:styles xmlns:w="${w}"><w:style w:styleId="Body"><w:name w:val="正文"/><w:rPr><w:sz w:val="28"/></w:rPr></w:style></w:styles>`);
  const fieldXml = field ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` : '';
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:a="${a}" xmlns:wp="${wp}"><w:body><w:p><w:pPr><w:pStyle w:val="Body"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="CC2200"/></w:rPr><w:t>标题&amp;值</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> 段落尾 </w:t></w:r>${fieldXml}<w:r><w:drawing><wp:inline><wp:extent cx="95250" cy="47625"/><wp:docPr id="5" name="图标" descr="样张图"/><a:blip r:embed="rImage"/></wp:inline></w:drawing></w:r></w:p><w:tbl><w:tblGrid><w:gridCol w:w="2880"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>表格正文</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="720" w:top="1440"/></w:sectPr></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rImage" Type="${relationTypes}image" Target="media/image1.png"/><Relationship Id="styles" Type="${relationTypes}styles" Target="styles.xml"/></Relationships>`);
  zip.file('word/media/image1.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  zip.file('custom/custom.xml', '<custom part="must-stay-byte-exact"/>');
  if (protection) zip.file('word/settings.xml', `<w:settings xmlns:w="${w}"><w:documentProtection w:enforcement="1"/></w:settings>`);
  if (protection) {
    const rel = zip.file('word/_rels/document.xml.rels');
    const source = await rel.async('string');
    zip.file('word/_rels/document.xml.rels', source.replace('</Relationships>', `<Relationship Id="settings" Type="${relationTypes}settings" Target="settings.xml"/></Relationships>`));
  }
  if (signature) zip.file('_xmlsignatures/sig1.xml', '<Signature/>');
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const parts = {};
  for (const name of ['word/document.xml', 'word/styles.xml', 'word/media/image1.png', 'custom/custom.xml']) parts[name] = await zip.file(name).async('uint8array');
  return { bytes, parts };
}

function paragraphOf(document) { return document.blocks.find(block => block.kind === 'paragraph'); }
function textRuns(paragraph) { return paragraph.inlines.filter(inline => inline.kind === 'text'); }

test('读取段落格式、表格、图片关系和页面几何', async () => {
  const docx = await fixture();
  const doc = await openWord(docx.bytes);
  const paragraph = paragraphOf(doc);
  const [heading, body] = textRuns(paragraph);
  assert.equal(heading.text, '标题&值');
  assert.equal(heading.format.bold, true);
  assert.equal(heading.format.color, '#CC2200');
  assert.equal(body.text, ' 段落尾 ');
  assert.equal(body.format.italic, true);
  assert.equal(doc.styles.get('Body').name, '正文');
  assert.deepEqual(doc.page.marginsTwips, { left: 720, top: 1440 });
  assert.equal(doc.blocks.find(block => block.kind === 'table').rows[0][0][0].inlines[0].text, '表格正文');
  const image = paragraph.inlines.find(inline => inline.kind === 'image');
  assert.deepEqual(await doc.media(image.relationshipId), { mime: 'image/png', bytes: docx.parts['word/media/image1.png'] });
});

test('无改动输出逐字节等于源文件', async () => {
  const docx = await fixture();
  const doc = await openWord(docx.bytes);
  assert.deepEqual(await doc.save([]), docx.bytes);
});

test('只替换锚定文字且保留所有非正文部件内容', async () => {
  const docx = await fixture();
  const doc = await openWord(docx.bytes);
  const text = textRuns(paragraphOf(doc))[0];
  const saved = await doc.save([{ id: text.id, before: text.text, after: '投资策略 2026' }]);
  const output = await JSZip.loadAsync(saved);
  const original = await JSZip.loadAsync(docx.bytes);
  assert.deepEqual(Object.keys(output.files).sort(), Object.keys(original.files).sort());
  for (const part of Object.values(original.files)) {
    if (part.dir) continue;
    if (part.name === 'word/document.xml') {
      assert.equal(await output.file(part.name).async('string'), (await part.async('string')).replace('标题&amp;值', '投资策略 2026'));
    } else assert.deepEqual(await output.file(part.name).async('uint8array'), await part.async('uint8array'), part.name);
  }
  const reopened = await openWord(saved);
  assert.equal(textRuns(paragraphOf(reopened))[0].text, '投资策略 2026');
  assert.deepEqual(textRuns(paragraphOf(reopened))[1].text, ' 段落尾 ');
});

test('拒绝锚点漂移、重复和复杂域内编辑', async () => {
  const docx = await fixture();
  const doc = await openWord(docx.bytes);
  const text = textRuns(paragraphOf(doc))[0];
  await assert.rejects(doc.save([{ id: text.id, before: '改过的基线', after: '不得保存' }]), /基线/);
  await assert.rejects(doc.save([{ id: text.id, before: text.text, after: '可以' }, { id: text.id, before: text.text, after: '重复' }]), /基线/);
  const complex = await openWord((await fixture({ field: true })).bytes);
  await assert.rejects(complex.save([{ id: textRuns(paragraphOf(complex))[0].id, before: '标题&值', after: '拒绝覆盖字段' }]), /不能安全改写/);
  assert.equal(textRuns(paragraphOf(complex))[0].text, '标题&值');
});

test('受保护或带签名文件仍可阅读但不能改写', async () => {
  for (const options of [{ protection: true }, { signature: true }]) {
    const doc = await openWord((await fixture(options)).bytes);
    assert.ok(doc.readOnlyReason);
    assert.equal(textRuns(paragraphOf(doc))[0].text, '标题&值');
    await assert.rejects(doc.save([{ id: textRuns(paragraphOf(doc))[0].id, before: '标题&值', after: '不应保存' }]), /不能|仅可阅读/);
  }
});

test('前缀别名、UTF-8 BOM、空锚点和边缘空格往返', async () => {
  const zip = await JSZip.loadAsync((await fixture()).bytes);
  const main = '\uFEFF' + `<?xml version="1.0" encoding="UTF-8"?><q:document xmlns:q="${w}"><q:body><q:p><q:r><q:t/></q:r><q:r><q:t xml:space='default'>正文🌏</q:t></q:r></q:p></q:body></q:document>`;
  zip.file('word/document.xml', main);
  const doc = await openWord(await zip.generateAsync({ type: 'uint8array' }));
  const [first, second] = textRuns(paragraphOf(doc));
  const edits = [{ id: second.id, before: '正文🌏', after: ' 正文🌏 ' }, { id: first.id, before: '', after: ' 甲&乙< ' }];
  const saved = await doc.save(edits);
  const output = await JSZip.loadAsync(saved);
  const xml = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await output.file('word/document.xml').async('uint8array'));
  assert.equal(xml, main.replace('<q:t/>', '<q:t xml:space="preserve"> 甲&amp;乙&lt; </q:t>').replace("xml:space='default'>正文🌏", "xml:space='preserve'> 正文🌏 "));
  const parsed = await openWord(saved);
  assert.equal(textRuns(paragraphOf(parsed))[0].text, ' 甲&乙< ');
});

test('界面修改显示模型不会改变内核的文本与保护基线', async () => {
  const doc = await openWord((await fixture()).bytes);
  const title = textRuns(paragraphOf(doc))[0];
  title.text = '界面草稿';
  const changed = await doc.save([{ id: title.id, before: '标题&值', after: title.text }]);
  assert.equal(textRuns(paragraphOf(await openWord(changed)))[0].text, '界面草稿');
  const locked = await openWord((await fixture({ field: true })).bytes);
  const paragraph = paragraphOf(locked);
  paragraph.editable = true;
  await assert.rejects(locked.save([{ id: textRuns(paragraph)[0].id, before: '标题&值', after: '无效写入' }]), /不能安全改写/);
});
