import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const out = resolve('docs/Test/cr121/design-v3');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--no-proxy-server'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const checks = [], errors = [];
page.on('pageerror', e => errors.push(e.message));
const base = pathToFileURL(resolve('docs/UI/orchestration-cr121/index.html')).href;

try {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('#authControl').count(), 1);
  assert.match(await page.locator('#authControl').innerText(), /项目执行已授权/);
  assert.equal(await page.getByRole('button', { name: '撤销授权', exact: true }).count(), 1);
  assert.equal(await page.locator('.auth-note').count(), 0);
  await page.screenshot({ path: resolve(out, 'edit-authorized-light.png') });
  checks.push('编辑视图默认已授权且撤销入口常驻可见');

  await page.locator('[data-view="run"]').click();
  await page.waitForTimeout(120);
  assert.equal(await page.getByRole('button', { name: '撤销授权', exact: true }).count(), 1);
  await page.screenshot({ path: resolve(out, 'run-authorized-light.png') });
  checks.push('运行视图授权入口可见');

  await page.getByRole('button', { name: '撤销授权', exact: true }).click();
  assert.match(await page.locator('dialog[open]').innerText(), /本项目默认已授权编排执行/);
  assert.equal(await page.getByRole('button', { name: '确认撤销', exact: true }).isDisabled(), true);
  await page.locator('#authReason').fill('设计验证撤销');
  await page.getByRole('button', { name: '确认撤销', exact: true }).click();
  await page.waitForTimeout(150);
  assert.match(await page.locator('#authControl').innerText(), /项目执行未授权/);
  assert.equal(await page.getByRole('button', { name: '授权执行', exact: true }).count(), 1);
  await page.screenshot({ path: resolve(out, 'run-revoked-light.png') });
  checks.push('撤销后显示未授权状态与恢复入口');

  await page.getByRole('button', { name: '授权执行', exact: true }).click();
  await page.locator('#authReason').fill('设计验证恢复');
  await page.getByRole('button', { name: '确认授权', exact: true }).click();
  await page.waitForTimeout(150);
  assert.match(await page.locator('#authControl').innerText(), /项目执行已授权/);
  checks.push('重新授权恢复');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.getByRole('button', { name: '撤销授权', exact: true }).isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: resolve(out, 'edit-authorized-390.png') });
  checks.push('390窄屏入口可见且无横向溢出');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + '?theme=dark', { waitUntil: 'domcontentloaded' });
  assert.match(await page.locator('#authControl').innerText(), /项目执行已授权/);
  await page.screenshot({ path: resolve(out, 'edit-authorized-dark.png') });
  checks.push('深色主题状态与入口');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  const hashes = Object.fromEntries(
    ['index.html', 'orchestration.css', 'orchestration.js'].map(name => [
      name,
      createHash('sha256').update(readFileSync(resolve('docs/UI/orchestration-cr121', name))).digest('hex'),
    ]),
  );
  writeFileSync(
    resolve(out, 'results.json'),
    JSON.stringify({ checks, errors, hashes, executedAt: new Date().toISOString() }, null, 2),
  );
  console.log(JSON.stringify({ checks, errors, hashes }, null, 2));
}
