// CR-187 / CR-188 可操作设计验证（仅打开 docs/UI 隔离原型，不读写正式软件）。
// 运行：node scripts/verify-cr187-cr188-design.mjs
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

const outDir = resolve('docs/Test/screenshots/cr187-cr188-design');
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

async function openMap() {
  await page.evaluate(() => {
    const project = UI.D.projects.find(item => item.id === 'PRJ-1042');
    UI.openWindow('project', project.id, project.name);
    UI.store.projectTab = 'requirements';
    UI.render();
  });
  await wait(260);
  await page.evaluate(() => {
    [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '').includes('导图'))?.click();
  });
  await wait(420);
}

async function clickNode(id) {
  const clicked = await page.evaluate(nodeId => {
    const hit = document.querySelector(`.req-map-node[data-node-id="${CSS.escape(nodeId)}"] .req-map-node-hit`);
    hit?.click();
    return Boolean(hit);
  }, id);
  assert.ok(clicked, `节点 ${id} 应存在并可点击`);
  await wait(260);
}

const detailState = () => page.evaluate(() => {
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
    bodyBeforeMeta: Boolean(body && meta && (body.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING)),
    acs: [...detail.querySelectorAll('.req-map-detail-acs .req-ac')].map(item => item.innerText.replace(/\s+/g, ' ').trim()),
    tables: detail.querySelectorAll('.req-model-table table').length,
    tableNames: [...detail.querySelectorAll('.req-model-table > h4')].map(item => item.childNodes[0]?.textContent?.trim() || ''),
    fields: [...detail.querySelectorAll('.req-model-table tbody tr td:first-child')].map(item => item.textContent?.trim() || ''),
    editButton: [...detail.querySelectorAll('footer button')].some(button => /编辑/.test(button.textContent || '')),
    editing: Boolean(detail.querySelector('.req-map-editor-form')),
    scrollable: Boolean(scroll && (scroll.scrollHeight > scroll.clientHeight || scroll.scrollWidth > scroll.clientWidth)),
  };
});

