import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NESTCRAFT_TEST_PLAYWRIGHT || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const port = 9591, address = `http://127.0.0.1:${port}`;
const base = mkdtempSync(join(tmpdir(), 'nestcraft-cr111-reader-visual-'));
const output = resolve('docs/Test/screenshots/cr111-reader-visual');
mkdirSync(output, { recursive: true });
for (const folder of ['roaming', 'local']) mkdirSync(join(base, folder));
const exe = join(base, 'agent-workbench.exe');
copyFileSync(resolve('src-tauri/target/debug/agent-workbench.exe'), exe);
const sha = value => createHash('sha256').update(value).digest('hex');
const pause = ms => new Promise(done => setTimeout(done, ms));
const checks = [], pairs = [], errors = [];
const child = spawn(exe, [], { cwd: base, windowsHide: true, stdio: 'ignore', env: { ...process.env,
  APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), TAURI_SMOKE: '1', WEBVIEW2_USER_DATA_FOLDER: join(base, 'webview2'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
} });

// These four originals transcribe prototype.js:initial and review-cr111.js:documents.
const fixtures = {
  '产品计划.md': `# 产品计划

把知识整理成可持续更新的文档，让计划、讨论和执行保持同步。

> 点击右上角「编辑」，就在这张文档里修改，停笔后自动保存。

## 本周目标

- 整理现有资料，补全产品说明。
- 对齐里程碑和负责人，明确交付时间。
- 将常见问题沉淀为团队知识。

- [ ] 完成需求评审
- [x] 收集使用反馈

## 排期与分工

| 事项 | 负责人 | 状态 |
| --- | --- | --- |
| 资料整理 | 产品团队 | 进行中 |
| 交互验证 | 设计团队 | 待评审 |
| 回归检查 | 研发团队 | 待安排 |

## 补充说明

选中文字可以调整格式，也可以使用上方工具栏。表格单元格和列表都能就地编辑。

\`\`\`js
const knowledge = { title: '产品计划', local: true };
console.log(knowledge);
\`\`\`

文档保存在知识库的 \`.md\` 文件中。
`,
  '发布检查.md': '# 发布检查\n\n## 发布前检查\n\n按《产品计划》的排期与分工执行发布前检查。\n\n合成显式链接：[[产品计划#排期与分工]]。\n',
  '验收清单.md': '# 验收清单\n\n## 需求核对\n\n按《产品计划》的本周目标逐项核对交付范围。\n\n合成显式链接：[[产品计划#本周目标]]。\n',
  '技术架构.md': '# 技术架构\n\n## 知识处理\n\n栖造提供知识库。知识库包含全文索引。文档解析为全文索引提供正文。实体关系图谱从文档解析结果中抽取关系。\n\n这是合成演示正文，没有任何双链或文档引用。\n',
};
const empty = '这是一篇没有章节标题的合成文档。';
const long = Array.from({ length: 140 }, (_, index) => ({ title: `滚动检查 ${index + 1}`, text: '这段合成正文用来核对长目录和正文各自滚动。' }));
const longText = long.map(x => `## ${x.title}\n\n${x.text}`).join('\n\n');
const longName = (width, color) => `长目录-${width}${color === 'dark' ? '深色' : '浅色'}.md`;
const samples = { ...fixtures, '无标题.md': empty, '长目录.md': longText, [longName(1440, 'dark')]: longText, [longName(390, 'light')]: longText, [longName(390, 'dark')]: longText };
const idByDoc = { '产品计划.md': 'markdown', '发布检查.md': 'release', '验收清单.md': 'acceptance', '技术架构.md': 'architecture' };
const check = (name, value, detail) => { checks.push({ name, ok: !!value, detail }); console.log(value ? 'PASS' : 'FAIL', name); };
const wait = (page, predicate, arg) => page.waitForFunction(predicate, arg, { timeout: 8000 });
const now = page => page.evaluate(() => document.readyState);
let appBrowser, designBrowser, app, design, cdp, libraryId;

