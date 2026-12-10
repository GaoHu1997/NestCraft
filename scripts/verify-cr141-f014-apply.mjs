import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { setTimeout as pause } from 'node:timers/promises';
const { chromium } = await import(process.env.CR141_PLAYWRIGHT_MODULE ?? 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');
const before = process.argv.includes('--before'), phase = before ? 'before' : 'after';
const output = path.resolve(`docs/Test/cr141-f014/apply-callback/${phase}`);
await fs.mkdir(output, { recursive: true });
const sourcePaths = ['src/modules/chat/ChatPanel.tsx', 'src/modules/chat/ModelPicker.tsx', 'src/modules/chat/model-picker.css', 'src/modules/chat/Composer.tsx', 'src/modules/chat/overlay.tsx', 'src/components/scrollbar.ts', 'scripts/cr141-f014-apply-harness.tsx', 'scripts/verify-cr141-f014-apply.mjs', 'docs/UI/chat-feedback-cr141/index.html', 'docs/UI/chat-feedback-cr141/design.js', 'docs/UI/chat-feedback-cr141/style.css', 'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md'];
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const startHashes = Object.fromEntries(await Promise.all(sourcePaths.map(async file => [file, await hash(file)])));
const baseline = path.resolve('docs/tmp/cr141-f014-apply-callback-before.tsx');
const bundle = await build({ entryPoints: ['scripts/cr141-f014-apply-harness.tsx'], alias: { '@': path.resolve('src') }, bundle: true, write: false, outdir: 'docs/tmp/cr141-f014-apply-bundle', format: 'esm', platform: 'browser', target: 'chrome105', jsx: 'automatic', logLevel: 'warning',
  plugins: before ? [{ name: 'frozen-before-callback', setup(build) { build.onLoad({ filter: /[\\/]src[\\/]modules[\\/]chat[\\/]ChatPanel\.tsx$/ }, async args => ({ contents: await fs.readFile(baseline, 'utf8'), loader: 'tsx', resolveDir: path.dirname(args.path) })); } }] : [],
});
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const assets = new Map(bundle.outputFiles.map(file => [`/fixture${path.extname(file.path)}`, { body: Buffer.from(file.contents), contentType: mime[path.extname(file.path)] }]));
assets.set('/app', { contentType: mime['.html'], body: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' });
const origin = 'http://cr141-f014-apply.test';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [], errors = [], screenshots = [], scroll = [];
const configurations = before ? [[1440, 900, 'light']] : [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']];
const browserVersion = browser.version();
async function routePage(page) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (assets.has(url.pathname)) return route.fulfill(assets.get(url.pathname));
    const pathname = decodeURIComponent(url.pathname);
    const root = pathname.startsWith('/design/') ? path.resolve('docs/UI') : pathname.startsWith('/ui/') || pathname.startsWith('/brand/') ? path.resolve('public') : null;
    if (!root) return route.abort();
    const file = path.resolve(root, `.${pathname.startsWith('/design/') ? pathname.slice(7) : pathname}`);
    if (!file.startsWith(`${root}${path.sep}`)) return route.abort();
    try { return route.fulfill({ body: await fs.readFile(file), contentType: mime[path.extname(file)] }); } catch { return route.abort(); }
  });
}
try {
  for (const [width, height, theme] of configurations) {
    const scene = `${width}-${theme}`;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(10000); await routePage(page);
    page.on('pageerror', error => errors.push({ scene, error: error.message }));
    const call = (method, ...args) => page.evaluate(([method, args]) => window.__cr141F014Apply[method](...args), [method, args]);
    const state = () => call('state');
    const shot = async name => {
      const file = `${scene}-${name}.png`; await page.screenshot({ path: path.join(output, file) }); screenshots.push({ scene, name, file });
      const menu = page.locator('.chat-model-pop'); if (await menu.count()) { const menuFile = `${scene}-${name}-menu.png`; await menu.screenshot({ path: path.join(output, menuFile) }); screenshots.push({ scene, name: `${name}-menu`, file: menuFile }); }
    };
    const check = async (name, action) => { try { await action(); results.push({ scene, name, passed: true }); } catch (error) { results.push({ scene, name, passed: false, error: String(error) }); console.error(`${scene}/${name}: ${error.message}`); await shot(`failure-${results.length}`).catch(() => {}); } };
    const boot = async () => { await page.goto(`${origin}/app?theme=${theme}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.__cr141F014Apply?.state().currentId === window.__cr141F014Apply?.mainId); await page.locator('[data-chat-overlay-trigger=model]').waitFor(); await pause(120); };
    const popup = page.locator('.chat-model-pop'), trigger = page.locator('[data-chat-overlay-trigger=model]'), draft = page.locator('textarea.chat-ta');
    const open = async () => { if (!await popup.count()) await trigger.click(); await popup.waitFor(); };
    const waitDone = async name => { await page.waitForFunction(name => window.__cr141F014Apply.state().results[name]?.pending === undefined, name); return (await state()).results[name]; };
    const callback = async (name, patch, capture) => { await call('apply', name, patch, capture); return waitDone(name); };
    const draftState = () => draft.evaluate(e => ({ value: e.value, start: e.selectionStart, end: e.selectionEnd, direction: e.selectionDirection, same: e === window.__input }));
    const markDraft = async () => { await draft.evaluate(e => { e.focus(); e.setSelectionRange(1, 4, 'backward'); window.__input = e; }); };

    await boot(); await markDraft(); await open();
    await check('正式IPC异常从applyCfg传回false并显示菜单失败', async () => {
      await call('fail', 'configure');
      await popup.locator('.chat-level-labels').getByRole('button', { name: 'Medium', exact: true }).click();
      await popup.locator('.chat-model-feedback').waitFor();
      assert.match(await popup.locator('.chat-model-feedback').innerText(), /思考等级保存失败/);
      assert.match(await trigger.innerText(), /High/);
      assert.equal(await popup.count(), 1);
      assert.deepEqual(await draftState(), { value: '保留这段尚未发送的草稿', start: 1, end: 4, direction: 'backward', same: true });
      assert((await state()).calls.some(row => row.command === 'chat_session_update' && row.args.ordinaryConfiguration && row.args.effort === 'medium'));
    });
    await shot('actual-ipc-effort-failed');
    await check('真实回调错误不再返回空值', async () => { await call('fail', 'configure'); assert.deepEqual(await callback('real-failure', { effort: 'medium', expectedProviderId: 'p', expectedModelId: 'model-a' }), { value: false }); });
    if (before) { await page.close(); continue; }

    await check('真实IPC成功重试恢复菜单并返回true', async () => {
      await popup.locator('.chat-level-labels').getByRole('button', { name: 'Medium', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-chat-overlay-trigger=model]').textContent.includes('Medium'));
      assert.equal(await popup.locator('.chat-model-feedback').count(), 0);
      assert.deepEqual(await callback('direct-success', { effort: 'high', expectedProviderId: 'p', expectedModelId: 'model-a' }), { value: true });
      await page.waitForFunction(() => document.querySelector('[data-chat-overlay-trigger=model]').textContent.includes('High'));
    });
    await check('模型选择的真实IPC失败保留原模型且可重试', async () => {
      await call('fail', 'configure'); await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await popup.locator('.chat-model-feedback').waitFor(); assert.match(await popup.locator('.chat-model-feedback').innerText(), /模型保存失败/);
      assert.match(await trigger.innerText(), /模型 A/);
      await popup.getByRole('button', { name: /模型 B/ }).first().click();
      await page.waitForFunction(() => document.querySelector('[data-chat-overlay-trigger=model]').textContent.includes('模型 B'));
      assert.match(await trigger.innerText(), /Low/); assert.equal(await popup.locator('.chat-model-feedback').count(), 0);
      await popup.getByRole('button', { name: /模型 A/ }).first().click();
      await page.waitForFunction(() => document.querySelector('[data-chat-overlay-trigger=model]').textContent.includes('模型 A'));
    });
    await check('配置锁拒绝第二次保存且不发出第二个IPC', async () => {
      await call('hold', 'configure'); await call('apply', 'first-held', { effort: 'medium' });
      await page.waitForFunction(() => window.__cr141F014Apply.state().pending.includes('configure'));
      const count = (await state()).calls.filter(row => row.command === 'chat_session_update' && row.args.ordinaryConfiguration).length;
      assert.deepEqual(await callback('locked', { effort: 'low' }), { value: false });
      assert.equal((await state()).calls.filter(row => row.command === 'chat_session_update' && row.args.ordinaryConfiguration).length, count);
      await call('release', 'configure'); assert.deepEqual(await waitDone('first-held'), { value: true });
    });
    await check('权限分支真实成功失败准确返回并保留权限规则', async () => {
      assert.deepEqual(await callback('permission-success', { permissionId: 'full' }), { value: true });
      assert.equal((await state()).shown.find(row => row.id === 'cr141-f014-apply-main').permissionMode, 'platform:full');
      await call('fail', 'permission'); assert.deepEqual(await callback('permission-failed', { permissionId: 'limited' }), { value: false });
      assert.equal((await state()).shown.find(row => row.id === 'cr141-f014-apply-main').permissionMode, 'platform:full');
      assert.deepEqual(await callback('permission-invalid', { permissionId: 'agent' }), { value: false });
    });
    await check('同scope切会话时迟到配置不声明新视图成功', async () => {
      await call('hold', 'configure'); await call('apply', 'late-session', { effort: 'high' });
      await page.waitForFunction(() => window.__cr141F014Apply.state().pending.includes('configure'));
      await call('open', 'cr141-f014-apply-other');
      await page.waitForFunction(() => window.__cr141F014Apply.state().currentId === window.__cr141F014Apply.otherId);
      const events = (await state()).settingsEvents;
      await call('release', 'configure'); assert.deepEqual(await waitDone('late-session'), { value: false });
      assert.match(await trigger.innerText(), /模型 B.*Low/s); assert.equal((await state()).settingsEvents, events);
    });
    await check('切项目scope后原保存回调不污染当前项目', async () => {
      await call('hold', 'configure'); await call('apply', 'late-scope', { effort: 'high' });
      await page.waitForFunction(() => window.__cr141F014Apply.state().pending.includes('configure'));
      await call('project', 'cr141-f014-project');
      await page.waitForFunction(() => window.__cr141F014Apply.state().currentId === 'cr141-f014-project-main');
      const events = (await state()).settingsEvents;
      await call('release', 'configure'); assert.deepEqual(await waitDone('late-scope'), { value: false });
      assert.match(await trigger.innerText(), /模型 A.*High/s); assert.equal((await state()).settingsEvents, events);
    });
    await boot(); await markDraft(); await open();
    await call('fail', 'configure'); await popup.locator('.chat-level-labels').getByRole('button', { name: 'Medium', exact: true }).click();
    await popup.locator('.chat-model-feedback').waitFor();
    await check('失败反馈时双列滚动显隐隔离宽度与草稿保持', async () => {
      const models = popup.locator('.chat-model-list'), providers = popup.locator('.chat-model-providers');
      const snapshot = target => target.evaluate(el => ({ top: el.scrollTop, width: el.clientWidth, active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor }));
      for (const [target, other, label] of [[models, providers, 'models'], [providers, models, 'providers']]) {
        await target.evaluate(el => { el.scrollTop = 0; }); await target.hover(); await pause(850);
        const idle = await snapshot(target); assert.equal(idle.active, false); await shot(`${label}-idle`);
        await page.mouse.wheel(0, 95); await pause(160); const active = await snapshot(target);
        assert(active.top > 0 && active.active && active.width === idle.width); assert.equal((await snapshot(other)).active, false); await shot(`${label}-active`);
        await pause(220); await page.mouse.wheel(0, 65); await pause(350); assert.equal((await snapshot(target)).active, true); await shot(`${label}-continuous`);
        await pause(500); const stopped = await snapshot(target); assert.equal(stopped.active, false); assert.equal(stopped.width, idle.width); await shot(`${label}-stopped`);
        scroll.push({ scene, label, idle, active, stopped });
      }
      assert.deepEqual(await draftState(), { value: '保留这段尚未发送的草稿', start: 1, end: 4, direction: 'backward', same: true });
    });
    const design = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 }); await routePage(design);
    design.on('pageerror', error => errors.push({ scene, kind: 'design', error: error.message }));
    await design.goto(`${origin}/design/仿真原型UI.html?design=chat-feedback-cr141&scene=models&theme=${theme}`);
    await design.locator('#model-popup').waitFor();
    const fixtureModels = await call('models');
    await design.evaluate(fixture => {
      const ids = [...new Set(fixture.map(m => m.providerId))];
      providers.splice(0, providers.length, ...ids.map(id => ({ name: fixture.find(m => m.providerId === id).providerName, count: fixture.filter(m => m.providerId === id).length })));
      models.splice(0, models.length, ...fixture.map((m, i) => ({ id: i === 0 ? 'a' : i === 1 ? 'b' : `m${i}`, name: m.displayName, provider: ids.indexOf(m.providerId), key: `provider-${ids.indexOf(m.providerId)}:${m.modelId}`, defaultEffort: 'Medium' })));
      current = 'a'; currentProvider = 0; remembered['provider-0:model-a'] = 'High'; window.cr141Design.setModelCase('save-failed');
    }, fixtureModels);
    await design.locator('#levels').getByRole('button', { name: 'Medium', exact: true }).click();
    await popup.locator('.chat-model-list').evaluate(el => { el.scrollTop = 0; }); await popup.locator('.chat-model-providers').evaluate(el => { el.scrollTop = 0; }); await pause(850);
    await shot('paired-failure');
    const designFull = `${scene}-design-failure.png`, designMenu = `${scene}-design-failure-menu.png`;
    await design.screenshot({ path: path.join(output, designFull) }); await design.locator('#model-popup').screenshot({ path: path.join(output, designMenu) });
    screenshots.push({ scene, name: 'design-failure', file: designFull }, { scene, name: 'design-failure-menu', file: designMenu });
    await design.close(); await page.close();
  }
} finally {
  await browser.close();
  const endHashes = Object.fromEntries(await Promise.all(sourcePaths.map(async file => [file, await hash(file)])));
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ phase, date: new Date().toISOString(), browserVersion, environment: 'Windows / Chrome / 100% / DPR1 / 原生滚动条 / 合成IPC', configurations, results, errors, screenshots, scroll, startHashes, endHashes, ...(before ? { baseline, baselineSha256: await hash(baseline) } : {}) }, null, 2));
  console.log(JSON.stringify({ phase, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed), errors }));
}
if (!before) assert(results.length === configurations.length * 9 && results.every(r => r.passed) && errors.length === 0, '正式配置回调仍有失败或未执行检查');
