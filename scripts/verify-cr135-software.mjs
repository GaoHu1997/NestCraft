/* CR-135 软件侧验证：正式设置页的供应商/模型拖动纯视觉反馈与顶部留白。
   前置：`npx vite --port 1420` 已运行；只读隔离预览，不写真实配置。 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const APP = process.env.CR135_APP || 'http://localhost:1420/?preview=design';
const OUT = 'docs/Test/screenshots/cr135-software';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const checks = [];
page.on('pageerror', e => errors.push(e.message));
const shot = name => page.screenshot({ path: `${OUT}/${name}.png` });

const openModels = async () => {
  await page.getByRole('button', { name: /设置/ }).first().click();
  await page.waitForSelector('.set-scroll', { timeout: 10000 });
  await page.locator('.set-nav-list button', { hasText: '模型管理' }).first().click();
  await page.waitForTimeout(450);
};

const drag = async (handle, target, yOffset) => {
  const h = await handle.boundingBox();
  const t = await target.boundingBox();
  assert.ok(h && t, '无法定位拖动手柄或目标');
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + t.width / 2, t.y + yOffset, { steps: 12 });
  await page.waitForTimeout(220);
};

try {
  await page.goto(APP, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  await openModels();

  assert.equal(await page.locator('.cr135-provider-list').count(), 1, '缺少供应商列表容器');
  assert.equal(await page.locator('.cr135-drop-chip').count(), 0, '软件不应存在拖动文字浮层');
  assert.equal(await page.getByText('松开后插入').count(), 0, '软件不应显示插入文字');
  const spacing = await page.evaluate(() => {
    const scroll = document.querySelector('.set-scroll');
    const card = document.querySelector('.cr135-provider-list .set-provider-card');
    return card ? Math.round(card.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : null;
  });
  assert.ok(spacing != null && spacing >= 28, `供应商首卡距顶部过近：${spacing}px`);
  checks.push(`SC-135-01 无文字提示，首卡距滚动区顶部 ${spacing}px`);
  await shot('01-models-top-spacing');

  const providers = page.locator('.cr135-provider-list .set-provider-card');
  assert.ok(await providers.count() >= 2, '供应商不足两项，无法验证拖动');
  await drag(providers.nth(0).locator('.set-provider-head > .set-drag'), providers.nth(1).locator('.set-provider-head'), 10);
  const providerDrag = await page.evaluate(() => {
    const source = document.querySelector('.set-provider-card.cr135-sort-source');
    const target = document.querySelector('.set-provider-card.cr085-drop-before, .set-provider-card.cr085-drop-after');
    return {
      sourceOpacity: source ? Number(getComputedStyle(source).opacity) : null,
      sourceBorder: source ? getComputedStyle(source).borderStyle : null,
      target: Boolean(target),
      background: target ? getComputedStyle(target).backgroundColor : null,
      shadow: target ? getComputedStyle(target).boxShadow : null,
      dot: target ? getComputedStyle(target, '::before') : null,
      dotWidth: target ? getComputedStyle(target, '::before').width : null,
    };
  });
  assert.ok(providerDrag.sourceOpacity != null && providerDrag.sourceOpacity < 0.7, '供应商来源卡未降噪');
  assert.equal(providerDrag.sourceBorder, 'dashed', '供应商来源卡未显示虚线');
  assert.equal(providerDrag.target, true, '供应商目标卡未显示插入状态');
  assert.ok(providerDrag.background && providerDrag.background !== 'rgba(0, 0, 0, 0)', '供应商目标卡未着色');
  assert.match(providerDrag.shadow || '', /3px/, '供应商插入线不是 3px');
  assert.equal(providerDrag.dotWidth, '8px', '供应商落点圆点不是 8px');
  checks.push('SC-135-02 供应商拖动：来源降噪、目标着色、3px 线与圆点');
  await shot('02-provider-drag-light');
  await page.mouse.up();
  await page.waitForTimeout(220);
  assert.equal(await page.locator('.set-provider-card.cr135-sort-source').count(), 0, '松手后来源状态未清理');
  assert.equal(await page.locator('.set-provider-card.cr085-drop-before, .set-provider-card.cr085-drop-after').count(), 0, '松手后目标状态未清理');
  checks.push('SC-135-03 松手后视觉状态清理');

  const firstSelect = providers.nth(0).locator('.set-provider-select');
  if (await firstSelect.getAttribute('aria-expanded') !== 'true') await firstSelect.click();
  await page.waitForTimeout(350);
  await page.locator('.set-tabs button', { hasText: '模型配置' }).first().click();
  await page.waitForTimeout(350);
  const models = page.locator('.set-model-list .set-model-item');
  assert.ok(await models.count() >= 2, '模型不足两项，无法验证拖动');
  await drag(models.nth(0).locator('.set-drag'), models.nth(1).locator('.set-model-head'), 8);
  const modelDrag = await page.evaluate(() => {
    const source = document.querySelector('.set-model-item.cr135-sort-source');
    const target = document.querySelector('.set-model-item.cr085-drop-before, .set-model-item.cr085-drop-after');
    return {
      sourceOpacity: source ? Number(getComputedStyle(source).opacity) : null,
      sourceOutline: source ? getComputedStyle(source).outlineStyle : null,
      target: Boolean(target),
      background: target ? getComputedStyle(target).backgroundColor : null,
      lineHeight: target ? getComputedStyle(target, '::after').height : null,
      dotWidth: target ? getComputedStyle(target, '::before').width : null,
    };
  });
  assert.ok(modelDrag.sourceOpacity != null && modelDrag.sourceOpacity < 0.7, '模型来源未降噪');
  assert.equal(modelDrag.sourceOutline, 'dashed', '模型来源未显示虚线');
  assert.equal(modelDrag.target, true, '模型目标未显示插入状态');
  assert.ok(modelDrag.background && modelDrag.background !== 'rgba(0, 0, 0, 0)', '模型目标未着色');
  assert.equal(modelDrag.lineHeight, '3px', '模型插入线不是 3px');
  assert.equal(modelDrag.dotWidth, '8px', '模型落点圆点不是 8px');
  checks.push('SC-135-04 模型拖动沿用供应商同套视觉');
  await shot('03-model-drag-light');
  await page.mouse.up();
  await page.waitForTimeout(220);

  /* UI-SCROLL-001：展开模型后正文可滚动，滚动时显示、停止 700ms 后隐藏。 */
  const scrollState = () => page.evaluate(() => {
    const el = document.querySelector('.set-scroll');
    return { active: el.classList.contains('scrollbar-active'), scrollable: el.scrollHeight > el.clientHeight };
  });
  assert.equal((await scrollState()).active, false, '滚动条初始不应显示');
  await page.evaluate(() => { document.querySelector('.set-scroll').scrollTop = 160; });
  await page.waitForTimeout(80);
  assert.equal((await scrollState()).active, true, '实际滚动时滚动条未显示');
  await page.waitForTimeout(800);
  assert.equal((await scrollState()).active, false, '停止滚动后滚动条未隐藏');
  checks.push('SC-135-05 UI-SCROLL-001 初始隐藏／滚动显示／停止隐藏');

  if (await providers.nth(0).locator('.set-provider-select').getAttribute('aria-expanded') === 'true') {
    await providers.nth(0).locator('.set-provider-select').click();
    await page.waitForTimeout(250);
  }
  await page.evaluate(() => {
    document.querySelector('.set-scroll').scrollTop = 0;
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(250);
  await providers.nth(1).scrollIntoViewIfNeeded();
  await drag(providers.nth(0).locator('.set-provider-head > .set-drag'), providers.nth(1).locator('.set-provider-head'), 10);
  assert.equal(await page.locator('.set-provider-card.cr085-drop-before, .set-provider-card.cr085-drop-after').count(), 1, '深色下目标状态缺失');
  checks.push('SC-135-06 深色主题渲染');
  await shot('04-provider-drag-dark');
  await page.mouse.up();
  await page.waitForTimeout(180);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);
  await page.evaluate(() => { document.querySelector('.set-scroll').scrollTop = 0; });
  const narrow = await page.evaluate(() => {
    const scroll = document.querySelector('.set-scroll');
    const card = document.querySelector('.cr135-provider-list .set-provider-card');
    return {
      spacing: card ? Math.round(card.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : null,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.ok(narrow.spacing != null && narrow.spacing >= 20, `窄屏首卡距顶部过近：${narrow.spacing}px`);
  assert.ok(narrow.overflow <= 0, `窄屏横向溢出：${narrow.overflow}px`);
  checks.push(`SC-135-07 窄屏无横向溢出，首卡距顶部 ${narrow.spacing}px`);
  await shot('05-models-narrow');

  assert.deepEqual(errors, [], `页面异常：${errors.join(' | ')}`);
  const result = { version: 'software-cr135-v1', checks, errors, screenshots: OUT };
  fs.writeFileSync('docs/Test/cr135-software.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
