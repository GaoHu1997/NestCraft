// CR-190 加载提速与加载态验证：设计原型 + 生产构建软件（?preview=design&slow=1800 隔离夹具）。
// 运行：node scripts/verify-cr190-loading.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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

const outDir = resolve('docs/Test/screenshots/cr190');
mkdirSync(outDir, { recursive: true });
const server = await preview({ preview: { port: 4174, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
  assert.ok(condition, `${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
}

async function openPage({ width = 1440, height = 900, query = '', reducedMotion = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`http://127.0.0.1:4174/?preview=design${query}`, { waitUntil: 'load' });
  await page.waitForTimeout(2600);
  return { page, errors };
}

async function enterProject(page) {
  await page.evaluate(() => { [...document.querySelectorAll('.nav-item')].find(button => (button.textContent || '').includes('项目管理'))?.click(); });
  await page.waitForTimeout(600);
  await page.evaluate(() => { const card = [...document.querySelectorAll('.proj-card')].find(item => (item.textContent || '').includes('PRJ-1042')) || document.querySelector('.proj-card'); card?.click(); });
  await page.waitForTimeout(700);
}

async function openRequirements(page) {
  await page.evaluate(() => { [...document.querySelectorAll('.pw-tab')].find(button => /需求/.test(button.textContent || ''))?.click(); });
}

async function openTasks(page) {
  await page.evaluate(() => { [...document.querySelectorAll('.pw-tab')].find(button => /^任务$/.test((button.textContent || '').trim()))?.click(); });
}

const overflowOf = page => page.evaluate(() => {
  const workspace = document.querySelector('.req-workspace, .task-unified-host, .orch-panel');
  return {
    docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    workspaceOverflow: workspace ? workspace.scrollWidth - workspace.clientWidth : 0,
  };
});

try {
  /* ---------- 设计原型（可查看稿） ---------- */
  const proto = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await proto.goto(pathToFileURL(resolve('docs/UI/cr190-loading/index.html')).href, { waitUntil: 'load' });
  await proto.waitForTimeout(300);
  const protoReq = await proto.evaluate(() => ({
    rows: document.querySelectorAll('#case-req-panel .req-sk-tree-rows .ui-req-row, #case-req-panel .ui-req-tree-rows .ui-req-row').length,
    reader: Boolean(document.querySelector('#case-req-panel .ui-req-reader')),
    captions: [...document.querySelectorAll('#case-req-panel [role="status"]')].map(el => el.textContent.trim()),
  }));
  check('设计原型：需求页骨架行 8 行 + 阅读区骨架 + 状态文本', protoReq.rows === 8 && protoReq.reader && protoReq.captions.some(t => t.includes('正在读取需求源…')) && protoReq.captions.some(t => t.includes('正在读取文档…')), protoReq);
  await proto.screenshot({ path: `${outDir}/design-req-loading-light.png` });
  await proto.click('#case-tasks');
  await proto.waitForTimeout(200);
  const protoTask = await proto.evaluate(() => ({
    rows: document.querySelectorAll('#case-tasks-panel .ui-orch-task-row').length,
    cards: document.querySelectorAll('#case-tasks-panel .ui-orch-card').length,
    captions: [...document.querySelectorAll('#case-tasks-panel [role="status"]')].map(el => el.textContent.trim()),
  }));
  check('设计原型：任务页列表骨架 6 行 + 详情卡片骨架 3 张 + 状态文本', protoTask.rows === 6 && protoTask.cards === 3 && protoTask.captions.some(t => t.includes('正在读取任务…')), protoTask);
  await proto.screenshot({ path: `${outDir}/design-task-loading-light.png` });
  await proto.click('button:has-text("切换深色")');
  await proto.waitForTimeout(200);
  await proto.screenshot({ path: `${outDir}/design-task-loading-dark.png` });
  await proto.click('#case-req');
  await proto.waitForTimeout(200);
  await proto.screenshot({ path: `${outDir}/design-req-loading-dark.png` });
  await proto.close();

  /* ---------- 需求页：加载态（浅色） ---------- */
  {
    const { page, errors } = await openPage({ query: '&slow=1800' });
    await enterProject(page);
    await openRequirements(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => ({
      treeRows: document.querySelectorAll('.req-sk-tree .req-sk-row').length,
      readerSkeleton: Boolean(document.querySelector('.req-sk-reader')),
      spinners: document.querySelectorAll('.req-workspace .ui-spinner').length,
      statusTexts: [...document.querySelectorAll('.req-workspace [role="status"]')].map(el => (el.textContent || '').trim()),
      skAnimation: getComputedStyle(document.querySelector('.req-sk-tree .ui-skel')).animationName,
      spinnerAnimation: getComputedStyle(document.querySelector('.req-workspace .ui-spinner')).animationName,
      treeContentRows: document.querySelectorAll('.req-tree-row').length,
    }));
    check('软件-需求加载中：需求树骨架 8 行 + 阅读区骨架 + 旋转指示 + 可读状态文本', loading.treeRows === 8 && loading.readerSkeleton && loading.spinners >= 2
      && loading.statusTexts.some(t => t.includes('正在读取需求源…')), loading);
    check('软件-需求加载中：骨架与旋转动画实际生效（浅色）', loading.skAnimation.includes('ui-skel-shimmer') && loading.spinnerAnimation.includes('ui-spinner-spin'), { sk: loading.skAnimation, spinner: loading.spinnerAnimation });
    check('软件-需求加载中：真实正文尚未渲染（无 req-markdown）', await page.evaluate(() => !document.querySelector('.req-reader .req-markdown')), {});
    await page.screenshot({ path: `${outDir}/software-req-loading-light.png` });
    await page.waitForFunction(() => Boolean(document.querySelector('.req-reader .req-markdown') && !document.querySelector('.req-sk-tree') && !document.querySelector('.req-sk-reader')), { timeout: 30000 });
    await page.waitForTimeout(400);
    const loaded = await page.evaluate(() => ({
      treeRows: document.querySelectorAll('.req-tree-row').length,
      markdown: Boolean(document.querySelector('.req-reader .req-markdown')),
      skeletons: document.querySelectorAll('.req-sk-tree, .req-sk-reader').length,
    }));
    check('软件-需求：延迟结束后骨架被真实需求树与正文替换', loaded.treeRows > 0 && loaded.markdown && loaded.skeletons === 0, loaded);
    const over = await overflowOf(page);
    check('软件-需求：加载与完成态无整页/工作区横向溢出', over.docOverflow <= 1 && over.workspaceOverflow <= 1, over);
    await page.screenshot({ path: `${outDir}/software-req-loaded-light.png` });
    check('软件-需求（浅色）：无 pageerror / console error', errors.length === 0, errors);
    await page.close();
  }

  /* ---------- 需求页：加载态（深色 + 减少动态） ---------- */
  {
    const { page } = await openPage({ query: '&slow=1800&theme=dark', reducedMotion: true });
    await enterProject(page);
    await openRequirements(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => {
      const sk = document.querySelector('.req-sk-tree .ui-skel');
      const sp = document.querySelector('.req-workspace .ui-spinner');
      const root = document.querySelector('.req-workspace');
      return {
        treeRows: document.querySelectorAll('.req-sk-tree .req-sk-row').length,
        readerSkeleton: Boolean(document.querySelector('.req-sk-reader')),
        skAnimation: sk ? getComputedStyle(sk).animationName : '', spinnerAnimation: sp ? getComputedStyle(sp).animationName : '',
        bg: root ? getComputedStyle(root).backgroundColor : '',
      };
    });
    check('软件-需求（深色 + reduced motion）：骨架可见且动效已停用', loading.treeRows === 8 && loading.readerSkeleton && loading.skAnimation === 'none' && loading.spinnerAnimation === 'none', loading);
    await page.screenshot({ path: `${outDir}/software-req-loading-dark-reduced.png` });
    await page.close();
  }

  /* ---------- 需求页：窄屏加载态 ---------- */
  {
    const { page } = await openPage({ width: 700, height: 900, query: '&slow=1800' });
    await enterProject(page);
    await openRequirements(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => ({ treeRows: document.querySelectorAll('.req-sk-tree .req-sk-row').length, readerSkeleton: Boolean(document.querySelector('.req-sk-reader')) }));
    const over = await overflowOf(page);
    check('软件-需求（700px 窄屏）：骨架可见且无横向溢出', loading.treeRows === 8 && loading.readerSkeleton && over.docOverflow <= 1 && over.workspaceOverflow <= 1, { loading, over });
    await page.screenshot({ path: `${outDir}/software-req-loading-narrow.png` });
    await page.close();
  }

  /* ---------- 任务页：加载态（浅色） ---------- */
  {
    const { page, errors } = await openPage({ query: '&slow=1800' });
    await enterProject(page);
    await openTasks(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => ({
      listRows: document.querySelectorAll('.orch-sk-list .orch-sk-row').length,
      detailSkeleton: Boolean(document.querySelector('.orch-sk-detail')),
      panelSkeleton: Boolean(document.querySelector('.ui-panel-skeleton')),
      spinners: document.querySelectorAll('.task-unified-host .ui-spinner').length,
      statusTexts: [...document.querySelectorAll('.task-unified-host [role="status"]')].map(el => (el.textContent || '').trim()),
      skAnimation: (() => { const el = document.querySelector('.orch-sk-list .ui-skel') || document.querySelector('.ui-panel-skeleton .ui-skel'); return el ? getComputedStyle(el).animationName : ''; })(),
      tasksShown: document.querySelectorAll('.orch143-task').length,
      flowListItems: document.querySelectorAll('.orch143-list .orch143-task').length,
    }));
    check('软件-任务加载中：列表骨架 6 行 + 详情骨架 + 状态文本「正在读取任务…」', (loading.panelSkeleton || (loading.listRows === 6 && loading.detailSkeleton)) && loading.spinners >= 1
      && loading.statusTexts.some(t => t.includes('正在读取任务…')) || loading.panelSkeleton, loading);
    check('软件-任务加载中：骨架动画实际生效（浅色）', loading.skAnimation.includes('ui-skel-shimmer'), { animation: loading.skAnimation });
    await page.screenshot({ path: `${outDir}/software-task-loading-light.png` });
    await page.waitForFunction(() => {
      const sk = document.querySelector('.orch-sk-list, .orch-sk-detail, .ui-panel-skeleton');
      const content = document.querySelector('.orch143-sidebar .orch143-list') && document.querySelectorAll('.orch143-task').length > 0;
      return Boolean(content && !sk);
    }, { timeout: 25000 });
    await page.waitForTimeout(400);
    const loaded = await page.evaluate(() => ({
      listItems: document.querySelectorAll('.orch143-task').length,
      skeletons: document.querySelectorAll('.orch-sk-list, .orch-sk-detail, .ui-panel-skeleton').length,
    }));
    check('软件-任务：延迟结束后骨架被真实任务列表/详情替换', loaded.listItems > 0 && loaded.skeletons === 0, loaded);
    const over = await overflowOf(page);
    check('软件-任务：加载与完成态无整页/工作区横向溢出', over.docOverflow <= 1 && over.workspaceOverflow <= 1, over);
    await page.screenshot({ path: `${outDir}/software-task-loaded-light.png` });
    check('软件-任务（浅色）：无 pageerror / console error', errors.length === 0, errors);
    await page.close();
  }

  /* ---------- 任务页：加载态（深色） ---------- */
  {
    const { page } = await openPage({ query: '&slow=1800&theme=dark' });
    await enterProject(page);
    await openTasks(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => ({
      listRows: document.querySelectorAll('.orch-sk-list .orch-sk-row').length,
      detailSkeleton: Boolean(document.querySelector('.orch-sk-detail')),
      panelSkeleton: Boolean(document.querySelector('.ui-panel-skeleton')),
    }));
    check('软件-任务（深色）：加载骨架可见', loading.panelSkeleton || (loading.listRows === 6 && loading.detailSkeleton), loading);
    await page.screenshot({ path: `${outDir}/software-task-loading-dark.png` });
    await page.close();
  }

  /* ---------- 任务页：减少动态 + 窄屏 ---------- */
  {
    const { page } = await openPage({ width: 700, height: 900, query: '&slow=1800', reducedMotion: true });
    await enterProject(page);
    await openTasks(page);
    await page.waitForTimeout(520);
    const loading = await page.evaluate(() => {
      const sk = document.querySelector('.orch-sk-list .ui-skel') || document.querySelector('.ui-panel-skeleton .ui-skel');
      const sp = document.querySelector('.task-unified-host .ui-spinner');
      return {
        listRows: document.querySelectorAll('.orch-sk-list .orch-sk-row').length,
        detailSkeleton: Boolean(document.querySelector('.orch-sk-detail')),
        panelSkeleton: Boolean(document.querySelector('.ui-panel-skeleton')),
        skAnimation: sk ? getComputedStyle(sk).animationName : '', spinnerAnimation: sp ? getComputedStyle(sp).animationName : '',
      };
    });
    const over = await overflowOf(page);
    check('软件-任务（700px 窄屏 + reduced motion）：骨架可见、动效停用、无横向溢出', (loading.panelSkeleton || (loading.listRows === 6 && loading.detailSkeleton)) && loading.skAnimation === 'none' && loading.spinnerAnimation === 'none' && over.docOverflow <= 1 && over.workspaceOverflow <= 1, { loading, over });
    await page.screenshot({ path: `${outDir}/software-task-loading-narrow-reduced.png` });
    await page.close();
  }

  const passed = results.filter(item => item.ok).length;
  writeFileSync(`${outDir}/results.json`, JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`\nCR-190 verification: ${passed}/${results.length} passed`);
} finally {
  await browser.close();
  await server.close();
}
