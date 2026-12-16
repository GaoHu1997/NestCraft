import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.UI_PLAYWRIGHT_PATH || 'playwright');
const output = join(import.meta.dirname, 'evidence-reverse-v5-20261213');
const entry = new URL('../仿真原型UI.html?design=orchestration&scene=reverse-v5', import.meta.url);
const browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_PATH, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const result = { browser: browser.version(), checks: [], images: [], errors: [] };
const verify = (condition, name) => {
  assert.ok(condition, name);
  result.checks.push(name);
};

try {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) result.errors.push('意外的外部请求'); });
  const dialog = page.locator('.reverse-v5');
  const text = async value => (await dialog.innerText()).includes(value);
  const choose = async value => dialog.locator('.v5-state').selectOption(value);
  const shot = async name => {
    await page.screenshot({ path: join(output, `${name}.png`) });
    result.images.push(name);
  };
  const fits = () => dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1 &&
    [...element.querySelectorAll('.v5-body,.v5-pane,.v5-card,.v5-templates,.v5-metrics,footer')]
      .every(part => part.scrollWidth <= part.clientWidth + 1));

  for (const [width, height, theme] of [[1280, 720, 'light'], [1280, 720, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry.href}&theme=${theme}`, { waitUntil: 'domcontentloaded' });
    await dialog.waitFor({ state: 'visible' });
    const label = `${width}-${theme}`;
    verify(await fits(), `${label} 创建与范围弹窗无横向溢出`);
    verify(await text('reverse@5') && await dialog.locator('.v5-template[aria-pressed="true"]').count() === 1, `${label} 新建默认选 reverse@5`);
    verify(await dialog.locator('.v5-template').nth(1).isDisabled() && await text('reverse@4'), `${label} 已保存 v4 保留原版本`);
    verify(await text('合成清单') && await text('排除 docs/、tests/ 与凭证'), `${label} 创建前显示冻结源与排除范围`);
    await shot(`create-${label}`);

    await choose('partial');
    verify(await text('第 1 轮已部分完成') && await text('已核实范围') && await text('仍未核清'), `${label} 部分完成时保留缺口`);
    verify(await dialog.locator('[data-v5="review"]').isEnabled() && await dialog.locator('[data-v5="continue"]').isEnabled(), `${label} 部分候选可审且可继续补扫`);
    await choose('limit');
    verify(await text('3/3 轮') && await dialog.locator('[data-v5="continue"]').isDisabled(), `${label} 达三轮上限后阻止自动续扫`);
    await shot(`round-limit-${label}`);
    await choose('stale');
    verify(await text('源码清单或依赖已变化') && await text('不能直接复用'), `${label} 源码变化触发复核`);
    await choose('unreadable');
    verify(await text('不会把读取失败当作空项目') && await dialog.locator('[data-v5="continue"]').isDisabled(), `${label} 读取失败不生成空树`);
    await choose('create');

    if (width === 390) {
      const active = element => element.evaluate(node => node.classList.contains('scrollbar-active'));
      const exercise = async (element, region) => {
        const before = await element.evaluate(node => [node.clientWidth, node.scrollHeight - node.clientHeight]);
        verify(before[1] > 10, `${label} ${region} 存在真实纵向溢出`);
        await element.evaluate(node => { node.scrollTop = 0; });
        await element.hover();
        await page.waitForTimeout(820);
        verify(!await active(element), `${label} ${region} 静止悬停时隐藏`);
        await element.evaluate(node => { node.scrollTop = Math.min(34, node.scrollHeight - node.clientHeight); });
        await page.waitForTimeout(80);
        verify(await active(element), `${label} ${region} 实际滚动时显示`);
        verify(!await active(dialog) && before[0] === await element.evaluate(node => node.clientWidth), `${label} ${region} 不唤醒外层且保持宽度`);
        await page.waitForTimeout(820);
        verify(!await active(element), `${label} ${region} 停止后 700ms 隐藏`);
      };
      await exercise(dialog.locator('.v5-source-list'), '源码范围');
      await choose('partial');
      await exercise(dialog.locator('.v5-domain-list'), '取证范围');
      await exercise(dialog.locator('.v5-log'), '运行记录');
      await shot(`partial-${label}`);
      await dialog.locator('[data-v5="review"]').click();
      const resultDialog = page.locator('.reverse-reconcile');
      verify(await resultDialog.evaluate(node => node.open) && await resultDialog.innerText().then(value => value.includes('取消预约')), `${label} 结果入口进入差异审核`);
      await resultDialog.locator('[data-rc="close"]').click();
      verify(await dialog.evaluate(node => !node.open), `${label} 返回时关闭当前入口且候选未被自动接纳`);
      await page.locator('.reverse-v5-launch').click();
      verify(await dialog.evaluate(node => node.open) && await text('部分结果可审'), `${label} 关闭再打开保留当前候选状态`);
    }
  }
  await page.goto(new URL('文档/设计资源索引.html', entry).href, { waitUntil: 'domcontentloaded' });
  await page.locator('a[href*="scene=reverse-v5"]').click();
  await dialog.waitFor({ state: 'visible' });
  verify(await text('reverse@5') && new URL(page.url()).searchParams.get('scene') === 'reverse-v5', '设计资源索引通过固定入口打开 reverse@5 创建页');
  assert.deepEqual(result.errors, []);
  console.log(JSON.stringify({ browser: result.browser, checks: result.checks.length, images: result.images.length, errors: result.errors }));
} finally {
  await browser.close();
  await writeFile(join(output, 'checks.json'), JSON.stringify(result, null, 2) + '\n');
}
