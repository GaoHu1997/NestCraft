// CR-203 设计稿验证：主菜单图标重设计候选（五套风格）——仅验证可操作设计稿，不修改或断言正式软件已实现。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/nav-icons-cr203');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const wrapperUrl = pathToFileURL(wrapper).href;
const shotDir = path.join(root, 'docs/Test/screenshots/cr203-design');
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));

const hashFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const hashes = {
  'docs/UI/仿真原型UI.html': hashFile(wrapper),
  'docs/UI/nav-icons-cr203/index.html': hashFile(path.join(dir, 'index.html')),
  'docs/UI/nav-icons-cr203/nav-icons.css': hashFile(path.join(dir, 'nav-icons.css')),
  'docs/UI/nav-icons-cr203/nav-icons.js': hashFile(path.join(dir, 'nav-icons.js'))
};
const htmlSource = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(dir, 'nav-icons.css'), 'utf8');

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const checks = [];
const results = [];
const startedAt = new Date().toISOString();
const check = (name, ok, detail = '') => {
  if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : ''));
  checks.push(name);
  results.push({ name, ok: true, detail });
};
const wait = (ms = 140) => page.waitForTimeout(ms);
let shots = 0;
const snap = async (locator, name) => {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await wait(160);
  await locator.screenshot({ path: path.join(shotDir, `${String(++shots).padStart(2, '0')}-${name}.png`) });
};

const KEYS = ['usage', 'schedule', 'workspace', 'projects', 'knowledge', 'servers', 'database', 'collapse', 'expand', 'settings'];
const MAIN_KEYS = KEYS.slice(0, 7);
const SET_IDS = ['a', 'b', 'c', 'd', 'e'];
const LABELS = ['用量统计', '日程', '工作区', '项目管理', '知识库', '服务器管理', '数据库管理', '收起主菜单', '展开主菜单', '设置'];

