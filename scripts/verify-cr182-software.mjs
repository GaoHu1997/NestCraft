import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, open } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SPACE = 'CR182-FEAT010-software';
export const BUILD = resolve(ROOT, 'docs/tmp/cr182-software-build');
export const EVIDENCE = resolve(ROOT, 'docs/Test/cr182-software-evidence');
const RESULT = resolve(ROOT, 'docs/Test/cr182-software-results.json');
const READY = resolve(BUILD, 'service.json');
const sources = ['scripts/cr182-software-harness.tsx', 'src/modules/chat/Composer.tsx', 'src/modules/chat/ComposerHat.tsx', 'src/modules/chat/WorkspaceChangesBar.tsx', 'src/modules/chat/StatsBar.tsx', 'src/modules/chat/overlay.tsx', 'src/modules/chat/reading-column.tsx', 'src/modules/chat/composer-hat.css', 'src/modules/chat/workspace-changes.css', 'src/modules/chat/stats-bar.css', 'src/modules/chat/chat-reading-column.css', 'src/modules/chat/chat.css', 'src/modules/chat/chat-narrow.css', 'src/components/scrollbar.ts', 'src/theme/base.css', 'src/theme/tokens.css'];
const designSources = ['docs/UI/chat-composer-cr182/index.html', 'docs/UI/chat-composer-cr182/style.css', 'docs/UI/chat-composer-cr182/app.js'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashes = async names => Object.fromEntries(await Promise.all(names.map(async name => [name, sha(await readFile(resolve(ROOT, name)))])));
export async function prepare() {
  await mkdir(BUILD, { recursive: true });
  await mkdir(EVIDENCE, { recursive: true });
  await build({ absWorkingDir: ROOT, entryPoints: ['scripts/cr182-software-harness.tsx'], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', outdir: BUILD, entryNames: 'fixture', alias: { '@': resolve(ROOT, 'src') }, logLevel: 'warning' });
  await writeFile(resolve(BUILD, 'fixture.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CR182 real React isolated software</title><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
  const manifest = { preparedAt: new Date().toISOString(), projectId: 'a387421a-3117-4522-bc4c-9c2c059fdb4c', featureId: 'FEAT-010', story: 'STORY-124', cr: 'CR-182', sourceHashes: await hashes(sources), designHashes: await hashes(designSources), scrollNormHash: sha(await readFile(resolve(ROOT, 'docs/UI/文档/UI-CR049-滚动条按需显示.md'))), testsExecuted: false };
  await writeFile(resolve(BUILD, 'manifest.json'), JSON.stringify(manifest, null, 2));
  let running;
  try { const record = JSON.parse(await readFile(READY, 'utf8')); const response = await fetch(record.base + '/cr182-health'); if (response.ok) running = record; } catch {}
  if (!running) {
    const log = await open(resolve(BUILD, 'service.log'), 'a');
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { cwd: ROOT, detached: true, stdio: ['ignore', log.fd, log.fd] });
    child.unref(); await log.close();
    for (let index = 0; index < 50; index++) {
      try { const record = JSON.parse(await readFile(READY, 'utf8')); if ((await fetch(record.base + '/cr182-health')).ok) { running = record; break; } } catch {}
      await new Promise(done => setTimeout(done, 100));
    }
    if (!running) throw new Error('本地隔离服务未就绪；检查 service.log，不开始软件验证');
  }
  console.log(JSON.stringify({ prepared: true, testsExecuted: false, base: running.base, pid: running.pid, manifest: resolve(BUILD, 'manifest.json') }, null, 2));
}
async function serve() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      if (pathname === '/cr182-health') { response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"cr":"CR-182","synthetic":true}'); return; }
      let file;
      if (['/fixture.html', '/fixture.js', '/fixture.css'].includes(pathname)) file = resolve(BUILD, pathname.slice(1));
      else if (pathname.startsWith('/docs/UI/')) { file = resolve(ROOT, '.' + pathname); if (!file.startsWith(resolve(ROOT, 'docs/UI') + sep)) throw new Error('path'); }
      else if (/^\/(brand|ui|fonts)\//.test(pathname)) { file = resolve(ROOT, 'public', '.' + pathname); if (!file.startsWith(resolve(ROOT, 'public') + sep)) throw new Error('path'); }
      else throw new Error('not allowed');
      const bytes = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'" }).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  await writeFile(READY, JSON.stringify({ base: `http://127.0.0.1:${server.address().port}`, pid: process.pid }));
}

const defaultLimits = ['真实 Tauri/WebView2、原生滚动条/系统输入、IME 和真实宿主运行未执行', 'Git/Diff/三方合并均注入合成 IPC；未读用户会话/凭据，未真实写盘或外呼', '截图仅供主代理逐对视觉审阅；DOM 与颜色检查不代表全量视觉验收', '软件夹具使用真实 Composer/ComposerHat/WorkspaceChangesBar/StatsBar/ReadingColumnHandles/useReadingColumn；不是完整 ChatPanel', '设计壳与软件既有壳（标题、消息示例、模型工具行、内边距等）差异不在本次范围；不得加载设计 CSS 覆盖软件'];
export async function startResult() {
  const manifest = JSON.parse(await readFile(resolve(BUILD, 'manifest.json'), 'utf8'));
  const current = await hashes(sources);
  if (JSON.stringify(current) !== JSON.stringify(manifest.sourceHashes)) throw new Error('源码已变化，必须先 node scripts/verify-cr182-software.mjs prepare 重建，再验证');
  const result = { status: 'partial', automatedStatus: 'not-run', visualStatus: 'unverified', manifest, at: new Date().toISOString(), checks: [], failures: [], errors: [], shots: [], metrics: {}, rounds: [], limits: defaultLimits };
  await writeFile(RESULT, JSON.stringify(result, null, 2));
  return result;
}
const load = async () => JSON.parse(await readFile(RESULT, 'utf8'));
const save = async result => writeFile(RESULT, JSON.stringify(result, null, 2));
const check = (result, name, ok, detail) => { const item = { name, status: ok ? 'passed' : 'failed', detail }; result.checks.push(item); if (!ok) result.failures.push(item); };
async function attempt(result, name, run) { try { await run(); } catch (error) { result.failures.push({ name, status: 'failed', error: String(error.stack || error) }); } }
async function settle(page) { await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); }
async function timer(page, ms) { await page.evaluate(duration => new Promise(done => setTimeout(done, duration)), ms); }
const rect = (page, selector) => page.evaluate(sel => { const node = document.querySelector(sel); if (!node) return null; const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; }, selector);
async function click(page, selector) { const count = await page.evaluate(sel => document.querySelectorAll(sel).length, selector); if (count !== 1) { console.log(await page.snapshot()); throw new Error(`目标必须唯一：${selector} => ${count}`); } await page.click(selector); await settle(page); }
async function shot(result, page, label, selector) {
  const path = resolve(EVIDENCE, `${label}.png`);
  if (selector) {
    const r = await rect(page, selector);
    if (!r || !r.width || !r.height) throw new Error(`截图对象不可见：${selector}`);
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const width = Math.min(r.right, viewport.width) - x, height = Math.min(r.bottom, viewport.height) - y;
    if (width <= 0 || height <= 0) throw new Error(`截图对象在视口外：${selector}`);
    await page.screenshot({ path, clip: { x, y, width, height } });
  } else await page.screenshot({ path });
  result.shots.push({ label, path, selector: selector || 'viewport' });
}
async function openPage(page, kind, { width = 1440, height = 900, theme = 'light', state = 'changed', stats = 'empty', panelWidth = width } = {}) {
  const { base } = JSON.parse(await readFile(READY, 'utf8'));
  await page.setViewportSize({ width, height });
  const url = kind === 'software' ? `${base}/fixture.html?theme=${theme}&state=${state}&stats=${stats}&panelWidth=${panelWidth}` : `${base}/docs/UI/chat-composer-cr182/index.html?theme=${theme}&state=${state}&stats=${stats}`;
  await page.goto(url);
  await page.waitForFunction(kind === 'software' ? () => window.CR182Software?.ready : () => document.querySelector('#chat') != null, undefined, { timeout: 30000 });
  await settle(page); await timer(page, 180);
  if (kind === 'software') await page.waitForFunction(w => document.querySelectorAll('[data-chat-col-handle]').length === (w >= 900 ? 2 : 0), panelWidth, { timeout: 5000 });
  console.log(kind + ' ' + width + ' ' + theme + ' ' + state + ' ' + stats);
}
async function geometry(page) { return page.evaluate(() => { const box = selector => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom } : null; }; return { composer: box('.chat-composer'), messages: box('.chat-msgs'), stats: box('.chat-stats-slot'), hat: box('.chat-workspace'), overflow: document.documentElement.scrollWidth > innerWidth, panel: box('#software-panel') }; }); }
const sameBox = (a, b) => a && b && Object.keys(a).every(key => Math.abs(a[key] - b[key]) <= 1);
const draftProbe = page => page.evaluate(() => { const ta = document.querySelector('textarea.chat-ta'); return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, node: ta.dataset.cr182Node }; });
async function seedDraft(page) { await page.evaluate(() => { const ta = document.querySelector('textarea.chat-ta'); ta.dataset.cr182Node = 'original'; ta.focus({ preventScroll: true }); ta.setSelectionRange(4, 10); }); return draftProbe(page); }

