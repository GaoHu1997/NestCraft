import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = path.resolve('docs/Test/cr141/v2-design');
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
const base = `http://127.0.0.1:${server.address().port}/docs/UI/chat-feedback-cr141/index.html`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [], screenshots = [], errors = [];
const resources = [
  'docs/UI/chat-feedback-cr141/index.html', 'docs/UI/chat-feedback-cr141/style.css', 'docs/UI/chat-feedback-cr141/design.js',
  'docs/UI/workbench-v4/tokens.css', 'docs/UI/workbench-v4/scrollbar.js', 'docs/UI/chat-runtime-bug034/style.css',
  'docs/UI/chat-dispatch-cr130/review.css', 'docs/UI/workbench-v4/brand-icons/codex.svg',
  'docs/UI/workbench-v4/brand-icons/claude.svg', 'docs/UI/workbench-v4/brand-icons/grok.svg', 'docs/UI/brand-assets-v2/favicon.png',
  'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md',
];
const hashResources = () => Object.fromEntries(resources.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const initialHashes = hashResources();
const record = (name, details = {}) => results.push({ name, status: 'passed', ...details });
let currentCase = 'startup';
try {
  for (const [width, height, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on('pageerror', error => errors.push({ width, theme, message: error.message }));
    page.on('console', message => { if (message.type() === 'error') errors.push({ width, theme, message: message.text() }); });
    const shot = async name => {
      const file = `design-${width}-${theme}-${name}.png`;
      await page.screenshot({ path: path.join(output, file) });
      screenshots.push({ file, width, height, theme, case: name });
    };
    const go = async scene => {
      currentCase = `${width}-${theme}-${scene}`;
      await page.goto(`${base}?scene=${scene}&theme=${theme}`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.cr141Design?.version === 'UI-CR141-v2');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${currentCase} 横向溢出`);
    };
    for (const scene of ['pending', 'complete', 'partial', 'denied', 'expired', 'stopped', 'approval-channel', 'server-pending', 'server-result', 'server-error', 'server-revoked', 'fallback', 'title', 'models', 'logos', 'artifact', 'artifact-denied', 'scroll']) {
      await go(scene);
      await shot(scene);
      assert.equal((await page.locator('#messages').innerText()).includes('交付待核验'), false, `${currentCase} 内部状态不能替代交付`);
      if (scene === 'pending') {
        await page.locator('#allow').click();
        assert.match(await page.getByLabel('最终答复').innerText(), /Grok：68/);
        await page.selectOption('#scenario', 'pending'); await page.locator('#deny').click();
        assert.match(await page.getByLabel('最终答复').innerText(), /你拒绝了/);
      }
      if (scene === 'server-pending') {
        await page.locator('#open-server-approval').click();
        assert.equal(await page.locator('#approval-modal').isVisible(), true);
        assert.match(await page.locator('#approval-modal').innerText(), /192.0.2.10/);
        await shot('server-modal');
        await page.locator('#modal-close').click();
        assert.equal(await page.locator('#approval-modal[open]').count(), 0);
        assert.equal(await page.getByLabel('服务器操作审批').isVisible(), true);
        await page.locator('#open-server-approval').click(); await page.locator('#modal-allow').click();
        assert.match(await page.getByLabel('最终答复').innerText(), /退出码为 0/);
        await page.selectOption('#scenario', 'server-pending'); await page.locator('#server-deny').click();
        assert.match(await page.getByLabel('最终答复').innerText(), /命令未执行/);
      }
      if (scene === 'title') {
        await page.selectOption('#title-mode', 'pending'); assert.equal(await page.locator('#chat-title').innerText(), '待生成任务标题');
        await shot('title-pending');
        await page.selectOption('#title-mode', 'failed'); assert.match(await page.locator('#title-state').innerText(), /保存失败/); await shot('title-save-failed');
        await page.locator('#title-input').fill('我保存的任务名称'); await page.locator('#save-title').click(); await page.locator('#late-title').click();
        assert.equal(await page.locator('#chat-title').innerText(), '我保存的任务名称');
        await page.selectOption('#scenario', 'complete'); await page.selectOption('#scenario', 'title');
        assert.equal(await page.locator('#chat-title').innerText(), '我保存的任务名称'); await shot('title-manual-retained');
        assert.match(await page.locator('.user-bubble').innerText(), /请你帮我调用三个 CLI 分别生成图片，完成后把图片交付给我。/);
      }
      if (scene === 'models') {
        const row = id => page.locator(`[data-model="${id}"]`);
        await row('b').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Low');
        await row('a').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High');
        await page.locator('[data-effort="Medium"]').click(); await row('a').click(); await row('b').click(); await row('a').click();
        assert.equal(await page.locator('#effort-label').innerText(), 'Medium'); assert.equal(await page.locator('#model-popup').isVisible(), true);
        const draft = page.locator('#draft'); await draft.fill('外点保留草稿与选区。'); await draft.evaluate(e => { e.focus(); e.setSelectionRange(2, 6); });
        const saved = await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd }));
        await page.locator('#closed-modal').click(); assert.equal(await page.locator('#approval-modal[open]').count(), 0);
        await page.locator('#chat-title').click(); assert.equal(await page.locator('#model-popup').isVisible(), false);
        assert.deepEqual(await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd })), saved);
        await page.locator('#model-trigger').click(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#model-popup').isVisible(), false);
        await page.locator('#model-trigger').click(); await page.locator('#open-modal').click(); await page.keyboard.press('Escape');
        assert.equal(await page.locator('#model-popup').isVisible(), true); assert.equal(await page.locator('#approval-modal[open]').count(), 0); await shot('models-retained-modal');
        await page.locator('#open-modal').click(); await page.locator('#modal-deny').click(); assert.match(await page.getByLabel('最终答复').innerText(), /你拒绝了/);
        await go('models');
        await page.selectOption('#model-case', 'invalid'); assert.equal(await page.locator('#effort-label').innerText(), 'Medium'); assert.match(await page.locator('#model-feedback').innerText(), /已失效/); await shot('models-invalid');
        await page.locator('[data-effort="High"]').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High'); assert.equal(await page.locator('#model-feedback').isVisible(), false);
        await page.selectOption('#model-case', 'empty'); assert.equal(await page.locator('.send').isEnabled(), false); assert.match(await page.locator('#model-feedback').innerText(), /没有有效/); await shot('models-no-levels');
        await row('b').click(); assert.equal(await page.locator('.send').isEnabled(), true);
        await page.selectOption('#model-case', 'disabled'); assert.equal(await row('a').isEnabled(), false); assert.equal(await page.locator('.send').isEnabled(), false); await shot('models-disabled');
        await page.selectOption('#model-case', 'save-failed'); await page.locator('[data-effort="Low"]').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High'); assert.match(await page.locator('#model-feedback').innerText(), /保存失败/); await shot('models-save-failed');
        await page.selectOption('#model-case', 'identity'); await page.locator('[data-provider="1"]').click(); await row('m14').click(); assert.equal(await page.locator('#effort-label').innerText(), 'Medium');
        await page.locator('[data-effort="Low"]').click(); await page.locator('[data-provider="0"]').click(); await row('a').click(); assert.equal(await page.locator('#effort-label').innerText(), 'High');
        await row('m13').click(); await page.locator('[data-effort="High"]').click(); const before = await page.evaluate(() => window.cr141Design.getState().remembered);
        await page.locator('#route-protocol').click(); assert.deepEqual(await page.evaluate(() => window.cr141Design.getState().remembered), before); assert.equal(await page.locator('#effort-label').innerText(), 'High'); await shot('models-stable-route');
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
      record('可操作场景', { width, height, theme, scene });
    }
    // UI-SCROLL-001：真实wheel/键盘造成滚动，截图保留原生滑块，不加测试隐藏样式。
    const scrollCase = async (scene, selector, name, prepare = null, parentSelector = null) => {
      await go(scene); if (prepare) await prepare();
      const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await page.waitForTimeout(850);
      const draft = page.locator('#draft'); await draft.fill('滚动前后的草稿、光标和选区保持。'); await draft.evaluate(e => { e.focus(); e.setSelectionRange(2, 8); });
      const saved = await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd }));
      const before = await target.evaluate(e => ({ width: e.clientWidth, top: e.scrollTop, active: e.classList.contains('scrollbar-active') }));
      assert.equal(before.active, false); await target.hover(selector === '#messages' ? { position: { x: before.width - 16, y: 24 } } : {}); await page.waitForTimeout(100); assert.equal(await target.evaluate(e => e.classList.contains('scrollbar-active')), false); await shot(`${name}-idle`);
      await page.mouse.wheel(0, 90); await page.waitForTimeout(110); const active = await target.evaluate(e => ({ width: e.clientWidth, top: e.scrollTop, active: e.classList.contains('scrollbar-active') }));
      assert.ok(active.top > before.top && active.active, `${currentCase} ${name} 真实滚动必须显示：${JSON.stringify({ before, active })}`);
      if (parentSelector) assert.equal(await page.locator(parentSelector).evaluate(e => e.classList.contains('scrollbar-active')), false, `${name} 不唤醒父容器`);
      await shot(`${name}-active`); await page.waitForTimeout(350); await page.mouse.wheel(0, 90); await page.waitForTimeout(350); assert.equal(await target.evaluate(e => e.classList.contains('scrollbar-active')), true); await shot(`${name}-continuous`);
      await page.waitForTimeout(850); const after = await target.evaluate(e => ({ width: e.clientWidth, top: e.scrollTop, active: e.classList.contains('scrollbar-active') }));
      assert.equal(after.active, false); assert.equal(after.width, before.width); assert.deepEqual(await draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd })), saved); await shot(`${name}-stopped`);
      record('UI-SCROLL-001', { width, height, theme, scene, selector, name, delayMs: 700, before, active, after, nestedIsolation: Boolean(parentSelector), draftSelectionPreserved: true });
    };
    await scrollCase('scroll', '#messages', 'scroll-messages');
    await scrollCase('scroll', '.long-evidence', 'scroll-evidence', null, '#messages');
    await scrollCase('pending', '.approval-inline pre', 'scroll-approval', null, '#messages');
    await scrollCase('models', '#models', 'scroll-models', null, '#model-popup');
    await scrollCase('models', '#providers', 'scroll-providers', null, '#model-popup');
    await scrollCase('scroll', '.dispatch-card .raw pre', 'scroll-raw', async () => {
      await page.locator('.dispatch-card > summary').click(); await page.locator('.dispatch-card .raw > summary').click();
    }, '#messages');
    await page.close();
    console.log(`${width}×${height} ${theme}: 场景与动态滚动通过`);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(hashResources(), initialHashes, '验证期间设计源变化');
} catch (error) {
  errors.push({ case: currentCase, message: error.stack });
  throw error;
} finally {
  const browserVersion = browser.version();
  await browser.close(); server.close();
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ date: '2026-12-07', version: 'UI-CR141-v2', browserVersion, environment: 'Windows / Chrome headless / 100% / DPR1 / 不使用hide-scrollbars', results, screenshots, errors, resources: initialHashes }, null, 2));
}
console.log(JSON.stringify({ checks: results.length, screenshots: screenshots.length, errors: errors.length, output }));
