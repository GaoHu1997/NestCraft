import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const playwright = process.env.CR144_PLAYWRIGHT;
const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright');
const output = resolve('docs/Test/cr144-f025');
const entry = pathToFileURL(resolve('docs/UI/仿真原型UI.html'));
entry.searchParams.set('design', 'cr107-platform');
const hashes = {};
for (const file of ['docs/UI/platform-runtime/index.html', 'docs/UI/platform-runtime/reconcile.js', 'docs/UI/workbench-v4/base.css', 'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md']) {
  hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex');
}
const samples = [
  ['normal', '等待请求'],
  ['unknown', '上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；为避免重复操作，相关操作仍被阻止，核实前不能重试。'],
  ['interrupted', '上一轮未能完成。原问题已保留，未自动重新发送。可输入新的消息继续。'],
];
const browser = await chromium.launch({
  executablePath: process.env.CR144_CHROME,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});
const results = [];
const proof = { version: 'UI-CR107-025-v4', browser: browser.version(), checkedAt: new Date().toISOString(), hashes, results };
await mkdir(output, { recursive: true });

async function checkScene(theme, viewport) {
  const name = `${theme}-${viewport.width}`;
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const verify = (check, passed) => {
    results.push({ name, check, passed: Boolean(passed) });
    assert.ok(passed, `${name}: ${check}`);
  };
  const screenshot = scene => page.screenshot({ path: join(output, `design-${name}-${scene}.png`) });
  try {
    await page.goto(entry.href);
    const recovery = page.getByLabel('演示恢复状态');
    await recovery.waitFor();
    verify('唯一入口定位到 v4', page.url().includes('/platform-runtime/index.html') && (await page.title()).includes('v4'));
    if (theme === 'dark') await page.getByRole('button', { name: '切换主题' }).click();
    const status = page.getByRole('status');
    for (const [state, text] of samples) {
      await recovery.selectOption(state);
      verify(`${state} 恢复提示`, await status.textContent() === text);
      verify(`${state} 没有操作对账入口`, await page.getByText('操作对账', { exact: true }).count() === 0);
      verify(`${state} 无根级水平溢出`, await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
      await screenshot(state);
    }
    const permission = page.locator('#mode');
    const request = page.getByRole('button', { name: '模拟知识文档写入' });
    const dialog = page.getByRole('dialog');
    const draft = page.getByLabel('草稿');
    await draft.fill('现有草稿，请保留文字与选区。');
    await draft.evaluate(editor => editor.setSelectionRange(2, 7, 'backward'));
    await permission.selectOption('full');
    await request.click();
    verify('完全访问状态没有通用审批', await dialog.count() === 0 && (await status.textContent()).includes('按完全访问权限执行'));
    await screenshot('full');
    await permission.selectOption('readonly');
    await request.click();
    verify('只读写入被拒绝', await dialog.count() === 0 && (await status.textContent()).includes('被只读权限拒绝'));
    await permission.selectOption('limited');
    await page.getByRole('button', { name: '模拟长参数' }).click();
    await dialog.waitFor();
    const parameters = dialog.locator('pre');
    const observe = () => parameters.evaluate(element => ({ top: element.scrollTop, width: element.clientWidth, overflow: element.scrollHeight > element.clientHeight, color: getComputedStyle(element).scrollbarColor, transparent: !element.classList.contains('is-scrolling'), parentActive: element.parentElement.classList.contains('is-scrolling') }));
    const initial = await observe();
    verify('参数可滚动且初始隐藏滑块', initial.overflow && initial.transparent && initial.color === 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)');
    await parameters.hover();
    verify('仅悬停不唤醒滑块', (await observe()).transparent);
    await screenshot('scroll-idle');
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(() => document.querySelector('dialog pre').scrollTop > 0 && document.querySelector('dialog pre').classList.contains('is-scrolling'));
    const firstScroll = await observe();
    const expectedColor = theme === 'dark' ? 'rgb(125, 135, 148)' : 'rgb(164, 171, 181)';
    verify('实际滚动显示主题滑块并保持宽度、隔离父区', firstScroll.color.startsWith(expectedColor) && firstScroll.width === initial.width && !firstScroll.parentActive);
    await screenshot('scroll-active');
    await page.waitForTimeout(350);
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(previous => document.querySelector('dialog pre').scrollTop > previous, firstScroll.top);
    await page.waitForTimeout(380);
    verify('连续滚动延长显隐计时', !(await observe()).transparent);
    await page.waitForFunction(() => !document.querySelector('dialog pre').classList.contains('is-scrolling'), undefined, { timeout: 2500 });
    const stopped = await observe();
    verify('停止后恢复透明且宽度、位置保持', stopped.transparent && stopped.width === initial.width && stopped.top > firstScroll.top);
    await screenshot('scroll-stopped');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    verify('拒绝后关闭等待且草稿、选区保持', await dialog.count() === 0 && (await status.textContent()).includes('用户拒绝') && await draft.evaluate(editor => editor.value === '现有草稿，请保留文字与选区。' && editor.selectionStart === 2 && editor.selectionEnd === 7 && editor.selectionDirection === 'backward'));
    await request.click();
    await dialog.getByRole('button', { name: '停止本轮' }).click();
    verify('停止后关闭待审并显示未执行', await dialog.count() === 0 && (await status.textContent()).includes('未开始的请求未执行'));
    verify('无页面异常', errors.length === 0);
  } finally {
    await page.close();
  }
}

try {
  for (const theme of ['light', 'dark']) {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
      await checkScene(theme, viewport);
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'design-results.json'), `${JSON.stringify(proof, null, 2)}\n`);
}
console.log(`${results.filter(result => result.passed).length}/${results.length}`);
