// CR-157 设计验证：检查 UI-CR157-v1 可操作原型的场景、交互、主题、窄屏与 UI-SCROLL-001 动态滚动。
// 只读取/操作 docs/UI 设计资源，不触碰正式软件源码。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr157-design');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=settings-plugins';

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [];
const errors = [];
const check = (name, cond) => { assert.ok(cond, `FAIL: ${name}`); checks.push(name); };

async function newPage(viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl, { waitUntil: 'load' });
  await page.waitForSelector('.plug-card', { timeout: 8000 });
  return page;
}

const page = await newPage();

// 1. 入口跳转与默认「全部」Tab
const cardsDefault = await page.locator('.plug-card').count();
check('唯一入口 design=settings-plugins 渲染 2 张插件卡片', cardsDefault === 2);
const activeTab = await page.locator('.plug-tab[aria-selected="true"]').getAttribute('data-tab');
check('默认选中「全部」Tab', activeTab === 'all');
const counts = await page.evaluate(() => ({
  installed: document.querySelector('#count-installed').textContent,
  available: document.querySelector('#count-available').textContent,
  all: document.querySelector('#count-all').textContent,
}));
check('Tab 计数为 1 / 1 / 2', counts.installed === '1' && counts.available === '1' && counts.all === '2');
check('卡片含官方 ONLYOFFICE 三色叠片 SVG', await page.locator('.plug-card .plug-logo.onlyoffice svg path').count() === 3);
check('卡片含 BGE 向量标识 SVG', await page.locator('.plug-card .plug-logo.bge svg').count() === 1);
check('默认卡片包含「支持 GitHub 加速」标签', await page.locator('.plug-card .plug-tag.accel').first().textContent().then(t => t.includes('GitHub 加速')));
check('左侧导航有 7 项且「插件」激活', await page.locator('.set-nav-btn').count() === 7 && await page.locator('.set-nav-btn.active').textContent().then(t => t.includes('插件')));
await page.screenshot({ path: join(outDir, '01-default-light.png') });

// 2. Tab 筛选交互
await page.locator('.plug-tab[data-tab="installed"]').click();
check('已安装 Tab 仅显示 ONLYOFFICE 1 张卡', await page.locator('.plug-card').count() === 1 && await page.locator('.plug-card h3').textContent() === 'ONLYOFFICE');
await page.screenshot({ path: join(outDir, '02-installed-tab.png') });

await page.locator('.plug-tab[data-tab="available"]').click();
check('未安装 Tab 仅显示 BGE 1 张卡', await page.locator('.plug-card').count() === 1 && await page.locator('.plug-card h3').textContent() === 'BGE 语义模型');
await page.screenshot({ path: join(outDir, '03-available-tab.png') });

// 3. 搜索与空态
await page.locator('.plug-tab[data-tab="all"]').click();
await page.locator('#plug-search').fill('latex');
await page.waitForTimeout(100);
check('搜索无匹配展示空态', await page.locator('#plug-empty').isVisible() && await page.locator('#plug-grid').isHidden());
await page.locator('#clear-search-btn').click();
check('清除搜索后恢复 2 张卡片', await page.locator('.plug-card').count() === 2);

// 4. 详情抽屉（已安装）
await page.locator('.plug-card[data-open-detail="onlyoffice"]').hover();
await page.locator('.plug-card[data-open-detail="onlyoffice"] .btn', { hasText: '详情' }).click();
await page.waitForSelector('#drawer-backdrop:not([hidden]) .plug-drawer');
check('点击详情打开设置弹窗内嵌抽屉', await page.locator('.plug-drawer').isVisible());
const drawerText = await page.locator('.plug-drawer').textContent();
check('详情展示下载源与 GitHub 加速策略', drawerText.includes('下载源与加速策略') && drawerText.includes('同软件更新加速') && drawerText.includes('github-proxy.lixxing.top'));
check('详情展示能力概览与组件许可信息', drawerText.includes('能力与影响范围') && drawerText.includes('AGPL-3.0') && drawerText.includes('Logo 归属'));
// 停止与重启
await page.locator('[data-detail-action="stop"]').click();
check('停止文档服务后状态变为已停止', await page.locator('.plug-drawer .plug-badge').getAttribute('data-state') === 'stopped');
await page.locator('[data-detail-action="start"]').click();
check('启动文档服务后状态恢复 ready', await page.locator('.plug-drawer .plug-badge').getAttribute('data-state') === 'ready');
// 卸载确认与取消
await page.locator('[data-detail-action="ask-remove"]').click();
check('点击卸载展示详情内联确认', await page.locator('.plug-confirm').isVisible());
await page.locator('[data-detail-action="cancel-remove"]').click();
check('取消卸载后保持已安装', await page.locator('.plug-drawer .plug-badge').getAttribute('data-state') === 'ready');
await page.screenshot({ path: join(outDir, '04-detail-installed.png') });
await page.locator('#drawer-close').click();
check('关闭详情后回到列表', await page.locator('.plug-drawer').count() === 0);

