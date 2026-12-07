const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { createServer } = require('node:http');
const { readFileSync, mkdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.CR133_PLAYWRIGHT_PATH || 'playwright');

(async () => {
  const out = resolve('docs/tmp/cr133-dispatch-check');
  const evidence = resolve('docs/Test/cr133/task-views');
  mkdirSync(evidence, { recursive: true });
  await build({ entryPoints: ['scripts/cr121-frontend-harness.tsx'], bundle: true, format: 'esm', outdir: out,
    alias: { '@': resolve('src') }, loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"development"' }, target: 'chrome120', logLevel: 'warning' });
  const scripts = { '/bundle.js': ['text/javascript', 'cr121-frontend-harness.js'], '/bundle.css': ['text/css', 'cr121-frontend-harness.css'] };
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (scripts[path]) { const [type, name] = scripts[path]; res.setHeader('Content-Type', type); res.end(readFileSync(resolve(out, name))); return; }
    if (path === '/ui/icon-sprite.svg') { res.setHeader('Content-Type', 'image/svg+xml'); res.end(readFileSync(resolve('public/ui/icon-sprite.svg'))); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><style>html,body,#root{margin:0;height:100%;min-height:0}#root{display:flex;flex-direction:column}</style><div id="root"></div><script type="module" src="/bundle.js"></script>');
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(Number(process.env.CR133_TEST_PORT || 48975), '127.0.0.1', done);
  });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CR133_CHROME_PATH || undefined, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      const params = new URLSearchParams(location.search);
      document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = params.get('theme') || 'light'; });
      const now = 1_796_115_600_000;
      const projectId = 'fixture-project';
      const runs = ['awaiting_review', 'unknown', 'failed', 'cancelled'].map((state, index) => ({
        id: `system-fixture-${index + 1}`, projectId, state, startedAt: now - 3000 * index, endedAt: now + 1000,
        errorCode: index === 2 ? 'ANALYSIS_MODEL_ERROR' : null, draftId: index === 0 ? 'draft-fixture' : null, resultRevision: index === 0 ? 3 : null, resultHash: 'proposal-fixture', snapshotId: 'snapshot-fixture',
      }));
      let internals;
      Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, get: () => internals, set(value) {
        const invoke = value.invoke;
        value.invoke = async (cmd, args = {}) => {
          if (cmd.startsWith('reverse_analysis_')) window.cr121Fixture.calls.push({ cmd, args });
          if (params.get('forward') === 'attempts') {
            const task = { id: 'task-forward', storyId: 'STORY-038', status: 'failed', projectId, batchId: 'batch-forward', revision: 2, fencingToken: 2, currentAttemptId: 'attempt-two' };
            if (cmd === 'execution_forward_task_list') return [task];
            if (cmd === 'execution_worker_status') return { task, worker: null, currentDelivery: { available: false } };
            if (cmd === 'execution_plan_task_status') return null;
            if (cmd === 'execution_worker_process') {
              assertScope(args);
              const attempts = [{ id: 'attempt-two', ordinal: 1, status: 'ended', startedAt: now }, { id: 'attempt-one', ordinal: 0, status: 'ended', startedAt: now - 1000 }];
              const prior = args.attemptId === 'attempt-one';
              return { attempts, attemptId: prior ? 'attempt-one' : 'attempt-two', messages: prior ? [] : [{ role: 'assistant', content: '第二次尝试的可见输出', createdAt: now }], archiveUnavailable: prior, limited: false };
            }
            function assertScope(args) { if (args.projectId !== projectId || args.taskId !== task.id) throw Error('隔离夹具：尝试作用域错误'); }
          }
          if (cmd === 'reverse_analysis_runs') {
            if (params.get('reverse') === 'empty') return [];
            if (params.get('reverse') === 'error') throw '隔离列表错误';
            return runs;
          }
          if (cmd === 'reverse_analysis_process') {
            const run = runs.find(item => item.id === args.runId);
            if (!run || args.projectId !== projectId || params.get('reverse') === 'process-error') throw '隔离详情错误';
            const many = run.resultRevision ? 30 : 0;
            return { run, events: Array.from({ length: many }, (_, n) => ({ sequence: n + 1, createdAt: now + n, type: n ? 'reading' : 'preflight', requestOrdinal: n ? 1 : 0, attempt: 1, readBytes: n * 64, errorCode: null })), attempts: many ? [{ requestOrdinal: 1, attempt: 1, phase: 'finished', remoteState: 'completed', startedAtMs: now, endedAtMs: now + 10 }] : [], reads: many ? [{ sequence: 1, relativePath: 'src/example.ts', sourceRead: true, startLine: 4, endLine: 20, returnedBytes: 512, sendState: 'response', truncated: false }] : [], plan: { target: { modelId: 'fixture', protocol: 'openai' }, budget: { maxRounds: 2, maxToolCalls: 8, maxOutputTokens: 500 }, scope: { paths: ['src/example.ts'], omissions: [{ path: 'tests/example.ts', reason: '非产品源码' }] } } };
          }
          if (cmd === 'reverse_analysis_status') return runs.find(item => item.id === args.runId);
          if (cmd === 'reverse_review_get') return { draftId: args.draftId, projectId, revision: args.revision ?? 3, proposalHash: 'proposal-fixture', proposal: { snapshotId: 'snapshot-fixture', manifestHash: 'manifest-fixture', nodes: [], claims: [], unknowns: [] }, coverage: { analyzedFileIds: [], omitted: [], partial: false }, selection: [], accepted: [], state: 'awaiting_review', createdAt: now };
          if (cmd === 'reverse_review_list' || cmd === 'read_requirements') return [];
          return invoke(cmd, args);
        };
        internals = value;
      } });
    });
    const url = `http://127.0.0.1:${server.address().port}/?view=workspace`;
    const select = name => page.getByRole('group', { name: '派发记录来源' }).getByRole('button', { name, exact: true }).click();
    const goto = async (query = '') => { await page.goto(`${url}&${query}`, { waitUntil: 'domcontentloaded' }); await page.getByRole('group', { name: '派发记录来源' }).waitFor(); };
    const snap = name => page.screenshot({ path: resolve(evidence, `${name}.png`) });
    for (const theme of ['light', 'dark']) {
      await goto(`theme=${theme}`);
      assert.deepEqual(await page.getByRole('navigation', { name: '任务二级菜单' }).getByRole('button').allTextContents(), ['派发', '编排']);
      assert.deepEqual(await page.getByRole('group', { name: '派发记录来源' }).getByRole('button').allTextContents(), ['正向开发', '源码逆向', '流程运行']);
      assert.equal(await page.evaluate(() => window.cr121Fixture.calls.filter(item => /^reverse_analysis|^orchestration_run/.test(item.cmd)).length), 0);
      await select('源码逆向');
      await page.getByText('预检', { exact: false }).first().waitFor();
      const events = page.getByLabel('事件与尝试');
      const sample = () => events.evaluate(el => ({ width: el.clientWidth, tall: el.scrollHeight > el.clientHeight, active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, ancestors: [el.parentElement, el.parentElement.parentElement].some(p => p.classList.contains('scrollbar-active')) }));
      await events.focus(); await events.hover();
      const idle = await sample();
      assert.equal(idle.active, false); assert.equal(idle.tall, true);
      await snap(`software-${theme}-scroll-idle`);
      await events.evaluate(el => { el.scrollTop = 48; });
      await page.waitForFunction(() => document.querySelector('.task-reverse-run-events').classList.contains('scrollbar-active'));
      const active = await sample();
      assert.equal(active.ancestors, false); assert.notEqual(idle.color, active.color); assert.equal(idle.width, active.width);
      await snap(`software-${theme}-scroll-active`);
      await page.waitForTimeout(350); await events.evaluate(el => { el.scrollTop += 45; });
      await page.waitForTimeout(420); assert.equal((await sample()).active, true);
      await page.waitForFunction(() => !document.querySelector('.task-reverse-run-events').classList.contains('scrollbar-active'));
      await snap(`software-${theme}-scroll-stopped`);
      await page.getByText('源码读取记录', { exact: true }).click();
      await page.getByText('src/example.ts · 第 4–20 行 · 读取 512 字节 · 已收到模型响应', { exact: true }).waitFor();
      await page.getByText('查看原计划', { exact: true }).click(); await page.getByText('排除 tests/example.ts · 非产品源码').waitFor();
    }
    for (const [id, title] of [['system-fixture-2', '结果未知'], ['system-fixture-3', '执行失败'], ['system-fixture-4', '已停止']]) {
      await page.getByRole('button', { name: new RegExp(id) }).click();
      await page.locator('.task-reverse-run-detail').getByText(title, { exact: false }).first().waitFor();
      await page.getByText('暂无事件记录').waitFor();
    }
    await select('流程运行');
    await page.getByRole('heading', { name: /fixture-run/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: /整体重跑|当前节点|取消运行/ }).count(), 0);
    await page.getByTestId('orchestration-runs').getByText('事件时间线', { exact: true }).click(); await page.getByText(/run_started/).waitFor();
    assert.equal(await page.getByText('测试进程输出', { exact: false }).count(), 0);
    await page.getByRole('button', { name: '查看原运行' }).click();
    await page.locator('[data-testid="orchestration-panel"]').getByRole('heading', { name: /fixture-run/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: '整体重跑' }).isVisible(), true);
    await page.getByRole('navigation', { name: '任务二级菜单' }).getByRole('button', { name: '派发' }).click();
    await page.getByRole('button', { name: '查看原运行' }).waitFor();
    await select('源码逆向');
    assert.equal(await page.getByRole('button', { name: /system-fixture-4/ }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: /system-fixture-1/ }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await snap('software-dark-narrow');
    await page.getByRole('button', { name: '查看关联候选' }).click();
    await page.getByRole('button', { name: '查看本次运行' }).waitFor();
    assert.ok(await page.evaluate(() => window.cr121Fixture.calls.some(({ cmd, args }) => cmd === 'reverse_analysis_status' && args.projectId === 'fixture-project' && args.runId === 'system-fixture-1')));
    await page.getByRole('button', { name: '查看本次运行' }).click();
    assert.equal(await page.getByRole('button', { name: /system-fixture-1/ }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => window.cr121Fixture.calls.filter(({ cmd }) => /reverse_analysis_start|orchestration_run_(now|cancel|retry)/.test(cmd)).length), 0);
    for (const [mode, label] of [['empty', '暂无运行'], ['error', '无法读取逆向运行记录。'], ['process-error', '无法读取此运行的执行过程。']]) {
      await goto(`reverse=${mode}`); await select('源码逆向'); await page.getByText(label, { exact: false }).first().waitFor();
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await goto('forward=attempts');
    await page.getByText('AI 执行过程', { exact: true }).click();
    await page.getByText('第二次尝试的可见输出').waitFor();
    await page.getByLabel('执行尝试').selectOption('attempt-one');
    await page.getByText('本次过程归档缺失或校验未通过。', { exact: false }).waitFor();
    assert.equal(await page.getByText('第二次尝试的可见输出').count(), 0);
    await page.getByLabel('执行尝试').selectOption('attempt-two');
    await page.getByText('第二次尝试的可见输出').waitFor();
    await page.getByRole('navigation', { name: '任务二级菜单' }).getByRole('button', { name: '编排' }).click();
    const entries = page.getByRole('group', { name: '任务编排入口' });
    assert.deepEqual(await entries.getByRole('button').allTextContents(), ['从需求编排', '逆向编排']);
    await entries.getByRole('button', { name: '逆向编排' }).click();
    await page.getByRole('heading', { name: '源码逆向' }).waitFor();
    for (const [theme, width, height] of [['light', 1280, 720], ['dark', 1280, 720], ['dark', 390, 844]]) {
      const design = await browser.newPage({ viewport: { width, height } });
      await design.goto(`${pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href}?design=task-workflow-cr133`);
      if (theme === 'dark') await design.getByRole('button', { name: '切换主题' }).click();
      await design.getByRole('button', { name: '逆向编排', exact: true }).click();
      await design.getByRole('button', { name: '核对目标并预览计划' }).click();
      await design.getByRole('checkbox').check();
      await design.getByRole('button', { name: '启动逆向' }).click();
      await design.getByRole('heading', { name: 'AI 执行过程' }).waitFor();
      if (width === 390) {
        await design.screenshot({ path: resolve(evidence, 'design-dark-narrow.png') });
      } else {
        const events = design.locator('.viewport:visible');
        const snapDesign = state => design.screenshot({ path: resolve(evidence, `design-${theme}-scroll-${state}.png`) });
        const color = () => events.evaluate(el => getComputedStyle(el).scrollbarColor);
        await events.focus(); await events.hover();
        assert.equal(await events.evaluate(el => el.classList.contains('scrollbar-active')), false);
        const idleColor = await color();
        await snapDesign('idle');
        await events.evaluate(el => { el.scrollTop = 20; });
        await design.waitForFunction(() => document.querySelector('.viewport').classList.contains('scrollbar-active'));
        assert.notEqual(await color(), idleColor);
        assert.match(await color(), theme === 'dark' ? /125, 135, 148/ : /164, 171, 181/);
        await snapDesign('active');
        await design.waitForFunction(() => !document.querySelector('.viewport').classList.contains('scrollbar-active'));
        assert.equal(await color(), idleColor);
        await snapDesign('stopped');
      }
      await design.close();
    }
    assert.deepEqual(errors, []);
    console.log('CR133 派发工作区隔离浏览器检查通过');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
