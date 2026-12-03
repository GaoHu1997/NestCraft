import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');

const root = path.resolve('docs/UI/knowledge-cards-cr137');
const shots = path.join(root, 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const checks = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
const check = (name, value) => { assert.ok(value, name); checks.push(name); };
const shot = name => page.screenshot({ path: path.join(shots, `${name}.png`) });

try {
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
  await page.waitForFunction(() => window.__cr137 && document.querySelectorAll('.legend button').length === 6);
  await page.waitForTimeout(120);

  check('版本为 v2', await page.evaluate(() => window.__cr137.version) === 'UI-CR137-v2');
  check('画布存在且可聚焦', await page.locator('#canvas').isVisible());
  check('图例六类齐全', await page.locator('.legend button').count() === 6);
  check('不再有实体/卡片图层开关', await page.locator('.layer-switch').count() === 0);
  check('标题说明实体已并入', (await page.locator('.graph-title').innerText()).includes('实体已并入'));
  check('夹具 14 张卡片', await page.evaluate(() => window.__cr137.CARDS.length) === 14);
  check('夹具 13 条关系', await page.evaluate(() => window.__cr137.edges.length) === 13);
  check('标签数量受控', await page.locator('.labels button').count() <= 14);
  check('无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('浮层初始关闭', await page.locator('#sheet').isHidden());
  check('画布无状态遮罩', await page.locator('#state').isHidden());
  await shot('01-light-normal');

  // 打开枢纽卡
  await page.evaluate(() => window.__cr137.select('m1', document.querySelector('#canvas')));
  await page.waitForTimeout(80);
  check('点击标签打开浮层', await page.locator('#sheet').isVisible());
  check('浮层标题非空', (await page.locator('#sheet-title').innerText()).trim().length > 0);
  check('浮层含类型 chip', await page.locator('.chip.type').count() >= 1);
  check('浮层含提到的实体', (await page.locator('.mentions').innerText()).includes('提到的实体'));
  check('实体以提及 chip 呈现', await page.locator('.mention').count() >= 2);
  check('浮层含关系列表', await page.locator('.edge-list li').count() >= 1);
  check('浮层含证据引文', await page.locator('.evidence blockquote').count() >= 1);
  check('枢纽卡显示枢纽 chip', (await page.locator('#sheet .chips').innerText()).includes('枢纽'));
  await shot('03-light-hub-sheet');

  // 实体筛选
  await page.locator('.mention').first().click();
  await page.waitForTimeout(100);
  check('点击实体后出现筛选条', await page.locator('#entity-filter').isVisible());
  check('筛选条显示实体名', (await page.locator('#entity-filter').innerText()).includes('只看提到'));
  check('实体筛选状态生效', await page.evaluate(() => Boolean(window.__cr137.entityFilter)));
  await shot('15-entity-filter');
  await page.locator('#entity-filter-clear').click();
  await page.waitForTimeout(80);
  check('清除实体筛选', await page.evaluate(() => window.__cr137.entityFilter === null));

  // 滚动条按需
  const body = page.locator('#sheet-body');
  await body.evaluate(el => { el.style.maxHeight = '190px'; el.scrollTop = 0; el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(90);
  check('滚动时显示滚动条', await body.evaluate(el => el.classList.contains('scrolling')));
  await shot('04-sheet-scrolling');
  await page.waitForTimeout(820);
  check('停止 700ms 后隐藏滚动条', await body.evaluate(el => !el.classList.contains('scrolling')));
  await shot('05-sheet-idle');
  await body.evaluate(el => { el.style.maxHeight = ''; });

  // 枢纽成员管理
  await page.getByRole('button', { name: '管理枢纽成员' }).click();
  await page.waitForTimeout(100);
  check('枢纽成员面板打开', await page.locator('#panel').isVisible());
  check('枢纽成员面板标题含枢纽', (await page.locator('#panel-title').innerText()).includes('枢纽成员'));
  check('枢纽成员列表 4 张', await page.locator('#panel-body .panel-list li').count() === 4);
  await shot('09-hub-members');
  await page.locator('#panel-close').click();
  await page.waitForTimeout(60);

  // 待审阅队列
  await page.locator('#review-btn').click();
  await page.waitForTimeout(100);
  check('审阅队列打开', await page.locator('#panel').isVisible());
  check('审阅队列 3 条', await page.locator('#panel-body .panel-list li').count() === 3);
  check('审阅队列有批量动作', (await page.locator('#panel-foot').innerText()).includes('接受所选'));
  await shot('16-review-queue');
  await page.locator('#panel-body .item-title').first().click();
  await page.waitForTimeout(80);
  check('审阅项可打开卡片', await page.locator('#sheet').isVisible());

  // 待接受候选
  await page.selectOption('#scenario', 'proposed');
  await page.waitForTimeout(120);
  check('候选卡显示待接受', (await page.locator('#sheet').innerText()).includes('待接受'));
  check('候选卡有接受动作', await page.locator('.actions .btn.primary').count() === 1);
  await shot('06-proposed');

  // 证据过期
  await page.selectOption('#scenario', 'stale');
  await page.waitForTimeout(120);
  check('过期卡显示证据已过期', (await page.locator('#sheet').innerText()).includes('证据已过期'));
  check('过期卡有重定位动作', (await page.locator('.actions').innerText()).includes('重新定位'));
  await shot('07-stale');

  // 矛盾边
  await page.selectOption('#scenario', 'normal');
  await page.waitForTimeout(80);
  await page.evaluate(() => window.__cr137.select('a3', document.querySelector('#canvas')));
  await page.waitForTimeout(60);
  check('矛盾关系可见', (await page.locator('.edge-list').innerText()).includes('矛盾'));
  await shot('08-contradiction');

  // 空 / 读取中 / 失败 / 无权限
  for (const s of ['empty', 'loading', 'error', 'denied']) {
    await page.selectOption('#scenario', s);
    await page.waitForTimeout(80);
    check(`状态 ${s} 显示说明`, await page.locator('#state').isVisible());
    await shot(`state-${s}`);
  }
  await page.selectOption('#scenario', 'error');
  await page.waitForTimeout(60);
  check('失败态可重试', await page.locator('#retry').isVisible());
  await page.locator('#retry').click();
  await page.waitForTimeout(80);
  check('重试回到正常态', await page.locator('#state').isHidden());

  // 图例筛选
  await page.locator('.legend button[data-type="question"]').click();
  await page.waitForTimeout(80);
  check('筛选后面板态可切换', await page.locator('.legend button[data-type="question"]').getAttribute('aria-pressed') === 'false');
  await shot('10-legend-filter');
  await page.locator('.legend button[data-type="question"]').click();
  await page.waitForTimeout(60);

  // 深色
  await page.locator('#theme').click();
  await page.waitForTimeout(100);
  check('深色主题生效', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
  await shot('11-dark-normal');
  await page.evaluate(() => window.__cr137.select('m1', document.querySelector('#canvas')));
  await page.waitForTimeout(60);
  await shot('12-dark-sheet');

  // 窄屏
  await page.evaluate(() => window.__cr137.setTheme('light'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(140);
  check('窄屏无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('窄屏浮层转为底部', await page.locator('#sheet').evaluate(el => getComputedStyle(el).bottom !== 'auto'));
  await shot('13-narrow-sheet');
  await page.evaluate(() => window.__cr137.close());
  await page.waitForTimeout(60);
  await shot('14-narrow-normal');

  check('无 JS 异常', errors.length === 0);

  const source = fs.readFileSync(path.join(root, 'index.html'));
  const report = {
    version: 'UI-CR137-v2', kind: 'design-only', checkedAt: new Date().toISOString(),
    browser: browser.version(), viewport: ['1440x900', '390x844'],
    sha256: crypto.createHash('sha256').update(source).digest('hex'),
    checks, errors,
  };
  fs.writeFileSync(path.join(root, 'design-validation.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
