import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const entry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href;
const evidence = path.resolve('docs/Test/screenshots/cr227-design');
fs.mkdirSync(evidence, { recursive: true });
const checks = [], failures = [];
const check = (name, cond, detail = '') => {
  if (cond) checks.push(name); else failures.push(`${name} ${detail}`);
  console.log((cond ? '通过：' : '失败：') + name + (cond ? '' : ' ' + detail));
};
const browser = await chromium.launch({ channel: 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
async function go(extra = {}, viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  const u = new URL(entry); u.searchParams.set('design', 'orchestration'); u.searchParams.set('project', 'PRJ-1042');
  for (const [k, v] of Object.entries({ fresh: '1', ...extra })) if (v !== null) u.searchParams.set(k, v);
  await page.goto(u.href);
  await page.waitForFunction(() => window.CR143);
  await page.waitForTimeout(160);
}
async function shot(name, options = {}) { await page.screenshot({ path: path.join(evidence, name + '.png'), ...options }); }
const css = (sel, prop) => page.evaluate(([s, p]) => { const e = document.querySelector(s); return e ? getComputedStyle(e)[p] : null; }, [sel, prop]);
const rect = sel => page.evaluate(s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null; }, sel);
const tplRows = () => page.evaluate(() => [...document.querySelectorAll('.tpl-line[data-tpl]')].map(e => ({ id: e.dataset.tpl, buttons: e.querySelectorAll('button').length, hasMore: !!e.querySelector('.tpl-more'), moreOpacity: e.querySelector('.tpl-more') ? getComputedStyle(e.querySelector('.tpl-more')).opacity : null, height: e.getBoundingClientRect().height, width: e.getBoundingClientRect().width })));

/* A. 模板管理 ⋯ 固定显示（默认不依赖悬浮/聚焦/展开） */
await go({ scene: 'templates' });
await shot('01-templates-light-rest');
const rows0 = await tplRows();
check('A01 模板列表 6 行每行仅一个 ⋯ 且默认（未悬浮未聚焦）opacity 为 1', rows0.length === 6 && rows0.every(r => r.buttons === 1 && r.hasMore && r.moreOpacity === '1'), JSON.stringify(rows0));
const moreBox = await rect('.tpl-line[data-tpl] .tpl-more');
check('A02 ⋯ 尺寸 26×26 且位于操作列右对齐', Math.abs(moreBox.width - 26) < 0.6 && Math.abs(moreBox.height - 26) < 0.6 && await page.evaluate(() => { const row = document.querySelector('.tpl-line[data-tpl]'), more = row.querySelector('.tpl-more'), r = row.getBoundingClientRect(), m = more.getBoundingClientRect(); return m.right <= r.right && m.right >= r.right - 20; }), JSON.stringify(moreBox));
const restBg = await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'backgroundColor');
const restRowBg = await css('.tpl-line[data-tpl="builtin-forward"]', 'backgroundColor');
await page.locator('.tpl-line[data-tpl="builtin-forward"]').hover(); await page.waitForTimeout(120);
const hoverRowBg = await css('.tpl-line[data-tpl="builtin-forward"]', 'backgroundColor');
const rowsHover = await tplRows();
check('A03 悬浮行后 ⋯ 保持显示且行出现悬浮浅底反馈', rowsHover.every(r => r.moreOpacity === '1') && hoverRowBg !== restRowBg, JSON.stringify({ restRowBg, hoverRowBg }));
await page.locator('.tpl-line[data-tpl="builtin-forward"] .tpl-more').hover(); await page.waitForTimeout(120);
const hoverBg = await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'backgroundColor');
check('A03b 悬浮 ⋯ 按钮本身有浅底/边框反馈且仍可见', hoverBg !== restBg && await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'opacity') === '1', JSON.stringify({ restBg, hoverBg }));
check('A04 悬浮不改变行尺寸', rowsHover.every((r, i) => Math.abs(r.height - rows0[i].height) < 0.5 && Math.abs(r.width - rows0[i].width) < 0.5));
await shot('02-templates-light-hover');
await page.mouse.move(1000, 700); await page.waitForTimeout(120);
check('A05 移出后 ⋯ 仍固定显示（不再隐藏）', (await tplRows()).every(r => r.moreOpacity === '1'));
await page.locator('.tpl-line[data-tpl="builtin-forward"] .tpl-more').focus(); await page.waitForTimeout(80);
check('A06 键盘聚焦 ⋯ 可见且聚焦轮廓可见', await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'opacity') === '1' && await page.locator('.tpl-line[data-tpl="builtin-forward"] .tpl-more').evaluate(el => { const s = getComputedStyle(el); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1; }));
await page.locator('.tpl-line[data-tpl="builtin-forward"] .tpl-more').click(); await page.waitForTimeout(100);
const menuLabels = await page.evaluate(() => [...document.querySelectorAll('.tpl-menu [role="menuitem"]')].map(e => e.innerText.trim()));
check('A07 菜单仍为查看/编辑/复制/删除四项且展开时 ⋯ 保持显示', JSON.stringify(menuLabels) === JSON.stringify(['◉ 查看模板', '✎ 编辑模板', '⧉ 复制模板', '✕ 删除模板']) || (menuLabels.length === 4 && menuLabels[0].includes('查看模板') && menuLabels[1].includes('编辑模板') && menuLabels[2].includes('复制模板') && menuLabels[3].includes('删除模板')), JSON.stringify(menuLabels));
check('A08 菜单展开 aria-expanded=true 且 ⋯ opacity 1', await page.locator('.tpl-line[data-tpl="builtin-forward"] .tpl-more').getAttribute('aria-expanded') === 'true' && await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'opacity') === '1');
await shot('03-templates-light-menu');
await page.keyboard.press('Escape'); await page.waitForTimeout(90);
check('A09 Escape 关闭菜单并回焦 ⋯，⋯ 仍固定显示', await page.locator('.tpl-menu').count() === 0 && await page.evaluate(() => document.activeElement?.classList.contains('tpl-more')) && (await tplRows()).every(r => r.moreOpacity === '1'));
await page.mouse.move(1000, 700); await page.waitForTimeout(100);
check('A10 菜单关闭后无悬浮 ⋯ 仍固定显示', await css('.tpl-line[data-tpl="builtin-forward"] .tpl-more', 'opacity') === '1' && await css('.tpl-line[data-tpl="tpl-project-delivery"] .tpl-more', 'opacity') === '1');

