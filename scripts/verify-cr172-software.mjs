// CR-172 正式软件组件与视觉验证（FEAT-009 / STORY-238）：
// 用 Vite 开发服务器直接挂载真实 src/modules/knowledge/MarkdownContent.tsx（真实 Worker、DOMPurify、懒加载 KaTeX / Mermaid / 代码词法器），
// 在 Edge Headless 中核验 AC-STORY-238-01～08 的正式实现（非原型）。
import assert from 'node:assert/strict';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pwPath = [
  'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright',
  resolve('node_modules/playwright'),
].find(existsSync);
assert.ok(pwPath, 'Playwright must exist');
const { chromium } = require(pwPath);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const root = process.cwd();
const outDir = resolve('docs/Test/screenshots/cr172-software');
const labDir = resolve('docs/tmp/cr172-software-browser');
try { rmSync(outDir, { recursive: true, force: true }); } catch { /* old shots */ }
mkdirSync(outDir, { recursive: true });
mkdirSync(labDir, { recursive: true });

const shellCss = `
:root{--font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;--mono:ui-monospace,"Cascadia Mono",Consolas,monospace;--bg:#f4f6f9;--surface:#fff;--surface-2:#f5f7fa;--surface-3:#ebeef4;--ink:#1d222b;--ink-2:#475263;--muted:#768091;--muted-2:#a4abb5;--line:#e2e7ef;--line-soft:#edf0f5;--line-strong:#cbd3e0;--primary:#2563eb;--primary-soft:#eaf1ff;--primary-line:#bfd4fe;--teal:#0b7d70;--teal-soft:#e6f6f3;--teal-line:#a7e3d9;--violet:#6d55d8;--warning:#b76a00;--warning-soft:#fff6e5;--warning-line:#f6d598;--success:#168a4d;--danger:#d93b3b;--danger-soft:#ffefef;color-scheme:light}
html[data-theme="dark"]{--bg:#13161b;--surface:#191d24;--surface-2:#20252e;--surface-3:#29303c;--ink:#e8ecf3;--ink-2:#bdc5d3;--muted:#8b95a5;--muted-2:#7d8794;--line:#2b323e;--line-soft:#232933;--line-strong:#3b4454;--primary:#5e90ff;--primary-soft:#1d2a46;--primary-line:#314b7e;--teal:#4fd1c5;--teal-soft:#162e2d;--teal-line:#265652;--violet:#b4a3ff;--warning:#eab053;--warning-soft:#2d2314;--warning-line:#5e451d;--success:#4ccb83;--danger:#f5736e;--danger-soft:#311a1c;color-scheme:dark}
*{box-sizing:border-box}html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink);font-family:var(--font);font-size:14px;line-height:1.7}
.cr172-shell{height:100%;display:grid;grid-template-columns:minmax(0,1fr) 224px}
.cr172-main{min-width:0;min-height:0;overflow-y:auto;background:var(--surface)}
.cr172-main .cr084-markdown{max-width:840px;margin:0 auto;padding:28px 36px 80px}
.cr172-main .kb-content p{margin:10px 0}.cr172-main .kb-content h1{font-size:26px;line-height:1.4;font-weight:680;margin:0 0 16px}.cr172-main .kb-content h2{font-size:19px;line-height:1.45;font-weight:650;margin:28px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line-soft)}.cr172-main .kb-content h3{font-size:16px;margin:20px 0 8px}
.cr172-main .kb-content pre{background:var(--surface-2);border:1px solid var(--line);border-radius:6px;padding:14px;overflow:auto}
.cr172-main .kb-content code{font-family:var(--mono);font-size:12.5px;background:var(--surface-3);padding:1px 5px;border-radius:4px}.cr172-main .kb-content pre code{background:transparent;padding:0}
.cr172-main .kb-content table{border-collapse:collapse;width:100%}.cr172-main .kb-content th,.cr172-main .kb-content td{border:1px solid var(--line);padding:6px 10px}
#toc-panel{border-left:1px solid var(--line);background:var(--surface);padding:14px 10px;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
#toc-panel button{border:0;background:transparent;text-align:left;font-size:12px;color:var(--muted);padding:5px 8px;border-radius:5px}
.cr172-main .cr084-markdown-tools,.cr172-main .cr084-markdown-coverage{padding:5px 12px;color:var(--muted);font-size:12px}
@media(max-width:760px){.cr172-shell{grid-template-columns:minmax(0,1fr)}#toc-panel{display:none}.cr172-main .cr084-markdown{padding:18px 14px 60px}}
`;