try {
  await page.goto(entry, { waitUntil: 'load' });
  await wait(600);
  await openMap();

  /* SC-188-02 导图不需要目录：无左栏、无目录 DOM、画布全宽。 */
  const layout = await page.evaluate(() => {
    const workspace = document.querySelector('.req-workspace');
    const rail = document.querySelector('.req-rail').getBoundingClientRect();
    const map = document.querySelector('.req-map-area').getBoundingClientRect();
    const canvas = document.querySelector('.req-map-scroll').getBoundingClientRect();
    const ws = workspace.getBoundingClientRect();
    return {
      mode: workspace.dataset.mode,
      treePanes: document.querySelectorAll('.req-tree-pane, .req-map-outline-pane').length,
      outlineNodes: document.querySelectorAll('.req-map-outline, [aria-label="思维导图目录"]').length,
      hasOutlineText: /导图目录/.test(workspace.innerText),
      resizeHandles: document.querySelectorAll('.req-workspace .pane-resize-handle').length,
      workspaceLeft: ws.left, workspaceRight: ws.right, railRight: rail.right,
      mapLeft: map.left, mapRight: map.right, canvasLeft: canvas.left, canvasRight: canvas.right, canvasWidth: canvas.width,
    };
  });
  check('SC-188-02 导图模式左侧无需求树／导图目录栏', layout.mode === 'map' && layout.treePanes === 0 && layout.outlineNodes === 0 && !layout.hasOutlineText, layout);
  check('SC-188-02 画布从左侧轨道后占满工作区宽度', Math.abs(layout.canvasLeft - layout.railRight) <= 1 && Math.abs(layout.canvasRight - layout.workspaceRight) <= 1 && layout.canvasWidth > 900, layout);
  await shot('cr188-01-map-fullwidth'); 

  /* SC-187-03/04 模型挂接在显式关联的 Feature 下方，与 Story 并列；未关联模型独立区域。 */
  const modelMap = await page.evaluate(() => {
    const node = id => document.querySelector(`.req-map-node[data-node-id="${CSS.escape(id)}"]`);
    const box = id => { const el = node(id); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const edges = [...document.querySelectorAll('.req-map-edges path')].map(path => ({ cls: path.getAttribute('class') || '', d: path.getAttribute('d') || '' }));
    return {
      nodeCount: document.querySelectorAll('.req-map-node').length,
      feature11: box('FEAT-011'), feature12: box('FEAT-012'),
      story0101: box('STORY-0101'), link11: box('MODEL-LINK:FEAT-011:DB-001'),
      story0201: box('STORY-0201'), link12a: box('MODEL-LINK:FEAT-012:DB-001'), link12b: box('MODEL-LINK:FEAT-012:DB-002'),
      topLevelModelNodes: ['DB-001', 'DB-002', 'DB-003'].filter(id => Boolean(node(id))),
      dashedEdges: edges.filter(edge => /\bdashed\b/.test(edge.cls)).length,
      relationNodeIds: [...document.querySelectorAll('.req-map-node.relation')].map(el => el.dataset.nodeId),
      unlinkedText: document.querySelector('.req-map-unlinked')?.innerText.replace(/\s+/g, ' ').trim() || '',
      unlinkedButtons: [...document.querySelectorAll('.req-map-unlinked-item')].map(button => button.dataset.id),
    };
  });
  check('SC-187-03 FEAT-011 附属模型关联与 Story 同列并位于 Feature 右侧', Boolean(modelMap.link11 && modelMap.story0101 && modelMap.link11.left > modelMap.feature11.right && Math.abs(modelMap.link11.left - modelMap.story0101.left) <= 1), modelMap);
  check('SC-187-03 FEAT-012 两个模型关联与 Story 同列并位于 Feature 右侧', Boolean(modelMap.link12a && modelMap.link12b && modelMap.story0201 && modelMap.link12a.left > modelMap.feature12.right && Math.abs(modelMap.link12a.left - modelMap.story0201.left) <= 1 && Math.abs(modelMap.link12b.left - modelMap.story0201.left) <= 1), modelMap);
  check('SC-187-03 共享 DB-001 被两个 Feature 分别挂接，模型不作为项目级树节点', modelMap.relationNodeIds.length === 3 && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-011:DB-001') && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-012:DB-001') && modelMap.relationNodeIds.includes('MODEL-LINK:FEAT-012:DB-002') && modelMap.topLevelModelNodes.length === 0 && modelMap.dashedEdges === 3, modelMap);
  check('SC-187-04 未关联模型收纳在独立「未关联模型」区域', /未关联模型/.test(modelMap.unlinkedText) && modelMap.unlinkedButtons.length === 1 && modelMap.unlinkedButtons[0] === 'DB-003', modelMap);

  /* SC-187-01 需求节点详情先正文与 AC，元数据仅在正文之后；切换节点不残留旧正文。 */
  await clickNode('FEAT-011');
  const featureDetail = await detailState();
  check('SC-187-01 Feature 详情显示源正文而非仅元数据，元数据位于正文之后', Boolean(featureDetail && featureDetail.bodyText.includes('从选择活动时段到确认预约形成完整链路') && featureDetail.bodyBeforeMeta && !featureDetail.editing), featureDetail);
  check('SC-187-01 需求节点默认只读，底部提供编辑入口', Boolean(featureDetail?.editButton), featureDetail && { editButton: featureDetail.editButton, editing: featureDetail.editing });
  await shot('cr188-02-feature-detail');

  await page.evaluate(() => document.querySelector('.req-map-detail footer [data-act="req-map-edit"]')?.click());
  await wait(150);
  const editState = await page.evaluate(() => ({
    form: Boolean(document.querySelector('.req-map-detail .req-map-editor-form')),
    titleValue: document.querySelector('.req-map-detail #rme-title')?.value || '',
    caption: document.querySelector('.req-map-detail-head .caption')?.textContent?.trim() || '',
  }));
  check('SC-187-01 点击编辑才进入编辑表单', editState.form && editState.titleValue === '预约主流程' && editState.caption === '编辑', editState);
  await page.evaluate(() => document.querySelector('.req-map-detail [data-act="req-map-edit-cancel"]')?.click());
  await wait(150);

  await clickNode('STORY-0101');
  const storyDetail = await detailState();
  check('SC-187-01 Story 详情显示同源正文与完整验收条目', Boolean(storyDetail && storyDetail.bodyText.includes('确定预约请求') && storyDetail.acs.length === 3 && storyDetail.acs[0].includes('AC-01') && storyDetail.acs[2].includes('AC-03') && !storyDetail.text.includes('从选择活动时段')), storyDetail && { title: storyDetail.title, acs: storyDetail.acs, bodyText: storyDetail.bodyText.slice(0, 80) });
  check('SC-187-01 切换节点后不残留上一节点正文与选中态', await page.evaluate(() => document.querySelectorAll('.req-map-node.on').length === 1 && document.querySelector('.req-map-node.on')?.dataset.nodeId === 'STORY-0101'), null);

  /* SC-187-02 模型详情展示源表字段；共享模型源身份一致；未关联模型只读详情。 */
  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  const model11 = await detailState();
  check('SC-187-02 模型关联详情展示实际表结构字段而非仅元数据', Boolean(model11 && model11.tables === 2 && model11.tableNames.join(',') === 'booking,slot' && model11.fields.includes('idempotency_key') && model11.text.includes('docs/DB/DB-001-预约与容量模型.md') && model11.text.includes('FEAT-011') && !model11.editButton), model11 && { title: model11.title, tables: model11.tables, tableNames: model11.tableNames, fields: model11.fields });
  await shot('cr188-03-model-detail');

  await clickNode('MODEL-LINK:FEAT-012:DB-001');
  const model12 = await detailState();
  check('SC-187-03 同一 DB-001 被 FEAT-012 引用时打开同一模型源与内容', Boolean(model12 && model12.title === model11.title && model12.tables === 2 && model12.fields.join(',') === model11.fields.join(',') && model12.text.includes('docs/DB/DB-001-预约与容量模型.md') && model12.text.includes('FEAT-012')), model12 && { title: model12.title, tables: model12.tables, text: model12.text.slice(0, 140) });

  await clickNode('MODEL-LINK:FEAT-012:DB-002');
  const model02 = await detailState();
  check('SC-187-02 DB-002 详情展示 user_role 表字段', Boolean(model02 && model02.tableNames.join(',') === 'user_role' && model02.fields.join(',') === 'user_id,role_id,granted_at' && model02.tables === 1), model02 && { tableNames: model02.tableNames, fields: model02.fields });

  await page.evaluate(() => document.querySelector('.req-map-unlinked-item[data-id="DB-003"]')?.click());
  await wait(220);
  const unlinkedDetail = await detailState();
  check('SC-187-04 未关联模型 DB-003 详情明确无表结构且只读、不推测关联', Boolean(unlinkedDetail && unlinkedDetail.title === '通知与消息模型' && unlinkedDetail.text.includes('模型源文档未提供可展示的表／实体结构') && unlinkedDetail.text.includes('项目级未关联模型') && unlinkedDetail.tables === 0 && !unlinkedDetail.editButton), unlinkedDetail && { title: unlinkedDetail.title, text: unlinkedDetail.text.slice(0, 180) });
  await shot('cr188-04-unlinked-model');

  /* SC-188-01 折叠根节点后自动定位根节点、清除失效选中与详情，画布不空白。 */
  await clickNode('STORY-0102');
  await page.setViewportSize({ width: 1000, height: 700 });
  await wait(180);
  await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll');
    canvas.scrollLeft = canvas.scrollWidth;
    canvas.scrollTop = canvas.scrollHeight;
  });
  await wait(160);
  const beforeFold = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll');
    const root = document.querySelector('.req-map-node[data-node-id="VISION-01"]');
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return {
      scroll: [canvas.scrollLeft, canvas.scrollTop], overflow: canvas.scrollWidth > canvas.clientWidth && canvas.scrollHeight > canvas.clientHeight,
      rootVisible: rr.right > cr.left && rr.left < cr.right && rr.bottom > cr.top && rr.top < cr.bottom,
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
    };
  });
  check('SC-188-01 前置：画布已滚动到远端且根节点不在视口、详情已打开', beforeFold.overflow && beforeFold.scroll[0] > 0 && beforeFold.scroll[1] > 0 && !beforeFold.rootVisible && beforeFold.detailOpen, beforeFold);

  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="VISION-01"]')?.click());
  await wait(360);
  const rootCollapsed = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll');
    const root = document.querySelector('.req-map-node[data-node-id="VISION-01"]');
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return {
      nodeCount: document.querySelectorAll('.req-map-node').length,
      nodeIds: [...document.querySelectorAll('.req-map-node')].map(el => el.dataset.nodeId),
      rootVisible: rr.left >= cr.left - 1 && rr.right <= cr.right + 1 && rr.top >= cr.top - 1 && rr.bottom <= cr.bottom + 1,
      rootRect: { left: Math.round(rr.left), top: Math.round(rr.top), right: Math.round(rr.right), bottom: Math.round(rr.bottom) },
      canvasRect: { left: Math.round(cr.left), top: Math.round(cr.top), right: Math.round(cr.right), bottom: Math.round(cr.bottom) },
      scroll: [canvas.scrollLeft, canvas.scrollTop],
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
      selected: document.querySelectorAll('.req-map-node.on').length,
      blankPoint: (() => {
        for (let y = cr.top + 20; y < cr.bottom - 20; y += 24) for (let x = cr.left + 20; x < cr.right - 20; x += 24) {
          const hit = document.elementFromPoint(x, y);
          if (hit && hit.closest('.req-map-node')) return false;
        }
        return true;
      })(),
    };
  });
  check('SC-188-01 折叠根节点后仅剩根节点且自动定位在画布可视区内（不空白）', rootCollapsed.nodeCount === 1 && rootCollapsed.nodeIds[0] === 'VISION-01' && rootCollapsed.rootVisible && !rootCollapsed.blankPoint, rootCollapsed);
  check('SC-188-01 折叠隐藏的选中后代关闭详情并清除选中', !rootCollapsed.detailOpen && rootCollapsed.selected === 0, rootCollapsed);
  await shot('cr188-05-root-collapsed');

  /* 展开根节点：根节点仍定位可见；折叠普通分支：定位该分支并关闭被隐藏后代详情。 */
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="VISION-01"]')?.click());
  await wait(320);
  const rootExpanded = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll'), root = document.querySelector('.req-map-node[data-node-id="VISION-01"]');
    const cr = canvas.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return { nodeCount: document.querySelectorAll('.req-map-node').length, rootVisible: rr.right > cr.left && rr.left < cr.right && rr.bottom > cr.top && rr.top < cr.bottom };
  });
  check('SC-188-01 展开根节点后节点恢复且根节点保持可见', rootExpanded.nodeCount > 10 && rootExpanded.rootVisible, rootExpanded);

  await clickNode('STORY-0101');
  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); canvas.scrollLeft = canvas.scrollWidth; canvas.scrollTop = canvas.scrollHeight; });
  await wait(120);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-011"]')?.click());
  await wait(340);
  const branchCollapsed = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll'), feat = document.querySelector('.req-map-node[data-node-id="FEAT-011"]');
    if (!feat) return { missing: true };
    const cr = canvas.getBoundingClientRect(), fr = feat.getBoundingClientRect();
    return {
      featVisible: fr.left >= cr.left - 1 && fr.right <= cr.right + 1 && fr.top >= cr.top - 1 && fr.bottom <= cr.bottom + 1,
      storyHidden: !document.querySelector('.req-map-node[data-node-id="STORY-0101"]'),
      detailOpen: Boolean(document.querySelector('.req-map-detail')),
      selected: document.querySelectorAll('.req-map-node.on').length,
      unlinkedStillShown: Boolean(document.querySelector('.req-map-unlinked-item[data-id="DB-003"]')),
    };
  });
  check('SC-188-01 折叠普通分支后被操作分支自动定位可见且隐藏选中后代详情', !branchCollapsed.missing && branchCollapsed.featVisible && branchCollapsed.storyHidden && !branchCollapsed.detailOpen && branchCollapsed.selected === 0, branchCollapsed);
  await page.evaluate(() => document.querySelector('.req-map-foldpoint[data-for="FEAT-011"]')?.click());
  await wait(300);

  /* 批量折叠：定位根节点且不空白；全部展开恢复。 */
  await page.evaluate(() => [...document.querySelectorAll('.req-map-controls button')].find(button => (button.textContent || '').trim() === '折叠分支')?.click());
  await wait(320);
  const allFolded = await page.evaluate(() => {
    const canvas = document.querySelector('.req-map-scroll'), root = document.querySelector('.req-map-node[data-node-id="VISION-01"]');
    const cr = canvas.getBoundingClientRect(), rr = root?.getBoundingClientRect();
    return { nodeCount: document.querySelectorAll('.req-map-node').length, rootVisible: Boolean(rr && rr.right > cr.left && rr.left < cr.right && rr.bottom > cr.top && rr.top < cr.bottom), detailOpen: Boolean(document.querySelector('.req-map-detail')) };
  });
  check('SC-188-01 折叠分支后根节点仍可见、详情不残留', allFolded.nodeCount <= 4 && allFolded.rootVisible && !allFolded.detailOpen, allFolded);
  await page.evaluate(() => [...document.querySelectorAll('.req-map-controls button')].find(button => (button.textContent || '').trim() === '全部展开')?.click());
  await wait(300);
  const restored = await page.evaluate(() => document.querySelectorAll('.req-map-node').length);
  check('SC-188-01 全部展开恢复完整导图节点', restored >= 20, { restored });
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(180);

  /* SC-188-05 / AC-44 UI-SCROLL-001 动态显隐：画布、详情、模型表格各自滚动显示并在 700ms 后隐藏。 */
  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); canvas.scrollTop = 0; canvas.scrollLeft = 0; });
  await wait(800);
  const idleInitial = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  await page.evaluate(() => { const canvas = document.querySelector('.req-map-scroll'); canvas.scrollTop = 48; });
  await wait(60);
  const scrolling = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  await wait(800);
  const stopped = await page.evaluate(() => document.querySelector('.req-map-scroll').classList.contains('scrollbar-active'));
  check('AC-44/UI-SCROLL-001 导图画布：静止隐藏、实际滚动显示、停止 700ms 后隐藏', idleInitial === false && scrolling === true && stopped === false, { idleInitial, scrolling, stopped });

  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  await wait(800);
  const detailScroll = await page.evaluate(async () => {
    const scroll = document.querySelector('.req-map-detail-scroll');
    const canvas = document.querySelector('.req-map-scroll');
    const overflow = scroll.scrollHeight > scroll.clientHeight;
    const initial = { detail: scroll.classList.contains('scrollbar-active'), parent: canvas.classList.contains('scrollbar-active') };
    scroll.scrollTop = 40;
    await new Promise(resolve => setTimeout(resolve, 60));
    const active = { detail: scroll.classList.contains('scrollbar-active'), parent: canvas.classList.contains('scrollbar-active') };
    await new Promise(resolve => setTimeout(resolve, 800));
    const hidden = { detail: scroll.classList.contains('scrollbar-active'), parent: canvas.classList.contains('scrollbar-active') };
    return { overflow, initial, active, hidden };
  });
  check('AC-44/UI-SCROLL-001 节点详情滚动仅唤醒详情自身并按时隐藏', detailScroll.overflow && detailScroll.initial.detail === false && detailScroll.active.detail === true && detailScroll.active.parent === false && detailScroll.hidden.detail === false && detailScroll.hidden.parent === false, detailScroll);

  await clickNode('MODEL-LINK:FEAT-011:DB-001');
  await wait(800);
  const tableScroll = await page.evaluate(async () => {
    const scroll = document.querySelector('.req-model-table-scroll');
    const detailScroll = document.querySelector('.req-map-detail-scroll');
    const canvas = document.querySelector('.req-map-scroll');
    if (!scroll) return { error: 'missing table scroll' };
    const overflow = scroll.scrollWidth > scroll.clientWidth;
    const initial = { table: scroll.classList.contains('scrollbar-active'), detail: detailScroll.classList.contains('scrollbar-active') };
    scroll.scrollLeft = 36;
    await new Promise(resolve => setTimeout(resolve, 60));
    const active = { table: scroll.classList.contains('scrollbar-active'), detail: detailScroll.classList.contains('scrollbar-active'), canvas: canvas.classList.contains('scrollbar-active') };
    await new Promise(resolve => setTimeout(resolve, 800));
    const hidden = { table: scroll.classList.contains('scrollbar-active'), detail: detailScroll.classList.contains('scrollbar-active') };
    return { overflow, initial, active, hidden };
  });
  check('AC-44/UI-SCROLL-001 模型宽表局部横滚只唤醒表格自身，不刺激详情与画布', tableScroll.overflow && tableScroll.initial.table === false && tableScroll.active.table === true && tableScroll.active.detail === false && tableScroll.active.canvas === false && tableScroll.hidden.table === false && tableScroll.hidden.detail === false, tableScroll);

  /* 文档/预览模式既有导航不受去目录影响。 */
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '') === '需求文档')?.click(); });
  await wait(280);
  const documentMode = await page.evaluate(() => ({
    treePane: Boolean(document.querySelector('.req-tree-pane')),
    treeTitle: document.querySelector('.req-tree-head .head-title')?.textContent?.trim() || '',
    tocPane: Boolean(document.querySelector('.req-toc-pane')),
  }));
  await page.evaluate(() => { [...document.querySelectorAll('.req-rail button')].find(button => (button.getAttribute('aria-label') || '') === '全文预览')?.click(); });
  await wait(280);
  const previewMode = await page.evaluate(() => ({
    treePane: Boolean(document.querySelector('.req-tree-pane')),
    tocPane: Boolean(document.querySelector('.req-toc-pane')),
    tocTitle: document.querySelector('.req-toc-head .head-title')?.textContent?.trim() || '',
  }));
  check('SC-188-02 文档模式需求树与预览模式全文目录保持原样', documentMode.treePane && documentMode.treeTitle === '需求文档' && documentMode.tocPane && !previewMode.treePane && previewMode.tocPane && previewMode.tocTitle === '全文目录', { documentMode, previewMode });

  check('设计原型运行无 pageerror / console.error', failures.length === 0, failures);
  console.log(`SUMMARY ${results.filter(item => item.ok).length}/${results.length} passed`);
  console.log(`EVIDENCE ${outDir}`);
} finally {
  await browser.close();
}
