import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const root = process.cwd();
const sha = file => createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');
const parentBaseline = JSON.parse(fs.readFileSync(path.join(root,'docs/Test/cr143-design/baseline.json'),'utf8'));
const designBaseline = JSON.parse(fs.readFileSync(path.join(root,'docs/Test/cr143-design-v1_1-baseline.json'),'utf8'));
const designResources = [...designBaseline.resources,...parentBaseline.inheritedResources];
designResources.forEach(resource => assert.equal(sha(resource.file),resource.sha256,resource.file));
const sourcePaths = ['NodeConfigDrawer.tsx','NodeInspector.tsx','ReviewInspector.tsx','CronEditor.tsx','cron-form.ts','requirement-source.tsx','templates.ts','flow-edit.ts','cr143.css','cr143-node.css'].map(file => `src/modules/orchestration/${file}`);
const sourceHashes = Object.fromEntries(sourcePaths.map(file => [file,sha(file)]));
const output = path.resolve('docs/Test/cr143-node-component');
const bundle = path.resolve('docs/tmp/cr143-node-component');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(bundle, { recursive: true });
await build({ entryPoints: ['scripts/cr143-node-harness.tsx'], bundle: true, outfile: path.join(bundle, 'harness.js'),
  format: 'esm', target: 'es2021', jsx: 'automatic', alias: { '@': path.resolve('src') },
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' });
fs.writeFileSync(path.join(bundle, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="harness.css"><div id="root"></div><script type="module" src="harness.js"></script></html>');
const server = http.createServer((request, response) => {
  try {
    const url = decodeURIComponent(request.url.split('?')[0]);
    const file = path.resolve(root, url.startsWith('/ui/') ? 'public/'+url.slice(1) : '.'+url);
    if (!file.startsWith(root + path.sep)) throw new Error('scope');
    response.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' })[path.extname(file)] ?? 'application/octet-stream');
    response.end(fs.readFileSync(file));
  } catch { response.writeHead(404); response.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [], pageErrors = [];
const check = (name, test) => { test(); checks.push(name); };
const origin = `http://127.0.0.1:${server.address().port}`;
const capture = (page, name) => page.screenshot({ path: path.join(output, `${name}.png`), timeout: 30000 });
const scrollbarActive = locator => locator.evaluate(element => element.classList.contains('scrollbar-active'));
async function scrollSequence(page, body, prefix) {
  await body.evaluate(element => { element.scrollTop = 0; });
  await page.waitForTimeout(850);
  const box = await body.boundingBox();
  await page.mouse.move(box.x + 9, box.y + 90);
  const width = await body.evaluate(element => element.clientWidth);
  assert.equal(await scrollbarActive(body), false);
  await capture(page, `${prefix}-scroll-idle`);
  await page.mouse.wheel(0, 160); await page.waitForTimeout(150);
  assert(await body.evaluate(element => element.scrollTop > 0 && element.classList.contains('scrollbar-active')));
  await capture(page, `${prefix}-scroll-active`);
  await page.waitForTimeout(200); await page.mouse.wheel(0, 70); await page.waitForTimeout(350);
  assert(await scrollbarActive(body));
  await capture(page, `${prefix}-scroll-continuous`);
  await page.waitForTimeout(450);
  assert.equal(await scrollbarActive(body), false);
  assert.equal(await body.evaluate(element => element.clientWidth), width);
  await capture(page, `${prefix}-scroll-stopped`);
}
async function inputSequence(page, body, field, prefix) {
  await field.fill(Array.from({ length: 90 }, (_, index) => `合成输入第 ${index + 1} 行`).join('\n'));
  await field.focus();
  await field.evaluate(element => { element.setSelectionRange(2, 7); element.scrollTop = 0; });
  await page.waitForTimeout(850);
  const before = await field.inputValue();
  await field.hover(); await page.mouse.wheel(0, 100); await page.waitForTimeout(150);
  assert(await field.evaluate(element => element.scrollTop > 0 && element.classList.contains('scrollbar-active')));
  assert.equal(await scrollbarActive(body), false);
  await capture(page, `${prefix}-input-active`);
  await page.waitForTimeout(850);
  const inputState = await field.evaluate(element => ({ focused: document.activeElement === element, start: element.selectionStart, end: element.selectionEnd, active: element.classList.contains('scrollbar-active'), value: element.value }));
  assert.deepEqual(inputState, { focused: true, start: 2, end: 7, active: false, value: before });
  await capture(page, `${prefix}-input-stopped`);
}
let failure = null;
try {
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) for (const theme of ['light', 'dark']) {
    const prefix = `${width}-${theme}`;
    const design = await browser.newPage({ viewport: { width, height } });
    await design.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`);
    const task = await design.evaluate(() => window.CR143.getState().tasks[0]);
    await design.locator('[data-node="work"]').click();
    await design.locator('.drawer').screenshot({ path: path.join(output, `${prefix}-design-exec.png`) });
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(`${origin}/docs/tmp/cr143-node-component/index.html?theme=${theme}`);
    await page.waitForFunction(() => !!window.CR143Node);
    await page.evaluate(value => window.CR143Node.loadDesignTask(value), task);
    await page.locator('#open-work').click();
    const drawer = page.locator('.orch-cr143-node');
    await drawer.screenshot({ path: path.join(output, `${prefix}-software-exec.png`) });
    const drawerBox = await drawer.boundingBox();
    check(`${prefix} 440px/窄屏可达`, () => assert.equal(Math.round(drawerBox.width), Math.min(440, width)));
    const saveButtons = await page.getByRole('button', { name: '保存节点', exact: true }).count();
    check(`${prefix} 无保存节点按钮`, () => assert.equal(saveButtons, 0));
    const originalPrompt = await page.locator('#orch-prompt').inputValue();
    check(`${prefix} 模板真实进入输入框`, () => assert.equal(originalPrompt, task.nodes.find(node => node.id === 'work').prompt));
    await page.locator('#orch-prompt').fill(originalPrompt + '\n合成修改：保留即时草稿');
    const changed = await page.evaluate(() => window.CR143Node.state());
    check(`${prefix} 输入即时提交`, () => assert(changed.definition.nodes.find(node => node.id === 'work').config.prompt.endsWith('合成修改：保留即时草稿')));
    await page.keyboard.press('Escape');
    await page.locator('#open-work').click();
    const reopenedPrompt = await page.locator('#orch-prompt').inputValue();
    check(`${prefix} Escape保稿`, () => assert(reopenedPrompt.includes('合成修改')));
    await page.locator('#orch-cli').selectOption('claude');
    const afterCli = await page.evaluate(() => window.CR143Node.state());
    check(`${prefix} CLI切换不代选模型`, () => assert.equal(afterCli.definition.nodes.find(node => node.id === 'work').config.model, task.nodes.find(node => node.id === 'work').model));
    assert(await page.getByText('请选择适用的已配置模型，原选择已保留。').isVisible());
    await page.locator('#orch-model').selectOption(JSON.stringify(['anthropic', 'Claude Sonnet 4.5']));
    await page.locator('#orch-effort').selectOption('high');
    await page.locator('#orch-cli').selectOption('codex');
    const afterSecondCli = await page.evaluate(() => window.CR143Node.state());
    check(`${prefix} 等级保留且错误可见`, () => assert.equal(afterSecondCli.definition.nodes.find(node => node.id === 'work').config.effort, 'high'));
    await page.locator('#orch-model').selectOption(JSON.stringify(['openai', 'GPT-5.2 Codex']));
    await page.locator('#orch-prompt').fill('');
    await page.keyboard.press('Escape');
    await page.locator('#open-work').click();
    const incompletePrompt = await page.locator('#orch-prompt').inputValue();
    check(`${prefix} 不完整草稿不丢`, () => assert.equal(incompletePrompt, ''));
    await page.locator('#orch-prompt').fill(originalPrompt);
    const body = drawer.locator('.orch-drawer-body');
    await page.locator('#orch-effort').selectOption('');
    await scrollSequence(page, body, `${prefix}-software`);
    await scrollSequence(design, design.locator('.drawer-body'), `${prefix}-design`);
    checks.push(`${prefix} 滚动显隐/连续/宽度保持`);
    await inputSequence(page, body, page.locator('#orch-prompt'), `${prefix}-software`);
    await inputSequence(design, design.locator('.drawer-body'), design.getByLabel('提示词', { exact: true }), `${prefix}-design`);
    checks.push(`${prefix} 编辑选区/焦点/嵌套隔离`);
    await design.keyboard.press('Escape');
    await design.locator('[data-node="review"]').click();
    await design.getByText('参与评审的 CLI（2）', { exact: true }).click();
    await design.locator('.drawer').screenshot({ path: path.join(output, `${prefix}-design-review.png`) });
    await page.keyboard.press('Escape');
    await page.locator('#open-review').click();
    await page.getByText('参与评审的 CLI（2）', { exact: true }).click();
    await drawer.screenshot({ path: path.join(output, `${prefix}-software-review.png`) });
    assert(await page.getByLabel('成员 2 思考等级', { exact: true }).isVisible());
    await page.getByLabel('成员 2 思考等级', { exact: true }).selectOption('high');
    await page.getByLabel('成员 2 角色提示词', { exact: true }).fill('合成角色提示词可修改');
    const reviewState = await page.evaluate(() => window.CR143Node.state());
    check(`${prefix} 每成员模型/等级/提示词`, () => assert.equal(reviewState.definition.nodes.find(node => node.id === 'review').config.members[1].role, '合成角色提示词可修改'));
    await design.keyboard.press('Escape');
    await design.locator('[data-node="decision"]').click();
    await design.locator('.drawer').screenshot({ path: path.join(output, `${prefix}-design-decision.png`) });
    await page.keyboard.press('Escape');
    await page.locator('#open-decision').click();
    await drawer.screenshot({ path: path.join(output, `${prefix}-software-decision.png`) });
    await page.locator('#orch-return-to').selectOption('prepare');
    await page.locator('#orch-max-returns').fill('5');
    const decision = await page.evaluate(() => window.CR143Node.state());
    check(`${prefix} 显式返工路径与次数`, () => { assert.equal(decision.definition.edges.find(edge => edge.kind === 'return').to, 'prepare'); assert.equal(decision.definition.nodes.find(node => node.id === 'decision').config.maxReturns, 5); });
    fs.writeFileSync(path.join(output, `${prefix}-state.json`), JSON.stringify(decision, null, 2));
    await page.close(); await design.close();
  }
  check('0页面异常', () => assert.deepEqual(pageErrors, []));
  assert.deepEqual(Object.fromEntries(sourcePaths.map(file => [file,sha(file)])),sourceHashes,'源在执行期变化，需重验');
} catch (error) { failure = error; }
finally {
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ status: failure ? 'failed' : 'passed', designVersion:designBaseline.version,parentVersion:parentBaseline.version,designResources,sourceHashes,object: '正式节点组件＋隔离合成IPC；不代表完整桌面或真实CLI通过', checks, pageErrors, failure: failure?.stack ?? null, executedAt: new Date().toISOString() }, null, 2));
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
if (failure) throw failure;
console.log(JSON.stringify({ passed: checks.length, pageErrors: pageErrors.length, output }));
