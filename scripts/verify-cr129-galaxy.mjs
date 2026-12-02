import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const packagePath = process.env.CR129_PLAYWRIGHT;
const { chromium } = await import(packagePath ? pathToFileURL(packagePath).href : 'playwright');
const out = 'docs/Test/screenshots/cr129-software';
const pageDir = 'docs/tmp/cr129-galaxy';
await mkdir(out, { recursive: true });
await mkdir(pageDir, { recursive: true });
await build({ entryPoints: ['scripts/cr129-galaxy-harness.tsx'], bundle: true, format: 'esm', outdir: pageDir, jsx: 'automatic' });
const entry = join(pageDir, 'index.html');
await writeFile(entry, '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="cr129-galaxy-harness.css"></head><body><div id="root"></div><script type="module" src="cr129-galaxy-harness.js"></script></body></html>');
const browser = await chromium.launch({
  executablePath: process.env.CR129_CHROME || undefined,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--allow-file-access-from-files', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const result = { browser: browser.version(), assertions: [], pageErrors: [] };
try {
  for (const [width, height] of [[1440, 900], [900, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    page.on('pageerror', error => result.pageErrors.push(String(error)));
    page.setDefaultTimeout(12000);
    const canvas = page.locator('canvas');
    const labels = page.locator('.ekg-galaxy-label:visible');
    const details = page.locator('.ekg-details');
    const body = page.locator('.ekg-detail-body');
    const sync = page.locator('.ekg-sync');
    const close = details.getByRole('button', { name: '关闭节点详情' });
    const shot = (name, element = page) => element.screenshot({ path: join(out, `${width}-${name}.png`) });
    const visibleLabels = () => labels.allTextContents();
    const info = () => body.evaluate(el => ({ width: el.clientWidth, top: el.scrollTop, color: getComputedStyle(el).scrollbarColor, active: el.classList.contains('scrollbar-active'), parentTop: el.closest('.entity-knowledge-graph').scrollTop }));
    const check = (name) => result.assertions.push(`${width} ${name}`);
    await page.goto(pathToFileURL(entry).href);
    await labels.first().waitFor();
    const allOverview = await visibleLabels();
    assert.ok(allOverview.length > 0 && allOverview.length <= (width === 390 ? 3 : 4));
    assert.equal(await details.count(), 0);
    assert.equal(await sync.count(), 0);
    await shot('light');
    check('图谱默认仅画布与少量标签');
    const hubLabel = labels.filter({ hasText: /^知识库$/ });
    if (await hubLabel.count()) {
      const hub = await hubLabel.boundingBox();
      for (const offset of [19, 15, 23, 12, 27, 32]) {
        await page.mouse.click(hub.x + hub.width / 2, hub.y - offset);
        if (await details.count()) break;
      }
      assert.equal(await details.getByRole('heading', { level: 2 }).textContent(), '知识库');
      await close.press('Escape');
      await details.waitFor({ state: 'hidden' });
      check('实际 WebGL 球体点击后打开本节点，Escape 关闭');
    }
    const labelPositions = () => labels.evaluateAll(items => items.map(item => [item.textContent, item.style.left, item.style.top]));
    const drag = async (button, x, y, endX, endY) => {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await page.mouse.move(endX, endY, { steps: 5 });
      await page.mouse.up({ button });
      await page.waitForTimeout(125);
    };
    const firstPositions = await labelPositions();
    await drag('left', width * .2, height * .2, width * .23, height * .18);
    assert.notDeepEqual(await labelPositions(), firstPositions);
    const rotated = await labelPositions();
    await drag('right', width * .2, height * .2, width * .22, height * .22);
    assert.notDeepEqual(await labelPositions(), rotated);
    await drag('right', width * .22, height * .22, width * .2, height * .2);
    await drag('left', width * .23, height * .18, width * .2, height * .2);
    check('鼠标拖动旋转、右键平移改变节点投影');
    await page.mouse.move(width / 2, height / 2);
    for (let i = 0; i < 18; i++) {
      await page.mouse.wheel(0, -65);
      await page.waitForTimeout(45);
      if (await labels.count() > allOverview.length) break;
    }
    await page.waitForFunction(count => document.querySelectorAll('.ekg-galaxy-label:not([hidden])').length > count, allOverview.length);
    const zoomed = await visibleLabels();
    assert.ok(zoomed.length <= 12);
    const overlap = await labels.evaluateAll(items => items.map(el => el.getBoundingClientRect()).some((a, index, all) => all.slice(index + 1).some(b => a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y)));
    assert.equal(overlap, false);
    await shot('zoom');
    check('真实滚轮扩大标签范围且不会重叠');
    await canvas.focus();
    await canvas.press('ArrowRight');
    assert.equal(await details.count(), 0);
    await canvas.press('Home');
    await canvas.press('Enter');
    await details.waitFor();
    assert.equal(await details.getByRole('heading', { level: 2 }).textContent(), '知识库');
    check('方向键只选择，回车打开节点详情');
    const before = await canvas.boundingBox();
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
      window.graphFixture.setState('running', false);
    });
    await sync.waitFor();
    assert.equal(await details.isVisible(), true);
    await shot('dark-sync-details');
    check('深色与同步提示共存，上一有效图及其详情可用');
    await body.hover();
    await page.waitForTimeout(780);
    const resting = await info();
    assert.equal(resting.active, false);
    assert.equal(resting.top, 0);
    await shot('scroll-1-idle', details);
    await page.mouse.wheel(0, 90);
    await page.waitForFunction(() => document.querySelector('.ekg-detail-body').scrollTop > 0);
    const scrolling = await info();
    assert.ok(scrolling.active && scrolling.color !== resting.color);
    await shot('scroll-2-active', details);
    await page.waitForTimeout(280);
    await page.mouse.wheel(0, 84);
    await page.waitForFunction(top => document.querySelector('.ekg-detail-body').scrollTop > top, scrolling.top);
    await page.waitForTimeout(280);
    assert.equal((await info()).active, true);
    await shot('scroll-3-continued', details);
    await page.waitForFunction(() => !document.querySelector('.ekg-detail-body').classList.contains('scrollbar-active'));
    const stopped = await info();
    assert.ok(!stopped.active && stopped.width === resting.width && stopped.parentTop === resting.parentTop);
    await shot('scroll-4-stopped', details);
    check('UI-SCROLL-001 四态实滚，父画布与浮层宽度不动');
    await page.evaluate(() => window.graphFixture.publish());
    await sync.waitFor({ state: 'hidden' });
    assert.equal(await details.isVisible(), true);
    await details.getByRole('button', { name: '打开来源文档' }).click();
    assert.deepEqual(await page.evaluate(() => window.graphFixture.opened()), { noteId: 'n0', path: '知识库.md' });
    await close.click();
    await details.waitFor({ state: 'hidden' });
    assert.deepEqual(await canvas.boundingBox(), before);
    await page.waitForFunction(() => document.activeElement.tagName === 'CANVAS');
    check('新发布保留详情，来源打开使用已授权节点，关闭恢复画布大小与焦点');
    if (width === 1440) {
      await page.evaluate(() => window.graphFixture.setLibrary('第二库'));
      await page.waitForFunction(() => [...document.querySelectorAll('.ekg-galaxy-label')].some(e => e.textContent === '第二库图谱'));
      assert.equal(await page.locator('.ekg-galaxy-label', { hasText: /^知识库$/ }).count(), 0);
      check('切库不显示上一库数据');
      for (const [state, text] of [['denied', '当前无权查看知识图谱。'], ['empty', '暂无知识图谱。'], ['building', '正在建立知识图谱…']]) {
        await page.evaluate(value => window.graphFixture.setState(value), state);
        await page.getByText(text, { exact: true }).waitFor();
        assert.equal(await canvas.count(), 0);
        check(`${state} 最简反馈不泄露节点`);
      }
      await page.evaluate(() => window.graphFixture.setState('error'));
      await page.getByText('暂时无法读取知识图谱。', { exact: true }).waitFor();
      await page.evaluate(() => window.graphFixture.setState('ready', false));
      await page.getByRole('button', { name: '重试' }).click();
      await labels.first().waitFor();
      check('读取失败通过原位重试恢复');
      await page.goto(pathToFileURL(entry).href + '?read-delay=1700');
      await page.getByText('正在读取知识图谱…', { exact: true }).waitFor();
      assert.equal(await canvas.count(), 0);
      await labels.first().waitFor();
      check('全新读取期间不渲染旧图');
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (context, ...args) {
          if (/webgl/i.test(context)) return null;
          return original.call(this, context, ...args);
        };
      });
      await page.goto(pathToFileURL(entry).href);
      await page.getByText('三维绘图暂不可用。', { exact: true }).waitFor();
      assert.equal(await canvas.count(), 0);
      await shot('webgl-unavailable');
      check('浏览器拒绝 WebGL 时在画布内反馈');
    }
    await page.close();
  }
  assert.deepEqual(result.pageErrors, []);
} finally {
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(result, null, 2));
}
console.log(`${result.assertions.length} 项通过，${result.pageErrors.length} 个页面异常`);
