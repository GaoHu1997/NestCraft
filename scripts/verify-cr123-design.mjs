import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const root = path.resolve('docs/UI');
const output = path.resolve('docs/Test/screenshots/cr123-design');
await mkdir(output, { recursive: true });

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') {
      response.writeHead(204); response.end(); return;
    }
    const requested = url.pathname === '/ui/icon-sprite.svg' ? '/workbench-v4/icon-sprite.svg' : decodeURIComponent(url.pathname);
    const file = path.resolve(root, '.' + requested);
    if (!file.startsWith(root)) throw new Error('outside root');
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(body);
  } catch {
    response.writeHead(404); response.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const checks = [], errors = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
const check = (name, ok, detail = '') => { assert.ok(ok, `${name}${detail ? ': ' + detail : ''}`); checks.push({ name, ok: true, detail }); };
const shot = async name => page.screenshot({ path: path.join(output, name), fullPage: false });
const scrollProof = async (selector, label) => {
  const state = await page.locator(selector).evaluate(element => ({ top: element.scrollTop, active: element.classList.contains('scrollbar-active'), overflow: element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth }));
  check(`${label} 初始不显示滚动条`, !state.active && state.overflow, JSON.stringify(state));
  await page.locator(selector).evaluate(element => { element.scrollTop = Math.min(element.scrollHeight - element.clientHeight, element.scrollTop + 160); });
  await page.waitForTimeout(80);
  check(`${label} 实际滚动时显示滚动条`, await page.locator(selector).evaluate(element => element.classList.contains('scrollbar-active')));
  await page.waitForTimeout(800);
  check(`${label} 停止 700ms 后隐藏滚动条`, await page.locator(selector).evaluate(element => !element.classList.contains('scrollbar-active')));
};

try {
  await page.goto(origin + '/workbench-v4/index.html');
  await page.click('[data-page="knowledge"]');
  await page.waitForSelector('.kb-grid');
  check('知识库卡片为两列网格', await page.locator('.kb-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length === 2));
  const heights = await page.locator('.kb-card').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
  check('卡片高度收敛', Math.max(...heights) < 170, `height=${Math.max(...heights)}`);
  check('卡片不再提供文字图标按钮', await page.locator('.kb-card button').evaluateAll(buttons => buttons.every(button => button.textContent.trim() !== '图标')));
  const grants = await page.locator('.kb-card button', { hasText: '授权' }).allTextContents();
  check('授权文案固定', grants.length === 3 && grants.every(text => text.trim() === '授权'), grants.join('|'));
  check('重新扫描不在卡片正面', await page.locator('.kb-card button').evaluateAll(buttons => buttons.filter(button => !button.closest('.kb-card-menu')).every(button => !button.textContent.includes('重新扫描'))));
  check('删除不在卡片正面', await page.locator('.kb-card button').evaluateAll(buttons => buttons.filter(button => !button.closest('.kb-card-menu')).every(button => !button.textContent.includes('删除'))));
  await page.locator('.kb-card .kb-card-more summary').first().click();
  await page.waitForSelector('.kb-card-menu');
  const menuItems = await page.locator('.kb-card-menu').first().locator('button').allTextContents();
  check('更多菜单含编辑、重新扫描、删除', menuItems.length === 3 && menuItems[0].includes('编辑') && menuItems[1].includes('重新扫描') && menuItems[2].includes('删除'), menuItems.join('|'));
  await shot('cards-light-1440.png');
  await page.locator('[data-act="theme"]').first().click();
  await shot('cards-dark-1440.png');
  await page.locator('[data-act="theme"]').first().click();

  await page.setViewportSize({ width: 1440, height: 720 });
  await page.locator('.kb-card .kb-main').first().dblclick();
  await page.waitForSelector('.knowledge-workspace .kw-tree');
  check('双击卡片进入知识库', await page.locator('.knowledge-workspace').count() === 1);
  check('刷新目录为图标按钮', await page.locator('.kw-tree-tools button[aria-label="刷新目录"]').count() === 1);
  check('目录树不再出现空目录提示', await page.locator('.kb-docs').evaluate(element => !element.textContent.includes('空目录') && !element.querySelector('.kw-empty-folder')));
  check('工作区 Markdown 目录不再显示顶部标题', await page.locator('.knowledge-workspace .kb-toc').evaluate(element => !element.textContent.includes('本页目录')));
  check('工作区 Markdown 目录不再显示关闭按钮', await page.locator('.knowledge-workspace .kb-toc .pane-close, .knowledge-workspace .kb-toc [aria-label*="关闭目录"]').count() === 0);
  check('工作区 Markdown 目录为树', await page.locator('.knowledge-workspace .kw-toc-tree').count() === 1);
  const integratedPads = await page.locator('.knowledge-workspace .kw-toc-row').evaluateAll(rows => rows.map(row => parseFloat(getComputedStyle(row).paddingInlineStart)));
  check('工作区目录子级有缩进', Math.max(...integratedPads) > Math.min(...integratedPads), integratedPads.join(','));
  const integratedToggle = page.locator('.knowledge-workspace .kw-toc-toggle:not(.kw-toc-toggle-empty)').first();
  await integratedToggle.click();
  check('工作区父标题可折叠', await integratedToggle.getAttribute('aria-expanded') === 'false' && await page.locator('.knowledge-workspace .kw-toc-children[hidden]').count() > 0);
  await integratedToggle.click();
  check('工作区父标题可展开', await integratedToggle.getAttribute('aria-expanded') === 'true');
  await scrollProof('.kb-docs', '左侧目录');
  await page.locator('.kw-tree-tools button[aria-label="刷新目录"]').click();
  check('刷新时在目录行尾显示加载图标', await page.locator('.kw-row-state .ico').count() > 0);
  await page.waitForTimeout(850);
  check('刷新完成后加载图标消失', await page.locator('.kw-row-state').count() === 0);
  await shot('tree-light-1440.png');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/knowledge-inline-markdown/index.html');
  await page.waitForSelector('.toc-tree');
  check('Markdown 目录顶部不再显示本页目录', await page.locator('.toc').evaluate(element => !element.textContent.includes('本页目录')));
  check('Markdown 目录不再显示关闭按钮', await page.locator('.toc .sidebar-head, #sidebar-close').count() === 0);
  const levels = await page.locator('.toc-node').evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('aria-level'))));
  check('Markdown 目录按标题层级成树', levels.includes(1) && levels.includes(2), levels.join(','));
  const pads = await page.locator('.toc-row').evaluateAll(rows => rows.map(row => parseFloat(getComputedStyle(row).paddingInlineStart)));
  check('子级目录有缩进', Math.max(...pads) > Math.min(...pads), pads.join(','));
  const firstToggle = page.locator('.toc-toggle:not(.toc-toggle-empty)').first();
  await firstToggle.click();
  check('父标题可折叠', await firstToggle.getAttribute('aria-expanded') === 'false' && await page.locator('.toc-children').first().evaluate(element => element.hidden));
  await firstToggle.click();
  check('父标题可展开', await firstToggle.getAttribute('aria-expanded') === 'true');
  await shot('markdown-tree-light-1440.png');
  await page.selectOption('#scene', 'outline-long');
  await page.waitForTimeout(80);
  check('长目录提供三级缩进', await page.locator('.toc-node[aria-level="3"]').count() > 0);
  await scrollProof('.sidebar-scroll', 'Markdown 目录');
  await page.locator('#theme').click();
  await shot('markdown-tree-dark-1440.png');
  await page.locator('#theme').click();

  await page.goto(origin + '/workbench-v4/index.html?kbTreeState=error');
  await page.click('[data-page="knowledge"]');
  await page.locator('.kb-card .kb-main').first().dblclick();
  await page.waitForSelector('.knowledge-workspace .kw-tree');
  check('目录失败状态为行尾图标', await page.locator('.kw-row-state.error').count() > 0 && !(await page.locator('.kb-docs').textContent()).includes('重试'));
  await shot('tree-error-1440.png');

  check('设计页面无 JS 异常', errors.length === 0, errors.join(' | '));
} catch (error) {
  console.error(JSON.stringify({ errors, checks }, null, 2));
  throw error;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

const result = { generatedAt: new Date().toISOString(), origin, checks, errors, screenshots: ['cards-light-1440.png', 'cards-dark-1440.png', 'tree-light-1440.png', 'tree-error-1440.png', 'markdown-tree-light-1440.png', 'markdown-tree-dark-1440.png'] };
await writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ checks: checks.length, errors: errors.length, output }, null, 2));
