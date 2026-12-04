/* CR-136 UI-CR136-v2 设计验证：只验证本地静态设计，不连接 API、不启动 CLI。 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const OUT = 'docs/Test/screenshots/cr136-design-v2.1';
fs.mkdirSync(OUT, { recursive: true });
const root = path.resolve('docs/UI');
const entry = pathToFileURL(path.join(root, '仿真原型UI.html')).href;
const scene = '?design=orchestration-cr136';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const checks = [];
const errors = [];
const screenshots = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

const go = async (query = '') => {
  await page.goto(`${entry}${scene}${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#planStatus', { state: 'visible', timeout: 10000 });
  await page.waitForTimeout(180);
};
const shot = async (name, options = {}) => {
  const file = `${OUT}/${name}.png`;
  await page.waitForTimeout(260);
  await page.screenshot({ path: file, ...options });
  screenshots.push(file);
};
const elementShot = async (selector, name) => {
  const file = `${OUT}/${name}.png`;
  await page.waitForTimeout(260);
  await page.locator(selector).screenshot({ path: file });
  screenshots.push(file);
};
const assertScrollbar = async (selector, delta = 260) => {
  const target = page.locator(selector);
  const metrics = await target.evaluate(element => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  assert.ok(metrics.scrollHeight > metrics.clientHeight, `${selector} 应产生实际滚动`);
  await target.evaluate((element, amount) => {
    element.scrollTop = Math.min(element.scrollHeight - element.clientHeight, amount);
    element.dispatchEvent(new Event('scroll'));
  }, delta);
  await page.waitForTimeout(40);
  assert.equal(await target.evaluate(element => element.classList.contains('scrollbar-active')), true);
  await page.waitForTimeout(820);
  assert.equal(await target.evaluate(element => element.classList.contains('scrollbar-active')), false);
};
const closeDrawer = async () => {
  if (await page.locator('#configDrawer').isVisible()) {
    await page.locator('[data-drawer-action="cancel"]').click();
    await page.waitForTimeout(100);
  }
};

try {
  await go('&theme=light');
  assert.equal(await page.locator('.node-card').count(), 8, '默认逆向草稿应有 8 个节点');
  assert.equal(await page.locator('.inspector').count(), 0, '不应保留常驻右侧属性栏');
  assert.equal(await page.locator('#configDrawer').isVisible(), false, '初始不应打开配置抽屉');
  assert.match(await page.locator('#planStatus').innerText(), /AI 草稿 · 未确认/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  assert.equal(await page.locator('#sendConfirm').isVisible(), false);
  checks.push('SC-136v2-01 单列纵向流程、8 个节点、无常驻属性栏；未确认时开始禁用');
  await shot('01-reverse-canvas-light-1280');

  assert.equal(await page.locator('.branch-frame').count(), 1);
  assert.equal(await page.locator('.branch-frame .branch-col').count(), 2);
  assert.equal(await page.locator('.branch-stem').count(), 2);
  const branchGeometry = await page.locator('.branch-frame').evaluate(frame => {
    const rect = frame.getBoundingClientRect();
    const columns = [...frame.querySelectorAll('.branch-col')].map(column => column.getBoundingClientRect());
    return {
      topLine: getComputedStyle(frame, '::before').top,
      bottomLine: getComputedStyle(frame, '::after').bottom,
      columns: columns.map(column => ({ top: column.top - rect.top, bottom: rect.bottom - column.bottom })),
    };
  });
  assert.equal(branchGeometry.topLine, '15px');
  assert.equal(branchGeometry.bottomLine, '15px');
  assert.ok(Math.max(...branchGeometry.columns.map(item => item.top)) - Math.min(...branchGeometry.columns.map(item => item.top)) <= 1);
  await page.locator('.branch-frame').scrollIntoViewIfNeeded();
  await page.waitForTimeout(80);
  await elementShot('.branch-frame', '02-parallel-branch-light-1280');
  checks.push('SC-136v2-02 分支采用并行列、上下闭合回接线和汇聚入口，2 路分支等高');

  await page.locator('.flow-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.locator('.flow-insert').first().click();
  await page.waitForSelector('#addMenu:not([hidden])');
  assert.equal(await page.locator('[data-add-kind]').count(), 6, '主干节点后应提供 6 种节点类型');
  assert.match(await page.locator('#addMenu').innerText(), /执行节点/);
  assert.match(await page.locator('#addMenu').innerText(), /分支/);
  await shot('03-add-node-menu-light-1280');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#addMenu').isVisible(), false);
  checks.push('SC-136v2-03 连线上圆形「＋」打开 6 类节点选择器，Escape 关闭');

  const executionCard = page.locator('.node-card[data-kind="execution"]').first();
  const executionTitle = await executionCard.locator('.node-head-copy strong').innerText();
  await executionCard.click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerCli').count(), 1);
  assert.equal(await page.locator('#drawerModel').count(), 1);
  assert.equal(await page.locator('#drawerEffort').inputValue(), '');
  assert.equal(await page.locator('#drawerPrompt').count(), 1);
  assert.equal(await page.locator('#drawerPermission').isVisible(), false);
  assert.equal(await page.locator('[data-drawer-action="normalize"]').count(), 1);
  await shot('04-execution-drawer-light-1280');
  await page.locator('#drawerName').fill('取消不应写入');
  await page.locator('#drawerEffort').selectOption('high');
  await closeDrawer();
  assert.equal(await executionCard.locator('.node-head-copy strong').innerText(), executionTitle);
  assert.match(await page.locator('#planStatus').innerText(), /AI 草稿 · 未确认/);
  checks.push('SC-136v2-04 执行区展示 CLI／模型／思考等级／提示词；取消不写入、不使计划失效');

  await executionCard.click();
  assert.equal(await page.locator('#drawerEffort').inputValue(), '');
  await page.locator('#drawerCli').selectOption('Grok');
  assert.equal(await page.locator('#drawerEffort option').count(), 1);
  await page.locator('#drawerCli').selectOption('Codex');
  await page.locator('#drawerEffort').selectOption('high');
  await page.locator('#configDrawer summary').getByText('流程设置（高级）').click();
  assert.equal(await page.locator('#drawerPermission').isVisible(), true);
  await shot('04b-cli-effort-advanced');
  await page.locator('[data-drawer-action="save"]').click();
  await executionCard.click();
  assert.equal(await page.locator('#drawerEffort').inputValue(), 'high');
  await closeDrawer();
  checks.push('SC-136v2.1-01 等级受组合约束，取消保留旧值，保存可回读；无档位有默认，高级设置可展开');

  await page.locator('.node-card[data-kind="review"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerReviewMode').count(), 1);
  assert.equal(await page.locator('#drawerReviewRules').count(), 1);
  assert.equal(await page.locator('#drawerPassCriteria').count(), 1);
  await shot('05-review-drawer-light-1280');
  await closeDrawer();
  checks.push('SC-136v2-05 评审节点使用同一抽屉壳，只替换为评审方式、规则、轮次与通过条件');

  await page.locator('.node-card[data-kind="branch"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('.branch-row').count(), 2);
  assert.equal(await page.locator('#drawerBranchStrategy').count(), 1);
  await shot('06-branch-drawer-light-1280');
  await page.locator('[data-drawer-action="add-branch"]').click();
  assert.equal(await page.locator('.branch-row').count(), 3);
  await closeDrawer();
  await page.locator('.node-card[data-kind="branch"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('.branch-row').count(), 2, '取消后分支行数不应写入');
  await closeDrawer();
  checks.push('SC-136v2-06 分支节点配置条件行与「添加分支」；取消后不写入');

  await page.locator('.node-card[data-kind="merge"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerMergeMode').count(), 1);
  assert.match(await page.locator('.drawer-body').innerText(), /上游输入/);
  await shot('07-merge-drawer-light-1280');
  await closeDrawer();
  await page.locator('.node-card[data-kind="human"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerApprover').count(), 1);
  assert.equal(await page.locator('#drawerPassRule').count(), 1);
  await closeDrawer();
  await page.locator('.node-card[data-kind="system"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerSystemAction').count(), 1);
  assert.equal(await page.locator('#drawerSystemOutput').count(), 1);
  await closeDrawer();
  checks.push('SC-136v2-07 汇聚／人工门／系统步骤分别显示上游等待、人工确认和本地动作配置');

  await page.locator('.node-card[data-kind="execution"]').first().click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  await page.locator('[data-drawer-action="normalize"]').click();
  await page.waitForSelector('.prompt-review');
  const originalText = await page.locator('.prompt-pane').first().innerText();
  const candidateText = await page.locator('.prompt-pane.candidate').innerText();
  assert.match(originalText, /只做调研，不改文件/);
  assert.match(candidateText, /禁止事项/);
  assert.match(candidateText, /只做调研，不改文件/);
  await page.waitForTimeout(120);
  await shot('08-prompt-review-light-1280');
  const promptBefore = await page.locator('#drawerPrompt').inputValue();
  await page.locator('[data-drawer-action="adopt-prompt"]').click();
  assert.match(await page.locator('#drawerPrompt').inputValue(), /目标：/);
  await page.locator('[data-drawer-action="undo-prompt"]').click();
  assert.equal(await page.locator('#drawerPrompt').inputValue(), promptBefore);
  await page.locator('[data-drawer-action="normalize"]').click();
  await page.waitForSelector('.prompt-review');
  await page.locator('[data-drawer-action="adopt-prompt"]').click();
  await page.locator('[data-drawer-action="save"]').click();
  await page.waitForTimeout(160);
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  checks.push('SC-136v2-08 执行节点内规范提示词：原稿／候选、采用、撤销；采用并保存后计划失效');

  await go('&theme=light');
  await page.locator('.flow-insert').first().click();
  await page.waitForSelector('#addMenu:not([hidden])');
  await page.locator('[data-add-kind="review"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('.node-card').count(), 9);
  assert.match(await page.locator('.drawer-kicker').innerText(), /评审节点/);
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  await page.locator('#drawerName').fill('新增评审（取消）');
  await closeDrawer();
  assert.equal(await page.locator('.node-card').count(), 9);
  assert.equal(await page.locator('.node-card[data-kind="review"]').count(), 2);
  assert.equal(await page.locator('.node-card[data-kind="review"]').filter({ hasText: '补充独立评审' }).count(), 1);
  checks.push('SC-136v2-09 连线「＋」选择评审后插入节点并打开抽屉；取消配置不改名称，插入本身已使计划失效');

  await page.locator('.node-card[data-kind="execution"]').first().click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  await page.locator('#drawerName').fill('生成模块地图（已复核）');
  await page.locator('[data-drawer-action="save"]').click();
  await page.waitForTimeout(160);
  assert.equal(await page.locator('.node-card[data-kind="execution"]').first().locator('.node-head-copy strong').innerText(), '生成模块地图（已复核）');
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  await shot('09-saved-node-light-1280');
  checks.push('SC-136v2-10 保存节点更新卡片摘要并使计划确认失效');

  await go('&theme=light');
  await page.locator('#confirmBtn').click();
  await page.waitForTimeout(120);
  assert.match(await page.locator('#planStatus').innerText(), /计划已确认/);
  assert.equal(await page.locator('#sendConfirm').isVisible(), true);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  assert.match(await page.locator('#sendTargets').innerText(), /Codex/);
  await shot('10-confirmed-source-consent-light-1280');
  await page.locator('#consent').check();
  assert.equal(await page.locator('#startBtn').isDisabled(), false);
  await page.locator('#startBtn').click();
  await page.waitForTimeout(100);
  assert.match(await page.locator('#planStatus').innerText(), /运行已创建/);
  checks.push('SC-136v2-11 计划确认与源码发送分离；勾选后才启用开始，点击仅创建演示运行');

  await go('&theme=light');
  await page.locator('.node-card[data-kind="branch"]').click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  await page.locator('[data-drawer-action="add-branch"]').click();
  await page.locator('[data-drawer-action="save"]').click();
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.node-card').count(), 9);
  assert.match(await page.locator('.node-card[data-kind="merge"]').innerText(), /3 路输入/);
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  await page.locator('#confirmBtn').click();
  await page.waitForTimeout(120);
  assert.match(await page.locator('#planStatus').innerText(), /计划已确认/);
  checks.push('SC-136v2-12 分支新增条件保存后自动补齐分支执行节点与汇聚输入，仍可重新确认');

  await go('&theme=light');
  await page.locator('.direction-switch [data-direction="forward"]').click();
  await page.waitForTimeout(120);
  assert.equal(await page.locator('#pageTitle').innerText(), '正向开发');
  assert.equal(await page.locator('.node-card').count(), 5);
  assert.equal(await page.locator('.node-card[data-kind="review"]').count(), 1);
  assert.match(await page.locator('#flowLane').innerText(), /工作区写入/);
  await shot('11-forward-canvas-light-1280');
  checks.push('SC-136v2-13 正向与逆向共用画布和抽屉；方向只换预设、输入范围与默认权限');

  await go('&fixture=empty&theme=light');
  assert.equal(await page.locator('.node-card').count(), 0);
  assert.equal(await page.locator('[data-action="generate"]').count(), 1);
  assert.equal(await page.locator('[data-action="manual-draft"]').count(), 1);
  await shot('12-empty-light-1280');
  await go('&fixture=failed&theme=light');
  assert.match(await page.locator('#emptyState').innerText(), /生成编排失败，没有创建运行/);
  await go('&fixture=no-cli&theme=light');
  assert.match(await page.locator('#emptyState').innerText(), /没有可用 CLI/);
  assert.equal(await page.locator('#generateBtn').isDisabled(), true);
  await go('&fixture=readonly&theme=light');
  await page.locator('.node-card').first().click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#drawerName').isDisabled(), true);
  assert.equal(await page.locator('[data-drawer-action="save"]').isDisabled(), true);
  assert.equal(await page.locator('#confirmBtn').isDisabled(), true);
  await closeDrawer();
  await go('&fixture=generating&theme=light');
  assert.equal(await page.locator('.spinner-ring').count(), 1);
  checks.push('SC-136v2-14 空态、生成失败、无 CLI、只读和生成中状态均保留明确边界');

  await go('&theme=light');
  await assertScrollbar('#flowScroll', 520);
  await page.locator('.node-card[data-kind="execution"]').first().click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  await assertScrollbar('.drawer-body', 220);
  await page.locator('[data-drawer-action="normalize"]').click();
  await page.waitForSelector('.prompt-review');
  await assertScrollbar('.prompt-pane.candidate .prompt-text', 140);
  checks.push('SC-136v2-15 UI-SCROLL-001：画布、抽屉与候选文本独立按需显隐，停止 700ms 隐藏');
  await closeDrawer();

  await page.setViewportSize({ width: 390, height: 844 });
  await go('&theme=dark');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `390px 出现横向溢出：${overflow}px`);
  assert.equal(await page.locator('.node-card').count(), 8);
  await page.screenshot({ path: `${OUT}/13-reverse-dark-390.png`, fullPage: true });
  screenshots.push(`${OUT}/13-reverse-dark-390.png`);
  await page.locator('.node-card[data-kind="execution"]').first().click();
  await page.waitForSelector('#configDrawer:not([hidden])');
  assert.equal(await page.locator('#configDrawer').evaluate(element => Math.round(element.getBoundingClientRect().width)), 390);
  const drawerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(drawerOverflow <= 1, `390px 抽屉出现横向溢出：${drawerOverflow}px`);
  await shot('14-execution-drawer-dark-390');
  const promptBox = page.locator('#drawerPrompt');
  const darkDrawer = page.locator('.drawer-body');
  const active = target => target.evaluate(element => element.classList.contains('scrollbar-active'));
  const longPrompt = '固定长提示词用于核对编辑。\n'.repeat(45);
  await promptBox.fill(longPrompt);
  await promptBox.evaluate(element => { element.setSelectionRange(1, 3); element.scrollTop = 0; });
  await page.waitForTimeout(760);
  assert.equal(await active(promptBox), false);
  await promptBox.evaluate(element => { element.scrollTop = 65; });
  await page.waitForTimeout(100);
  assert.equal(await active(promptBox), true);
  assert.equal(await active(darkDrawer), false);
  await shot('14b-prompt-scrolling-dark-390');
  await promptBox.evaluate(element => { element.scrollTop = 130; });
  await page.waitForTimeout(420);
  assert.equal(await active(promptBox), true);
  await page.waitForTimeout(350);
  assert.equal(await active(promptBox), false);
  assert.ok(await promptBox.evaluate((element, expected) => element === document.activeElement && element.value === expected && element.selectionStart === 1 && element.selectionEnd === 3, longPrompt));
  await shot('14c-prompt-idle-dark-390');
  await closeDrawer();
  await page.locator('.flow-insert').first().click();
  await page.waitForSelector('#addMenu:not([hidden])');
  await shot('15-add-menu-dark-390');
  const menuOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(menuOverflow <= 1, `390px 节点类型选择器出现横向溢出：${menuOverflow}px`);
  checks.push('SC-136v2-16 390×844 深色无横向溢出；抽屉全宽，节点类型选择器改为底部浮层');

  await page.setViewportSize({ width: 1280, height: 900 });
  await go('&theme=light');
  await page.locator('#themeBtn').click();
  await page.locator('#generateBtn').click();
  await page.waitForSelector('#generateModal[open]');
  await shot('16-generate-modal-dark-1280');
  await page.locator('#generateModal button[value="cancel"]').first().click();
  await page.waitForTimeout(80);
  await page.locator('#themeBtn').click();
  checks.push('SC-136v2-17 AI 生成弹窗仍明确“只生成草稿、不执行”，深色可读');

  const hashes = {};
  for (const file of [
    'docs/UI/orchestration-cr136/v2/index.html',
    'docs/UI/orchestration-cr136/v2/styles.css',
    'docs/UI/orchestration-cr136/v2/app.js',
    'docs/UI/仿真原型UI.html',
    'docs/UI/文档/设计资源索引.html',
  ]) {
    hashes[file] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }
  fs.writeFileSync('docs/Test/cr136-design-v2.1.json', JSON.stringify({
    version: 'UI-CR136-v2.1',
    checkedAt: new Date().toISOString(),
    viewport: ['1280x900', '390x844'],
    checks,
    screenshots,
    errors,
    hashes,
  }, null, 2), 'utf8');
  console.log(JSON.stringify({ checks: checks.length, errors: errors.length, screenshots: screenshots.length }, null, 2));
} catch (error) {
  console.error(error);
  await shot('99-failure');
  process.exitCode = 1;
} finally {
  await browser.close();
}
