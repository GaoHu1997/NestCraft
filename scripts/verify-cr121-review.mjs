import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const out = resolve('docs/Test/cr121/review-component'), bundle = resolve('docs/tmp/cr121/review-bundle');
mkdirSync(out, { recursive: true });
const checks = [], errors = [], measurements = [], requests = [], pairs = [];
let completed = false, failure = null;
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
.fixture-shell{height:calc(100dvh - 46px);margin-top:46px;margin-left:168px;display:flex;min-width:0;overflow:auto}
.fixture-inspector{width:320px;margin-left:auto;overflow:auto;flex:none;padding:12px 14px;background:var(--surface);border-left:1px solid var(--line)}
.fixture-inspector>h3{font-size:13px;margin:0 0 2px;line-height:1.5}.fixture-inspector>p{font-size:11.5px;color:var(--muted);margin-bottom:12px;line-height:1.5}
@media(max-width:760px){.fixture-shell{height:100dvh;margin:0;overflow:auto}.fixture-inspector{width:92vw}.fixture-shell>.orch-review{flex:1}}
</style><link rel="stylesheet" href="/cr121-review-harness.css"></head><body><div id="root"></div><script type="module" src="/cr121-review-harness.js"></script></body></html>`;
await build({ entryPoints: ['scripts/cr121-review-harness.tsx'], bundle: true, platform: 'browser', format: 'esm', outdir: bundle, jsx: 'automatic', logLevel: 'error' });
const server = createServer((req, res) => {
  requests.push(req.url);
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/cr121-review-harness.js' || path === '/cr121-review-harness.css') {
    res.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript');
    return res.end(readFileSync(resolve(bundle, path.slice(1))));
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/__cr121-review`;
console.log(`评审隔离验证入口已启动：${base}`);
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--no-proxy-server'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  const open = async query => { await page.goto(`${base}?${query}`, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('[data-testid]'); };
  const screen = async name => {
    await page.screenshot({ path: resolve(out, `${name}.png`) });
    if (page.viewportSize().width === 1440) {
      const isDesign = name.startsWith('design-');
      const selector = isDesign ? (name.includes('config') ? '.inspector' : '.review') : (name.includes('config') ? '.fixture-inspector' : '.orch-review');
      const box = await page.locator(selector).boundingBox();
      if (box) {
        await page.screenshot({ path: resolve(out, `module-${name}.png`), clip: box });
        pairs.push({ screenshot: `module-${name}.png`, selector, box });
      }
    }
  };
  for (const theme of ['light', 'dark']) {
    for (const [name, query] of [['config', 'view=config'], ['review', ''], ['human', 'state=human'], ['budget', 'state=budget'], ['absent', 'state=absent'], ['gathering', 'state=gathering']]) {
      await open(`${query}&theme=${theme}`); await screen(`${name}-${theme}`); checks.push(`${name}-${theme}`);
      if (name === 'budget' || name === 'absent') {
        const result = page.locator('.orch-review-result');
        assert.equal(await result.evaluate(el => el.open), false);
        assert.equal(await page.locator('.orch-review-verdict').count(), 0);
        await result.locator('summary').click();
        assert.equal(await result.locator('.orch-review-vote').count(), 3);
        if (name === 'absent') assert.match(await page.locator('.orch-review-thread').innerText(), /缺席/);
        await screen(`${name}-expanded-${theme}`);
        checks.push(`structured-${name}-${theme}`);
      }
    }
    await open(`theme=${theme}`);
    const thread = page.locator('.orch-review-thread'), parent = page.locator('.orch-review');
    await thread.hover(); await page.waitForTimeout(750);
    const shape = await thread.boundingBox();
    assert.equal(await thread.evaluate(el => el.classList.contains('scrollbar-active')), false);
    await screen(`scroll-${theme}-idle`);
    await page.mouse.wheel(0, 15); await page.waitForTimeout(70);
    assert.ok(await thread.evaluate(el => el.classList.contains('scrollbar-active')));
    assert.equal(await parent.evaluate(el => el.classList.contains('scrollbar-active')), false);
    await screen(`scroll-${theme}-active`);
    for (let index = 0; index < 3; index++) { await page.waitForTimeout(250); await page.mouse.wheel(0, 15); }
    await page.waitForTimeout(80);
    assert.ok(await thread.evaluate(el => el.classList.contains('scrollbar-active')));
    await screen(`scroll-${theme}-continuous`);
    await page.waitForTimeout(760);
    assert.equal(await thread.evaluate(el => el.classList.contains('scrollbar-active')), false);
    assert.deepEqual(await thread.boundingBox(), shape);
    await screen(`scroll-${theme}-stopped`);
    measurements.push({ theme, box: shape, scrollTop: await thread.evaluate(el => el.scrollTop), nestedParentAwake: await parent.evaluate(el => el.classList.contains('scrollbar-active')) });
    checks.push(`scroll-nested-continuous-${theme}`);
  }
  await open('view=config');
  await page.getByRole('button', { name: '＋ 添加成员' }).click();
  assert.equal(await page.locator('.orch-review-member').count(), 3);
  await page.getByRole('button', { name: '移除成员 3' }).click();
  await page.getByRole('button', { name: '移除成员 2' }).click();
  await page.getByRole('alert').filter({ hasText: '至少需要两位' }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewHarness.config.members.length), 1);
  checks.push('members-add-remove-minimum');
  await open('view=config');
  await page.getByLabel('结论规则', { exact: true }).selectOption('chair');
  await page.getByLabel('主席成员', { exact: true }).selectOption('b');
  await page.getByLabel('讨论轮数', { exact: true }).selectOption('3');
  await page.getByLabel('预算上限（tokens）', { exact: true }).fill('900');
  await page.getByLabel('费用上限', { exact: true }).fill('0.25');
  assert.match(await page.locator('.orch-review-note').innerText(), /8 次/);
  assert.equal(await page.evaluate(() => window.__reviewHarness.config.chairId), 'b');
  checks.push('rules-chair-rounds-budget');
  await open('view=config&clis=missing&models=empty');
  assert.match(await page.locator('.orch-review-config').innerText(), /未安装或未启用/);
  assert.match(await page.locator('.orch-review-config').innerText(), /请在设置/);
  checks.push('missing-cli-model-reason');
  await open('view=config&reviewClis=claude');
  assert.match(await page.locator('.orch-review-config').innerText(), /评审工具隔离尚未接入/);
  assert.equal(await page.getByLabel('成员 2 CLI', { exact: true }).locator('option[value="codex"]').isDisabled(), true);
  assert.doesNotMatch(await page.locator('.orch-review-config').innerText(), /CLI 未安装或未启用，请到/);
  checks.push('capability-reason-is-distinct-from-installation');
  await open('view=config&disabled=true');
  assert.equal(await page.getByLabel('成员 1 角色提示词', { exact: true }).isDisabled(), true);
  checks.push('readonly-config');
  await open('state=human');
  await page.getByRole('button', { name: '通过', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '请填写决策理由' }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewHarness.calls), 0);
  const reason = page.getByLabel('决策理由', { exact: true });
  await reason.fill('合成理由与草稿\n'.repeat(80));
  await reason.evaluate(el => { el.focus(); el.setSelectionRange(2, 6); });
  const saved = await reason.evaluate(el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd, width: el.clientWidth }));
  await reason.hover(); await page.mouse.wheel(0, 120); await page.waitForTimeout(80);
  await screen('textarea-active');
  await page.waitForTimeout(760);
  assert.deepEqual(await reason.evaluate(el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd, width: el.clientWidth })), saved);
  await screen('textarea-stopped');
  await page.getByRole('button', { name: '不通过', exact: true }).click();
  await page.locator('.orch-review-decision').waitFor();
  assert.equal(await page.evaluate(() => window.__reviewHarness.calls), 1);
  assert.equal(await page.evaluate(() => window.__reviewHarness.review.conclusion.votes.length), 3);
  checks.push('human-required-reason-input-scroll-and-record');
  await open('state=human&decision=error');
  await page.getByLabel('决策理由', { exact: true }).fill('重试应保留');
  await page.getByRole('button', { name: '通过', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
  assert.equal(await page.getByLabel('决策理由', { exact: true }).inputValue(), '重试应保留');
  checks.push('human-save-failure-preserves-draft');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const query of ['view=config', 'state=human', 'state=scroll']) {
    await open(query); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true);
    await screen(`mobile-${query.split('=')[1]}`);
  }
  checks.push('mobile-no-horizontal-overflow');
  await page.setViewportSize({ width: 1440, height: 900 });
  const design = pathToFileURL(resolve('docs/UI/orchestration-cr121/index.html')).href;
  for (const theme of ['light', 'dark']) {
    for (const [name, query] of [['review', 'view=review'], ['config', 'node=reviewB'], ['human', 'view=review&state=human'], ['budget', 'view=review&state=budget'], ['absent', 'view=review&state=absent']]) {
      await page.goto(`${design}?${query}&theme=${theme}`); await screen(`design-${name}-${theme}`);
      if (name === 'budget' || name === 'absent') {
        await page.locator('.review-result summary').click();
        await screen(`design-${name}-expanded-${theme}`);
      }
    }
    await page.goto(`${design}?view=review&theme=${theme}`);
    const thread = page.locator('.review .thread'), parent = page.locator('.review');
    await thread.hover(); await page.waitForTimeout(750);
    const shape = await thread.boundingBox();
    assert.equal(await thread.evaluate(el => el.classList.contains('scrollbar-active')), false);
    await screen(`design-scroll-${theme}-idle`);
    await page.mouse.wheel(0, 15); await page.waitForTimeout(70);
    assert.ok(await thread.evaluate(el => el.classList.contains('scrollbar-active')));
    assert.equal(await parent.evaluate(el => el.classList.contains('scrollbar-active')), false);
    await screen(`design-scroll-${theme}-active`);
    for (let index = 0; index < 3; index++) { await page.waitForTimeout(250); await page.mouse.wheel(0, 15); }
    await page.waitForTimeout(80);
    assert.ok(await thread.evaluate(el => el.classList.contains('scrollbar-active')));
    await screen(`design-scroll-${theme}-continuous`);
    await page.waitForTimeout(760);
    assert.equal(await thread.evaluate(el => el.classList.contains('scrollbar-active')), false);
    assert.deepEqual(await thread.boundingBox(), shape);
    await screen(`design-scroll-${theme}-stopped`);
    measurements.push({ theme, source: 'design', box: shape, scrollTop: await thread.evaluate(el => el.scrollTop), nestedParentAwake: await parent.evaluate(el => el.classList.contains('scrollbar-active')) });
    checks.push(`design-scroll-nested-continuous-${theme}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, query] of [['config', 'node=reviewB'], ['human', 'view=review&state=human'], ['scroll', 'view=review&state=scroll']]) {
    await page.goto(`${design}?${query}`); await screen(`design-mobile-${name}`);
  }
  assert.deepEqual(errors, []);
  completed = true;
} catch (error) {
  failure = String(error); throw error;
} finally {
  await browser.close(); await new Promise(resolve => server.close(resolve));
  const paths = ['src/modules/orchestration/ReviewInspector.tsx', 'src/modules/orchestration/ReviewView.tsx', 'src/modules/orchestration/review-types.ts', 'src/modules/orchestration/review.css', 'docs/UI/orchestration-cr121/orchestration.js', 'docs/UI/orchestration-cr121/orchestration.css'];
  const hashes = Object.fromEntries(paths.map(path => [path, createHash('sha256').update(readFileSync(resolve(path))).digest('hex')]));
  writeFileSync(resolve(out, 'results.json'), JSON.stringify({ status: completed ? 'passed' : 'failed', failure, executedAt: new Date().toISOString(), checks, errors, measurements, pairs, hashes, requests, source: 'actual React review components, synthetic isolated props; no IPC or provider execution', screenshotsRequireVisualReview: true }, null, 2));
}
console.log(`${checks.length} 项评审组件检查通过，${errors.length} 页面错误；截图另行目视核查。`);