// 5. 下载中场景与 GitHub 加速展示
await page.locator('#scene-select').selectOption('detail-downloading');
await page.waitForSelector('.plug-drawer .plug-download-box');
const dlText = await page.locator('.plug-drawer').textContent();
check('下载中详情显示 46% 进度与加速镜像线路', dlText.includes('46%') && dlText.includes('GitHub 加速镜像（github-proxy.lixxing.top）'));
check('下载中卡片内联进度条存在', await page.locator('.plug-card .plug-card-progress').isVisible());
check('下载中任务角标显示 1', await page.locator('#nav-plugin-badge').textContent() === '1');
await page.screenshot({ path: join(outDir, '05-detail-downloading.png') });

// 6. 失败与重试场景
await page.locator('#scene-select').selectOption('detail-error');
await page.waitForSelector('.plug-drawer .plug-card-error');
check('失败场景显示已尝试 4 个源及重试按钮', await page.locator('.plug-drawer .plug-card-error').textContent().then(t => t.includes('4 个源')) && await page.locator('.plug-drawer [data-detail-action="install"]').isVisible());
await page.screenshot({ path: join(outDir, '06-detail-error.png') });

// 7. 点击安装 → 下载 → 自动就绪（演示流程）
await page.locator('#drawer-backdrop .btn', { hasText: '关闭' }).click();
await page.locator('#scene-select').selectOption('installed-tab');
check('切换已安装 Tab 只显示 ONLYOFFICE', await page.locator('.plug-card').count() === 1);
await page.locator('.plug-tab[data-tab="available"]').click();
await page.locator('[data-card-action="install"]').click();
await page.waitForSelector('.plug-card .plug-card-progress');
check('点击立即安装进入下载中并显示进度', await page.locator('.plug-card .plug-badge').getAttribute('data-state') === 'downloading');
await page.waitForFunction(() => document.querySelector('#count-installed')?.textContent === '2', null, { timeout: 8000 });
check('演示下载完成后已安装计数变为 2', await page.evaluate(() => document.querySelector('#count-installed').textContent) === '2');
await page.locator('.plug-tab[data-tab="all"]').click();
check('演示下载完成后 BGE 变为已就绪', await page.locator('.plug-card[data-open-detail="model"] .plug-badge').getAttribute('data-state') === 'ready');

// 8. 知识库联动视图：原插件栏已移除，缺失态跳转设置
await page.locator('#scene-select').selectOption('kb-handoff');
await page.waitForSelector('#kb-handoff-shell:not([hidden])');
const railLabels = await page.locator('.kb-rail .kb-rail-btn').allTextContents();
check('知识库左轨只剩「目录 / 管理」，无「插件」', railLabels.length === 2 && railLabels.every(t => !t.includes('插件')) && railLabels[0].includes('目录') && railLabels[1].includes('管理'));
await page.screenshot({ path: join(outDir, '07-kb-handoff.png') });
await page.locator('#kb-jump-settings').click();
await page.waitForSelector('#settings-modal:not([hidden]) .plug-drawer');
check('缺失态点击「前往设置 → 插件」打开设置并定位 ONLYOFFICE 详情', await page.locator('.plug-drawer h3').first().textContent().then(t => t.includes('ONLYOFFICE')));

// 9. UI-SCROLL-001 动态滚动显隐（列表容器与抽屉容器）
async function scrollbarProbe(selector) {
  const result = await page.evaluate(async (sel) => {
    const el = document.querySelector(sel);
    if (!el) return { error: 'missing ' + sel };
    el.scrollTop = 0;
    await new Promise(r => setTimeout(r, 850));
    const color = () => getComputedStyle(el).scrollbarColor;
    const rest = { active: el.classList.contains('scrollbar-active'), color: color() };
    el.dispatchEvent(new Event('scroll', { bubbles: false }));
    await new Promise(r => requestAnimationFrame(r));
    const during = { active: el.classList.contains('scrollbar-active'), color: color() };
    el.scrollTop = 12;
    el.dispatchEvent(new Event('scroll', { bubbles: false }));
    await new Promise(r => setTimeout(r, 350));
    const continuous = { active: el.classList.contains('scrollbar-active') };
    el.dispatchEvent(new Event('mouseenter'));
    el.dispatchEvent(new Event('mouseover'));
    await new Promise(r => setTimeout(r, 500));
    const idle = { active: el.classList.contains('scrollbar-active'), color: color() };
    return { rest, during, continuous, idle };
  }, selector);
  return result;
}

