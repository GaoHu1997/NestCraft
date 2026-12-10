// 运行正式 ModelPicker 与 ChatOverlayProvider；真实 wheel/keydown/click，合成配置回执。
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = process.cwd();
const phase = process.argv.includes('--before') ? 'before' : process.argv.includes('--visual-final') ? 'visual-final' : 'closeout';
const out = path.resolve(`docs/Test/cr141-f014/${phase}`);
const bundle = path.resolve('docs/tmp/cr141-f014-component');
await fs.mkdir(out, { recursive: true });
await fs.mkdir(bundle, { recursive: true });
await build({ entryPoints: ['scripts/cr141-f014-harness.tsx'], bundle: true, format: 'esm', target: 'es2022',
  alias: { '@': path.resolve('src') }, outfile: path.join(bundle, 'harness.js'), jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' });
await fs.writeFile(path.join(bundle, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/public/brand/logo-sail.png"><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    const local = path.resolve(root, '.' + (/^\/(brand|ui)\//.test(pathname) ? '/public' + pathname : pathname));
    if (!local.startsWith(root + path.sep)) throw Error('scope');
    res.setHeader('Content-Type', mime[path.extname(local)] ?? 'application/octet-stream');
    res.end(await fs.readFile(local));
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [], errors = [], screenshots = [], geometry = [];
const configurations = [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']];
try {
  for (const [width, height, theme] of configurations) {
    const scene = `${width}-${theme}`;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push({ scene, error: error.message }));
    const check = async (name, action) => {
      try { await action(); results.push({ scene, name, passed: true }); }
      catch (error) { results.push({ scene, name, passed: false, error: String(error) }); }
    };
    const shot = async name => {
      const file = `${scene}-${name}.png`;
      await page.screenshot({ path: path.join(out, file) });
      const box = await page.locator('.chat-model-pop').boundingBox();
      if (box) await page.screenshot({ path: path.join(out, `${scene}-${name}-menu.png`), clip: box });
      screenshots.push({ scene, file, kind: 'software' });
    };
    await page.goto(`http://127.0.0.1:${server.address().port}/docs/tmp/cr141-f014-component/index.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => !!window.__cr141F014, null, { timeout: 20000 });
    await page.evaluate(theme => window.__cr141F014.theme(theme), theme);
    const state = () => page.evaluate(() => window.__cr141F014.state());
    const popup = page.locator('.chat-model-pop');
    const trigger = page.locator('[data-chat-overlay-trigger=model]');
    const draft = page.locator('.chat-ta');
    const rows = popup.locator('.chat-model-list');
    const providers = popup.locator('.chat-model-providers');
    const getEffort = () => page.locator('.chat-model-effort').innerText();
    const open = async () => { if (!(await popup.count())) await trigger.click(); await popup.waitFor(); };
    const close = async () => { if (await popup.count()) await trigger.click(); };
    const assertEffort = async effort => assert.equal(await getEffort(), effort);
    const chooseA = async () => {
      await providers.getByText('示例供应商', { exact: true }).click();
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
    };
    await draft.focus();
    await draft.evaluate(e => e.setSelectionRange(1, 4));
    await open();
    await check('初始 A 高等与菜单边界', async () => {
      await assertEffort('High');
      const box = await popup.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height);
      assert.doesNotMatch(await popup.innerText(), /打开审批|有效记忆|边界演示/);
    });
    await shot('software-model-A');
    await check('A/B 模型行仅提交身份并分别恢复等级，重复点选不重置', async () => {
      await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await assertEffort('Low');
      assert.deepEqual((await state()).requests.at(-1), { providerId: 'p', modelId: 'model-b' });
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
      await assertEffort('High');
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
      await assertEffort('High');
      assert.equal(await popup.count(), 1);
    });
    await chooseA();
    await check('没有该模型记忆时直接使用配置默认，不把自动默认当成手动记忆', async () => {
      await page.evaluate(() => window.__cr141F014.forget('p', 'model-b'));
      await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await assertEffort('Medium');
      await chooseA();
      await assertEffort('High');
    });
    await check('档位提交冻结当前模型身份', async () => {
      await popup.locator('.chat-level-labels').getByRole('button', { name: 'Medium' }).click();
      assert.deepEqual((await state()).requests.at(-1), { effort: 'medium', expectedProviderId: 'p', expectedModelId: 'model-a' });
      await assertEffort('Medium');
    });
    await check('浏览供应商和搜索不保存模型', async () => {
      const count = (await state()).requests.length;
      const search = popup.getByRole('searchbox', { name: '搜索模型' });
      await search.fill('不存在');
      assert.match(await rows.innerText(), /没有匹配/);
      await search.clear();
      await providers.getByText('供应商 2', { exact: true }).click();
      assert.equal((await state()).requests.length, count);
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
      await assertEffort('Medium');
      await providers.getByText('示例供应商', { exact: true }).click();
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
      await assertEffort('Medium');
    });
    await chooseA();
    await check('关闭残留和隐藏模态不阻挡外点，外部动作继续', async () => {
      await page.locator('#outside-action').click();
      assert.equal(await popup.count(), 0);
      assert.equal((await state()).actions, 1);
    });
    await open();
    await check('Escape 关闭与焦点返回触发器', async () => {
      await page.keyboard.press('Escape');
      assert.equal(await popup.count(), 0);
      assert.equal(await trigger.evaluate(e => e === document.activeElement), true);
    });
    await open();
    await check('真实审批模态优先处理 Escape，底层模型菜单保留', async () => {
      // 模拟审批由宿主主动显示，非外部按钮点击触发模型菜单关闭。
      await page.evaluate(() => document.querySelector('#visible-modal').showModal());
      await page.waitForSelector('#visible-modal[open]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#visible-modal').open);
      assert.equal(await popup.count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await popup.count(), 0);
    });
    await close();
    await open();
    await check('模型菜单外点进入原输入，保留草稿和正常焦点', async () => {
      // 真实点击位置可以改变光标，程序本身不能重绘或清掉草稿。
      const box = await draft.boundingBox();
      await draft.click({ position: { x: Math.min(18, box.width / 2), y: box.height - 6 } });
      assert.equal(await popup.count(), 0);
      assert.equal(await draft.inputValue(), '保留这段尚未发送的草稿');
      assert.equal(await draft.evaluate(e => e === document.activeElement), true);
      await draft.evaluate(e => e.setSelectionRange(1, 4));
    });
    await open();
    await check('保存失败保留原档位与内部菜单', async () => {
      await page.evaluate(() => window.__cr141F014.models('reset'));
      await page.waitForFunction(() => window.__cr141F014.state().choice.effort === 'high');
      const before = (await state()).choice;
      await page.evaluate(() => window.__cr141F014.models('save-failed'));
      await popup.locator('.chat-level-labels').getByRole('button', { name: 'Medium' }).click();
      assert.deepEqual((await state()).choice, before);
      assert.match(await popup.getByRole('status').innerText(), /保存失败/);
      assert.equal(await popup.count(), 1);
    });
    await shot('software-save-failed');
    await page.evaluate(() => window.__cr141F014.models('reset'));
    await close(); await open();
    await page.evaluate(() => window.__cr141F014.models('no-valid'));
    await check('已声明但全部无效明确提示，不能发送', async () => {
      await popup.getByText('无合法档位', { exact: true }).waitFor();
      assert.match(await popup.getByRole('status').innerText(), /无合法|没有合法|没有有效|请重新选择/);
      assert.equal(await popup.getByRole('slider', { name: '思考等级' }).isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
    });
    await shot('software-no-valid-effort');
    await page.evaluate(() => window.__cr141F014.models('removed'));
    await check('模型停用或移除保留失效提示', async () => {
      await page.waitForFunction(() => document.querySelector('[data-chat-overlay-trigger=model]')?.textContent?.includes('不可用'));
      assert.match(await trigger.innerText(), /不可用/);
      assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
      assert.equal(await popup.getByRole('button', { name: /模型 A（不可用）/ }).isDisabled(), true);
      assert.match(await popup.locator('.chat-level-head').innerText(), /High/);
    });
    await shot('software-model-disabled');
    await page.evaluate(() => window.__cr141F014.models('reset'));
    await close(); await open();
    await check('模型列表和供应商列表独立动态滚动、停止隐藏及草稿保持', async () => {
      await rows.evaluate(e => e.scrollTop = 0);
      await providers.evaluate(e => e.scrollTop = 0);
      await draft.evaluate(e => e.setSelectionRange(1, 4, 'backward'));
      await page.waitForTimeout(850);
      const snapshot = locator => locator.evaluate(e => ({ top: e.scrollTop, width: e.clientWidth, overflow: e.scrollHeight > e.clientHeight,
        active: e.classList.contains('scrollbar-active'), color: getComputedStyle(e).scrollbarColor }));
      const before = await snapshot(rows);
      assert.ok(before.overflow && !before.active);
      await rows.hover(); await page.waitForTimeout(100);
      assert.equal((await snapshot(rows)).active, false);
      await shot('software-scroll-idle');
      await page.mouse.wheel(0, 140); await page.waitForTimeout(120);
      const moving = await snapshot(rows);
      assert.ok(moving.top > 0 && moving.active);
      assert.equal((await snapshot(providers)).active, false);
      assert.equal(await popup.evaluate(e => e.classList.contains('scrollbar-active')), false);
      await shot('software-scroll-active');
      await page.waitForTimeout(250); await page.mouse.wheel(0, 100); await page.waitForTimeout(400);
      assert.ok((await snapshot(rows)).active);
      await shot('software-scroll-continuous');
      await page.waitForTimeout(450);
      const stopped = await snapshot(rows);
      assert.equal(stopped.active, false); assert.equal(stopped.width, before.width);
      await shot('software-scroll-stopped');
      const providerBefore = await snapshot(providers);
      assert.ok(providerBefore.overflow && !providerBefore.active);
      await providers.hover(); await page.mouse.wheel(0, 120); await page.waitForTimeout(150);
      assert.ok((await snapshot(providers)).active);
      assert.equal((await snapshot(rows)).active, false);
      await shot('software-provider-scroll-active');
      await page.waitForTimeout(800);
      assert.equal((await snapshot(providers)).active, false);
      assert.equal((await snapshot(providers)).width, providerBefore.width);
      await shot('software-provider-scroll-stopped');
      assert.deepEqual(await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd, direction: e.selectionDirection })), { value: '保留这段尚未发送的草稿', start: 1, end: 4, direction: 'backward' });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    });
    await check('首次选择当前模型采用其配置默认且菜单无恢复解释', async () => {
      await page.evaluate(() => window.__cr141F014.models('reset'));
      await providers.getByText('示例供应商', { exact: true }).click();
      await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await page.evaluate(() => window.__cr141F014.forget('p', 'model-a'));
      await chooseA();
      await assertEffort('Medium');
      assert.equal(await popup.getByRole('status').count(), 0);
    });
    await page.waitForTimeout(850);
    await shot('software-first-configured-default');
    await check('失效记忆回退模型默认且不把旧值写给其它模型', async () => {
      await page.evaluate(() => window.__cr141F014.remember('p', 'model-a', 'max'));
      await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await chooseA();
      await assertEffort('Medium');
      assert.equal(await popup.getByRole('status').count(), 0);
    });
    await check('稳定路由协议切换只展示同一项并保留档位', async () => {
      await page.evaluate(() => window.__cr141F014.models('route'));
      await providers.getByText('路由组', { exact: true }).click();
      await popup.getByRole('button', { name: /路由组 R/ }).click();
      await assertEffort('High');
      await page.evaluate(() => window.__cr141F014.selectRouteProtocol());
      await assertEffort('High');
      assert.equal(await rows.getByRole('button', { name: /路由组 R/ }).count(), 1);
      await popup.getByRole('button', { name: /路由组 R/ }).click();
      assert.deepEqual((await state()).requests.at(-1), { providerId: '__route_groups__', modelId: 'route-a::anthropic' });
    });
    await check('供应商列原生键盘调整保留列表和草稿，双击恢复当前宽度默认', async () => {
      const handle = popup.getByRole('separator', { name: '调整模型供应商列宽度' });
      if (width <= 600) {
        assert.equal(await popup.locator('.pane-handle').isVisible(), false);
        assert.equal((await providers.boundingBox()).width, 104);
        assert.equal(await draft.inputValue(), '保留这段尚未发送的草稿');
        return;
      }
      await handle.focus();
      const before = await providers.boundingBox();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(100);
      assert.equal((await providers.boundingBox()).width, before.width + 10);
      await handle.dblclick();
      await page.waitForTimeout(100);
      assert.equal((await providers.boundingBox()).width, width <= 720 ? 104 : 119);
      assert.equal(await draft.inputValue(), '保留这段尚未发送的草稿');
    });
    if (phase === 'visual-final') {
      const measure = (page, selectors, popupSelector) => page.evaluate(({ selectors, popupSelector }) => {
        const p = document.querySelector(popupSelector).getBoundingClientRect();
        return Object.fromEntries(Object.entries(selectors).map(([key, selector]) => {
          const el = document.querySelector(selector), box = el.getBoundingClientRect(), style = getComputedStyle(el);
          return [key, { x: box.x - p.x, y: box.y - p.y, width: box.width, height: box.height,
            font: style.font, color: style.color, background: style.backgroundColor, border: style.border, outline: style.outline }];
        }));
      }, { selectors, popupSelector });
      const softwareSelectors = { popup: '.chat-model-pop', header: '.chat-model-pop > header', search: '.chat-model-search', grid: '.chat-model-grid', provider: '.chat-provider-row', model: '.chat-model-row', level: '.chat-model-level', slider: '.chat-effort-range' };
      const designSelectors = { popup: '#model-popup', header: '#model-popup > header', search: '.model-search', grid: '.model-grid', provider: '.provider-row', model: '.model-row', level: '.model-level', slider: '#effort-range' };
      await page.evaluate(() => window.__cr141F014.models('reset'));
      await close(); await open();
      await page.waitForTimeout(850);
      await shot('software-visual-normal');
      const softwareGeometry = await measure(page, softwareSelectors, '.chat-model-pop');
      const fixture = await page.evaluate(() => window.__cr141F014.fixture());
      const design = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      design.on('pageerror', error => errors.push({ scene, kind: 'design', error: error.message }));
      await design.goto(`http://127.0.0.1:${server.address().port}/docs/UI/仿真原型UI.html?design=chat-feedback-cr141&scene=models&theme=${theme}`);
      await design.locator('#model-popup').waitFor();
      await design.screenshot({ path: path.join(out, `${scene}-design-unmodified.png`) });
      // 只统一合成数据：现行设计末16组无候选；正式候选契约无法返回空供应商。
      // 不注入任何样式，不修改设计文件、行为或产品候选接口。
      await design.evaluate(fixture => {
        const ids = [...new Set(fixture.map(m => m.providerId))];
        providers.splice(0, providers.length, ...ids.map(id => ({ name: fixture.find(m => m.providerId === id).providerName, count: fixture.filter(m => m.providerId === id).length })));
        models.splice(0, models.length, ...fixture.map((m, i) => ({ id: i === 0 ? 'a' : i === 1 ? 'b' : `m${i}`, name: m.displayName, provider: ids.indexOf(m.providerId), key: `provider-${ids.indexOf(m.providerId)}:${m.modelId}`, defaultEffort: 'Medium' })));
        current = 'a'; currentProvider = 0; modelCase = 'valid'; modelFeedback = ''; remembered['provider-0:model-a'] = 'High';
        renderModels();
        document.querySelector('#model-search').focus();
      }, fixture);
      const designShot = async name => {
        const file = `${scene}-design-${name}.png`;
        await design.screenshot({ path: path.join(out, file) });
        const box = await design.locator('#model-popup').boundingBox();
        await design.screenshot({ path: path.join(out, `${scene}-design-${name}-menu.png`), clip: box });
        screenshots.push({ scene, kind: 'design', file });
      };
      await designShot('visual-normal');
      const designGeometry = await measure(design, designSelectors, '#model-popup');
      geometry.push({ scene, software: softwareGeometry, design: designGeometry });
      await design.evaluate(() => window.cr141Design.setModelCase('fresh'));
      await design.locator('#models').getByRole('button', { name: /模型 A/ }).click();
      await designShot('first-configured-default');
      await design.evaluate(() => window.cr141Design.setModelCase('empty'));
      await designShot('no-valid-effort');
      await design.evaluate(() => window.cr141Design.setModelCase('disabled'));
      await designShot('model-disabled');
      await design.evaluate(() => window.cr141Design.setModelCase('save-failed'));
      await design.locator('#levels').getByRole('button', { name: 'Medium', exact: true }).click();
      await designShot('save-failed');
      await design.evaluate(() => window.cr141Design.setModelCase('valid'));
      const designModels = design.locator('#models'), designProviders = design.locator('#providers');
      await design.locator('#draft').evaluate(e => e.setSelectionRange(1, 4, 'backward'));
      await design.locator('#model-search').focus();
      await designModels.hover(); await design.waitForTimeout(850); await designShot('scroll-idle');
      assert.equal(await designModels.evaluate(e => e.classList.contains('scrollbar-active')), false);
      await design.mouse.wheel(0, 140); await design.waitForTimeout(120);
      assert.equal(await designModels.evaluate(e => e.classList.contains('scrollbar-active')), true);
      assert.equal(await designProviders.evaluate(e => e.classList.contains('scrollbar-active')), false);
      await designShot('scroll-active');
      await design.waitForTimeout(250); await design.mouse.wheel(0, 100); await design.waitForTimeout(400);
      assert.equal(await designModels.evaluate(e => e.classList.contains('scrollbar-active')), true);
      await designShot('scroll-continuous');
      await design.waitForTimeout(450); await designShot('scroll-stopped');
      assert.equal(await designModels.evaluate(e => e.classList.contains('scrollbar-active')), false);
      await designProviders.hover(); await design.mouse.wheel(0, 120); await design.waitForTimeout(150);
      assert.equal(await designProviders.evaluate(e => e.classList.contains('scrollbar-active')), true);
      await designShot('provider-scroll-active');
      await design.waitForTimeout(800); await designShot('provider-scroll-stopped');
      assert.equal(await designProviders.evaluate(e => e.classList.contains('scrollbar-active')), false);
      assert.equal(await designModels.evaluate(e => e.classList.contains('scrollbar-active')), false);
      assert.deepEqual(await design.locator('#draft').evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd, direction: e.selectionDirection })), { value: '保留这段尚未发送的草稿', start: 1, end: 4, direction: 'backward' });
      await design.close();
    }
    await page.close();
  }
} catch (error) {
  errors.push({ kind: 'runner', error: String(error) });
  throw error;
} finally {
  await browser.close(); server.closeAllConnections(); server.close();
  const sourceFiles = ['src/modules/chat/ModelPicker.tsx', 'src/modules/chat/overlay.tsx', 'src/modules/chat/model-picker.css', 'src/components/scrollbar.ts', 'src/modules/chat/Composer.tsx', 'src/modules/chat/composer-reference.css', 'scripts/cr141-f014-harness.tsx', 'scripts/verify-cr141-f014.mjs', 'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/UI/chat-feedback-cr141/index.html', 'docs/UI/chat-feedback-cr141/style.css', 'docs/UI/chat-feedback-cr141/design.js'];
  const resources = {};
  for (const f of sourceFiles) resources[f] = crypto.createHash('sha256').update(await fs.readFile(f)).digest('hex');
  await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ phase, browserVersion: browser.version(), platform: process.platform, dpr: 1, zoom: '100%', configurations, results, errors, resources, screenshots, geometry,
    fixture: phase === 'visual-final' ? '两侧采用相同合成候选：首两组14/8，末16组各1；Off/Low/Medium/High。设计只替换数据，未注入样式，保留未注入截图。' : undefined }, null, 2));
  console.log(JSON.stringify({ phase, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed), errors }));
}
if (phase !== 'before') assert.ok(results.length === configurations.length * 17 && results.every(r => r.passed) && errors.length === 0, 'F014 浏览器回归存在失败或未完整执行');