export async function runMatrix(software, design, widths = [1440, 1100, 390]) {
  const result = await load();
  for (const width of widths) for (const theme of ['light', 'dark']) await attempt(result, `${width}/${theme} matrix`, async () => {
    const opts = { width, height: width === 390 ? 844 : width === 1100 ? 700 : 900, theme };
    await openPage(software, 'software', opts);
    const start = await geometry(software), original = await seedDraft(software);
    check(result, `AC04 ${width}/${theme} empty reserve`, start.stats && Math.abs(start.stats.height - (width < 620 ? 58 : 36)) <= 1, start);
    check(result, `AC04 ${width}/${theme} empty has no content/focus`, await software.evaluate(() => { const s = document.querySelector('.chat-stats-slot'); return s && !s.textContent.trim() && !s.querySelector('button,input,svg,[tabindex]'); }));
    check(result, `AC01 ${width}/${theme} mode-summary-branch order`, await software.evaluate(() => { const mode = document.querySelector('.chat-workspace-mode')?.getBoundingClientRect(), change = document.querySelector('.chat-ws-changes-toggle')?.getBoundingClientRect(), branch = document.querySelector('.chat-workspace-repository')?.getBoundingClientRect(); return mode && change && branch && mode.right <= change.left + 1 && change.right <= branch.left + 1 && Math.abs(change.top - branch.top) <= 2; }));
    for (const stats of ['full', 'partial', 'zero', 'long', 'empty']) {
      await software.evaluate(value => window.CR182Software.setStats(value), stats); await settle(software);
      const current = await geometry(software);
      check(result, `AC04 ${width}/${theme}/${stats} geometry stable`, sameBox(start.composer, current.composer) && sameBox(start.messages, current.messages) && sameBox(start.stats, current.stats), current);
      check(result, `AC05 ${width}/${theme}/${stats} no horizontal overflow`, !current.overflow && await software.evaluate(() => { const s = document.querySelector('.chat-stats-slot'); return s.scrollWidth <= s.clientWidth + 1; }), current);
      check(result, `draft ${width}/${theme}/${stats} node/value/selection kept`, JSON.stringify(original) === JSON.stringify(await draftProbe(software)));
      if (['full', 'zero', 'long'].includes(stats)) await shot(result, software, `${width}-${theme}-${stats}-software`, '.chat-composer-wrap');
      if (['full', 'partial', 'zero'].includes(stats)) { await openPage(design, 'design', { ...opts, stats }); await shot(result, design, `${width}-${theme}-${stats}-design`, '.composer-area'); }
      if (stats === 'partial') check(result, `AC04 ${width}/${theme} partial doesn't invent zero`, await software.evaluate(() => document.querySelector('.chat-stats').textContent.includes('已知 7K tok') && !document.querySelector('.chat-stats').textContent.includes('0 步')));
      if (stats === 'zero') check(result, `AC04 ${width}/${theme} trustworthy zero visible`, await software.evaluate(() => /0 轮.*0 步.*0 tok\/s/.test(document.querySelector('.chat-stats').textContent) && document.querySelector('.chat-stats').textContent.includes('0 tok')));
    }
    await click(software, '.chat-ws-changes-toggle');
    const popup = await rect(software, '[data-chat-overlay="workspace-changes"]'), trigger = await rect(software, '.chat-ws-changes-toggle');
    check(result, `AC02 ${width}/${theme} above right-aligned`, popup && trigger && popup.bottom <= trigger.y + 1 && Math.abs(popup.right - trigger.right) <= 1, { popup, trigger });
    check(result, `AC02 ${width}/${theme} open does not push layout`, sameBox(start.composer, (await geometry(software)).composer));
    check(result, `AC02 ${width}/${theme} expanded aria`, await software.evaluate(() => document.querySelector('.chat-ws-changes-toggle').getAttribute('aria-expanded') === 'true'));
    const changeAppearance = await software.evaluate(() => {
      const toggle = document.querySelector('.chat-ws-changes-toggle');
      const additions = [...document.querySelectorAll('.chat-ws-stat-add')], deletions = [...document.querySelectorAll('.chat-ws-stat-del')];
      const rgb = value => (value.match(/[\d.]+/g) || []).map(Number);
      const add = rgb(getComputedStyle(additions[0]).color), del = rgb(getComputedStyle(deletions[0]).color);
      return {
        text: toggle.textContent.replace(/\s+/g, ''),
        description: toggle.getAttribute('aria-label'),
        labels: additions.every(e => e.textContent.startsWith('+') && e.getAttribute('aria-label')?.includes('新增')) && deletions.every(e => e.textContent.startsWith('-') && e.getAttribute('aria-label')?.includes('删除')),
        noBackground: [...additions, ...deletions].every(e => { const bg = rgb(getComputedStyle(e).backgroundColor); return bg.length === 0 || bg[3] === 0; }),
        green: add[1] > add[0] && add[1] > add[2], red: del[0] > del[1] && del[0] > del[2], distinct: getComputedStyle(additions[0]).color !== getComputedStyle(deletions[0]).color,
      };
    });
    check(result, `AC06 ${width}/${theme} summary N个文件已更改 +X -N`, changeAppearance.text === '106个文件已更改+13.1k-23' && changeAppearance.description.includes('106个文件已更改') && changeAppearance.description.includes('新增 13100 行') && changeAppearance.description.includes('删除 23 行'), changeAppearance);
    check(result, `AC06 ${width}/${theme} add/del pure green/red text without background`, changeAppearance.labels && changeAppearance.noBackground && changeAppearance.green && changeAppearance.red && changeAppearance.distinct, changeAppearance);
    await shot(result, software, `${width}-${theme}-expanded-software`);
    await openPage(design, 'design', opts); await click(design, '#changes'); await shot(result, design, `${width}-${theme}-expanded-design`);
    await software.keyboard.press('Escape'); await settle(software);
    check(result, `AC02 ${width}/${theme} escape closes and focuses trigger`, await software.evaluate(() => !document.querySelector('[data-chat-overlay="workspace-changes"]') && document.activeElement.matches('.chat-ws-changes-toggle')));
    await software.evaluate(() => window.CR182Software.setState('clean')); await settle(software);
    check(result, `AC01 ${width}/${theme} clean no placeholder`, await software.evaluate(() => !document.querySelector('.chat-ws-changes') && !document.querySelector('.chat-ws-changes-toggle')));
    check(result, `AC03 ${width}/${theme} handle visibility`, await software.evaluate(w => document.querySelectorAll('[data-chat-col-handle]').length === (w >= 900 ? 2 : 0), width));
    if (width >= 900) {
      await software.focus('.chat-col-handle.left'); await timer(software, 150);
      const handle = await software.evaluate(() => { const s = getComputedStyle(document.querySelector('.chat-col-handle.left'), '::after'); return { height: s.height, image: s.backgroundImage, opacity: s.opacity }; });
      check(result, `AC03 ${width}/${theme} active gradient88px`, handle.height === '88px' && handle.image.includes('gradient') && Number(handle.opacity) > 0, handle);
      await shot(result, software, `${width}-${theme}-handle-software`, '.chat-msgs');
      await click(design, '#changes'); await design.selectOption('#handle-select', 'active'); await settle(design);
      await shot(result, design, `${width}-${theme}-handle-design`, '#chat');
    }
    result.errors.push(...await software.evaluate(() => window.CR182Software.errors.map(message => ({ kind: 'software', message }))));
    result.metrics[`${width}/${theme}`] = start;
  });
  result.rounds.push({ name: 'matrix', widths, at: new Date().toISOString() }); await save(result);
  console.log(JSON.stringify({ round: 'matrix', checks: result.checks.length, failures: result.failures }, null, 2));
}

