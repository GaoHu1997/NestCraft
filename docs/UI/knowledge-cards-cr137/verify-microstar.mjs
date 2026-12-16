import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const resource = path.resolve('docs/UI/knowledge-cards-cr137');
const output = path.join(resource, 'microstar-v3');
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const checks = [];
const errors = [];
const check = (label, value) => { assert.ok(value, label); checks.push(label); };
const hash = content => createHash('sha256').update(content).digest('hex');
try {
  for (const width of [1280, 900, 390]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=knowledge-cards');
      await page.waitForFunction(() => window.__cr137?.version === 'UI-CR137-v3');
      await page.evaluate(theme => window.__cr137.setTheme(theme), theme);
      const label = `${width}-${theme}`;
      check(`${label} 唯一入口进入微星稿`, page.url().includes('/knowledge-cards-cr137/index.html'));
      const radii = await page.evaluate(() => window.__cr137.nodes.map(node => ({
        hub: Boolean(node.hub), diameter: 2 * window.__cr137.nodeRadius(node, window.__cr137.project(node.p))
      })));
      check(`${label} 4/7px及景深上限`, radii.every(node => node.diameter >= (node.hub ? 7 : 4) * .88 - .001 && node.diameter <= (node.hub ? 7 : 4) * 1.12 + .001));
      check(`${label} 无横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      check(`${label} 六类图例`, await page.locator('#legend button').count() === 6);
      await page.screenshot({ path: path.join(output, `${label}-overview.png`) });
      const canvas = page.locator('#canvas');
      const before = await canvas.evaluate(element => element.toDataURL());
      const canvasBox = await canvas.boundingBox();
      await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height - 40);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width / 2 + 30, canvasBox.y + canvasBox.height - 70, { steps: 3 });
      await page.mouse.up();
      check(`${label} 旋转且不误选`, await canvas.evaluate(element => element.toDataURL()) !== before && await page.locator('#sheet').isHidden());
      await canvas.hover({ position: { x: canvasBox.width / 2, y: canvasBox.height - 20 } });
      await page.mouse.wheel(0, -70);
      await page.waitForTimeout(80);
      check(`${label} 缩放后节点不膨胀`, await page.evaluate(() => window.__cr137.nodes.every(node => 2 * window.__cr137.nodeRadius(node, window.__cr137.project(node.p)) <= (node.hub ? 7 : 4) * 1.12 + .001)));
      const target = await page.evaluate(() => {
        for (const node of window.__cr137.nodes) {
          const point = window.__cr137.project(node.p);
          if (point.y > 120 && point.x > 30 && point.x < innerWidth - 30 && point.y < innerHeight - 80) return { id: node.id, x: point.x, y: point.y };
        }
        return null;
      });
      check(`${label} 有可点击节点`, target);
      await canvas.click({ position: { x: target.x + 7, y: target.y } });
      check(`${label} 节点外7px可点选`, await page.locator('#sheet').isVisible());
      await page.locator('#close').click();
      await page.evaluate(() => window.__cr137.select('m1', document.querySelector('#canvas')));
      check(`${label} 完整卡片浮层`, (await page.locator('#sheet').innerText()).includes('提到的实体') && await page.locator('.evidence blockquote').count() > 0);
      const body = page.locator('#sheet-body');
      const box = await body.boundingBox();
      const stable = await body.evaluate(element => ({ width: element.clientWidth, text: element.textContent }));
      check(`${label} 长浮层自然溢出`, await body.evaluate(element => element.scrollHeight > element.clientHeight));
      await body.hover({ position: { x: box.width / 2, y: box.height / 2 } });
      await page.waitForTimeout(760);
      check(`${label} 静止悬停不显示滚动条`, !await body.evaluate(element => element.classList.contains('scrolling')));
      await page.screenshot({ path: path.join(output, `${label}-scroll-idle.png`) });
      await page.mouse.wheel(0, 80);
      await page.waitForTimeout(90);
      check(`${label} 实际滚动后显示`, await body.evaluate(element => element.scrollTop > 0 && element.classList.contains('scrolling')));
      await page.screenshot({ path: path.join(output, `${label}-scroll-active.png`) });
      await page.waitForTimeout(430);
      await page.mouse.wheel(0, 40);
      await page.waitForTimeout(430);
      check(`${label} 连续滚动续时`, await body.evaluate(element => element.classList.contains('scrolling')));
      await page.waitForTimeout(400);
      check(`${label} 停止700ms隐藏且内容不变`, await body.evaluate((element, expected) => !element.classList.contains('scrolling') && element.clientWidth === expected.width && element.textContent === expected.text, stable));
      check(`${label} 未唤醒非目标面板`, !await page.locator('#panel-body').evaluate(element => element.classList.contains('scrolling')));
      await page.screenshot({ path: path.join(output, `${label}-scroll-stopped.png`) });
      await page.locator('#close').click();
      for (const scenario of ['empty', 'loading', 'error', 'denied']) {
        await page.selectOption('#scenario', scenario);
        check(`${label} ${scenario}保留`, await page.locator('#state').isVisible());
      }
      await page.selectOption('#scenario', 'normal');
      await page.locator('#legend button[data-type=question]').click();
      check(`${label} 类型筛选保留`, await page.locator('#legend button[data-type=question]').getAttribute('aria-pressed') === 'false');
      await page.locator('#legend button[data-type=question]').click();
      await page.locator('#review-btn').click();
      check(`${label} 审阅队列保留`, await page.locator('#panel .item-title').count() === 3);
      await page.locator('#panel-close').click();
      await page.evaluate(() => window.__cr137.select('m1', document.querySelector('#canvas')));
      await page.getByRole('button', { name: '管理枢纽成员' }).click();
      check(`${label} 枢纽成员保留`, await page.locator('#panel .item-title').count() === 4);
      await page.close();
    }
  }
  check('无脚本异常', errors.length === 0);
  const report = { version: 'UI-CR137-v3', scope: 'design-only', selectedBy: '2026-12-11 用户：按推荐执行', checkedAt: new Date().toISOString(), browser: browser.version(), files: ['index.html', 'verify-microstar.mjs'].map(file => ({ file, sha256: hash(fs.readFileSync(path.join(resource, file))) })), checks, errors };
  fs.writeFileSync(path.join(output, 'validation.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ version: report.version, checks: checks.length, errors }, null, 2));
} finally {
  await browser.close();
}
