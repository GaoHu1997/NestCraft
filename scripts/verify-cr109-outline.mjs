// FEAT-009 / STORY-114: test the production outline parser, not a parallel implementation.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const source = await fs.readFile('src/modules/knowledge/previewOutline.ts', 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ES2022 } }).outputText;
const { readPdfOutline, flattenOutline, outlineViewportPoint } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const results = [];
const check = async (name, fn) => {
  try { await fn(); results.push({ name, result: 'pass' }); }
  catch (error) { results.push({ name, result: 'fail', error: String(error) }); }
};
const item = (title, dest, extra = {}) => ({ title, dest, items: [], ...extra });
const xyz = (page, top) => [page, { name: 'XYZ' }, 36, top, 2];
const documentOf = (items, extra = {}) => ({ numPages: 12, getOutline: async () => items, getDestination: async () => null, getPageIndex: async () => 1, ...extra });

await check('real DOCX: seven original headings, two distinct positions on page one', async () => {
  const pdf = await getDocument({ data: new Uint8Array(await fs.readFile('docs/tmp/cr109/backend-artifacts/docx.pdf')) }).promise;
  try {
    const entries = flattenOutline(await readPdfOutline(pdf));
    assert.equal(entries.length, 7); assert.equal(entries[0].title, '一、产品定位'); assert.equal(entries[1].title, '二、核心能力');
    assert.equal(entries[0].destination.page, 1); assert.equal(entries[1].destination.page, 1);
    assert.notEqual(entries[0].destination.top, entries[1].destination.top);
    assert.equal(entries[6].title, '七、术语表'); assert.equal(entries[6].destination.page, 2);
    const page = await pdf.getPage(1), viewport = page.getViewport({ scale: 1.25 });
    const a = outlineViewportPoint(entries[0].destination, page.view, viewport), b = outlineViewportPoint(entries[1].destination, page.view, viewport);
    assert(b.top > a.top); results.push({ name: 'DOCX destinations', result: 'evidence', first: a, second: b });
  } finally { await pdf.destroy(); }
});
await check('real PPTX: nine slide titles and destinations', async () => {
  const pdf = await getDocument({ data: new Uint8Array(await fs.readFile('docs/tmp/cr109/backend-artifacts/pptx.pdf')) }).promise;
  try { const entries = flattenOutline(await readPdfOutline(pdf)); assert.equal(entries.length, 9); assert.equal(entries[0].title, '栖造 NestCraft'); assert.deepEqual(entries.map(e => e.destination.page), [1,2,3,4,5,6,7,8,9]); }
  finally { await pdf.destroy(); }
});
await check('real PDF without bookmarks returns an explicit empty list', async () => {
  const pdf = await getDocument({ data: new Uint8Array(await fs.readFile('docs/tmp/cr109/backend-artifacts/source.pdf')) }).promise;
  try { assert.deepEqual(await readPdfOutline(pdf), []); } finally { await pdf.destroy(); }
});
await check('named destinations, shared page references, original hierarchy and order', async () => {
  let lookups = 0;
  const ref = { num: 22, gen: 0 };
  const entries = await readPdfOutline(documentOf([item('parent', 'named', { items: [item('child', xyz(ref, 400))] }), item('sibling', xyz(ref, 100))], {
    getDestination: async name => name === 'named' ? xyz(ref, 650) : null,
    getPageIndex: async () => { lookups++; return 3; },
  }));
  assert.equal(lookups, 1); assert.equal(entries[0].destination.page, 4);
  assert.deepEqual(flattenOutline(entries).map(e => e.title), ['parent', 'child', 'sibling']);
  assert.equal(entries[0].children[0].id, '0.0');
});
await check('external and invalid targets are never executable; valid children survive', async () => {
  const entries = await readPdfOutline(documentOf([
    item('external', xyz(0, 400), { url: 'https://example.invalid' }),
    item('unsafe', xyz(0, 400), { unsafeUrl: 'javascript:alert(1)' }),
    item('action', xyz(0, 400), { action: 'NextPage' }),
    item('out of range', xyz(12, 400)), item('negative', xyz(-1, 400)),
    item('unknown named', 'missing'), item('invalid page', xyz({ num: -2, gen: 0 }, 400)),
    item('group', null, { items: [item('valid child', xyz(1, 300))] }),
    item('<script>literal title</script>', xyz(0, 200)),
  ]));
  assert.deepEqual(entries.map(e => e.title), ['valid child', '<script>literal title</script>']);
});
await check('only finite local coordinates survive; supported destination kinds', async () => {
  const entries = await readPdfOutline(documentOf([
    item('XYZ', xyz(0, 600)), item('FitH', [0,{name:'FitH'},550]), item('FitBH',[0,{name:'FitBH'},500]),
    item('FitV',[0,{name:'FitV'},20]), item('FitBV',[0,{name:'FitBV'},25]),
    item('FitR',[0,{name:'FitR'},30,50,500,700]), item('Fit',[0,{name:'Fit'}]),
    item('bad coordinates',[0,{name:'XYZ'},Infinity,NaN]),
  ]));
  assert.equal(entries[1].destination.top, 550); assert.equal(entries[2].destination.top, 500);
  assert.equal(entries[3].destination.left, 20); assert.equal(entries[4].destination.left, 25);
  assert.deepEqual(entries[5].destination, { page: 1, left: 30, top: 700 });
  assert.deepEqual(entries[6].destination, { page: 1 });
  assert.equal(entries[7].destination.left, undefined); assert.equal(entries[7].destination.top, undefined);
});
await check('viewport conversion honors rotation/crop/scale and clamps coordinates', () => {
  const view = [20,30,620,830];
  const viewport = { width: 1600, height: 1200, convertToViewportPoint: (x,y) => [(y-30)*2,(x-20)*2] };
  assert.deepEqual(outlineViewportPoint({page:1,left:70,top:130},view,viewport),{left:200,top:100});
  assert.deepEqual(outlineViewportPoint({page:1,top:130},view,viewport),{left:200,top:0});
  assert.deepEqual(outlineViewportPoint({page:1,left:100000,top:-1},view,viewport),{left:0,top:1200});
  assert.deepEqual(outlineViewportPoint({page:1},view,viewport),{left:0,top:0});
});
await check('stale/cancelled parse stops and cannot publish old entries', async () => {
  let current = true;
  const entries = await readPdfOutline(documentOf([item('old', 'named')], { getDestination: async () => { current = false; return xyz(0, 500); } }), () => current);
  assert.deepEqual(entries, []);
});
await check('outline read failure propagates independently for the UI error state', async () => {
  await assert.rejects(() => readPdfOutline(documentOf([], {getOutline:async () => { throw Error('damaged outline'); }})), /damaged outline/);
});
await check('node/depth budgets reject instead of presenting a partial full outline', async () => {
  await assert.rejects(() => readPdfOutline(documentOf(Array.from({length:2001},(_,i)=>item(String(i),xyz(0,400))))), /OUTLINE_LIMIT/);
  let nested = item('leaf',xyz(0,400)); for(let i=0;i<34;i++) nested=item('level',xyz(0,400),{items:[nested]});
  await assert.rejects(() => readPdfOutline(documentOf([nested])), /OUTLINE_LIMIT/);
});
const failed = results.filter(r => r.result === 'fail');
await fs.writeFile('docs/Test/cr109-outline-parser-tests.json', JSON.stringify({date:'2026-11-27',feature:'FEAT-009',results}, null, 2)+'\n');
for(const row of results.filter(r => r.result !== 'evidence')) console.log(`${row.result}: ${row.name}${row.error ? ' '+row.error : ''}`);
if(failed.length) process.exitCode = 1;
