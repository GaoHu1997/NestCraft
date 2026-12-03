/* CR-135 设计稿验证：模型管理列表的顶部留白、纯视觉拖动落点反馈与窄屏布局。
   只读设计资源，不改正式软件。截图输出到 docs/Test/screenshots/cr135-design/。 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const OUT = 'docs/Test/screenshots/cr135-design';
fs.mkdirSync(OUT, { recursive: true });
const ROOT = 'docs/UI/workbench-v4';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const checks = [];
page.on('pageerror', error => errors.push(error.message));

const entry = pathToFileURL(path.resolve(ROOT + '/index.html')).href;
const go = async (query = '?settings=models') => {
  await page.goto(`${entry}${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('.settings-dialog .provider-sort-list', { timeout: 8000 });
  await page.waitForTimeout(350);
};
const shot = async name => page.screenshot({ path: `${OUT}/${name}.png` });

try {
  await go();

  assert.equal(await page.locator('.cr135-models-hint').count(), 0, '不应再显示顶部文字提示');
  assert.equal(await page.locator('.cr135-drop-chip').count(), 0, '不应再显示跟随指针的文字提示');
  assert.equal(await page.getByText('按住左侧手柄拖动排序').count(), 0, '顶部操作说明未移除');
  assert.equal(await page.getByText('松开后插入').count(), 0, '拖动文字提示未移除');

  const spacing = await page.evaluate(() => {
    const scroll = document.querySelector('.settings-dialog .set-scroll');
    const first = document.querySelector('.settings-dialog .provider-sort-list .provider-card');
    if (!scroll || !first) return null;
    return Math.round(first.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
  });
  assert.ok(spacing != null && spacing >= 28, `供应商首卡距顶部过近：${spacing}px`);
  checks.push(`SC-135-01 无文字提示，首卡距滚动区顶部 ${spacing}px`);
  await shot('01-models-top-spacing');

  const handles = page.locator('.provider-sort-list [data-drag-provider]');
  const cards = page.locator('.provider-sort-list .provider-card');
  const handleBox = await handles.nth(0).boundingBox();
  const targetBox = await cards.nth(1).boundingBox();
  assert.ok(handleBox && targetBox, '无法定位供应商拖动手柄或目标卡');
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 12, { steps: 12 });
  await page.waitForTimeout(180);

  const dragState = await page.evaluate(() => {
    const chip = document.querySelector('.cr135-drop-chip');
    const target = document.querySelector('.provider-card[data-cr135-target]');
    const source = document.querySelector('.provider-card.cr135-sort-source');
    return {
      chipVisible: chip?.dataset.visible === 'true',
      chipInViewport: chip ? (() => {
        const rect = chip.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0
          && rect.right <= innerWidth && rect.bottom <= innerHeight;
      })() : false,
      chipText: chip?.innerText.replace(/\s+/g, ' ').trim() || '',
      targetSide: target?.dataset.cr135Target || null,
      targetDropClass: target?.classList.contains('drop-before') || target?.classList.contains('drop-after') || false,
      targetPosition: target ? getComputedStyle(target).position : null,
      targetShadow: target ? getComputedStyle(target).boxShadow : null,
      dotWidth: target ? getComputedStyle(target, '::before').width : null,
      sourceOpacity: source ? Number(getComputedStyle(source).opacity) : null,
      sourceActive: Boolean(source),
    };
  });
  assert.equal(dragState.sourceActive, true, '拖动来源卡未进入拖动态');
  assert.ok(dragState.sourceOpacity != null && dragState.sourceOpacity < 0.7, '来源卡未降噪');
  assert.equal(dragState.targetDropClass, true, '拖动目标未显示插入指示');
  assert.equal(dragState.targetPosition, 'relative', '供应商落点圆点缺少卡片定位上下文');
  assert.notEqual(dragState.targetShadow, 'none', '目标卡未显示 3px 插入线');
  assert.match(dragState.targetShadow || '', /3px/, '供应商插入线不是 3px');
  assert.equal(dragState.dotWidth, '8px', '目标卡落点圆点缺失');
  assert.equal(dragState.chipVisible, false, '拖动中仍显示文字提示');
  assert.equal(await page.locator('.cr135-drop-chip').count(), 0, '拖动中不应创建文字提示浮层');
  checks.push('SC-135-02 供应商拖动：来源降噪、目标着色、3px 线与圆点');
  await shot('02-provider-drag-light');

  await page.mouse.up();
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.provider-card[data-cr135-target]').count(), 0, '松手后落点标记未清理');
  assert.equal(await page.locator('.provider-card.cr135-sort-source').count(), 0, '松手后来源状态未清理');
  checks.push('SC-135-03 松手后视觉落点与来源状态清理');

  /* 模型列表复用同一落点提示，单独验证一次。 */
  await page.locator('.provider-sort-list .provider-card').first().locator('[data-act="provider-expand"]').first().click();
  await page.waitForTimeout(220);
  await page.locator('.provider-card [data-act="provider-tab"][data-tab="models"]').first().click();
  await page.waitForTimeout(220);
  const modelHandles = page.locator('.model-sort-list [data-drag-model]');
  const modelCards = page.locator('.model-sort-list .model-item');
  assert.ok(await modelHandles.count() >= 2, '模型列表不足两项，无法验证落点提示');
  const modelHandleBox = await modelHandles.nth(0).boundingBox();
  const modelTargetBox = await modelCards.nth(1).boundingBox();
  await page.mouse.move(modelHandleBox.x + modelHandleBox.width / 2, modelHandleBox.y + modelHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(modelTargetBox.x + modelTargetBox.width / 2, modelTargetBox.y + 10, { steps: 10 });
  await page.waitForTimeout(160);
  const modelDrag = await page.evaluate(() => {
    const source = document.querySelector('.model-item.cr135-sort-source');
    const target = document.querySelector('.model-item[data-cr135-target]');
    return {
      target: Boolean(target),
      targetDropClass: target?.classList.contains('drop-before') || target?.classList.contains('drop-after') || false,
      background: target ? getComputedStyle(target).backgroundColor : null,
      lineHeight: target ? getComputedStyle(target, '::after').height : null,
      dotWidth: target ? getComputedStyle(target, '::before').width : null,
      sourceOpacity: source ? Number(getComputedStyle(source).opacity) : null,
      chip: Boolean(document.querySelector('.cr135-drop-chip')),
    };
  });
  assert.equal(modelDrag.target, true, '模型拖动未显示落点标记');
  assert.equal(modelDrag.targetDropClass, true, '模型目标未显示插入指示');
  assert.equal(modelDrag.lineHeight, '3px', '模型插入线不是 3px');
  assert.equal(modelDrag.dotWidth, '8px', '模型目标落点圆点缺失');
  assert.ok(modelDrag.sourceOpacity != null && modelDrag.sourceOpacity < 0.7, '模型来源未降噪');
  assert.ok(modelDrag.background && modelDrag.background !== 'rgba(0, 0, 0, 0)', '模型目标未着色');
  assert.equal(modelDrag.chip, false, '模型拖动不应显示文字提示');
  checks.push('SC-135-04 模型拖动沿用供应商同套视觉反馈');
  await shot('03-model-drag-light');
  await page.mouse.up();
  await page.waitForTimeout(160);

  /* 滚动条仍按 UI-SCROLL-001 初始隐藏、滚动显示、停止 700ms 后隐藏。 */
  const scrollState = async () => page.evaluate(() => {
    const el = document.querySelector('.settings-dialog .set-scroll');
    return { active: el.classList.contains('scrollbar-active'), scrollable: el.scrollHeight > el.clientHeight };
  });
  assert.equal((await scrollState()).active, false, '滚动条初始不应显示');
  await page.evaluate(() => { document.querySelector('.settings-dialog .set-scroll').scrollTop = 120; });
  await page.waitForTimeout(80);
  assert.equal((await scrollState()).active, true, '实际滚动时滚动条未显示');
  await page.waitForTimeout(800);
  assert.equal((await scrollState()).active, false, '停止滚动后滚动条未隐藏');
  checks.push('SC-135-05 UI-SCROLL-001 初始隐藏／滚动显示／停止隐藏');

  await page.evaluate(() => {
    document.querySelector('.settings-dialog .set-scroll').scrollTop = 0;
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(180);
  await shot('04-models-dark');
  checks.push('SC-135-06 深色主题渲染');

  await page.setViewportSize({ width: 390, height: 844 });
  await go();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `窄屏出现横向溢出：${overflow}px`);
  const narrowSpacing = await page.evaluate(() => {
    const scroll = document.querySelector('.settings-dialog .set-scroll');
    const first = document.querySelector('.settings-dialog .provider-sort-list .provider-card');
    return Math.round(first.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
  });
  assert.ok(narrowSpacing >= 20, `窄屏供应商首卡距顶部过近：${narrowSpacing}px`);
  assert.equal(await page.locator('.cr135-models-hint').count(), 0, '窄屏仍显示文字提示');
  await shot('05-models-narrow');
  checks.push(`SC-135-07 窄屏无横向溢出，首卡距顶部 ${narrowSpacing}px`);

  /* 唯一公开入口必须能到达同一设计，不只验证内部 workbench 入口。 */
  const publicEntry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${publicEntry}?settings=models`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('.settings-dialog .provider-sort-list', { timeout: 15000 });
  await page.waitForTimeout(450);
  assert.equal(await page.locator('.cr135-models-hint').count(), 0, '唯一公开入口仍显示文字提示');
  assert.equal(await page.locator('.cr135-drop-chip').count(), 0, '唯一公开入口仍显示文字浮层');
  assert.equal(await page.locator('script[src="cr135-sort.js"]').count(), 1, '唯一公开入口未加载 CR-135 脚本');
  checks.push('SC-135-08 唯一公开入口加载同一设计资源');

  assert.deepEqual(errors, [], `页面异常：${errors.join(' | ')}`);
  const hash = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');
  const result = {
    version: 'UI-CR135-v2',
    hashes: {
      'cr135-settings.css': hash('cr135-settings.css'),
      'cr135-sort.js': hash('cr135-sort.js'),
      'index.html': hash('index.html'),
      'cr108-sort.js': hash('cr108-sort.js'),
      'cr085-settings.js': hash('cr085-settings.js'),
    },
    checks,
    errors,
    screenshots: OUT,
  };
  fs.writeFileSync('docs/Test/cr135-design.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
