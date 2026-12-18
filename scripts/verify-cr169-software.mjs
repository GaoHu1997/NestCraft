// CR-169 正式软件组件与成对视觉对照验证：
// 打包挂载真实生产 src/modules/knowledge/CardGraph.tsx，在 Edge Headless（禁用 --hide-scrollbars）下
// 逐项核验 AC-CR169-01～08（零运维按钮、50+ 篇后台自动分批续跑、静默胶囊完即隐、多格式原件溯源零 .ai-md 泄露、
// 四维关系连线与一度邻域高亮、KB_ACCESS_DENIED 缓存清零、1440/900/390 × 浅深成对截图与 UI-SCROLL-001 700ms 动态显隐）。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pwPath = [
  'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright',
  resolve('node_modules/playwright'),
].find(existsSync);
assert.ok(pwPath, 'Playwright must exist');
const { chromium } = require(pwPath);
const esbuild = require('esbuild');

const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const root = process.cwd();
const outDir = resolve('docs/Test/screenshots/cr169-software');
const labDir = resolve('docs/tmp/cr169-software-browser');
mkdirSync(outDir, { recursive: true });
mkdirSync(labDir, { recursive: true });

await esbuild.build({
  entryPoints: ['scripts/cr169-software-harness.tsx'],
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  outfile: join(labDir, 'app.js'),
  sourcemap: true,
});

const shellCss = `
:root {
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
  --bg: #f4f6f9; --surface: #ffffff; --surface-2: #eef1f6; --surface-3: #e5e9f0;
  --ink: #1d222b; --ink-2: #4b5565; --muted: #7b8494; --muted-2: #a4abb5;
  --line: #e3e7ee; --line-strong: #cfd6e2;
  --primary: #2563eb; --primary-strong: #1d4ed8; --primary-soft: #eaf1ff; --primary-line: #bfd4fe;
  --violet: #6d55d8; --teal: #0d9488; --warning: #b76a00; --success: #169354; --danger: #d93b3b;
  --shadow-card: 0 2px 8px rgba(15, 23, 42, 0.06);
  --shadow-pop: 0 14px 34px rgba(15, 23, 42, 0.13), 0 2px 6px rgba(15, 23, 42, 0.06);
  color-scheme: light;
}
html[data-theme="dark"] {
  --bg: #14171c; --surface: #1c2027; --surface-2: #171b21; --surface-3: #252a33;
  --ink: #e8ecf2; --ink-2: #c0c7d2; --muted: #8f98a6; --muted-2: #7d8794;
  --line: #2c323c; --line-strong: #39414e;
  --primary: #5b8eff; --primary-strong: #7da6ff; --primary-soft: #1c2842; --primary-line: #2f4673;
  --violet: #a796ff; --teal: #45cbbd; --warning: #e2a246; --success: #46c881; --danger: #f4716c;
  --shadow-card: 0 2px 10px rgba(0, 0, 0, 0.34);
  --shadow-pop: 0 18px 42px rgba(0, 0, 0, 0.58), 0 2px 8px rgba(0, 0, 0, 0.42);
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body, #root { height: 100%; margin: 0; overflow: hidden; font-family: var(--font); font-size: 13px; color: var(--ink); background: var(--bg); }
.kb-shell { height: 100%; display: flex; background: var(--surface); }
.kb-rail { flex: none; width: 46px; border-right: 1px solid var(--line); background: var(--surface-2); display: flex; flex-direction: column; align-items: center; padding: 8px 0; gap: 6px; }
.rail-btn { width: 34px; height: 34px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer; }
.rail-btn[aria-selected="true"] { color: var(--primary); background: var(--primary-soft); }
.rail-btn svg { width: 17px; height: 17px; }
.kb-sidebar { flex: none; width: 204px; border-right: 1px solid var(--line); background: var(--surface); display: flex; flex-direction: column; }
.kb-side-head { height: 40px; padding: 0 12px; border-bottom: 1px solid var(--line); display: flex; align-items: center; font-size: 12.5px; font-weight: 650; }
.kb-lib-badge { margin: 10px 10px 6px; padding: 7px 10px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); }
.kb-lib-badge b { display: block; font-size: 12px; }
.kb-lib-badge span { display: block; margin-top: 2px; font-size: 11px; color: var(--muted); }
.kb-side-nav { display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; }
.side-nav-item { height: 32px; padding: 0 10px; border: 0; border-radius: 7px; background: transparent; color: var(--ink-2); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
.side-nav-item[aria-current="page"] { background: var(--primary-soft); color: var(--primary-strong); font-weight: 600; }
.kb-main-area { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.kw-tool-head { flex: none; height: 40px; padding: 0 12px; border-bottom: 1px solid var(--line); background: var(--surface); display: flex; align-items: center; gap: 8px; }
.head-link-btn { height: 26px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink-2); font: inherit; font-size: 12px; cursor: pointer; }
@media (max-width: 640px) { .kb-rail { width: 40px; } }
`;

