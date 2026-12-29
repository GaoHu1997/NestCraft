// CR-189 可操作设计验证：模型灯笼纵向悬挂 + 未关联模型按钮折叠与网格（仅打开 docs/UI 隔离原型）。
// 运行：node scripts/verify-cr189-design.mjs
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
const outDir = resolve('docs/Test/screenshots/cr189-design');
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

  /* 灯笼悬挂几何 */
  const geometry = await page.evaluate(() => {
    const box = id => { const el = document.querySelector(`.req-map-node[data-node-id="${CSS.escape(id)}"]`); if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height), centerX: Math.round(r.left + r.width / 2), cls: el.className }; };
    const all = [...document.querySelectorAll('.req-map-node')].map(el => ({ id: el.dataset.nodeId, rect: el.getBoundingClientRect() }));
    const lanterns = all.filter(item => item.id.startsWith('MODEL-LINK:'));
    const overlaps = [];
    for (const lantern of lanterns) {
      for (const other of all) {
        if (other.id === lantern.id) continue;
        const a = lantern.rect, b = other.rect;
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlaps.push([lantern.id, other.id]);
      }
    }
    const pathData = [...document.querySelectorAll('.req-map-edges path.lantern')].map(p => p.getAttribute('d') || '');
    return {
      feature11: box('FEAT-011'), feature12: box('FEAT-012'), story0101: box('STORY-0101'),
      link11: box('MODEL-LINK:FEAT-011:DB-001'),
      link12a: box('MODEL-LINK:FEAT-012:DB-001'), link12b: box('MODEL-LINK:FEAT-012:DB-002'),
      lanternEdges: document.querySelectorAll('.req-map-edges path.lantern').length,
      dashedEdges: document.querySelectorAll('.req-map-edges path.dashed').length,
      pathData,
      overlaps,
      lanternClassCount: [...document.querySelectorAll('.req-map-node.lantern')].length,
      topLevelModels: ['DB-001', 'DB-002', 'DB-003'].filter(id => Boolean(document.querySelector(`.req-map-node[data-node-id="${id}"]`))),
    };
  });
  const vertical = /^M\s*([\d.]+)\s*([\d.]+)\s*L\s*([\d.]+)\s*([\d.]+)$/;
  check('SC-189-01 FEAT-011 模型灯笼位于 Feature 正下方并水平居中', Boolean(geometry.link11 && geometry.feature11 && geometry.link11.top >= geometry.feature11.bottom + 18 && geometry.link11.top <= geometry.feature11.bottom + 28 && Math.abs(geometry.link11.centerX - geometry.feature11.centerX) <= 1 && geometry.link11.width <= geometry.feature11.width && geometry.link11.height <= 36), { feature: geometry.feature11, link: geometry.link11 });
  check('SC-189-01 模型灯笼不进入 Story 列、不与 Story 同行', Boolean(geometry.story0101 && geometry.link11 && geometry.link11.right <= geometry.feature11.right + 1 && geometry.link11.right < geometry.story0101.left && geometry.link11.top > geometry.story0101.bottom), { link: geometry.link11, story: geometry.story0101 });
  check('SC-189-01 FEAT-012 两个模型按文档顺序纵向堆叠、宽度与轴线一致', Boolean(geometry.link12a && geometry.link12b && geometry.link12a.top >= geometry.feature12.bottom + 18 && geometry.link12b.top >= geometry.link12a.bottom + 8 && Math.abs(geometry.link12b.top - geometry.link12a.bottom - 12) <= 1 && Math.abs(geometry.link12a.left - geometry.link12b.left) <= 1 && Math.abs(geometry.link12a.width - geometry.link12b.width) <= 1), { a: geometry.link12a, b: geometry.link12b });
  check('SC-189-01 灯笼节点使用紧凑灯笼样式且不与任何节点重叠', geometry.lanternClassCount === 3 && geometry.overlaps.length === 0 && geometry.link11.height === 34, { classCount: geometry.lanternClassCount, overlaps: geometry.overlaps, height: geometry.link11.height });
  check('SC-189-01 三条模型关联为竖向虚线（Feature 底边中心到灯笼顶边中心）', geometry.lanternEdges === 3 && geometry.dashedEdges === 3 && geometry.pathData.every(d => { const m = vertical.exec(d.trim()); return Boolean(m && m[1] === m[3]); }), { lanternEdges: geometry.lanternEdges, dashedEdges: geometry.dashedEdges, pathData: geometry.pathData });
  check('SC-189-01 模型不成为项目级树节点', geometry.topLevelModels.length === 0, geometry.topLevelModels);
  await shot('cr189-01-map-lanterns');

  /* 未关联模型：默认隐藏 + 上方按钮展开底部网格 */
  const unlinkedInitial = await page.evaluate(() => ({
    panel: Boolean(document.querySelector('.req-map-unlinked')),
    items: document.querySelectorAll('.req-map-unlinked-item').length,
    toggle: document.querySelector('.req-map-unlinked-toggle')?.innerText.replace(/\s+/g, ' ').trim() || '',
    expanded: document.querySelector('.req-map-unlinked-toggle')?.getAttribute('aria-expanded') || null,
  }));
  check('SC-189-02 未关联模型默认不直接显示，上方有「未关联模型」按钮与数量', unlinkedInitial.panel === false && unlinkedInitial.items === 0 && /未关联模型\s*3/.test(unlinkedInitial.toggle) && unlinkedInitial.expanded === 'false', unlinkedInitial);

  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(260);
  const unlinkedOpen = await page.evaluate(() => {
    const grid = document.querySelector('.req-map-unlinked-grid');
    const items = [...document.querySelectorAll('.req-map-unlinked-item')].map(el => { const r = el.getBoundingClientRect(); return { id: el.dataset.id, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), text: el.innerText.replace(/\s+/g, ' ').trim() }; });
    return {
      panel: Boolean(document.querySelector('.req-map-unlinked')),
      expanded: document.querySelector('.req-map-unlinked-toggle')?.getAttribute('aria-expanded') || null,
      gridDisplay: grid ? getComputedStyle(grid).display : null,
      items,
    };
  });
  const sameRow = unlinkedOpen.items.slice(0, 3);
  check('SC-189-02 点击按钮展开底部未关联模型面板，按钮状态更新', unlinkedOpen.panel && unlinkedOpen.expanded === 'true' && unlinkedOpen.gridDisplay === 'grid' && unlinkedOpen.items.length === 3, { panel: unlinkedOpen.panel, expanded: unlinkedOpen.expanded, gridDisplay: unlinkedOpen.gridDisplay, count: unlinkedOpen.items.length });
  check('SC-189-02 底部模型以等宽等高卡片网格整齐排列在同一行', sameRow.length === 3 && sameRow.every(item => item.width === sameRow[0].width && item.height === sameRow[0].height && item.top === sameRow[0].top && item.height >= 36 && item.height <= 40) && sameRow[0].left < sameRow[1].left && sameRow[1].left < sameRow[2].left && sameRow.every(item => item.text.includes('DB-00')), sameRow);
  await shot('cr189-02-unlinked-expanded');

  await page.evaluate(() => document.querySelector('.req-map-unlinked-item[data-id="DB-003"]')?.click());
  await wait(260);
  const unlinkedDetail = await page.evaluate(() => {
    const detail = document.querySelector('.req-map-detail');
    return { open: Boolean(detail), title: detail?.querySelector('h3')?.textContent?.trim() || '', text: detail?.innerText || '', selectedPanel: document.querySelectorAll('.req-map-unlinked-item.on').length };
  });
  check('SC-189-02 点击网格卡片打开只读模型详情并标记选中', unlinkedDetail.open && unlinkedDetail.title === '用户与角色权限（user_role）' && unlinkedDetail.text.includes('项目级未关联模型') && unlinkedDetail.text.includes('在设计页查看模型') && unlinkedDetail.selectedPanel === 1, unlinkedDetail && { open: unlinkedDetail.open, title: unlinkedDetail.title, selectedPanel: unlinkedDetail.selectedPanel });
  await shot('cr189-03-unlinked-detail');

  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(240);
  const unlinkedClosed = await page.evaluate(() => ({
    panel: Boolean(document.querySelector('.req-map-unlinked')),
    detail: Boolean(document.querySelector('.req-map-detail')),
    expanded: document.querySelector('.req-map-unlinked-toggle')?.getAttribute('aria-expanded') || null,
    nodesOn: document.querySelectorAll('.req-map-node.on').length,
  }));
  check('SC-189-02 再次点击按钮收起面板，并清除未关联模型选中与详情', unlinkedClosed.panel === false && unlinkedClosed.detail === false && unlinkedClosed.expanded === 'false' && unlinkedClosed.nodesOn === 0, unlinkedClosed);

  /* 折叠 Feature 时灯笼隐藏、展开恢复，隐藏选中清理 */
  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(200);
  await page.evaluate(() => document.querySelector('.req-map-unlinked-item[data-id="DB-003"]')?.click());
  await wait(150);
  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(180);
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-002"] .req-map-node-hit')?.click());
  await wait(200);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-012"]')?.click());
  await wait(420);
  const folded = await page.evaluate(() => ({
    feature12Story: Boolean(document.querySelector('.req-map-node[data-node-id="STORY-0201"]')),
    lantern12a: Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-001"]')),
    lantern12b: Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-002"]')),
    lantern11: Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]')),
    detail: Boolean(document.querySelector('.req-map-detail')),
    feature12Visible: (() => { const c = document.querySelector('.req-map-scroll')?.getBoundingClientRect(); const f = document.querySelector('.req-map-node[data-node-id="FEAT-012"]')?.getBoundingClientRect(); return Boolean(c && f && f.left >= c.left - 1 && f.right <= c.right + 1 && f.top >= c.top - 1 && f.bottom <= c.bottom + 1); })(),
  }));
  check('SC-189-01 折叠 Feature 时其灯笼一并隐藏、隐藏选中详情关闭、其它 Feature 灯笼保留', !folded.feature12Story && !folded.lantern12a && !folded.lantern12b && folded.lantern11 && !folded.detail && folded.feature12Visible, folded);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-012"]')?.click());
  await wait(380);
  const unfolded = await page.evaluate(() => ({
    lantern12a: Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-001"]')),
    lantern12b: Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-012:DB-002"]')),
    story0201: Boolean(document.querySelector('.req-map-node[data-node-id="STORY-0201"]')),
  }));
  check('SC-189-01 展开 Feature 后灯笼与 Story 恢复', unfolded.lantern12a && unfolded.lantern12b && unfolded.story0201, unfolded);

  /* 灯笼模型详情仍正常 */
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"] .req-map-node-hit')?.click());
  await wait(260);
  const lanternDetail = await page.evaluate(() => {
    const d = document.querySelector('.req-map-detail');
    return { open: Boolean(d), title: d?.querySelector('h3')?.textContent?.trim() || '', tables: d?.querySelectorAll('.req-model-table table').length || 0, text: d?.innerText || '' };
  });
  check('SC-189-01 悬挂灯笼点击后仍打开同一模型源详情', lanternDetail.open && lanternDetail.title === '预约主记录（booking）' && lanternDetail.tables === 1 && lanternDetail.text.includes('数据表') && lanternDetail.text.includes('设计模型库') && lanternDetail.text.includes('FEAT-011'), lanternDetail && { open: lanternDetail.open, title: lanternDetail.title, tables: lanternDetail.tables });
  await page.evaluate(() => document.querySelector('.req-map-detail .icon-btn')?.click());
  await wait(180);

  check('设计原型运行无 pageerror / console.error', failures.length === 0, failures);
  console.log(`SUMMARY ${results.filter(item => item.ok).length}/${results.length} passed`);
  console.log(`EVIDENCE ${outDir}`);
} finally {
  await browser.close();
}