/* B. 主题、宽度与溢出 */
await go({ scene: 'templates', theme: 'dark' });
await shot('04-templates-dark-rest');
check('B01 深色主题下 ⋯ 固定显示且颜色可辨', (await tplRows()).every(r => r.moreOpacity === '1') && await css('.tpl-line[data-tpl] .tpl-more', 'color') !== await css('.tpl-line[data-tpl]', 'backgroundColor'));
await go({ scene: 'templates' }, { width: 1100, height: 700 });
await shot('05-templates-1100');
check('B02 1100 宽模板列表 ⋯ 固定显示且无横向溢出', (await tplRows()).every(r => r.moreOpacity === '1') && await page.evaluate(() => document.querySelector('.templates').scrollWidth <= document.querySelector('.templates').clientWidth + 1));
await go({ scene: 'templates' }, { width: 390, height: 844 });
await shot('06-templates-390');
check('B03 390 宽模板列表 ⋯ 固定显示、无横向溢出', (await tplRows()).every(r => r.moreOpacity === '1') && await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.querySelector('.templates').scrollWidth <= document.querySelector('.templates').clientWidth + 1));

/* C. 节点输出按需读取：加载态 / 失败态（run-node-loading / run-node-error） */
await go({ scene: 'run-node-loading' });
await page.locator('.popover-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(80);
await shot('07-run-node-loading');
const loadingText = await page.locator('.popover-body').innerText();
check('C01 节点输出读取中显示「正在读取节点输出…」且不显示「尚未生成结果」或输出卡', loadingText.includes('正在读取节点输出…') && !loadingText.includes('尚未生成结果') && !loadingText.includes('本次未生成结果') && await page.locator('.popover-body [role="status"]').count() === 1 && await page.locator('.popover .file-card').count() === 0, loadingText.slice(0, 300));
const loadingFoot = await page.locator('.popover-foot').innerText();
check('C02 读取中底部显示「正在读取节点详情…」且不显示查看会话按钮', loadingFoot.includes('正在读取节点详情…') && await page.locator('.popover-foot [data-action="session"]').count() === 0 && await page.locator('.popover-foot').getAttribute('data-detail-state') === null, loadingFoot);
const loadingMeta = await page.locator('.popover-body .info-grid').innerText();
check('C03 读取中仍显示节点配置摘要（CLI/模型/提示词）', loadingMeta.includes('CLI') && loadingMeta.includes('模型') && (await page.locator('.popover-body .prompt-preview').count()) === 1);
await go({ scene: 'run-node-error' });
await page.locator('.popover-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(80);
await shot('08-run-node-error');
const errorText = await page.locator('.popover-body').innerText();
check('C04 读取失败显示告警「节点输出读取失败」与重试按钮，不伪装成无输出', errorText.includes('节点输出读取失败') && await page.locator('.popover-body [role="alert"] [data-action="retry-node-detail"]').count() === 1 && !errorText.includes('尚未生成结果'), errorText.slice(0, 300));
const errorFoot = await page.locator('.popover-foot').innerText();
check('C05 失败态底部提示节点详情读取失败并可重试', errorFoot.includes('节点详情读取失败') && await page.locator('.popover-foot [data-action="retry-node-detail"]').count() === 1, errorFoot);
await page.locator('.popover-body [data-action="retry-node-detail"]').click(); await page.waitForTimeout(120);
await page.locator('.popover-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(60);
check('C06 点击重试后进入读取中状态', (await page.locator('.popover-body').innerText()).includes('正在读取节点输出…') && await page.locator('.popover-body [role="alert"]').count() === 0);
await shot('09-run-node-retry-loading');

/* D. 既有运行列表与节点浮层回归 */
await go({ scene: 'run-list' });
check('D01 运行记录列表回归仍可用（10 条夹具与详情入口）', await page.locator('.run-line[data-run-row]').count() === 10 && await page.locator('.run-detail-btn').count() === 10);
await go({ scene: 'run-node-loading', theme: 'dark' });
await shot('10-run-node-loading-dark');
check('D02 深色主题加载态沿用告警/提示颜色可读', (await page.locator('.popover-body').innerText()).includes('正在读取节点输出…'));

/* E. 资源指纹与页面异常 */
const hashes = {};
for (const file of ['docs/UI/orchestration-cr143/index.html', 'docs/UI/orchestration-cr143/app.js', 'docs/UI/orchestration-cr143/cr227.css']) hashes[file] = crypto.createHash('sha256').update(fs.readFileSync(path.resolve(file))).digest('hex').toUpperCase();
check('E01 无页面异常或控制台错误', errors.length === 0, errors.join(' | '));
check('E02 资源指纹已记录', Object.values(hashes).every(Boolean));

const summary = { total: checks.length + failures.length, passed: checks.length, failed: failures.length, failures, hashes, screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort() };
fs.writeFileSync(path.resolve('docs/Test/cr227-design-results.json'), JSON.stringify(summary, null, 2));
console.log(`\n结果：${summary.passed}/${summary.total} 通过，失败 ${summary.failed}，截图 ${summary.screenshots.length} 张`);
await browser.close();
if (failures.length) process.exit(1);