writeFileSync(join(labDir, 'index.html'), `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CR-172 软件验证</title><style>${shellCss}</style></head><body><div id="root"></div><script type="module" src="/scripts/cr172-software-harness.tsx"></script></body></html>`, 'utf8');

const buildDir = resolve('docs/tmp/cr172-software-build');
mkdirSync(buildDir, { recursive: true });
writeFileSync(join(buildDir, 'index.html'), readFileSync(join(labDir, 'index.html'), 'utf8'), 'utf8');
await build({
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { '@': resolve('src') } },
  logLevel: 'error',
  build: { outDir: buildDir, emptyOutDir: true, rollupOptions: { input: join(buildDir, 'index.html') }, chunkSizeWarningLimit: 2000 },
});
const server = createHttpServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (pathname === '/favicon.ico') { res.writeHead(204).end(); return; }
    const full = resolve(buildDir, '.' + pathname);
    if (!full.startsWith(buildDir)) { res.writeHead(403).end(); return; }
    const body = readFileSync(full);
    const ct = full.endsWith('.js') ? 'text/javascript; charset=utf-8' : full.endsWith('.css') ? 'text/css; charset=utf-8' : full.endsWith('.woff2') ? 'font/woff2' : full.endsWith('.woff') ? 'font/woff' : full.endsWith('.ttf') ? 'font/ttf' : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': ct });
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;
const pageUrl = `${baseUrl}/docs/tmp/cr172-software-build/index.html`;

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [];
const errors = [];
const shots = [];
function check(name, cond, detail = '') { assert.ok(cond, `FAIL: ${name}${detail ? ` (${detail})` : ''}`); checks.push({ name, passed: true, detail }); }
async function shot(page, name) { await page.screenshot({ path: join(outDir, name) }); shots.push(name); }

async function newPage(viewport, query) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__cr172Copied = text; } } });
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(pageUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.cr084-markdown', { timeout: 60000 });
  return page;
}

async function waitReady(page) {
  try {
    await page.waitForFunction(() => document.querySelectorAll('.kb-md-diagram[data-md-diagram-state="rendered"]').length >= 2
      && document.querySelectorAll('.kb-md-math-inline[data-md-math-ready="1"]').length >= 4
      && document.querySelector('.kb-md-math-block[data-md-math-ready="1"]') !== null, null, { timeout: 60000 });
  } catch (e) {
    const snapshot = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 2000),
      diagrams: [...document.querySelectorAll('.kb-md-diagram')].map(d => ({ state: d.getAttribute('data-md-diagram-state'), theme: d.getAttribute('data-md-diagram-theme'), err: d.querySelector('[data-md-diagram-error]')?.textContent })),
      math: document.querySelectorAll('[data-md-math]').length, ready: document.querySelectorAll('[data-md-math-ready]').length,
      failed: document.querySelectorAll('[data-md-math-failed]').length,
      blocks: document.querySelectorAll('.kp-markdown-block').length,
    })).catch(err => ({ evalError: String(err) }));
    console.log('WAITREADY_DEBUG', JSON.stringify(snapshot));
    console.log('ERRORS', JSON.stringify(errors));
    throw e;
  }
}

