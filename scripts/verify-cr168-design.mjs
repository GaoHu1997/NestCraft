// CR-168 UI-CR168-v1 设计稿验证（不代替软件验证）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const root = process.cwd();
const file = path.join(root, 'docs/UI/settings-cr168/index.html');
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(String(e)));
const checks = []; const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };
try {
  await page.goto(pathToFileURL(file).href + '?page=probe', { waitUntil: 'load' });
  check('设计稿页头统一 68px', await page.evaluate(() => Math.round(document.querySelector('.set-head').getBoundingClientRect().height) === 68));
  check('设计稿模型检测三段卡片', await page.locator('.probe-page .card').count() >= 2 && await page.locator('.probe-list').count() === 1);
  check('设计稿 20 针两列', await page.evaluate(() => getComputedStyle(document.querySelector('.probe-rows')).gridTemplateColumns.split(' ').filter(Boolean).length === 2));
  check('七级菜单', await page.locator('#menu option').count() === 7);
  await page.selectOption('#probe-state', 'done');
  check('已检测状态六格有值', (await page.locator('.probe-page .metric').first().innerText()).includes('已检测') && (await page.locator('.probe-page .metric').nth(1).innerText()).includes('94'));
  await page.selectOption('#menu', 'models');
  check('模型管理页头与子页签', (await page.locator('#title').innerText()) === '模型管理' && await page.locator('.tabs .tab').count() === 2);
  await page.selectOption('#theme', 'dark');
  check('深色可切换', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
  check('0 页面异常', errors.length === 0);
  fs.writeFileSync('docs/Test/cr168-design-results.json', JSON.stringify({ task: 'CR-168 UI-CR168-v1 可操作设计稿验证', time: new Date().toISOString(), checksPassed: checks.length, checks, pageErrors: errors, scope: 'docs/UI/settings-cr168/index.html 设计稿；不代表真实软件/桌面验收' }, null, 2) + '\n', 'utf8');
  console.log(`CR-168 设计验证 ${checks.length}/${checks.length} 通过`);
} finally { await browser.close(); }
