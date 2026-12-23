import assert from 'node:assert/strict';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(['node_modules/playwright', 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright'].map(p => resolve(p)).find(existsSync));
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(edge);
const before = process.argv.includes('--before');
const designOnly = process.argv.includes('--design-only');
const phase = designOnly ? 'design' : before ? 'before' : 'after';
const root = process.cwd(), out = resolve('docs/Test/bug055', phase), lab = resolve('docs/tmp', `bug055-${phase}-${Date.now()}`);
mkdirSync(out, { recursive: true }); mkdirSync(lab, { recursive: true });
const checks = [], errors = [], shots = [];
const check = (name, condition, detail = null) => { checks.push({ name, passed: !!condition, detail }); console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail === null ? '' : ' ' + JSON.stringify(detail)}`); };
if (!designOnly) {
  writeFileSync(join(lab, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BUG-055 隔离软件导航验证</title><style>html,body,#root{height:100%;margin:0}body{overflow:hidden}</style><div id="root"></div><script type="module" src="/scripts/bug055-reader-harness.tsx"></script></html>');
  const stub = join(lab, 'app-store.ts');
  writeFileSync(stub, 'export const useApp = () => ({go() {}});');
  await build({ configFile: false, root, plugins: [react()], resolve: { alias: [{ find: '@/store/app', replacement: stub }, { find: '@', replacement: resolve('src') }] }, logLevel: 'warn', build: { outDir: join(lab, 'build'), emptyOutDir: false, rollupOptions: { input: join(lab, 'index.html') } } });
}
const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    if (pathname === '/favicon.ico') return res.writeHead(204).end();
    const target = pathname.startsWith('/assets/') && !designOnly
      ? resolve(lab, 'build', '.' + pathname) : pathname.startsWith('/ui/') ? resolve(root, 'public', '.' + pathname) : resolve(root, '.' + pathname);
    if (!target.startsWith(root + '\\') && !target.startsWith(root + '/')) return res.writeHead(403).end();
    if (!statSync(target).isFile()) return res.writeHead(404).end();
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[extname(target)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type + (type.startsWith('text') ? '; charset=utf-8' : '') }); res.end(readFileSync(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: edge, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const softwareUrl = `${base}/${lab.slice(root.length + 1).replaceAll('\\', '/')}/build/${lab.slice(root.length + 1).replaceAll('\\', '/')}/index.html`;
async function pageFor(url, viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === base || route.request().url().startsWith('data:') ? route.continue() : (errors.push('external-request:' + route.request().url()), route.abort()));
  await page.goto(url); return page;
}
async function shot(page, name) { const path = join(out, name + '.png'); await page.screenshot({ path }); shots.push(path); }
async function ready(page, id = 'source') {
  try { await page.waitForFunction(id => window.__bug055?.session.current === id && !!document.querySelector(`.cr084-markdown[data-document-key="${id}"] .kw-markdown[aria-busy="false"]`), id); }
  catch (e) { console.log('READY_DEBUG', await page.evaluate(() => ({ text: document.body.innerText.slice(0, 2000), id: window.__bug055?.session.current, calls: window.__bug055?.calls.slice(-12) }))); await shot(page, 'ready-failure'); throw e; }
}
async function openSource(page) { await page.locator('.kp-tree-label[title="项目/指南/入口说明.md"]').click(); await ready(page); }
async function current(page) { return page.evaluate(() => ({ id: window.__bug055.session.current, title: document.querySelector('.kb-head-name')?.textContent, text: document.querySelector('.kw-markdown')?.textContent?.slice(0, 80), top: document.querySelector('.kw-scroll')?.scrollTop })); }
const wiki = (page, text) => page.locator('a.kw-link').filter({ hasText: text });
const mdlink = (page, text) => page.locator('a.kb-md-file-link').filter({ hasText: text });
async function rejectsWithoutMoving(page, text) {
  const link = mdlink(page, text); await link.scrollIntoViewIfNeeded();
  const top = (await current(page)).top;
  await link.click(); await page.waitForTimeout(120);
  const after = await current(page);
  check(`拒绝／缺失保持来源与滚动 ${text}`, after.id === 'source' && Math.abs(after.top - top) <= 1 && await page.locator('.kw-link-notice').isVisible(), { before: top, after });
}
async function dynamicScroll(page, selector, name) {
  const container = page.locator(selector).first();
  await container.evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
  await page.waitForTimeout(780); await shot(page, `${name}-idle`);
  const before = await container.evaluate(el => ({ top: el.scrollTop, width: el.clientWidth, overflow: el.scrollHeight > el.clientHeight }));
  const bounds = await container.boundingBox();
  if (!bounds || !before.overflow) { check(`${name}有真实滚动范围`, false, before); return; }
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  await shot(page, `${name}-scrolling`);
  const active = await container.evaluate(el => ({ top: el.scrollTop, active: el.classList.contains('scrollbar-active'), width: el.clientWidth }));
  await page.mouse.wheel(0, 120); await page.waitForTimeout(300);
  check(`${name}实际与连续滚动显示且不变宽`, active.top > before.top && active.active && active.width === before.width && await container.evaluate(el => el.classList.contains('scrollbar-active')), { before, active });
  await page.waitForTimeout(760); await shot(page, `${name}-stopped`);
  check(`${name}停止700ms隐藏且悬停不唤醒`, !await container.evaluate(el => el.classList.contains('scrollbar-active')));
}
try {
  if (designOnly) {
    const page = await pageFor(`${base}/docs/UI/knowledge-links-bug055/index.html`);
    check('设计稿可打开', await page.locator('#reader-shell').count() === 1);
    check('宽屏文件名可读', await page.locator('#filename').evaluate(el => el.getBoundingClientRect().width >= 70));
    await page.locator('[data-nav-id="md-release"]').click();
    check('普通链接切目标与标题', await page.locator('#filename').innerText() === '发布流程.md' && (await page.locator('#reader-status').innerText()).includes('回滚步骤'));
    await shot(page, 'light-target');
    await page.locator('[data-doc-id="entry"]').click();
    await page.locator('[data-nav-id="wiki-index"]').click();
    check('歧义候选显示完整路径', (await page.locator('#candidate-options').innerText()).includes('归档/索引说明.md'));
    await shot(page, 'light-candidates');
    await page.keyboard.press('Escape');
    check('候选取消保留来源', await page.locator('#filename').innerText() === '入口说明.md');
    await page.locator('[data-nav-id="missing-file"]').click();
    check('缺失反馈保留来源', await page.locator('#filename').innerText() === '入口说明.md' && await page.locator('#link-feedback').isVisible());
    await shot(page, 'light-missing');
    await page.locator('#theme-toggle').click(); await shot(page, 'dark-source');
    await page.locator('#feedback-close').click();
    await dynamicScroll(page, '#reader-scroll', 'design-dark-body');
    await page.close();
    const narrow = await pageFor(`${base}/docs/UI/knowledge-links-bug055/index.html?theme=dark`, { width: 390, height: 844 });
    await narrow.locator('#theme-toggle').click();
    check('设计窄屏无横溢', await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    check('设计窄屏默认正文可读（保留原Reader正文留白）', await narrow.locator('#reader-article').evaluate(el => el.getBoundingClientRect().width >= 240));
    await shot(narrow, 'dark-narrow');
    await narrow.close();
  } else {
    console.log('SOFTWARE_URL', softwareUrl);
    const page = await pageFor(softwareUrl);
    await ready(page);
    check('真实Reader与Worker载入来源', (await current(page)).title === '入口说明.md');
    await shot(page, 'source');
    await page.locator('a.kw-link').filter({ hasText: '双链发布' }).click();
    await page.waitForTimeout(700);
    const state = await current(page);
    check('已解析双链真实切换目标而非只回调', state.id === 'release' && state.title === '发布流程.md', state);
    await shot(page, 'wiki-result');
    if (!before) {
      await ready(page, 'release');
      check('跨文档锚点落到目标章节', await page.locator('h2').filter({ hasText: '回滚步骤' }).evaluate(el => { const r = el.getBoundingClientRect(), c = document.querySelector('.kw-scroll').getBoundingClientRect(); return r.top >= c.top - 3 && r.top < c.bottom; }));
      await openSource(page);
      await mdlink(page, '发布流程').click();
      await ready(page, 'release');
      check('普通Markdown相对链接切换', (await current(page)).id === 'release');
      await shot(page, 'light-target');
      await openSource(page);
      await mdlink(page, '索引说明').click(); await ready(page, 'index');
      check('库内上级目录精确路径不选归档同名', (await current(page)).id === 'index');
      await openSource(page);
      await mdlink(page, '接口约定').click(); await ready(page, 'api');
      check('中文百分号空格路径正确', (await current(page)).id === 'api');
      await openSource(page);
      await mdlink(page, '附件说明').click();
      await page.waitForFunction(() => window.__bug055.session.current === 'attachment' && document.body.innerText.includes('ATTACHMENT-TARGET'));
      check('普通链接沿用文本附件阅读能力', (await current(page)).title === '说明.txt');
      await openSource(page);
      await wiki(page, '选择同名').click(); await page.getByRole('dialog').waitFor(); await shot(page, 'light-candidates');
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      check('候选取消不切文件', (await current(page)).id === 'source');
      await wiki(page, '选择同名').click();
      await page.locator('.kw-candidate').filter({ hasText: '归档/索引说明.md' }).click(); await ready(page, 'archive');
      check('候选选中后真实切换', (await current(page)).id === 'archive');
      await openSource(page);
      for (const text of ['旧版清单', '库外路径', '内部目录', '外部资料']) await rejectsWithoutMoving(page, text);
      check('非法盘符href被净化为惰性文本', await page.locator('a').filter({ hasText: '非法盘符' }).evaluate(el => !el.hasAttribute('href') && !el.hasAttribute('data-md-href')));
      await shot(page, 'light-missing');
      await mdlink(page, '无此章节').click(); await ready(page, 'release');
      await page.waitForSelector('.kw-link-notice');
      check('缺失章节打开目标并明确提示', (await current(page)).id === 'release' && (await page.locator('.kw-link-notice').innerText()).includes('未找到章节'));
      await openSource(page);
      await page.getByRole('textbox', { name: '搜索已索引文件或正文' }).fill('保留树实例');
      const closeBefore = await page.evaluate(() => window.__bug055.calls.filter(c => c.command === 'kb_live_directory_close').length);
      await mdlink(page, '索引说明').click(); await ready(page, 'index');
      check('搜索态内部链接可查全目录且未关闭原watcher', await page.evaluate(n => window.__bug055.calls.filter(c => c.command === 'kb_live_directory_close').length === n, closeBefore));
      await openSource(page);
      await page.evaluate(() => {
        const links = [...document.querySelectorAll('a.kw-link')];
        links.find(a => a.textContent === '慢速解析').click(); links.find(a => a.textContent === '选择同名').click();
      });
      await page.getByRole('dialog').waitFor(); await page.locator('.kw-candidate').filter({ hasText: '归档/索引说明.md' }).click();
      await ready(page, 'archive'); await page.waitForTimeout(550);
      check('旧解析不覆盖后续候选选择', (await current(page)).id === 'archive');
      await openSource(page);
      await page.locator('.kw-markdown a').filter({ hasText: '本页章节' }).click();
      check('本页普通标题fragment正常', await page.locator('h2').filter({ hasText: '普通相对链接' }).evaluate(el => el.getBoundingClientRect().top >= document.querySelector('.kw-scroll').getBoundingClientRect().top - 3));
      await page.evaluate(() => {
        [...document.querySelectorAll('a.kw-link')].find(a => a.textContent === '慢速解析').click();
        [...document.querySelectorAll('.kw-markdown a')].find(a => a.textContent === '本页章节').click();
      }); await page.waitForTimeout(550);
      check('本页锚点取消晚到跨文件链接', (await current(page)).id === 'source');
      await page.evaluate(() => {
        [...document.querySelectorAll('a.kw-link')].find(a => a.textContent === '慢速解析').click();
        [...document.querySelectorAll('.kw-toc button')].find(b => b.textContent.includes('普通相对链接')).click();
      }); await page.waitForTimeout(550);
      check('TOC导航取消晚到跨文件链接', (await current(page)).id === 'source');
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await dynamicScroll(page, '.kw-scroll', 'software-dark-body');
      const codeBlock = page.locator('[data-md-code] pre'); await codeBlock.scrollIntoViewIfNeeded();
      await page.waitForTimeout(780);
      const outerTop = (await current(page)).top, codeBox = await codeBlock.boundingBox();
      await page.mouse.move(codeBox.x + codeBox.width / 2, codeBox.y + codeBox.height / 2);
      await page.mouse.wheel(320, 0); await page.waitForTimeout(90); await shot(page, 'software-dark-code-scrolling');
      check('嵌套代码横滚只唤醒自身且不移动正文', await codeBlock.evaluate(el => el.scrollLeft > 0 && el.classList.contains('scrollbar-active')) && Math.abs((await current(page)).top - outerTop) < 1 && !await page.locator('.kw-scroll').evaluate(el => el.classList.contains('scrollbar-active')));
      await page.waitForTimeout(780); await shot(page, 'software-dark-code-stopped');
      check('嵌套代码停止后隐藏', !await codeBlock.evaluate(el => el.classList.contains('scrollbar-active')));
      check('安全拒绝无写入／shell调用', await page.evaluate(() => !window.__bug055.calls.some(c => /kb_create|kb_save|shell|open_path/.test(c.command))));
      await page.evaluate(() => window.__bug055.files.push({ id: 'added', path: '项目/指南/新增文档.md', body: '# 外部新增\n\n外部新增合成正文。' }));
      await mdlink(page, '外部新增').click(); await ready(page, 'added');
      check('完整旧目录未命中会重新核对新增文件', (await current(page)).id === 'added');
      await openSource(page);
      page.once('dialog', dialog => dialog.accept());
      await wiki(page, '显式新建').click(); await ready(page, 'created');
      check('无后缀双链显式新建后立即打开', (await current(page)).title === '新建笔记.md');
      const errorPage = await pageFor(softwareUrl + '?scene=read-error'); await ready(errorPage); await rejectsWithoutMoving(errorPage, '发布流程'); await errorPage.close();
      const draftPage = await pageFor(softwareUrl + '?scene=draft-target'); await ready(draftPage); await wiki(draftPage, '双链发布').click(); await ready(draftPage, 'release');
      check('保留目标草稿不覆盖为磁盘内容', await draftPage.evaluate(() => window.__bug055.session.drafts.get('release').body.includes('DRAFT-KEEP') && document.querySelector('.kw-markdown').textContent.includes('DRAFT-KEEP'))); await draftPage.close();
      const editPage = await pageFor(softwareUrl + '?scene=draft-target&edit=1'); await ready(editPage); await wiki(editPage, '双链发布').click();
      await editPage.waitForSelector('.ProseMirror[contenteditable="true"]');
      await editPage.waitForTimeout(400);
      const editState = await editPage.locator('.ProseMirror h2').filter({ hasText: '回滚步骤' }).evaluate(el => {
        const r = el.getBoundingClientRect(), c = document.querySelector('.kw-scroll').getBoundingClientRect();
        return { targetTop: r.top, containerTop: Math.max(c.top, document.querySelector('.kb-format-bar').getBoundingClientRect().bottom), bottom: c.bottom, scrollTop: document.querySelector('.kw-scroll').scrollTop, mode: window.__bug055.session.drafts.get('release').mode, keep: window.__bug055.session.drafts.get('release').body.includes('DRAFT-KEEP'), notice: document.querySelector('.kw-link-notice')?.textContent, hidden: !!el.closest('[hidden]') };
      });
      check('编辑态目标保稿并定位实际编辑器标题', editState.targetTop >= editState.containerTop - 3 && editState.targetTop < editState.bottom && editState.mode === 'edit' && editState.keep, editState);
      await shot(editPage, 'edit-target'); await editPage.close();
      const imagePage = await pageFor(softwareUrl); await ready(imagePage); await mdlink(imagePage, '图片附件').click();
      await imagePage.waitForFunction(() => window.__bug055.session.current === 'image' && !!document.querySelector('.kw-image img[src^="data:image/png"]'));
      check('大于1MiB图片仍走原图片查看路由', await imagePage.evaluate(() => !!window.__bug055.session.files.get('image').base64)); await imagePage.close();
      const budgetPage = await pageFor(softwareUrl); await ready(budgetPage);
      await budgetPage.evaluate(() => window.__bug055.setBudget(15000));
      await rejectsWithoutMoving(budgetPage, '发布流程');
      check('预算拒绝不伪造目标已就绪', (await current(budgetPage)).id === 'source'); await budgetPage.close();
      const hidePage = await pageFor(softwareUrl); await ready(hidePage);
      await hidePage.evaluate(() => { [...document.querySelectorAll('a.kw-link')].find(a => a.textContent === '慢速解析').click(); window.__bug055.setVisible(false); });
      await hidePage.waitForTimeout(550); check('隐藏窗口取消迟到导航', (await current(hidePage)).id === 'source'); await hidePage.close();
      const narrowPage = await pageFor(softwareUrl + '?theme=dark', { width: 390, height: 844 }); await ready(narrowPage);
      check('软件390深色无整页横溢', await narrowPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await shot(narrowPage, 'dark-narrow'); await narrowPage.close();
    }
    await page.close();
  }
} catch (e) { errors.push(String(e.stack ?? e)); console.error(e); }
finally {
  check('无页面异常／非本地请求', errors.length === 0, errors);
  writeFileSync(join(out, 'results.json'), JSON.stringify({ time: new Date().toISOString(), phase, kind: designOnly ? '设计合成稿' : '真实Reader/Worker + 合成IPC（非真实Tauri或用户库）', checks, errors, screenshots: shots }, null, 2));
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
process.exitCode = checks.some(item => !item.passed) ? 1 : 0;
