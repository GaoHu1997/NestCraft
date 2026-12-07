/**
 * BUG-025 真机拖动验证：连接真实 Tauri/WebView2 页面，验证供应商与模型拖动、
 * 重载持久化和键盘等价，并在结束时恢复原始顺序。
 *
 * 前置（先启动正式开发构建）：
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9223'
 *   $env:WEBVIEW2_USER_DATA_FOLDER="$env:TEMP\nestcraft-bug025-webview2"
 *   src-tauri\target\debug\agent-workbench.exe
 *
 * 用法：node scripts/verify-bug025-tauri-drag.mjs
 * 输出：docs/Test/bug025-tauri-drag.json + docs/Test/screenshots/bug025-tauri/*.png
 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const CDP = process.env.BUG025_CDP || 'http://127.0.0.1:9223';
const OUT = 'docs/Test/screenshots/bug025-tauri';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.connectOverCDP(CDP);
const page = browser.contexts().flatMap(context => context.pages()).find(item => item.url().includes('localhost:1420'));
if (!page) throw new Error('未找到 Tauri 页面，请确认应用已启动');

const errors = [];
page.on('pageerror', error => errors.push(error.message));
const checks = [];

const waitShell = async () => {
  await page.waitForFunction(() => document.readyState !== 'loading' && !!document.querySelector('button[aria-label="设置与账户"]'), null, { timeout: 20000 });
  await page.waitForTimeout(500);
};
const reload = async () => {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
  await waitShell();
};
const openModels = async () => {
  if (await page.locator('dialog.set-modal[open]').count() === 0) {
    await page.locator('button[aria-label="设置与账户"]').click();
    await page.locator('dialog.set-modal[open]').waitFor();
  }
  await page.getByRole('button', { name: '模型管理' }).click();
  await page.waitForTimeout(400);
};
const closeSettings = async () => {
  if (await page.locator('dialog.set-modal[open]').count()) {
    await page.getByLabel('关闭设置').click();
    await page.waitForTimeout(300);
  }
};
const providerNames = () => page.locator('.set-provider-card .set-provider-info b').allInnerTexts();
const closeOpenProvider = async () => {
  if (await page.locator('.set-provider-card.open').count()) {
    await page.locator('.set-provider-card.open .set-provider-select').click();
    await page.waitForTimeout(250);
  }
};
const openFirstProviderModels = async () => {
  await closeOpenProvider();
  await page.locator('.set-provider-card').first().locator('.set-provider-select').click();
  await page.waitForTimeout(300);
  await page.locator('.set-provider-card.open .set-tabs button', { hasText: '模型配置' }).click();
  await page.waitForTimeout(350);
};
const modelNames = () => page.locator('.set-provider-card.open .set-model-item b').allInnerTexts();
const dragFirstBelowSecond = async (selector) => {
  const rows = page.locator(selector);
  const handle = await rows.first().locator('.set-drag').boundingBox();
  const target = await rows.nth(1).boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 8, handle.y + handle.height / 2 + 8, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.78, { steps: 12 });
  await page.waitForTimeout(220);
  await page.mouse.up();
  await page.waitForTimeout(1100);
};

try {
  await reload();
  await openModels();

  assert.equal(await page.locator('.cr085-count').count(), 0, '顶部供应商统计未移除');
  assert.equal(/\d+\s*个在用供应商/.test(await page.locator('.set-scroll').innerText()), false, '页面仍显示顶部供应商统计');
  checks.push('AC-CR099-13 正式软件顶部统计已移除');

  const providers = await providerNames();
  assert.ok(providers.length >= 2, `供应商不足两个：${providers.join('/')}`);
  await dragFirstBelowSecond('.set-provider-card');
  const swappedProviders = await providerNames();
  assert.deepEqual(swappedProviders, [providers[1], providers[0]], `供应商拖动失败：${swappedProviders.join('/')}`);
  checks.push('AC-BUG025-01 供应商鼠标拖动成功');
  await page.screenshot({ path: `${OUT}/provider-swapped.png` });

  await reload();
  await openModels();
  assert.deepEqual(await providerNames(), swappedProviders, '供应商顺序重载后未保持');
  checks.push('AC-BUG025-01a 供应商顺序重载后保持');
  await dragFirstBelowSecond('.set-provider-card');
  assert.deepEqual(await providerNames(), providers, '供应商顺序恢复失败');
  checks.push('AC-BUG025-01b 供应商原始顺序已恢复');

  await openFirstProviderModels();
  const models = await modelNames();
  assert.ok(models.length >= 2, `模型不足两个：${models.join('/')}`);
  await dragFirstBelowSecond('.set-provider-card.open .set-model-item');
  const swappedModels = await modelNames();
  assert.deepEqual(swappedModels, [models[1], models[0]], `模型拖动失败：${swappedModels.join('/')}`);
  checks.push('AC-BUG025-02 模型鼠标拖动成功');
  await page.screenshot({ path: `${OUT}/model-swapped.png` });

  await reload();
  await openModels();
  await openFirstProviderModels();
  assert.deepEqual(await modelNames(), swappedModels, '模型顺序重载后未保持');
  checks.push('AC-BUG025-02a 模型顺序重载后保持');
  await dragFirstBelowSecond('.set-provider-card.open .set-model-item');
  assert.deepEqual(await modelNames(), models, '模型顺序恢复失败');
  checks.push('AC-BUG025-02b 模型原始顺序已恢复');

  await reload();
  await openModels();
  const beforeKeyboard = await providerNames();
  await page.locator('.set-provider-card').first().locator('.set-drag').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(1000);
  assert.deepEqual(await providerNames(), [beforeKeyboard[1], beforeKeyboard[0]], '键盘排序失败');
  await page.locator('.set-provider-card').first().locator('.set-drag').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(1000);
  assert.deepEqual(await providerNames(), beforeKeyboard, '键盘排序恢复失败');
  checks.push('AC-BUG025-03 键盘 Alt+↑/↓ 排序成功且已恢复');
  await page.screenshot({ path: `${OUT}/final-models.png` });

  assert.deepEqual(errors, [], `页面异常：${errors.join(' | ')}`);
  const result = { checks, providers, models, errors, screenshots: OUT };
  fs.writeFileSync('docs/Test/bug025-tauri-drag.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await closeSettings().catch(() => {});
  await browser.close();
}