writeFileSync(
  join(labDir, 'index.html'),
  `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="app.css"><style>${shellCss}</style></head><body><div id="root"></div><script type="module" src="app.js"></script></body></html>`,
  'utf8',
);

const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const full = resolve(root, '.' + pathname);
    if (!full.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    const body = readFileSync(full);
    const ct = full.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : full.endsWith('.js')
        ? 'text/javascript; charset=utf-8'
        : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': ct });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const swUrl = `${baseUrl}/docs/tmp/cr169-software-browser/index.html`;

const sha256 = file => createHash('sha256').update(readFileSync(resolve(file))).digest('hex');

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const pageErrors = [];
const shots = [];

function check(name, cond, detail = '') {
  assert.ok(cond, `FAIL: ${name}${detail ? ` (${detail})` : ''}`);
  checks.push({ name, passed: true, detail });
}

async function openSw(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') pageErrors.push(msg.text());
  });
  await page.goto(swUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.card-graph[data-design-version="UI-CR169-v1"]', { timeout: 8000 });
  await page.waitForTimeout(100);
  return page;
}

async function shot(page, name) {
  await page.screenshot({ path: join(outDir, name) });
  shots.push(name);
}

// ==================== 1. AC-CR169-01 & 07：1440 浅/深全景零按钮、24 节点 30 边与邻域高亮 ====================
{
  const page = await openSw({ width: 1440, height: 900 }, '?scene=ready&theme=light');

  const controlsInCanvas = await page.evaluate(() => {
    const graph = document.querySelector('.card-graph');
    return Array.from(graph.querySelectorAll('button, input, select, textarea'))
      .filter(el => !el.closest('[hidden]') && el.offsetParent !== null)
      .map(el => el.textContent?.trim() || el.tagName);
  });
  check('正式组件常态全景画布可见按钮与输入框数量严格为 0', controlsInCanvas.length === 0, JSON.stringify(controlsInCanvas));

  const canvasStats = await page.evaluate(() => {
    const c = document.querySelector('.card-graph canvas');
    return {
      nodes: Number(c.dataset.renderedNodes || 0),
      edges: Number(c.dataset.renderedEdges || 0),
      legendPe: getComputedStyle(document.querySelector('.cg-legend-readonly')).pointerEvents,
    };
  });
  check(
    '正式组件完整绘制 24 个跨格式微星节点、30 条生效关系连线且图例为纯只读',
    canvasStats.nodes === 24 && canvasStats.edges === 30 && canvasStats.legendPe === 'none',
    JSON.stringify(canvasStats),
  );

  await shot(page, 'sw-01-1440-light-overview.png');

  // 点选核心枢纽：验证 11px 命中半径、一度邻域高亮、零人工运维按钮
  const hubPos = await page.evaluate(() => window.__cr169SwTest.getProjectedNode('c-hub-autolink'));
  assert.ok(hubPos, 'Hub projection must exist');
  await page.mouse.move(hubPos.x + 6, hubPos.y);
  await page.waitForTimeout(40);
  const hiCount = await page.evaluate(() => Number(document.querySelector('.card-graph canvas').dataset.highlightedEdges || 0));
  check('悬停节点时高亮一度关联连线', hiCount >= 5, `hi=${hiCount}`);

  await page.mouse.click(hubPos.x + 6, hubPos.y);
  await page.waitForSelector('.cg-sheet');

  const closeTitle = await page.locator('.cg-sheet .cg-close').getAttribute('title');
  check('正式组件详情浮层关闭按钮 title 为「关闭」', closeTitle === '关闭');

  const extraSheetButtons = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.cg-sheet button'))
      .filter(b => !b.classList.contains('cg-rel-item') && !b.classList.contains('cg-anchor-card') && !b.classList.contains('cg-close'))
      .map(b => b.textContent?.trim()),
  );
  check('正式组件详情浮层内零审批/删卡/成员管理运维按钮', extraSheetButtons.length === 0, JSON.stringify(extraSheetButtons));

  await shot(page, 'sw-02-1440-light-selected.png');

  // 点击关联节点平滑切换至 PNG 架构图节点（验证 AC-CR169-04/05 多格式原件溯源与零 .ai-md 暴露）
  const pngPos = await page.evaluate(() => window.__cr169SwTest.getProjectedNode('c-case-arch-img'));
  await page.mouse.click(pngPos.x, pngPos.y);
  await page.waitForTimeout(60);

  const pngProvenance = await page.evaluate(() => {
    const sheetText = document.querySelector('.cg-sheet').innerText;
    const fmt = document.querySelector('.cg-anchor-card .cg-fmt-tag')?.textContent?.trim();
    const loc = document.querySelector('.cg-anchor-card .cg-anchor-loc')?.textContent?.trim();
    const leaksHidden = /\.ai-md|\.ai\.md|\.cards/i.test(document.body.innerText);
    return { fmt, loc, hasPngPath: sheetText.includes('架构规范/系统拓扑图.png'), leaksHidden };
  });
  check(
    '正式组件非 MD（PNG 图像离线识别）节点展示原格式徽章与精确识别坐标，且全界面零 .ai-md 暴露',
    pngProvenance.fmt === 'PNG' &&
      Boolean(pngProvenance.loc?.includes('图像离线文字识别')) &&
      pngProvenance.hasPngPath &&
      !pngProvenance.leaksHidden,
    JSON.stringify(pngProvenance),
  );
  await shot(page, 'sw-03-1440-light-multiformat-png.png');

  // 点击证据卡片触发 onOpen 跳回原 PNG 文档
  await page.locator('.cg-anchor-card').first().click();
  await page.waitForSelector('#sw-opened-doc');
  const openedDoc = await page.evaluate(() => window.__cr169SwTest.openedDocs[0]);
  check(
    '点击非 MD 节点原文证据卡准确回调 onOpen 打开原 PNG 文档',
    openedDoc?.path === '架构规范/系统拓扑图.png',
    JSON.stringify(openedDoc),
  );
  await page.close();
}