try {
  for (let n = 0; n < 120; n++) {
    try { if ((await fetch(address + '/json/list')).ok) break; } catch {}
    await pause(200);
  }
  appBrowser = await chromium.connectOverCDP(address, { timeout: 6000 });
  const context = appBrowser.contexts()[0];
  app = context.pages()[0]; cdp = await context.newCDPSession(app);
  designBrowser = await chromium.launch({ headless: true, channel: 'msedge', args: ['--disable-gpu'], ignoreDefaultArgs: ['--hide-scrollbars'] });
  design = await designBrowser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  app.on('pageerror', error => errors.push('software: ' + error.message));
  design.on('pageerror', error => errors.push('design: ' + error.message));
  const invoke = (command, args) => app.evaluate(([cmd, params]) => window.__TAURI_INTERNALS__.invoke(cmd, params), [command, args]);
  await app.locator('.nav-item').first().waitFor();
  for (let n = 0; ; n++) {
    try { libraryId = await invoke('kb_create_library', { name: '产品知识库' }); break; }
    catch (error) { if (n === 5 || !String(error).includes('locked')) throw error; await pause(500); }
  }
  const root = (await invoke('kb_list')).find(item => item.id === libraryId).sourceRef;
  for (const [name, content] of Object.entries(samples)) writeFileSync(join(root, name), content);
  await invoke('kb_scan', { id: libraryId });
  const scan = await invoke('kb_scan_start', { libraryId, parentId: '' });
  for (let n = 0; n < 100; n++) {
    const state = await invoke('kb_task_status', { libraryId, taskId: scan.id });
    if (state.phase === 'completed') break;
    if (state.phase === 'failed' || n === 99) throw new Error(state.error ?? '合成目录盘点超时');
    await pause(100);
  }
  await invoke('kb_links_rebuild', { libraryId });
  const listing = await invoke('kb_list_children', { libraryId, parentId: '', limit: 100, requestId: crypto.randomUUID() });
  const productId = listing.items.find(entry => entry.relativeUri === '产品计划.md').noteId;
  await app.reload();
  await app.locator('.nav-item').filter({ hasText: '知识库' }).click();
  await app.locator('.kb-card').filter({ hasText: '产品知识库' }).getByRole('button', { name: '进入', exact: true }).click();
  await app.locator('.knowledge-workspace').waitFor();

  const openDesign = name => design.evaluate(docId => {
    window.kbReview.openDocument(docId);
    if (innerWidth <= 640) document.getElementById('left-close').click();
    const outline = document.querySelector('.reading-body > .toc');
    if ((getComputedStyle(outline).display !== 'none') !== (innerWidth > 640)) document.getElementById('toc-toggle').click();
  }, idByDoc[name]);
  const openApp = async name => {
    const item = app.locator('.kp-tree-label').getByText(name, { exact: true });
    // Programmatic activation keeps the current pane layout and does not add focus rings to evidence.
    if (!await item.count()) {
      await app.locator('.kw-document-head button[aria-controls^="kb-tree-"]').evaluate(el => {
        if (el.getAttribute('aria-expanded') !== 'true') el.click();
      }).catch(() => {});
    }
    for (let retry = 0; ; retry++) {
      try { await item.waitFor({ state: 'attached', timeout: 5000 }); break; }
      catch {
        const treeError = app.locator('.kp-tree-status').filter({ hasText: 'BUSY_RETRY' });
        if (retry >= 2 || !(await treeError.count())) throw new Error(`隔离树未加载 ${name}：${(await app.locator('.knowledge-workspace').innerText()).slice(0, 650)}`);
        console.log('RETRY 隔离树前台任务繁忙，点击真实重试按钮');
        await treeError.getByRole('button', { name: '重试' }).evaluate(el => el.click());
      }
    }
    await item.evaluate(element => element.click());
    await wait(app, target => document.querySelector('.kb-head-name')?.textContent === target && document.querySelector('.kw-scroll [aria-busy=false]'), name);
    await app.evaluate(() => {
      for (const pane of ['kb-tree-', 'kb-toc-']) {
        const toggle = document.querySelector(`.kw-document-head button[aria-controls^="${pane}"]`);
        if (toggle && (toggle.getAttribute('aria-expanded') === 'true') !== (innerWidth > 640)) toggle.click();
      }
    });
  };
  const open = async name => { await openDesign(name); await openApp(name); };
  const stateDesign = value => design.locator('#reference-scene').selectOption(value);
  const top = (page, selector, position) => page.locator(selector).evaluate((el, top) => { el.scrollTop = top === 'end' ? el.scrollHeight : top; }, position);
  const scrollEnd = async () => { await Promise.all([top(design, '#scroll', 'end'), top(app, '.kw-scroll', 'end')]); await pause(820); };
  const setMode = async (editing) => {
    await design.locator(editing ? '#mode-edit' : '#mode-read').evaluate(el => el.click());
    await app.locator('.kb-mode-tabs button').nth(editing ? 1 : 0).evaluate(el => el.click());
    await app.locator(editing ? '.ProseMirror[contenteditable=true]' : '.kw-markdown').waitFor();
  };
  const snap = async (scenario, viewport, theme, note) => {
    const name = `${viewport.width}-${theme}-${scenario}`;
    const expected = join(output, name + '-design.png'), actual = join(output, name + '-software.png');
    await Promise.all([design.screenshot({ path: expected, timeout: 7000 }), cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }).then(image => writeFileSync(actual, Buffer.from(image.data, 'base64')))]);
    const dims = await Promise.all([design, app].map(page => page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])));
    if (dims.some(([w, h, scale]) => w !== viewport.width || h !== viewport.height || Math.abs(scale - 1) > 1e-6)) throw new Error(`${name} evidence viewport mismatch: ${JSON.stringify(dims)}`);
    pairs.push({ scenario, viewport, theme, design: expected, software: actual, note });
  };
  const desktop = { width: 1440, height: 900 };
  const size = async viewport => { await Promise.all([design.setViewportSize(viewport), cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false })]); await pause(120); };
  const theme = async value => { await Promise.all([design, app].map(page => page.evaluate(value => { document.documentElement.dataset.theme = value; }, value))); };
  const ref = app.locator('.kw-references-card');
  const softwareOutline = '.kw-sidebar-scroll';
  const waitSources = () => wait(app, () => {
    const positions = [...document.querySelectorAll('.kw-reference-position')].map(x => x.textContent);
    return positions.some(x => x.includes('发布检查.md › 发布前检查')) && positions.some(x => x.includes('验收清单.md › 需求核对'));
  });
  const state = (page, selector) => page.locator(selector).evaluate(el => ({ position: el.scrollTop, width: el.clientWidth, active: el.classList.contains('scrollbar-active') }));
  const designEntry = pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href + '?design=knowledge-inline-markdown';
  await design.goto(designEntry);
  await wait(design, () => !!window.kbReview);
  check('原型固定入口与有效版本', design.url().includes('knowledge-inline-markdown') && ['UI-CR111-v2', 'UI-CR111-v3', 'UI-CR111-v4'].includes(await design.locator('.head').getAttribute('data-design-version')));
  await open('产品计划.md');
  await wait(app, () => document.querySelectorAll('.kw-reference-row').length === 2);
  await waitSources();
  check('引用行核验的是来源章节，非目标章节，摘录显示可读链接', !(await ref.innerText()).includes('[['));
  const headings = async (page, selector) => page.locator(selector + ' h1,' + selector + ' h2').allTextContents();
  check('两侧产品计划原文标题同源', JSON.stringify(await headings(design, '#editor')) === JSON.stringify(await headings(app, '.kw-markdown')));
  for (const viewport of [desktop, { width: 900, height: 800 }, { width: 390, height: 844 }]) {
    await size(viewport);
    for (const color of ['light', 'dark']) {
      await theme(color);
      await open('产品计划.md'); await setMode(false);
      await waitSources();
      if (color === 'dark' && viewport.width > 640) check(`${viewport.width} 深色目录文件树及控件应用主题`, await app.evaluate(() => {
        const colors = ['.kp-tree-viewport', '.choice-space-select', '.wiki-page-footer'].map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor);
        return colors.every(color => (color.match(/\d+/g) ?? []).slice(0, 3).every(component => Number(component) < 110));
      }));
      await Promise.all([top(design, '#scroll', 0), top(app, '.kw-scroll', 0)]);
      await pause(820); await snap('reading', viewport, color, '相同产品计划文档，实际宿主壳保留');
      await scrollEnd(); await snap('references', viewport, color, '相同两条真实双链来源文档');
      await setMode(true); await Promise.all([top(design, '#scroll', 0), top(app, '.kw-scroll', 0)]); await pause(820);
      await snap('editing', viewport, color, '同正文，仅切编辑选择');
      await setMode(false); await open('技术架构.md');
      await scrollEnd(); await snap('no-references', viewport, color, '技术架构无显式引用');
      check(`${viewport.width}/${color} 零引用与无页面横溢`, (await ref.innerText()).includes('暂无文档引用本文') && (await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
      if (viewport.width === 390) {
        await open('产品计划.md');
        await design.locator('#toc-toggle').evaluate(el => el.click());
        await app.locator('.kw-document-head button[aria-controls^="kb-toc-"]').evaluate(el => el.click());
        await app.locator('.kw-sidebar-scroll').getByRole('button', { name: '本周目标' }).waitFor();
        await snap('outline-open', viewport, color, '同为正文目录展开状态');
        await design.locator('#sidebar-close').evaluate(el => el.click());
        await app.locator('.kw-document-head button[aria-controls^="kb-toc-"]').evaluate(el => el.click());
      }
    }
  }
  await size(desktop); await theme('light'); await open('产品计划.md');
  await wait(app, () => document.querySelectorAll('.kw-reference-row').length === 2);
  await waitSources();
  await design.locator('[data-reference-source=release]').evaluate(el => el.click());
  await app.locator('.kw-reference-row').filter({ hasText: '发布检查.md' }).evaluate(el => el.click());
  await wait(app, () => !!document.querySelector('.kw-reference-target'));
  await snap('source', desktop, 'light', '同一发布检查来源；定位具体段落差异需目视判定');

  const held = await app.evaluate(() => {
    window.__readerVisualFetch = window.fetch;
    window.__readerVisualMode = 'none'; window.__readerVisualHits = 0;
    window.fetch = (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (url.hostname !== 'ipc.localhost' || url.pathname !== '/kb_links_backlinks' || window.__readerVisualMode === 'none') return window.__readerVisualFetch(input, init);
      window.__readerVisualHits++;
      if (window.__readerVisualMode === 'loading') return new Promise(resolve => { window.__releaseReaderVisual = () => resolve(window.__readerVisualFetch(input, init)); });
      return Promise.resolve(new Response(JSON.stringify('合成读取失败'), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'error' } }));
    };
    return typeof window.__readerVisualFetch === 'function';
  });
  check('故障包装已安装', held);
  await app.evaluate(() => { window.__readerVisualMode = 'loading'; });
  await open('产品计划.md'); await stateDesign('loading');
  await wait(app, () => window.__readerVisualHits > 0 && document.querySelector('.kw-references-card[aria-busy=true]'));
  await scrollEnd(); await snap('reference-loading', desktop, 'light', '软件真实请求已被明确延迟，正文已加载');
  await app.evaluate(() => { window.__readerVisualMode = 'none'; window.__releaseReaderVisual(); });
  await wait(app, () => document.querySelectorAll('.kw-reference-row').length === 2);
  await open('技术架构.md');
  await app.evaluate(() => { window.__readerVisualMode = 'error'; });
  const rejected = await invoke('kb_links_backlinks', { libraryId, noteId: productId }).then(() => false, error => String(error).includes('合成读取失败'));
  await open('产品计划.md'); await stateDesign('error');
  await wait(app, () => window.__readerVisualHits >= 3 && document.querySelector('.kw-references-card [role=alert]')?.textContent.includes('合成读取失败'));
  check('引用加载与失败注入命中实际IPC', rejected);
  await scrollEnd(); await snap('reference-error', desktop, 'light', '软件IPC实际拒绝，原型模拟失败');
  await app.evaluate(() => { window.fetch = window.__readerVisualFetch; });
  await Promise.all([design.locator('#reference-retry').evaluate(el => el.click()), ref.getByRole('button', { name: '重试' }).evaluate(el => el.click())]);
  await wait(app, () => document.querySelectorAll('.kw-reference-row').length === 2);
  await scrollEnd(); await snap('reference-retry', desktop, 'light', '恢复真实IPC后重试');
  await stateDesign('normal');

  const releaseFile = join(root, '发布检查.md');
  try {
    writeFileSync(releaseFile, fixtures['发布检查.md'].replace('[[产品计划#排期与分工]]', '已移除原引用'));
    await openApp('技术架构.md'); await openApp('产品计划.md');
    await wait(app, () => [...document.querySelectorAll('.kw-reference-position')].some(x => x.textContent.includes('验收清单.md › 需求核对')));
    check('索引来源已修改时只保留路径，不猜来源章节', (await ref.locator('.kw-reference-position').allTextContents()).includes('发布检查.md'));
  } finally { writeFileSync(releaseFile, fixtures['发布检查.md']); }

  const extraDesign = async (name, html) => design.evaluate(({ name, html }) => {
    window.kbReview.openDocument('architecture');
    const sample = models.get('architecture'); sample.name = name; sample.html = html; sample.baseline = html;
    show();
  }, { name, html });
  await extraDesign('无标题.md', `<p>${empty}</p>`); await openApp('无标题.md');
  check('无标题时两侧明确显示无目录', (await design.locator('#design-outline-panel').innerText()).includes('此文件没有可用目录。') && (await app.locator(softwareOutline).innerText()).includes('此文件没有可用目录。'));
  await snap('outline-empty', desktop, 'light', '同一无标题合成文档；原型是否显示明确空态需目视判定');
  await extraDesign('长目录.md', long.map(x => `<h2>${x.title}</h2><p>${x.text}</p>`).join('')); await openApp('长目录.md');
  await wait(app, () => !!document.querySelector('.kp-toc-viewport'));
  await snap('outline-long', desktop, 'light', '相同140个标题；原型非虚拟列表，软件虚拟列表');

  async function scrollProof(name, selectors, ancestors, viewport = desktop, color = 'light') {
    const [dSelector, aSelector] = selectors;
    const scrolls = [[design, dSelector], [app, aSelector]];
    const context = `${viewport.width}/${color} ${name}`;
    await Promise.all(scrolls.map(([page, selector]) => top(page, selector, 0))); await pause(820);
    const before = await Promise.all(scrolls.map(([page, selector]) => state(page, selector)));
    for (const [page, selector] of scrolls) {
      const box = await page.locator(selector).boundingBox();
      if (!box) throw new Error(`${name} evidence target is not visible: ${selector}`);
      await page.mouse.move(box.x + 25, box.y + 45);
      await page.locator(selector).evaluate(el => { el.tabIndex = 0; el.focus({ preventScroll: true }); });
    }
    check(`${context} 静止悬停/聚焦不唤醒`, !(await Promise.all(scrolls.map(([page, selector]) => state(page, selector)))).some(x => x.active));
    await snap(`${name}-idle`, viewport, color);
    await Promise.all(scrolls.map(([page, selector]) => top(page, selector, 160))); await pause(95);
    const active = await Promise.all(scrolls.map(([page, selector]) => state(page, selector)));
    check(`${context} 实际滚动显示`, active.every(x => x.active && x.position > 0));
    await snap(`${name}-active`, viewport, color);
    if (ancestors) check(`${context} 不唤醒未滚动祖先/正文`, !(await Promise.all(ancestors.map(([page, selector]) => state(page, selector)))).some(x => x.active));
    await Promise.all(scrolls.map(([page, selector]) => top(page, selector, 310))); await pause(390);
    check(`${context} 连续滚动续时`, (await Promise.all(scrolls.map(([page, selector]) => state(page, selector)))).every(x => x.active));
    await pause(430);
    const stopped = await Promise.all(scrolls.map(([page, selector]) => state(page, selector)));
    check(`${context} 停止隐藏/宽度不变`, stopped.every((x, index) => !x.active && x.width === before[index].width));
    await snap(`${name}-stopped`, viewport, color);
  }
  await scrollProof('toc-scroll', ['#design-outline-panel', '.kp-toc-viewport'], [[app, softwareOutline], [app, '.kw-scroll'], [design, '#scroll']]);
  await scrollProof('body-scroll', ['#scroll', '.kw-scroll'], [[app, softwareOutline], [design, '#design-outline-panel']]);
  await setMode(true);
  const editing = [[design, '#editor'], [app, '.ProseMirror']];
  for (const [page, selector] of editing) {
    await page.locator(selector).evaluate(el => { el.focus(); const range = document.createRange(); range.selectNodeContents(el.querySelector('p') ?? el); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); });
    await page.keyboard.insertText(' 同源草稿');
  }
  const caret = async () => Promise.all(editing.map(([page, selector]) => page.locator(selector).evaluate(el => ({ text: el.innerText.includes('同源草稿'), node: getSelection().anchorNode?.textContent, offset: getSelection().anchorOffset }))));
  const beforeCaret = await caret();
  for (const [page, selector] of [[design, '#scroll'], [app, '.kw-scroll']]) await top(page, selector, 0);
  await pause(820); await snap('edit-scroll-idle', desktop, 'light');
  for (const [page, selector] of [[design, '#scroll'], [app, '.kw-scroll']]) await top(page, selector, 165);
  await pause(110); await snap('edit-scroll-active', desktop, 'light');
  await pause(750); await snap('edit-scroll-stopped', desktop, 'light');
  check('编辑滚动保留真实输入和光标', beforeCaret.every(x => x.text && x.node?.includes('同源草稿')) && JSON.stringify(beforeCaret) === JSON.stringify(await caret()));
  await setMode(false);

  for (const [viewport, color] of [[desktop, 'dark'], [{ width: 390, height: 844 }, 'light'], [{ width: 390, height: 844 }, 'dark']]) {
    await size(viewport); await theme(color);
    const sample = longName(viewport.width, color);
    await extraDesign(sample, long.map(x => `<h2>${x.title}</h2><p>${x.text}</p>`).join('')); await openApp(sample);
    const firstParagraph = await Promise.all([design.locator('#editor p').first().innerText(), app.locator('.kw-markdown p').first().innerText()]);
    check(`${viewport.width}/${color} 动态场景从相同原件开始`, firstParagraph.every(text => text === long[0].text));
    const narrow = viewport.width <= 640;
    const appTocToggle = app.locator('.kw-document-head button[aria-controls^="kb-toc-"]');
    const designTocOpen = value => design.evaluate(open => {
      document.getElementById('left-close').click();
      const panel = document.querySelector('.reading-body > .toc');
      if ((getComputedStyle(panel).display !== 'none') !== open) document.getElementById('toc-toggle').click();
    }, value);
    const appTocOpen = value => appTocToggle.evaluate((el, open) => {
      if ((el.getAttribute('aria-expanded') === 'true') !== open) el.click();
    }, value);
    await designTocOpen(true); await appTocOpen(true);
    check(`${viewport.width}/${color} 长目录用满可用高度，且外层无第二滚动区`, await app.locator('.kp-toc-viewport').evaluate(el => {
      const group = el.parentElement, parent = group.parentElement;
      const available = group.clientHeight - (group.lastElementChild?.getBoundingClientRect().height ?? 0);
      return el.clientHeight > 200 && Math.abs(el.clientHeight - available) < 5 && parent.scrollHeight - parent.clientHeight < 3;
    }));
    await scrollProof('toc-scroll', ['#design-outline-panel', '.kp-toc-viewport'], [[app, softwareOutline], [app, '.kw-scroll'], [design, '#scroll']], viewport, color);
    if (narrow) { await designTocOpen(false); await appTocOpen(false); }
    await scrollProof('body-scroll', ['#scroll', '.kw-scroll'], [[app, softwareOutline], [design, '#design-outline-panel']], viewport, color);
    await setMode(true);
    const marker = ` 可见草稿${viewport.width}${color}`;
    for (const [page, selector] of editing) {
      await page.locator(selector).evaluate(el => { el.focus(); const range = document.createRange(); range.selectNodeContents(el.querySelector('p') ?? el); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); });
      await page.keyboard.insertText(marker);
    }
    const selection = () => Promise.all(editing.map(([page, selector]) => page.locator(selector).evaluate((el, text) => ({ text: el.innerText.includes(text), node: getSelection().anchorNode?.textContent, offset: getSelection().anchorOffset }), marker)));
    const selectionBefore = await selection();
    for (const [page, selector] of [[design, '#scroll'], [app, '.kw-scroll']]) await top(page, selector, 0);
    await pause(820); await snap('edit-scroll-idle', viewport, color);
    for (const [page, selector] of [[design, '#scroll'], [app, '.kw-scroll']]) await top(page, selector, 165);
    await pause(110); await snap('edit-scroll-active', viewport, color);
    check(`${viewport.width}/${color} 编辑时实际显示滑块`, (await Promise.all([state(design, '#scroll'), state(app, '.kw-scroll')])).every(x => x.active));
    await pause(750); await snap('edit-scroll-stopped', viewport, color);
    check(`${viewport.width}/${color} 编辑滚动后隐藏并保留输入和光标`, (await Promise.all([state(design, '#scroll'), state(app, '.kw-scroll')])).every(x => !x.active) && selectionBefore.every(x => x.text && x.node?.includes(marker.trim())) && JSON.stringify(selectionBefore) === JSON.stringify(await selection()));
    await setMode(false);
  }

  await size(desktop); await theme('light');
  await open('产品计划.md');
  await scrollProof('reference-body-scroll', ['#scroll', '.kw-scroll']);
  await design.locator('#document-more').evaluate(el => el.click());
  await app.getByRole('button', { name: '文档更多', exact: true }).evaluate(el => el.click());
  check('更多菜单无文件信息', !(await design.locator('#document-menu').innerText()).includes('文件信息') && !(await app.locator('.kw-document-menu-pop').innerText()).includes('文件信息'));
  await snap('document-menu', desktop, 'light', '继承已有软件操作；只比较文件信息移除和可达性');
  await design.evaluate(() => window.knowledgeDesign.openManage('recycle'));
  await app.locator('.kw-activity-rail [data-activity=manage]').evaluate(el => el.click());
  await app.locator('.kw-manage-nav').getByRole('button', { name: '回收站', exact: true }).evaluate(el => el.click());
  check('管理仅四项', (await app.locator('.kw-manage-nav button').allTextContents()).map(x => x.trim()).join('|') === '知识图谱|知识库更新|AI 授权|回收站');
  await snap('management-menu', desktop, 'light', '回收站详情仅作为选中背景；其原有功能不属本次变更');
  check('设计和软件零页面异常', errors.length === 0);
  await now(app);
} catch (error) {
  check('执行异常', false, String(error.stack ?? error));
  console.error(error);
} finally {
  const hashFiles = ['docs/UI/knowledge-inline-markdown/prototype.js', 'docs/UI/knowledge-inline-markdown/review-cr111.js', 'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'src/modules/knowledge/Reader.tsx', 'src/modules/knowledge/DocumentReferences.tsx', 'src/modules/knowledge/TocPanel.tsx', 'src/modules/knowledge/knowledge-workbench.css', 'src/modules/knowledge/knowledge-performance.css', 'src/modules/knowledge/zy-doc.css'];
  writeFileSync(resolve('docs/Test/cr111-reader-visual.json'), JSON.stringify({ date: new Date().toISOString(), exeSha256: sha(readFileSync(exe)), browsers: { design: designBrowser?.version(), software: appBrowser?.version() },
    resources: Object.fromEntries(hashFiles.map(file => [file, sha(readFileSync(file))])), fixtures: Object.fromEntries(Object.entries(samples).map(([name, content]) => [name, sha(content)])),
    libraryId, scope: 'UI-CR111-v2原型与真实隔离Tauri/Vite；控件状态/长短目录夹具仅在测试上下文设定。无需外部模型；无隐藏滚动条参数。截图配对不等于目视通过。', checks, pairs, errors }, null, 2));
  await designBrowser?.close(); await appBrowser?.close(); child.kill();
}
if (checks.some(result => !result.ok)) process.exitCode = 1;
