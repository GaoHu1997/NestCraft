import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const root = process.cwd();
const out = path.resolve('docs/Test/cr141-f017');
const bundle = path.resolve('docs/tmp/cr141-f017-component');
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(bundle, { recursive: true });
await build({ entryPoints: ['scripts/cr141-f017-harness.tsx'], bundle: true, outfile: path.join(bundle, 'harness.js'),
  format: 'esm', target: 'es2022', jsx: 'automatic', alias: { '@': path.resolve('src') },
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' });
fs.writeFileSync(path.join(bundle, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="harness.css"><div id="root"></div><script type="module" src="harness.js"></script></html>');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  try {
    const file = path.resolve(root, '.' + decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(root + path.sep)) throw Error('scope');
    res.setHeader('Content-Type', mime[path.extname(file)] ?? 'text/plain');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'] });
const results = [], errors = [];
let failure = null;
try {
  for (const [width, height, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/docs/tmp/cr141-f017-component/index.html?theme=${theme}`);
    await page.getByRole('button', { name: '模型选择', exact: true }).click();
    await page.locator('#outside').click();
    const outsideState = { popupCount: await page.getByRole('dialog', { name: '合成模型浮层' }).count(),
      closedModalCount: await page.locator('dialog:not([open])[aria-modal="true"]').count(),
      outsideText: await page.locator('#outside').innerText() };
    fs.writeFileSync(path.join(out, `${width}-${theme}-outside.json`), JSON.stringify(outsideState, null, 2));
    await page.screenshot({ path: path.join(out, `${width}-${theme}-outside.png`) });
    assert.equal(outsideState.popupCount, 0, '关闭的审批节点不得阻挡模型外点');
    assert.equal(await page.locator('#outside').innerText(), '外部动作 1');
    assert.equal(await page.locator('dialog[aria-modal="true"]').count(), 0, '关闭节点无活动模态语义');
    await page.locator('#open-approval').click();
    await page.locator('dialog[open]').waitFor();
    assert.equal(await page.locator('dialog[open][aria-modal="true"]').count(), 1);
    const list = page.getByLabel('待审批操作列表');
    const metrics = await list.evaluate(element => ({ width: element.clientWidth, scrollHeight: element.scrollHeight, height: element.clientHeight, active: element.classList.contains('scrollbar-active') }));
    assert(metrics.scrollHeight > metrics.height);
    assert.equal(metrics.active, false);
    await list.hover();
    await list.focus();
    assert.equal(await list.evaluate(element => element.classList.contains('scrollbar-active')), false, '静止悬停与聚焦不唤醒滚动条');
    await page.screenshot({ path: path.join(out, `${width}-${theme}-initial.png`) });
    await page.mouse.wheel(0, 220);
    await page.waitForTimeout(150);
    assert(await list.evaluate(element => element.classList.contains('scrollbar-active')));
    assert(await list.evaluate(element => element.scrollTop > 0), '真实滚轮必须改变审批列表位置');
    assert.equal(await page.locator('dialog[open]').evaluate(element => element.classList.contains('scrollbar-active')), false, '子列表滚动不唤醒未滚动的父弹窗');
    await page.screenshot({ path: path.join(out, `${width}-${theme}-scrolling.png`) });
    await page.waitForTimeout(250);
    await page.mouse.wheel(0, 80);
    await page.waitForTimeout(250);
    await page.mouse.wheel(0, 80);
    await page.waitForTimeout(400);
    assert(await list.evaluate(element => element.classList.contains('scrollbar-active')));
    await page.screenshot({ path: path.join(out, `${width}-${theme}-continuous.png`) });
    await page.waitForTimeout(400);
    assert.equal(await list.evaluate(element => element.classList.contains('scrollbar-active')), false);
    assert.equal(await list.evaluate(element => element.clientWidth), metrics.width);
    await page.screenshot({ path: path.join(out, `${width}-${theme}-stopped.png`) });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await page.getByLabel('审批回执数').innerText(), '0', '关闭不能隐式决定审批');
    await page.locator('#model-trigger').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name: '合成模型浮层' }).count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'model-trigger');
    const draft = page.getByLabel('原草稿');
    await draft.focus();
    await draft.evaluate(element => element.setSelectionRange(1, 4));
    const before = await draft.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd }));
    await page.locator('#open-approval').click();
    await page.locator('dialog[open]').waitFor();
    await page.locator('dialog[open] [data-decision="reject"]').first().click();
    assert.equal(await page.getByLabel('审批回执数').innerText(), '1');
    await page.keyboard.press('Escape');
    assert.deepEqual(await draft.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd })), before);
    await page.locator('#model-trigger').click();
    await page.locator('#outside').click();
    assert.equal(await page.getByRole('dialog', { name: '合成模型浮层' }).count(), 0, '保留终态回执后外点仍关闭');
    assert.equal(await page.getByLabel('审批回执数').innerText(), '1');
    await page.locator('#open-approval').click();
    await page.locator('dialog[open]').waitFor();
    const receiptCard = page.locator('[data-approval="approval-demo-0"]');
    await receiptCard.scrollIntoViewIfNeeded();
    assert.equal(await receiptCard.locator('[data-decision]').count(), 0, '终态回执不能再次决定或执行');
    assert.match(await receiptCard.innerText(), /已拒绝/);
    await page.screenshot({ path: path.join(out, `${width}-${theme}-receipt.png`) });
    await page.locator('dialog[open] [data-decision="approve"]').first().click();
    assert.equal(await page.getByLabel('审批回执数').innerText(), '2');
    const successCard = page.locator('[data-approval="approval-demo-1"]');
    assert.match(await successCard.innerText(), /执行成功/);
    assert.equal(await successCard.locator('[data-decision]').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('#open-approval').click();
    await page.locator('dialog[open]').waitFor();
    assert.equal(await page.getByLabel('审批回执数').innerText(), '2', '关闭重开保留决定且不产生额外回执');
    await page.screenshot({ path: path.join(out, `${width}-${theme}-receipts-reopened.png`) });
    results.push({ width, height, theme, metrics, draft: before, checks: ['closed-modal-outside', 'outside-action', 'true-modal', 'scroll-initial-hover-focus-active-continuous-idle', 'scroll-nested-isolation', 'width-stable', 'escape-priority', 'close-no-decision', 'reopen-receipt', 'terminal-no-replay', 'draft-selection'] });
    await page.close();
  }
  assert.deepEqual(errors, []);
} catch (error) {
  failure = { message: error.message, stack: error.stack };
  throw error;
} finally {
  await browser.close();
  server.close();
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, errors, failure,
    sources: Object.fromEntries(['src/modules/servers/OperationApproval.tsx', 'src/modules/chat/overlay.tsx', 'src/components/scrollbar.ts', 'docs/UI/文档/UI-CR049-滚动条按需显示.md'].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')])) }, null, 2));
}
console.log(`CR141 F017: ${results.length} themes/viewports, ${errors.length} page errors`);
