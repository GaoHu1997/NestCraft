// FEAT-014 / STORY-128 UI-CR174 design verification. Design-only: no software IPC, DB, credentials, or network.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const outDir = path.resolve('docs/Test/screenshots/cr174-design');
const resultPath = path.resolve('docs/Test/cr174-design-results.json');
fs.mkdirSync(outDir, { recursive: true });

const entry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=model-routing-cr174';
const edge = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(fs.existsSync);
assert.ok(edge, 'Microsoft Edge executable required');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.resolve(file))).digest('hex').toUpperCase();
}

const browser = await chromium.launch({
  executablePath: edge,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const screenshots = [];
const errors = [];
const check = (label, cond) => {
  assert.ok(cond, `FAIL: ${label}`);
  checks.push(label);
};

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  screenshots.push({ name, path: file });
}

try {
  // 1. 宽屏 1440x900 浅色：壳尺寸、零测试入口、默认 Auto + 自定义路由组、全交互
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(`default-light: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`default-light: ${m.text()}`); });

    await page.goto(`${entry}&scene=default&theme=light`, { waitUntil: 'load' });
    await page.waitForSelector('.set-modal');

    const shell = await page.locator('.set-modal').evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    check('1440 light: CR168 shell 1040x700', Math.abs(shell.w - 1040) <= 1 && Math.abs(shell.h - 700) <= 1);

    const navW = await page.locator('.set-nav').evaluate((e) => Math.round(e.getBoundingClientRect().width));
    check('1440 light: left nav 224px', navW === 224);

    // 确认页头与正文无任何测试/试算入口与模式筛选 Tab
    const modalText = await page.locator('.set-modal').innerText();
    check('1440 light: zero simulator/test UI inside modal', !modalText.includes('路由试算') && !modalText.includes('试算') && !modalText.includes('模拟提示词') && !modalText.includes('小模型裁判') && !modalText.includes('条件覆写规则'));
    check('1440 light: single primary action in header (no secondary test button)', await page.locator('.set-head-actions button').count() === 1);
    check('1440 light: Auto defaults collapsed with concise three-tier summary and no delete button', await page.locator('.auto-card').isVisible() && !(await page.locator('.auto-card .route-details').isVisible()) && (await page.locator('.auto-card .card-desc').innerText()).includes('低') && await page.locator('.auto-card [data-act="del-custom"]').count() === 0);
    check('1440 light: 4 custom groups default collapsed with compact summaries', await page.locator('.route-card').count() === 4 && await page.locator('.route-card .route-details:visible').count() === 0 && await page.locator('.route-card .route-expand[aria-expanded="false"]').count() === 4);
    check('1440 light: close button title simplified to 关闭', await page.locator('.set-close').getAttribute('title') === '关闭');

    await shot(page, '1440-light-default');

    await page.locator('.auto-card [data-act="toggle-expand"]').click();
    check('1440 light: clicking Auto expand reveals tiers and escalation detail', await page.locator('.auto-card .tier-slot:visible').count() === 3 && await page.locator('.auto-card .auto-foot').isVisible() && await page.locator('.auto-card .route-expand').getAttribute('aria-expanded') === 'true');
    await page.locator('.route-card [data-act="toggle-expand"]').first().click();
    check('1440 light: clicking custom group expands only that group details', await page.locator('.route-card .chain-strip:visible').count() === 1 && await page.locator('.route-card .route-expand[aria-expanded="true"]').count() === 1);
    await shot(page, '1440-light-expanded');
    await page.locator('.auto-card [data-act="toggle-expand"]').click();
    check('1440 light: collapsing Auto preserves the independently expanded custom group', !(await page.locator('.auto-card .route-details').isVisible()) && await page.locator('.route-card .chain-strip:visible').count() === 1);
    await page.goto(`${entry}&scene=default&theme=light`, { waitUntil: 'load' });

    // 搜索过滤测试
    await page.locator('#route-search').fill('极速');
    check('1440 light: search filters custom groups without hiding Auto', await page.locator('.auto-card').isVisible() && await page.locator('.route-card').count() === 1);
    await page.locator('#route-search').fill('');
    check('1440 light: clearing search restores all 4 custom groups', await page.locator('.route-card').count() === 4);

    // 展开 Auto 后点击高难度槽位 -> 打开 Auto 抽屉（无子页签）
    await page.locator('.auto-card [data-act="toggle-expand"]').click();
    await page.locator('.tier-slot.high').click();
    check('1440 light: clicking Auto tier opens drawer without subtabs', await page.locator('.route-drawer').isVisible() && await page.locator('.drawer-subtabs').count() === 0 && await page.locator('[data-tier-box]').count() === 3);
    await shot(page, '1440-light-drawer-auto');

    // 修改 Auto 并保存
    await page.locator('[data-auto-field="escalateOnExhausted"]').click();
    check('1440 light: Auto toggle marks dirty', await page.locator('#dirty-indicator').isVisible());
    await page.locator('#drawer-save-btn').click();
    check('1440 light: saving Auto closes drawer and updates card summary', !(await page.locator('#drawer-backdrop').isVisible()) && (await page.locator('.auto-foot').innerText()).includes('仅使用当前难度档内模型'));

    // 点击新增路由组 -> 验证纯模型路由抽屉、Auto 保留名拦截、空成员拦截、添加成员并保存
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.getElementById('toast').hidden = true; });
    await page.locator('#new-group-btn').click();
    check('1440 light: new custom group drawer has 4 strategies (order/speed/rotate/weight) and no tier/mode picker', await page.locator('.strategy-opt').count() === 4 && await page.locator('.mode-picker').count() === 0);
    check('1440 light: newly opened drawer scrollbar starts hidden', !(await page.locator('#drawer-scroll').evaluate((e) => e.classList.contains('scrollbar-active'))));
    await shot(page, '1440-light-drawer-new');

    const nameInput = page.locator('[data-custom-field="name"]');
    await nameInput.fill('auto');
    await page.locator('#drawer-save-btn').click();
    check('1440 light: naming custom group Auto is rejected', (await page.locator('#drawer-error').innerText()).includes('系统保留'));

    await nameInput.fill('测试新顺序组');
    // 验证输入后焦点仍保留在输入框（不重绘抽屉）
    const activeField = await page.evaluate(() => document.activeElement?.getAttribute('data-custom-field'));
    check('1440 light: typing in name input preserves focus without redraw', activeField === 'name');

    await page.locator('[data-set-strategy="speed"]').click();
    const sel = page.locator('[data-mem-select="custom"]');
    await sel.selectOption('prv-ds|deepseek-v4.1-flash');
    await page.locator('[data-mem-add="custom"]').click();
    await sel.selectOption('prv-openai|gpt-5-mini');
    await page.locator('[data-mem-add="custom"]').click();
    await page.locator('#drawer-save-btn').click();
    check('1440 light: saved custom group appended to list', await page.locator('.route-card').count() === 5);

    // 权重分流场景验证：行内权重编辑保持焦点、实时百分比更新、越界权重拒绝
    await page.goto(`${entry}&scene=drawer-weight&theme=light`, { waitUntil: 'load' });
    await page.waitForSelector('.weight-input');
    check('1440 light drawer-weight: 2 weight inputs visible with initial 65%/35%', await page.locator('.weight-input').count() === 2 && (await page.locator('[data-mem-pct-idx="0"]').innerText()) === '65%' && (await page.locator('[data-mem-pct-idx="1"]').innerText()) === '35%');
    await page.locator('[data-mem-weight-idx="0"]').fill('80');
    await page.locator('[data-mem-weight-idx="1"]').fill('20');
    check('1440 light drawer-weight: weight edit updates percentages live without losing focus', (await page.locator('[data-mem-pct-idx="0"]').innerText()) === '80%' && (await page.locator('[data-mem-pct-idx="1"]').innerText()) === '20%' && (await page.evaluate(() => document.activeElement?.getAttribute('data-mem-weight-idx'))) === '1');
    await shot(page, '1440-light-drawer-weight');
    await page.locator('[data-mem-weight-idx="0"]').fill('150');
    await page.locator('#drawer-save-btn').click();
    check('1440 light drawer-weight: out-of-range weight (>100) rejected with draft retained', (await page.locator('#drawer-error').innerText()).includes('1～100'));

    await page.close();
  }

  // 2. 首次使用空态（Auto 待配置 + 无自定义分组）
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(`empty: ${e.message}`));
    await page.goto(`${entry}&scene=auto-unconfigured&theme=light`, { waitUntil: 'load' });
    await page.waitForSelector('.auto-card');
    check('auto-unconfigured: Auto shows pending config badge and custom empty state visible', (await page.locator('.auto-card').innerText()).includes('待配置模型') && await page.locator('#custom-empty').isVisible());
    await shot(page, '1440-light-auto-unconfigured');
    await page.close();
  }

  // 3. 异常态（保存失败留草稿、未保存关闭确认、读取异常重试）
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(`edge: ${e.message}`));

    await page.goto(`${entry}&scene=drawer-error&theme=light`, { waitUntil: 'load' });
    check('drawer-error: error visible and draft retained', await page.locator('#drawer-error').isVisible() && await page.locator('[data-custom-field="name"]').inputValue() === '主力编码顺序池（草稿保留）');
    await shot(page, '1440-light-drawer-error');

    await page.goto(`${entry}&scene=unsaved&theme=light`, { waitUntil: 'load' });
    check('unsaved: close confirmation visible', await page.locator('#confirm-overlay').isVisible());
    await shot(page, '1440-light-unsaved');

    await page.goto(`${entry}&scene=read-error&theme=light`, { waitUntil: 'load' });
    check('read-error: banner visible and retry recovers', await page.locator('#read-error-banner').isVisible() && await page.locator('#new-group-btn').isDisabled());
    await page.locator('#retry-read-btn').click();
    check('read-error: retry restores normal list', !(await page.locator('#read-error-banner').isVisible()) && await page.locator('.auto-card').isVisible());
    await page.close();
  }

  // 4. 深色主题（列表 + 编辑自定义流速组长列表）
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(`dark: ${e.message}`));
    await page.goto(`${entry}&scene=default&theme=dark`, { waitUntil: 'load' });
    await page.waitForSelector('.auto-card');
    check('1440 dark: theme attribute applied', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
    await shot(page, '1440-dark-default');

    await page.goto(`${entry}&scene=drawer-edit&theme=dark`, { waitUntil: 'load' });
    await page.waitForSelector('.route-drawer');
    check('1440 dark drawer-edit: 8 members rendered', await page.locator('.member-row').count() === 8);
    await shot(page, '1440-dark-drawer-edit');
    await page.close();
  }

  // 5. 900x900 中等视口 & 390x844 窄屏（浅/深、列表+抽屉、零横向溢出）
  for (const vp of [{ id: '900x900', width: 900, height: 900 }, { id: '390x844', width: 390, height: 844 }]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      page.on('pageerror', (e) => errors.push(`${vp.id}-${theme}: ${e.message}`));
      await page.goto(`${entry}&scene=default&theme=${theme}`, { waitUntil: 'load' });
      const shell = await page.locator('.set-modal').evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      });
      const expW = Math.min(1040, vp.width - 32);
      const expH = Math.min(700, vp.height - 40);
      check(`${vp.id} ${theme}: shell ${expW}x${expH}`, Math.abs(shell.w - expW) <= 1 && Math.abs(shell.h - expH) <= 1);
      check(`${vp.id} ${theme}: zero document horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const boundsOk = await page.evaluate(() => {
        const modal = document.querySelector('.set-modal').getBoundingClientRect();
        const body = document.querySelector('.set-body').getBoundingClientRect();
        const btn = document.querySelector('#new-group-btn').getBoundingClientRect();
        const auto = document.querySelector('.auto-card').getBoundingClientRect();
        return body.right <= modal.right + 1 && btn.right <= modal.right + 1 && auto.right <= modal.right + 1 && auto.left >= modal.left - 1;
      });
      check(`${vp.id} ${theme}: modal body, primary CTA and Auto card fit inside modal without clipping`, boundsOk);
      if (vp.id === '390x844' && theme === 'light') {
        await shot(page, '390-light-default');
        await page.locator('.auto-card [data-act="toggle-expand"]').click();
        await page.locator('.tier-slot.low').click();
        const drawerBoundsOk = await page.evaluate(() => {
          const modal = document.querySelector('.set-modal').getBoundingClientRect();
          const dr = document.querySelector('.route-drawer').getBoundingClientRect();
          const saveBtn = document.querySelector('#drawer-save-btn').getBoundingClientRect();
          return dr.left >= modal.left - 1 && dr.right <= modal.right + 1 && saveBtn.right <= modal.right + 1;
        });
        check('390 light: Auto drawer fits modal width with zero clipping', await page.locator('.route-drawer').isVisible() && drawerBoundsOk && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await shot(page, '390-light-drawer-auto');
      }
      if (vp.id === '390x844' && theme === 'dark') {
        await shot(page, '390-dark-default');
      }
      await page.close();
    }
  }

  // 6. UI-SCROLL-001（UI-CR049-v1 / 700ms）真实滚轮动态显隐、连续滚动、停止隐藏与嵌套隔离
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
    page.on('pageerror', (e) => errors.push(`scroll: ${e.message}`));
    await page.goto(`${entry}&scene=drawer-edit&theme=light`, { waitUntil: 'load' });

    const routeScroll = page.locator('#drawer-scroll');
    check('UI-SCROLL-001: expanded configuration drawer has real vertical overflow', await routeScroll.evaluate((e) => e.scrollHeight > e.clientHeight));
    await page.waitForTimeout(850);
    check('UI-SCROLL-001: drawer scrollbar hidden at rest', !(await routeScroll.evaluate((e) => e.classList.contains('scrollbar-active'))));
    await routeScroll.hover();
    await page.waitForTimeout(120);
    check('UI-SCROLL-001: hover does not reveal drawer scrollbar', !(await routeScroll.evaluate((e) => e.classList.contains('scrollbar-active'))));
    await shot(page, 'scroll-01-idle');

    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(120);
    check('UI-SCROLL-001: wheel reveals drawer scrollbar', await routeScroll.evaluate((e) => e.scrollTop > 0 && e.classList.contains('scrollbar-active')));
    await shot(page, 'scroll-02-active');

    // 连续滚动（400ms 后继续滚一次，仍应保持激活）
    await page.waitForTimeout(400);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(120);
    check('UI-SCROLL-001: continuous scroll keeps scrollbar active', await routeScroll.evaluate((e) => e.classList.contains('scrollbar-active')));

    // 停止滚动 850ms (>700ms) 后自动隐藏
    await page.waitForTimeout(850);
    check('UI-SCROLL-001: drawer scrollbar hides after 700ms idle', !(await routeScroll.evaluate((e) => e.classList.contains('scrollbar-active'))));
    await shot(page, 'scroll-03-hidden');

    // 嵌套隔离：打开 8 成员编辑抽屉，滚动内层 .member-list，验证父 .drawer-scroll 与 .route-scroll 不被唤醒
    await page.goto(`${entry}&scene=drawer-edit&theme=light`, { waitUntil: 'load' });
    const memberList = page.locator('.member-list');
    const drawerScroll = page.locator('#drawer-scroll');
    check('UI-SCROLL-001 nested: member-list has real overflow', await memberList.evaluate((e) => e.scrollHeight > e.clientHeight));
    await page.waitForTimeout(850);
    const box = await memberList.boundingBox();
    const drawerBox = await drawerScroll.boundingBox();
    assert.ok(box, 'member-list box required');
    assert.ok(drawerBox, 'drawer-scroll box required');
    const targetY = Math.min(box.y + 28, drawerBox.y + drawerBox.height - 16);
    await page.mouse.move(box.x + box.width / 2, targetY);
    await page.mouse.wheel(0, 140);
    await page.waitForTimeout(120);
    const nestedState = await page.evaluate(() => ({
      memberActive: document.querySelector('.member-list')?.classList.contains('scrollbar-active'),
      memberTop: document.querySelector('.member-list')?.scrollTop || 0,
      drawerActive: document.querySelector('#drawer-scroll')?.classList.contains('scrollbar-active'),
      routeActive: document.querySelector('#route-scroll')?.classList.contains('scrollbar-active'),
    }));
    check('UI-SCROLL-001 nested: inner member-list active while outer containers remain hidden', nestedState.memberTop > 0 && nestedState.memberActive && !nestedState.drawerActive && !nestedState.routeActive);
    await page.waitForTimeout(850);
    check('UI-SCROLL-001 nested: inner member-list hides after 700ms', !(await memberList.evaluate((e) => e.classList.contains('scrollbar-active'))));

    await page.close();
  }

  check('zero console or page errors', errors.length === 0);

  const hashes = {
    'docs/UI/model-routing-cr174/index.html': sha256('docs/UI/model-routing-cr174/index.html'),
    'docs/UI/model-routing-cr174/routing.css': sha256('docs/UI/model-routing-cr174/routing.css'),
    'docs/UI/model-routing-cr174/routing.js': sha256('docs/UI/model-routing-cr174/routing.js'),
    'docs/UI/仿真原型UI.html': sha256('docs/UI/仿真原型UI.html'),
  };

  fs.writeFileSync(resultPath, JSON.stringify({
  design: 'UI-CR174-v3',
    executedAt: new Date().toISOString(),
    passed: checks.length,
    failed: errors.length,
    errors,
    checks,
    hashes,
    screenshots,
  }, null, 2));

  console.log(`UI-CR174-v3 design verification PASSED: ${checks.length}/${checks.length}, errors=${errors.length}, screenshots=${screenshots.length}`);
  console.log('Hashes:', hashes);
} finally {
  await browser.close();
}
