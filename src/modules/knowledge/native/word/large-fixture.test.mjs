import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { openWord } from './index.ts';

const file = process.env.CR150_TEST_WORD_FIXTURE;
const resultRoot = process.env.CR150_TEST_WORD_OUTPUT;
const sha256 = value => createHash('sha256').update(value).digest('hex');

test('24 MB、120 张图片的大样件编辑后重开，不修改原件或其它部件', { skip: !file || !resultRoot }, async () => {
  const source = await readFile(file);
  const sourceDigest = sha256(source);
  assert.ok(source.length >= 20 * 1024 * 1024);
  const doc = await openWord(source);
  const paragraphs = doc.blocks.filter(block => block.kind === 'paragraph');
  const inlines = paragraphs.flatMap(paragraph => paragraph.inlines);
  const title = inlines.find(inline => inline.kind === 'text' && inline.text.includes('KB-CR150-DOCX-001'));
  assert.ok(title);
  const images = inlines.filter(inline => inline.kind === 'image');
  assert.equal(images.length, 120);
  const firstImage = await doc.media(images[0].relationshipId);
  assert.equal(firstImage.mime, 'image/jpeg');
  assert.deepEqual(Array.from(firstImage.bytes.subarray(0, 3)), [255, 216, 255]);
  const after = `${title.text} — 已验证`;
  const edited = await doc.save([{ id: title.id, before: title.text, after }]);
  const folder = await mkdtemp(join(resultRoot, 'word-roundtrip-'));
  const output = join(folder, '修改后副本.docx');
  await writeFile(output, edited, { flag: 'wx' });
  const reopened = await openWord(await readFile(output));
  assert.equal(reopened.blocks.filter(block => block.kind === 'paragraph').flatMap(block => block.inlines).find(inline => inline.kind === 'text' && inline.id === title.id)?.text, after);
  const [beforeZip, afterZip] = await Promise.all([JSZip.loadAsync(source), JSZip.loadAsync(edited)]);
  assert.deepEqual(Object.keys(afterZip.files).sort(), Object.keys(beforeZip.files).sort());
  const changed = [];
  for (const part of Object.values(beforeZip.files)) {
    if (part.dir) continue;
    if (sha256(await part.async('uint8array')) !== sha256(await afterZip.file(part.name).async('uint8array'))) changed.push(part.name);
  }
  assert.deepEqual(changed, ['word/document.xml']);
  assert.equal(sha256(await readFile(file)), sourceDigest);
  const result = { type: '内核读写验证，非首屏计时', bytes: source.length, sourceDigest, editedDigest: sha256(edited), paragraphs: paragraphs.length, images: images.length, firstImageBytes: firstImage.bytes.length, title: title.text, savedTitle: after, parts: Object.values(beforeZip.files).filter(part => !part.dir).length, changed };
  await writeFile(join(folder, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
  console.log('Word 大样件结果：', folder);
});