export async function runInteractions(software) {
  const result = await load();
  await attempt(result, 'keyboard and overlays', async () => {
    await openPage(software, 'software', { stats: 'full' }); const initial = await geometry(software), original = await seedDraft(software);
    for (const key of ['Enter', 'Space']) {
      await software.focus('.chat-ws-changes-toggle'); await software.keyboard.press(key); await settle(software);
      check(result, `AC02 ${key} opens`, await software.evaluate(() => !!document.querySelector('[data-chat-overlay="workspace-changes"]')));
      await software.keyboard.press('Escape'); await settle(software);
      check(result, `AC02 ${key} escape restores`, await software.evaluate(() => document.activeElement.matches('.chat-ws-changes-toggle')));
    }
    await click(software, '.chat-ws-changes-toggle'); await click(software, '.chat-ws-changes-toggle');
    check(result, 'AC02 trigger toggles closed', await software.evaluate(() => !document.querySelector('[data-chat-overlay="workspace-changes"]')));
    await click(software, '.chat-ws-changes-toggle'); await click(software, '.chat-head-title');
    check(result, 'AC02 outside closes', await software.evaluate(() => !document.querySelector('[data-chat-overlay="workspace-changes"]')));
    for (const target of ['.chat-workspace-repository', '.chat-stat-btn[data-chat-overlay-trigger="session"]', '.chat-workspace-mode']) {
      await click(software, '.chat-ws-changes-toggle'); await click(software, target);
      check(result, `AC02 one overlay ${target}`, await software.evaluate(() => document.querySelectorAll('[data-chat-overlay-owner]').length === 1 && !document.querySelector('[data-chat-overlay="workspace-changes"]')));
      await software.keyboard.press('Escape'); await settle(software);
    }
    await click(software, '.chat-ws-changes-toggle');
    await click(software, '.chat-ws-file-path[title*="ChatPanel.tsx"]');
    await software.waitForFunction(() => !!document.querySelector('dialog[open] .chat-ws-diff-pre'), undefined, { timeout: 5000 });
    check(result, 'AC02 Diff synthetic IPC and colors', await software.evaluate(() => !!document.querySelector('.chat-ws-diff-line.add') && !!document.querySelector('.chat-ws-diff-line.del') && window.CR182Software.calls.some(c => c.command === 'chat_workspace_file_diff')));
    await shot(result, software, 'diff-software'); await software.keyboard.press('Escape'); await settle(software);
    check(result, 'AC02 Diff closes returning file list', await software.evaluate(() => !document.querySelector('dialog[open]') && !!document.querySelector('[data-chat-overlay="workspace-changes"] .chat-ws-file-path')));
    await software.keyboard.press('Escape'); await settle(software);
    check(result, 'AC02 overlays preserve draft node/value/selection', JSON.stringify(original) === JSON.stringify(await draftProbe(software)) && sameBox(initial.composer, (await geometry(software)).composer));
    await software.evaluate(() => window.CR182Software.setState('loading')); await settle(software);
    check(result, 'AC01 loading no fake zero', await software.evaluate(() => /读取|加载/.test(document.querySelector('.chat-workspace').textContent) && !/0.*文件/.test(document.querySelector('.chat-workspace').textContent)));
    await software.evaluate(() => window.CR182Software.setState('error')); await settle(software);
    check(result, 'AC01 error retry available', await software.evaluate(() => /失败/.test(document.querySelector('.chat-workspace').textContent) && [...document.querySelectorAll('.chat-workspace button')].some(b => /重试/.test(b.textContent + b.getAttribute('aria-label')))));
    const retry = await software.evaluate(() => [...document.querySelectorAll('.chat-workspace button')].find(b => /重试/.test(b.textContent + b.getAttribute('aria-label')))?.className);
    if (retry) await click(software, '.' + retry.split(' ').filter(Boolean).join('.'));
    check(result, 'AC01 retry refreshes synthetic source', await software.evaluate(() => window.CR182Software.getState().refreshes === 1 && !!document.querySelector('.chat-ws-changes-toggle')));
  });
  await attempt(result, 'worktree cancel/confirm', async () => {
    await openPage(software, 'software', { state: 'worktree' }); await click(software, '.chat-ws-changes-toggle'); await click(software, '[data-testid="chat-worktree-apply-btn"]');
    console.log(await software.snapshot());
    const cancel = await software.evaluate(() => [...document.querySelectorAll('dialog[open] button')].filter(b => /取消/.test(b.textContent)).map(b => b.textContent.trim()));
    if (cancel.length !== 1) throw new Error('确认取消按钮不唯一'); await software.getByRole('button', { name: cancel[0], exact: true }).click(); await settle(software);
    check(result, 'AC02 synthetic merge cancelled no IPC', await software.evaluate(() => !window.CR182Software.calls.some(c => c.command === 'chat_worktree_apply_to_source')));
    await click(software, '[data-testid="chat-worktree-apply-btn"]'); console.log(await software.snapshot());
    const ok = await software.evaluate(() => [...document.querySelectorAll('dialog[open] button')].filter(b => /^(确定|确认|继续)$/.test(b.textContent.trim())).map(b => b.textContent.trim()));
    if (ok.length !== 1) throw new Error('确认按钮不唯一'); await software.getByRole('button', { name: ok[0], exact: true }).click(); await settle(software);
    check(result, 'AC02 synthetic merge confirm exactly once and refresh', await software.evaluate(() => window.CR182Software.calls.filter(c => c.command === 'chat_worktree_apply_to_source').length === 1 && window.CR182Software.getState().refreshes === 1));
  });
  await attempt(result, 'handle golden path', async () => {
    await openPage(software, 'software'); const original = await seedDraft(software);
    const handle = '.chat-col-handle.left'; const auto = await software.evaluate(() => window.CR182Software.getState().left);
    await software.focus(handle); await software.keyboard.press('ArrowRight'); await settle(software);
    check(result, 'AC03 keyboard 8px', await software.evaluate(n => window.CR182Software.getState().left === n + 8, auto));
    await software.keyboard.press('Shift+ArrowRight'); await settle(software);
    check(result, 'AC03 shift keyboard 32px', await software.evaluate(n => window.CR182Software.getState().left === n + 40, auto));
    await software.keyboard.press('Home'); await settle(software);
    check(result, 'AC03 Home restores automatic', await software.evaluate(n => window.CR182Software.getState().left === n, auto));
    const visual = await software.evaluate(() => { const h = document.querySelector('.chat-col-handle.left'), r = h.getBoundingClientRect(), s = getComputedStyle(h, '::after'), msg = document.querySelector('.chat-msgs'), mr = msg.getBoundingClientRect(); return { height: s.height, width: s.width, image: s.backgroundImage, opacity: s.opacity, top: s.top, hitWidth: r.width, gap: mr.left + parseFloat(getComputedStyle(msg).paddingLeft) - r.left - parseFloat(s.left) - 1 }; });
    check(result, 'AC03 gray gradient88px / native10px hit / original8px gap', visual.height === '88px' && visual.width === '1px' && visual.image.includes('gradient') && visual.hitWidth === 10 && Math.abs(visual.gap - 8) <= 1, visual);
    await timer(software, 150); await shot(result, software, 'handle-focus-software', '.chat-msgs');
    await seedDraft(software); const r = await rect(software, handle);
    await software.mouse.move(r.x + 5, r.y + r.height / 2, { label: '拖动阅读左侧边界' }); await software.mouse.down();
    await software.mouse.move(r.x + 45, r.y + r.height / 2, { label: '向右增加阅读留白' }); await settle(software);
    await shot(result, software, 'handle-drag-software', '.chat-msgs'); await software.mouse.up(); await settle(software);
    check(result, 'AC03 pointer 40px and focus/selection kept', await software.evaluate(n => window.CR182Software.getState().left === n + 40 && document.activeElement.matches('textarea.chat-ta'), auto) && JSON.stringify(original) === JSON.stringify(await draftProbe(software)));
    await software.dblclick(handle); await settle(software);
    check(result, 'AC03 doubleclick restores automatic', await software.evaluate(n => window.CR182Software.getState().left === n, auto));
  });
  result.errors.push(...await software.evaluate(() => window.CR182Software.errors.map(message => ({ kind: 'software', message }))));
  result.rounds.push({ name: 'interactions', at: new Date().toISOString() }); await save(result);
  console.log(JSON.stringify({ round: 'interactions', failures: result.failures }, null, 2));
}

