// CR-216 可操作设计验证：数据库设计模型（一表一模型、中文名（表名）、设计页模型库、数据库 Feature 关联）。
// 仅打开 docs/UI/workbench-v4 隔离原型，不读取正式软件或真实数据库。
import assert from 'node:assert/strict';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(edgePath, '需要 Edge 或 Chrome 可执行文件');
const outDir = resolve('docs/Test/screenshots/cr216-design');
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve('docs/UI/workbench-v4/index.html')).href;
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

try {
  await page.goto(entry, { waitUntil: 'load' });
  await wait(700);
  await page.evaluate(() => {
    const project = UI.D.projects.find(item => item.id === 'PRJ-1042');
    UI.openWindow('project', project.id, project.name);
    UI.store.projectTab = 'requirements';
    UI.render();
  });
  await wait(300);
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('导图'))?.click(); });
  await wait(600);

  const lanterns = await page.evaluate(() => [...document.querySelectorAll('.req-map-node.model.relation')].map(el => ({ id: el.dataset.nodeId, title: el.querySelector('b')?.textContent?.trim() || '' })));
  check('CR216-01 原型：每个 Feature 下每张表一个灯笼节点，标题为中文名（表名）', lanterns.length === 3 && lanterns.some(item => item.id === 'MODEL-LINK:FEAT-011:DB-001' && item.title === '预约主记录（booking）') && lanterns.some(item => item.id === 'MODEL-LINK:FEAT-012:DB-002' && item.title === '活动时段（slot）'), lanterns);
  check('CR216-01 原型：模型不作为项目级树节点', await page.evaluate(() => !document.querySelector('.req-map-node[data-node-id="DB-001"]') && !document.querySelector('.req-map-node[data-node-id="DB-002"]')), null);
  await shot('cr216-01-map-lanterns');

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"] .req-map-node-hit')?.click());
  await wait(280);
  const detail = await page.evaluate(() => {
    const d = document.querySelector('.req-map-detail');
    const rows = [...(d?.querySelectorAll('.req-model-table tbody tr') || [])].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim() || ''));
    return { title: d?.querySelector('h3')?.textContent?.trim() || '', headers: [...(d?.querySelectorAll('.req-model-table th') || [])].map(th => th.textContent?.trim()), rows, text: d?.innerText || '', buttons: [...(d?.querySelectorAll('footer button') || [])].map(b => b.textContent?.trim()) };
  });
  check('CR216-02 原型：模型详情展示数据库模型字段结构与名称，不再出现 docs/DB 路径', detail.title === '预约主记录（booking）' && detail.headers.join(',') === '序号,字段名,中文名,类型,是否必填,备注' && detail.rows.length === 6 && detail.rows.some(row => row[1] === 'idempotency_key' && row[3] === 'TEXT' && row[4] === '是') && detail.text.includes('数据表') && detail.text.includes('设计模型库') && !detail.text.includes('docs/DB') && !detail.text.includes('模型文档正文'), detail);
  await shot('cr216-02-model-detail');

  await page.evaluate(() => [...document.querySelectorAll('.req-map-detail footer button')].find(b => /在设计页查看模型/.test(b.textContent || ''))?.click());
  await wait(500);
  const design = await page.evaluate(() => {
    const main = document.querySelector('.design-main');
    return {
      tab: UI.store.designTab,
      projectTab: UI.store.projectTab,
      h2: main?.querySelector('h2')?.textContent?.trim() || '',
      rows: [...(main?.querySelectorAll('.req-model-library tbody tr') || [])].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim() || '')),
      list: [...document.querySelectorAll('.design-file-list .design-browser-row')].map(b => b.textContent?.trim()),
      text: main?.innerText || '',
    };
  });
  check('CR216-03 原型：从模型详情进入设计「模型」模型库并定位该模型', design.tab === 'db' && design.projectTab === 'design' && design.h2 === '预约主记录（booking）' && design.rows.length === 6 && design.rows[0].join(',') === '1,id,主键,UUID,是,主键' && design.list.length === 5 && design.list.every(item => /（.+）$/.test(item)) && design.text.includes('一个模型对应一张数据表') && !design.text.includes('docs/DB/DB-001'), design);
  await shot('cr216-03-design-model-library');

  await page.evaluate(() => document.querySelector('.design-file-list .design-browser-row[data-model-id="DB-002"]')?.click());
  await wait(280);
  const slot = await page.evaluate(() => {
    const main = document.querySelector('.design-main');
    return { h2: main?.querySelector('h2')?.textContent?.trim() || '', rows: [...(main?.querySelectorAll('.req-model-library tbody tr') || [])].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim() || '')) };
  });
  check('CR216-03 原型：模型库可切换查看另一张表模型（活动时段 slot）', slot.h2 === '活动时段（slot）' && slot.rows.length === 5 && slot.rows.some(row => row[1] === 'reserved_count'), slot);

  await page.evaluate(() => {
    const project = UI.D.projects.find(item => item.id === 'PRJ-1042');
    UI.openWindow('project', project.id, project.name);
    UI.store.projectTab = 'requirements';
    UI.render();
  });
  await wait(300);
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('全文预览'))?.click(); });
  await wait(500);
  const preview = await page.evaluate(() => ({ text: document.querySelector('.req-reader')?.innerText || '', count: document.querySelectorAll('.req-model-item').length }));
  check('CR216-04 原型：全文预览模型段落展示数据库设计模型名称与字段数，不再展示项目源文件', preview.count === 5 && preview.text.includes('预约主记录（booking）') && preview.text.includes('设计模型库') && preview.text.includes('6 个字段') && !preview.text.includes('项目源文件：'), { count: preview.count, sample: preview.text.slice(-500) });
  await shot('cr216-04-preview-models');
  check('CR216 原型运行无 pageerror / console.error', failures.length === 0, failures);
  console.log(`SUMMARY ${results.filter(item => item.ok).length}/${results.length} passed`);
} finally {
  await browser.close();
}