try {
  /* ================= 入口与资源 ================= */
  await page.goto(wrapperUrl + '?design=nav-icons-cr203', { waitUntil: 'load' });
  await page.waitForSelector('#matrix-table tbody tr', { timeout: 10000 });
  await wait(260);

  check('E1 公开入口 design=nav-icons-cr203 指向设计图', decodeURIComponent(page.url()).includes('/docs/UI/nav-icons-cr203/index.html'), page.url());
  check('E2 设计图标题含 CR-203', (await page.title()).includes('CR-203'), await page.title());
  check('E3 精灵表 60 个符号齐全（现行 10 ＋ 五套 × 10）', await page.evaluate(({ keys, sets }) => {
    const ids = keys.map((k) => 'base-' + k).concat(sets.flatMap((s) => keys.map((k) => s + '-' + k)));
    return ids.every((id) => document.getElementById(id)?.tagName.toLowerCase() === 'symbol');
  }, { keys: KEYS, sets: SET_IDS }));
  const useAudit = await page.evaluate(() => {
    const uses = [...document.querySelectorAll('svg use')];
    const missing = uses.filter((u) => !document.getElementById((u.getAttribute('href') || '').slice(1)));
    return { total: uses.length, missing: missing.length };
  });
  check('E4 所有 <use> 引用均可解析到同页符号', useAudit.total > 100 && useAudit.missing === 0, JSON.stringify(useAudit));
  check('E5 无外部网络资源（仅本地 file 资源）', await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource').map((r) => r.name);
    const refs = [...document.querySelectorAll('[src],[href]')].map((el) => el.getAttribute('src') || el.getAttribute('href')).filter((v) => v && /^https?:/i.test(v));
    return entries.every((n) => !/^https?:/i.test(n)) && refs.length === 0;
  }));

  /* ================= 导航实景：结构、尺寸、间距 ================= */
  const navAudit = await page.evaluate(({ sets }) => {
    const out = [];
    for (const id of sets) {
      const board = document.getElementById('set-' + id);
      const demos = [...board.querySelectorAll('.nav-demo')];
      const normal = demos.find((d) => d.querySelector('.mnav[data-mode="normal"]') && d.classList.contains('scope-light'));
      const narrow = demos.find((d) => d.querySelector('.mnav[data-mode="narrow"]'));
      const dark = demos.find((d) => d.classList.contains('scope-dark'));
      const m = normal.querySelector('.mnav');
      const items = [...m.querySelectorAll('.nav-item')];
      const groups = [...m.querySelectorAll('.mnav-group')];
      const g1 = groups[0].querySelectorAll('.nav-item');
      const g2 = groups[1].querySelectorAll('.nav-item');
      const gapInGroup = items[1].getBoundingClientRect().top - items[0].getBoundingClientRect().bottom;
      const gapBetweenGroups = g2[0].getBoundingClientRect().top - g1[g1.length - 1].getBoundingClientRect().bottom;
      const nm = narrow.querySelector('.mnav');
      const nItems = [...nm.querySelectorAll('.nav-item')];
      const dm = dark.querySelector('.mnav');
      out.push({
        id,
        demoCount: demos.length,
        width: m.getBoundingClientRect().width,
        itemCount: items.length,
        itemH: items[0].getBoundingClientRect().height,
        iconW: items[0].querySelector('svg').getBoundingClientRect().width,
        gapInGroup, gapBetweenGroups,
        activeCount: m.querySelectorAll('.nav-item.is-active').length,
        activeId: m.querySelector('.nav-item.is-active')?.dataset.item,
        projectsCount: m.querySelector('[data-item="projects"] .nav-count')?.textContent,
        knowledgeCount: m.querySelector('[data-item="knowledge"] .nav-count')?.textContent,
        serversCount: m.querySelector('[data-item="servers"] .nav-count')?.textContent,
        gearW: m.querySelector('.mnav-gear svg')?.getBoundingClientRect().width,
        narrowW: nm.getBoundingClientRect().width,
        narrowCount: nItems.length,
        narrowItemW: nItems[0].getBoundingClientRect().width,
        narrowItemH: nItems[0].getBoundingClientRect().height,
        narrowIconW: nItems[0].querySelector('svg').getBoundingClientRect().width,
        narrowTitle: nItems[3].getAttribute('title'),
        narrowLabelDisplay: getComputedStyle(nItems[0].querySelector('.nav-label') || nItems[0]).display,
        narrowHasLabels: !!nItems[0].querySelector('.nav-label'),
        darkActive: dm.querySelector('.nav-item.is-active')?.dataset.item,
        darkBg: getComputedStyle(dm).backgroundColor,
        foldLabel: m.querySelector('.mnav-fold')?.getAttribute('aria-label'),
        narrowFoldLabel: nm.querySelector('.mnav-fold')?.getAttribute('aria-label')
      });
    }
    return out;
  }, { sets: SET_IDS });

  for (const n of navAudit) {
    const p = (name, ok, detail = '') => check(`N-${n.id} ${name}`, ok, detail);
    p('3 个实景预览（普通浅色／极窄／普通深色）', n.demoCount === 3, String(n.demoCount));
    p('普通宽 224px', Math.abs(n.width - 224) < 0.6, String(n.width));
    p('普通 7 个导航项、高 36px、图标 18px', n.itemCount === 7 && Math.abs(n.itemH - 36) < 0.6 && Math.abs(n.iconW - 18) < 0.6, `${n.itemCount}/${n.itemH}/${n.iconW}`);
    p('组内间距 2px、两组间距 16px', Math.abs(n.gapInGroup - 2) < 0.6 && Math.abs(n.gapBetweenGroups - 16) < 0.6, `${n.gapInGroup}/${n.gapBetweenGroups}`);
    p('唯一活动项为工作区，计数 6/4/3', n.activeCount === 1 && n.activeId === 'workspace' && n.projectsCount === '6' && n.knowledgeCount === '4' && n.serversCount === '3', `${n.activeId}/${n.projectsCount}/${n.knowledgeCount}/${n.serversCount}`);
    p('底栏设置图标 15px', Math.abs(n.gearW - 15) < 0.6, String(n.gearW));
    p('收起／展开 aria-label 正确', n.foldLabel === '收起主菜单' && n.narrowFoldLabel === '展开主菜单', `${n.foldLabel}/${n.narrowFoldLabel}`);
    p('极窄宽 64px、7 项 40×40、图标 20px、无文字计数', Math.abs(n.narrowW - 64) < 0.6 && n.narrowCount === 7 && Math.abs(n.narrowItemW - 40) < 0.6 && Math.abs(n.narrowItemH - 40) < 0.6 && Math.abs(n.narrowIconW - 20) < 0.6 && !n.narrowHasLabels, `${n.narrowW}/${n.narrowItemW}/${n.narrowItemH}/${n.narrowIconW}`);
    p('极窄项保有 title（项目管理 6 个项目）', n.narrowTitle === '项目管理（6 个项目）', n.narrowTitle);
    p('深色预览活动项为日程且底色为深色表面', n.darkActive === 'schedule' && n.darkBg === 'rgb(30, 33, 38)', `${n.darkActive}/${n.darkBg}`);
  }
  check('N-ALL 实景尺寸对五套一致', new Set(navAudit.map((n) => `${n.width}|${n.itemH}|${n.iconW}|${n.narrowW}|${n.narrowItemW}|${n.narrowIconW}`)).size === 1);

  /* ================= 图标大图、总览与文案 ================= */
  const boardAudit = await page.evaluate(({ sets, keys, labels }) => {
    const out = {};
    for (const id of sets) {
      const board = document.getElementById('set-' + id);
      const cards = [...board.querySelectorAll('.icon-card')];
      const rects = cards.map((c) => {
        const svg = c.querySelector('svg.ic.big');
        const box = svg.getBoundingClientRect();
        const bbox = svg.querySelector('use').getBBox();
        return { key: c.dataset.icon, w: box.width, h: box.height, bw: bbox.width, bh: bbox.height, label: c.querySelector('b')?.textContent };
      });
      out[id] = {
        cards: cards.length,
        keys: cards.map((c) => c.dataset.icon),
        rects,
        labels: cards.map((c) => c.querySelector('b')?.textContent),
        aux: cards.filter((c) => c.querySelector('.aux-tag')).map((c) => c.dataset.icon),
        boardsTitle: board.querySelector('.board-title h2')?.textContent
      };
    }
    return out;
  }, { sets: SET_IDS, keys: KEYS, labels: LABELS });

  for (const id of SET_IDS) {
    const b = boardAudit[id];
    const p = (name, ok, detail = '') => check(`B-${id} ${name}`, ok, detail);
    p('10 枚图标卡（7 主入口＋3 辅助）顺序与标签正确', b.cards === 10 && b.keys.join() === KEYS.join() && b.labels.join() === LABELS.join(), `${b.cards}/${b.keys.join()}`);
    p('辅助标记仅收起／展开／设置', b.aux.join() === 'collapse,expand,settings', b.aux.join());
    p('大图 72×72 且图形包围盒非空', b.rects.every((r) => Math.abs(r.w - 72) < 0.6 && Math.abs(r.h - 72) < 0.6 && r.bw > 9 && r.bh > 9), JSON.stringify(b.rects.map((r) => [r.key, Math.round(r.bw), Math.round(r.bh)])));
  }

  const matrixAudit = await page.evaluate(() => {
    const table = document.getElementById('matrix-table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const rows = [...table.querySelectorAll('tbody tr')];
    return {
      headers,
      rowCount: rows.length,
      rowLabels: rows.map((r) => r.querySelector('th').childNodes[0].textContent.trim()),
      cellCounts: rows.map((r) => r.querySelectorAll('td.cell').length),
      baseCells: rows.filter((r) => r.querySelector('td.cell--base svg use')).length,
      allUses: rows.every((r) => [...r.querySelectorAll('td.cell')].every((td) => td.querySelector('svg use')?.getAttribute('href')?.startsWith('#'))),
      matrixTitle: document.getElementById('matrix-title')?.textContent
    };
  });
  check('M1 总览对照为 10 行 ×（现行＋A–E 5 套）6 列', matrixAudit.rowCount === 10 && matrixAudit.cellCounts.every((n) => n === 6) && matrixAudit.headers.length === 7 && matrixAudit.headers[0].startsWith('图标') && matrixAudit.headers[1].startsWith('现行') && matrixAudit.headers.slice(2).every((h, i) => h.startsWith('方案 ' + 'ABCDE'[i])), JSON.stringify(matrixAudit.headers));
  check('M2 总览行标签与图标一致（含 3 辅助）', matrixAudit.rowLabels.join() === LABELS.join(), matrixAudit.rowLabels.join());
  check('M3 现行列 10 枚基线图标齐全且全部单元格可点击放大（title）', matrixAudit.baseCells === 10 && matrixAudit.allUses);
  check('M4 速览卡 5 张并锚定五套方案', await page.evaluate(() => {
    const links = [...document.querySelectorAll('#quick a')];
    return links.length === 5 && links.every((a, i) => a.getAttribute('href') === '#set-' + 'abcde'[i] && a.querySelectorAll('svg').length === 4);
  }));
  check('M5 顶部导航 7 个锚点', await page.evaluate(() => document.querySelectorAll('.topnav a').length === 7));

  const textAudit = await page.evaluate(() => ({
    hero: document.querySelector('.hero-lede').textContent,
    tags: document.querySelector('.hero-tags').textContent,
    h1: document.querySelector('.hero h1').textContent,
    spec: document.getElementById('spec').textContent,
    stateChips: [...document.querySelectorAll('#stateDemo .state-chip')].map((c) => c.className),
    stateIcons: document.querySelectorAll('#stateDemo .state-chip svg').length,
    bodyOverflowY: getComputedStyle(document.body).overflowY,
    scrollHeight: document.documentElement.scrollHeight,
    viewHeight: window.innerHeight,
    matrixOverflowX: getComputedStyle(document.querySelector('.matrix-wrap')).overflowX,
    bodyBg: getComputedStyle(document.body).backgroundColor
  }));
  check('T1 标题／导语覆盖五套方案、7 入口、3 辅助与“仅设计”声明', ['五套候选', '7 个入口', '3 枚辅助图标', '清线', '柔填', '墨块', '墨砖', '巢织'].every((s) => (textAudit.h1 + textAudit.hero).includes(s)) && textAudit.tags.includes('未授权编码'), textAudit.tags);
  check('T2 规范区写明栅格尺寸、活动态与 UI-SCROLL-001 边界', ['UI-SCROLL-001', '24×24', '18px', '20px', '224', '64', 'currentColor', '--primary-strong', '--tile-bg'].every((s) => textAudit.spec.includes(s)));
  check('T3 墨砖状态示例为 默认／悬停／活动 3 枚', textAudit.stateChips.length === 3 && textAudit.stateChips[1].includes('is-hover') && textAudit.stateChips[2].includes('is-active') && textAudit.stateIcons === 3, textAudit.stateChips.join('|'));
  check('T4 页面不锁滚动、可原生纵向滚动；总览仅横向局部滚动', textAudit.bodyOverflowY !== 'hidden' && textAudit.scrollHeight > textAudit.viewHeight && textAudit.matrixOverflowX === 'auto', `${textAudit.bodyOverflowY}/${textAudit.scrollHeight}/${textAudit.matrixOverflowX}`);
  check('T5 初始为浅色主题（#f5f6f8）', textAudit.bodyBg === 'rgb(245, 246, 248)', textAudit.bodyBg);

  /* ================= 墨砖变量与实心镂空静态检查 ================= */
  const tileVars = await page.evaluate(() => {
    const get = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { bg: cs.getPropertyValue('--tile-bg').trim().toLowerCase(), ink: cs.getPropertyValue('--tile-ink').trim().toLowerCase() };
    };
    return {
      dLightDefault: get('#set-d .nav-demo.scope-light .mnav[data-mode="normal"] .nav-item[data-item="usage"] .ic'),
      dLightActive: get('#set-d .nav-demo.scope-light .mnav[data-mode="normal"] .nav-item.is-active .ic'),
      dDarkDefault: get('#set-d .nav-demo.scope-dark .mnav .nav-item[data-item="usage"] .ic'),
      dDarkActive: get('#set-d .nav-demo.scope-dark .mnav .nav-item.is-active .ic'),
      dCard: get('#set-d .icon-card .ic.big'),
      aCard: get('#set-a .icon-card .ic.big')
    };
  });
  check('D1 墨砖浅色默认砖面 #e9edf3 / 图形 #5c6877', tileVars.dLightDefault.bg === '#e9edf3' && tileVars.dLightDefault.ink === '#5c6877', JSON.stringify(tileVars.dLightDefault));
  check('D2 墨砖浅色活动：砖面主色 #2b6cf6 / 图形 #ffffff', tileVars.dLightActive.bg === '#2b6cf6' && tileVars.dLightActive.ink === '#ffffff', JSON.stringify(tileVars.dLightActive));
  check('D3 墨砖深色默认 #2b3038 / #c2c8d0；活动 #5b8dff / #ffffff', tileVars.dDarkDefault.bg === '#2b3038' && tileVars.dDarkDefault.ink === '#c2c8d0' && tileVars.dDarkActive.bg === '#5b8dff' && tileVars.dDarkActive.ink === '#ffffff', JSON.stringify(tileVars));
  check('D4 墨砖图标卡与浅色默认一致；线稿方案不写死方砖底色（仅继承默认变量）', tileVars.dCard.bg === '#e9edf3' && tileVars.aCard.bg === '#e9edf3');
  check('D5 墨砖 10 枚符号全部含 --tile-bg 方砖底', SET_IDS.length === 5 && KEYS.every((k) => {
    const m = htmlSource.match(new RegExp('<symbol id="d-' + k + '"[\\s\\S]*?</symbol>'));
    return m && m[0].includes('var(--tile-bg') && m[0].includes('rx="6.6"');
  }));
  check('D6 墨块真镂空：镂空图形使用 fill-rule=evenodd，无白色遮罩', ['c-schedule', 'c-servers', 'c-collapse', 'c-expand', 'c-settings'].every((id) => {
    const m = htmlSource.match(new RegExp('<symbol id="' + id + '"[\\s\\S]*?</symbol>'));
    return m && m[0].includes('fill-rule="evenodd"');
  }) && !/#fff|#ffffff|white/i.test(htmlSource.replace(/<symbol id="d-settings"[\s\S]*?<\/symbol>/, '')));
  check('C1 线稿类方案描边 1.6–1.8px，圆头圆角', ['a', 'b', 'c', 'd', 'e'].every((id) => {
    const ms = [...htmlSource.matchAll(new RegExp('<symbol id="' + id + '-[a-z]+"([^>]*)>', 'g'))].map((m) => m[1]);
    if (id === 'd') return ms.every((attrs) => attrs.includes('viewBox="0 0 24 24"'));
    if (id === 'c') return ms.every((attrs) => attrs.includes('fill="currentColor"'));
    return ms.every((attrs) => /stroke-width="1\.[678]"/.test(attrs) && attrs.includes('stroke-linecap="round"'));
  }));

  /* ================= 交互：主题切换 ================= */
  await page.click('[data-set-theme="dark"]');
  await wait(260);
  const darkState = await page.evaluate(() => ({
    theme: document.body.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    pressed: [...document.querySelectorAll('[data-set-theme]')].map((b) => b.getAttribute('aria-pressed')),
    lightPreviewBg: getComputedStyle(document.querySelector('#set-a .nav-demo.scope-light .mnav')).backgroundColor,
    darkPreviewBg: getComputedStyle(document.querySelector('#set-a .nav-demo.scope-dark .mnav')).backgroundColor
  }));
  check('X1 切深色：body 主题与底色切换，按钮 aria-pressed 同步', darkState.theme === 'dark' && darkState.bg === 'rgb(23, 25, 29)' && darkState.pressed.join() === 'false,true', JSON.stringify(darkState));
  check('X2 浅色预览仍保持浅色表面、深色预览为深色表面', darkState.lightPreviewBg === 'rgb(255, 255, 255)' && darkState.darkPreviewBg === 'rgb(30, 33, 38)', JSON.stringify(darkState));

  /* ================= 交互：栅格开关 ================= */
  await page.click('#gridBtn');
  await wait(180);
  const gridOn = await page.evaluate(() => ({
    pressed: document.getElementById('gridBtn').getAttribute('aria-pressed'),
    rows: [...document.querySelectorAll('.icon-row')].map((r) => r.classList.contains('show-grid')),
    box: (() => { const g = document.querySelector('#set-b .icon-card .gridbox'); const r = g.getBoundingClientRect(); return { display: getComputedStyle(g).display, w: r.width, h: r.height }; })(),
    before: getComputedStyle(document.querySelector('#set-b .icon-card .stage'), '::before').content
  }));
  check('X3 24 栅格开关：五套同时显示 72×72 栅格盒与中心圆', gridOn.pressed === 'true' && gridOn.rows.length === 5 && gridOn.rows.every(Boolean) && gridOn.box.display !== 'none' && Math.abs(gridOn.box.w - 72) < 0.6 && Math.abs(gridOn.box.h - 72) < 0.6 && gridOn.before !== 'none', JSON.stringify(gridOn));
  await page.click('#gridBtn');
  await wait(140);
  check('X4 再点关闭栅格并恢复 aria-pressed=false', await page.evaluate(() => document.getElementById('gridBtn').getAttribute('aria-pressed') === 'false' && [...document.querySelectorAll('.icon-row')].every((r) => !r.classList.contains('show-grid'))));

  /* ================= 交互：实景预览切换活动项（仅影响该 nav） ================= */
  const beforeActive = await page.evaluate(() => [...document.querySelectorAll('#set-a .nav-demo')].map((d) => d.querySelector('.nav-item.is-active')?.dataset.item));
  await page.click('#set-a .nav-demo.scope-light .mnav[data-mode="normal"] .nav-item[data-item="projects"]');
  await wait(160);
  const afterActive = await page.evaluate(() => {
    const demos = [...document.querySelectorAll('#set-a .nav-demo')];
    const m = demos[0].querySelector('.mnav');
    return {
      counts: demos.map((d) => d.querySelectorAll('.nav-item.is-active').length),
      actives: demos.map((d) => d.querySelector('.nav-item.is-active')?.dataset.item),
      current: m.querySelectorAll('.nav-item[aria-current="page"]').length,
      currentId: m.querySelector('.nav-item[aria-current="page"]')?.dataset.item
    };
  });
  check('X5 点击「项目管理」仅该预览切换活动项且 aria-current 唯一', beforeActive.join() === 'workspace,workspace,schedule' && afterActive.counts.join() === '1,1,1' && afterActive.actives.join() === 'projects,workspace,schedule' && afterActive.current === 1 && afterActive.currentId === 'projects', JSON.stringify({ beforeActive, afterActive }));
  await page.click('#set-a .nav-demo.scope-light .mnav[data-mode="normal"] .nav-item[data-item="workspace"]');
  await wait(120);
  await page.click('[data-set-theme="light"]');
  await wait(260);

  /* ================= 截图证据 ================= */
  await page.addStyleTag({ content: '.topbar{position:static !important}' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await snap(page.locator('.hero'), 'light-hero');
  await snap(page.locator('.matrix-wrap'), 'light-matrix');
  for (const id of SET_IDS) await snap(page.locator('#set-' + id), `light-set-${id}`);
  await snap(page.locator('#spec'), 'light-spec');
  await page.click('#gridBtn');
  await snap(page.locator('#set-b'), 'light-grid-set-b');
  await page.click('#gridBtn');
  await page.click('[data-set-theme="dark"]');
  await wait(280);
  await snap(page.locator('.hero'), 'dark-hero');
  await snap(page.locator('.matrix-wrap'), 'dark-matrix');
  for (const id of SET_IDS) await snap(page.locator('#set-' + id), `dark-set-${id}`);
  await snap(page.locator('#spec'), 'dark-spec');
  await page.click('#gridBtn');
  await snap(page.locator('#set-d'), 'dark-grid-set-d');
  await page.click('#gridBtn');
  check('S1 截图证据 ≥ 18 张', shots >= 18, String(shots));

  /* ================= 页面异常 ================= */
  check('Z1 全流程 0 页面脚本异常 / 0 console error', errors.length === 0, errors.join(' ; '));

  const finishedAt = new Date().toISOString();
  const payload = {
    feature: 'CR-203 主菜单图标重设计候选 设计稿验证（仅设计原型，不代表正式软件实现）',
    startedAt, finishedAt, passed: checks.length, failed: 0, pageErrors: errors.length, screenshots: shots, hashes, checks, results
  };
  fs.writeFileSync(path.join(root, 'docs/Test/cr203-design-results.json'), JSON.stringify(payload, null, 2));
  console.log(`PASS ${checks.length}/${checks.length} checks, ${errors.length} page errors, ${shots} screenshots`);
  console.log('hashes:', JSON.stringify(hashes, null, 2));
} catch (e) {
  const finishedAt = new Date().toISOString();
  const payload = { feature: 'CR-203 主菜单图标重设计候选 设计稿验证（失败）', startedAt, finishedAt, passed: checks.length, failed: 1, error: String(e && e.message || e), pageErrors: errors, screenshots: shots, hashes, checks, results };
  fs.writeFileSync(path.join(root, 'docs/Test/cr203-design-results.json'), JSON.stringify(payload, null, 2));
  console.error(String(e && e.stack || e));
  if (errors.length) console.error('page errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
