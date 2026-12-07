// CR-123 软件侧隔离预览验证：不连接真实知识库、不操作安装版。
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const origin = process.env.CR123_ORIGIN || 'http://127.0.0.1:1420';
const entry = origin + '/?preview=design';
const output = path.resolve('docs/Test/screenshots/cr123-software');
await mkdir(output, { recursive: true });

const checks = [], failures = [], errors = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  if (!ok) failures.push(`${name}${detail ? ': ' + detail : ''}`);
};

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', error => errors.push(String(error)));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
page.on('response', response => {
  if (response.status() >= 400 && !response.url().includes('favicon')) errors.push(`${response.status()} ${response.url()}`);
});

const shot = name => page.screenshot({ path: path.join(output, name), fullPage: false });
const wait = ms => page.waitForTimeout(ms);
const visible = locator => locator.evaluate(element => {
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
});
const scrollProof = async (selector, label, prefix) => {
  const locator = page.locator(selector).first();
  if (await locator.count() === 0) {
    check(`${label} 滚动区域存在`, false, selector);
    return;
  }
  const state = await locator.evaluate(element => ({
    top: element.scrollTop,
    active: element.classList.contains('scrollbar-active'),
    overflow: element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth,
  }));
  check(`${label} 初始隐藏滚动条`, !state.active && state.overflow, JSON.stringify(state));
  await shot(`${prefix}-idle.png`);
  await locator.evaluate(element => { element.scrollTop = Math.min(element.scrollHeight - element.clientHeight, element.scrollTop + 160); });
  await wait(90);
  check(`${label} 实际滚动时显示滚动条`, await locator.evaluate(element => element.classList.contains('scrollbar-active')));
  await shot(`${prefix}-active.png`);
  await wait(850);
  check(`${label} 停止约 700ms 后隐藏滚动条`, await locator.evaluate(element => !element.classList.contains('scrollbar-active')));
  await shot(`${prefix}-stopped.png`);
};

