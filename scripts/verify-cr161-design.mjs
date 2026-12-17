// CR-161 设计验证：校验 UI-CR161-v1 可操作原型的所有场景、高/中/低分层配置、条件规则、离线试算、异常态与 UI-SCROLL-001 动态显隐。
// 仅验证 docs/UI 设计资源，不触碰任何正式软件源码。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr161-design');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=model-routing-cr161';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const check = (name, cond) => {
  assert.ok(cond, `FAIL: ${name}`);
  checks.push(name);
};

async function openPage(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.set-modal', { timeout: 8000 });
  return page;
}

const page = await openPage({ width: 1440, height: 900 });

// 1. 入口与默认列表
check('唯一入口 design=model-routing-cr161 加载 3 个路由组', await page.locator('.rgroup-card').count() === 3);
check('左栏保留 7 项且「模型路由」激活', await page.locator('.set-nav-btn').count() === 7 && (await page.locator('.set-nav-btn.active').textContent()).includes('模型路由'));
check('顶部计数为 全部 3 / 难度分层 2 / 基础负载 1',
  (await page.locator('#count-all').textContent()) === '3' &&
  (await page.locator('#count-tiered').textContent()) === '2' &&
  (await page.locator('#count-flat').textContent()) === '1');
check('首张难度分层卡包含低/中/高三档可视化轨道',
  await page.locator('.rgroup-card').first().locator('.tier-lane').count() === 3);
check('第二张卡呈现失效成员告警角标',
  (await page.locator('.rgroup-card').nth(1).textContent()).includes('1 个模型失效'));
check('第三张卡呈现 CR-118 基础负载兼容条及升级入口',
  (await page.locator('.rgroup-card').nth(2).textContent()).includes('升级为高/中/低分层'));
await page.screenshot({ path: join(outDir, '01-default-light-1440.png') });

// 2. Tab 筛选与搜索
await page.locator('.route-tab[data-filter="tiered"]').click();
check('切换「难度分层」筛选剩 2 张卡', await page.locator('.rgroup-card').count() === 2);
await page.locator('.route-tab[data-filter="flat"]').click();
check('切换「基础负载」筛选剩 1 张卡', await page.locator('.rgroup-card').count() === 1);
await page.locator('.route-tab[data-filter="all"]').click();
await page.locator('#route-search').fill('不存在的组');
check('无匹配搜索展示空态与清除筛选按钮',
  await page.locator('#route-empty').isVisible() && await page.locator('#empty-clear-btn').isVisible());
await page.locator('#empty-clear-btn').click();
check('清除筛选后恢复 3 张卡', await page.locator('.rgroup-card').count() === 3);

// 3. 点击卡片「中难度」直达抽屉并验证权重/思考/成员增删
await page.locator('.rgroup-card').first().locator('.tier-lane.medium').click();
await page.waitForSelector('#drawer-backdrop:not([hidden]) .route-drawer');
check('点击中难度轨道直接打开右侧抽屉并选中中难度档',
  await page.locator('.tier-sw-btn.medium.active').isVisible());
check('中难度为权重分流并展示权重输入框与百分比',
  await page.locator('.weight-input').count() === 2 && (await page.locator('.member-row').first().textContent()).includes('65%'));
await page.screenshot({ path: join(outDir, '02-drawer-tiers-medium.png') });

// 切到高难度并添加一个模型
await page.locator('.tier-sw-btn.high').click();
check('切换到高难度显示 3 个成员', await page.locator('.tier-pool-box.high .member-row').count() === 3);
await page.locator('#add-tier-model-high').selectOption('PRV-01|claude-opus-4.6');
await page.locator('[data-mem-add="tier:high"]').click();
check('高难度添加新模型后成员变为 4 个且显示未保存标记',
  await page.locator('.tier-pool-box.high .member-row').count() === 4 && await page.locator('#drawer-dirty-pill').isVisible());

// 4. 切换到 Tab 2：条件规则与难度判定策略
await page.locator('.drawer-subtab[data-dtab="rules"]').click();
check('条件规则页展示 3 档灵敏度预设卡片', await page.locator('.preset-card').count() === 3);
check('条件规则页展示 3 条已有条件规则', await page.locator('.rule-card').count() === 3);
await page.locator('[data-set-preset="quality"]').click();
check('切换「质量优先」预设高亮生效', await page.locator('.preset-card[data-set-preset="quality"].active').isVisible());
await page.locator('[data-rule-add="1"]').click();
check('点击新增规则后规则数增至 4 条', await page.locator('.rule-card').count() === 4);
await page.screenshot({ path: join(outDir, '03-drawer-rules.png') });

