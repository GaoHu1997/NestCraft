// CR-189 正式软件验证：模型灯笼竖向悬挂 + 未关联模型按钮折叠与网格（含 CR-187/188 回归）。
// 运行：node scripts/verify-cr189-software.mjs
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

const outDir = resolve('docs/Test/screenshots/cr189-software');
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

async function clickNode(id) {
  const clicked = await page.evaluate(nodeId => {
    const hit = document.querySelector(`.req-map-node[data-node-id="${CSS.escape(nodeId)}"] .req-map-node-hit`);
    hit?.click();
    return Boolean(hit);
  }, id);
  assert.ok(clicked, `节点 ${id} 应存在并可点击`);
  await wait(180);
}

async function waitDetailText(text, timeout = 8000) {
  await page.waitForFunction(expected => {
    const detail = document.querySelector('.req-map-detail');
    return Boolean(detail && (detail.innerText || '').includes(expected));
  }, text, { timeout });
  await wait(120);
}

async function detailState() {
  return page.evaluate(() => {
    const detail = document.querySelector('.req-map-detail');
    if (!detail) return null;
    const scroll = detail.querySelector('.req-map-detail-scroll');
    const body = detail.querySelector('.req-map-doc-body');
    const meta = detail.querySelector('.req-map-detail-meta');
    return {
      text: detail.innerText,
      ariaLabel: detail.getAttribute('aria-label'),
      title: detail.querySelector('h3')?.textContent?.trim() || '',
      bodyText: body?.innerText?.trim() || '',
      bodyHtml: body ? body.innerHTML.slice(0, 160) : '',
      bodyBeforeMeta: Boolean(body && meta && (body.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING)),
      acs: [...detail.querySelectorAll('.req-map-detail-acs .req-ac')].map(item => item.innerText.replace(/\s+/g, ' ').trim()),
      tables: detail.querySelectorAll('.req-model-table-scroll table').length,
      tableRows: detail.querySelectorAll('.req-model-table-scroll tbody tr').length,
      fieldNames: [...detail.querySelectorAll('.req-model-table-scroll tbody tr')].map(row => row.querySelectorAll('td')[1]?.textContent?.trim() || ''),
      editButton: [...detail.querySelectorAll('footer button')].some(button => /编辑/.test(button.textContent || '')),
      editing: Boolean(detail.querySelector('.req-map-editor, .project-form-grid')),
      scrollable: Boolean(scroll && (scroll.scrollHeight > scroll.clientHeight || scroll.scrollWidth > scroll.clientWidth)),
    };
  });
}