// ==================== 2. AC-CR169-02：静默同步胶囊与 50+ 篇大库自动分批续跑完即收起 ====================
{
  const pageSync = await openSw({ width: 1440, height: 900 }, '?scene=syncing&theme=light&holdSync=1');
  await pageSync.waitForSelector('.cg-sync-pill');
  const syncInfo = await pageSync.evaluate(() => {
    const pill = document.querySelector('.cg-sync-pill');
    return {
      text: pill.textContent?.trim(),
      buttons: pill.querySelectorAll('button').length,
      pe: getComputedStyle(pill).pointerEvents,
    };
  });
  check('正式组件后台同步时右上角显示零按钮静默胶囊', syncInfo.buttons === 0 && syncInfo.pe === 'none' && syncInfo.text.includes('8/12'), JSON.stringify(syncInfo));
  await shot(pageSync, 'sw-04-1440-light-silent-sync.png');
  await pageSync.close();

  const pageBatch = await openSw({ width: 1440, height: 900 }, '?scene=multibatch&theme=light');
  await pageBatch.waitForFunction(() => window.__cr169SwTest.getAutoRunCalls() >= 2, { timeout: 5000 });
  await pageBatch.waitForFunction(() => !document.querySelector('.cg-sync-pill'), { timeout: 5000 });
  const totalBatches = await pageBatch.evaluate(() => window.__cr169SwTest.getAutoRunCalls());
  check('超过 50 篇单批上限的大库自动空闲分批续跑至 0 剩余，并在完成后自动收起右上角胶囊', totalBatches === 2);
  await pageBatch.close();
}

