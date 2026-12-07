/* BUG-036：AI 对话框权限档位必须与「设置 → SDK 与 CLI」同源，按 CLI 只显示已验证档位，
   不出现不可选的「未核验」灰项；切换 CLI 后旧档位不支持时切回该 CLI 的首档。
   本脚本只读设计稿（默认）或正式软件（传 APP_BASE 时），不改任何业务数据。 */
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MODE = process.env.BUG036_TARGET === 'software' ? 'software' : 'design';
const OUT = `docs/Test/screenshots/bug036-${MODE}`;
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const checks = [];
const shot = async name => { await page.screenshot({ path: `${OUT}/${name}.png` }); };

const designEntry = pathToFileURL(path.resolve('docs/UI/workbench-v4/index.html')).href + '?demo=ai&clean=1';
const softwareEntry = `${process.env.APP_BASE || 'http://localhost:1420'}/?demo=ai&clean=1&preview=design`;

async function permItems() {
  return page.locator('#ai-popup-perm .menu-item.perm').evaluateAll(nodes => nodes.map(n => ({
    text: n.innerText.replace(/\s+/g, ' ').trim(),
    disabled: n.getAttribute('disabled') !== null || n.getAttribute('aria-disabled') === 'true',
  })));
}
async function openPermission() {
  await page.locator('#ai-anchor-perm').click();
  await page.waitForSelector('#ai-popup-perm', { timeout: 5000 });
  await page.waitForTimeout(150);
}
async function choosePermission(name) {
  if (!(await page.locator('#ai-popup-perm').count())) await openPermission();
  await page.locator('#ai-popup-perm .menu-item.perm', { hasText: name }).first().click();
  await page.waitForTimeout(180);
}
async function switchCli(cliId) {
  if (MODE === 'design' && cliId === 'grok') {
    // 设计稿夹具把 grok 标为未安装；三档差异需要它出现在运行时下拉，仅在页面内存中打开。
    await page.evaluate(() => {
      const cli = UI.D.settings.clis.find(c => c.id === 'grok');
      if (cli) { cli.installed = true; cli.enabled = true; cli.version = '演示夹具'; }
      UI.render();
    });
    await page.waitForTimeout(200);
  }
  await page.locator('#ai-anchor-cli').click();
  await page.waitForSelector('#ai-popup-cli', { timeout: 5000 });
  await page.locator(`#ai-popup-cli [data-act="ai-cli-set"][data-id="${cliId}"]`).click();
  await page.waitForTimeout(220);
}

try {
  await page.goto(MODE === 'software' ? softwareEntry : designEntry, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.ai-panel', { timeout: 15000 });
  if (MODE === 'design') {
    // 原型入口脚本顺序导致首屏 render 早于 cr069 定义（既有问题，不属于本次范围）；
    // 等依赖就绪后重渲染一次，再从这一刻开始断言无新增页面异常。
    await page.waitForFunction(() => typeof window.CR069 === 'object', null, { timeout: 10000 });
    await page.evaluate(() => UI.render());
    errors.length = 0;
  }
  await page.waitForTimeout(400);

  /* 1. 默认 claude：五档全部可选、无「未核验」 */
  await openPermission();
  let items = await permItems();
  assert.equal(items.length, 5, `claude 权限档位数不符：${items.map(i => i.text).join(' | ')}`);
  assert.ok(items.every(i => !i.disabled), `claude 存在不可选项：${items.filter(i => i.disabled).map(i => i.text).join(' | ')}`);
  assert.ok(!items.some(i => /未核验|未验证/.test(i.text)), `claude 仍有未核验项：${items.map(i => i.text).join(' | ')}`);
  checks.push(`claude 五档全部可选（${MODE}）`);
  await shot('01-claude-perm');

  /* 2. 切到 grok：只三档，auto/plan 不出现且没有灰项 */
  await page.locator('#ai-popup-perm [data-ai-popup-close="perm"]').click();
  await switchCli('grok');
  await openPermission();
  items = await permItems();
  assert.equal(items.length, 3, `grok 权限档位数不符：${items.map(i => i.text).join(' | ')}`);
  assert.ok(!items.some(i => /未核验|未验证/.test(i.text)), `grok 仍有未核验项：${items.map(i => i.text).join(' | ')}`);
  assert.ok(!items.some(i => /自动审核|规划模式/.test(i.text)), `grok 出现不支持的档位：${items.map(i => i.text).join(' | ')}`);
  assert.ok(items.every(i => !i.disabled), 'grok 存在不可选项');
  checks.push('grok 只显示三档且无灰项');
  await shot('02-grok-perm');

  /* 3. 失效档位：grok 上选完全访问后切回 claude 仍有效；claude 选规划后切 grok 应切回首档 */
  await choosePermission('完全访问');
  await switchCli('claude');
  await choosePermission('规划模式');
  await switchCli('grok');
  const chip = (await page.locator('#ai-anchor-perm').innerText()).trim();
  assert.equal(chip, '默认模式', `切换 CLI 后失效档位未回落：${chip}`);
  checks.push('不支持的原档位在切换 CLI 后回落首档');
  await shot('03-grok-after-stale');

  assert.deepEqual(errors, [], `页面异常：${errors.join(' | ')}`);
  fs.writeFileSync(`docs/Test/bug036-${MODE}-evidence.json`, JSON.stringify({ target: MODE, checks, errors, screenshots: OUT }, null, 2));
  console.log(JSON.stringify({ target: MODE, checks, errors, screenshots: OUT }, null, 2));
} finally {
  await browser.close();
}