// 抽屉滚动容器应有溢出，滚动可测。先在抽屉里滚动到中间确认溢出。
const drawerScrollable = await page.evaluate(() => { const el = document.querySelector('.plug-drawer-scroll'); return el.scrollHeight > el.clientHeight; });
check('详情抽屉正文容器内容溢出可滚动', drawerScrollable);
const sbDrawer = await scrollbarProbe('.plug-drawer-scroll');
check('抽屉滚动条初始隐藏（transparent）', sbDrawer.rest.active === false && /transparent|rgba\(0, 0, 0, 0\)/.test(sbDrawer.rest.color));
check('抽屉实际滚动时显示', sbDrawer.during.active === true);
check('抽屉连续滚动期间保持显示', sbDrawer.continuous.active === true);
check('抽屉停止约 700ms 后隐藏（850ms 采样）', sbDrawer.idle.active === false);
await page.locator('#drawer-close').click();

// 强制给列表制造溢出以验证列表滚动容器（窄屏视口）
await page.setViewportSize({ width: 390, height: 844 });
await page.locator('#scene-select').selectOption('narrow');
await page.waitForTimeout(150);
const narrowOverflow = await page.evaluate(() => ({
  docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  modalW: document.querySelector('.set-modal').getBoundingClientRect().width,
  cards: document.querySelectorAll('.plug-card').length,
  gridCols: getComputedStyle(document.querySelector('.plug-grid')).gridTemplateColumns.split(' ').length,
}));
check('390px 窄屏无页面横向溢出且卡片单列', !narrowOverflow.docOverflow && narrowOverflow.cards === 2 && narrowOverflow.gridCols === 1);
await page.screenshot({ path: join(outDir, '08-narrow-390.png') });
await page.locator('.plug-card[data-open-detail="onlyoffice"]').click();
await page.waitForTimeout(120);
const narrowDrawer = await page.evaluate(() => ({ w: Math.round(document.querySelector('.plug-drawer')?.getBoundingClientRect().width || 0), ws: Math.round(document.querySelector('.plug-workspace')?.getBoundingClientRect().width || 0), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }));
check('390px 窄屏详情抽屉铺满插件工作区且无横向溢出', narrowDrawer.w === narrowDrawer.ws && narrowDrawer.w >= 320 && !narrowDrawer.overflow);
await page.screenshot({ path: join(outDir, '09-narrow-drawer.png') });

// 10. 深色主题
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('#scene-select').selectOption('dark');
await page.waitForTimeout(120);
check('深色主题 data-theme=dark 生效', await page.evaluate(() => document.documentElement.getAttribute('data-theme') === 'dark'));
await page.screenshot({ path: join(outDir, '10-dark.png') });

// 汇总设计资源 hash
const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex').toUpperCase();
const resources = {
  'index.html': hash('docs/UI/settings-plugins-cr157/index.html'),
  'plugins.css': hash('docs/UI/settings-plugins-cr157/plugins.css'),
  'plugins.js': hash('docs/UI/settings-plugins-cr157/plugins.js'),
  '仿真原型UI.html': hash('docs/UI/仿真原型UI.html'),
};

const report = {
  task: 'CR-157 / UI-CR157-v1 设计验证',
  time: new Date().toISOString(),
  browser: browser.version(),
  viewport: '1440x900; 390x844',
  entry: 'docs/UI/仿真原型UI.html?design=settings-plugins',
  checksPassed: checks.length,
  checks,
  pageErrors: errors,
  resourcesSha256: resources,
  notVerified: '本报告仅验证设计资源本身；未修改正式软件源码，软件对照、真实 Tauri/后端下载与用户验收未执行。',
};
writeFileSync('docs/Test/cr157-design-results.json', JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(`CR-157 设计检查 ${checks.length}/${checks.length} 通过；pageErrors=${errors.length}`);

await browser.close();
assert.equal(errors.length, 0, 'no page errors allowed: ' + errors.join('; '));
