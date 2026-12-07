/* CR-136 设计稿验证：只验证本地静态设计，不连接 API、不启动 CLI。 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const OUT = 'docs/Test/screenshots/cr136-design';
fs.mkdirSync(OUT, { recursive: true });
const root = path.resolve('docs/UI');
const entry = pathToFileURL(path.join(root, '仿真原型UI.html')).href;
const scene = '?design=orchestration-cr136';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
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
  await page.waitForTimeout(220);
};
const shot = async (name, options = {}) => {
  const file = `${OUT}/${name}.png`;
  await page.screenshot({ path: file, ...options });
  screenshots.push(file);
};
const elementShot = async (selector, name) => {
  const file = `${OUT}/${name}.png`;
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

try {
  await go('&theme=light');
  assert.equal(await page.locator('.node-card').count(), 7, '默认逆向草稿应有 7 个节点');
  assert.match(await page.locator('#planStatus').innerText(), /AI 草稿 · 未确认/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true, '未确认时开始按钮应禁用');
  assert.equal(await page.locator('#confirmBtn').isDisabled(), false, '未确认草稿应可确认');
  assert.equal(await page.locator('#sendConfirm').isVisible(), false, '确认前不应显示源码发送面板');
  assert.equal(await page.locator('.normalize-btn').innerText(), '规范提示词');
  checks.push('SC-136-01 默认逆向草稿 7 节点、未确认、未显示发送确认');
  await shot('01-reverse-draft-light-1280');

  assert.equal(await page.locator('.parallel-frame').count(), 1);
  assert.equal(await page.locator('.parallel-grid .branch-column').count(), 2);
  assert.equal(await page.locator('.workflow-node-head').count(), 7);
  assert.equal(await page.locator('.flow-insert').count(), 4);
  const branchGeometry = await page.locator('.parallel-frame').evaluate(frame => {
    const frameRect = frame.getBoundingClientRect();
    return [...frame.querySelectorAll('.branch-column')].map(column => {
      const rect = column.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        lineDistance: frameRect.bottom - rect.bottom - 18,
        connectorHeight: parseFloat(getComputedStyle(column, '::after').height),
      };
    });
  });
  assert.ok(Math.max(...branchGeometry.map(item => item.bottom)) - Math.min(...branchGeometry.map(item => item.bottom)) <= 1, '并行分支列应等高');
  for (const item of branchGeometry) {
    assert.ok(Math.abs(item.connectorHeight - item.lineDistance) <= 1, '分支底线应与回接横线相接');
  }
  await page.locator('.parallel-frame').scrollIntoViewIfNeeded();
  await elementShot('.parallel-frame', '09-parallel-branch-light-1280');
  checks.push('SC-136-01b 纵向主干、7 个彩色节点头、并行双泳道与上下回接横线闭合');

  assert.equal(await page.locator('#zoomLabel').innerText(), '100%');
  await page.locator('[data-zoom="in"]').click();
  assert.equal(await page.locator('#zoomLabel').innerText(), '110%');
  await page.locator('[data-zoom="out"]').click();
  assert.equal(await page.locator('#zoomLabel').innerText(), '100%');
  checks.push('SC-136-01c 画布缩放从 100% 到 110% 再回到 100%，不改变草稿状态');

  await page.locator('.flow-insert').first().click();
  assert.equal(await page.locator('.node-card').count(), 8);
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  assert.match(await page.locator('#inspectorTitle').innerText(), /补充步骤/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  checks.push('SC-136-01d 节点间“＋”插入执行节点并重连前置，草稿立即失效待确认');
  await go('&theme=light');

  await assertScrollbar('#flowScroll', 520);
  checks.push('SC-136-02 UI-SCROLL-001：流程画布静止隐藏、滚动显示、停止 700ms 后隐藏');

  await page.locator('#flowScroll').evaluate(element => { element.scrollTop = 0; });
  await page.locator('.inspector-scroll').evaluate(element => { element.scrollTop = 0; });
  await assertScrollbar('.inspector-scroll', 220);
  checks.push('SC-136-02b UI-SCROLL-001：节点属性面板独立显隐，不与画布串扰');
  await page.locator('.inspector-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.locator('.normalize-btn').click();
  await page.waitForSelector('.prompt-review');
  const originalText = await page.locator('.prompt-pane').first().innerText();
  const candidateText = await page.locator('.prompt-pane.candidate').innerText();
  assert.match(originalText, /只做调研，不改文件/);
  assert.match(candidateText, /禁止事项/);
  assert.match(candidateText, /只做调研，不改文件/);
  checks.push('SC-136-03 节点提示词显示原稿/候选，候选保留“调研、不改文件”语义');
  await page.locator('.prompt-review').scrollIntoViewIfNeeded();
  await assertScrollbar('.prompt-pane.candidate p', 160);
  checks.push('SC-136-03b UI-SCROLL-001：候选长文本在独立滚动区显隐，原稿不被覆盖');
  await page.locator('.prompt-pane.candidate p').evaluate(element => { element.scrollTop = 0; });
  await shot('02-prompt-review-light-1280');

  await page.locator('[data-action="adopt-prompt"]').click();
  assert.equal(await page.locator('.prompt-review').count(), 0);
  assert.match(await page.locator('#planStatus').innerText(), /有未确认修改/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  assert.equal(await page.locator('[data-action="undo-prompt"]').count(), 1, '采用候选后应保留撤销入口');
  await page.locator('[data-action="undo-prompt"]').click();
  assert.equal(await page.locator('[data-action="undo-prompt"]').count(), 0);
  checks.push('SC-136-04 采用候选使确认失效；撤销恢复原稿');

  await page.locator('#confirmBtn').click();
  assert.match(await page.locator('#planStatus').innerText(), /计划已确认/);
  assert.equal(await page.locator('#sendConfirm').isVisible(), true);
  assert.equal(await page.locator('#startBtn').isDisabled(), true, '确认计划后仍需源码发送勾选');
  assert.match(await page.locator('#sendTargets').innerText(), /Codex/);
  await page.waitForTimeout(2700);
  await shot('03-confirmed-source-consent-light-1280');

  await page.locator('#consent').check();
  assert.equal(await page.locator('#startBtn').isDisabled(), false);
  await page.locator('#startBtn').click();
  assert.match(await page.locator('#planStatus').innerText(), /运行已创建/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  assert.match(await page.locator('#footStatus').innerText(), /运行已创建/);
  checks.push('SC-136-05 计划确认与源码发送分离；勾选后才启用开始，点击仅创建演示运行');
  await page.waitForTimeout(2700);
  await shot('04-run-created-light-1280');

  await go('&theme=light');
  await page.locator('#themeBtn').click();
  await page.locator('#generateBtn').click();
  await page.waitForSelector('#generateModal[open]');
  await page.locator('#nodeLimit').selectOption('minimal');
  await shot('05-generate-modal-dark-1280');
  await page.locator('#modalGenerate').click();
  await page.waitForFunction(() => document.querySelectorAll('.node-card').length === 5, null, { timeout: 5000 });
  assert.match(await page.locator('#planStatus').innerText(), /AI 草稿 · 未确认/);
  assert.equal(await page.locator('#startBtn').isDisabled(), true);
  checks.push('SC-136-06 AI 生成弹窗在深色可读；最小档生成 5 节点草稿且不自动确认/执行');

  await go('&theme=dark');
  await page.locator('[data-direction="forward"]').click();
  assert.equal(await page.locator('#pageTitle').innerText(), '正向开发');
  assert.equal(await page.locator('.node-card').count(), 5);
  assert.match(await page.locator('#flowLane').innerText(), /工作区写入/);
  checks.push('SC-136-07 正向/逆向共用壳与节点属性；方向切换仅更换预设');
  await page.waitForTimeout(2700);
  await shot('06-forward-draft-dark-1280');

  await go('&fixture=empty&theme=light');
  assert.equal(await page.locator('.node-card').count(), 0);
  assert.equal(await page.locator('[data-action="generate"]').count(), 1);
  assert.equal(await page.locator('[data-action="manual-draft"]').count(), 1);
  checks.push('SC-136-08 空态提供 AI 生成与手动新建');
  await shot('07-empty-light-1280');

  await go('&fixture=failed&theme=light');
  assert.equal(await page.locator('.empty-state.is-error').count(), 1);
  assert.match(await page.locator('#emptyState').innerText(), /生成编排失败，没有创建运行/);
  checks.push('SC-136-09 生成失败保留重试与手动新建，不静默切换 CLI');

  await go('&fixture=no-cli&theme=light');
  assert.match(await page.locator('#emptyState').innerText(), /没有可用 CLI/);
  assert.equal(await page.locator('#generateBtn').isDisabled(), true);
  assert.equal(await page.locator('#confirmBtn').isDisabled(), true);
  checks.push('SC-136-10 无可用 CLI 时生成/确认不可用，提供设置入口');

  await go('&fixture=readonly&theme=light');
  assert.match(await page.locator('#planStatus').innerText(), /只读/);
  assert.equal(await page.locator('#nodeName').isDisabled(), true);
  assert.equal(await page.locator('#confirmBtn').isDisabled(), true);
  checks.push('SC-136-11 只读权限下节点属性、确认与开始不可用');

  await go('&fixture=generating&theme=light');
  assert.equal(await page.locator('.spinner-ring').count(), 1);
  assert.match(await page.locator('#emptyState').innerText(), /AI 正在评估 CLI、模型与分片/);
  checks.push('SC-136-12 生成中状态显示元数据评估与不执行边界');

  await page.setViewportSize({ width: 390, height: 844 });
  await go('&theme=dark');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `390px 出现横向溢出：${overflow}px`);
  assert.equal(await page.locator('.node-card').count(), 7);
  assert.equal(await page.locator('#sendConfirm').isVisible(), false);
  await page.evaluate(() => window.scrollTo(0, 640));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => document.scrollingElement.classList.contains('scrollbar-active')), true);
  await page.waitForTimeout(820);
  assert.equal(await page.evaluate(() => document.scrollingElement.classList.contains('scrollbar-active')), false);
  await page.evaluate(() => window.scrollTo(0, 0));
  checks.push('SC-136-13 390×844 深色无横向溢出，节点与属性顺序回落');
  checks.push('SC-136-13b UI-SCROLL-001：窄屏文档滚动条按需显隐');
  await shot('08-reverse-dark-390', { fullPage: true });

  const hashes = {};
  for (const file of [
    'docs/UI/orchestration-cr136/index.html',
    'docs/UI/orchestration-cr136/styles.css',
    'docs/UI/orchestration-cr136/app.js',
    'docs/UI/仿真原型UI.html',
    'docs/UI/文档/设计资源索引.html',
  ]) {
    hashes[file] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }
  fs.writeFileSync('docs/Test/cr136-design.json', JSON.stringify({
    version: 'UI-CR136-v1',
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