try {
  await page.goto('http://127.0.0.1:4173/?preview=design', { waitUntil: 'load' });
  await wait(3500);
  await page.evaluate(() => { [...document.querySelectorAll('.nav-item')].find(button => (button.textContent || '').includes('项目管理'))?.click(); });
  await wait(700);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.proj-card')].find(item => (item.textContent || '').includes('PRJ-1042')) || document.querySelector('.proj-card');
    card?.click();
  });
  await wait(2200);
  await page.evaluate(() => { [...document.querySelectorAll('.pw-tab')].find(button => /需求/.test(button.textContent || ''))?.click(); });
  await wait(2600);
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('导图'))?.click(); });
  await wait(1500);
  await page.waitForFunction(() => Boolean(
    document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]')
    && document.querySelector('.req-map-unlinked-toggle')
  ), { timeout: 12000 });
  await wait(400);

  /* SC-188-02 导图不需要目录 + 画布全宽 */
  const layout = await page.evaluate(() => {
    const workspace = document.querySelector('.req-workspace');
    const ws = workspace.getBoundingClientRect();
    const rail = document.querySelector('.req-rail').getBoundingClientRect();
    const canvas = document.querySelector('.req-map-scroll').getBoundingClientRect();
    return {
      mode: workspace.dataset.mode,
      treePanes: document.querySelectorAll('.req-tree-pane, .req-map-outline-pane').length,
      outlineNodes: document.querySelectorAll('.req-map-outline, [aria-label="思维导图目录"]').length,
      hasOutlineText: /导图目录/.test(workspace.innerText),
      workspaceLeft: ws.left, workspaceRight: ws.right, railRight: rail.right,
      canvasLeft: canvas.left, canvasRight: canvas.right, canvasWidth: canvas.width,
    };
  });
  check('SC-188-02 导图模式无需求树、无导图目录栏与目录文案', layout.mode === 'map' && layout.treePanes === 0 && layout.outlineNodes === 0 && !layout.hasOutlineText, layout);
  check('SC-188-02 导图画布从左侧轨道后占满工作区宽度', Math.abs(layout.canvasLeft - layout.railRight) <= 1 && Math.abs(layout.canvasRight - layout.workspaceRight) <= 1 && layout.canvasWidth > 800, layout);
  await shot('cr189-01-map-lanterns');

  /* SC-189-01/02：模型灯笼悬挂在 Feature 下方；未关联模型默认收起、顶部按钮展开 */
  const modelMap = await page.evaluate(() => {
    const node = id => document.querySelector(`.req-map-node[data-node-id="${CSS.escape(id)}"]`);
    const box = id => { const el = node(id); if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height), centerX: Math.round(r.left + r.width / 2) }; };
    const allNodes = [...document.querySelectorAll('.req-map-node')].map(el => ({ id: el.dataset.nodeId, rect: el.getBoundingClientRect() }));
    const lanterns = allNodes.filter(item => item.id.startsWith('MODEL-LINK:'));
    const overlaps = [];
    for (const lantern of lanterns) for (const other of allNodes) {
      if (other.id === lantern.id) continue;
      const a = lantern.rect, b = other.rect;
      if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlaps.push([lantern.id, other.id]);
    }
    const pathData = [...document.querySelectorAll('.req-map-edges path.lantern')].map(path => path.getAttribute('d') || '');
    const toggle = document.querySelector('.req-map-unlinked-toggle');
    return {
      nodeCount: document.querySelectorAll('.req-map-node').length,
      feature11: box('FEAT-011'), feature12: box('FEAT-012'),
      story0101: box('STORY-0101'), link11: box('MODEL-LINK:FEAT-011:DB-001'),
      story0201: box('STORY-0201'), link12a: box('MODEL-LINK:FEAT-012:DB-001'), link12b: box('MODEL-LINK:FEAT-012:DB-002'),
      topLevelModelNodes: ['DB-001', 'DB-002', 'DB-003'].filter(id => Boolean(node(id))),
      dashedEdges: [...document.querySelectorAll('.req-map-edges path.dashed')].length,
      lanternEdges: document.querySelectorAll('.req-map-edges path.lantern').length,
      pathData,
      overlaps,
      lanternClassCount: document.querySelectorAll('.req-map-node.lantern').length,
      relationNodeIds: [...document.querySelectorAll('.req-map-node.relation')].map(el => el.dataset.nodeId),
      unlinkedPanel: Boolean(document.querySelector('.req-map-unlinked')),
      unlinkedToggleText: toggle?.innerText.replace(/\s+/g, ' ').trim() || '',
      unlinkedToggleExpanded: toggle?.getAttribute('aria-expanded') || null,
      unlinkedGridItems: [...document.querySelectorAll('.req-map-unlinked-item')].map(button => button.dataset.modelId),
    };
  });
  const verticalLine = /^M\s*([\d.]+)\s*([\d.]+)\s*L\s*([\d.]+)\s*([\d.]+)$/;
  check('SC-189-01 FEAT-011 模型灯笼位于 Feature 正下方并水平居中', Boolean(modelMap.link11 && modelMap.feature11 && modelMap.link11.top >= modelMap.feature11.bottom + 18 && modelMap.link11.top <= modelMap.feature11.bottom + 28 && Math.abs(modelMap.link11.centerX - modelMap.feature11.centerX) <= 1 && modelMap.link11.width <= modelMap.feature11.width && modelMap.link11.height <= 36), { feature11: modelMap.feature11, link11: modelMap.link11 });
  check('SC-189-01 模型灯笼不进入 Story 列、不与 Story 同行', Boolean(modelMap.story0101 && modelMap.link11 && modelMap.link11.right <= modelMap.feature11.right + 1 && modelMap.link11.right < modelMap.story0101.left && modelMap.link11.top > modelMap.story0101.bottom), { link11: modelMap.link11, story0101: modelMap.story0101 });
  check('SC-189-01 FEAT-012 两个模型按文档顺序纵向堆叠、宽度与轴线一致', Boolean(modelMap.link12a && modelMap.link12b && modelMap.link12a.top >= modelMap.feature12.bottom + 18 && Math.abs(modelMap.link12b.top - modelMap.link12a.bottom - 12) <= 1 && Math.abs(modelMap.link12a.left - modelMap.link12b.left) <= 1 && Math.abs(modelMap.link12a.width - modelMap.link12b.width) <= 1 && Math.abs(modelMap.link12a.centerX - modelMap.link12b.centerX) <= 1), { link12a: modelMap.link12a, link12b: modelMap.link12b });
  check('SC-189-01 灯笼节点紧凑样式且不覆盖任何其它节点', modelMap.lanternClassCount === 3 && modelMap.overlaps.length === 0 && modelMap.link11.height === 34, { classCount: modelMap.lanternClassCount, overlaps: modelMap.overlaps, height: modelMap.link11.height });
  check('SC-189-01 三条模型关联为竖向虚线（Feature 底边中心到灯笼顶边中心）', modelMap.lanternEdges === 3 && modelMap.dashedEdges === 3 && modelMap.pathData.every(d => { const m = verticalLine.exec(d.trim()); return Boolean(m && m[1] === m[3]); }), { lanternEdges: modelMap.lanternEdges, dashedEdges: modelMap.dashedEdges, pathData: modelMap.pathData });
  check('SC-189-01 共享 DB-001 被两个 Feature 各挂一条灯笼，模型不成为项目级树节点', modelMap.relationNodeIds.length === 3 && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-011:DB-001') && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-012:DB-001') && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-012:DB-002') && modelMap.topLevelModelNodes.length === 0, modelMap.relationNodeIds);
  check('SC-189-02 未关联模型默认不直接显示，顶部「未关联模型」按钮带数量', modelMap.unlinkedPanel === false && modelMap.unlinkedGridItems.length === 0 && /未关联模型\s*3/.test(modelMap.unlinkedToggleText) && modelMap.unlinkedToggleExpanded === 'false', { panel: modelMap.unlinkedPanel, toggle: modelMap.unlinkedToggleText, expanded: modelMap.unlinkedToggleExpanded, items: modelMap.unlinkedGridItems });

  /* SC-187-01 需求节点详情：同源正文 / AC / 编辑切换 */
  await clickNode('FEAT-011');
  await waitDetailText('冻结接口、容量、幂等与错误分支');
  const featureDetail = await detailState();
  check('SC-187-01 Feature 详情显示同源正文，而非仅元数据', Boolean(featureDetail && featureDetail.title === '预约主流程' && featureDetail.bodyText.includes('冻结接口、容量、幂等与错误分支') && featureDetail.bodyBeforeMeta && !featureDetail.editing), featureDetail && { title: featureDetail.title, bodyText: featureDetail.bodyText.slice(0, 120), bodyBeforeMeta: featureDetail.bodyBeforeMeta });
  check('SC-187-01 默认只读详情提供「编辑」入口', Boolean(featureDetail?.editButton && !featureDetail?.editing), featureDetail && { editButton: featureDetail.editButton, editing: featureDetail.editing });
  await shot('cr189-02-feature-detail');

  await page.evaluate(() => { [...document.querySelectorAll('.req-map-detail footer button')].find(button => /编辑/.test(button.textContent || ''))?.click(); });
  await page.waitForSelector('.req-map-editor .project-form-grid', { timeout: 8000 });
  const editState = await page.evaluate(() => ({
    editor: Boolean(document.querySelector('.req-map-detail.req-map-editor')),
    grid: Boolean(document.querySelector('.req-map-editor .project-form-grid')),
    titleInput: document.querySelector('.req-map-editor .project-form-grid input.input')?.value || '',
    caption: document.querySelector('.req-map-detail-head .caption')?.textContent?.trim() || '',
  }));
  check('SC-187-01 点击「编辑」才进入既有编辑表单', editState.editor && editState.grid && editState.caption === '编辑', editState);
  await page.evaluate(() => { [...document.querySelectorAll('.req-map-editor footer button')].find(button => /取消/.test(button.textContent || ''))?.click(); });
  await wait(350);
  const afterCancel = await page.evaluate(() => ({
    detail: Boolean(document.querySelector('.req-map-detail:not(.req-map-editor)')),
    body: document.querySelector('.req-map-detail .req-map-doc-body')?.innerText || '',
  }));
  check('SC-187-01 取消编辑回到只读正文详情', afterCancel.detail && afterCancel.body.includes('冻结接口、容量、幂等与错误分支'), afterCancel && { detail: afterCancel.detail, body: afterCancel.body.slice(0, 80) });

  await clickNode('STORY-0101');
  await waitDetailText('冻结预约接口约定');
  await page.waitForFunction(() => document.querySelectorAll('.req-map-detail-acs .req-ac').length > 0, { timeout: 8000 });
  const storyDetail = await detailState();
  check('SC-187-01 Story 详情显示同源正文与完整验收条目', Boolean(storyDetail && storyDetail.bodyText.includes('重复幂等键只生成一个 bookingId') && storyDetail.acs.length === 1 && storyDetail.acs[0].includes('AC-STORY-0101-01') && !storyDetail.text.includes('冻结接口、容量、幂等与错误分支')), storyDetail && { title: storyDetail.title, acs: storyDetail.acs, bodyText: storyDetail.bodyText.slice(0, 100) });
  check('SC-187-01 切换节点后不残留上一节点正文与选中态', await page.evaluate(() => document.querySelectorAll('.req-map-node.on').length === 1 && document.querySelector('.req-map-node.on')?.dataset.nodeId === 'STORY-0101'), null);
  await shot('cr189-03-story-detail');

  /* SC-187-02 模型详情：源正文、表结构、共享模型源、未关联模型 */
  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  await waitDetailText('预约主记录（booking）');
  await page.waitForSelector('.req-map-detail .req-model-table-scroll table', { timeout: 8000 });
  const model11 = await detailState();
  check('CR-216 模型关联详情展示数据库一表一模型的字段结构（不再读源文档）', Boolean(model11 && model11.tables === 1 && model11.fieldNames.includes('idempotency_key') && model11.fieldNames.length === 6 && model11.text.includes('设计模型库') && model11.text.includes('预约主记录（booking）') && model11.text.includes('FEAT-011') && !model11.text.includes('docs/DB') && !model11.editButton), model11 && { title: model11.title, tables: model11.tables, rows: model11.tableRows, fields: model11.fieldNames.slice(0, 12) });
  await shot('cr189-04-model-detail');

  await clickNode('MODEL-LINK:FEAT-012:DB-001');
  await waitDetailText('预约主记录（booking）');
  await page.waitForFunction(() => (document.querySelector('.req-map-detail')?.innerText || '').includes('FEAT-012'), { timeout: 5000 });
  await wait(250);
  const model12 = await detailState();
  check('SC-187-03 同一 DB-001 被 FEAT-012 引用时打开同一模型源与内容', Boolean(model12 && model12.title === model11.title && model12.tables === model11.tables && model12.fieldNames.join(',') === model11.fieldNames.join(',') && model12.text.includes('FEAT-012')), model12 && { title: model12.title, tables: model12.tables, fields: model12.fieldNames.slice(0, 6) });

  await clickNode('MODEL-LINK:FEAT-012:DB-002');
  await waitDetailText('活动时段（slot）');
  await page.waitForFunction(() => document.querySelectorAll('.req-map-detail .req-model-table-scroll tbody tr').length > 0, { timeout: 8000 });
  await wait(200);
  const model02 = await detailState();
  check('CR-216 DB-002 详情展示 slot 表字段（一表一模型，各自独立节点）', Boolean(model02 && model02.fieldNames.join(',') === 'id,activity_id,capacity,reserved_count,starts_at' && model02.tables === 1 && model02.text.includes('活动时段（slot）')), model02 && { fields: model02.fieldNames, tables: model02.tables });

  await page.evaluate(() => document.querySelector('.req-map-detail .icon-btn')?.click());
  await wait(180);

  /* SC-189-02：顶部按钮展开未关联模型面板，底部网格整齐排列；点击查看只读详情；再次点击收起并清理 */
  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await page.waitForSelector('.req-map-unlinked', { timeout: 5000 });
  await wait(220);
  const unlinkedGrid = await page.evaluate(() => {
    const grid = document.querySelector('.req-map-unlinked-grid');
    const items = [...document.querySelectorAll('.req-map-unlinked-item')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.modelId, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), text: el.innerText.replace(/\s+/g, ' ').trim() };
    });
    return {
      panel: Boolean(document.querySelector('.req-map-unlinked')),
      expanded: document.querySelector('.req-map-unlinked-toggle')?.getAttribute('aria-expanded') || null,
      display: grid ? getComputedStyle(grid).display : null,
      columns: grid ? getComputedStyle(grid).gridTemplateColumns : '',
      overflowY: grid ? getComputedStyle(grid).overflowY : null,
      items,
    };
  });
  const firstRow = unlinkedGrid.items.slice(0, 3);
  check('SC-189-02 点击顶部按钮展开底部未关联模型面板，按钮状态更新', unlinkedGrid.panel && unlinkedGrid.expanded === 'true' && unlinkedGrid.display === 'grid' && unlinkedGrid.items.length === 3 && unlinkedGrid.overflowY === 'auto', { panel: unlinkedGrid.panel, expanded: unlinkedGrid.expanded, display: unlinkedGrid.display, count: unlinkedGrid.items.length, overflowY: unlinkedGrid.overflowY });
  check('SC-189-02 底部未关联模型等宽等高网格卡片整齐排列', firstRow.length === 3 && firstRow.every(item => item.width === firstRow[0].width && item.height === firstRow[0].height && item.top === firstRow[0].top && item.height === 38) && firstRow[0].left < firstRow[1].left && firstRow[1].left < firstRow[2].left && firstRow.every(item => ['DB-003','DB-004','DB-005'].includes(item.id)), firstRow);
  await shot('cr189-05-unlinked-grid');

  await page.evaluate(() => document.querySelector('.req-map-unlinked-item[data-model-id="DB-004"]')?.click());
  await waitDetailText('通知消息（notify_message）');
  const unlinkedDetail = await detailState();
  check('CR-216 未关联模型 DB-004 明确未登记字段结构、只读且不推测归属', Boolean(unlinkedDetail && unlinkedDetail.text.includes('设计模型库未登记该表的字段结构') && unlinkedDetail.text.includes('项目级未关联模型') && unlinkedDetail.tables === 0 && !unlinkedDetail.editButton), unlinkedDetail && { title: unlinkedDetail.title, text: unlinkedDetail.text.slice(0, 180) });
  check('SC-189-02 网格卡片点击后选中态与只读详情正常', await page.evaluate(() => document.querySelectorAll('.req-map-unlinked-item.on').length === 1 && document.querySelector('.req-map-unlinked-item.on')?.dataset.modelId === 'DB-004'), null);
  await shot('cr189-06-unlinked-detail');

  await page.evaluate(() => document.querySelector('.req-map-unlinked-toggle')?.click());
  await wait(260);
  const unlinkedClosed = await page.evaluate(() => ({
    panel: Boolean(document.querySelector('.req-map-unlinked')),
    detail: Boolean(document.querySelector('.req-map-detail')),
    expanded: document.querySelector('.req-map-unlinked-toggle')?.getAttribute('aria-expanded') || null,
  }));
  check('SC-189-02 再次点击按钮收起面板并关闭未关联模型详情', !unlinkedClosed.panel && !unlinkedClosed.detail && unlinkedClosed.expanded === 'false', unlinkedClosed);

  /* SC-188-01 折叠/展开自动定位：先拖动平移离开根节点，再折叠根节点 */
  await clickNode('STORY-0102');
  await waitDetailText('时段容量与库存校验');
  const blank = await page.evaluate(() => {
    const r = document.querySelector('.req-map-scroll').getBoundingClientRect();
    for (let y = r.top + 20; y < r.bottom - 20; y += 20) for (let x = r.left + 20; x < r.right - 20; x += 20) {
      const hit = document.elementFromPoint(x, y);
      if (hit?.closest('.req-map-scroll') && !hit.closest('.req-map-node, .req-map-foldpoint, .req-map-detail, .req-map-controls, .req-map-unlinked, button, a, input, textarea, select')) return { x, y };
    }
    return null;
  });
  assert.ok(blank, '应可找到导图空白拖拽点');
  await page.mouse.move(blank.x, blank.y);
  await page.mouse.down();
  await page.mouse.move(blank.x - 280, blank.y - 200, { steps: 8 });
  await page.mouse.up();
  await wait(300);
  const beforeFold = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll');
    const root = document.querySelector('.req-map-node[data-node-id="VISION-1042"]');
    const inner = document.querySelector('.req-map-inner');
    const matrix = new DOMMatrixReadOnly(getComputedStyle(inner).transform);
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return {
      transform: [Math.round(matrix.m41), Math.round(matrix.m42)],
      scroll: [canvas.scrollLeft, canvas.scrollTop],
      rootVisible: rr.right > cr.left && rr.left < cr.right && rr.bottom > cr.top && rr.top < cr.bottom,
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
      selected: document.querySelector('.req-map-node.on')?.dataset.nodeId || null,
    };
  });
  check('SC-188-01 前置：画布平移后根节点不在视口且详情打开', (Math.abs(beforeFold.transform[0]) > 100 || Math.abs(beforeFold.transform[1]) > 100) && !beforeFold.rootVisible && beforeFold.detailOpen, beforeFold);

  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="VISION-1042"]')?.click());
  await page.waitForFunction(() => document.querySelectorAll('.req-map-node').length === 1 && !document.querySelector('.req-map-detail'), { timeout: 5000 });
  await wait(250);
  const rootCollapsed = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll');
    const root = document.querySelector('.req-map-node[data-node-id="VISION-1042"]');
    const inner = document.querySelector('.req-map-inner');
    const matrix = new DOMMatrixReadOnly(getComputedStyle(inner).transform);
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return {
      nodeCount: document.querySelectorAll('.req-map-node').length,
      nodeIds: [...document.querySelectorAll('.req-map-node')].map(el => el.dataset.nodeId),
      rootVisible: rr.left >= cr.left - 1 && rr.right <= cr.right + 1 && rr.top >= cr.top - 1 && rr.bottom <= cr.bottom + 1,
      transform: [Math.round(matrix.m41), Math.round(matrix.m42)],
      scroll: [canvas.scrollLeft, canvas.scrollTop],
      rootRect: { left: Math.round(rr.left), top: Math.round(rr.top), right: Math.round(rr.right), bottom: Math.round(rr.bottom) },
      canvasRect: { left: Math.round(cr.left), top: Math.round(cr.top), right: Math.round(cr.right), bottom: Math.round(cr.bottom) },
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
      selected: document.querySelectorAll('.req-map-node.on').length,
    };
  });
  check('SC-188-01 折叠根节点后仅剩根节点且自动定位可见（不空白）', rootCollapsed.nodeCount === 1 && rootCollapsed.nodeIds[0] === 'VISION-1042' && rootCollapsed.rootVisible && rootCollapsed.transform.every(value => Math.abs(value) < 1), rootCollapsed);
  check('SC-188-01 折叠隐藏的选中后代关闭详情并清除选中', !rootCollapsed.detailOpen && rootCollapsed.selected === 0, rootCollapsed);
  await shot('cr189-07-root-collapsed');

  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="VISION-1042"]')?.click());
  await page.waitForFunction(() => document.querySelectorAll('.req-map-node').length > 20, { timeout: 5000 });
  await wait(250);
  const rootExpanded = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll'), root = document.querySelector('.req-map-node[data-node-id="VISION-1042"]');
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return { nodeCount: document.querySelectorAll('.req-map-node').length, rootVisible: rr.left >= cr.left - 1 && rr.right <= cr.right + 1 && rr.top >= cr.top - 1 && rr.bottom <= cr.bottom + 1 };
  });
  check('SC-188-01 展开根节点后节点恢复且根节点保持可见', rootExpanded.nodeCount > 20 && rootExpanded.rootVisible, rootExpanded);

  /* 折叠普通分支：分支自动定位可见并关闭被隐藏的选中后代详情 */
  await clickNode('STORY-0101');
  await waitDetailText('冻结预约接口约定');
  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); canvas.scrollLeft = canvas.scrollWidth; canvas.scrollTop = canvas.scrollHeight; });
  await wait(200);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-011"]')?.click());
  await page.waitForFunction(() => !document.querySelector('.req-map-detail') && !document.querySelector('.req-map-node[data-node-id="STORY-0101"]') && !document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]'), { timeout: 5000 });
  await wait(250);
  const branchCollapsed = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll'), feat = document.querySelector('.req-map-node[data-node-id="FEAT-011"]');
    if (!feat) return { missing: true };
    const cr = canvas.getBoundingClientRect(), fr = feat.getBoundingClientRect();
    return {
      featVisible: fr.left >= cr.left - 1 && fr.right <= cr.right + 1 && fr.top >= cr.top - 1 && fr.bottom <= cr.bottom + 1,
      storyHidden: !document.querySelector('.req-map-node[data-node-id="STORY-0101"]'),
      lanternHidden: !document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]'),
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
      selected: document.querySelectorAll('.req-map-node.on').length,
      unlinkedToggleStillShown: Boolean(document.querySelector('.req-map-unlinked-toggle')),
    };
  });
  check('SC-188-01／SC-189-01 折叠分支后自动定位可见、Story 与灯笼隐藏、选中详情关闭', !branchCollapsed.missing && branchCollapsed.featVisible && branchCollapsed.storyHidden && branchCollapsed.lanternHidden && !branchCollapsed.detailOpen && branchCollapsed.selected === 0 && branchCollapsed.unlinkedToggleStillShown, branchCollapsed);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-011"]')?.click());
  await page.waitForFunction(() => Boolean(document.querySelector('.req-map-node[data-node-id="STORY-0101"]') && document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]')), { timeout: 5000 });
  await wait(250);

  /* 重置后验证 UI-SCROLL-001 动态显隐 */
  await page.evaluate(() => { [...document.querySelectorAll('.req-map-controls button')].find(button => (button.textContent || '').trim() === '重置')?.click(); });
  await wait(500);
  const resetState = await page.evaluate(() => {
    const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.req-map-inner')).transform);
    return { scale: m.a, tx: m.m41, ty: m.m42, zoomText: document.querySelector('.req-map-zoom')?.textContent };
  });
  check('BUG-060 重置仍恢复 100% 并清除平移', Math.abs(resetState.scale - 1) < 0.001 && Math.abs(resetState.tx) < 0.001 && Math.abs(resetState.ty) < 0.001 && resetState.zoomText === '100%', resetState);

  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); canvas.scrollLeft = 0; canvas.scrollTop = 0; });
  await wait(800);
  const canvasIdle = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); if (canvas.scrollWidth > canvas.clientWidth) canvas.scrollLeft = 48; else canvas.scrollTop = 48; });
  await wait(70);
  const canvasActive = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  await wait(820);
  const canvasStopped = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  check('AC-44/UI-SCROLL-001 导图画布：静止隐藏、实际滚动显示、停止 700ms 后隐藏', canvasIdle === false && canvasActive === true && canvasStopped === false, { canvasIdle, canvasActive, canvasStopped });

  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  await waitDetailText('预约主记录（booking）');
  await page.waitForSelector('.req-map-detail .req-model-table-scroll table', { timeout: 8000 });
  await wait(800);
  const detailScroll = await page.evaluate(async () => {
    const scroll = document.querySelector('.req-map-detail-scroll');
    const canvas = document.querySelector('.req-map-scroll');
    const overflow = scroll.scrollHeight > scroll.clientHeight;
    const initial = { detail: scroll.classList.contains('scrollbar-active'), canvas: canvas.classList.contains('scrollbar-active') };
    scroll.scrollTop = 40;
    await new Promise(resolve => setTimeout(resolve, 70));
    const active = { detail: scroll.classList.contains('scrollbar-active'), canvas: canvas.classList.contains('scrollbar-active') };
    await new Promise(resolve => setTimeout(resolve, 820));
    const stopped = { detail: scroll.classList.contains('scrollbar-active'), canvas: canvas.classList.contains('scrollbar-active') };
    return { overflow, initial, active, stopped };
  });
  check('AC-44/UI-SCROLL-001 节点详情滚动只唤醒详情自身并按时隐藏', detailScroll.overflow && detailScroll.initial.detail === false && detailScroll.active.detail === true && detailScroll.active.canvas === false && detailScroll.stopped.detail === false && detailScroll.stopped.canvas === false, detailScroll);

  await wait(700);
  const tableScroll = await page.evaluate(async () => {
    const scroll = document.querySelector('.req-model-table-scroll');
    const detail = document.querySelector('.req-map-detail-scroll');
    const canvas = document.querySelector('.req-map-scroll');
    if (!scroll) return { error: 'missing table scroll' };
    const overflow = scroll.scrollWidth > scroll.clientWidth;
    const initial = { table: scroll.classList.contains('scrollbar-active'), detail: detail.classList.contains('scrollbar-active') };
    scroll.scrollLeft = 30;
    await new Promise(resolve => setTimeout(resolve, 70));
    const active = { table: scroll.classList.contains('scrollbar-active'), detail: detail.classList.contains('scrollbar-active'), canvas: canvas.classList.contains('scrollbar-active') };
    await new Promise(resolve => setTimeout(resolve, 820));
    const stopped = { table: scroll.classList.contains('scrollbar-active'), detail: detail.classList.contains('scrollbar-active') };
    return { overflow, initial, active, stopped };
  });
  check('AC-44/UI-SCROLL-001 模型宽表局部横滚只唤醒表格自身，不刺激详情与画布', tableScroll.overflow && tableScroll.initial.table === false && tableScroll.active.table === true && tableScroll.active.detail === false && tableScroll.active.canvas === false && tableScroll.stopped.table === false && tableScroll.stopped.detail === false, tableScroll);

  /* 窄屏回归：详情回落底部悬浮，画布无整页横向溢出 */
  await page.setViewportSize({ width: 700, height: 820 });
  await wait(450);
  const narrow = await page.evaluate(() => {
    const detail = document.querySelector('.req-map-detail');
    const stage = document.querySelector('.req-map-stage');
    const dr = detail?.getBoundingClientRect(), sr = stage?.getBoundingClientRect();
    return {
      detailPresent: Boolean(detail),
      atBottom: Boolean(dr && sr && Math.abs(dr.bottom - sr.bottom) <= 2),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  check('SC-066-06 700px 窄屏详情回落到底部悬浮且无整页横向溢出', narrow.detailPresent && narrow.atBottom && narrow.overflowX === false, narrow);
  await shot('cr189-08-narrow-detail');
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(350);

  /* 文档 / 预览模式导航未被去目录影响 */
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '') === '需求文档')?.click(); });
  await wait(400);
  const documentMode = await page.evaluate(() => ({
    treePane: Boolean(document.querySelector('.req-tree-pane')),
    treeTitle: document.querySelector('.req-tree-head .head-title')?.textContent?.trim() || '',
    tocPane: Boolean(document.querySelector('.req-toc-pane')),
  }));
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '') === '全文预览')?.click(); });
  await wait(500);
  const previewMode = await page.evaluate(() => ({
    treePane: Boolean(document.querySelector('.req-tree-pane')),
    tocPane: Boolean(document.querySelector('.req-toc-pane')),
    tocTitle: document.querySelector('.req-toc-head .head-title')?.textContent?.trim() || '',
  }));
  check('SC-188-02 文档模式需求树与预览模式全文目录保持原样', documentMode.treePane && documentMode.treeTitle === '需求文档' && documentMode.tocPane && !previewMode.treePane && previewMode.tocPane && previewMode.tocTitle === '全文目录', { documentMode, previewMode });

  /* CR-216 模型详情可在设计页查看数据库中的该条模型 */
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '') === '思维导图')?.click(); });
  await wait(900);
  await page.waitForFunction(() => Boolean(document.querySelector('.req-map-node[data-node-id="MODEL-LINK:FEAT-011:DB-001"]')), { timeout: 8000 });
  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  await waitDetailText('预约主记录（booking）');
  await page.evaluate(() => { [...document.querySelectorAll('.req-map-detail footer button')].find(button => /在设计页查看模型/.test(button.textContent || ''))?.click(); });
  await wait(1100);
  const modelOpen = await page.evaluate(() => {
    const design = document.querySelector('.design-main');
    const path = document.querySelector('.design-current-path');
    return {
      designVisible: Boolean(design && design.offsetParent !== null),
      currentText: path?.textContent?.trim() || '',
      currentTitle: path?.getAttribute('title') || '',
      bodyMentionsModel: /预约主记录（booking）|DB-001/.test(design?.textContent || ''),
    };
  });
  check('AC-41 模型详情可打开原模型文档并定位到设计 → 数据库', modelOpen.designVisible && /DB-001|预约主记录（booking）/.test(`${modelOpen.currentText} ${modelOpen.currentTitle}`) && modelOpen.bodyMentionsModel, modelOpen);
  await shot('cr189-09-open-model-doc');

  check('正式软件隔离预览运行无 pageerror / console.error', failures.length === 0, failures);
  console.log(`SUMMARY ${results.filter(item => item.ok).length}/${results.length} passed`);
  console.log(`EVIDENCE ${outDir}`);
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