export async function runScrollMatrix(software, design, widths = [1440, 1100, 390]) {
  const result = await load();
  const scrollSequence = async (page, kind, selector, name, parent) => {
    const probe = () => page.evaluate(sel => { const e = document.querySelector(sel), r = e.getBoundingClientRect(); return { top: e.scrollTop, left: e.scrollLeft, width: e.clientWidth, x: r.x, active: e.classList.contains('scrollbar-active'), color: getComputedStyle(e).scrollbarColor, overflow: e.scrollHeight > e.clientHeight, height: e.clientHeight }; }, selector);
    await page.evaluate(sel => document.querySelector(sel).scrollTop = 0, selector); await timer(page, 820);
    const initial = await probe(), r = await rect(page, selector); if (!r || r.height < 20) throw new Error('滚动区域不可见');
    const original = kind === 'software' ? await draftProbe(page) : null;
    await shot(result, page, `${name}-initial-${kind}`);
    await page.mouse.move(r.x + Math.min(r.width / 2, 100), r.y + Math.min(r.height / 2, 40), { label: '悬停目标滚动区域' }); await timer(page, 100);
    check(result, `AC05 ${name} initial/hover transparent and real overflow`, initial.overflow && !initial.active && !(await probe()).active, initial);
    await shot(result, page, `${name}-hover-${kind}`);
    await page.mouse.wheel(0, 70, { label: '实际滚动目标内容' }); await timer(page, 100);
    const active = await probe(); check(result, `AC05 ${name} actual wheel shows`, active.top > initial.top && active.active && active.width === initial.width, active);
    await shot(result, page, `${name}-active-${kind}`);
    await timer(page, 350); await page.mouse.wheel(0, 55, { label: '连续滚动重置计时' }); await timer(page, 100);
    const continuous = await probe(); check(result, `AC05 ${name} continuous reset`, continuous.top > active.top && continuous.active, continuous);
    await shot(result, page, `${name}-continuous-${kind}`);
    if (parent) check(result, `AC05 ${name} nested parent not woken`, await page.evaluate(sel => !document.querySelector(sel).classList.contains('scrollbar-active'), parent));
    // 截图本身可能占用数百毫秒，重新从静止起算连续滚动，避免把截图耗时误当成用户停止。
    await page.evaluate(sel => document.querySelector(sel).scrollTop = 0, selector); await timer(page, 850);
    const hoverPoint = await rect(page, selector); await page.mouse.move(hoverPoint.x + Math.min(hoverPoint.width / 2, 100), hoverPoint.y + Math.min(hoverPoint.height / 2, 40));
    await page.evaluate(sel => { const scroller = document.querySelector(sel); window.__cr182ScrollEvents = []; scroller.addEventListener('scroll', () => window.__cr182ScrollEvents.push([performance.now(), scroller.scrollTop]), { passive: true }); }, selector);
    await page.mouse.wheel(0, 60, { label: '开始连续滚动计时' });
    await page.waitForFunction(sel => document.querySelector(sel).scrollTop > 0, selector, { timeout: 1500 });
    const continueStart = await probe();
    await page.mouse.wheel(0, 40, { label: '持续滚动重置停止计时' });
    await page.waitForFunction(({ sel, top }) => document.querySelector(sel).scrollTop > top, { sel: selector, top: continueStart.top }, { timeout: 1500 });
    await timer(page, 380);
    const reset = await probe();
    const scrollEvents = await page.evaluate(() => window.__cr182ScrollEvents);
    check(result, `AC05 ${name} continuous scrolling resets original deadline`, continueStart.top > 0 && reset.top > continueStart.top && reset.active, { continueStart, reset, scrollEvents });
    if (parent) check(result, `AC05 ${name} nested parent stays idle after reset`, await page.evaluate(sel => !document.querySelector(sel).classList.contains('scrollbar-active'), parent));
    await timer(page, 450); const stopped = await probe();
    check(result, `AC05 ${name} stops hidden after 700ms with geometry unchanged`, !stopped.active && stopped.top === reset.top && stopped.width === initial.width && stopped.x === initial.x, stopped);
    await shot(result, page, `${name}-stopped-${kind}`);
    if (original) check(result, `AC05 ${name} draft node/value/selection maintained`, JSON.stringify(original) === JSON.stringify(await draftProbe(page)));
    result.metrics[name] = { initial, active, continuous, reset, stopped };
  };
  for (const width of widths) for (const theme of ['light', 'dark']) {
    const opts = { width, height: width === 390 ? 844 : width === 1100 ? 700 : 900, theme, state: 'long', stats: 'full' };
    await attempt(result, `${width}/${theme} files scroll`, async () => {
      await openPage(software, 'software', opts); await seedDraft(software); await click(software, '.chat-ws-changes-toggle');
      await scrollSequence(software, 'software', '.chat-ws-files', `${width}-${theme}-files`, '.chat-msgs');
      await openPage(design, 'design', { ...opts, state: 'changed' }); await click(design, '#changes');
      // 只扩充合成行内容，不注入设计/软件样式、不改变滚动机制。
      await design.evaluate(() => { const pop = document.querySelector('#changes-popover'), row = pop.querySelector('.change-row'); for (let i = 0; i < 102; i++) pop.append(row.cloneNode(true)); });
      await scrollSequence(design, 'design', '#changes-popover', `${width}-${theme}-files-design`);
    });
    await attempt(result, `${width}/${theme} dynamic Diff scroll`, async () => {
      await openPage(software, 'software', opts); await seedDraft(software); await click(software, '.chat-ws-changes-toggle'); await click(software, '.chat-ws-file-path[title*="ChatPanel.tsx"]');
      await software.waitForFunction(() => !!document.querySelector('dialog[open] .chat-ws-diff-pre'), undefined, { timeout: 5000 });
      await scrollSequence(software, 'software', '.chat-ws-diff-pre', `${width}-${theme}-diff`, '.chat-msgs');
    });
    await attempt(result, `${width}/${theme} dynamic stats details`, async () => {
      // 小视口迫使真实详情自身溢出；不添加字段、不改 CSS。标准视口若没有溢出则记 N/A，而不是伪造滚动。
      await openPage(software, 'software', { ...opts, stats: 'long' }); await seedDraft(software); await click(software, '[data-chat-overlay-trigger="session"]');
      const overflow = await software.evaluate(() => { const p = document.querySelector('.chat-stat-pop-body'); return p.scrollHeight > p.clientHeight; });
      if (!overflow) { result.checks.push({ name: `AC05 ${width}/${theme} stats details`, status: 'not-applicable', detail: '真实统计详情未溢出；保持原字段/尺寸，不伪造滚动' }); await shot(result, software, `${width}-${theme}-stats-short-software`); }
      else await scrollSequence(software, 'software', '.chat-stat-pop-body', `${width}-${theme}-stats`, '.chat-msgs');
    });
  }
  if (widths.includes(1440)) await attempt(result, 'constrained viewport dynamic stats overflow', async () => {
    for (const theme of ['light', 'dark']) {
      await openPage(software, 'software', { width: 1440, height: 300, stats: 'long', theme }); await seedDraft(software);
      await click(software, '[data-chat-overlay-trigger="session"]');
      await scrollSequence(software, 'software', '.chat-stat-pop-body', `1440-300-${theme}-stats`, '.chat-msgs');
    }
  });
  if (widths.includes(1440)) await attempt(result, 'nested scrolling real host', async () => {
    await openPage(software, 'software', { stats: 'full' }); await seedDraft(software);
    await software.evaluate(() => { const child = document.querySelector('#nested-scroll'); child.scrollIntoView({ block: 'center' }); }); await timer(software, 820);
    await scrollSequence(software, 'software', '#nested-scroll', 'nested-content', '.chat-msgs');
  });
  result.errors.push(...await software.evaluate(() => window.CR182Software.errors.map(message => ({ kind: 'software', message }))));
  result.rounds.push({ name: 'scroll', widths, at: new Date().toISOString() }); await save(result);
  console.log(JSON.stringify({ round: 'scroll', failures: result.failures }, null, 2));
}
export async function finalize() {
  const result = await load(); const end = await hashes(sources);
  check(result, 'source stable across all rounds', JSON.stringify(end) === JSON.stringify(result.manifest.sourceHashes), end);
  for (const round of ['matrix', 'interactions', 'scroll']) check(result, `required round ${round} executed`, result.rounds.some(r => r.name === round));
  for (const round of ['matrix', 'scroll']) for (const width of [1440, 1100, 390]) check(result, `required ${round} width${width} executed`, result.rounds.some(r => r.name === round && r.widths?.includes(width)));
  result.errors = result.errors || [];
  result.sourceHashesEnd = end; result.automatedStatus = result.failures.length || result.errors.length ? 'failed' : 'passed'; result.status = result.failures.length || result.errors.length ? 'failed' : 'partial';
  result.finishedAt = new Date().toISOString(); await save(result);
  console.log(JSON.stringify({ status: result.status, automatedStatus: result.automatedStatus, visualStatus: result.visualStatus, passed: result.checks.filter(c => c.status === 'passed').length, failures: result.failures, shots: result.shots.length, result: RESULT }, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'prepare') await prepare();
  else if (process.argv[2] === 'serve') await serve();
  else console.log('准备：node scripts/verify-cr182-software.mjs prepare。源码完成后用专用工具写各轮.mjs，再 ego-browser nodejs -e await import(file URL)；先 startResult，再 runMatrix/runInteractions/runScrollMatrix，最后 finalize；真正完成后新轮 task.finish({keep:[]})。');
}
