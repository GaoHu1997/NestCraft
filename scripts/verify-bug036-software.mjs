/* BUG-036 软件侧验证：AI 对话框权限档位与「设置 → SDK 与 CLI」同源。
   前置：`npx vite --port 1420` 在运行；使用 ?preview=design 隔离夹具，不连接真实 CLI。
   输出：docs/Test/screenshots/bug036-software/*.png 与 docs/Test/bug036-software-evidence.json */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const APP = process.env.BUG036_APP || 'http://localhost:1420';
const OUT = 'docs/Test/screenshots/bug036-software';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const checks = [];
page.on('pageerror', e => errors.push(e.message));
const shot = name => page.screenshot({ path: `${OUT}/${name}.png` });

async function openProject() {
  await page.goto(`${APP}/?preview=design`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1200);
  await page.getByText('项目管理', { exact: true }).first().click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: '打开' }).first().click();
  await page.waitForSelector('.chat-ctl-chip.perm', { timeout: 15000 });
  await page.waitForTimeout(800);
}
async function openPermission() {
  await page.locator('.chat-ctl-chip.perm').click();
  await page.locator('[data-chat-overlay="perm"]').last().waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(250);
}
async function permRows() {
  return page.locator('[data-chat-overlay="perm"] .chat-menu-row.perm').evaluateAll(nodes => nodes.map(n => ({
    text: n.innerText.replace(/\s+/g, ' ').trim(),
    selected: n.classList.contains('sel'),
    disabled: n.getAttribute('disabled') !== null || n.getAttribute('aria-disabled') === 'true',
  })));
}
async function switchCli(cliId) {
  await page.locator('.chat-ctl-chip.cli').click();
  await page.waitForTimeout(600);
  await page.locator('[data-chat-overlay="cli"] .chat-menu-row').filter({ hasText: cliId }).first().click();
  await page.waitForTimeout(600);
  // 非空会话切 CLI 会先确认另建会话；空会话则直接切走。
  const dialog = page.locator('dialog[open]', { hasText: '切换 CLI 将另建会话' });
  if (await dialog.count()) {
    await dialog.getByRole('button', { name: '确认' }).click();
    await page.waitForTimeout(1500);
  }
  await page.waitForSelector('.chat-ctl-chip.perm', { timeout: 10000 });
}

try {
  await openProject();
  const runtimeChip = await page.locator('.chat-ctl-chip.cli').getAttribute('aria-label');
  checks.push(`当前运行时：${runtimeChip}`);

  await openPermission();
  let rows = await permRows();
  assert.equal(rows.length, 5, `默认 CLI 权限档位数不符：${rows.map(r => r.text).join(' | ')}`);
  assert.ok(rows.every(r => !r.disabled), `存在不可选项：${rows.filter(r => r.disabled).map(r => r.text).join(' | ')}`);
  assert.ok(!rows.some(r => /未核验|未验证|暂未核验/.test(r.text)), `仍有未核验项：${rows.map(r => r.text).join(' | ')}`);
  checks.push('默认 CLI 五档全部可选、无未核验灰项');
  await shot('01-default-perm');

  await page.locator('[data-chat-overlay="perm"] .chat-pop-close').click();
  await switchCli('grok');
  await openPermission();
  rows = await permRows();
  assert.equal(rows.length, 3, `grok 权限档位数不符：${rows.map(r => r.text).join(' | ')}`);
  assert.ok(rows.every(r => !r.disabled), `grok 存在不可选项：${rows.filter(r => r.disabled).map(r => r.text).join(' | ')}`);
  assert.ok(!rows.some(r => /未核验|未验证|暂未核验/.test(r.text)), `grok 仍有未核验项：${rows.map(r => r.text).join(' | ')}`);  assert.ok(!rows.some(r => /自动审核|规划模式/.test(r.text)), `grok 出现不支持的档位：${rows.map(r => r.text).join(' | ')}`);
  checks.push('grok 只显示三档且无灰项');
  await shot('02-grok-perm');

  /* 3. 切 CLI 时旧档位不属于新 CLI：回落到首档并持久化，不带着失效档位继续 */
  await page.locator('[data-chat-overlay="perm"] .chat-pop-close').click();
  await switchCli('claude');
  await openPermission();
  await page.locator('[data-chat-overlay="perm"] .chat-menu-row.perm', { hasText: '自动审核' }).first().click();
  await page.waitForTimeout(350);
  const autoChip = (await page.locator('.chat-ctl-chip.perm').innerText()).trim();
  assert.equal(autoChip, '自动审核', `claude 上未能选中自动审核：${autoChip}`);
  await switchCli('grok');
  const chipText = (await page.locator('.chat-ctl-chip.perm').innerText()).trim();
  if (chipText !== '默认模式') {
    console.log('DEBUG cli chip:', await page.locator('.chat-ctl-chip.cli').getAttribute('aria-label'));
    console.log('DEBUG dialogs:', await page.locator('dialog[open]').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label'))));
    console.log('DEBUG toasts:', await page.locator('[class*="toast"]').allInnerTexts());
    console.log('DEBUG perm title:', await page.locator('.chat-ctl-chip.perm').getAttribute('title'));
  }
  assert.equal(chipText, '默认模式', `切 CLI 后失效档位未回落：${chipText}`);
  checks.push('旧档位不属于新 CLI 时回落首档');
  await shot('03-grok-after-stale');

  assert.deepEqual(errors, [], `页面异常：${errors.join(' | ')}`);
  fs.writeFileSync('docs/Test/bug036-software-evidence.json', JSON.stringify({ app: APP, checks, errors, screenshots: OUT }, null, 2));
  console.log(JSON.stringify({ checks, errors, screenshots: OUT }, null, 2));
} finally {
  await browser.close();
}