try {
  // ============ 1. 1440×900 浅色 ready：全 8 类语法正式实现 ============
  const page = await newPage({ width: 1440, height: 900 }, '?scene=ready&theme=light');
  await waitReady(page);

  const basics = await page.evaluate(() => ({
    designVersion: document.querySelector('.cr084-markdown')?.getAttribute('data-design-version'),
    frontmatter: !!document.querySelector('[data-md-frontmatter]') && document.querySelector('[data-md-frontmatter]').offsetParent !== null,
    fmHeadings: document.querySelectorAll('[data-md-frontmatter] h1,[data-md-frontmatter] h2,[data-md-frontmatter] h3').length,
    toc: [...document.querySelectorAll('#toc-panel button')].map(b => b.textContent),
    tocPolluted: [...document.querySelectorAll('#toc-panel button')].some(b => b.textContent.includes('ARCH-KB-042') || b.textContent.includes('tags')),
    diagrams: document.querySelectorAll('.kb-md-diagram[data-md-diagram-state="rendered"]').length,
    diagramSvgWidths: [...document.querySelectorAll('.kb-md-diagram-stage svg')].map(s => Math.round(s.getBoundingClientRect().width)),
  }));
  check('真实 MarkdownContent 挂载成功（保留 data-design-version=UI-CR112-v2）', basics.designVersion === 'UI-CR112-v2');
  check('YAML Frontmatter 渲染为属性栏且 0 个 h1~h3、右侧 TOC 仅 6 个真实章节不污染', basics.frontmatter && basics.fmHeadings === 0 && basics.toc.length === 6 && !basics.tocPolluted, JSON.stringify(basics));
  check('2 幅 Mermaid 图（flowchart + sequence）真实渲染为 SVG 并具有可见宽度', basics.diagrams === 2 && basics.diagramSvgWidths.every(w => w > 100), JSON.stringify(basics.diagramSvgWidths));

  await shot(page, '01-1440-light-ready-top.png');
  await page.evaluate(() => document.querySelectorAll('.kw-markdown h2')[2]?.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200);
  await shot(page, '02-1440-light-ready-math.png');
  await page.evaluate(() => document.querySelectorAll('.kw-markdown h2')[4]?.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200);
  await shot(page, '03-1440-light-ready-code-footnotes.png');
  await page.evaluate(() => document.querySelector('.cr172-main').scrollTop = 0);

  const mathCheck = await page.evaluate(() => {
    const inline = [...document.querySelectorAll('.kb-md-math-inline')];
    const ready = inline.filter(e => e.getAttribute('data-md-math-ready') === '1');
    const block = document.querySelectorAll('.kb-md-math-block[data-md-math-ready="1"]');
    const katexEls = document.querySelectorAll('.kb-md-math-inline .katex, .kb-md-math-block .katex');
    const bodyText = document.querySelector('.kw-markdown')?.innerText ?? '';
    return {
      inlineCount: inline.length, inlineReady: ready.length, blockCount: block.length,
      katex: katexEls.length, hasCurrency: bodyText.includes('$100 ~ $200'), hasPath: document.querySelector('.kw-markdown code')?.textContent === '$PATH',
      emFromMath: [...document.querySelectorAll('.kw-markdown em')].some(e => (e.textContent || '').includes('fts')),
    };
  });
  check('4+ 行内与 1 块级 LaTeX 公式经真实 KaTeX 渲染（.katex 存在），下标 _ 未变斜体，$100 ~ $200 与 `$PATH` 保持原样', mathCheck.inlineReady >= 4 && mathCheck.blockCount === 1 && mathCheck.katex >= 5 && mathCheck.hasCurrency && mathCheck.hasPath && !mathCheck.emFromMath, JSON.stringify(mathCheck));

  const extCheck = await page.evaluate(() => ({
    callouts: document.querySelectorAll('.kb-md-callout').length,
    leakedRaw: document.body.innerText.includes('[!TIP]') || document.body.innerText.includes('[!WARNING]'),
    detailsBefore: document.querySelector('details.kb-md-callout')?.open,
    marks: [...document.querySelectorAll('mark.kb-md-mark')].map(m => m.textContent),
    taskDisabled: [...document.querySelectorAll('.kw-markdown input[type=checkbox]')].every(i => i.disabled),
    taskCount: document.querySelectorAll('.kw-markdown input[type=checkbox]').length,
    codeBlocks: document.querySelectorAll('.kb-md-code-block').length,
    codeTokens: document.querySelectorAll('.kb-md-code-block [class*="kd-tok-"]').length,
    footnoteItems: document.querySelectorAll('.kb-footnotes li').length,
    fn1: !!document.getElementById('kb-fn-1'), fnref1: !!document.getElementById('kb-fnref-1'),
    fnHref: document.querySelector('sup.kb-fn-ref a')?.getAttribute('href'),
    selfAnchor: (() => { const a = document.querySelector('a.kb-self-anchor'); return a ? { href: a.getAttribute('href'), exists: !!document.querySelector(a.getAttribute('href')) } : null; })(),
    resolved: document.querySelector('a.kw-link[data-state="resolved"]')?.textContent,
    embed: document.querySelector('.kb-md-embed-image') ? { src: document.querySelector('.kb-md-embed-image').getAttribute('src')?.slice(0, 22), width: document.querySelector('.kb-md-embed-image').getAttribute('data-md-width') } : null,
    footnoteBackref: document.querySelector('.kb-fn-backref')?.getAttribute('href'),
  }));
  check('Callout 提示块 2 个（折叠卡初始关闭）、无裸露 [!TYPE]、==高亮==、只读任务框 disabled、脚注双向锚点存在', extCheck.callouts === 2 && !extCheck.leakedRaw && extCheck.detailsBefore === false && extCheck.marks.includes('倒数秩融合（RRF）') && extCheck.taskDisabled && extCheck.taskCount === 2 && extCheck.footnoteItems === 2 && extCheck.fn1 && extCheck.fnref1 && extCheck.fnHref === '#kb-fn-1' && extCheck.footnoteBackref === '#kb-fnref-1', JSON.stringify(extCheck));
  check('Obsidian 自锚点 href 指向真实标题 id，resolved 双链保留，内嵌图用 data-md-source 加载并按 data-md-width=560 源尺寸', !!extCheck.selfAnchor && extCheck.selfAnchor.exists && extCheck.resolved === '向量索引规范' && !!extCheck.embed && extCheck.embed.width === '560', JSON.stringify(extCheck));
  check('围栏代码块经真实 CodeMirror 词法器着色（>=8 个 kd-tok-* span）', extCheck.codeBlocks === 1 && extCheck.codeTokens >= 8, JSON.stringify({ tokens: extCheck.codeTokens }));

  // 折叠 Callout 交互
  await page.locator('details.kb-md-callout > summary').click();
  check('折叠 Callout 点击 summary 可展开', await page.locator('details.kb-md-callout').evaluate(el => el.open));

  // 图表图/码切换
  await page.locator('[data-md-diagram-mode="code"]').first().click();
  const toggled = await page.evaluate(() => { const c = document.querySelector('.kb-md-diagram'); return { stageHidden: c.querySelector('.kb-md-diagram-stage').hidden, srcVisible: !c.querySelector('.kb-md-diagram-source').hidden, selected: c.querySelector('[data-md-diagram-mode="code"]').getAttribute('aria-selected') }; });
  check('Mermaid 图表卡片「图形 / 源码」切换生效（源文本显示、图形隐藏）', toggled.stageHidden && toggled.srcVisible && toggled.selected === 'true', JSON.stringify(toggled));
  await page.locator('[data-md-diagram-mode="graph"]').first().click();

  // 放大灯箱 + 缩放 + Escape
  await page.locator('[data-md-diagram-zoom]').first().click();
  const zoomOpen = await page.evaluate(() => !!document.querySelector('.kb-md-zoom-backdrop') && document.querySelectorAll('.kb-md-zoom-canvas svg').length === 1);
  await page.locator('.kb-md-zoom-head button').filter({ hasText: '135%' }).click();
  const zoomScale = await page.evaluate(() => document.querySelector('.kb-md-zoom-canvas').style.transform);
  check('Mermaid 矢量放大灯箱打开后可切换 135% 缩放', zoomOpen && zoomScale.includes('1.35'), zoomScale);
  await shot(page, '04-1440-light-diagram-zoom.png');
  await page.keyboard.press('Escape');
  check('Escape 键可关闭放大灯箱', await page.evaluate(() => !document.querySelector('.kb-md-zoom-backdrop')));

  // 复制按钮（navigator.clipboard 已由 init script 捕获）
  await page.locator('[data-md-code-copy]').click();
  const copied = await page.evaluate(() => window.__cr172Copied ?? '');
  check('围栏代码块「复制」按钮把纯代码文本写入剪贴板并提示「已复制」', copied.includes('pub fn rrf_score') && await page.locator('[data-md-code-copy]').textContent() === '已复制');

  // 脚注返回 & 自锚点点击冒烟
  await page.locator('a.kb-self-anchor').click();
  await page.waitForTimeout(120);
  check('本页自锚点点击可滚动定位（scrollTop 增加）', await page.evaluate(() => document.querySelector('.cr172-main').scrollTop > 0));

  // 反向链接点击回调
  await page.evaluate(() => document.querySelector('.cr172-main').scrollTop = 0);
  await page.locator('a.kw-link[data-state="resolved"]').click();
  check('已有双链点击回调仍工作（link-click 输出）', (await page.locator('#link-click').textContent()) === '向量索引规范');

  // 编辑往返无损：importMarkdown 把扩展语法保护原样且 serialize 相同
  const roundtrip = JSON.parse(await page.locator('#roundtrip-json').textContent() || '{}');
  check('排版编辑 importMarkdown 仍保护扩展语法且 serialize 逐字节无改（hasProtected + same）', roundtrip.hasProtected === true && roundtrip.same === true, JSON.stringify(roundtrip));

  // ============ 2. 深色主题：Mermaid 图自动重渲染为深色主题 ============
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForFunction(() => document.querySelectorAll('.kb-md-diagram[data-md-diagram-theme="dark"][data-md-diagram-state="rendered"]').length >= 2, null, { timeout: 30000 });
  const darkState = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, states: [...document.querySelectorAll('.kb-md-diagram')].map(d => d.getAttribute('data-md-diagram-state')), mathReady: document.querySelectorAll('.kb-md-math-inline[data-md-math-ready="1"]').length }));
  check('切换 data-theme=dark 后 2 幅 Mermaid 图自动按深色主题重渲染且数学公式保持', darkState.theme === 'dark' && darkState.states.every(s => s === 'rendered') && darkState.mathReady >= 4, JSON.stringify(darkState));
  await shot(page, '05-1440-dark-ready.png');
  await page.context().close();

  // ============ 3. 单图/单公式错误局部降级（scene=syntax-error） ============
  const pageErr = await newPage({ width: 1440, height: 900 }, '?scene=syntax-error&theme=light');
  await pageErr.waitForFunction(() => document.querySelectorAll('.kb-md-diagram[data-md-diagram-state="error"]').length >= 1 && document.querySelectorAll('.kb-md-diagram[data-md-diagram-state="rendered"]').length >= 1 && document.querySelectorAll('[data-md-math-failed]').length >= 1, null, { timeout: 60000 });
  const errCheck = await pageErr.evaluate(() => {
    const errCard = document.querySelector('.kb-md-diagram[data-md-diagram-state="error"]');
    const errText = errCard?.querySelector('[data-md-diagram-error]')?.textContent ?? '';
    const rendered = document.querySelectorAll('.kb-md-diagram[data-md-diagram-state="rendered"]').length;
    const failed = document.querySelectorAll('[data-md-math-failed]').length;
    const blockOk = document.querySelectorAll('.kb-md-math-block[data-md-math-ready="1"]').length;
    return { errText, errHidden: errCard?.querySelector('[data-md-diagram-error]')?.hidden, rendered, failed, blockOk, wholeFallback: document.querySelector('.cr084-markdown')?.getAttribute('data-reading-mode') };
  });
  check('单图语法错误仅该卡片降级（错误文本显示），另一幅图与块级公式仍正常，全文未回退原文', errCheck.errText.length > 0 && errCheck.errHidden === false && errCheck.rendered >= 1 && errCheck.failed >= 1 && errCheck.blockOk >= 1 && errCheck.wholeFallback === 'reading', JSON.stringify(errCheck));
  await shot(pageErr, '06-1440-light-syntax-error-isolation.png');
  await pageErr.context().close();

  // ============ 4. XSS 防护（scene=xss） ============
  const pageXss = await newPage({ width: 1440, height: 900 }, '?scene=xss&theme=light');
  await pageXss.waitForTimeout(2500);
  const xss = await pageXss.evaluate(() => ({
    scriptsInMain: document.querySelectorAll('#cr172-main script').length,
    onAttrs: document.querySelectorAll('#cr172-main [onload],#cr172-main [onerror],#cr172-main [onclick]').length,
    jsHref: document.querySelectorAll('#cr172-main a[href^="javascript:"],#cr172-main a[href*="javascript:"]').length,
    hasForeignObject: document.querySelectorAll('#cr172-main foreignObject').length,
    bodyHasJs: document.body.innerText.includes('javascript:alert(1)') ? 'text' : 'no-text',
  }));
  check('恶意 Mermaid click / LaTeX \\href / \\htmlStyle 均未产生 script、on* 属性、javascript: 链接或 foreignObject', xss.scriptsInMain === 0 && xss.onAttrs === 0 && xss.jsHref === 0 && xss.hasForeignObject === 0, JSON.stringify(xss));
  await pageXss.context().close();

  // ============ 5. 390×844 窄屏零溢出 ============
  const page390 = await newPage({ width: 390, height: 844 }, '?scene=ready&theme=dark');
  await waitReady(page390);
  const narrow = await page390.evaluate(() => ({ overflow: document.documentElement.scrollWidth > window.innerWidth, sw: document.documentElement.scrollWidth, iw: window.innerWidth, svgFit: document.querySelector('.kb-md-diagram-stage svg').getBoundingClientRect().width <= document.querySelector('.kb-md-diagram').getBoundingClientRect().width }));
  check('390×844 窄屏正式组件无横向溢出，Mermaid SVG 在卡片内自适应', !narrow.overflow && narrow.svgFit, JSON.stringify(narrow));
  await shot(page390, '07-390-dark-narrow.png');
  await page390.context().close();

  check('全程 0 页面脚本异常、0 console.error', errors.length === 0, JSON.stringify(errors));

  const summary = { cr: 'CR-172', story: 'STORY-238', feature: 'FEAT-009', kind: 'software-component', executedAt: '2026-12-18', totalChecks: checks.length, passedChecks: checks.length, failedChecks: 0, pageErrors: errors, screenshots: shots.map(s => `docs/Test/screenshots/cr172-software/${s}`), checks };
  writeFileSync(resolve('docs/Test/cr172-software-results.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`PASS: ${checks.length}/${checks.length} checks, ${shots.length} screenshots, 0 errors.`);
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
  try { rmSync(buildDir, { recursive: true, force: true }); } catch { /* transient build output */ }
}
