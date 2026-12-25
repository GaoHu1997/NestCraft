// CR-205 设计稿验证：AI 侧栏与工作区图标重绘（UI-CR205-v1）——仅验证可操作设计稿，不修改或断言正式软件已实现。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/icons-cr205');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const wrapperUrl = pathToFileURL(wrapper).href;
const shotDir = path.join(root, 'docs/Test/screenshots/cr205-design');
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));

const hashFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const hashes = {
  'docs/UI/仿真原型UI.html': hashFile(wrapper),
  'docs/UI/icons-cr205/index.html': hashFile(path.join(dir, 'index.html')),
  'docs/UI/icons-cr205/icons.css': hashFile(path.join(dir, 'icons.css')),
  'docs/UI/icons-cr205/icons.js': hashFile(path.join(dir, 'icons.js')),
  'docs/UI/icons-cr205/refs/ref-1-ai-sidebar.png': hashFile(path.join(dir, 'refs/ref-1-ai-sidebar.png')),
  'docs/UI/icons-cr205/refs/ref-2-workspace.png': hashFile(path.join(dir, 'refs/ref-2-workspace.png'))
};
const htmlSource = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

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

const RGB = {
  mutedL: 'rgb(134, 144, 156)', ink2L: 'rgb(78, 89, 105)', primaryL: 'rgb(43, 108, 246)',
  primaryStrongL: 'rgb(31, 94, 230)', primarySoftL: 'rgb(238, 243, 255)', surface3L: 'rgb(242, 243, 245)',
  surfaceL: 'rgb(255, 255, 255)', bgL: 'rgb(245, 246, 248)',
  mutedD: 'rgb(154, 163, 174)', ink2D: 'rgb(194, 200, 208)', primaryD: 'rgb(91, 141, 255)',
  primaryStrongD: 'rgb(123, 164, 255)', primarySoftD: 'rgb(30, 42, 68)', surface3D: 'rgb(42, 46, 53)',
  surfaceD: 'rgb(30, 33, 38)', bgD: 'rgb(23, 25, 29)'
};