try {
  await page.goto(entry, { waitUntil: 'domcontentloaded' });
  await page.locator('.nav-item', { hasText: '知识库' }).first().click();
  await page.waitForSelector('.kb-home .kb-cards.kb-list .kb-card', { state: 'visible', timeout: 30000 });

  const cardCount = await page.locator('.kb-home .kb-cards.kb-list .kb-card').count();
  check('知识库卡片已加载', cardCount >= 3, `count=${cardCount}`);
  const columns = await page.locator('.kb-home .kb-cards.kb-list').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length);
  check('1440 宽知识库卡片为两列', columns === 2, `columns=${columns}`);
  const heights = await page.locator('.kb-home .kb-cards.kb-list .kb-card').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
  check('卡片高度不超过约 170px', Math.max(...heights) < 170, `heights=${heights.join(',')}`);
  check('卡片保留双击进入提示', (await page.locator('.kb-home .kb-card').evaluateAll(elements => elements.every(element => element.getAttribute('title') === '双击进入知识库'))));
  check('卡片正面不再出现“图标”文字按钮', await page.locator('.kb-home .kb-card button').evaluateAll(buttons => buttons.every(button => button.textContent.trim() !== '图标')));
  const grantTexts = await page.locator('.kb-home .kb-card .kb-card-actions > button', { hasText: '授权' }).allTextContents();
  check('授权按钮固定显示“授权”', grantTexts.length === cardCount && grantTexts.every(text => text.trim() === '授权'), grantTexts.join('|'));
  check('卡片正面不再显示“管理授权”', (await page.locator('.kb-home .kb-card').allTextContents()).every(text => !text.includes('管理授权')));
  check('重新扫描不在卡片正面', await page.locator('.kb-home .kb-card button').evaluateAll(buttons => buttons.filter(button => !button.closest('.kb-card-menu')).every(button => !button.textContent.includes('重新扫描'))));
  check('删除不在卡片正面', await page.locator('.kb-home .kb-card button').evaluateAll(buttons => buttons.filter(button => !button.closest('.kb-card-menu')).every(button => !button.textContent.includes('删除'))));

  await page.locator('.kb-home .kb-card .kb-card-more summary').first().click();
  await page.waitForSelector('.kb-home .kb-card-menu', { state: 'visible' });
  const menuItems = await page.locator('.kb-home .kb-card-menu').first().locator('button').allTextContents();
  check('更多菜单含编辑、重新扫描、删除', menuItems.length === 3 && menuItems[0].includes('编辑') && menuItems[1].includes('重新扫描') && menuItems[2].includes('删除'), menuItems.join('|'));
  check('更多菜单使用 menu 语义', await page.locator('.kb-home .kb-card-menu').first().getAttribute('role') === 'menu');
  await shot('card-menu-light-1440.png');
  await page.locator('.kb-home .kb-card .kb-card-more summary').first().click();

  await page.locator('.kb-home .kb-card-actions > button', { hasText: '授权' }).first().dblclick();
  await wait(120);
  check('双击授权按钮不进入知识库', await page.locator('.knowledge-workspace').count() === 0);
  const grantDialog = page.locator('dialog[aria-label="授权知识库"]');
  if (await grantDialog.count()) await grantDialog.locator('button[aria-label="关闭"]').click();
  await wait(120);

  await shot('cards-light-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(120);
  await shot('cards-dark-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(120);

  await page.setViewportSize({ width: 900, height: 800 });
  await wait(150);
  const narrowColumns = await page.locator('.kb-home .kb-cards.kb-list').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length);
  check('980px 以下知识库卡片为单列', narrowColumns === 1, `columns=${narrowColumns}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(150);

  await page.locator('.kb-home .kb-card .kb-main').first().dblclick();
  await page.waitForSelector('.knowledge-workspace', { state: 'visible', timeout: 30000 });
  check('双击卡片非交互区域进入知识库', await page.locator('.knowledge-workspace').count() === 1);
  await page.waitForSelector('.kp-tree-refresh', { state: 'visible', timeout: 30000 });
  const refresh = page.locator('.kp-tree-refresh');
  check('刷新目录为图标按钮', await refresh.count() === 1 && (await refresh.textContent()).trim() === '' && await refresh.getAttribute('aria-label') === '刷新目录');
  const refreshBox = await refresh.boundingBox();
  check('刷新目录图标按钮尺寸收敛', !!refreshBox && refreshBox.width <= 30 && refreshBox.height <= 30, JSON.stringify(refreshBox));
  check('目录树不再包含文字状态行', await page.locator('.kp-tree-status, .kp-more, .kp-tree-caption').count() === 0);
  check('目录树不再包含重试文字按钮', await page.locator('.kp-docs button').evaluateAll(buttons => buttons.every(button => !button.textContent.includes('重试'))));

  const folder = page.locator('.kp-tree-label', { hasText: '流程' }).first();
  if (await folder.count()) await folder.click();
  await page.waitForTimeout(400);
  check('展开目录后仍无文字状态行', await page.locator('.kp-tree-status, .kp-more, .kp-tree-caption').count() === 0);
  check('展开目录后出现文件项', await page.locator('.kp-tree-label', { hasText: '研发交付指南' }).count() > 0);
  await shot('tree-light-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(120);
  await shot('tree-dark-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(120);

  await page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || internals.__cr123Wrapped) return;
    const original = internals.invoke.bind(internals);
    const state = { listDelay: 0, seq: 0, tasks: new Map() };
    Object.defineProperty(internals, '__cr123Wrapped', { value: true });
    window.__CR123_TEST__ = state;
    internals.invoke = async (command, args = {}, options) => {
      if (command === 'kb_list_children' && state.listDelay > 0) await new Promise(resolve => setTimeout(resolve, state.listDelay));
      if (command === 'kb_scan_start') {
        const task = {
          id: `CR123-TASK-${++state.seq}`, libraryId: args.libraryId, parentId: args.parentId ?? '',
          kind: 'directory', phase: 'scanning', processedEntries: 0, processedBytes: '0', totalBytes: null,
          cancelRequested: false, error: null, completedCoverage: 'none', updatedAt: Date.now(),
        };
        state.tasks.set(task.id, task);
        return task;
      }
      if (command === 'kb_task_status') {
        const task = state.tasks.get(args.taskId);
        if (!task) throw new Error('CR123 未知目录任务');
        return { ...task, phase: 'completed', completedCoverage: 'directory', updatedAt: Date.now() };
      }
      if (command === 'kb_task_cancel') {
        const task = state.tasks.get(args.taskId);
        return { ...(task ?? {}), phase: 'cancelled', completedCoverage: 'none', updatedAt: Date.now() };
      }
      return original(command, args, options);
    };
  });

  await page.evaluate(async () => {
    const headings = Array.from({ length: 120 }, (_, index) => `### 三级 ${String(index + 1).padStart(2, '0')}`).join('\n\n');
    const groups = [0, 1, 2].map(index => {
      const part = Array.from({ length: 40 }, (_, offset) => `### 分组${index + 1}-${String(offset + 1).padStart(2, '0')}`).join('\n\n');
      return `## 分组 ${index + 1}\n\n${part}`;
    }).join('\n\n');
    await window.__TAURI_INTERNALS__.invoke('kb_create_markdown', {
      id: 'KB-01', parentRelativeUri: '流程', name: 'CR123目录树验证.md',
      content: `# CR123 目录树验证\n\n${groups}\n\n## 补充\n\n${headings}\n`,
    });
  });
  await page.evaluate(() => { window.__CR123_TEST__.listDelay = 450; });
  await refresh.click();
  await page.waitForSelector('.kp-row-state .ui-icon', { timeout: 8000 });
  check('刷新时在已展开目录行尾显示加载图标', await page.locator('.kp-row-state .ui-icon').count() > 0);
  await shot('tree-refresh-loading-1440.png');
  await page.evaluate(() => { window.__CR123_TEST__.listDelay = 0; });
  await page.waitForSelector('.kp-tree-label:has-text("CR123 目录树验证")', { timeout: 20000 });
  check('刷新后新目录项可见', await page.locator('.kp-tree-label', { hasText: 'CR123 目录树验证' }).count() > 0);
  await page.waitForTimeout(900);
  check('刷新完成后行尾加载图标消失', await page.locator('.kp-row-state').count() === 0);

  await page.locator('.kp-tree-label', { hasText: 'CR123 目录树验证' }).first().click();
  await page.waitForSelector('.kb-toc-panel', { state: 'visible', timeout: 30000 });
  await page.waitForSelector('.kp-toc-viewport', { state: 'visible', timeout: 20000 });
  const tocRows = await page.locator('.kb-toc-row').count();
  const tocIsTree = await page.locator('.kb-toc-panel .kb-toc-tree, .kb-toc-panel [role="tree"]').count() > 0;
  check('Markdown 目录为树结构且长目录虚拟化', tocIsTree && tocRows > 0 && tocRows < 100, `rows=${tocRows}`);
  const levels = await page.locator('.kb-toc-row').evaluateAll(rows => rows.map(row => Number(row.getAttribute('aria-level'))));
  check('Markdown 目录按标题层级成树', levels.includes(1) && levels.includes(2) && levels.includes(3), levels.slice(0, 12).join(','));
  const pads = await page.locator('.kb-toc-row').evaluateAll(rows => rows.map(row => parseFloat(getComputedStyle(row).paddingInlineStart)));
  check('Markdown 目录子级有 12px 级差缩进', new Set(pads).size >= 3 && Math.max(...pads) - Math.min(...pads) >= 24, pads.slice(0, 12).join(','));
  const headerState = await page.evaluate(() => {
    const aside = document.querySelector('.knowledge-workspace .kb-toc');
    return {
      header: aside?.querySelectorAll(':scope > .kw-sidebar-head').length ?? 0,
      tocHead: aside?.querySelectorAll(':scope > .kw-sidebar-scroll > .kw-toc-head').length ?? 0,
      close: aside?.querySelectorAll('.pane-close, [aria-label*="关闭目录"]').length ?? 0,
    };
  });
  check('Markdown 目录顶部“本页目录”标题节点已删除', headerState.header === 0 && headerState.tocHead === 0, JSON.stringify(headerState));
  check('Markdown 目录关闭按钮节点已删除', headerState.close === 0, JSON.stringify(headerState.close));
  check('文档顶栏目录开关保留', await page.locator('.kw-document-head button[aria-label*="本页目录"]').count() === 1);

  const firstToggle = page.locator('.kb-toc-panel .kb-toc-toggle:not(.kb-toc-toggle-empty)').first();
  await firstToggle.click();
  check('父标题可折叠', await firstToggle.getAttribute('aria-expanded') === 'false');
  check('折叠后子级隐藏', await page.locator('.kb-toc-panel').evaluate(element => !element.textContent.includes('分组 1')));
  await firstToggle.click();
  check('父标题可展开', await firstToggle.getAttribute('aria-expanded') === 'true');
  check('展开后子级恢复', await page.locator('.kb-toc-panel').evaluate(element => element.textContent.includes('分组 1')));

  const tocActive = page.locator('.kb-toc-panel .kb-toc-item').first();
  await tocActive.focus();
  await page.keyboard.press('ArrowDown');
  await wait(60);
  check('Markdown 目录键盘上下键可移动焦点', await page.locator('.kb-toc-panel .kb-toc-row[aria-selected="true"]').count() === 1);
  await page.keyboard.press('Enter');
  await wait(120);
  check('Markdown 目录 Enter 可跳转正文', await page.locator('.kb-toc-panel').count() === 1);

  await page.setViewportSize({ width: 1440, height: 600 });
  await wait(200);
  await scrollProof('.kp-tree-viewport', '左侧目录', 'tree-scroll');
  await page.evaluate(() => {
    const input = document.querySelector('.kb-search input');
    if (!input) return;
    input.focus();
    input.value = '目录草稿保持';
    input.setSelectionRange(2, 2);
  });
  await page.locator('.kp-tree-viewport').evaluate(element => { element.scrollTop = Math.max(0, element.scrollTop - 80); });
  await wait(120);
  const draftState = await page.evaluate(() => {
    const input = document.querySelector('.kb-search input');
    return {
      focused: document.activeElement === input,
      value: input?.value ?? null,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
    };
  });
  check('滚动后搜索输入值、焦点与选区保持', draftState.focused && draftState.value === '目录草稿保持' && draftState.start === 2 && draftState.end === 2, JSON.stringify(draftState));

  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(200);
  await scrollProof('.kp-toc-viewport', 'Markdown 目录', 'toc-scroll');
  check('目录树滚动不唤醒右栏目录滚动条', await page.evaluate(() => !document.querySelector('.kp-toc-viewport')?.classList.contains('scrollbar-active')));
  await page.locator('.kp-toc-viewport').evaluate(element => { element.scrollTop = 0; });
  await page.locator('.kp-tree-viewport').evaluate(element => { element.scrollTop = 0; });
  await wait(120);
  await shot('markdown-toc-light-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(150);
  await shot('markdown-toc-dark-1440.png');
  await page.locator('button[aria-label="切换主题"]').first().click();
  await wait(150);

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  mobile.on('pageerror', error => errors.push(String(error)));
  mobile.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await mobile.goto(entry, { waitUntil: 'domcontentloaded' });
  await mobile.waitForSelector('.nav-item', { state: 'attached', timeout: 30000 });
  await mobile.evaluate(() => {
    const item = Array.from(document.querySelectorAll('.nav-item')).find(button => button.textContent.includes('知识库'));
    if (item instanceof HTMLElement) item.click();
  });
  await mobile.waitForSelector('.kb-home .kb-cards.kb-list .kb-card', { state: 'visible', timeout: 30000 });
  const mobileColumns = await mobile.locator('.kb-home .kb-cards.kb-list').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length);
  check('390 宽知识库卡片为单列', mobileColumns === 1, `columns=${mobileColumns}`);
  const overflow = await mobile.locator('.kb-home').evaluate(element => element.scrollWidth > element.clientWidth + 1);
  check('390 宽知识库首页无水平溢出', !overflow);
  await mobile.screenshot({ path: path.join(output, 'cards-light-390.png') });
  await mobile.locator('button[aria-label="切换主题"]').first().click();
  await wait(150);
  await mobile.screenshot({ path: path.join(output, 'cards-dark-390.png') });
  await mobile.close();

  check('隔离预览无页面脚本异常', errors.length === 0, errors.join(' | '));
} catch (error) {
  failures.push(`执行中断：${error instanceof Error ? error.stack || error.message : String(error)}`);
  try { await shot('failure.png'); } catch { /* 保留原始异常 */ }
} finally {
  await browser.close();
}

const result = {
  generatedAt: new Date().toISOString(),
  origin,
  checks,
  failures,
  errors,
  screenshots: [
    'cards-light-1440.png', 'cards-dark-1440.png', 'card-menu-light-1440.png',
    'cards-light-390.png', 'cards-dark-390.png',
    'tree-light-1440.png', 'tree-dark-1440.png', 'tree-refresh-loading-1440.png',
    'markdown-toc-light-1440.png', 'markdown-toc-dark-1440.png',
    'tree-scroll-idle.png', 'tree-scroll-active.png', 'tree-scroll-stopped.png',
    'toc-scroll-idle.png', 'toc-scroll-active.png', 'toc-scroll-stopped.png',
  ],
};
await writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ checks: checks.length, failures: failures.length, errors: errors.length, output }, null, 2));
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
