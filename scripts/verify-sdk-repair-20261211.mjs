import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

execFileSync(process.execPath, ['scripts/cr139-v3-sdk-bundle.mjs'], { stdio: 'inherit' });
const root = process.cwd();
const output = 'docs/Test/sdk-repair-20261211';
fs.mkdirSync(output, { recursive: true });
const server = http.createServer((request, response) => {
  try {
    const requestPath = decodeURIComponent(request.url.split('?')[0]);
    const file = path.resolve(root, (['/ui/', '/brand/'].some(prefix => requestPath.startsWith(prefix)) ? 'public' : '.') + requestPath);
    if (!file.startsWith(root + path.sep)) throw Error('scope');
    response.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' })[path.extname(file)] || 'text/plain');
    response.end(fs.readFileSync(file));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = { checks: [], errors: [], sequences: [], hashes: {} };
const check = async (name, action) => { await action(); results.checks.push(name); console.log('PASS', name); };
try {
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    for (const surface of ['design', 'software']) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
      page.on('pageerror', error => results.errors.push(error.message));
      const url = surface === 'design'
        ? `/docs/UI/仿真原型UI.html?design=cli-integration&panel=sdk&theme=${theme}`
        : `/docs/tmp/cr139-v3-sdk-bundle/index.html?theme=${theme}`;
      await page.goto(base + url);
      if (surface === 'software') await page.getByRole('tab', { name: 'SDK 管理', exact: true }).click();
      const trigger = page.locator(surface === 'design' ? '.s85-record-trigger' : '.cr085-sdk-records-toggle');
      await trigger.waitFor();
      const prefix = `${surface}-${theme}-${width}`;
      await check(prefix + '初始无历史数量', async () => {
        assert.equal((await trigger.innerText()).trim(), '操作记录');
        assert.equal(await trigger.locator('.sdk-install-badge').count(), 0);
      });
      await page.screenshot({ path: `${output}/${prefix}-idle.png` });
      if (surface === 'software') {
        await page.evaluate(async () => { await window.__cr139Sdk.recordRefresh(); await window.__cr139Sdk.beginJob('grok', 'uninstall'); });
        await check(prefix + '刷新卸载不计数', async () => assert.equal(await trigger.locator('.sdk-install-badge').count(), 0));
        await page.evaluate(async () => { await window.__cr139Sdk.beginJob('kimi', 'install'); });
      } else {
        await page.evaluate(() => { CR085Sdk.state.busy = { kimi: { action: 'install' }, grok: { action: 'uninstall' } }; CR139Settings.open('sdk'); });
      }
      await check(prefix + '首次快照前单安装角标', async () => assert.equal(await trigger.locator('.sdk-install-badge').innerText(), '1'));
      if (surface === 'software') {
        await page.evaluate(async () => { await window.__cr139Sdk.beginJob('dsh', 'install'); });
      } else {
        await page.evaluate(() => { CR085Sdk.state.busy.dsh = { action: 'install' }; CR139Settings.open('sdk'); });
      }
      await check(prefix + '两个安装角标', async () => {
        const badge = trigger.locator('.sdk-install-badge');
        assert.equal(await badge.innerText(), '2');
        const style = await badge.evaluate(element => {
          const css = getComputedStyle(element), rect = element.getBoundingClientRect();
          return { background: css.backgroundColor, radius: css.borderRadius, height: rect.height };
        });
        assert.notEqual(style.background, 'rgba(0, 0, 0, 0)'); assert.equal(style.height, 18); assert.equal(style.radius, '9px');
      });
      await page.screenshot({ path: `${output}/${prefix}-running.png` });
      if (surface === 'software') {
        await page.evaluate(() => { for (const job of window.__cr139Sdk.jobs()) job.phase = 'done'; });
        await page.waitForTimeout(1700);
        await check(prefix + '终态归零保留历史', async () => { assert.equal(await trigger.locator('.sdk-install-badge').count(), 0); assert.match(await page.evaluate(() => window.__cr139Sdk.settings()['sdk.operationHistory.cr085']), /kimi/); });
      } else {
        await page.evaluate(() => {
          CR085Sdk.state.busy = {};
          CR085Sdk.state.history = [{ id: 'sample-install', action: 'install', label: 'Kimi Code · 安装（合成）', status: 'success', at: new Date().toISOString(), logs: Array.from({ length: 100 }, (_, index) => `合成安装日志 ${index + 1}`) }];
          CR139Settings.open('sdk');
        });
      }
      await trigger.click();
      const log = page.locator(surface === 'design' ? '.s85-record-log' : '.cr085-rec-log');
      await log.waitFor(); await page.waitForTimeout(850);
      const input = page.locator(surface === 'design' ? '#s85-registry' : 'input[aria-label="npm registry"]');
      await input.fill('https://registry.example.invalid');
      await input.evaluate(element => { element.focus(); element.setSelectionRange(8, 16); });
      const state = element => ({ top: element.scrollTop, width: element.clientWidth, color: getComputedStyle(element).scrollbarColor, active: element.classList.contains('scrollbar-active') });
      const sequence = [];
      for (const phase of ['initial', 'moving', 'continuous', 'stopped']) {
        if (phase === 'moving' || phase === 'continuous') await log.evaluate(element => { element.scrollTop += 35; });
        await page.waitForTimeout(phase === 'stopped' ? 850 : phase === 'continuous' ? 450 : 50);
        sequence.push({ phase, log: await log.evaluate(state), parent: await page.locator('.set-scroll').evaluate(state) });
        await page.screenshot({ path: `${output}/${prefix}-scroll-${phase}.png` });
      }
      await check(prefix + '日志动态滚动与嵌套隔离', async () => {
        assert(!sequence[0].log.active); assert(sequence[1].log.active); assert(sequence[2].log.active); assert(!sequence[3].log.active);
        assert.notEqual(sequence[0].log.color, sequence[1].log.color); assert.equal(sequence[0].log.color, sequence[3].log.color);
        assert.equal(sequence[0].log.width, sequence[1].log.width); assert(!sequence[1].parent.active);
      });
      results.sequences.push({ surface, theme, width, sequence });
      await check(prefix + '滚动保留草稿焦点选区', async () => {
        assert.deepEqual(await input.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd, focused: document.activeElement === element })), { value: 'https://registry.example.invalid', start: 8, end: 16, focused: true });
      });
      await page.close();
    }
  }
  const page = await browser.newPage();
  await page.goto(base + '/docs/tmp/cr139-v3-sdk-bundle/index.html');
  await page.getByRole('tab', { name: 'SDK 管理', exact: true }).click();
  await page.evaluate(async () => { for (const id of ['claude', 'codex', 'grok', 'mimo', 'kimi', 'dsh']) await window.__cr139Sdk.beginJob(id, 'install'); });
  await check('六安装并发不受五条历史上限影响', async () => assert.equal(await page.locator('.sdk-install-badge').innerText(), '6'));
  await page.evaluate(() => { for (const job of window.__cr139Sdk.jobs()) job.phase = 'failed'; });
  await page.waitForTimeout(1700);
  await check('失败全部移除角标', async () => assert.equal(await page.locator('.sdk-install-badge').count(), 0));
  await page.evaluate(async () => { await window.__cr139Sdk.beginJob('kimi', 'install'); for (const job of window.__cr139Sdk.jobs()) job.phase = 'cancelled'; });
  await page.waitForTimeout(1700);
  await check('取消安装移除角标', async () => assert.equal(await page.locator('.sdk-install-badge').count(), 0));
  await page.close();
  assert.deepEqual(results.errors, []);
} finally {
  for (const file of ['docs/UI/workbench-v4/cr085-sdk.js', 'docs/UI/workbench-v4/cr085-sdk.css', 'docs/UI/workbench-v4/cr138-settings.js', 'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md']) results.hashes[file] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(`${output}/ui-results.json`, JSON.stringify(results, null, 2));
  await browser.close(); server.close();
}