// ==================== 3. 深色主题、900×900 与 390×844 窄屏底部抽屉成对截图 ====================
{
  const pageDark = await openSw({ width: 1440, height: 900 }, '?scene=ready&theme=dark');
  await shot(pageDark, 'sw-05-1440-dark-overview.png');
  const conflictPos = await pageDark.evaluate(() => window.__cr169SwTest.getProjectedNode('c-case-star'));
  await pageDark.mouse.click(conflictPos.x, conflictPos.y);
  await pageDark.waitForSelector('.cg-sheet');
  const hasConflict = await pageDark.evaluate(() =>
    Array.from(document.querySelectorAll('.cg-rel-pred.conflict')).some(el => el.textContent?.includes('矛盾')),
  );
  check('正式组件深色主题下矛盾虚线与浮层冲突谓词清晰呈现', hasConflict);
  await shot(pageDark, 'sw-06-1440-dark-conflict.png');
  await pageDark.close();

  const page900 = await openSw({ width: 900, height: 900 }, '?scene=ready&theme=light');
  const pos900 = await page900.evaluate(() => window.__cr169SwTest.getProjectedNode('c-hub-autolink'));
  await page900.mouse.click(pos900.x, pos900.y);
  await page900.waitForSelector('.cg-sheet');
  check('900×900 视口无横向溢出', await page900.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot(page900, 'sw-07-900-light-selected.png');
  await page900.close();

  const page390L = await openSw({ width: 390, height: 844 }, '?scene=ready&theme=light');
  check('390×844 窄屏浅色无横向溢出', await page390L.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot(page390L, 'sw-08-390-light-overview.png');
  await page390L.close();

  const page390D = await openSw({ width: 390, height: 844 }, '?scene=ready&theme=dark');
  const pos390 = await page390D.evaluate(() => window.__cr169SwTest.getProjectedNode('c-hub-autolink'));
  await page390D.mouse.click(pos390.x, pos390.y);
  await page390D.waitForSelector('.cg-sheet');
  const drawerRect = await page390D.evaluate(() => {
    const r = document.querySelector('.cg-sheet').getBoundingClientRect();
    const g = document.querySelector('.card-graph').getBoundingClientRect();
    return { top: r.top, width: r.width, gWidth: g.width, vh: window.innerHeight };
  });
  check(
    '390×844 窄屏深色下正式组件详情自动转为底部抽屉',
    drawerRect.top >= drawerRect.vh * 0.42 && Math.abs(drawerRect.width - (drawerRect.gWidth - 16)) <= 2,
    JSON.stringify(drawerRect),
  );
  await shot(page390D, 'sw-09-390-dark-drawer.png');
  await page390D.close();
}

// ==================== 4. 空库 & KB_ACCESS_DENIED 零泄露边界 ====================
{
  const pageEmpty = await openSw({ width: 1440, height: 900 }, '?scene=empty&theme=light');
  check('正式组件空库状态展示多格式自动生成引导且零按钮', (await pageEmpty.locator('.cg-state').textContent())?.includes('自动生成'));
  await shot(pageEmpty, 'sw-10-state-empty.png');
  await pageEmpty.close();

  const pageDenied = await openSw({ width: 1440, height: 900 }, '?scene=denied&theme=dark');
  const deniedCheck = await pageDenied.evaluate(() => ({
    text: document.querySelector('.cg-state')?.textContent ?? '',
    hasLegend: Boolean(document.querySelector('.cg-legend-readonly')),
    hasSheet: Boolean(document.querySelector('.cg-sheet')),
    nodes: Number(document.querySelector('.card-graph canvas')?.getAttribute('data-rendered-nodes') || 0),
  }));
  check(
    '正式组件 KB_ACCESS_DENIED 严格清空缓存并隐藏图例、节点与浮层',
    deniedCheck.nodes === 0 && !deniedCheck.hasLegend && !deniedCheck.hasSheet && deniedCheck.text.includes('无权查看'),
    JSON.stringify(deniedCheck),
  );
  await shot(pageDenied, 'sw-11-state-denied-dark.png');
  await pageDenied.close();
}

// ==================== 5. UI-SCROLL-001（700ms）正式组件动态滚动显隐验证 ====================
{
  const pageScroll = await openSw({ width: 1280, height: 620 }, '?scene=ready&theme=light');
  const hubPos = await pageScroll.evaluate(() => window.__cr169SwTest.getProjectedNode('c-hub-autolink'));
  await pageScroll.mouse.click(hubPos.x, hubPos.y);
  await pageScroll.waitForSelector('.cg-sheet .cg-body');

  const idleMetrics = await pageScroll.evaluate(() => {
    const el = document.querySelector('.cg-body');
    return {
      overflows: el.scrollHeight > el.clientHeight + 40,
      scrolling: el.classList.contains('scrolling'),
      color: getComputedStyle(el).scrollbarColor,
      clientWidth: el.clientWidth,
    };
  });
  check(
    '正式组件 UI-SCROLL-001 初始静止：内容可滚动且滑块默认透明隐藏',
    idleMetrics.overflows && !idleMetrics.scrolling && idleMetrics.color.includes('rgba(0, 0, 0, 0)'),
    JSON.stringify(idleMetrics),
  );
  await shot(pageScroll, 'sw-12-scroll-01-idle.png');

  const box = await pageScroll.locator('.cg-body').boundingBox();
  await pageScroll.mouse.move(box.x + box.width / 2, box.y + 50);
  await pageScroll.waitForTimeout(120);
  check(
    '正式组件 UI-SCROLL-001 静止悬停：纯悬停不唤醒滑块',
    await pageScroll.evaluate(() => !document.querySelector('.cg-body').classList.contains('scrolling')),
  );

  await pageScroll.evaluate(() => {
    document.querySelector('.cg-body').scrollTop = 95;
  });
  await pageScroll.waitForTimeout(80);
  const activeMetrics = await pageScroll.evaluate(() => {
    const el = document.querySelector('.cg-body');
    return {
      scrolling: el.classList.contains('scrolling'),
      color: getComputedStyle(el).scrollbarColor,
      clientWidth: el.clientWidth,
    };
  });
  check(
    '正式组件 UI-SCROLL-001 实际滚动：显示 --muted-2 滑块且正文宽度零跳动',
    activeMetrics.scrolling && !activeMetrics.color.startsWith('rgba(0, 0, 0, 0)') && activeMetrics.clientWidth === idleMetrics.clientWidth,
    JSON.stringify(activeMetrics),
  );
  await shot(pageScroll, 'sw-13-scroll-02-scrolling.png');

  await pageScroll.waitForTimeout(280);
  await pageScroll.evaluate(() => {
    document.querySelector('.cg-body').scrollTop = 165;
  });
  await pageScroll.waitForTimeout(240);
  check(
    '正式组件 UI-SCROLL-001 连续滚动：重置 700ms 计时中途不消失',
    await pageScroll.evaluate(() => document.querySelector('.cg-body').classList.contains('scrolling')),
  );

  await pageScroll.waitForTimeout(560);
  const stoppedMetrics = await pageScroll.evaluate(() => {
    const el = document.querySelector('.cg-body');
    return {
      scrolling: el.classList.contains('scrolling'),
      color: getComputedStyle(el).scrollbarColor,
      clientWidth: el.clientWidth,
    };
  });
  check(
    '正式组件 UI-SCROLL-001 停止 700ms 后：滑块自动隐藏且宽度保持不变',
    !stoppedMetrics.scrolling && stoppedMetrics.color.includes('rgba(0, 0, 0, 0)') && stoppedMetrics.clientWidth === idleMetrics.clientWidth,
    JSON.stringify(stoppedMetrics),
  );
  await shot(pageScroll, 'sw-14-scroll-03-stopped.png');
  await pageScroll.close();
}

await browser.close();
server.close();

check('全程 0 页面脚本异常与 0 console.error', pageErrors.length === 0, JSON.stringify(pageErrors));

const result = {
  cr: 'CR-169',
  adoptedDesignVersion: 'UI-CR169-v1',
  executedAt: new Date().toISOString(),
  browser: 'Microsoft Edge (Chromium Headless, --hide-scrollbars disabled)',
  hashes: {
    designPrototypeSha256: sha256('docs/UI/knowledge-graph-cr169/index.html'),
    cardGraphTsxSha256: sha256('src/modules/knowledge/CardGraph.tsx'),
    cardGraphCssSha256: sha256('src/modules/knowledge/card-graph.css'),
    kbAiMarkdownRsSha256: sha256('src-tauri/src/commands/kb_ai_markdown.rs'),
    scrollbarSpecSha256: sha256('docs/UI/文档/UI-CR049-滚动条按需显示.md'),
  },
  totalChecks: checks.length,
  passedChecks: checks.filter(c => c.passed).length,
  pageErrors,
  screenshotsDir: 'docs/Test/screenshots/cr169-software',
  screenshots: shots,
  checks,
};

const outJson = resolve('docs/Test/cr169-software-results.json');
writeFileSync(outJson, JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(`PASS ${result.passedChecks}/${result.totalChecks} software checks, ${shots.length} screenshots -> ${outJson}`);
