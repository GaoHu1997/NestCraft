// CR-195 UI-CR195-v1 设计稿验证（只验证可操作设计稿，不代表正式软件已实现）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/sidebar-files-cr195');
const entry = path.join(dir, 'index.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr195-design');
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));
const hashes = {};
for (const name of ['index.html', 'cr195.css', 'cr195.js']) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').toUpperCase();
}
const url = pathToFileURL(entry).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const checks = [];
const check = (name, ok, detail = '') => { if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : '')); checks.push(name); };
const go = async (q, w = 1440, h = 900) => { await page.setViewportSize({ width: w, height: h }); await page.goto(url + q, { waitUntil: 'load' }); await page.waitForTimeout(140); };
const shot = async (name, selector = null) => { await page.waitForTimeout(180); if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) }); else await page.screenshot({ path: path.join(shotDir, name) }); };
const rect = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }; }, sel);
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const auxInfo = () => page.evaluate(() => { const a = document.querySelector('#wbAux'); const b = a.getBoundingClientRect(); return { w: Math.round(b.width), right: Math.round(b.right), bottom: Math.round(b.bottom), hidden: a.hidden, mode: a.dataset.mode, narrow: a.dataset.narrow, nv: a.dataset.narrowView, max: a.dataset.maximized }; });
const textOf = async (sel) => (await page.locator(sel).innerText()).trim();