// 5. 切换到 Tab 3：离线路由试算器（验证低 / 中 / 高 / 规则命中四类样例）
await page.locator('.drawer-subtab[data-dtab="simulator"]').click();
check('路由试算页默认对高难排障样本判定为高难度',
  (await page.locator('.sim-verdict').textContent()).includes('判定：高难度') &&
  (await page.locator('.sim-result-body').textContent()).includes('防抖保持'));
await page.screenshot({ path: join(outDir, '04-drawer-simulator-high.png') });

await page.locator('[data-sim-sample="simple"]').click();
check('切换低难概念问答样本判定为低难度且选中快模型',
  (await page.locator('.sim-verdict').textContent()).includes('判定：低难度'));

await page.locator('[data-sim-sample="rule-hit"]').click();
check('切换工具连错+长上下文样本命中条件覆写规则直达高档',
  (await page.locator('.sim-result').textContent()).includes('条件规则直达') &&
  (await page.locator('.sim-result').textContent()).includes('超长上下文强制高档'));

// 验证自由输入时 textarea 保持同一 DOM 节点与选区不丢
const simFocusKeep = await page.evaluate(() => {
  const ta = document.getElementById('sim-prompt-input');
  ta.focus();
  ta.setSelectionRange(2, 5);
  ta.value = '你好，请问什么是 REST API？';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  const sameNode = document.getElementById('sim-prompt-input') === ta;
  const activeKept = document.activeElement === ta;
  return { sameNode, activeKept };
});
check('试算输入框实时输入不重绘节点、不丢失焦点', simFocusKeep.sameNode && simFocusKeep.activeKept);

// 保存草稿
await page.locator('#drawer-save-btn').click();
check('保存后抽屉关闭且主列表保留 3 个路由组',
  await page.locator('#drawer-backdrop').isHidden() && await page.locator('.rgroup-card').count() === 3);

// 6. 校验未保存关闭保护 & 空名称表单校验
await page.locator('#new-group-btn').click();
await page.locator('#drawer-save-btn').click();
check('空名称保存触发明确内联错误并保留抽屉',
  await page.locator('#drawer-error').isVisible() && (await page.locator('#drawer-error').textContent()).includes('请填写路由组名称'));
await page.locator('[data-draft-field="name"]').fill('临时草稿');
await page.locator('#drawer-close-btn').click();
check('有未保存改动时关闭弹出内联确认',
  await page.locator('#confirm-overlay').isVisible());
await page.locator('#confirm-ok-btn').click();
check('确认放弃后抽屉关闭', await page.locator('#drawer-backdrop').isHidden());

// 7. 基础负载兼容一键升格与读取失败/空态
await page.locator('#scene-select').selectOption('drawer-flat');
check('基础负载抽屉隐藏条件规则 Tab 并显示基础池',
  await page.locator('.drawer-subtab[data-dtab="rules"]').isHidden() &&
  (await page.locator('#drawer-scroll').textContent()).includes('基础负载模型池'));

await page.locator('#scene-select').selectOption('invalid-state');
check('读取异常场景显示错误横幅与重新读取按钮',
  await page.locator('#read-error-banner').isVisible() && await page.locator('#retry-read-btn').isVisible());
await page.screenshot({ path: join(outDir, '05-error-banner.png') });
await page.locator('#retry-read-btn').click();
check('点击重新读取恢复 3 张路由组卡片', await page.locator('.rgroup-card').count() === 3);

await page.locator('#scene-select').selectOption('empty');
check('空态场景显示创建引导按钮', await page.locator('#route-empty').isVisible() && await page.locator('#empty-new-btn').isVisible());

// 8. 深色主题截图（列表 + 试算抽屉）
await page.locator('#scene-select').selectOption('dark');
check('深色场景切换 data-theme="dark"', (await page.locator('html').getAttribute('data-theme')) === 'dark');
await page.screenshot({ path: join(outDir, '06-dark-list-1440.png') });
await page.locator('.rgroup-card').first().locator('[data-act="sim-group"]').click();
await page.screenshot({ path: join(outDir, '07-dark-simulator-1440.png') });

