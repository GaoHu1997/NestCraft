import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = path.resolve('docs/Test/cr141/v4-design');
fs.mkdirSync(output, { recursive: true });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((request, response) => {
  try {
    const file = path.resolve(root, '.' + decodeURIComponent(request.url.split('?')[0]));
    if (!file.startsWith(root + path.sep)) throw Error('scope');
    response.setHeader('Content-Type', mime[path.extname(file)] || 'text/plain');
    response.end(fs.readFileSync(file));
  } catch { response.writeHead(404); response.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/docs/UI/${encodeURIComponent('仿真原型UI.html')}?design=chat-feedback-cr141`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [], screenshots = [], errors = [], failures = [];
const resources = [
  'docs/UI/仿真原型UI.html', 'docs/UI/chat-feedback-cr141/index.html', 'docs/UI/chat-feedback-cr141/style.css', 'docs/UI/chat-feedback-cr141/design.js',
  'docs/UI/workbench-v4/tokens.css', 'docs/UI/workbench-v4/scrollbar.js', 'docs/UI/chat-runtime-bug034/style.css',
  'docs/UI/chat-dispatch-cr130/review.css', 'docs/UI/workbench-v4/brand-icons/codex.svg',
  'docs/UI/workbench-v4/brand-icons/claude.svg', 'docs/UI/workbench-v4/brand-icons/grok.svg', 'docs/UI/brand-assets-v2/favicon.png',
  'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md',
];
const hashResources = () => Object.fromEntries(resources.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const initialHashes = hashResources();
const record = (name, details = {}) => results.push({ name, status: 'passed', ...details });
const scenes = ['pending', 'complete', 'partial', 'denied', 'expired', 'stopped', 'approval-channel', 'approval-send-failed', 'server-pending', 'server-result', 'server-denied', 'server-error', 'server-revoked', 'fallback', 'concurrent', 'background', 'save-failed', 'title', 'models', 'logos', 'artifact', 'artifact-denied', 'scroll'];
const expectedResults = {
  complete: /Grok：68/, partial: /供应商请求失败/, denied: /你拒绝了/, expired: /审批等待已过期/,
  stopped: /尚未执行的操作已取消/, 'approval-channel': /审批通知未送达/, 'server-result': /退出码为 0/,
  'server-denied': /命令未执行/, 'server-error': /退出码 1/, 'server-revoked': /授权在执行前已撤销/,
  fallback: /主会话最终整理失败/, 'save-failed': /回复保存失败.*工具回执已保留/s,
};
const editState = page => page.locator('#draft').evaluate(element => ({
  value: element.value, start: element.selectionStart, end: element.selectionEnd,
  direction: element.selectionDirection, focused: document.activeElement === element,
}));
const enterScenario = (page, scene) => page.locator('#scenario').evaluate((element, value) => {
  element.value = value;
  element.dispatchEvent(new Event('change', { bubbles: true }));
}, scene);
try {
  for (const [width, height, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on('pageerror', error => errors.push({ width, theme, message: error.message }));
    page.on('console', message => { if (message.type() === 'error') errors.push({ width, theme, message: message.text() }); });
    const shot = async name => {
      const file = `design-${width}-${theme}-${name}.png`;
      // 创建态 Logo 需先完成真实资源解码，避免将采集竞争写成空图标设计。
      const imageFailures = await page.evaluate(async () => {
        await document.fonts.ready;
        return (await Promise.all([...document.images].map(async image => {
          try { await image.decode(); return image.naturalWidth ? null : image.src; }
          catch { return image.src; }
        }))).filter(Boolean);
      });
      assert.deepEqual(imageFailures, [], `${name} 图片资源未加载`);
      await page.screenshot({ path: path.join(output, file) });
      screenshots.push({ file, width, height, theme, case: name });
    };
    const go = async scene => {
      await page.goto(`${base}&scene=${scene}&theme=${theme}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.cr141Design?.version === 'UI-CR141-v4');
      assert.equal(new URL(page.url()).pathname, '/docs/UI/chat-feedback-cr141/index.html');
      assert.equal(await page.evaluate(() => window.cr141Design.getState().scenario), scene);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}-${theme}-${scene} 横向溢出`);
    };
    const verify = async (name, details, check) => {
      try {
        const facts = await check();
        record(name, { width, height, theme, ...details, ...facts });
      } catch (error) {
        failures.push({ name, width, height, theme, ...details, error: error.message, stack: error.stack });
        await shot(`failure-${details.container ?? details.scene ?? 'verification'}`).catch(() => {});
      }
    };
    for (const scene of scenes) await verify('可操作场景', { scene }, async () => {
      await go(scene);
      await shot(scene);
      assert.equal((await page.locator('#messages').innerText()).includes('交付待核验'), false, `${scene} 内部状态不能替代交付`);
      if (expectedResults[scene]) assert.match(await page.getByLabel('最终答复').innerText(), expectedResults[scene]);
      if (scene === 'pending') {
        assert.equal(await page.locator('#approval-slot').isVisible(), true);
        assert.equal(await page.locator('#conversation-input').isVisible(), false);
        assert.equal(await page.locator('#approval-slot .approval-inline').count(), 1);
        assert.equal(await page.locator('#messages .approval-inline, dialog[open]').count(), 0);
        assert.match(await page.locator('#approval-slot').innerText(), /Grok.*生成随机数/s);
        assert.match(await page.locator('#approval-slot pre').innerText(), /Get-Random/);
        for (const [button, target, text] of [['#allow', 'complete', /Grok：68/], ['#deny', 'denied', /你拒绝了/], ['#stop-approval', 'stopped', /尚未执行的操作已取消/]]) {
          await go('complete');
          await page.locator('#draft').fill('未发送的原生草稿与选区保持。');
          await page.locator('#draft').evaluate(element => {
            element.focus(); element.setSelectionRange(2, 8, 'backward'); window.__cr141Draft = element;
          });
          const before = await editState(page);
          await enterScenario(page, 'pending');
          assert.equal(await page.locator('#conversation-input').isVisible(), false);
          await page.locator(button).click();
          await page.waitForFunction(value => window.cr141Design.getState().scenario === value, target);
          assert.match(await page.getByLabel('最终答复').innerText(), text);
          assert.equal(await page.locator('#approval-slot').isVisible(), false);
          assert.equal(await page.locator('#conversation-input').isVisible(), true);
          assert.deepEqual(await editState(page), before);
          assert.equal(await page.locator('#draft').evaluate(element => element === window.__cr141Draft), true);
          await shot(`approval-${target}-draft-restored`);
        }
      }
      if (scene === 'approval-send-failed') {
        const slot = page.locator('#approval-slot');
        await slot.locator('#allow').click();
        await slot.getByRole('alert').waitFor();
        assert.match(await slot.getByRole('alert').innerText(), /提交审批失败.*请重试/);
        assert.equal(await slot.locator('#allow').isEnabled(), true);
        assert.equal(await slot.locator('#deny').isEnabled(), true);
        assert.equal(await slot.locator('#stop-approval').isEnabled(), true);
        assert.equal(await page.locator('#conversation-input').isVisible(), false);
        await shot('approval-send-failed-retry');
        await slot.locator('#allow').click();
        await page.getByLabel('最终答复').waitFor();
        assert.match(await page.getByLabel('最终答复').innerText(), /Grok：68/);
        assert.equal(await page.locator('#conversation-input').isVisible(), true);
      }
      if (scene === 'server-pending') {
        assert.match(await page.locator('#approval-slot').innerText(), /192\.0\.2\.10.*命令尚未执行/s);
        assert.equal(await page.locator('dialog[open]').count(), 0);
        await page.locator('#server-allow').click();
        await page.waitForFunction(() => window.cr141Design.getState().scenario === 'server-result');
        assert.match(await page.getByLabel('最终答复').innerText(), /退出码为 0/);
        await page.selectOption('#scenario', 'server-pending'); await page.locator('#server-deny').click();
        await page.waitForFunction(() => window.cr141Design.getState().scenario === 'server-denied');
        assert.match(await page.getByLabel('最终答复').innerText(), /命令未执行/);
        assert.equal(await page.evaluate(() => window.cr141Design.getState().scenario), 'server-denied');
      }
      if (scene === 'concurrent') {
        const slot = page.locator('#approval-slot');
        assert.equal(await slot.locator('.approval-inline').count(), 1);
        assert.equal(await slot.locator('[data-approval-cli="claude"]').count(), 1);
        assert.match(await slot.innerText(), /共 2 项待审/);
        assert.equal(await slot.getByRole('button', { name: '允许一次' }).count(), 1);
        await slot.getByRole('button', { name: '允许一次' }).click();
        await slot.locator('[data-approval-cli="grok"]').waitFor();
        assert.equal(await slot.locator('.approval-inline').count(), 1);
        assert.deepEqual(await page.evaluate(() => window.cr141Design.getState().concurrentDecisions), { claude: 'allowed', grok: 'pending' });
        await shot('concurrent-second');
        await slot.getByRole('button', { name: '拒绝' }).click();
        await page.getByLabel('最终答复').waitFor();
        assert.match(await page.getByLabel('最终答复').innerText(), /Claude Code：47\s+Grok：你拒绝了本次操作，未执行。/);
        assert.equal(await slot.isVisible(), false);
        assert.deepEqual(await page.evaluate(() => window.cr141Design.getState().concurrentDecisions), { claude: 'allowed', grok: 'denied' });
        await shot('concurrent-settled');
      }
      if (scene === 'background') {
        await page.locator('#switch-background').click();
        assert.equal(await page.locator('#approval-slot').isVisible(), false);
        assert.match(await page.getByRole('status').innerText(), /另一会话有 1 项待审批/);
        await shot('background-away');
        await page.locator('#locate-approval').click();
        assert.equal(await page.locator('#approval-slot').isVisible(), true);
        assert.match(await page.locator('#approval-slot').innerText(), /Grok.*等待|等待.*Grok/s);
      }
      if (scene === 'title') {
        await page.selectOption('#title-mode', 'pending'); assert.equal(await page.locator('#chat-title').innerText(), '待生成任务标题');
        assert.doesNotMatch(await page.locator('#messages').innerText(), /已将本次任务概括/);
        await shot('title-pending');
        await page.selectOption('#title-mode', 'failed'); assert.match(await page.locator('#title-state').innerText(), /保存失败/); await shot('title-save-failed');
        await page.locator('#title-input').fill('我保存的任务名称'); await page.locator('#save-title').click(); await page.locator('#late-title').click();
        assert.equal(await page.locator('#chat-title').innerText(), '我保存的任务名称');
        await page.selectOption('#scenario', 'complete'); await page.selectOption('#scenario', 'title');
        assert.equal(await page.locator('#chat-title').innerText(), '我保存的任务名称'); await shot('title-manual-retained');
        assert.match(await page.locator('.user-bubble').innerText(), /请你帮我调用三个 CLI 分别生成图片，完成后把图片交付给我。/);
      }
      if (scene === 'models') {
        const setCase = value => page.evaluate(value => window.cr141Design.setModelCase(value), value);
        const row = id => page.locator(`[data-model="${id}"]`);
        assert.equal(await page.locator('#model-popup .design-actions, #open-modal, #closed-modal, #model-case, #route-protocol, #approval-modal').count(), 0);
        assert.equal(await page.locator('#model-feedback').isVisible(), false);
        await row('b').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Low');
        await row('a').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High');
        await page.locator('[data-effort="Medium"]').click(); await row('a').click(); await row('b').click(); await row('a').click();
        assert.equal(await page.locator('#effort-label').innerText(), 'Medium'); assert.equal(await page.locator('#model-popup').isVisible(), true);
        const draft = page.locator('#draft'); await draft.fill('外点保留草稿与选区。'); await draft.evaluate(e => { e.focus(); e.setSelectionRange(2, 6); });
        const saved = await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd }));
        // 已关闭图片dialog保留DOM，不得阻挡模型外点；真实可见层优先另查。
        assert.equal(await page.locator('#artifact-modal[aria-modal="true"]').count(), 1);
        assert.equal(await page.locator('dialog[open]').count(), 0);
        await page.locator('#chat-title').click(); assert.equal(await page.locator('#model-popup').isVisible(), false);
        assert.deepEqual(await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd })), saved);
        await page.locator('#model-trigger').click(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#model-popup').isVisible(), false);
        assert.equal(await page.locator('#model-trigger').evaluate(element => document.activeElement === element), true);
        await page.locator('#model-trigger').click();
        await page.evaluate(() => document.querySelector('#artifact-modal').showModal());
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#model-popup').isVisible(), true); assert.equal(await page.locator('dialog[open]').count(), 0); await shot('models-retained-modal');
        await go('models');
        await setCase('fresh');
        assert.equal(await page.evaluate(() => Object.hasOwn(window.cr141Design.getState().remembered, 'provider-0:model-a')), false);
        await row('b').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Low');
        await row('a').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Medium');
        assert.equal(await page.locator('#model-feedback').isVisible(), false); await shot('models-first-configured-default');
        const browsingMemory = await page.evaluate(() => window.cr141Design.getState().remembered);
        await page.locator('[data-provider="1"]').click(); await page.locator('#model-search').fill('模型');
        assert.deepEqual(await page.evaluate(() => window.cr141Design.getState().remembered), browsingMemory);
        await setCase('invalid'); assert.equal(await page.locator('#effort-label').innerText(), 'Medium'); assert.match(await page.locator('#model-feedback').innerText(), /已失效/); await shot('models-invalid');
        await page.locator('[data-effort="High"]').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High'); assert.equal(await page.locator('#model-feedback').isVisible(), false);
        await setCase('empty'); assert.equal(await page.locator('.send').isEnabled(), false); assert.match(await page.locator('#model-feedback').innerText(), /没有有效/); await shot('models-no-levels');
        await row('b').click(); assert.equal(await page.locator('.send').isEnabled(), true);
        await setCase('disabled'); assert.equal(await row('a').isEnabled(), false); assert.equal(await page.locator('.send').isEnabled(), false); await shot('models-disabled');
        await setCase('save-failed'); await page.locator('[data-effort="Low"]').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High'); assert.match(await page.locator('#model-feedback').innerText(), /保存失败/); await shot('models-save-failed');
        await setCase('identity'); await page.locator('[data-provider="1"]').click(); await row('m14').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Medium');
        await page.locator('[data-effort="Low"]').click(); await page.locator('[data-provider="0"]').click(); await row('a').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High');
        await row('m13').click(); await page.locator('[data-effort="High"]').click(); const before = await page.evaluate(() => window.cr141Design.getState().remembered);
        await page.evaluate(() => window.cr141Design.toggleRouteProtocol()); assert.deepEqual(await page.evaluate(() => window.cr141Design.getState().remembered), before); assert.equal(await page.locator('#effort-label').innerText(), 'High'); assert.equal(await page.locator('#model-feedback').isVisible(), false); await shot('models-stable-route');
        await page.locator('#model-search').fill('无匹配模型'); assert.match(await page.locator('#models').innerText(), /没有匹配/); await shot('models-empty-search');
      }
      if (scene === 'logos') {
        const cards = page.locator('.dispatch-card'); assert.equal(await cards.count(), 5);
        assert.equal(await cards.nth(0).locator('img[alt="Codex"]').count(), 1);
        assert.equal(await cards.nth(1).locator('img[alt="Claude Code"]').count(), 1);
        assert.equal(await cards.nth(3).locator('img').count(), 0);
        await cards.nth(4).locator(':scope > summary').click(); assert.match(await cards.nth(4).innerText(), /实际执行器与请求目标/); await shot('logos-difference');
      }
      if (scene.startsWith('artifact')) {
        await page.locator('#preview-artifact').click(); assert.equal(await page.locator('#artifact-modal').isVisible(), true); assert.equal(await page.locator('#artifact-large svg').count(), 1); await shot(`${scene}-preview`); await page.locator('#artifact-close').click();
        await page.locator('#export-artifact').click(); assert.match(await page.locator('#artifact-state').innerText(), scene === 'artifact-denied' ? /未导出.*原图片仍可查看/ : /已导出到本项目/); await shot(`${scene}-export`);
      }
    });
    await verify('审批提交中', { scene: 'approval-submitting' }, async () => {
      await go('pending');
      const state = await page.locator('#allow').evaluate(element => {
        const slot = document.getElementById('approval-slot');
        element.click();
        const allow = slot.querySelector('#allow');
        const deny = slot.querySelector('#deny');
        const stop = slot.querySelector('#stop-approval');
        // 原生 disabled 点击不能触发相反决策，停止仍可完成。
        deny?.click();
        return { allowDisabled: allow?.disabled, denyDisabled: deny?.disabled, stopEnabled: Boolean(stop && !stop.disabled), visible: !slot.hidden };
      });
      assert.deepEqual(state, { allowDisabled: true, denyDisabled: true, stopEnabled: true, visible: true });
      assert.match(await page.locator('#approval-slot').innerText(), /提交中/);
      await shot('approval-submitting');
      await page.locator('#stop-approval').click();
      await page.waitForFunction(() => window.cr141Design.getState().scenario === 'stopped');
      await page.waitForTimeout(900);
      assert.equal(await page.evaluate(() => window.cr141Design.getState().scenario), 'stopped');
      assert.match(await page.getByLabel('最终答复').innerText(), /尚未执行的操作已取消/);
    });
    // UI-SCROLL-001：真实wheel/键盘造成滚动，截图保留原生滑块，不加测试隐藏样式。
    const scrollCase = async (scene, selector, name, prepare = null, parentSelector = null) => {
      await go(scene);
      const waiting = scene === 'pending' || scene === 'server-pending';
      const draft = page.locator('#draft');
      if (waiting) { await go('complete'); await draft.fill('滚动前后的草稿、光标和选区保持。'); await draft.evaluate(e => { e.focus(); e.setSelectionRange(2, 8); }); await enterScenario(page, scene); }
      else { await draft.fill('滚动前后的草稿、光标和选区保持。'); await draft.evaluate(e => { e.focus(); e.setSelectionRange(2, 8); }); }
      if (prepare) await prepare();
      const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await page.waitForTimeout(850);
      const saved = await editState(page);
      const observe = () => target.evaluate(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { width: element.clientWidth, top: element.scrollTop, active: element.classList.contains('scrollbar-active'), rect: { x, y, width, height }, color: getComputedStyle(element).scrollbarColor };
      });
      const before = await observe();
      assert.equal(before.active, false); await target.hover(selector === '#messages' ? { position: { x: before.width - 16, y: 24 } } : {}); await page.waitForTimeout(100); assert.equal(await target.evaluate(e => e.classList.contains('scrollbar-active')), false); await shot(`${name}-idle`);
      await page.mouse.wheel(0, 90); await page.waitForTimeout(110); const active = await observe();
      assert.ok(active.top > before.top && active.active, `${name} 真实滚动必须显示：${JSON.stringify({ before, active })}`);
      assert.equal(active.width, before.width);
      if (parentSelector) assert.equal(await page.locator(parentSelector).evaluate(e => e.classList.contains('scrollbar-active')), false, `${name} 不唤醒父容器`);
      await shot(`${name}-active`); await page.waitForTimeout(350); await page.mouse.wheel(0, 90); await page.waitForTimeout(350);
      const continuous = await observe(); assert.equal(continuous.active, true); assert.ok(continuous.top > active.top); await shot(`${name}-continuous`);
      await page.waitForTimeout(850); const after = await observe();
      assert.equal(after.active, false); assert.equal(after.width, before.width); assert.deepEqual(await editState(page), saved); await shot(`${name}-stopped`);
      if (selector === '.long-evidence') {
        await target.focus(); assert.equal((await observe()).active, false);
        await page.keyboard.press('ArrowDown'); await page.waitForTimeout(150);
        assert.ok((await observe()).top > after.top && (await observe()).active);
        if (parentSelector) assert.equal(await page.locator(parentSelector).evaluate(e => e.classList.contains('scrollbar-active')), false);
        await shot(`${name}-keyboard`);
      }
      return { delayMs: 700, before, active, continuous, after, keyboardVerified: selector === '.long-evidence', nestedIsolation: Boolean(parentSelector), draftSelectionPreserved: true };
    };
    for (const [scene, selector, name, prepare, parent] of [
      ['scroll', '#messages', 'scroll-messages'],
      ['scroll', '.long-evidence', 'scroll-evidence', null, '#messages'],
      ['pending', '#approval-slot .approval-inline pre', 'scroll-approval', null, '#messages'],
      ['server-pending', '#approval-slot .approval-inline pre', 'scroll-server-approval', null, '#messages'],
      ['models', '#models', 'scroll-models', null, '#model-popup'],
      ['models', '#providers', 'scroll-providers', null, '#model-popup'],
      ['scroll', '#draft', 'scroll-input', async () => {
        await page.locator('#draft').fill(Array.from({ length: 28 }, (_, index) => `未发送的第 ${index + 1} 行草稿。`).join('\n'));
        await page.locator('#draft').evaluate(element => { element.setSelectionRange(2, 8, 'backward'); element.scrollTop = 0; });
      }],
      ['scroll', '.dispatch-card .raw pre', 'scroll-raw', async () => {
        await page.locator('.dispatch-card > summary').click(); await page.locator('.dispatch-card .raw > summary').click();
      }, '#messages'],
    ]) await verify('UI-SCROLL-001', { scene, container: name }, () => scrollCase(scene, selector, name, prepare, parent));
    await page.close();
    console.log(`${width}×${height} ${theme}: 场景与动态滚动已检查；累计失败${failures.length}`);
  }
  if (errors.length) failures.push({ name: '零浏览器错误', errors });
  if (JSON.stringify(hashResources()) !== JSON.stringify(initialHashes)) failures.push({ name: '源hash在验证期间变化', before: initialHashes, after: hashResources() });
} catch (error) {
  failures.push({ name: '验证器中断', message: error.stack });
} finally {
  const browserVersion = browser.version();
  await browser.close(); server.close();
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ date: '2026-12-07', version: 'UI-CR141-v4', browserVersion, environment: 'Windows / Chrome headless / 100% / DPR1 / 不使用hide-scrollbars', results, screenshots, errors, failures, resources: initialHashes }, null, 2));
  fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ date: '2026-12-07', version: 'UI-CR141-v4', failures, resources: initialHashes }, null, 2));
}
console.log(JSON.stringify({ checks: results.length, screenshots: screenshots.length, errors: errors.length, failures: failures.length, output }));
if (failures.length) process.exitCode = 1;
