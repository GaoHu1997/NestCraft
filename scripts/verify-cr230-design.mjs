import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const evidence = path.resolve('docs/Test/screenshots/cr230-design');
fs.mkdirSync(evidence, { recursive: true });
const protectedPaths = ['src/modules/orchestration/templates.ts', 'src-tauri/src/commands/orchestration/flow.rs', 'src-tauri/src/commands/orchestration/runtime.rs', 'src-tauri/src/commands/orchestration/run.rs', 'package.json'];
const fingerprint = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(protectedPaths.map(file => [file, fingerprint(file)]));
const checks = [];
const errors = [];
const check = (name, pass, detail = '') => { checks.push({ name, pass: Boolean(pass), detail }); console.log((pass ? '通过' : '失败') + '：' + name); };
const browser = await chromium.launch({ channel: 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const shot = name => page.screenshot({ path: path.join(evidence, name + '.png') });
const go = async dark => {
  const target = new URL(pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')));
  target.searchParams.set('design', 'refactor-report-cr230');
  if (dark) target.searchParams.set('theme', 'dark');
  await page.goto(target.href);
  await page.locator('#report section').last().waitFor();
};
try {
  await go(false);
  check('唯一公开入口直接打开已登记内部资源', page.url().includes('refactor-report-cr230/index.html'));
  for (const state of ['low', 'unscored', 'partial', 'exhausted', 'unavailable', 'file-failed', 'pending']) {
    await page.selectOption('#scene', state);
    check(state + '：九章报告始终可见', await page.locator('#report section').count() === 9 && await page.locator('#report').isVisible());
    check(state + '：合成及真实回执边界明确', (await page.locator('main').innerText()).includes('不是真实项目发现') && (await page.locator('#actual').innerText()).includes(state === 'file-failed' ? '未生成' : '暂无真实运行回执'));
    check(state + '：不以评分遮挡报告或伪造文件', await page.locator('#download').isVisible() === (state !== 'file-failed'));
    if (state === 'unavailable') check('无材料不混入确定业务结论', !(await page.locator('#report').innerText()).includes('BIZ-01') && (await page.locator('#report').innerText()).includes('未能开展有效业务分析'));
    if (state === 'unscored') check('评分失败不填零且说明原因', await page.locator('#score').innerText() === '未评分' && (await page.locator('#scoreNote').innerText()).includes('超时'));
    if (state === 'exhausted') check('两轮耗尽明确保留历史，不伪造新文件链接', await page.locator('#previous').isVisible() && (await page.locator('#version').innerText()).includes('v3') && await page.locator('#previous a').count() === 1);
    await shot('state-' + state);
  }
  const sample = fs.readFileSync('docs/UI/refactor-report-cr230/sample-report.md', 'utf8');
  check('完整合成样例实际存在且九章无空壳', (sample.match(/^## [一二三四五六七八九]、/gm) || []).length === 9 && sample.length > 2000 && sample.includes('不是当前项目'));
  await page.selectOption('#scene', 'low');
  const draft = '业务规则待确认：登记完成与更正。';
  await page.locator('#notes').fill(draft);
  await page.locator('#notes').evaluate(element => element.setSelectionRange(3, 9));
  await page.selectOption('#scene', 'partial');
  await page.click('#theme');
  check('状态与主题切换不清草稿或选区', await page.locator('#notes').evaluate((element, expected) => element.value === expected && element.selectionStart === 3 && element.selectionEnd === 9, draft));
  for (const dark of [false, true]) {
    for (const width of [1440, 1100, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1100 ? 700 : 900 });
      await go(dark);
      check((dark ? '深' : '浅') + '色 ' + width + '：正文无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      check((dark ? '深' : '浅') + '色 ' + width + '：报告与交付清单保留', await page.locator('#report section').count() === 9 && await page.locator('.delivery').isVisible());
      await shot((dark ? 'dark' : 'light') + '-' + width);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await go(false);
  await page.waitForTimeout(850);
  check('UI-SCROLL-001：初始隐藏', await page.evaluate(() => !document.documentElement.classList.contains('scrollbar-active')));
  await page.locator('h1').hover();
  check('UI-SCROLL-001：静止悬停不唤醒', await page.evaluate(() => !document.documentElement.classList.contains('scrollbar-active')));
  const widthBefore = await page.locator('main').evaluate(element => element.getBoundingClientRect().width);
  await shot('scroll-01-idle');
  await page.evaluate(() => window.scrollBy(0, 350));
  await page.waitForTimeout(100);
  check('UI-SCROLL-001：正文实际滚动显示', await page.evaluate(() => document.documentElement.classList.contains('scrollbar-active')));
  await shot('scroll-02-active');
  await page.waitForTimeout(350);
  await page.evaluate(() => window.scrollBy(0, 45));
  await page.waitForTimeout(400);
  check('UI-SCROLL-001：连续滚动续时', await page.evaluate(() => document.documentElement.classList.contains('scrollbar-active')));
  await page.waitForTimeout(450);
  check('UI-SCROLL-001：停止700ms后隐藏且宽度不变', await page.evaluate(() => !document.documentElement.classList.contains('scrollbar-active')) && widthBefore === await page.locator('main').evaluate(element => element.getBoundingClientRect().width));
  await shot('scroll-03-stopped');
  await page.locator('#report summary').click();
  await page.locator('.evidence').scrollIntoViewIfNeeded();
  await page.waitForTimeout(850);
  const evidenceWidth = await page.locator('.evidence').evaluate(element => element.clientWidth);
  await shot('nested-01-idle');
  await page.locator('.evidence').evaluate(element => element.scrollTop = 70);
  await page.waitForTimeout(100);
  check('UI-SCROLL-001：嵌套滚动仅目标显示', await page.locator('.evidence').evaluate(element => element.scrollTop > 0 && element.classList.contains('scrollbar-active')) && await page.evaluate(() => !document.documentElement.classList.contains('scrollbar-active')));
  await shot('nested-02-active');
  await page.waitForTimeout(800);
  check('UI-SCROLL-001：嵌套停止隐藏且宽度不变', await page.locator('.evidence').evaluate(element => !element.classList.contains('scrollbar-active')) && evidenceWidth === await page.locator('.evidence').evaluate(element => element.clientWidth));
  await shot('nested-03-stopped');
  await page.locator('#notes').fill(Array.from({ length: 30 }, (_, index) => '原生输入第' + (index + 1) + '行：待补规则。').join('\n'));
  await page.locator('#notes').evaluate(element => { element.setSelectionRange(2, 8); element.scrollTop = 0; });
  await page.waitForTimeout(850);
  const inputState = await page.locator('#notes').evaluate(element => ({ value: element.value, width: element.clientWidth }));
  await page.locator('#notes').focus();
  check('UI-SCROLL-001：聚焦不唤醒原生输入滚动条', await page.locator('#notes').evaluate(element => !element.classList.contains('scrollbar-active')));
  await page.locator('#notes').evaluate(element => element.scrollTop = 90);
  await page.waitForTimeout(100);
  check('UI-SCROLL-001：原生输入实际滚动显示', await page.locator('#notes').evaluate(element => element.classList.contains('scrollbar-active')));
  await shot('input-01-active');
  await page.waitForTimeout(800);
  check('UI-SCROLL-001：原生输入隐藏后文本选区宽度保持', await page.locator('#notes').evaluate((element, expected) => !element.classList.contains('scrollbar-active') && element.value === expected.value && element.selectionStart === 2 && element.selectionEnd === 8 && element.clientWidth === expected.width, inputState));
  await shot('input-02-stopped');
  check('演示无页面脚本异常', errors.length === 0, errors.join('; '));
  for (const file of protectedPaths) check('验证期间只读保护：' + file, before[file] === fingerprint(file));
} catch (error) {
  check('验证脚本执行完成', false, error.stack || String(error));
} finally {
  const resources = ['docs/UI/refactor-report-cr230/index.html', 'docs/UI/refactor-report-cr230/sample-report.md', 'docs/UI/仿真原型UI.html', 'docs/UI/文档/UI-CR049-滚动条按需显示.md'];
  fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ executedAt: new Date().toISOString(), browser: browser.version(), checks, errors, resources: Object.fromEntries(resources.map(file => [file, fingerprint(file)])), protectedBefore: before, summary: { passed: checks.filter(item => item.pass).length, total: checks.length } }, null, 2));
  await browser.close();
}
if (checks.some(item => !item.pass)) process.exitCode = 1;