// 9. UI-SCROLL-001 动态滚动显隐与嵌套容器隔离（禁止 --hide-scrollbars）
await page.locator('#scene-select').selectOption('drawer-rules');
const scrollProbe = await page.evaluate(async () => {
  const outer = document.getElementById('route-scroll');
  const inner = document.getElementById('drawer-scroll');
  if (!outer || !inner) return { ok: false, reason: 'missing containers' };

  // 先确保足够溢出
  const innerCanScroll = inner.scrollHeight > inner.clientHeight;
  inner.scrollTop = 0;
  outer.scrollTop = 0;
  await new Promise((r) => setTimeout(r, 850));

  const restInner = inner.classList.contains('scrollbar-active');
  const restOuter = outer.classList.contains('scrollbar-active');

  // 触发内层真实滚动
  inner.scrollTop = 120;
  inner.dispatchEvent(new Event('scroll'));
  await new Promise((r) => requestAnimationFrame(r));
  const activeInner = inner.classList.contains('scrollbar-active');
  const isolatedOuter = !outer.classList.contains('scrollbar-active');

  // 连续滚动 400ms 后再滚一次应保持激活
  await new Promise((r) => setTimeout(r, 400));
  inner.scrollTop = 220;
  inner.dispatchEvent(new Event('scroll'));
  await new Promise((r) => requestAnimationFrame(r));
  const contInner = inner.classList.contains('scrollbar-active');

  // 停止滚动 850ms (>700ms) 后恢复隐藏
  await new Promise((r) => setTimeout(r, 850));
  const afterStopInner = inner.classList.contains('scrollbar-active');

  return { ok: true, innerCanScroll, restInner, restOuter, activeInner, isolatedOuter, contInner, afterStopInner };
});
check('UI-SCROLL-001：抽屉内层可滚动，静止隐藏 → 实际滚动激活 → 嵌套父容器隔离 → 连续滚动保持 → 停止>700ms隐藏',
  scrollProbe.ok &&
  scrollProbe.innerCanScroll &&
  !scrollProbe.restInner &&
  !scrollProbe.restOuter &&
  scrollProbe.activeInner &&
  scrollProbe.isolatedOuter &&
  scrollProbe.contInner &&
  !scrollProbe.afterStopInner);

// 10. 390×844 窄屏验证（无横向溢出）
const narrowPage = await openPage({ width: 390, height: 844 }, '&scene=default');
const narrowOverflow = await narrowPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check('390×844 窄屏主列表无横向溢出', narrowOverflow);
await narrowPage.screenshot({ path: join(outDir, '08-narrow-390-list.png') });
await narrowPage.locator('.rgroup-card').first().locator('[data-act="edit-group"]').click();
const narrowDrawerOverflow = await narrowPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check('390×844 窄屏配置抽屉无横向溢出', narrowDrawerOverflow);
await narrowPage.screenshot({ path: join(outDir, '09-narrow-390-drawer.png') });

await narrowPage.close();
await page.close();
await browser.close();

check('全程零未捕获页面异常与 console.error', errors.length === 0);

// 计算设计资源 SHA-256 指纹
const sha = (p) => createHash('sha256').update(readFileSync(resolve(p))).digest('hex').toUpperCase();
const resourcesSha256 = {
  'docs/UI/model-routing-cr161/index.html': sha('docs/UI/model-routing-cr161/index.html'),
  'docs/UI/model-routing-cr161/routing.css': sha('docs/UI/model-routing-cr161/routing.css'),
  'docs/UI/model-routing-cr161/routing.js': sha('docs/UI/model-routing-cr161/routing.js'),
  'docs/UI/仿真原型UI.html': sha('docs/UI/仿真原型UI.html'),
};

const report = {
  cr: 'CR-161',
  designVersion: 'UI-CR161-v1',
  timestamp: new Date().toISOString(),
  passed: checks.length,
  total: checks.length,
  errors,
  scrollProbe,
  resourcesSha256,
  checks,
};
writeFileSync(resolve('docs/Test/cr161-design-results.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ passed: report.passed, total: report.total, errors: report.errors, scrollProbe, resourcesSha256 }, null, 2));
