import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH);
const output = 'docs/Test/screenshots/editor-reading-20261210/design';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(pathToFileURL(path.resolve('docs/UI/editor-reading-20261210/index.html')).href);
  assert.equal(await page.locator('.file-type-icon.java').first().textContent(), 'J');
  await page.locator('#symbol').dispatchEvent('mousedown', { ctrlKey: true, button: 0 });
  assert.match(await page.locator('.note span').first().textContent(), /已定位/);
  await page.screenshot({ path: `${output}/normal-light.png` });
  await page.selectOption('#scenario', 'multiple');
  await page.click('#impl');
  assert.equal(await page.locator('.pick').count(), 13);
  await page.screenshot({ path: `${output}/multiple-light.png` });
  await page.locator('.list').evaluate(element => element.scrollTop = 120);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.list').evaluate(element => element.classList.contains('scrollbar-active')), true);
  await page.screenshot({ path: `${output}/scroll-active.png` });
  await page.waitForTimeout(850);
  assert.equal(await page.locator('.list').evaluate(element => element.classList.contains('scrollbar-active')), false);
  await page.screenshot({ path: `${output}/scroll-stopped.png` });
  for (const scenario of ['empty', 'method', 'pending', 'error']) {
    await page.selectOption('#scenario', scenario);
    await page.click('#impl');
    await page.screenshot({ path: `${output}/${scenario}-light.png` });
  }
  await page.click('#theme');
  await page.selectOption('#scenario', 'multiple');
  await page.click('#impl');
  await page.screenshot({ path: `${output}/multiple-dark.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await page.screenshot({ path: `${output}/normal-dark-narrow.png` });
  assert.deepEqual(errors, []);
  await writeFile(`${output}/result.json`, JSON.stringify({ design: 'UI-CR094-v2', staticAndInteraction: 'passed', errors, visualReview: 'pending' }, null, 2));
  console.log('设计交互检查通过；已保存10张截图，视觉判读另行记录。');
} finally { await browser.close(); }
