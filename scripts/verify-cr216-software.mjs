// CR-216 正式软件隔离预览验证：数据库设计模型（一表一模型、中文名（表名）、设计页模型库、Feature 关联）。
// 运行：npm run build && node scripts/verify-cr216-software.mjs
import assert from 'node:assert/strict';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(edgePath, '需要 Edge 或 Chrome 可执行文件');
const outDir = resolve('docs/Test/screenshots/cr216-software');
mkdirSync(outDir, { recursive: true });
const server = await preview({ preview: { port: 4173, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const failures = [];
page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });
const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
  assert.ok(condition, `${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = ms => page.waitForTimeout(ms);
const shot = async name => { await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: false }); };
const openProjectRequirements = async () => {
  await page.evaluate(() => { [...document.querySelectorAll('.nav-item')].find(button => (button.textContent || '').includes('项目管理'))?.click(); });
  await wait(600);
  await page.evaluate(() => { const card = [...document.querySelectorAll('.proj-card')].find(item => (item.textContent || '').includes('PRJ-1042')) || document.querySelector('.proj-card'); card?.click(); });
  await wait(2200);
  await page.evaluate(() => { [...document.querySelectorAll('.pw-tab')].find(button => /需求/.test(button.textContent || ''))?.click(); });
  await wait(2400);
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('导图'))?.click(); });
  await wait(1500);
};

try {
  await page.goto('http://127.0.0.1:4173/?preview=design', { waitUntil: 'load' });
  await wait(3200);
  await openProjectRequirements();
  await page.waitForFunction(() => document.querySelectorAll('.req-map-node.model.relation').length === 3, { timeout: 12000 });
  await wait(300);

  const nodes = await page.evaluate(() => [...document.querySelectorAll('.req-map-node.model.relation')].map(el => ({ id: el.dataset.nodeId, title: el.querySelector('b')?.textContent?.trim() || '' })));
  check('CR216-S1 每张表一个模型灯笼节点，标题为「中文名（表名）」', nodes.length === 3 && nodes.some(n => n.id === 'MODEL-LINK:FEAT-011:DB-001' && n.title === '预约主记录（booking）') && nodes.some(n => n.id === 'MODEL-LINK:FEAT-012:DB-001' && n.title === '预约主记录（booking）') && nodes.some(n => n.id === 'MODEL-LINK:FEAT-012:DB-002' && n.title === '活动时段（slot）') && !nodes.some(n => n.title === '预约与容量模型'), nodes);
  check('CR216-S2 模型不作为项目级树节点，未关联数量来自数据库关联表', await page.evaluate(() => !document.querySelector('.req-map-node[data-node-id="DB-001"]') && /未关联模型\s*3/.test(document.querySelector('.req-map-unlinked-toggle')?.innerText || '')), null);
  await shot('cr216-01-map');

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"] .req-map-node-hit')?.click());
  await page.waitForFunction(() => (document.querySelector('.req-map-detail')?.innerText || '').includes('预约主记录（booking）'), { timeout: 8000 });
  await page.waitForSelector('.req-map-detail .req-model-table-scroll table', { timeout: 8000 });
  await wait(200);
  const detail = await page.evaluate(() => {
    const d = document.querySelector('.req-map-detail');
    const rows = [...(d?.querySelectorAll('.req-model-table-scroll tbody tr') || [])].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim() || ''));
    return { title: d?.querySelector('h3')?.textContent?.trim(), rows, text: d?.innerText || '', headers: [...(d?.querySelectorAll('.req-model-table-scroll th') || [])].map(th => th.textContent?.trim()), buttons: [...(d?.querySelectorAll('footer button') || [])].map(b => b.textContent?.trim()) };
  });
  check('CR216-S3 模型详情展示数据库记录的字段结构，不再显示源文件/源文档', detail.title === '预约主记录（booking）' && detail.headers.join(',') === '序号,字段名,中文名,类型,是否必填,备注' && detail.rows.length === 6 && detail.rows.some(row => row[1] === 'idempotency_key' && row[2] === '幂等键' && row[3] === 'TEXT' && row[4] === '是') && detail.text.includes('设计模型库') && detail.text.includes('数据表') && !detail.text.includes('docs/DB') && !detail.text.includes('模型文档正文') && !detail.buttons.some(t => /编辑/.test(t || '')), detail);
  await shot('cr216-02-detail');

  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await page.waitForSelector('.req-map-unlinked', { timeout: 5000 });
  await wait(220);
  const unlinked = await page.evaluate(() => [...document.querySelectorAll('.req-map-unlinked-item')].map(el => ({ id: el.dataset.modelId, text: el.innerText.replace(/\s+/g, ' ').trim() })));
  check('CR216-S4 未关联模型为独立表模型，网格卡片显示中文名（表名）', unlinked.length === 3 && unlinked.some(item => item.id === 'DB-003' && item.text.includes('用户与角色权限（user_role）')) && unlinked.some(item => item.id === 'DB-004' && item.text.includes('通知消息（notify_message）')), unlinked);
  await page.evaluate(() => document.querySelector('.req-map-unlinked-item[data-model-id="DB-004"]')?.click());
  await wait(260);
  const unlinkedDetail = await page.evaluate(() => document.querySelector('.req-map-detail')?.innerText || '');
  check('CR216-S5 未登记字段结构的模型如实提示，不合成字段', unlinkedDetail.includes('通知消息（notify_message）') && unlinkedDetail.includes('设计模型库未登记该表的字段结构') && unlinkedDetail.includes('项目级未关联模型'), unlinkedDetail.slice(0, 180));
  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(200);

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-002"] .req-map-node-hit')?.click());
  await page.waitForFunction(() => (document.querySelector('.req-map-detail')?.innerText || '').includes('活动时段（slot）'), { timeout: 8000 });
  await page.evaluate(() => [...document.querySelectorAll('.req-map-detail footer button')].find(b => /在设计页查看模型/.test(b.textContent || ''))?.click());
  await wait(1000);
  const design = await page.evaluate(() => {
    const main = document.querySelector('.design-main');
    return { visible: Boolean(main && main.offsetParent !== null), h2: main?.querySelector('h2')?.textContent?.trim() || '', rows: [...(main?.querySelectorAll('.req-model-library tbody tr') || [])].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim() || '')), list: [...document.querySelectorAll('.design-file-list .design-browser-row')].map(b => b.textContent?.trim()), text: main?.innerText || '' };
  });
  check('CR216-S6 设计页「模型」读取数据库模型库并定位所选模型（slot）', design.visible && design.h2 === '活动时段（slot）' && design.rows.length === 5 && design.rows[0].join(',') === '1,id,主键,UUID,是,主键' && design.list.length === 5 && design.text.includes('一个模型对应一张数据表') && !design.text.includes('docs/DB/DB-002'), design);
  await shot('cr216-03-design-model');

  await page.evaluate(() => document.querySelector('.design-file-list .design-browser-row[data-model-id="DB-001"]')?.click());
  await wait(260);
  check('CR216-S7 设计页模型库可切换其他表模型（booking）', await page.evaluate(() => document.querySelector('.design-main h2')?.textContent?.trim() === '预约主记录（booking）' && document.querySelectorAll('.req-model-library tbody tr').length === 6), null);

  // 返回需求页 → 全文预览
  await page.evaluate(() => { [...document.querySelectorAll('.pw-tab')].find(button => /需求/.test(button.textContent || ''))?.click(); });
  await wait(1000);
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('全文预览'))?.click(); });
  await wait(1300);
  const previewModels = await page.evaluate(() => ({ count: document.querySelectorAll('.req-model-item').length, text: [...document.querySelectorAll('.req-model-item')].map(item => item.innerText).join('\n'), full: document.querySelector('.req-reader')?.innerText || '' }));
  check('CR216-S8 全文预览模型段落展示数据库设计模型（中文名（表名）、表、字段数、关联特性）', previewModels.count === 5 && previewModels.text.includes('预约主记录（booking）') && previewModels.text.includes('设计模型库') && previewModels.text.includes('表 booking') && previewModels.text.includes('6 个字段') && previewModels.text.includes('关联特性 FEAT-011、FEAT-012') && !previewModels.full.includes('项目源文件：docs/DB'), { count: previewModels.count, sample: previewModels.text.slice(0, 260) });
  await shot('cr216-04-preview');

  check('CR216 正式软件隔离预览运行无 pageerror / console.error', failures.length === 0, failures);
  const report = { suite: 'CR216-software', executedAt: new Date().toISOString(), results };
  writeFileSync(resolve('docs/Test/cr216-software-results.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`SUMMARY ${results.filter(item => item.ok).length}/${results.length} passed`);
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