try {
  /* ========== 一、工具卡片页（打开侧栏的首屏） ========== */
  await go('?scene=home');
  check('工具卡片页：1440×900 无横向溢出', await docX() === 0);
  const homeGeo = await page.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) }; };
    return {
      hist: r('.wb-hist'), aux: r('#wbAux'), conv: r('.wb-conv'),
      cards: [...document.querySelectorAll('.tool-card')].map((el) => ({ title: el.querySelector('.tool-title').textContent, desc: el.querySelector('.tool-desc').textContent, h: Math.round(el.getBoundingClientRect().height) })),
      head: document.querySelector('#wbAux .aux-head').innerText,
      note: document.querySelector('.home-note').textContent.trim(),
      hero: document.querySelector('.home-hero').innerText,
    };
  });
  check('工具卡片页：侧栏默认 360px、贴右、与工作区等高（756px）', homeGeo.aux.w === 360 && homeGeo.aux.h === 756 && homeGeo.aux.right === 1440, JSON.stringify(homeGeo.aux));
  check('三栏：历史 288px + 会话 792px + 侧栏 360px', homeGeo.hist.w === 288 && homeGeo.conv.w === 792);
  check('头部为「工具 / 只读 / 关闭」', homeGeo.head.includes('工具') && homeGeo.head.includes('只读'));
  check('工具卡片共 2 张，等高 72px：文件管理、浏览器', homeGeo.cards.length === 2 && homeGeo.cards[0].title === '文件管理' && homeGeo.cards[1].title === '浏览器' && homeGeo.cards[0].h === 72 && homeGeo.cards[0].h === homeGeo.cards[1].h);
  check('文件管理卡片说明写明「右侧只读预览」', homeGeo.cards[0].desc.includes('右侧只读预览'));
  check('首页含「工作台工具」引导与只读声明', homeGeo.hero.includes('工作台工具') && homeGeo.hero.includes('不会打断当前会话') && homeGeo.note.includes('只读访问，不会修改项目文件'));
  await shot('01-home-light.png');

  /* ========== 二、从卡片进入文件管理 ========== */
  await page.locator('[data-tool="files"]').click();
  await page.waitForTimeout(180);
  check('点击文件管理卡片：进入 files 模式，侧栏展开到 720px', (await auxInfo()).mode === 'files' && (await auxInfo()).w === 720);
  const filesGeo = await page.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
    return { tree: r('.fm-tree-pane'), split: r('.fm-split'), preview: r('.fm-preview'), headTitle: document.querySelector('.fm-head-title').textContent, root: document.querySelector('.fm-root').textContent.trim(), rows: document.querySelectorAll('#wbAux .fm-row').length, body: document.body.dataset.mode };
  });
  check('文件管理头部：返回工具 + 标题「文件管理」+ 根目录「预约服务」', filesGeo.headTitle === '文件管理' && filesGeo.root.includes('预约服务') && await page.locator('[data-act="back-home"]').count() === 1);
  check('两栏几何：目录树 248px + 1px 分隔条 + 预览 470px = 719px 内容宽（+1px 左边框 = 720px）', filesGeo.tree.w === 248 && filesGeo.split.w === 1 && filesGeo.preview.w === 470);
  check('进入时尚无文件：仅根目录展开显示 12 行，右侧为未选文件空态（无预览头/底栏）', filesGeo.rows === 12 && await page.locator('.fm-empty b').innerText() === '选择文件查看内容' && await page.locator('#wbAux .pv-tools').count() === 0 && await page.locator('#wbAux .fm-preview-foot').count() === 0);
  check('空态写明只读与不修改原件', (await textOf('.fm-empty')).includes('不会修改原件') && (await textOf('.fm-empty')).includes('只读预览'));
  await shot('02-files-empty-light.png');

  /* ========== 三、目录展开 / 点击文件 / 预览切换 ========== */
  await page.locator('.fm-row[data-path="docs"]').click();
  await page.waitForTimeout(80);
  check('点击目录行：docs 展开并显示子项（需求规格.md / 验收清单.pdf / images）', await page.locator('.fm-row[data-path="docs"]').getAttribute('aria-expanded') === 'true' && await page.locator('.fm-row[data-path="docs/需求规格.md"]').count() === 1 && await page.locator('.fm-row[data-path="docs/验收清单.pdf"]').count() === 1);
  await page.locator('.fm-row[data-path="docs"]').click();
  await page.waitForTimeout(60);
  check('再次点击目录行：docs 折叠，子项隐藏', await page.locator('.fm-row[data-path="docs"]').getAttribute('aria-expanded') === 'false' && await page.locator('.fm-row[data-path="docs/需求规格.md"]').count() === 0);
  await page.locator('.fm-row[data-path="src"]').click();
  await page.waitForTimeout(60);
  await page.locator('.fm-row[data-path="src/booking"]').click();
  await page.waitForTimeout(60);
  check('展开 src 与 src/booking：显示 5 个预订模块文件', await page.locator('.fm-row[data-path="src/booking/capacity.ts"]').count() === 1 && await page.locator('.fm-row[data-path="src/booking/reservation.ts"]').count() === 1 && await page.locator('.fm-row[data-path="src/booking/waitlist.ts"]').count() === 1);
  await page.locator('.fm-row[data-path="src/booking/capacity.ts"]').click();
  check('点击文件立即出现读取骨架屏，文件名先显示', await page.locator('.skeleton[role="status"]').count() === 1 && (await textOf('.pv-name')) === 'capacity.ts');
  await page.waitForTimeout(320);
  const codeState = await page.evaluate(() => ({
    lines: document.querySelectorAll('.code-line').length,
    firstLn: document.querySelector('.code-line .ln').textContent,
    path: document.querySelector('.pv-path').textContent,
    tag: document.querySelector('.pv-tools .tag')?.textContent,
    meta: document.querySelector('.pv-meta').textContent,
    btn: document.querySelector('.fm-preview-foot .btn').textContent.trim(),
    current: document.querySelector('.fm-row[aria-current="true"]')?.dataset.path,
    name: document.querySelector('.pv-name').textContent,
    hasKeyword: !!document.querySelector('.tk'),
  }));
  check('读取完成：代码预览 28 行、行号从 1 起、关键字着色', codeState.lines === 28 && codeState.firstLn === '1' && codeState.hasKeyword);
  check('预览头：文件名 capacity.ts、路径 预约服务 / src / booking、只读标签、复制路径', codeState.name === 'capacity.ts' && codeState.path === '预约服务 / src / booking' && codeState.tag === '只读' && await page.locator('[data-act="copy-path"]').count() === 1);
  check('预览底栏：文件元信息 + 「在编码中打开」回退', codeState.meta.includes('TypeScript · 28 行') && codeState.btn === '在编码中打开');
  check('目录树当前文件行 aria-current=true 且高亮', codeState.current === 'src/booking/capacity.ts' && await page.locator('.fm-row.selected[data-path="src/booking/capacity.ts"]').count() === 1);
  check('打开文件后侧栏仍为 720px、两栏未跳转', (await auxInfo()).w === 720 && (await rect('.fm-tree-pane')).w === 248);
  await shot('03-file-code-light.png');
  await shot('03b-sidebar-code-light.png', '#wbAux');

  await page.locator('.fm-row[data-path="README.md"]').click();
  await page.waitForTimeout(320);
  const mdState = await page.evaluate(() => ({
    h1: document.querySelector('.md-view h1')?.textContent,
    h2s: [...document.querySelectorAll('.md-view h2')].map((n) => n.textContent),
    pre: document.querySelector('.md-view pre code')?.textContent,
    lis: [...document.querySelectorAll('.md-view li')].length,
    quote: document.querySelector('.md-view blockquote')?.textContent,
    seg: [...document.querySelectorAll('.seg button')].map((b) => ({ v: b.dataset.view, pressed: b.getAttribute('aria-pressed') })),
    name: document.querySelector('.pv-name').textContent,
    current: document.querySelector('.fm-row[aria-current="true"]')?.dataset.path,
  }));
  check('README.md：渲染 Markdown（H1/H2、代码块、列表、引用）', mdState.name === 'README.md' && mdState.h1 === '预约服务（Booking）' && mdState.h2s.join('|') === '本地运行|目录结构' && mdState.pre.includes('npm install') && mdState.lis === 3 && mdState.quote.includes('npm test'));
  check('Markdown 头部分段控件「预览 | 源码」且预览按下', mdState.seg.length === 2 && mdState.seg[0].v === 'preview' && mdState.seg[0].pressed === 'true' && mdState.seg[1].pressed === 'false');
  check('切换文件后当前行移至 README.md', mdState.current === 'README.md');
  await shot('04-file-md-rendered-light.png');
  await page.locator('[data-act="md-view"][data-view="source"]').click();
  await page.waitForTimeout(100);
  check('切换「源码」：显示原始 Markdown 标记，渲染节点消失', await page.locator('.md-source').count() === 1 && (await textOf('.md-source')).includes('# 预约服务（Booking）') && (await textOf('.md-source')).includes('```bash') && await page.locator('.md-view').count() === 0);
  await page.locator('[data-act="md-view"][data-view="preview"]').click();
  await page.waitForTimeout(100);
  check('切回「预览」：恢复渲染视图', await page.locator('.md-view').count() === 1 && await page.locator('.md-source').count() === 0);

  /* ========== 四、PDF 不支持 / 图片 / 大文件 / 空文件 / 读取失败 ========== */
  await page.locator('.fm-row[data-path="docs"]').click();
  await page.waitForTimeout(70);
  await page.locator('.fm-row[data-path="docs/验收清单.pdf"]').click();
  await page.waitForTimeout(320);
  check('PDF：明确提示暂不支持侧栏预览，不伪造正文', (await textOf('.fm-state')).includes('暂不支持在侧栏预览此文件') && (await textOf('.fm-state')).includes('PDF') && await page.locator('.code-view, .md-view, .img-view').count() === 0);
  check('PDF：预览头不显示只读标签，底栏给出「在编码中打开」', await page.locator('.fm-preview-head .tag').count() === 0 && (await textOf('.pv-meta')).includes('PDF · 248 KB') && (await textOf('.fm-preview-foot .btn')).includes('在编码中打开'));
  await shot('06-file-pdf-light.png');

  await go('?scene=file-image');
  await page.waitForFunction(() => { const img = document.querySelector('.img-view img'); return !!img && img.complete && img.naturalWidth > 0; });
  const imgState = await page.evaluate(() => { const img = document.querySelector('.img-view img'); return { nw: img.naturalWidth, nh: img.naturalHeight, alt: img.alt, meta: document.querySelector('.pv-meta').textContent, name: document.querySelector('.pv-name').textContent, current: document.querySelector('.fm-row[aria-current="true"]')?.dataset.path }; });
  check('图片 seat-map.png：按比例显示合成演示图 1200×640 + 尺寸元信息', imgState.nw === 1200 && imgState.nh === 640 && imgState.alt.includes('座位分区示意图') && imgState.meta === 'PNG · 1200 × 640 · 84 KB' && imgState.name === 'seat-map.png' && imgState.current === 'public/seat-map.png');
  await shot('05-file-image-light.png');

  await go('?scene=file-large');
  check('大文件：提示超过 2 MB 上限不加载正文，底栏显示大小', (await textOf('.fm-state')).includes('文件较大，未在侧栏预览') && (await textOf('.fm-state')).includes('12.4 MB') && (await textOf('.pv-meta')) === 'CSV · 12.4 MB' && await page.locator('.code-view').count() === 0);
  await go('?scene=file-empty');
  check('空文件：显示空文件说明与 0 字节元信息', (await textOf('.fm-state')).includes('这是一个空文件') && (await textOf('.pv-meta')) === '文本 · 0 字节');
  await go('?scene=file-loading');
  check('读取中：骨架屏 + 文件头已出现 + 「读取中…」', await page.locator('.skeleton[role="status"]').count() === 1 && (await page.locator('.skeleton').getAttribute('aria-label')).includes('capacity.ts') && (await textOf('.pv-meta')) === '读取中…' && (await textOf('.pv-name')) === 'capacity.ts');

  await go('?scene=file-error');
  check('读取失败：红色告警态说明 ENOENT 原因并提供重试', await page.locator('.fm-state.error[role="alert"]').count() === 1 && (await textOf('.fm-state.error')).includes('无法读取这个文件') && (await textOf('.fm-state.error')).includes('ENOENT') && await page.locator('[data-act="retry-file"]').count() === 1);
  await shot('07-file-error-light.png');
  await page.locator('[data-act="retry-file"]').click();
  check('点击重试：进入读取骨架屏', await page.locator('.skeleton').count() === 1);
  await page.waitForTimeout(480);
  check('重试成功：错误态消失并显示代码预览', await page.locator('.fm-state.error').count() === 0 && await page.locator('.code-view').count() === 1 && (await textOf('.pv-name')) === 'waitlist.ts');

  await go('?scene=folder-empty');
  check('空文件夹：docs/images 行展开后显示「空文件夹」说明', (await textOf('.fm-tree-pane')).includes('空文件夹') && await page.locator('.fm-row[data-path="docs/images"]').getAttribute('aria-expanded') === 'true');
  await go('?scene=tree-loading');
  check('目录读取中：src/web/pages 行内旋转指示 + 「正在读取目录…」', await page.locator('.fm-row[data-path="src/web/pages"] .row-spin').count() === 1 && (await textOf('.fm-tree-pane')).includes('正在读取目录…'));
  await go('?scene=tree-error');
  check('目录读取失败：树区域显示告警与重试，右侧仍保持未选空态', await page.locator('.fm-tree-error[role="alert"]').count() === 1 && (await textOf('.fm-tree-error')).includes('无法读取项目目录') && await page.locator('.fm-empty').count() === 1);
  await page.locator('[data-act="retry-tree"]').click();
  await page.waitForTimeout(120);
  check('目录重试：错误态清除并恢复目录树', await page.locator('.fm-tree-error').count() === 0 && await page.locator('#wbAux .fm-row').count() === 12);

  /* ========== 五、筛选、键盘、分隔条、头部动作与恢复 ========== */
  await go('?scene=files');
  await page.locator('#fmSearch').fill('capacity');
  await page.waitForTimeout(160);
  const names = await page.locator('#wbAux .fm-row .fm-name').allInnerTexts();
  check('筛选文件：输入 capacity 仅保留匹配文件及祖先目录，名称高亮', names.includes('capacity.ts') && names.includes('capacity.test.ts') && !names.includes('package.json') && await page.locator('.fm-mark').count() >= 1);
  await shot('13-search-filter-light.png');
  await page.locator('#fmSearch').fill('zzz');
  await page.waitForTimeout(150);
  check('筛选无结果：空态提示查询词', (await textOf('.fm-search-empty')).includes('没有匹配「zzz」的文件') && await page.locator('#wbAux .fm-row').count() === 0);
  await page.locator('[data-act="clear-search"]').click();
  await page.waitForTimeout(150);
  check('清空筛选：恢复完整根目录 12 行且输入框为空', await page.locator('#wbAux .fm-row').count() === 12 && (await page.locator('#fmSearch').inputValue()) === '');

  await go('?scene=files');
  await page.locator('#wbAux .fm-row[data-path=""]').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(60);
  check('键盘 ↓：焦点从根目录移到 docs', await page.evaluate(() => document.activeElement?.dataset?.path) === 'docs');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(90);
  check('键盘 →：展开 docs 并保持焦点在 docs', await page.locator('.fm-row[data-path="docs"]').getAttribute('aria-expanded') === 'true' && await page.evaluate(() => document.activeElement?.dataset?.path) === 'docs');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(60);
  check('键盘 ↓：移动到子项 需求规格.md', await page.evaluate(() => document.activeElement?.dataset?.path) === 'docs/需求规格.md');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(320);
  check('键盘 Enter：打开文件并渲染 Markdown', (await textOf('.pv-name')) === '需求规格.md' && await page.locator('.md-view').count() === 1 && (await textOf('.md-view h1')) === '预约服务需求规格');

  await go('?scene=file-code');
  const beforeTree = (await rect('.fm-tree-pane')).w;
  const beforePv = (await rect('.fm-preview')).w;
  const sp = await page.locator('.fm-split').boundingBox();
  await page.mouse.move(sp.x + sp.width / 2, sp.y + 180);
  await page.mouse.down();
  await page.mouse.move(sp.x + sp.width / 2 + 40, sp.y + 180, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(140);
  const afterTree = (await rect('.fm-tree-pane')).w;
  const afterPv = (await rect('.fm-preview')).w;
  check('拖动目录树分隔条：目录树 248 → 288px，预览同步变窄 40px，侧栏总宽不变', beforeTree === 248 && Math.abs(afterTree - 288) <= 1 && Math.abs((afterPv + afterTree) - (beforePv + beforeTree)) <= 1 && (await auxInfo()).w === 720, JSON.stringify({ beforeTree, afterTree, beforePv, afterPv }));
  check('分隔条 aria-valuenow 同步更新', await page.locator('.fm-split').getAttribute('aria-valuenow') === String(afterTree));
  await page.locator('.fm-split').focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(90);
  check('分隔条键盘 ←：宽度减少 12px 至 276px', Math.abs((await rect('.fm-tree-pane')).w - 276) <= 1);

  await go('?scene=file-code');
  const ah = await page.locator('.aux-resize').boundingBox();
  await page.mouse.move(ah.x + ah.width / 2, ah.y + 160);
  await page.mouse.down();
  await page.mouse.move(ah.x + ah.width / 2 - 40, ah.y + 160, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(140);
  const resized = await page.evaluate(() => ({ aux: Math.round(document.querySelector('#wbAux').getBoundingClientRect().width), conv: Math.round(document.querySelector('.wb-conv').getBoundingClientRect().width), narrow: document.querySelector('#wbAux').dataset.narrow }));
  check('拖动外侧分隔条：侧栏 720 → 760px，会话区仍 ≥ 360px 且保持两栏', Math.abs(resized.aux - 760) <= 2 && resized.conv === 1440 - 288 - resized.aux && resized.conv >= 360 && resized.narrow === 'false', JSON.stringify(resized));

  await go('?scene=file-code');
  await page.locator('[data-act="maximize"]').click();
  await page.waitForTimeout(120);
  check('最大化：侧栏在 1440 视口扩到可用上限 792px（会话保持 360px）', (await auxInfo()).w === 792 && (await rect('.wb-conv')).w === 360 && await page.locator('[data-act="maximize"]').getAttribute('aria-label') === '还原文件管理');
  await page.locator('[data-act="maximize"]').click();
  await page.waitForTimeout(120);
  check('还原：侧栏回到 720px', (await auxInfo()).w === 720 && await page.locator('[data-act="maximize"]').getAttribute('aria-label') === '最大化文件管理');

  await page.locator('[data-act="copy-path"]').click();
  await page.waitForTimeout(80);
  check('复制路径：提示包含当前文件路径', (await textOf('#toast')) === '已复制路径：src/booking/capacity.ts' && await page.locator('#toast.show').count() === 1);
  await page.locator('[data-act="open-editor"]').click();
  await page.waitForTimeout(80);
  check('在编码中打开：给出回退提示', (await textOf('#toast')).includes('在编码页签中打开 src/booking/capacity.ts'));
  await page.locator('[data-act="refresh"]').click();
  await page.waitForTimeout(80);
  check('刷新目录：按钮进入旋转态并提示已重新读取', await page.locator('[data-act="refresh"].is-spinning').count() === 1 && (await textOf('#toast')).includes('已重新读取项目目录'));

  await page.locator('[data-act="back-home"]').click();
  await page.waitForTimeout(140);
  check('返回工具：回到工具卡片页，侧栏回到 360px', (await auxInfo()).mode === 'home' && (await auxInfo()).w === 360 && await page.locator('.tool-card').count() === 2);
  await page.locator('[data-tool="files"]').click();
  await page.waitForTimeout(140);
  check('再次进入文件管理：保留上次文件 capacity.ts 与展开状态', (await auxInfo()).mode === 'files' && (await auxInfo()).w === 720 && (await textOf('.pv-name')) === 'capacity.ts' && await page.locator('.code-view').count() === 1);
  await page.locator('#auxToggle').click();
  await page.waitForTimeout(120);
  check('关闭侧栏：侧栏隐藏、会话占满 1152px、开关 aria-expanded=false', (await auxInfo()).hidden === true && (await rect('.wb-conv')).w === 1152 && await page.locator('#auxToggle').getAttribute('aria-expanded') === 'false');
  await page.locator('#auxToggle').click();
  await page.waitForTimeout(140);
  check('再打开侧栏：恢复上次文件管理视图与当前文件', (await auxInfo()).hidden === false && (await auxInfo()).mode === 'files' && (await auxInfo()).w === 720 && (await textOf('.pv-name')) === 'capacity.ts');

  await go('?scene=home');
  await page.locator('[data-tool="browser"]').click();
  await page.waitForTimeout(120);
  check('浏览器卡片：进入浏览器入口（沿用现有实现，可返回工具卡片）', await page.locator('.browser-stub').count() === 1 && (await textOf('.fm-head-title')) === '浏览器' && await page.locator('[data-act="back-home"]').count() === 1);
  await page.locator('[data-act="back-home"]').click();
  await page.waitForTimeout(100);
  check('从浏览器返回：工具卡片仍为 2 张', await page.locator('.tool-card').count() === 2);

  /* ========== 六、长内容与 UI-SCROLL-001（700ms 按需显示） ========== */
  await go('?scene=file-long');
  const sb0 = await page.evaluate(() => { const el = document.querySelector('#pvBody'); return { over: el.scrollHeight - el.clientHeight, cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor }; });
  check('长文件 preview：内容真实溢出且静止时滑块隐藏', sb0.over > 200 && sb0.cls === false && /rgba\(0, 0, 0, 0\)|transparent/.test(sb0.color), JSON.stringify(sb0));
  await page.evaluate(() => { document.querySelector('#pvBody').scrollTop = 160; });
  await page.waitForTimeout(120);
  const sb1 = await page.evaluate(() => { const el = document.querySelector('#pvBody'); return { cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop, treeActive: document.querySelector('#treeScroll').classList.contains('scrollbar-active') }; });
  check('长文件 preview 滚动中：仅预览区显现滑块，目录树不被唤醒', sb1.cls === true && sb1.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(sb1.color) && sb1.treeActive === false);
  await page.evaluate(() => { document.querySelector('#pvBody').scrollTop = 220; });
  await page.waitForTimeout(260);
  check('连续滚动：滑块持续显示', await page.evaluate(() => document.querySelector('#pvBody').classList.contains('scrollbar-active')) === true);
  await page.waitForTimeout(780);
  check('停止滚动超过 700ms：预览区滑块隐藏', await page.evaluate(() => document.querySelector('#pvBody').classList.contains('scrollbar-active')) === false);
  await shot('08-file-long-light.png');

  await go('?scene=tree-scroll');
  const ts0 = await page.evaluate(() => { const el = document.querySelector('#treeScroll'); return { over: el.scrollHeight - el.clientHeight, cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, pvOver: document.querySelector('#pvBody').scrollHeight - document.querySelector('#pvBody').clientHeight }; });
  check('长目录：目录树真实溢出且静止时滑块隐藏（预览内容未溢出）', ts0.over > 120 && ts0.cls === false && /rgba\(0, 0, 0, 0\)|transparent/.test(ts0.color) && ts0.pvOver <= 1, JSON.stringify(ts0));
  await page.evaluate(() => { document.querySelector('#treeScroll').scrollTop = 140; });
  await page.waitForTimeout(120);
  const ts1 = await page.evaluate(() => ({ active: document.querySelector('#treeScroll').classList.contains('scrollbar-active'), pvActive: document.querySelector('#pvBody').classList.contains('scrollbar-active'), top: document.querySelector('#treeScroll').scrollTop, color: getComputedStyle(document.querySelector('#treeScroll')).scrollbarColor }));
  check('长目录滚动中：仅目录树显现滑块，预览区不被唤醒', ts1.active === true && ts1.top > 0 && ts1.pvActive === false && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(ts1.color));
  await shot('14-tree-scroll-active.png');
  await page.waitForTimeout(780);
  check('目录树停止滚动 700ms 后：滑块隐藏', await page.evaluate(() => document.querySelector('#treeScroll').classList.contains('scrollbar-active')) === false);
  check('滚动显隐不改变目录树与预览宽度（无布局跳动）', (await rect('.fm-tree-pane')).w === 248 && (await rect('.fm-preview')).w === 470);

  /* ========== 七、深浅主题与窄屏 ========== */
  await go('?scene=file-code&theme=dark');
  const darkInfo = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, auxBg: getComputedStyle(document.querySelector('#wbAux')).backgroundColor, treeBg: getComputedStyle(document.querySelector('.fm-tree-pane')).backgroundColor, rowBg: getComputedStyle(document.querySelector('.fm-row.selected')).backgroundColor, previewBg: getComputedStyle(document.querySelector('.fm-preview')).backgroundColor }));
  check('深色主题：侧栏/目录树/预览使用深色表面，选中行高亮可辨', darkInfo.theme === 'dark' && darkInfo.auxBg === 'rgb(30, 33, 38)' && darkInfo.treeBg === 'rgb(35, 38, 44)' && darkInfo.rowBg === 'rgb(30, 42, 68)' && darkInfo.previewBg === 'rgb(30, 33, 38)', JSON.stringify(darkInfo));
  await shot('09-file-code-dark.png');
  await go('?scene=home&theme=dark');
  check('深色工具卡片页：卡片使用深色表面与边框', await page.evaluate(() => getComputedStyle(document.querySelector('.tool-card')).backgroundColor === 'rgb(30, 33, 38)'));
  await shot('12-home-dark.png');

  await go('?scene=narrow-files', 1100, 700);
  const nf = await page.evaluate(() => { const aux = document.querySelector('#wbAux'); return { auxW: Math.round(aux.getBoundingClientRect().width), narrow: aux.dataset.narrow, nv: aux.dataset.narrowView, split: !!document.querySelector('.fm-split'), pvDisplay: getComputedStyle(document.querySelector('.fm-preview')).display, treeW: Math.round(document.querySelector('.fm-tree-pane').getBoundingClientRect().width), convW: Math.round(document.querySelector('.wb-conv').getBoundingClientRect().width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('1100×700：侧栏收窄到 452px（<600）自动单栏，树占满、无分隔条、预览隐藏、无横向溢出', nf.auxW === 452 && nf.narrow === 'true' && nf.nv === 'tree' && nf.split === false && nf.pvDisplay === 'none' && nf.treeW === 451 && nf.convW === 360 && nf.docX === 0, JSON.stringify(nf));
  await shot('10-narrow-files-1100.png');
  await page.locator('.fm-row[data-path="src/booking/capacity.ts"]').click();
  await page.waitForTimeout(340);
  const np = await page.evaluate(() => { const aux = document.querySelector('#wbAux'); const pv = document.querySelector('.fm-preview'); const back = document.querySelector('.pv-back'); return { nv: aux.dataset.narrowView, pvDisplay: getComputedStyle(pv).display, pvW: Math.round(pv.getBoundingClientRect().width), backDisplay: getComputedStyle(back).display, name: document.querySelector('.pv-name').textContent, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('窄侧栏点击文件：预览以单栏全宽（内容宽 451px）显示并出现「返回目录」', np.nv === 'preview' && np.pvDisplay === 'flex' && np.pvW === 451 && np.backDisplay !== 'none' && np.name === 'capacity.ts' && np.docX === 0, JSON.stringify(np));
  await shot('11-narrow-preview-1100.png');
  await page.locator('[data-act="back-tree"]').click();
  await page.waitForTimeout(120);
  check('窄侧栏返回目录：预览隐藏、目录树恢复、选中行保留', (await auxInfo()).nv === 'tree' && await page.evaluate(() => getComputedStyle(document.querySelector('.fm-preview')).display === 'none') && await page.locator('.fm-row[aria-current="true"][data-path="src/booking/capacity.ts"]').count() === 1);
  await page.locator('.fm-row[data-path="src/booking/capacity.ts"]').click();
  await page.waitForTimeout(340);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check('窄侧栏 Escape：从预览返回目录树', (await auxInfo()).nv === 'tree');

  await go('?scene=home', 390, 844);
  const m390 = await page.evaluate(() => { const aux = document.querySelector('#wbAux').getBoundingClientRect(); return { auxW: Math.round(aux.width), right: Math.round(aux.right), hist: getComputedStyle(document.querySelector('.wb-hist')).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cards: [...document.querySelectorAll('.tool-card')].map((el) => Math.round(el.getBoundingClientRect().width)) }; });
  check('390×844 工具卡片页：侧栏以抽屉覆盖、历史隐藏、卡片不溢出', m390.auxW === 360 && m390.right === 390 && m390.hist === 'none' && m390.docX === 0 && m390.cards.every((w) => w <= 332), JSON.stringify(m390));
  await shot('13-home-narrow-390.png');
  await go('?scene=file-code', 390, 844);
  const f390 = await page.evaluate(() => { const aux = document.querySelector('#wbAux'); return { auxW: Math.round(aux.getBoundingClientRect().width), narrow: aux.dataset.narrow, nv: aux.dataset.narrowView, hist: getComputedStyle(document.querySelector('.wb-hist')).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('390×844 文件管理：抽屉 366px 单栏树优先、无溢出', f390.auxW === 366 && f390.narrow === 'true' && f390.nv === 'tree' && f390.hist === 'none' && f390.docX === 0, JSON.stringify(f390));
  await page.locator('.fm-row[data-path="src/booking/capacity.ts"]').click();
  await page.waitForTimeout(340);
  check('390×844 点击文件：预览占满单栏内容宽 365px，返回目录可见', await page.evaluate(() => document.querySelector('#wbAux').dataset.narrowView === 'preview' && Math.round(document.querySelector('.fm-preview').getBoundingClientRect().width) === 365 && getComputedStyle(document.querySelector('.pv-back')).display !== 'none' && document.querySelector('.pv-name').textContent === 'capacity.ts'));
  await shot('14-file-narrow-390.png');

  /* ========== 八、主题切换按钮与全局检查 ========== */
  await go('?scene=home');
  await page.locator('#themeBtn').click();
  await page.waitForTimeout(80);
  check('顶栏主题按钮：切换为深色', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
  await page.locator('#themeBtn').click();
  await page.waitForTimeout(80);
  check('顶栏主题按钮：切换回浅色', await page.evaluate(() => document.documentElement.dataset.theme === 'light'));
  check('全部场景 0 页面脚本异常', errors.length === 0, errors.join(' | '));

  const pngs = fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort();
  fs.writeFileSync(path.join(root, 'docs/Test/cr195-design-results.json'), JSON.stringify({
    task: 'CR-195 UI-CR195-v1 可操作设计稿验证',
    time: new Date().toISOString(),
    designVersion: 'UI-CR195-v1',
    designFiles: { 'docs/UI/sidebar-files-cr195/index.html': hashes['index.html'], 'docs/UI/sidebar-files-cr195/cr195.css': hashes['cr195.css'], 'docs/UI/sidebar-files-cr195/cr195.js': hashes['cr195.js'] },
    browser: 'Microsoft Edge headless（Playwright）',
    viewports: ['1440×900', '1100×700', '390×844'],
    checksPassed: checks.length,
    checks,
    pageErrors: errors,
    screenshots: pngs,
    scope: '仅验证 docs/UI/sidebar-files-cr195/index.html 可操作设计稿的结构、几何、交互、深浅主题、窄屏与 UI-SCROLL-001（700ms）；数据为合成业务情景夹具，不代表正式软件、真实项目文件或真实权限行为。'
  }, null, 2) + '\n', 'utf8');
  console.log('CR-195 设计验证 ' + checks.length + '/' + checks.length + ' 通过；截图 ' + pngs.length + ' 张');
  console.log('SHA-256:', JSON.stringify(hashes));
} finally {
  await browser.close();
}