try {
  /* ================= E：入口与资源 ================= */
  await page.goto(wrapperUrl + '?design=icons-cr205', { waitUntil: 'load' });
  await page.waitForSelector('#menuScenes .mnav', { timeout: 10000 });
  await wait(300);

  check('E1 公开入口 design=icons-cr205 指向设计图', decodeURIComponent(page.url()).includes('/docs/UI/icons-cr205/index.html'), page.url());
  check('E2 设计图标题含 CR-205', (await page.title()).includes('CR-205'), await page.title());
  check('E3 精灵表含 2 枚重绘符号与 11 枚基线符号', await page.evaluate(() => {
    const ids = ['ic-aiSidebar', 'ic-workspace', 'm-usage', 'm-schedule', 'm-projects', 'm-knowledge', 'm-servers', 'm-database', 'm-collapse', 'm-expand', 'm-settings', 'm-monitor', 'm-plus'];
    return ids.every((id) => document.getElementById(id)?.tagName.toLowerCase() === 'symbol');
  }));
  const useAudit = await page.evaluate(() => {
    const uses = [...document.querySelectorAll('svg use')];
    const missing = uses.filter((u) => !document.getElementById((u.getAttribute('href') || '').slice(1)));
    return { total: uses.length, missing: missing.length };
  });
  check('E4 所有 <use> 均可解析到同页符号', useAudit.total > 20 && useAudit.missing === 0, JSON.stringify(useAudit));
  check('E5 无外部网络资源', await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource').map((r) => r.name);
    const refs = [...document.querySelectorAll('[src],[href]')].map((el) => el.getAttribute('src') || el.getAttribute('href')).filter((v) => v && /^https?:/i.test(v));
    return entries.every((n) => !/^https?:/i.test(n)) && refs.length === 0;
  }));
  const refAudit = await page.evaluate(() => [...document.querySelectorAll('.ref-frame img')].map((img) => ({ src: img.getAttribute('src'), complete: img.complete, nw: img.naturalWidth, nh: img.naturalHeight, w: Math.round(img.getBoundingClientRect().width) })));
  check('E6 参考截图 2 张均已加载且尺寸正确', refAudit.length === 2 && refAudit[0].nw === 81 && refAudit[0].nh === 69 && refAudit[1].nw === 73 && refAudit[1].nh === 72 && refAudit.every((r) => r.complete), JSON.stringify(refAudit));
  check('E7 参考截图按 2× 显示', refAudit[0].w === 162 && refAudit[1].w === 146, JSON.stringify(refAudit.map((r) => r.w)));

  /* ================= C：参考对照 ================= */
  const cmpAudit = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.compare-card')];
    return cards.map((c) => ({
      icon: c.dataset.icon,
      index: c.querySelector('.cmp-index')?.textContent.trim(),
      title: c.querySelector('.cmp-head h3')?.textContent.trim(),
      desc: c.querySelector('.cmp-head p')?.textContent.trim(),
      refAlt: c.querySelector('.ref-frame img')?.getAttribute('alt') || '',
      refCap: c.querySelector('.cmp-fig figcaption')?.textContent.trim(),
      redrawCap: c.querySelectorAll('.cmp-fig figcaption')[1]?.textContent.trim(),
      demoW: c.querySelector('.demo-stage svg')?.getBoundingClientRect().width,
      demoUse: c.querySelector('.demo-stage use')?.getAttribute('href'),
      notes: [...c.querySelectorAll('.cmp-notes li')].map((l) => l.textContent.trim())
    }));
  });
  check('C1 对照卡为 AI 侧栏与工作区两枚', cmpAudit.length === 2 && cmpAudit[0].icon === 'aiSidebar' && cmpAudit[0].title === 'AI 侧栏' && cmpAudit[1].icon === 'workspace' && cmpAudit[1].title === '工作区', JSON.stringify(cmpAudit.map((c) => [c.icon, c.title])));
  check('C2 卡片标明 图 1 / 图 2 与用途', cmpAudit[0].index === '图 1' && cmpAudit[1].index === '图 2' && cmpAudit[0].desc.includes('AI 侧栏') && cmpAudit[1].desc.includes('工作区'), JSON.stringify(cmpAudit.map((c) => c.desc)));
  check('C3 参考截图带可读替代文本', cmpAudit[0].refAlt.includes('AI 侧栏') && cmpAudit[0].refAlt.includes('参考截图') && cmpAudit[1].refAlt.includes('工作区') && cmpAudit[1].refAlt.includes('参考截图'));
  check('C4 图注含原截图尺寸与重绘命名', cmpAudit[0].refCap.includes('81×69') && cmpAudit[0].redrawCap.includes('aiSidebar') && cmpAudit[1].refCap.includes('73×72') && cmpAudit[1].redrawCap.includes('workspace'), JSON.stringify(cmpAudit.map((c) => [c.refCap, c.redrawCap])));
  check('C5 重绘大图 120px 且引用重绘符号', Math.abs(cmpAudit[0].demoW - 120) < 0.6 && Math.abs(cmpAudit[1].demoW - 120) < 0.6 && cmpAudit[0].demoUse === '#ic-aiSidebar' && cmpAudit[1].demoUse === '#ic-workspace', JSON.stringify(cmpAudit.map((c) => [c.demoW, c.demoUse])));
  check('C6 两卡各 3 条重绘说明且覆盖关键结构', cmpAudit.every((c) => c.notes.length === 3) && cmpAudit[0].notes.join('').includes('星芒') && cmpAudit[0].notes.join('').includes('粗体「A」') && cmpAudit[0].notes.join('').includes('「i」') && cmpAudit[1].notes.join('').includes('四瓣') && cmpAudit[1].notes.join('').includes('加号'), JSON.stringify(cmpAudit.map((c) => c.notes.length)));

  /* ================= B：重绘图标符号 ================= */
  const symAudit = await page.evaluate(() => {
    const audit = (id) => {
      const s = document.getElementById(id);
      const html = s.innerHTML;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', s.getAttribute('viewBox'));
      svg.style.cssText = 'width:240px;height:240px;position:absolute;left:-9999px;top:0';
      svg.innerHTML = html;
      document.body.appendChild(svg);
      const bb = svg.getBBox();
      document.body.removeChild(svg);
      return {
        viewBox: s.getAttribute('viewBox'), fill: s.getAttribute('fill'), stroke: s.getAttribute('stroke'),
        strokeWidth: s.getAttribute('stroke-width'), cap: s.getAttribute('stroke-linecap'), join: s.getAttribute('stroke-linejoin'),
        paths: s.querySelectorAll('path').length, circles: s.querySelectorAll('circle').length,
        hasRawColor: /#[0-9a-f]{3,8}|rgb\(|white|black/i.test(html),
        bbox: [bb.x, bb.y, bb.width, bb.height]
      };
    };
    return { ai: audit('ic-aiSidebar'), ws: audit('ic-workspace') };
  });
  for (const [label, s, paths, circles] of [['aiSidebar', symAudit.ai, 4, 1], ['workspace', symAudit.ws, 6, 0]]) {
    check(`B-${label} viewBox 24×24`, s.viewBox === '0 0 24 24', s.viewBox);
    check(`B-${label} 默认无填充、currentColor、1.7px 圆头圆角`, s.fill === 'none' && s.stroke === 'currentColor' && parseFloat(s.strokeWidth) === 1.7 && s.cap === 'round' && s.join === 'round', JSON.stringify([s.fill, s.stroke, s.strokeWidth, s.cap, s.join]));
    check(`B-${label} 路径数 ${paths}＋圆 ${circles}`, s.paths === paths && s.circles === circles, `${s.paths}/${s.circles}`);
    check(`B-${label} 符号内无色值硬编码`, !s.hasRawColor);
    const [bx, by, bw, bh] = s.bbox;
    check(`B-${label} 几何位于 24 栅格内且不贴边`, bx >= 1.5 && by >= 1.5 && bx + bw <= 22.6 && by + bh <= 22.6 && bw >= 17 && bh >= 17, JSON.stringify(s.bbox.map((n) => Math.round(n * 100) / 100)));
  }
  check('B-aiSidebar 几何包围盒符合字标＋星芒', Math.abs(symAudit.ai.bbox[0] - 3.5) < 0.05 && Math.abs(symAudit.ai.bbox[0] + symAudit.ai.bbox[2] - 22.25) < 0.05 && Math.abs(symAudit.ai.bbox[1] - 2.25) < 0.05 && Math.abs(symAudit.ai.bbox[1] + symAudit.ai.bbox[3] - 20.5) < 0.05, JSON.stringify(symAudit.ai.bbox.map((n) => Math.round(n * 100) / 100)));
  check('B-workspace 四瓣回环对称包围盒', Math.abs(symAudit.ws.bbox[0] - 2.49) < 0.12 && Math.abs(symAudit.ws.bbox[0] + symAudit.ws.bbox[2] - 21.51) < 0.12 && Math.abs(symAudit.ws.bbox[1] - 2.49) < 0.12 && Math.abs(symAudit.ws.bbox[2] - symAudit.ws.bbox[3]) < 0.05, JSON.stringify(symAudit.ws.bbox.map((n) => Math.round(n * 100) / 100)));

  /* ================= 图标板 ================= */
  const boardAudit = await page.evaluate(() => [...document.querySelectorAll('.icon-board')].map((b) => ({
    icon: b.dataset.icon, tag: b.querySelector('.ib-tag')?.textContent.trim(), code: b.querySelector('.ib-top code')?.textContent.trim(),
    big: b.querySelector('.ib-big svg')?.getBoundingClientRect().width, use: b.querySelector('.ib-big use')?.getAttribute('href'),
    ladder: [...b.querySelectorAll('.ladder-item')].map((l) => ({ size: Math.round(l.querySelector('svg').getBoundingClientRect().width), label: l.querySelector('small')?.textContent.trim() })),
    gridOverlay: !!b.querySelector('.grid-overlay')
  })));
  check('BR1 两枚图标板：图 1→AI 侧栏／图 2→工作区', boardAudit.length === 2 && boardAudit[0].tag === '图 1 → AI 侧栏' && boardAudit[0].code === 'aiSidebar' && boardAudit[1].tag === '图 2 → 工作区' && boardAudit[1].code === 'workspace', JSON.stringify(boardAudit.map((b) => [b.tag, b.code])));
  check('BR2 图标板大图 132px 且带栅格层', boardAudit.every((b) => Math.abs(b.big - 132) < 0.6 && b.gridOverlay && b.use === '#ic-' + b.icon), JSON.stringify(boardAudit.map((b) => [b.big, b.use])));
  check('BR3 尺寸阶梯：aiSidebar 15/18/24/32，workspace 15/18/20/32', JSON.stringify(boardAudit[0].ladder.map((l) => l.size)) === '[15,18,24,32]' && JSON.stringify(boardAudit[1].ladder.map((l) => l.size)) === '[15,18,20,32]', JSON.stringify(boardAudit.map((b) => b.ladder.map((l) => l.size))));

  /* ================= N：主菜单实景 ================= */
  const menuAudit = await page.evaluate(() => [...document.querySelectorAll('.mnav[data-preview]')].map((m) => {
    const items = [...m.querySelectorAll('.nav-item')];
    const groups = [...m.querySelectorAll('.mnav-group')];
    const g1 = groups[0].querySelectorAll('.nav-item');
    const g2 = groups[1].querySelectorAll('.nav-item');
    const ws = m.querySelector('[data-item="workspace"]');
    const scope = m.closest('.nav-demo');
    const narrow = m.dataset.mode === 'narrow';
    const active = m.querySelector('.nav-item.is-active');
    return {
      scene: m.dataset.preview, mode: m.dataset.mode, theme: scope.classList.contains('scope-dark') ? 'dark' : 'light',
      width: Math.round(m.getBoundingClientRect().width), itemCount: items.length,
      itemH: Math.round(items[0].getBoundingClientRect().height),
      iconW: Math.round(m.querySelector('.nav-ico svg').getBoundingClientRect().width),
      gapIn: Math.round(g2[0].getBoundingClientRect().top - g1[g1.length - 1].getBoundingClientRect().bottom),
      gapBetween: Math.round(g2[0].getBoundingClientRect().top - g1[g1.length - 1].getBoundingClientRect().bottom) + Math.round(g1[0].getBoundingClientRect().height) - Math.round(g1[0].getBoundingClientRect().height),
      between: Math.round(g2[0].getBoundingClientRect().top - g1[g1.length - 1].getBoundingClientRect().bottom),
      inGroup: Math.round(items[1].getBoundingClientRect().top - items[0].getBoundingClientRect().bottom),
      activeId: active?.dataset.item, activeCount: m.querySelectorAll('.nav-item.is-active').length,
      activeCurrent: active?.getAttribute('aria-current'),
      wsUse: ws.querySelector('use')?.getAttribute('href'),
      wsTitle: ws.getAttribute('title'),
      wsAria: narrow ? ws.getAttribute('aria-label') : null,
      wsHasLabel: narrow ? !!ws.querySelector('.nav-txt') && getComputedStyle(ws.querySelector('.nav-txt')).display !== 'none' : true,
      wsHasCount: narrow ? !!ws.querySelector('.nav-count') && getComputedStyle(ws.querySelector('.nav-count')).display !== 'none' : true,
      counts: [...m.querySelectorAll('.nav-count')].map((c) => c.textContent.trim()),
      bg: getComputedStyle(m).backgroundColor,
      foldLabel: m.querySelector('.mnav-toggle')?.getAttribute('aria-label')
    };
  }));
  const expectedActive = { 'menu-normal-light': 'workspace', 'menu-narrow-light': 'schedule', 'menu-normal-dark': 'projects', 'menu-narrow-dark': 'workspace' };
  check('N1 主菜单实景 4 组（普通／极窄 × 浅色／深色）', menuAudit.length === 4 && menuAudit.every((m) => expectedActive[m.scene] === m.activeId), JSON.stringify(menuAudit.map((m) => [m.scene, m.mode, m.theme, m.activeId])));
  for (const m of menuAudit) {
    const narrow = m.mode === 'narrow';
    const p = (name, ok, detail = '') => check(`N-${m.scene} ${name}`, ok, detail);
    p('普通 224px／图标 18px／项 36px；极窄 64px／图标 20px／项 40×40 且无可见文字与计数', narrow ? (m.width === 64 && m.iconW === 20 && m.itemH === 40 && !m.wsHasLabel && !m.wsHasCount) : (m.width === 224 && m.iconW === 18 && m.itemH === 36), `${m.width}/${m.iconW}/${m.itemH}/${m.wsHasLabel}/${m.wsHasCount}`);
    p('7 个入口、唯一活动项带 aria-current=page', m.itemCount === 7 && m.activeCount === 1 && m.activeCurrent === 'page', `${m.itemCount}/${m.activeCount}/${m.activeCurrent}`);
    p('组内间距 2px、组间 16px', m.inGroup === 2 && m.between === 16, `${m.inGroup}/${m.between}`);
    p('工作区使用重绘图标 #ic-workspace', m.wsUse === '#ic-workspace', m.wsUse);
    p('计数 6／4／3 保留', JSON.stringify(m.counts) === '["6","4","3"]', JSON.stringify(m.counts));
    p('「工作区」title 语义为 工作区', m.wsTitle === '工作区', m.wsTitle);
    if (narrow) p('极窄「工作区」aria-label 保留', m.wsAria === '工作区', m.wsAria);
    p('折叠按钮 aria-label 正确', m.foldLabel === (narrow ? '展开主菜单' : '收起主菜单'), m.foldLabel);
    p('菜单底色随主题', m.bg === (m.theme === 'dark' ? RGB.surfaceD : RGB.surfaceL), m.bg);
  }
  check('N2 普通两套均为 224/18/36，极窄两套均为 64/20/40', menuAudit.filter((m) => m.mode === 'normal').every((m) => m.width === 224 && m.iconW === 18 && m.itemH === 36) && menuAudit.filter((m) => m.mode === 'narrow').every((m) => m.width === 64 && m.iconW === 20 && m.itemH === 40));

  // 状态色：活动「工作区」图标 --primary-strong；默认 --muted；悬停 --ink-2
  const colorAudit = await page.evaluate(() => {
    const ic = (sel) => { const el = document.querySelector(sel); return el ? { color: getComputedStyle(el).color, bg: getComputedStyle(el.closest('.nav-item') || el).backgroundColor } : null; };
    return {
      activeWs: ic('[data-preview="menu-normal-light"] [data-item="workspace"] .nav-ico'),
      defaultWs: ic('[data-preview="menu-normal-dark"] [data-item="workspace"] .nav-ico'),
      activeWsDark: ic('[data-preview="menu-narrow-dark"] [data-item="workspace"] .nav-ico')
    };
  });
  check('N3 浅色活动「工作区」图标 --primary-strong／--primary-soft 底', colorAudit.activeWs && colorAudit.activeWs.color === RGB.primaryStrongL && colorAudit.activeWs.bg === RGB.primarySoftL, JSON.stringify(colorAudit.activeWs));
  check('N4 深色普通「工作区」默认图标 --muted', colorAudit.defaultWs && colorAudit.defaultWs.color === RGB.mutedD, JSON.stringify(colorAudit.defaultWs));
  check('N5 深色极窄活动「工作区」图标 --primary-strong', colorAudit.activeWsDark && colorAudit.activeWsDark.color === RGB.primaryStrongD && colorAudit.activeWsDark.bg === RGB.primarySoftD, JSON.stringify(colorAudit.activeWsDark));

  // 悬停态：真实指针悬停「工作区」项
  await page.locator('[data-preview="menu-normal-light"]').scrollIntoViewIfNeeded();
  await page.hover('[data-preview="menu-normal-light"] [data-item="projects"]');
  await wait(200);
  const hoverAudit = await page.evaluate(() => {
    const item = document.querySelector('[data-preview="menu-normal-light"] [data-item="projects"]');
    return { color: getComputedStyle(item.querySelector('.nav-ico')).color, bg: getComputedStyle(item).backgroundColor };
  });
  check('N6 悬停导航项（非活动「项目管理」）：图标 --ink-2、项底 --surface-3', hoverAudit.color === RGB.ink2L && hoverAudit.bg === RGB.surface3L, JSON.stringify(hoverAudit));
  await page.mouse.move(4, 4);
  await wait(120);

  // 点击切换活动项（仅该预览）
  await page.click('[data-preview="menu-normal-light"] [data-item="projects"]');
  await wait(160);
  const clickAudit = await page.evaluate(() => {
    const m = document.querySelector('[data-preview="menu-normal-light"]');
    const other = document.querySelector('[data-preview="menu-narrow-light"]');
    return {
      active: m.querySelector('.is-active')?.dataset.item, count: m.querySelectorAll('.is-active').length,
      current: m.querySelector('[aria-current="page"]')?.dataset.item,
      wsActive: m.querySelector('[data-item="workspace"]').classList.contains('is-active'),
      otherActive: other.querySelector('.is-active')?.dataset.item
    };
  });
  check('N7 点击「项目管理」仅该预览切换活动项与 aria-current', clickAudit.active === 'projects' && clickAudit.count === 1 && clickAudit.current === 'projects' && !clickAudit.wsActive && clickAudit.otherActive === 'schedule', JSON.stringify(clickAudit));
  await snap(page.locator('[data-scene="menu-normal-light"]'), 'menu-click-projects');
  await page.click('[data-preview="menu-normal-light"] [data-item="workspace"]');
  await wait(120);

  /* ================= A：AI 侧栏开关实景 ================= */
  const aiAudit = await page.evaluate(() => [...document.querySelectorAll('#aiSceneLight, #aiSceneDark')].map((card) => {
    const top = card.querySelector('.pw-top');
    const toggle = top.querySelector('.pw-ai-toggle');
    const svg = toggle.querySelector('svg');
    const frame = card.querySelector('.pw-frame');
    const scoped = frame.classList.contains('scope-dark') ? 'dark' : 'light';
    const samples = [...card.querySelectorAll('.sc-states .pw-ai-toggle.sample')].map((s) => ({ state: s.dataset.state, color: getComputedStyle(s).color, bg: getComputedStyle(s).backgroundColor, shadow: getComputedStyle(s).boxShadow }));
    return {
      id: card.id, scoped, topH: Math.round(top.getBoundingClientRect().height), topBg: getComputedStyle(top).backgroundColor,
      hasTabs: top.querySelectorAll('.pw-tab').length, toggleW: Math.round(toggle.getBoundingClientRect().width), toggleH: Math.round(toggle.getBoundingClientRect().height),
      iconW: Math.round(svg.getBoundingClientRect().width), use: toggle.querySelector('use')?.getAttribute('href'),
      aria: toggle.getAttribute('aria-label'), title: toggle.getAttribute('title'), pressed: toggle.getAttribute('aria-pressed'),
      color: getComputedStyle(toggle).color, bg: getComputedStyle(toggle).backgroundColor, samples
    };
  }));
  check('A1 项目页顶栏实景 2 组（浅色／深色）', aiAudit.length === 2 && aiAudit[0].id === 'aiSceneLight' && aiAudit[0].scoped === 'light' && aiAudit[1].id === 'aiSceneDark' && aiAudit[1].scoped === 'dark', JSON.stringify(aiAudit.map((a) => [a.id, a.scoped])));
  for (const a of aiAudit) {
    const p = (name, ok, detail = '') => check(`A-${a.scoped} ${name}`, ok, detail);
    p('顶栏高 44px、5 个页签', a.topH === 44 && a.hasTabs === 5, `${a.topH}/${a.hasTabs}`);
    p('开关 30×30、图标 18px、使用 #ic-aiSidebar', a.toggleW === 30 && a.toggleH === 30 && a.iconW === 18 && a.use === '#ic-aiSidebar', `${a.toggleW}/${a.toggleH}/${a.iconW}/${a.use}`);
    p('默认态：aria-label=AI 侧栏、pressed=false、title=展开 AI 侧栏、--muted 透明底', a.aria === 'AI 侧栏' && a.pressed === 'false' && a.title === '展开 AI 侧栏' && a.color === (a.scoped === 'dark' ? RGB.mutedD : RGB.mutedL) && a.bg === 'rgba(0, 0, 0, 0)', `${a.aria}/${a.pressed}/${a.title}/${a.color}/${a.bg}`);
    p('三态样本齐全（默认／悬停／展开）', a.samples.map((s) => s.state).join(',') === 'default,hover,on', JSON.stringify(a.samples.map((s) => s.state)));
    const [s0, s1, s2] = a.samples;
    const muted = a.scoped === 'dark' ? RGB.mutedD : RGB.mutedL;
    const primary = a.scoped === 'dark' ? RGB.primaryD : RGB.primaryL;
    const soft = a.scoped === 'dark' ? RGB.primarySoftD : RGB.primarySoftL;
    p('样本默认态 --muted 透明底', s0.color === muted && s0.bg === 'rgba(0, 0, 0, 0)', JSON.stringify(s0));
    p('样本悬停态 --primary／--primary-soft', s1.color === primary && s1.bg === soft, JSON.stringify(s1));
    p('样本展开态 --primary／--primary-soft＋1px 内描边', s2.color === primary && s2.bg === soft && s2.shadow.includes('inset'), JSON.stringify(s2));
  }
  check('A2 深色顶栏底色为 --surface', aiAudit[1].topBg === RGB.surfaceD, aiAudit[1].topBg);

  // 真实指针悬停 live 开关
  await page.locator('#aiSceneLight').scrollIntoViewIfNeeded();
  await page.hover('#aiToggleLive');
  await wait(220);
  const liveHover = await page.evaluate(() => { const el = document.getElementById('aiToggleLive'); return { color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }; });
  check('A3 悬停 live 开关：--primary／--primary-soft 底', liveHover.color === RGB.primaryL && liveHover.bg === RGB.primarySoftL, JSON.stringify(liveHover));
  await page.mouse.move(4, 4);
  await wait(150);

  // 点击 live 开关 → 按下（展开）
  await page.click('#aiToggleLive');
  await wait(200);
  const liveOn = await page.evaluate(() => {
    const el = document.getElementById('aiToggleLive');
    return { on: el.classList.contains('on'), pressed: el.getAttribute('aria-pressed'), title: el.getAttribute('title'), state: document.getElementById('aiToggleState')?.textContent, color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow };
  });
  check('A4 点击开关进入展开态：.on、pressed=true、title=收起 AI 侧栏、状态文案更新', liveOn.on && liveOn.pressed === 'true' && liveOn.title === '收起 AI 侧栏' && liveOn.state === '已展开 · 按下态', JSON.stringify(liveOn));
  check('A5 展开态 --primary／--primary-soft＋内描边', liveOn.color === RGB.primaryL && liveOn.bg === RGB.primarySoftL && liveOn.shadow.includes('inset'), JSON.stringify(liveOn));
  await snap(page.locator('#aiSceneLight'), 'ai-toggle-on');
  await page.click('#aiToggleLive');
  await wait(200);
  const liveOff = await page.evaluate(() => {
    const el = document.getElementById('aiToggleLive');
    return { on: el.classList.contains('on'), pressed: el.getAttribute('aria-pressed'), title: el.getAttribute('title'), state: document.getElementById('aiToggleState')?.textContent };
  });
  check('A6 再次点击恢复收起态', !liveOff.on && liveOff.pressed === 'false' && liveOff.title === '展开 AI 侧栏' && liveOff.state === '已收起 · 默认态', JSON.stringify(liveOff));

  /* ================= W：工作区页头实景 ================= */
  const wsAudit = await page.evaluate(() => [...document.querySelectorAll('#wsSceneLight, #wsSceneDark')].map((card) => {
    const head = card.querySelector('.ws-tree-head');
    const ico = head.querySelector('.ws-tree-ico');
    const svg = ico.querySelector('svg');
    const scope = card.querySelector('.ws-frame');
    return {
      id: card.id, scoped: scope.classList.contains('scope-dark') ? 'dark' : 'light',
      headH: Math.round(head.getBoundingClientRect().height), iconW: svg.getBoundingClientRect().width, use: svg.querySelector('use')?.getAttribute('href'),
      color: getComputedStyle(ico).color, title: head.querySelector('b')?.textContent, count: head.querySelector('.ws-count')?.textContent, countTitle: head.querySelector('.ws-count')?.getAttribute('title'), addLabel: head.querySelector('.ws-add-btn')?.getAttribute('aria-label')
    };
  }));
  check('W1 工作区页头实景 2 组（浅色／深色）', wsAudit.length === 2 && wsAudit[0].id === 'wsSceneLight' && wsAudit[1].id === 'wsSceneDark' && wsAudit[0].scoped === 'light' && wsAudit[1].scoped === 'dark', JSON.stringify(wsAudit.map((w) => [w.id, w.scoped])));
  for (const w of wsAudit) {
    const p = (name, ok, detail = '') => check(`W-${w.scoped} ${name}`, ok, detail);
    p('页头 44px、图标 15px、使用 #ic-workspace', w.headH === 44 && Math.abs(w.iconW - 15) < 0.6 && w.use === '#ic-workspace', `${w.headH}/${w.iconW}/${w.use}`);
    p('图标色 --ink-2 随主题', w.color === (w.scoped === 'dark' ? RGB.ink2D : RGB.ink2L), w.color);
    p('标题「工作区」、计数胶囊「6 个项目」且 title 保留', w.title === '工作区' && w.count === '6 个项目' && w.countTitle === '6 个项目 · 19 个会话', `${w.title}/${w.count}/${w.countTitle}`);
    p('添加项目按钮 aria-label 保留', w.addLabel === '添加项目', w.addLabel);
  }

  /* ================= S：状态对照 ================= */
  const stateAudit = await page.evaluate(() => {
    const grab = (sel) => { const el = document.querySelector(sel); if (!el) return null; return { color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }; };
    const navIco = (sel) => { const tile = document.querySelector(sel); const ico = tile?.querySelector('.nav-ico'); return tile && ico ? { color: getComputedStyle(ico).color, bg: getComputedStyle(tile).backgroundColor } : null; };
    const ai = (sel) => { const tile = document.querySelector(sel); const btn = tile?.querySelector('.pw-ai-toggle'); return tile && btn ? { color: getComputedStyle(btn).color, bg: getComputedStyle(btn).backgroundColor, shadow: getComputedStyle(btn).boxShadow } : null; };
    const row = (root) => ({ root, navDefault: navIco(`${root} .st-nav-default`), navHover: navIco(`${root} .st-nav-hover`), navActive: navIco(`${root} .st-nav-active`), aiDefault: ai(`${root} .st-ai-default`), aiHover: ai(`${root} .st-ai-hover`), aiOn: ai(`${root} .st-ai-on`) });
    const stateRows = [...document.querySelectorAll('#states .state-row')];
    return { tiles: document.querySelectorAll('#states .state-tile').length, rows: stateRows.map((r, i) => ({ scope: r.classList.contains('scope-dark') ? 'dark' : 'light', index: i })) };
  });
  const stateCss = await page.evaluate(() => {
    const out = {};
    for (const [key, scope] of [['light', '.scope-light'], ['dark', '.scope-dark']]) {
      const rows = [...document.querySelectorAll('#states .state-row')].filter((r) => r.classList.contains(scope.slice(1)));
      const pick = (sel, child, ownBg = false) => { for (const row of rows) { const host = row.querySelector(sel); if (!host) continue; const el = host.querySelector(child); if (!el) continue; return { color: getComputedStyle(el).color, bg: getComputedStyle(ownBg ? el : host).backgroundColor, shadow: getComputedStyle(el).boxShadow }; } return null; };
      out[key] = {
        navDefault: pick('.st-nav-default', '.nav-ico'), navHover: pick('.st-nav-hover', '.nav-ico'), navActive: pick('.st-nav-active', '.nav-ico'),
        aiDefault: pick('.st-ai-default', '.pw-ai-toggle', true), aiHover: pick('.st-ai-hover', '.pw-ai-toggle', true), aiOn: pick('.st-ai-on', '.pw-ai-toggle', true)
      };
    }
    return out;
  });
  check('S1 状态对照 12 格（2 图标 × 2 主题 × 3 状态）', stateAudit.tiles === 12 && stateAudit.rows.length === 4 && stateAudit.rows.filter((r) => r.scope === 'light').length === 2 && stateAudit.rows.filter((r) => r.scope === 'dark').length === 2, JSON.stringify(stateAudit));
  check('S2 浅色 workspace：默认 --muted／悬停 --ink-2＋--surface-3／活动 --primary-strong＋--primary-soft', stateCss.light.navDefault.color === RGB.mutedL && stateCss.light.navDefault.bg === RGB.surfaceL && stateCss.light.navHover.color === RGB.ink2L && stateCss.light.navHover.bg === RGB.surface3L && stateCss.light.navActive.color === RGB.primaryStrongL && stateCss.light.navActive.bg === RGB.primarySoftL, JSON.stringify(stateCss.light));
  check('S3 浅色 aiSidebar：默认 --muted／悬停 --primary＋--primary-soft／展开 --primary＋内描边', stateCss.light.aiDefault.color === RGB.mutedL && stateCss.light.aiDefault.bg === 'rgba(0, 0, 0, 0)' && stateCss.light.aiHover.color === RGB.primaryL && stateCss.light.aiHover.bg === RGB.primarySoftL && stateCss.light.aiOn.color === RGB.primaryL && stateCss.light.aiOn.bg === RGB.primarySoftL && stateCss.light.aiOn.shadow.includes('inset'), JSON.stringify(stateCss.light));
  check('S4 深色 workspace：默认 --muted／悬停 --ink-2＋--surface-3／活动 --primary-strong＋--primary-soft', stateCss.dark.navDefault.color === RGB.mutedD && stateCss.dark.navHover.color === RGB.ink2D && stateCss.dark.navHover.bg === RGB.surface3D && stateCss.dark.navActive.color === RGB.primaryStrongD && stateCss.dark.navActive.bg === RGB.primarySoftD, JSON.stringify(stateCss.dark));
  check('S5 深色 aiSidebar：默认 --muted 透明底／悬停 --primary＋--primary-soft／展开 --primary＋内描边', stateCss.dark.aiDefault.color === RGB.mutedD && stateCss.dark.aiDefault.bg === 'rgba(0, 0, 0, 0)' && stateCss.dark.aiHover.color === RGB.primaryD && stateCss.dark.aiHover.bg === RGB.primarySoftD && stateCss.dark.aiOn.color === RGB.primaryD && stateCss.dark.aiOn.bg === RGB.primarySoftD && stateCss.dark.aiOn.shadow.includes('inset'), JSON.stringify(stateCss.dark));

  /* ================= T：文案、主题切换、栅格与滚动边界 ================= */
  const copyAudit = await page.evaluate(() => ({
    hero: document.querySelector('.hero-lede')?.textContent || '',
    pills: [...document.querySelectorAll('.hero-tags .pill')].map((p) => p.textContent.trim()),
    h1: document.querySelector('.hero h1')?.textContent || '',
    stats: [...document.querySelectorAll('.hero-stats .stat')].map((s) => s.textContent.replace(/\s+/g, ' ').trim()),
    spec: document.querySelector('#spec')?.textContent || '',
    mapRows: [...document.querySelectorAll('.map-table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())),
    overflowHosts: [...document.querySelectorAll('main *')].filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)).length,
    scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight
  }));
  check('T1 标题与导语覆盖 AI 侧栏、工作区、图 1、图 2', copyAudit.h1.includes('AI 侧栏与工作区图标重绘') && copyAudit.hero.includes('图 1') && copyAudit.hero.includes('图 2') && copyAudit.hero.includes('AI 侧栏') && copyAudit.hero.includes('工作区'), copyAudit.h1);
  check('T2 标明仅需求与设计、未授权编码', copyAudit.pills.some((p) => p.includes('仅需求与设计') && p.includes('未授权编码')), JSON.stringify(copyAudit.pills));
  check('T3 统计胶囊含 2 枚、24×24、1.7px、15/18/20px', copyAudit.stats.length === 4 && copyAudit.stats[0].startsWith('2') && copyAudit.stats[1].startsWith('24×24') && copyAudit.stats[2].startsWith('1.7px') && copyAudit.stats[3].includes('15 / 18 / 20px'), JSON.stringify(copyAudit.stats));
  check('T4 应用映射表 3 行：aiBot→aiSidebar、briefcase→workspace（主菜单与页头）', copyAudit.mapRows.length === 3 && copyAudit.mapRows[0].join('|').includes('aiBot') && copyAudit.mapRows[0].join('|').includes('aiSidebar') && copyAudit.mapRows[0].join('|').includes('18px') && copyAudit.mapRows[1].join('|').includes('briefcase') && copyAudit.mapRows[1].join('|').includes('workspace') && copyAudit.mapRows[1].join('|').includes('18px') && copyAudit.mapRows[1].join('|').includes('20px') && copyAudit.mapRows[2].join('|').includes('briefcase') && copyAudit.mapRows[2].join('|').includes('workspace') && copyAudit.mapRows[2].join('|').includes('15px'), JSON.stringify(copyAudit.mapRows));
  check('T5 边界声明：保留 aiBot／briefcase、CR-203 待定、未修改正式软件、UI-SCROLL-001', copyAudit.spec.includes('aiBot') && copyAudit.spec.includes('briefcase') && copyAudit.spec.includes('CR-203') && copyAudit.spec.includes('未授权编码') && copyAudit.spec.includes('UI-SCROLL-001') && copyAudit.spec.includes('未修改'));
  check('T6 无内部纵向滚动容器，页面原生纵向滚动', copyAudit.overflowHosts === 0 && copyAudit.scrollH > copyAudit.innerH, `${copyAudit.overflowHosts}/${copyAudit.scrollH}/${copyAudit.innerH}`);

  const themeInitial = await page.evaluate(() => ({ theme: document.body.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, lightPressed: document.querySelector('[data-set-theme="light"]').getAttribute('aria-pressed'), darkPressed: document.querySelector('[data-set-theme="dark"]').getAttribute('aria-pressed') }));
  check('T7 初始浅色主题', themeInitial.theme === 'light' && themeInitial.bg === RGB.bgL && themeInitial.lightPressed === 'true' && themeInitial.darkPressed === 'false', JSON.stringify(themeInitial));

  /* ================= 截图（浅色） ================= */
  await snap(page.locator('#hero'), 'hero-light');
  await snap(page.locator('#compare'), 'compare-light');
  await snap(page.locator('#boards'), 'boards-light');
  await snap(page.locator('#aiSceneLight'), 'ai-scene-light');
  await snap(page.locator('#aiSceneDark'), 'ai-scene-dark');
  await snap(page.locator('#wsSceneLight'), 'ws-header-light');
  await snap(page.locator('#wsSceneDark'), 'ws-header-dark');
  await snap(page.locator('[data-scene="menu-normal-light"]'), 'menu-normal-light');
  await snap(page.locator('[data-scene="menu-narrow-light"]'), 'menu-narrow-light');
  await snap(page.locator('[data-scene="menu-normal-dark"]'), 'menu-normal-dark');
  await snap(page.locator('[data-scene="menu-narrow-dark"]'), 'menu-narrow-dark');
  await snap(page.locator('#states'), 'states-light');

  // 24 栅格开关
  const gridBefore = await page.evaluate(() => ({ pressed: document.getElementById('gridBtn').getAttribute('aria-pressed'), body: document.body.classList.contains('show-grid'), display: getComputedStyle(document.querySelector('.icon-board .grid-overlay')).display }));
  await page.click('#gridBtn');
  await wait(220);
  const gridAfter = await page.evaluate(() => ({ pressed: document.getElementById('gridBtn').getAttribute('aria-pressed'), body: document.body.classList.contains('show-grid'), display: getComputedStyle(document.querySelector('.icon-board .grid-overlay')).display, demoDisplay: getComputedStyle(document.querySelector('.demo-stage .grid-overlay')).display, count: [...document.querySelectorAll('.grid-overlay')].filter((g) => getComputedStyle(g).display !== 'none').length }));
  check('T8 24 栅格默认关闭，点击开启并叠加到大图', gridBefore.pressed === 'false' && !gridBefore.body && gridBefore.display === 'none' && gridAfter.pressed === 'true' && gridAfter.body && gridAfter.display === 'block' && gridAfter.demoDisplay === 'block' && gridAfter.count === 4, JSON.stringify([gridBefore, gridAfter]));
  await snap(page.locator('.compare-card[data-icon="aiSidebar"] .demo-stage'), 'grid-aiSidebar');
  await snap(page.locator('.compare-card[data-icon="workspace"] .demo-stage'), 'grid-workspace');
  await page.click('#gridBtn');
  await wait(180);
  const gridOff = await page.evaluate(() => ({ pressed: document.getElementById('gridBtn').getAttribute('aria-pressed'), body: document.body.classList.contains('show-grid'), display: getComputedStyle(document.querySelector('.icon-board .grid-overlay')).display }));
  check('T9 再次点击关闭栅格', gridOff.pressed === 'false' && !gridOff.body && gridOff.display === 'none', JSON.stringify(gridOff));

  // 深色主题切换与预览隔离
  await page.click('[data-set-theme="dark"]');
  await wait(320);
  const darkAudit = await page.evaluate(() => {
    const scoped = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    return {
      theme: document.body.dataset.theme, bg: getComputedStyle(document.body).backgroundColor,
      lightPressed: document.querySelector('[data-set-theme="light"]').getAttribute('aria-pressed'), darkPressed: document.querySelector('[data-set-theme="dark"]').getAttribute('aria-pressed'),
      lightScopeSurface: getComputedStyle(document.querySelector('.nav-demo.scope-light .mnav')).backgroundColor,
      lightScopeWs: getComputedStyle(document.querySelector('#wsSceneLight .ws-tree-ico')).color,
      darkScopeNav: getComputedStyle(document.querySelector('.nav-demo.scope-dark .mnav')).backgroundColor,
      darkSurface: getComputedStyle(document.querySelector('#hero .stat')).backgroundColor
    };
  });
  check('T10 深色切换：页面与组件底色变深，按钮 aria-pressed 同步', darkAudit.theme === 'dark' && darkAudit.bg === RGB.bgD && darkAudit.lightPressed === 'false' && darkAudit.darkPressed === 'true' && darkAudit.darkSurface === RGB.surfaceD, JSON.stringify(darkAudit));
  check('T11 预览作用域隔离：页面深色时浅色预览仍为浅色令牌、深色预览为深色令牌', darkAudit.lightScopeSurface === RGB.surfaceL && darkAudit.lightScopeWs === RGB.ink2L && darkAudit.darkScopeNav === RGB.surfaceD, JSON.stringify(darkAudit));
  await snap(page.locator('#hero'), 'hero-dark');
  await snap(page.locator('#boards'), 'boards-dark');
  await snap(page.locator('#states'), 'states-dark');
  await page.click('[data-set-theme="light"]');
  await wait(250);
  const backLight = await page.evaluate(() => ({ theme: document.body.dataset.theme, bg: getComputedStyle(document.body).backgroundColor }));
  check('T12 切回浅色恢复', backLight.theme === 'light' && backLight.bg === RGB.bgL, JSON.stringify(backLight));

  /* ================= 结束汇总 ================= */
  const elapsedMs = Date.now() - new Date(startedAt).getTime();
  check('Z1 全流程 0 页面脚本异常／0 console error', errors.length === 0, JSON.stringify(errors));
  check('Z2 截图数量与命名完整', shots >= 18, String(shots));

  const summary = { ok: true, checks: checks.length, passed: checks.length, failed: 0, pageErrors: errors.length, screenshots: shots, startedAt, elapsedMs, hashes, results };
  fs.writeFileSync(path.join(root, 'docs/Test/cr205-design-results.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`PASS ${checks.length}/${checks.length} checks, ${errors.length} page errors, ${shots} screenshots, ${elapsedMs} ms`);
  console.log(JSON.stringify(hashes, null, 1));
} catch (err) {
  const summary = { ok: false, checks: checks.length, passed: checks.length, failed: 1, error: String(err), pageErrors: errors, screenshots: shots, startedAt, elapsedMs: Date.now() - new Date(startedAt).getTime(), hashes, results };
  fs.writeFileSync(path.join(root, 'docs/Test/cr205-design-results.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.error(err && err.stack ? err.stack : String(err));
  if (errors.length) console.error('pageErrors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}

