// CR-196 UI-CR196-v1 设计稿验证（只验证可操作设计稿，不代表正式软件已实现或用户已验收）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/workspace-cr196');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr197-design');
fs.mkdirSync(shotDir, { recursive: true });

const hashes = {};
for (const [name, file] of [['index.html', path.join(dir, 'index.html')], ['cr196.css', path.join(dir, 'cr196.css')], ['cr196.js', path.join(dir, 'cr196.js')], ['仿真原型UI.html', wrapper]]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}
const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const checks = [];
const check = (name, ok, detail = '') => { if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : '')); checks.push(name); };
const go = async (q, w = 1440, h = 900) => { await page.setViewportSize({ width: w, height: h }); await page.goto(url + q, { waitUntil: 'load' }); await page.waitForTimeout(160); };
const wait = (ms = 110) => page.waitForTimeout(ms);
const shot = async (name, selector = null) => { await page.waitForTimeout(160); if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) }); else await page.screenshot({ path: path.join(shotDir, name) }); };
const rect = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }; }, sel);
const box = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; return { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), display: getComputedStyle(el).display, hidden: el.hidden === true }; }, sel);
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (sel) => (await page.locator(sel).first().innerText()).trim();
const count = (sel) => page.locator(sel).count();
const navState = () => page.evaluate(() => { const n = document.querySelector('.mnav'); if (!n) return null; const t = document.querySelector('#navToggle'); const b = n.getBoundingClientRect(); return { mode: n.dataset.mode, w: Math.round(b.width), toggle: t ? { label: t.getAttribute('aria-label'), expanded: t.getAttribute('aria-expanded'), title: t.title, display: getComputedStyle(t).display } : null, labelDisplay: getComputedStyle(n.querySelector('.nav-label') || n).display, active: document.querySelector('.nav-item.active')?.dataset.page || null, activeCurrent: document.querySelector('.nav-item.active')?.getAttribute('aria-current') || null }; });
const wsLayout = () => page.evaluate(() => { const r = (s) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().width) : null; }; return { nav: r('.mnav'), tree: r('.ws-tree'), conv: r('.ws-conv'), hist: r('.wb-hist'), aux: r('.ws-aux'), page: document.body.dataset.page, view: document.body.dataset.view, navMode: document.body.dataset.nav }; });
const scrollState = (id) => page.evaluate((i) => { const el = document.getElementById(i); if (!el) return null; return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, w: Math.round(el.getBoundingClientRect().width) }; }, id);
const files = () => fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort();
const rowMenuAct = async (id, act) => { await page.locator(`.ws-sess[data-session="${id}"]`).hover(); await page.locator(`.ws-sess[data-session="${id}"] .ws-more-btn`).click(); await wait(80); await page.locator(`.ws-row-menu [data-act="${act}"]`).click(); };
const chooseArchProject = async (id) => { await page.evaluate((value) => { const el = document.getElementById('archProject'); el.value = value; el.dispatchEvent(new CustomEvent('change', { bubbles: true })); }, id); await wait(420); };

try {
  /* ========== 〇、唯一公开入口与场景转发 ========== */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=workspace-cr196&scene=workspace-narrow&theme=dark', { waitUntil: 'load' });
  await page.waitForTimeout(520);
  const viaWrapper = await page.evaluate(() => ({ hasApp: !!document.getElementById('app'), nav: document.body.dataset.nav, theme: document.documentElement.dataset.theme, navW: document.querySelector('.mnav') ? Math.round(document.querySelector('.mnav').getBoundingClientRect().width) : null }));
  check('唯一公开入口 仿真原型UI.html?design=workspace-cr196 转发 scene/theme：进入极窄+深色工作区', viaWrapper.hasApp && viaWrapper.nav === 'narrow' && viaWrapper.theme === 'dark' && viaWrapper.navW === 64, JSON.stringify(viaWrapper));

  /* ========== 一、主菜单普通 / 极窄双形态（AC-CR196-01～03） ========== */
  await go('?scene=workspace');
  check('工作区 1440×900 无横向溢出', await docX() === 0);
  const nav0 = await navState();
  const navItems0 = await page.evaluate(() => [...document.querySelectorAll('.mnav .nav-item')].map((b) => ({ page: b.dataset.page, label: b.querySelector('.nav-txt').textContent, count: b.querySelector('.nc-nav-count')?.textContent || '', title: b.title, aria: b.getAttribute('aria-label') })));
  check('AC-01 主菜单默认普通形态 224px，「工作空间」标题可见，折叠按钮为「收起主菜单」aria-expanded=true', nav0.mode === 'normal' && nav0.w === 224 && nav0.labelDisplay !== 'none' && nav0.toggle.label === '收起主菜单' && nav0.toggle.expanded === 'true' && nav0.toggle.title === '收起主菜单', JSON.stringify(nav0));
  check('CR-197 AC-04 导航顺序：用量统计、日程、工作区、项目管理、知识库、服务器管理、数据库管理，无概览入口', navItems0.map((n) => n.label).join('|') === '用量统计|日程|工作区|项目管理|知识库|服务器管理|数据库管理' && navItems0[2].page === 'workspace', JSON.stringify(navItems0));
  const navGroups = () => page.evaluate(() => { const groups = [...document.querySelectorAll('.mnav-group')]; const buttons = groups.map((g) => [...g.querySelectorAll('.nav-item')]); return { groups: buttons.map((bs) => bs.map((b) => b.dataset.page)), gap: buttons[1][0].getBoundingClientRect().top - buttons[0][1].getBoundingClientRect().bottom, innerGap: buttons[0][1].getBoundingClientRect().top - buttons[0][0].getBoundingClientRect().bottom, roles: groups.every((g) => g.getAttribute('role') === 'group' && g.getAttribute('aria-label')) }; });
  const groups0 = await navGroups();
  check('CR-197 AC-04 普通菜单分为2/5两组，组内2px，组间16px，有可读分组语义', JSON.stringify(groups0.groups) === JSON.stringify([['usage', 'schedule'], ['workspace', 'projects', 'knowledge', 'servers', 'database']]) && groups0.gap === 16 && groups0.innerGap === 2 && groups0.roles, JSON.stringify(groups0));
  check('AC-01 工作区为当前活动项 aria-current=page；项目/知识库/服务器计数 6/4/3 显示', nav0.active === 'workspace' && nav0.activeCurrent === 'page' && navItems0[3].count === '6' && navItems0[4].count === '4' && navItems0[5].count === '3');
  const userBlock = await page.evaluate(() => document.querySelector('.mnav-user')?.innerText.replace(/\s+/g, ' ').trim());
  check('AC-01 普通形态底部显示头像、姓名/角色与设置入口', (userBlock || '').includes('林知夏') && (userBlock || '').includes('个人工作台') && await count('#openSettingsBtn') === 1);
  const g0 = await wsLayout();
  check('AC-01 1440 几何：主菜单 224 + 左树 288 + 会话区 928（辅助栏默认关闭）', g0.nav === 224 && g0.tree === 288 && g0.conv === 928 && g0.aux === null, JSON.stringify(g0));
  await shot('01-workspace-light.png');

  const selectedTitleBefore = await textOf('.ws-conv .conv-title-row b');
  await page.locator('#navToggle').click();
  await wait();
  const nav1 = await navState();
  const g1 = await wsLayout();
  const narrowLabels = await page.evaluate(() => [...document.querySelectorAll('.mnav .nav-item')].map((b) => ({ label: b.querySelector('.nav-txt').textContent, display: getComputedStyle(b.querySelector('.nav-txt')).display, countDisplay: b.querySelector('.nc-nav-count') ? getComputedStyle(b.querySelector('.nc-nav-count')).display : 'none', title: b.title, aria: b.getAttribute('aria-label'), w: Math.round(b.getBoundingClientRect().width) })));
  const narrowUser = await page.evaluate(() => ({ grow: getComputedStyle(document.querySelector('.mnav-user .grow')).display, avatar: getComputedStyle(document.querySelector('.mnav-avatar')).display, gear: getComputedStyle(document.querySelector('.mnav-user .gear')).display }));
  check('AC-02 点击折叠图标：主菜单变极窄 64px，图标切换为「展开主菜单」aria-expanded=false', nav1.mode === 'narrow' && nav1.w === 64 && nav1.toggle.label === '展开主菜单' && nav1.toggle.expanded === 'false' && nav1.toggle.title === '展开主菜单', JSON.stringify(nav1));
  check('AC-02 极窄形态隐藏文字标签与计数、隐藏用户名/角色/齿轮，仅保留头像入口', narrowLabels.every((n) => n.display === 'none' && n.countDisplay === 'none') && narrowUser.grow === 'none' && narrowUser.gear === 'none' && narrowUser.avatar !== 'none');
  check('AC-02 极窄形态导航项为 40px 图标按钮，每项保有可读 title/aria-label（含数量）且活动项不变', narrowLabels.every((n) => n.w === 40 && n.title && n.aria && n.title === n.aria) && narrowLabels[3].title.includes('6 个项目') && nav1.active === 'workspace' && nav1.activeCurrent === 'page');
  check('AC-02 极窄后内容区同步增宽 160px：会话区 928 → 1088，当前选中会话与页面不变', g1.nav === 64 && g1.conv === 1088 && g1.tree === 288 && (await textOf('.ws-conv .conv-title-row b')) === selectedTitleBefore && g1.page === 'workspace' && await docX() === 0, JSON.stringify(g1));
  await shot('02-workspace-narrow-light.png');

  check('CR-197 AC-04 极窄菜单同样保留16px组间距和2px组内距', (await navGroups()).gap === 16 && (await navGroups()).innerGap === 2);
  await page.locator('.nav-item[data-page="usage"]').click();
  await wait();
  const navOv = await navState();
  check('CR-197 AC-05 极窄点击用量统计独立切页，无旧页签，只有一个活动菜单', navOv.active === 'usage' && navOv.w === 64 && (await textOf('.page-stub h1')) === '用量统计' && await count('.ps-tabs') === 0 && await count('.mnav .nav-item[aria-current="page"]') === 1);
  await page.locator('#navToggle').click();
  await wait();
  const navOv2 = await navState();
  check('CR-197 AC-05 在用量统计页展开回224px，页面与活动项保留', navOv2.mode === 'normal' && navOv2.w === 224 && navOv2.active === 'usage' && (await textOf('.page-stub h1')) === '用量统计' && await docX() === 0, JSON.stringify(navOv2));
  await shot('03-usage-normal-light.png');
  await page.locator('.nav-item[data-page="schedule"]').focus();
  await page.keyboard.press('Enter');
  await wait();
  check('CR-197 AC-05 键盘进入日程独立页，无旧页签，活动项正确', (await navState()).active === 'schedule' && (await textOf('.page-stub h1')) === '日程' && await count('.ps-tabs') === 0 && await count('.mnav .nav-item[aria-current="page"]') === 1);
  await shot('03b-schedule-normal-light.png');
  await page.locator('.nav-item[data-page="workspace"]').click();
  await wait();
  check('AC-03 从概览返回工作区：路由切回工作区，仍有 4 个项目、13 条可见会话行', (await wsLayout()).page === 'workspace' && await count('.ws-proj') === 4 && await count('.ws-sess') === 13);

  /* ========== 二、工作区：二级树、5 条折叠、运行中置顶可见（AC-CR196-04～11） ========== */
  const projInfo = await page.evaluate(() => [...document.querySelectorAll('.ws-proj')].map((p) => ({ id: p.dataset.project, name: p.querySelector('.ws-proj-name').textContent, hasCount: !!p.querySelector('.ws-proj-count'), rows: p.querySelectorAll('.ws-sess').length, more: p.querySelector('.ws-more')?.innerText.trim() || '', empty: p.querySelector('.ws-proj-empty')?.textContent || '', expanded: p.querySelector('.ws-proj-toggle').getAttribute('aria-expanded') })));
  check('AC-04 工作区左侧 288px 二级树：4 个项目（预约服务/运维控制台/团队知识库/增长实验），右侧当前会话与输入区齐备', g1.tree === 288 && projInfo.map((p) => p.name).join('|') === '预约服务|运维控制台|团队知识库|增长实验' && await count('.ws-tree') === 1 && await count('.ws-conv .composer') === 1 && await count('#wsAux') === 0, JSON.stringify(projInfo.map((p) => p.name)));
  check('AC-04 辅助栏默认关闭，开关 aria-label=打开侧边栏 aria-expanded=false；当前会话沿用 AI 工作台（标题=选中的 b1，副行=项目/已完成/智能体/后台任务）', await page.locator('#auxToggle').getAttribute('aria-label') === '打开侧边栏' && await page.locator('#auxToggle').getAttribute('aria-expanded') === 'false' && (await textOf('.ws-conv .conv-title-row b')) === '让 STORY-0102 容量校验通过 AC-02 / AC-03' && (await textOf('.conv-sub')).includes('预约服务') && (await textOf('.conv-sub')).includes('已完成'));
  const pBooking = projInfo.find((p) => p.id === 'booking');
  const pOps = projInfo.find((p) => p.id === 'ops');
  const pKb = projInfo.find((p) => p.id === 'kb');
  const pGrowth = projInfo.find((p) => p.id === 'growth');
  check('AC-05 一级节点显示项目图标/名称与展开状态，项目行不显示会话条数徽标（无 .ws-proj-count）', projInfo.every((p) => p.expanded === 'true' && !p.hasCount) && await count('.ws-proj-ico') === 4 && await count('.ws-proj-count') === 0);
  check('AC-06 每个项目默认只显示最近 5 条：预约服务 5 行 + 「查看更多 · 还有 4 条」；团队知识库 2 行且无查看更多', pBooking.rows === 5 && pBooking.more === '查看更多 · 还有 4 条' && pKb.rows === 2 && pKb.more === '');
  check('AC-07 运维控制台第 6 条为运行中：默认显示 6 行（前 5 + 运行中）+ 「查看更多 · 还有 1 条」', pOps.rows === 6 && pOps.more === '查看更多 · 还有 1 条', JSON.stringify(pOps));
  const opsRows = await page.evaluate(() => [...document.querySelectorAll('.ws-proj[data-project="ops"] .ws-sess')].map((r) => ({ id: r.dataset.session, title: r.querySelector('.ws-sess-title')?.textContent || '', metaEl: !!r.querySelector('.ws-sess-meta'), meta: r.querySelector('.ws-sess-meta')?.textContent || '', runTag: !!r.querySelector('.ws-run-tag'), run: !!r.querySelector('.ws-mk.run'), status: r.querySelector('.ws-mk.run')?.getAttribute('role'), statusLabel: r.querySelector('.ws-mk.run')?.getAttribute('aria-label'), moreBtn: !!r.querySelector('.ws-more-btn'), moreLabel: r.querySelector('.ws-more-btn')?.getAttribute('aria-label') || '', moreTitle: r.querySelector('.ws-more-btn')?.title || '', inlineActs: r.querySelectorAll('.ws-act').length })));
  const runRow = opsRows.find((r) => r.id === 'o6');
  check('AC-07 运行中会话 o6 排在第 6 位且默认可见：旋转标记 role=status/运行中，行内不显示「正在执行」下方文字（无 meta/run-tag）', opsRows.map((r) => r.id).join(',') === 'o1,o2,o3,o4,o5,o6' && runRow && runRow.run && runRow.status === 'status' && runRow.statusLabel === '运行中' && runRow.metaEl === false && runRow.meta === '' && runRow.runTag === false && runRow.title === '排查网关 502 批量失败与回滚', JSON.stringify(opsRows.map((r) => r.id)));
  check('AC-07/13 会话行仅保留悬浮「更多操作」按钮（无内联归档/删除按钮），可读名称完整', runRow && runRow.moreBtn && runRow.moreTitle === '更多操作' && runRow.moreLabel.includes('排查网关 502 批量失败与回滚') && opsRows.every((r) => r.inlineActs === 0 && r.moreBtn && r.moreLabel), JSON.stringify(opsRows.find((r) => r.id === 'o6')));
  check('AC-05 0 会话项目显示「暂无会话」提示', pGrowth.rows === 0 && pGrowth.empty.includes('暂无会话') && await count('.ws-proj[data-project="growth"] .ws-proj-empty') === 1);
  const activeRow = await page.evaluate(() => { const r = document.querySelector('.ws-sess.active'); return r ? { id: r.dataset.session, current: r.getAttribute('aria-current'), title: r.querySelector('.ws-sess-title').textContent } : null; });
  check('AC-05 当前会话行 active + aria-current=true（b1）', activeRow && activeRow.id === 'b1' && activeRow.current === 'true');

  // 缩进对齐（反馈 1）：状态点/引导线对齐项目文件夹图标中心，会话标题对齐项目名
  const ind1 = await page.evaluate(() => {
    const R = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x, cx: b.x + b.width / 2, w: b.width }; };
    const row = document.querySelector('.ws-sess').getBoundingClientRect();
    const before = getComputedStyle(document.querySelector('.ws-sessions'), '::before');
    const more = document.querySelector('.ws-more');
    return { folderCx: R('.ws-proj-ico').cx, dotCx: R('.ws-sess .ws-mk').cx, guideX: row.x + parseFloat(before.left), projNameX: R('.ws-proj-name').x, titleX: R('.ws-sess .ws-sess-title').x, moreTextX: more.getBoundingClientRect().x + parseFloat(getComputedStyle(more).paddingLeft) };
  });
  check('AC-05 会话行缩进对齐：状态点中心＝项目文件夹图标中心＝引导线（±1px），会话标题左缘＝项目名左缘（±1px）', Math.abs(ind1.dotCx - ind1.folderCx) <= 1 && Math.abs(ind1.guideX - ind1.folderCx) <= 1 && Math.abs(ind1.titleX - ind1.projNameX) <= 1, JSON.stringify(ind1));
  check('AC-06 「查看更多」内容左缘与项目名/会话标题对齐（±1px）', Math.abs(ind1.moreTextX - ind1.titleX) <= 1, JSON.stringify(ind1));
  // v1.2：灰色中性色与「…」悬浮显隐
  const gray0 = await page.evaluate(() => { const more = document.querySelector('.ws-proj[data-project="ops"] .ws-more'); const run = document.querySelector('.ws-sess[data-session="o6"] .ws-mk.run'); const btn = document.querySelector('.ws-sess[data-session="o1"] .ws-more-btn'); const acts = document.querySelector('.ws-sess[data-session="o1"] .ws-sess-actions'); return { moreColor: getComputedStyle(more).color, runColor: getComputedStyle(run).borderRightColor, btnColor: getComputedStyle(btn).color, actsVis: getComputedStyle(acts).visibility }; });
  check('v1.2 「查看更多」/运行中旋转标记/「…」更多按钮均为浅灰中性色（非蓝色），「…」默认隐藏', gray0.moreColor === 'rgb(134, 144, 156)' && gray0.runColor === 'rgb(164, 171, 181)' && gray0.btnColor === 'rgb(134, 144, 156)' && gray0.actsVis === 'hidden', JSON.stringify(gray0));
  await page.locator('.ws-sess[data-session="o1"]').hover();
  await wait(80);
  const hovBtn = await page.evaluate(() => { const b = document.querySelector('.ws-sess[data-session="o1"] .ws-more-btn'); const a = document.querySelector('.ws-sess[data-session="o1"] .ws-sess-actions'); return { vis: getComputedStyle(a).visibility, btnVis: getComputedStyle(b).visibility, aria: b.getAttribute('aria-label'), title: b.title, expanded: b.getAttribute('aria-expanded'), haspopup: b.getAttribute('aria-haspopup') }; });
  check('v1.2 会话行悬浮后出现「…」更多按钮（visibility=visible），aria-haspopup=menu/aria-expanded=false，带可读名称', hovBtn.vis === 'visible' && hovBtn.btnVis === 'visible' && hovBtn.title === '更多操作' && hovBtn.aria.includes('更多操作') && hovBtn.expanded === 'false' && hovBtn.haspopup === 'menu', JSON.stringify(hovBtn));
  await page.mouse.move(700, 450);
  await wait(80);
  check('v1.2 鼠标移开后「…」按钮隐藏（非常显）', await page.evaluate(() => getComputedStyle(document.querySelector('.ws-sess[data-session="o1"] .ws-sess-actions')).visibility === 'hidden'));
  // 项目折叠 / 展开
  await page.locator('.ws-proj[data-project="ops"] .ws-proj-toggle').click();
  await wait();
  const opsCollapsed = await page.evaluate(() => ({ exp: document.querySelector('.ws-proj[data-project="ops"] .ws-proj-toggle').getAttribute('aria-expanded'), hidden: document.querySelector('#ws-sess-ops').hidden, display: getComputedStyle(document.querySelector('#ws-sess-ops')).display }));
  check('AC-05 点击项目节点折叠：aria-expanded=false，其会话列表隐藏', opsCollapsed.exp === 'false' && opsCollapsed.hidden === true && opsCollapsed.display === 'none', JSON.stringify(opsCollapsed));
  await page.locator('.ws-proj[data-project="ops"] .ws-proj-toggle').click();
  await wait();
  check('AC-05 再次点击展开：aria-expanded=true，恢复 6 行（含运行中）', await page.locator('.ws-proj[data-project="ops"] .ws-proj-toggle').getAttribute('aria-expanded') === 'true' && await count('.ws-proj[data-project="ops"] .ws-sess') === 6);

  // 查看更多 / 收起
  await page.locator('.ws-proj[data-project="ops"] [data-act="toggle-more"]').click();
  await wait();
  check('AC-06/07 运维控制台点击「查看更多」：展开为全部 7 条，按钮变「收起」', await count('.ws-proj[data-project="ops"] .ws-sess') === 7 && (await textOf('.ws-proj[data-project="ops"] [data-act="toggle-less"]')).includes('收起') && await count('.ws-proj[data-project="ops"] [data-act="toggle-more"]') === 0);
  await page.locator('.ws-proj[data-project="ops"] [data-act="toggle-less"]').click();
  await wait();
  check('AC-06 点击「收起」：回到 6 条（运行中仍可见）+ 「查看更多 · 还有 1 条」', await count('.ws-proj[data-project="ops"] .ws-sess') === 6 && (await textOf('.ws-proj[data-project="ops"] [data-act="toggle-more"]')).includes('查看更多 · 还有 1 条'));
  await page.locator('.ws-proj[data-project="booking"] [data-act="toggle-more"]').click();
  await wait();
  check('AC-06 预约服务点击「查看更多」：展开为 9 条并出现「收起」', await count('.ws-proj[data-project="booking"] .ws-sess') === 9 && await count('.ws-proj[data-project="booking"] [data-act="toggle-less"]') === 1);
  await shot('04-show-more-light.png');
  await page.locator('.ws-sess[data-session="b9"]').click();
  await wait(140);
  const sel9 = await page.evaluate(() => ({ active: document.querySelector('.ws-sess.active')?.dataset.session, current: document.querySelector('.ws-sess.active')?.getAttribute('aria-current'), title: document.querySelector('.ws-conv .conv-title-row b')?.textContent, sub: document.querySelector('.ws-conv .conv-sub')?.innerText.replace(/\s+/g, ' ') }));
  check('AC-05 点击树中会话 b9：当前会话区切换为同一会话（标题/项目/状态），行 aria-current=true', sel9.active === 'b9' && sel9.current === 'true' && sel9.title === '初始化项目的目录与权限约定' && sel9.sub.includes('预约服务') && sel9.sub.includes('已完成'), JSON.stringify(sel9));
  await page.locator('.ws-proj[data-project="booking"] [data-act="toggle-less"]').click();
  await wait();
  const bRows = await page.evaluate(() => [...document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess')].map((r) => ({ id: r.dataset.session, active: r.classList.contains('active') })));
  check('AC-08 收起后当前选中会话（b9）仍保持可见：预约服务显示 6 条（前 5 + 选中 b9）+ 「查看更多 · 还有 3 条」', bRows.length === 6 && bRows.some((r) => r.id === 'b9' && r.active) && (await textOf('.ws-proj[data-project="booking"] [data-act="toggle-more"]')).includes('查看更多 · 还有 3 条'), JSON.stringify(bRows));
  await page.locator('.ws-sess[data-session="b1"]').click();
  await wait(140);

  // 运行中会话打开
  await page.locator('.ws-sess[data-session="o6"]').click();
  await wait(140);
  const runConv = await page.evaluate(() => ({ title: document.querySelector('.ws-conv .conv-title-row b')?.textContent, runChip: document.querySelector('.ws-conv .run-chip')?.innerText.trim() || '', runningLine: !!document.querySelector('.ws-conv .running-line .spin'), sub: document.querySelector('.ws-conv .conv-sub')?.innerText.replace(/\s+/g, ' ') }));
  check('AC-05/07 点击运行中会话：标题/执行中徽标/进行中步骤与旋转指示显示，状态为执行中', runConv.title === '排查网关 502 批量失败与回滚' && runConv.runChip.includes('执行中') && runConv.runningLine && runConv.sub.includes('执行中'), JSON.stringify(runConv));
  await shot('05-running-session-light.png');
  await page.locator('.ws-sess[data-session="b1"]').click();
  await wait(140);

  // 搜索
  await page.locator('#wsSearch').fill('容量');
  await wait(150);
  const s1 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.ws-sess')].map((r) => r.dataset.session), hint: document.querySelector('.ws-search-hint')?.textContent.trim() || '', more: document.querySelectorAll('.ws-more').length, projects: document.querySelectorAll('.ws-proj').length }));
  check('AC-08 搜索「容量」：仅匹配会话 b1，显示搜索提示行且不折叠（无查看更多）', s1.rows.join(',') === 'b1' && s1.hint.includes('搜索「容量」') && s1.hint.includes('找到 1 个会话') && s1.more === 0 && s1.projects === 1, JSON.stringify(s1));
  await shot('06-search-light.png');
  await page.locator('#wsSearch').fill('知识');
  await wait(150);
  const s2 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.ws-sess')].map((r) => r.dataset.session), projects: [...document.querySelectorAll('.ws-proj')].map((p) => p.dataset.project), hint: document.querySelector('.ws-search-hint')?.textContent.trim() || '' }));
  check('AC-08 搜索「知识」按项目名匹配：团队知识库 2 条全部显示、不折叠', s2.projects.join(',') === 'kb' && s2.rows.join(',') === 'k1,k2' && s2.hint.includes('找到 2 个会话') && await count('.ws-more') === 0, JSON.stringify(s2));
  await page.locator('#wsSearch').fill('zzz');
  await wait(150);
  const s3 = await page.evaluate(() => ({ rows: document.querySelectorAll('.ws-sess').length, empty: document.querySelector('.ws-empty')?.innerText.replace(/\s+/g, ' ') || '', clear: !!document.querySelector('.ws-empty [data-act="clear-search"]') }));
  check('AC-08 搜索无结果：显示「没有匹配「zzz」的项目或会话」空态与清空按钮', s3.rows === 0 && s3.empty.includes('没有匹配「zzz」的项目或会话') && s3.clear, JSON.stringify(s3));
  await page.locator('.ws-empty [data-act="clear-search"]').click();
  await wait(150);
  const s4 = await page.evaluate(() => ({ value: document.querySelector('#wsSearch').value, rows: document.querySelectorAll('.ws-sess').length, ops: document.querySelectorAll('.ws-proj[data-project="ops"] .ws-sess').length, booking: document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess').length, more: document.querySelectorAll('.ws-more').length }));
  check('AC-08 清空搜索：输入框清空、恢复 13 行可见会话与默认折叠（预约 5、运维 6，共 2 个查看更多）', s4.value === '' && s4.rows === 13 && s4.booking === 5 && s4.ops === 6 && s4.more === 2, JSON.stringify(s4));

  // 辅助栏
  await page.locator('#auxToggle').click();
  await wait();
  const aux1 = await page.evaluate(() => { const a = document.querySelector('#wsAux'); if (!a) return null; return { w: Math.round(a.getBoundingClientRect().width), head: a.querySelector('.aux-head')?.innerText.replace(/\s+/g, ' ').trim(), cards: [...a.querySelectorAll('.tool-card')].map((c) => ({ title: c.querySelector('.tool-title').textContent, desc: c.querySelector('.tool-desc').textContent })), note: a.querySelector('.aux-note')?.textContent.trim(), exp: document.querySelector('#auxToggle').getAttribute('aria-expanded'), label: document.querySelector('#auxToggle').getAttribute('aria-label'), convW: Math.round(document.querySelector('.ws-conv').getBoundingClientRect().width), overlay: a.classList.contains('overlay') }; });
  check('AC-04 点击侧栏开关展开辅助栏 360px：头部「工具 只读」、两张工具卡片（文件管理/浏览器）与只读声明，会话区 928→568 并排', aux1 && aux1.w === 360 && aux1.head.includes('工具') && aux1.head.includes('只读') && aux1.cards.length === 2 && aux1.cards[0].title === '文件管理' && aux1.cards[1].title === '浏览器' && aux1.note.includes('只读访问，不会修改项目文件') && aux1.exp === 'true' && aux1.label === '关闭侧边栏' && aux1.convW === 568 && aux1.overlay === false, JSON.stringify(aux1));
  await shot('07-workspace-aux-light.png');
  await page.locator('#wsAux [data-tool="files"]').click();
  await wait(80);
  check('AC-04 点击工具卡片给出沿用提示，不改当前会话、不跳页', (await textOf('#toast')).includes('沿用 AI 工作台辅助栏') && (await textOf('.ws-conv .conv-title-row b')) === '让 STORY-0102 容量校验通过 AC-02 / AC-03');
  await wait(2500);
  await page.locator('#wsAux [data-act="close-aux"]').click();
  await wait();
  check('AC-04 关闭辅助栏：辅助栏移除，会话区恢复 928px', await count('#wsAux') === 0 && (await wsLayout()).conv === 928 && await page.locator('#auxToggle').getAttribute('aria-expanded') === 'false');

  // 添加项目：图标按钮 + 已有项目/新增项目菜单
  const addBtn0 = await page.evaluate(() => { const b = document.querySelector('#addProjectBtn'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), hasIcon: !!b.querySelector('svg'), title: b.getAttribute('title'), aria: b.getAttribute('aria-label'), haspopup: b.getAttribute('aria-haspopup'), expanded: b.getAttribute('aria-expanded'), w: Math.round(r.width), h: Math.round(r.height) }; });
  check('AC-09 工作区添加项目按钮仅显示图标：无文字、26×26、title/aria-label=添加项目、aria-haspopup=menu、aria-expanded=false', addBtn0 && addBtn0.text === '' && addBtn0.hasIcon && addBtn0.w === 26 && addBtn0.h === 26 && addBtn0.title === '添加项目' && addBtn0.aria === '添加项目' && addBtn0.haspopup === 'menu' && addBtn0.expanded === 'false', JSON.stringify(addBtn0));
  await page.locator('#addProjectBtn').click();
  await wait();
  const addMenu1 = await page.evaluate(() => { const m = document.querySelector('.ws-add-menu'); if (!m) return null; const btn = document.querySelector('#addProjectBtn'); return { role: m.getAttribute('role'), label: m.getAttribute('aria-label'), items: [...m.querySelectorAll('[role="menuitem"]')].map((b) => ({ act: b.dataset.act, title: b.querySelector('b')?.textContent, desc: b.querySelector('small')?.textContent })), expanded: btn.getAttribute('aria-expanded'), navBadges: document.querySelectorAll('.set-nav-badge').length }; });
  check('AC-09 点击添加项目图标弹出选项菜单（role=menu）：已有项目（从项目管理选择未加入的项目）/ 新增项目（新建并同时显示在项目管理）', addMenu1 && addMenu1.role === 'menu' && addMenu1.label === '添加项目' && addMenu1.items.map((i) => i.act).join(',') === 'choose-existing-project,choose-new-project' && addMenu1.items.map((i) => i.title).join('|') === '已有项目|新增项目' && addMenu1.items[0].desc.includes('未加入') && addMenu1.items[1].desc.includes('项目管理') && addMenu1.expanded === 'true', JSON.stringify(addMenu1));
  await shot('08a-add-menu-light.png');
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await wait();
  const add1 = await page.evaluate(() => { const m = document.querySelector('.modal'); if (!m) return null; return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), title: m.querySelector('h3')?.textContent, rows: [...m.querySelectorAll('.add-row')].map((r) => ({ id: r.querySelector('input')?.dataset.addProject, name: r.querySelector('b')?.textContent, count: r.querySelector('.add-count')?.textContent })), confirmDisabled: m.querySelector('[data-act="confirm-add"]')?.disabled, confirmText: m.querySelector('[data-act="confirm-add"]')?.textContent.trim() }; });
  check('AC-09 点击「已有项目」打开「添加项目到工作区」弹窗：role=dialog aria-modal=true，仅列出未加入的数据看板(4)/移动端 App(3)，不含已加入项目，未选择时添加禁用', add1 && add1.role === 'dialog' && add1.modal === 'true' && add1.title === '添加项目到工作区' && add1.rows.map((r) => r.id).join(',') === 'dashboard,mobile' && add1.rows[0].count === '4 个会话' && add1.rows[1].count === '3 个会话' && add1.confirmDisabled === true && add1.confirmText === '添加', JSON.stringify(add1));
  await page.locator('input[data-add-project="dashboard"]').check();
  await wait(60);
  const addBtn = await page.evaluate(() => { const b = document.querySelector('[data-act="confirm-add"]'); return { disabled: b.disabled, text: b.textContent.trim() }; });
  check('AC-09 勾选数据看板：按钮变为可用「添加（1）」', addBtn.disabled === false && addBtn.text === '添加（1）', JSON.stringify(addBtn));
  await shot('08-add-project-light.png');
  await page.locator('[data-act="confirm-add"]').click();
  await wait();
  const afterAdd = await page.evaluate(() => ({ projects: [...document.querySelectorAll('.ws-proj')].map((p) => p.dataset.project), dashRows: document.querySelectorAll('.ws-proj[data-project="dashboard"] .ws-sess').length, dashHasCount: !!document.querySelector('.ws-proj[data-project="dashboard"] .ws-proj-count'), toast: document.getElementById('toast')?.textContent.trim() || '', modal: !!document.querySelector('.modal') }));
  check('AC-09 确认添加：数据看板追加到工作区树（4 条会话全显示、无折叠），提示已添加 1 个项目', afterAdd.projects.length === 5 && afterAdd.projects[4] === 'dashboard' && afterAdd.dashRows === 4 && afterAdd.dashHasCount === false && afterAdd.toast.includes('已添加 1 个项目到工作区') && afterAdd.modal === false && await count('.ws-proj[data-project="dashboard"] .ws-more') === 0, JSON.stringify(afterAdd));
  await page.locator('#addProjectBtn').click();
  await wait();
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await wait();
  const add2 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.modal .add-row b')].map((b) => b.textContent) }));
  check('AC-09 再次通过「已有项目」打开弹窗：已加入的数据看板不再列出，仅剩 移动端 App', add2.rows.join('|') === '移动端 App', JSON.stringify(add2));
  await page.locator('.modal [data-act="close-modal"]').first().click();
  await wait();

  // 项目菜单 → 在项目中打开（互通）
  await page.locator('.ws-proj[data-project="booking"] [data-act="project-menu"]').click();
  await wait();
  const menu1 = await page.evaluate(() => { const m = document.querySelector('.ws-menu'); if (!m) return null; return { role: m.getAttribute('role'), items: [...m.querySelectorAll('[role="menuitem"]')].map((b) => ({ text: b.innerText.trim(), act: b.dataset.act, role: b.getAttribute('role') })) }; });
  check('AC-10 项目「更多」菜单：role=menu，包含「在项目中打开」「从工作区移除」（menuitem）', menu1 && menu1.role === 'menu' && menu1.items.map((i) => i.text).join('|') === '在项目中打开|从工作区移除' && menu1.items.every((i) => i.role === 'menuitem'), JSON.stringify(menu1));
  await shot('09-project-menu-light.png');
  await page.locator('.ws-menu [data-act="open-project"]').click();
  await wait();
  const pv1 = await page.evaluate(() => ({ view: document.body.dataset.view, tabs: [...document.querySelectorAll('.win-tab')].map((t) => t.innerText.trim()), ptabs: [...document.querySelectorAll('.ptab')].map((t) => ({ t: t.innerText.trim(), active: t.classList.contains('active') })), nav: !!document.querySelector('.mnav'), histW: Math.round(document.querySelector('.wb-hist').getBoundingClientRect().width), histCount: document.querySelector('.hist-count')?.textContent, histItems: [...document.querySelectorAll('.hist-item')].map((h) => ({ id: h.dataset.session, active: h.classList.contains('active'), title: h.querySelector('.hist-title').textContent })), convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent, searchPlaceholder: document.querySelector('#histSearch')?.placeholder }));
  check('AC-11 在项目中打开：进入项目 AI 工作台（窗口页签 首页+预约服务、项目页签 工作台激活、左会话历史 288px、无主菜单）', pv1.view === 'project' && pv1.tabs.join('|').includes('首页') && pv1.tabs.join('|').includes('预约服务') && pv1.ptabs[0].t === '工作台' && pv1.ptabs[0].active && pv1.nav === false && pv1.histW === 288 && pv1.searchPlaceholder === '搜索本项目会话标题', JSON.stringify({ view: pv1.view, tabs: pv1.tabs, histW: pv1.histW }));
  check('AC-11 项目历史与工作区同一份会话：9 条（不含已归档 2 条），当前会话同为 b1 且处于选中态', pv1.histCount === '9 / 9' && pv1.histItems.length === 9 && pv1.histItems.filter((h) => h.active).map((h) => h.id).join(',') === 'b1' && pv1.convTitle === '让 STORY-0102 容量校验通过 AC-02 / AC-03' && !pv1.histItems.some((h) => h.id === 'b_arch1' || h.id === 'b_arch2'), JSON.stringify(pv1.histItems.map((h) => h.id)));
  await shot('10-project-workbench-light.png');
  await page.locator('.hist-item[data-session="b2"]').click();
  await wait(140);
  check('AC-11 项目工作台切换会话 b2：当前会话同步为 b2（工作区与项目共享 currentId）', (await textOf('.ws-conv .conv-title-row b')) === '统一预约确认邮件的模板变量' && await page.locator('.hist-item[data-session="b2"]').getAttribute('aria-current') === 'true');
  await page.locator('.wb-hist .hist-head [data-act="new-session"]').click();
  await wait(140);
  const pvNew = await page.evaluate(() => ({ count: document.querySelectorAll('.hist-item').length, first: document.querySelector('.hist-item')?.innerText.replace(/\s+/g, ' '), welcome: document.querySelector('.ws-conv .conv-welcome')?.innerText.replace(/\s+/g, ' ') || '', title: document.querySelector('.ws-conv .conv-title-row b')?.textContent, toast: document.getElementById('toast')?.textContent.trim() || '' }));
  check('AC-11 项目工作台新建会话：历史出现「新会话」草稿并成为当前会话，出现草稿欢迎态与提示', pvNew.count === 10 && pvNew.first.includes('新会话') && pvNew.title === '新会话' && pvNew.welcome.includes('开始一个新会话') && pvNew.toast.includes('同时出现在项目 AI 工作台'), JSON.stringify(pvNew));
  await page.locator('.win-tab[data-act="go-home"]').click();
  await wait(140);
  const backWs = await page.evaluate(() => ({ view: document.body.dataset.view, page: document.body.dataset.page, firstBooking: document.querySelector('.ws-proj[data-project="booking"] .ws-sess')?.dataset.session, firstTitle: document.querySelector('.ws-proj[data-project="booking"] .ws-sess-title')?.textContent, active: document.querySelector('.ws-sess.active')?.dataset.session, more: document.querySelector('.ws-proj[data-project="booking"] [data-act="toggle-more"]')?.innerText.trim() || '', convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent, pv: !!document.querySelector('.project-tabs') }));
  check('AC-11 返回工作区（首页窗口页签）：预约服务顶部出现「新会话」草稿并仍为当前会话，折叠「还有 5 条」且不显示项目行会话数', backWs.view === 'home' && backWs.page === 'workspace' && backWs.firstBooking === 'new-1' && backWs.firstTitle === '新会话' && backWs.active === 'new-1' && backWs.more.includes('还有 5 条') && await count('.ws-proj-count') === 0 && backWs.convTitle === '新会话' && backWs.pv === false, JSON.stringify(backWs));
  await shot('11-workspace-after-new-session-light.png');

  /* ========== 三、归档 / 删除与互通（AC-CR196-12～13） ========== */
  await go('?scene=workspace');
  await rowMenuAct('b2', 'archive-session');
  await wait();
  const arch1 = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="b2"]'), rows: document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess').length, more: document.querySelector('.ws-proj[data-project="booking"] [data-act="toggle-more"]')?.innerText.trim() || '', toast: document.getElementById('toast')?.innerText.replace(/\s+/g, ' ').trim() || '', undo: !!document.querySelector('#toast .toast-act'), convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent }));
  check('AC-12 点击归档：b2 立即从工作区树隐藏，折叠提示「还有 3 条」，当前会话仍为 b1', !arch1.exists && arch1.rows === 5 && arch1.more.includes('还有 3 条') && arch1.convTitle === '让 STORY-0102 容量校验通过 AC-02 / AC-03', JSON.stringify(arch1));
  check('AC-12 归档提示含会话名与「撤销」按钮', arch1.toast.includes('已归档会话「统一预约确认邮件的模板变量」') && arch1.undo);
  await shot('12-archive-toast-light.png');
  await page.locator('#toast .toast-act').click();
  await wait();
  const undo1 = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="b2"]'), rows: document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess').length, toast: document.getElementById('toast')?.textContent.trim() || '' }));
  check('AC-12 点击撤销：b2 回到原位置（列表第 2 条可见），提示已撤销归档', undo1.exists && undo1.rows === 5 && undo1.toast.includes('已撤销归档'), JSON.stringify(undo1));
  // 重新归档 b2 并验证项目历史同步隐藏
  await rowMenuAct('b2', 'archive-session');
  await wait(140);
  await page.locator('.ws-proj[data-project="booking"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="open-project"]').click();
  await wait(140);
  const pvArch = await page.evaluate(() => ({ count: document.querySelector('.hist-count')?.textContent, items: [...document.querySelectorAll('.hist-item .hist-title')].map((t) => t.textContent) }));
  check('AC-11/12 归档后进入项目 AI 工作台：历史为 8 条，已归档的「统一预约确认邮件的模板变量」不再显示', pvArch.count === '8 / 8' && pvArch.items.length === 8 && !pvArch.items.includes('统一预约确认邮件的模板变量'), JSON.stringify(pvArch.count));
  await page.locator('.win-tab[data-act="go-home"]').click();
  await wait(120);

  // 删除会话
  await rowMenuAct('b3', 'ask-delete-session');
  await wait();
  const delModal = await page.evaluate(() => { const m = document.querySelector('.modal-mask .modal'); if (!m) return null; return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), title: m.querySelector('h3')?.textContent, body: m.innerText.replace(/\s+/g, ' '), buttons: [...m.querySelectorAll('.modal-foot button')].map((b) => ({ text: b.textContent.trim(), cls: b.className, act: b.dataset.act })) }; });
  check('AC-13 删除确认框：role=dialog aria-modal=true，标题「删除会话？」，说明永久删除/无法恢复/不影响项目/可改用归档', delModal && delModal.role === 'dialog' && delModal.modal === 'true' && delModal.title === '删除会话？' && delModal.body.includes('永久删除会话') && delModal.body.includes('修复候补队列并发写入重复记录') && delModal.body.includes('无法恢复') && delModal.body.includes('归档会话') && delModal.buttons[1].text === '删除会话' && delModal.buttons[1].cls.includes('danger') && delModal.buttons[1].act === 'confirm-delete-session', JSON.stringify(delModal && delModal.buttons));
  await shot('13-delete-confirm-light.png');
  await page.locator('.modal-foot [data-act="close-modal"]').click();
  await wait();
  check('AC-13 取消删除：弹窗关闭，b3 仍在树中且项目行不显示会话数', await count('.modal') === 0 && await count('.ws-sess[data-session="b3"]') === 1 && await count('.ws-proj-count') === 0);
  await rowMenuAct('b3', 'ask-delete-session');
  await wait();
  await page.locator('.modal [data-act="confirm-delete-session"]').click();
  await wait();
  const delDone = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="b3"]'), rows: document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess').length, more: document.querySelector('.ws-proj[data-project="booking"] [data-act="toggle-more"]')?.innerText.trim() || '', toast: document.getElementById('toast')?.textContent.trim() || '', modal: !!document.querySelector('.modal') }));
  check('AC-13 确认删除：b3 从工作区树移除，折叠「还有 2 条」，提示已删除', !delDone.exists && delDone.rows === 5 && delDone.more.includes('还有 2 条') && delDone.toast.includes('已删除会话「修复候补队列并发写入重复记录」') && delDone.modal === false, JSON.stringify(delDone));
  // 删除后进入项目历史验证
  await page.locator('.ws-proj[data-project="booking"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="open-project"]').click();
  await wait(140);
  const pvAfterDel = await page.evaluate(() => ({ count: document.querySelector('.hist-count')?.textContent, items: [...document.querySelectorAll('.hist-item .hist-title')].map((t) => t.textContent), dots: document.querySelectorAll('.hist-item').length }));
  check('AC-11/13 项目 AI 工作台同步：历史 7 条，已删除的「修复候补队列并发写入重复记录」与已归档 b2 均不出现', pvAfterDel.count === '7 / 7' && pvAfterDel.items.length === 7 && !pvAfterDel.items.includes('修复候补队列并发写入重复记录') && !pvAfterDel.items.includes('统一预约确认邮件的模板变量'), JSON.stringify(pvAfterDel.count));
  await shot('14-project-after-actions-light.png');

  // 删除当前会话后自动切换
  await go('?scene=workspace');
  await rowMenuAct('b1', 'ask-delete-session');
  await wait(80);
  await page.locator('.modal [data-act="confirm-delete-session"]').click();
  await wait(140);
  const delCur = await page.evaluate(() => ({ active: document.querySelector('.ws-sess.active')?.dataset.session, convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent }));
  check('AC-13 删除当前会话 b1：自动切到同项目下一条有效会话 b2，当前会话区同步', delCur.active === 'b2' && delCur.convTitle === '统一预约确认邮件的模板变量', JSON.stringify(delCur));

  /* ========== 四、添加/移除项目与会话保留（AC-CR196-09～10） ========== */
  await go('?scene=workspace-empty');
  const empty1 = await page.evaluate(() => ({ projs: document.querySelectorAll('.ws-proj').length, treeEmpty: document.querySelector('.ws-tree-scroll .ws-empty')?.innerText.replace(/\s+/g, ' ') || '', convEmpty: document.querySelector('.ws-conv .conv-welcome')?.innerText.replace(/\s+/g, ' ') || '', search: !!document.querySelector('#wsSearch'), count: document.querySelector('.ws-count')?.textContent }));
  check('AC-09 空工作区：左树空态「工作区还没有项目」+ 添加项目按钮；搜索框隐藏；右侧空态含添加按钮；计数 0 个项目', empty1.projs === 0 && empty1.treeEmpty.includes('工作区还没有项目') && empty1.treeEmpty.includes('添加项目') && empty1.convEmpty.includes('工作区还没有项目') && empty1.search === false && empty1.count === '0 个项目', JSON.stringify(empty1));
  await shot('15-workspace-empty-light.png');
  await page.locator('.ws-conv [data-act="open-add-project"]').click();
  await wait();
  const emptyMenu = await page.evaluate(() => [...document.querySelectorAll('.ws-add-menu [role="menuitem"]')].map((b) => b.dataset.act));
  check('AC-09 空工作区点击「添加项目」同样打开已有项目/新增项目选项菜单', emptyMenu.join(',') === 'choose-existing-project,choose-new-project', JSON.stringify(emptyMenu));
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await wait();
  const addAll = await page.evaluate(() => [...document.querySelectorAll('.modal .add-row')].map((r) => r.querySelector('b').textContent));
  check('AC-09 空工作区打开「已有项目」选择弹窗：列出全部 6 个项目', addAll.length === 6 && addAll.includes('预约服务') && addAll.includes('运维控制台'), JSON.stringify(addAll));
  await page.locator('input[data-add-project="dashboard"]').check();
  await page.locator('[data-act="confirm-add"]').click();
  await wait(140);
  const added = await page.evaluate(() => ({ projs: [...document.querySelectorAll('.ws-proj')].map((p) => p.dataset.project), rows: document.querySelectorAll('.ws-proj[data-project="dashboard"] .ws-sess').length, active: document.querySelector('.ws-sess.active')?.dataset.session, convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent, count: document.querySelector('.ws-count')?.textContent }));
  check('AC-09 空工作区添加数据看板：树出现该项目 4 条会话，自动选中并显示其首条会话，计数 1 个项目', added.projs.join(',') === 'dashboard' && added.rows === 4 && added.active === 'd1' && added.convTitle === '统一周报的新增用户口径' && added.count === '1 个项目', JSON.stringify(added));
  await shot('16-workspace-added-light.png');

  await go('?scene=workspace-nosession');
  const noSess = await page.evaluate(() => ({ projs: document.querySelectorAll('.ws-proj').length, welcome: document.querySelector('.ws-conv .conv-welcome')?.innerText.replace(/\s+/g, ' ') || '', active: !!document.querySelector('.ws-sess.active'), current: !!document.querySelector('.ws-sess[aria-current="true"]') }));
  check('AC-05 未选择会话：左树 4 个项目正常显示，右侧空态「从左侧选择一个会话」且无选中行', noSess.projs === 4 && noSess.welcome.includes('从左侧选择一个会话') && noSess.active === false && noSess.current === false, JSON.stringify(noSess));

  // 移除项目（运行中提示 + 当前会话保持）
  await go('?scene=workspace');
  await page.locator('.ws-sess[data-session="o6"]').click();
  await wait(140);
  await page.locator('.ws-proj[data-project="ops"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="ask-remove-project"]').click();
  await wait();
  const rmModal = await page.evaluate(() => { const m = document.querySelector('.modal-mask .modal'); if (!m) return null; return { title: m.querySelector('h3')?.textContent, body: m.innerText.replace(/\s+/g, ' '), warn: m.querySelector('.warn-box')?.innerText.replace(/\s+/g, ' ') || '', buttons: [...m.querySelectorAll('.modal-foot button')].map((b) => ({ text: b.textContent.trim(), act: b.dataset.act })) }; });
  check('AC-10 移除确认框：标题「从工作区移除「运维控制台」？」，说明只移出列表、项目和 7 条会话保留、项目管理不删除、可重新添加、真正删除需在项目管理中操作', rmModal && rmModal.title === '从工作区移除「运维控制台」？' && rmModal.body.includes('从左侧工作区列表移出') && rmModal.body.includes('项目和它的 7 条会话记录都会保留') && rmModal.body.includes('项目管理中的项目不会被删除') && rmModal.body.includes('如需真正删除项目，请在「项目管理」中操作') && rmModal.body.includes('重新加入') && rmModal.buttons[1].text === '从工作区移除' && rmModal.buttons[1].act === 'confirm-remove', JSON.stringify(rmModal && rmModal.title));
  check('AC-10 含运行中会话的项目移除提示：1 个正在执行会话「排查网关 502 批量失败与回滚」，移除后继续执行不中断', rmModal && rmModal.warn.includes('1 个正在执行的会话') && rmModal.warn.includes('排查网关 502 批量失败与回滚') && rmModal.warn.includes('继续执行') && rmModal.warn.includes('不会被中断'));
  await shot('17-remove-project-light.png');
  await page.locator('.modal-foot [data-act="close-modal"]').click();
  await wait();
  check('AC-10 取消移除：运维控制台仍在树中（4 个项目）且当前会话仍为 o6', await count('.ws-proj') === 4 && await count('.ws-proj[data-project="ops"]') === 1 && (await textOf('.ws-conv .conv-title-row b')) === '排查网关 502 批量失败与回滚');
  await page.locator('.ws-proj[data-project="ops"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="ask-remove-project"]').click();
  await wait(80);
  await page.locator('.modal [data-act="confirm-remove"]').click();
  await wait(140);
  const rmDone = await page.evaluate(() => ({ projs: [...document.querySelectorAll('.ws-proj')].map((p) => p.dataset.project), convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent, runChip: document.querySelector('.ws-conv .run-chip')?.innerText.trim() || '', toast: document.getElementById('toast')?.textContent.trim() || '', modal: !!document.querySelector('.modal') }));
  check('AC-10 确认移除：运维控制台从树中移除（余 3 个项目），当前运行中会话不中断继续显示，提示会话记录不受影响', rmDone.projs.join(',') === 'booking,kb,growth' && rmDone.convTitle === '排查网关 502 批量失败与回滚' && rmDone.runChip.includes('执行中') && rmDone.toast.includes('已从工作区移除「运维控制台」，项目和会话记录不受影响') && rmDone.modal === false, JSON.stringify(rmDone));
  await page.locator('#addProjectBtn').click();
  await wait();
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await wait();
  const availAfterRm = await page.evaluate(() => [...document.querySelectorAll('.modal .add-row')].map((r) => ({ id: r.querySelector('input')?.dataset.addProject, count: r.querySelector('.add-count')?.textContent })));
  check('AC-10 移除后可重新添加：添加弹窗列出 运维控制台(7 个会话)、数据看板、移动端 App', availAfterRm.map((r) => r.id).join(',') === 'ops,dashboard,mobile' && availAfterRm[0].count === '7 个会话', JSON.stringify(availAfterRm));
  await page.locator('input[data-add-project="ops"]').check();
  await page.locator('[data-act="confirm-add"]').click();
  await wait(140);
  const reAdd = await page.evaluate(() => ({ projs: [...document.querySelectorAll('.ws-proj')].map((p) => p.dataset.project), opsRows: [...document.querySelectorAll('.ws-proj[data-project="ops"] .ws-sess')].map((r) => r.dataset.session), run: !!document.querySelector('.ws-proj[data-project="ops"] .ws-sess[data-session="o6"] .ws-mk.run'), active: document.querySelector('.ws-sess.active')?.dataset.session, convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent }));
  check('AC-10 重新添加运维控制台：会话记录完整保留（7 条有效，默认 6 行含运行中 o6），o6 仍为当前会话', reAdd.projs.join(',') === 'booking,kb,growth,ops' && reAdd.opsRows.length === 6 && reAdd.run && reAdd.active === 'o6' && reAdd.convTitle === '排查网关 502 批量失败与回滚', JSON.stringify(reAdd));

  // 新增项目（复用项目管理新建项目表单）：创建后工作区与项目管理同步出现；移除只影响工作区
  await page.locator('#addProjectBtn').click();
  await wait();
  await page.locator('.ws-add-menu [data-act="choose-new-project"]').click();
  await wait();
  const np0 = await page.evaluate(() => {
    const m = document.querySelector('.modal'); if (!m) return null;
    const labels = [...m.querySelectorAll('.np-field > label')].map((l) => l.textContent.trim());
    return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), title: m.querySelector('h3')?.textContent, note: m.querySelector('.np-note')?.innerText.replace(/\s+/g, ' ') || '', labels, kindOptions: [...m.querySelectorAll('#npKind option')].map((o) => o.textContent), rootReadOnly: m.querySelector('#npRoot')?.readOnly === true, browse: !!m.querySelector('[data-act="browse-new-project"]'), confirm: m.querySelector('[data-act="confirm-new-project"]')?.textContent.trim(), cancel: !!m.querySelector('.modal-foot [data-act="close-modal"]') };
  });
  check('AC-09 点击「新增项目」打开与项目管理一致的新建项目表单（role=dialog aria-modal=true）：项目名称/项目标识（可选）/类型/负责人/项目描述/项目标签/本地目录+浏览…，注明创建后同时出现在项目管理并加入工作区', np0 && np0.role === 'dialog' && np0.modal === 'true' && np0.title === '新建项目' && np0.labels.join('|') === '项目名称|项目标识（可选）|类型|负责人|项目描述|项目标签|本地目录' && np0.kindOptions.join('|') === '编码项目|办公项目' && np0.rootReadOnly && np0.browse && np0.confirm === '创建项目' && np0.cancel && np0.note.includes('项目管理') && np0.note.includes('工作区'), JSON.stringify(np0));
  await page.locator('[data-act="confirm-new-project"]').click();
  await wait(140);
  const npEmpty = await page.evaluate(() => ({ modal: !!document.querySelector('.proj-modal'), toast: document.getElementById('toast')?.textContent.trim() || '' }));
  check('AC-09 新建项目名称为空：提示「项目名称不能为空」，表单保持打开', npEmpty.modal && npEmpty.toast.includes('项目名称不能为空'), JSON.stringify(npEmpty));
  await page.locator('#npName').fill('活动签到');
  await page.locator('#npId').fill('event-checkin');
  await page.locator('#npOwner').fill('林知夏');
  await page.locator('#npDescription').fill('线下活动签到与名额管理');
  await page.locator('#npTags').fill('核心、活动');
  await page.locator('#npKind').selectOption('work');
  await page.locator('[data-act="confirm-new-project"]').click();
  await wait(120);
  const npNoDir = await page.evaluate(() => ({ modal: !!document.querySelector('.proj-modal'), toast: document.getElementById('toast')?.textContent.trim() || '' }));
  check('AC-09 新建项目未选择本地目录：提示「必须选择项目目录」，表单保持打开', npNoDir.modal && npNoDir.toast.includes('必须选择项目目录'), JSON.stringify(npNoDir));
  await page.locator('[data-act="browse-new-project"]').click();
  await wait(100);
  const npPath = await page.evaluate(() => ({ root: document.querySelector('#npRoot')?.value || '', name: document.querySelector('#npName')?.value || '', desc: document.querySelector('#npDescription')?.value || '', tags: document.querySelector('#npTags')?.value || '', kind: document.querySelector('#npKind')?.value || '' }));
  check('AC-09 点击浏览…填入演示目录，已填写的名称/描述/标签/类型保留', npPath.root === 'D:/work/new-project' && npPath.name === '活动签到' && npPath.desc === '线下活动签到与名额管理' && npPath.tags === '核心、活动' && npPath.kind === 'work', JSON.stringify(npPath));
  await shot('08b-new-project-modal-light.png');
  await page.locator('[data-act="confirm-new-project"]').click();
  await wait(160);
  const npDone = await page.evaluate(() => {
    const p = document.querySelector('.ws-proj[data-project="event-checkin"]');
    return { modal: !!document.querySelector('.proj-modal'), projects: [...document.querySelectorAll('.ws-proj')].map((x) => x.dataset.project), createdExists: !!p, createdName: p?.querySelector('.ws-proj-name')?.textContent, expanded: p?.querySelector('.ws-proj-toggle')?.getAttribute('aria-expanded'), empty: p?.querySelector('.ws-proj-empty')?.textContent || '', count: document.querySelector('.ws-count')?.textContent, navProjects: document.querySelector('.nav-item[data-page="projects"] .nc-nav-count')?.textContent || '', navTitle: document.querySelector('.nav-item[data-page="projects"]')?.getAttribute('title') || '', toast: document.getElementById('toast')?.textContent.trim() || '', hasProjCount: !!document.querySelector('.ws-proj-count') };
  });
  check('AC-09 创建项目成功：关闭表单，新项目「活动签到」加入工作区并展开（暂无会话提示），项目管理导航计数 6→7，提示项目管理已同步', npDone.modal === false && npDone.createdExists && npDone.createdName === '活动签到' && npDone.expanded === 'true' && npDone.empty.includes('暂无会话') && npDone.projects.includes('event-checkin') && npDone.count === '5 个项目' && npDone.navProjects === '7' && npDone.navTitle.includes('7 个项目') && npDone.toast.includes('已创建项目「活动签到」') && npDone.toast.includes('项目管理已同步出现') && npDone.hasProjCount === false, JSON.stringify(npDone));
  await shot('08c-new-project-created-light.png');
  await page.locator('.nav-item[data-page="projects"]').click();
  await wait(120);
  const pj1 = await page.evaluate(() => ({ h1: document.querySelector('.page-stub h1')?.textContent, chips: [...document.querySelectorAll('.ps-proj-chip')].map((c) => ({ id: c.dataset.projectChip, name: c.textContent.trim() })) }));
  check('AC-09 项目管理页项目列表同步出现新建项目「活动签到」(id=event-checkin)', pj1.h1 === '项目管理' && pj1.chips.some((c) => c.id === 'event-checkin' && c.name === '活动签到') && pj1.chips.length === 7, JSON.stringify(pj1.chips));
  await shot('08d-projects-synced-light.png');
  await page.locator('.nav-item[data-page="workspace"]').click();
  await wait(120);
  await page.locator('.ws-proj[data-project="event-checkin"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="ask-remove-project"]').click();
  await wait();
  const rmNew = await page.evaluate(() => ({ title: document.querySelector('.modal-mask .modal h3')?.textContent, body: document.querySelector('.modal')?.innerText.replace(/\s+/g, ' ') || '' }));
  check('AC-10 新建项目移除确认：说明仅从工作区移出、项目与会话保留、项目管理不删除、真正删除需在项目管理中操作', rmNew.title === '从工作区移除「活动签到」？' && rmNew.body.includes('从左侧工作区列表移出') && rmNew.body.includes('项目管理中的项目不会被删除') && rmNew.body.includes('如需真正删除项目，请在「项目管理」中操作'), JSON.stringify(rmNew));
  await page.locator('.modal [data-act="confirm-remove"]').click();
  await wait(140);
  await page.locator('.nav-item[data-page="projects"]').click();
  await wait(120);
  const pj2 = await page.evaluate(() => ({ chips: [...document.querySelectorAll('.ps-proj-chip')].map((c) => c.dataset.projectChip) }));
  check('AC-10 从工作区移除新建项目后：项目管理中仍保留该项目（event-checkin 仍在项目列表）', pj2.chips.includes('event-checkin'), JSON.stringify(pj2.chips));

  /* ========== 五、设置 → 归档会话（AC-CR196-14～18；v1.2 项目下拉/关键字/默认收起/懒加载） ========== */
  await go('?scene=settings-archive');
  const st1 = await page.evaluate(() => { const m = document.querySelector('.set-modal'); if (!m) return null; const b = m.getBoundingClientRect(); const nav = document.querySelector('.set-nav'); return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), w: Math.round(b.width), h: Math.round(b.height), navW: Math.round(nav.getBoundingClientRect().width), tabs: [...document.querySelectorAll('.set-nav-btn')].map((t) => ({ id: t.dataset.tab, label: t.innerText.replace(/\s+/g, ' ').trim(), active: t.classList.contains('active'), current: t.getAttribute('aria-current'), badge: t.querySelector('.set-nav-badge')?.textContent || '' })), h2: document.querySelector('.set-head h2')?.textContent, sub: document.querySelector('.set-sub')?.textContent, summary: document.querySelector('.arch-summary')?.textContent, page: !!document.querySelector('.arch-page'), viewer: !!document.querySelector('.arch-viewer'), modalOpen: !!document.querySelector('.arch-modal'), search: document.querySelector('#archSearch')?.placeholder || '', selectOptions: [...document.querySelectorAll('#archProject option')].map((o) => ({ value: o.value, label: o.textContent })), selectValue: document.querySelector('#archProject')?.value ?? null, groups: [...document.querySelectorAll('.arch-group')].map((g) => ({ key: g.dataset.archKey, name: g.querySelector('.arch-group-name')?.textContent, count: g.querySelector('.arch-group-count')?.textContent, expanded: g.querySelector('.arch-group-head')?.getAttribute('aria-expanded'), rows: g.querySelectorAll('.arch-row').length, loading: !!g.querySelector('.arch-loading') })), navBadges: document.querySelectorAll('.set-nav-badge').length, rows: document.querySelectorAll('.arch-row').length, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-14 设置弹窗 1040×700，分类顺序 general→archive(active)→models…（归档菜单不显示数量徽标），标题归档会话，说明含搜索/查看/恢复', st1 && st1.role === 'dialog' && st1.modal === 'true' && st1.w === 1040 && st1.h === 700 && st1.navW === 224 && st1.tabs[0].id === 'general' && st1.tabs[1].id === 'archive' && st1.tabs[1].active && st1.tabs[1].badge === '' && st1.navBadges === 0 && st1.h2 === '归档会话' && st1.sub.includes('搜索') && st1.docX === 0, JSON.stringify(st1 && { tabs: st1.tabs, navBadges: st1.navBadges }));
  check('AC-15 v1.2 归档默认：全部项目下拉（含全部+项目）、标题关键字搜索框、汇总「共 25 条已归档会话 · 3 个项目」', st1.selectOptions.length === 7 && st1.selectOptions[0].value === '' && st1.selectOptions[0].label === '全部项目' && st1.selectOptions.some((o) => o.value === 'booking' && o.label === '预约服务') && st1.selectValue === '' && st1.search === '搜索归档会话名称', JSON.stringify({ opts: st1.selectOptions.slice(0, 3), search: st1.search }));
  check('AC-15 v1.2 默认收起：3 个项目分组全部 aria-expanded=false、0 行记录、无加载中；无会话正文查看器/详情对话框', st1.groups.map((g) => g.key + ':' + g.count).join('|') === 'booking:23|ops:1|dashboard:1' && st1.groups.every((g) => g.expanded === 'false' && g.rows === 0 && !g.loading) && st1.rows === 0 && st1.viewer === false && st1.modalOpen === false && st1.page && st1.summary === '共 25 条已归档会话 · 3 个项目', JSON.stringify(st1.groups));
  await shot('18-settings-archive-light.png');

  // 展开分组懒加载 20 条 + 加载更多
  await page.locator('.arch-group-head[data-group-key="booking"]').click();
  await wait(30);
  const lazyLoad = await page.evaluate(() => { const l = document.querySelector('.arch-group[data-arch-key="booking"] .arch-loading'); const sp = l?.querySelector('.spin'); return { loading: l?.innerText || '', color: l ? getComputedStyle(l).color : '', spinTop: sp ? getComputedStyle(sp).borderTopColor : '', rows: document.querySelectorAll('.arch-group[data-arch-key="booking"] .arch-row').length }; });
  check('v1.2 展开预约服务分组：立即显示加载中（中性灰 spinner + 正在加载归档记录…），尚不呈现记录', lazyLoad.loading.includes('正在加载归档记录') && lazyLoad.rows === 0 && lazyLoad.color === 'rgb(164, 171, 181)' && lazyLoad.spinTop === 'rgb(164, 171, 181)', JSON.stringify(lazyLoad));
  await wait(260);
  const lazy1 = await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="booking"]'); const more = g.querySelector('.arch-load-more'); return { expanded: g.querySelector('.arch-group-head').getAttribute('aria-expanded'), rows: g.querySelectorAll('.arch-row').length, more: more?.innerText.trim() || '', moreColor: more ? getComputedStyle(more).color : '', moreBg: more ? getComputedStyle(more).backgroundColor : '', loading: !!g.querySelector('.arch-loading') }; });
  check('v1.2 懒加载完成：预约服务展开加载首批 20 条（非全部 23 条），出现浅灰「加载更多 · 还有 3 条」', lazy1.expanded === 'true' && lazy1.rows === 20 && lazy1.more === '加载更多 · 还有 3 条' && lazy1.loading === false && lazy1.moreColor === 'rgb(134, 144, 156)' && lazy1.moreBg === 'rgba(0, 0, 0, 0)', JSON.stringify(lazy1));
  await shot('19-archive-expanded-lazy-light.png');
  await page.locator('.arch-load-more').click();
  await wait(30);
  const lazyMoreLoading = await page.evaluate(() => document.querySelector('.arch-group[data-arch-key="booking"] .arch-loading')?.innerText || '');
  check('v1.2 点击加载更多：显示「正在加载更多…」', lazyMoreLoading.includes('正在加载更多'), lazyMoreLoading);
  await wait(260);
  const lazy2 = await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="booking"]'); return { rows: g.querySelectorAll('.arch-row').length, more: !!g.querySelector('.arch-load-more'), loading: !!g.querySelector('.arch-loading') }; });
  check('v1.2 加载更多完成：预约服务全部 23 条显示，加载更多按钮消失', lazy2.rows === 23 && lazy2.more === false && lazy2.loading === false, JSON.stringify(lazy2));
  await page.locator('.arch-group-head[data-group-key="booking"]').click();
  await wait(120);
  check('v1.2 收起预约服务：分组 aria-expanded=false、记录不呈现', await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="booking"]'); return g.querySelector('.arch-group-head').getAttribute('aria-expanded') === 'false' && g.querySelectorAll('.arch-row').length === 0; }));
  // 收起后再次展开：重新懒加载首批
  await page.locator('.arch-group-head[data-group-key="booking"]').click();
  await wait(30);
  const reLazy = await page.evaluate(() => ({ loading: document.querySelector('.arch-group[data-arch-key="booking"] .arch-loading')?.innerText || '', rows: document.querySelectorAll('.arch-group[data-arch-key="booking"] .arch-row').length }));
  check('v1.2 收起后再次展开重新懒加载：显示「正在加载归档记录…」，先不呈现记录', reLazy.loading.includes('正在加载归档记录') && reLazy.rows === 0, JSON.stringify(reLazy));
  await wait(260);
  const reLazy2 = await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="booking"]'); return { expanded: g.querySelector('.arch-group-head').getAttribute('aria-expanded'), rows: g.querySelectorAll('.arch-row').length, more: g.querySelector('.arch-load-more')?.innerText.trim() || '' }; });
  check('v1.2 再次展开懒加载完成：首批 20 条 + 「加载更多 · 还有 3 条」', reLazy2.expanded === 'true' && reLazy2.rows === 20 && reLazy2.more === '加载更多 · 还有 3 条', JSON.stringify(reLazy2));
  await page.locator('.arch-group-head[data-group-key="booking"]').click();
  await wait(120);

  // 项目下拉筛选 + 自动展开 + 懒加载 / 空态
  await chooseArchProject('ops');
  const pf1 = await page.evaluate(() => ({ groups: [...document.querySelectorAll('.arch-group')].map((g) => g.dataset.archKey), rows: [...document.querySelectorAll('.arch-row')].map((r) => r.dataset.archId), summary: document.querySelector('.arch-summary')?.textContent || '', select: document.querySelector('#archProject')?.value }));
  check('v1.2 项目下拉选择运维控制台：仅显示 ops 分组并自动展开懒加载 o_arch1，汇总「共 1 条已归档会话 · 1 个项目」', pf1.select === 'ops' && pf1.groups.join(',') === 'ops' && pf1.rows.join(',') === 'o_arch1' && pf1.summary === '共 1 条已归档会话 · 1 个项目', JSON.stringify(pf1));
  await chooseArchProject('kb');
  const pf0 = await page.evaluate(() => ({ groups: document.querySelectorAll('.arch-group').length, empty: document.querySelector('.arch-empty')?.innerText.replace(/\s+/g, ' ') || '', clearProject: !!document.querySelector('.arch-empty [data-act="clear-arch-project"]'), summary: document.querySelector('.arch-summary')?.textContent || '' }));
  check('v1.2 选择无归档项目的团队知识库：显示「团队知识库」暂无归档会话空态与查看全部项目按钮', pf0.groups === 0 && pf0.empty.includes('「团队知识库」暂无归档会话') && pf0.clearProject && pf0.summary === '共 0 条已归档会话 · 0 个项目', JSON.stringify(pf0));
  await page.locator('.arch-empty [data-act="clear-arch-project"]').click();
  await wait(160);
  const pfReset = await page.evaluate(() => ({ select: document.querySelector('#archProject')?.value, groups: document.querySelectorAll('.arch-group').length, rows: document.querySelectorAll('.arch-row').length, expanded: [...document.querySelectorAll('.arch-group-head')].some((h) => h.getAttribute('aria-expanded') === 'true') }));
  check('v1.2 点击查看全部项目：回到全部项目（下拉清空）、3 组默认收起、0 行', pfReset.select === '' && pfReset.groups === 3 && pfReset.rows === 0 && pfReset.expanded === false, JSON.stringify(pfReset));

  // 会话名称关键字搜索（仅标题；不匹配项目名）与自动展开懒加载
  await page.locator('#archSearch').fill('日志');
  await wait(420);
  const kw1 = await page.evaluate(() => ({ groups: [...document.querySelectorAll('.arch-group')].map((g) => g.dataset.archKey), rows: [...document.querySelectorAll('.arch-row')].map((r) => r.dataset.archId), summary: document.querySelector('.arch-summary')?.textContent || '', expanded: [...document.querySelectorAll('.arch-group-head')].map((h) => h.getAttribute('aria-expanded')), value: document.querySelector('#archSearch')?.value }));
  check('v1.2 关键字搜索「日志」：仅标题命中的 ops 组自动展开懒加载 o_arch1，汇总「搜索「日志」· 找到 1 条归档会话」', kw1.groups.join(',') === 'ops' && kw1.rows.join(',') === 'o_arch1' && kw1.summary === '搜索「日志」· 找到 1 条归档会话' && kw1.expanded.join(',') === 'true' && kw1.value === '日志', JSON.stringify(kw1));
  await shot('20-archive-search-light.png');
  await page.locator('#archSearch').fill('历史归档会话');
  await wait(440);
  const kwMany = await page.evaluate(() => { const g = document.querySelector('.arch-group'); return { groups: [...document.querySelectorAll('.arch-group')].map((x) => x.dataset.archKey), rows: document.querySelectorAll('.arch-row').length, more: g?.querySelector('.arch-load-more')?.innerText.trim() || '', summary: document.querySelector('.arch-summary')?.textContent || '' }; });
  check('v1.2 关键字搜索「历史归档会话」：仅预约服务命中 21 条，懒加载首批 20 条 + 加载更多 1 条，汇总「找到 21 条」', kwMany.groups.join(',') === 'booking' && kwMany.rows === 20 && kwMany.more === '加载更多 · 还有 1 条' && kwMany.summary === '搜索「历史归档会话」· 找到 21 条归档会话', JSON.stringify(kwMany));
  await page.locator('#archSearch').fill('数据看板');
  await wait(360);
  const kwNone = await page.evaluate(() => ({ rows: document.querySelectorAll('.arch-row').length, empty: document.querySelector('.arch-empty')?.innerText.replace(/\s+/g, ' ') || '', clear: !!document.querySelector('.arch-empty [data-act="clear-arch-search"]') }));
  check('v1.2 关键字不匹配项目名：搜索「数据看板」无标题命中 → 空态「没有匹配「数据看板」的归档会话」+ 清空', kwNone.rows === 0 && kwNone.empty.includes('没有匹配「数据看板」的归档会话') && kwNone.clear, JSON.stringify(kwNone));
  await page.locator('.arch-empty [data-act="clear-arch-search"]').click();
  await wait(160);
  const kwReset = await page.evaluate(() => ({ groups: document.querySelectorAll('.arch-group').length, rows: document.querySelectorAll('.arch-row').length,value: document.querySelector('#archSearch')?.value, summary: document.querySelector('.arch-summary')?.textContent || '' }));
  check('v1.2 清空关键字：恢复全部项目 3 组默认收起（0 行）与汇总 25 条', kwReset.groups === 3 && kwReset.rows === 0 && kwReset.value === '' && kwReset.summary === '共 25 条已归档会话 · 3 个项目', JSON.stringify(kwReset));

  // 点击记录按需只读详情
  await chooseArchProject('booking');
  await page.locator('.arch-row[data-arch-id="b_arch1"]').click();
  await wait(220);
  const v1 = await page.evaluate(() => { const m = document.querySelector('.arch-modal'); if (!m) return null; const s = document.querySelector('#archViewerScroll'); return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), badge: m.querySelector('.arch-badge')?.textContent, title: m.querySelector('#archModalTitle')?.textContent, sub: m.querySelector('.arch-v-sub')?.innerText.replace(/\s+/g, ' '), note: m.querySelector('.arch-note')?.innerText.replace(/\s+/g, ' '), msgs: m.querySelectorAll('.msg-user, .msg-ai').length, inputs: m.querySelectorAll('input, textarea, [contenteditable="true"]').length, restoreBtn: m.querySelector('.arch-modal-actions [data-act="restore-archived"]')?.innerText.trim() || '', closeBtn: !!m.querySelector('.arch-modal-close'), over: s.scrollHeight - s.clientHeight }; });
  check('AC-16 点击归档记录按需打开只读查看对话框：role=dialog aria-modal=true，已归档徽标、标题、项目/归档时间/最后更新/消息数、只读说明与消息夹具', v1 && v1.role === 'dialog' && v1.modal === 'true' && v1.badge === '已归档' && v1.title === '讨论会员积分与预约抵扣方案' && v1.sub.includes('预约服务') && v1.sub.includes('归档于 12月23日 10:40') && v1.sub.includes('最后更新 昨天 16:30') && v1.sub.includes('18 条消息') && v1.note.includes('只读查看') && v1.msgs === 8 && v1.restoreBtn.includes('恢复会话') && v1.closeBtn, JSON.stringify({ title: v1 && v1.title, sub: v1 && v1.sub, msgs: v1 && v1.msgs }));
  check('AC-16 归档会话查看对话框只读：无输入框/文本域/可编辑区，内容超出高度可滚动（溢出 > 100px）且静止滚动条隐藏', v1 && v1.inputs === 0 && v1.over > 100 && (await scrollState('archViewerScroll')).active === false, JSON.stringify({ inputs: v1 && v1.inputs, over: v1 && v1.over }));
  await shot('20b-archive-detail-light.png');
  await page.locator('.arch-modal-close').click();
  await wait(120);
  const afterCloseDetail = await page.evaluate(() => ({ modal: !!document.querySelector('.arch-modal'), rows: document.querySelectorAll('.arch-row').length, settings: !!document.querySelector('.settings-mask'), viewer: !!document.querySelector('.arch-viewer') }));
  check('AC-16 关闭归档会话查看对话框：回到归档记录列表（当前展开项目已加载记录），默认仍不显示会话正文', afterCloseDetail.modal === false && afterCloseDetail.rows === 20 && afterCloseDetail.settings && afterCloseDetail.viewer === false, JSON.stringify(afterCloseDetail));

  // 恢复（详情内）与工作区联动
  await page.locator('.arch-row[data-arch-id="b_arch1"]').click();
  await wait(120);
  await page.locator('.arch-modal-actions [data-act="restore-archived"]').click();
  await wait(480);
  const restored = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.arch-row')].map((r) => r.dataset.archId), summary: document.querySelector('.arch-summary')?.textContent || '', badge: document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge')?.textContent || '', modal: !!document.querySelector('.arch-modal'), toast: document.getElementById('toast')?.textContent.trim() || '', groupCount: document.querySelector('.arch-group[data-arch-key="booking"] .arch-group-count')?.textContent || '' }));
  check('AC-17 详情内恢复 b_arch1：对话框关闭、预约服务归档 23→22（归档菜单不显示数量徽标）、提示恢复到预约服务历史', restored.modal === false && restored.groupCount === '22' && restored.summary === '共 22 条已归档会话 · 1 个项目' && restored.badge === '' && !restored.rows.includes('b_arch1') && restored.toast.includes('已恢复会话「讨论会员积分与预约抵扣方案」到「预约服务」的历史中'), JSON.stringify({ groupCount: restored.groupCount, summary: restored.summary, badge: restored.badge, modal: restored.modal }));
  await shot('21-archive-restored-light.png');
  await page.locator('.set-close').click();
  await wait(160);
  const wsRestored = await page.evaluate(() => { const p = document.querySelector('.ws-proj[data-project="booking"]'); return { rows: [...p.querySelectorAll('.ws-sess')].map((r) => ({ id: r.dataset.session, active: r.classList.contains('active'), current: r.getAttribute('aria-current') })), more: p.querySelector('.ws-more')?.innerText.trim() || '', convTitle: document.querySelector('.ws-conv .conv-title-row b')?.textContent, settings: !!document.querySelector('.settings-mask') }; });
  check('AC-17 关闭设置后工作区：预约服务恢复该会话于原时间位置（前 5 可见并选中），不显示项目行会话数，折叠「还有 5 条」', wsRestored.settings === false && wsRestored.rows.length === 5 && wsRestored.rows.some((r) => r.id === 'b_arch1' && r.active && r.current === 'true') && wsRestored.more.includes('还有 5 条') && wsRestored.convTitle === '讨论会员积分与预约抵扣方案', JSON.stringify(wsRestored));
  await shot('22-restored-in-workspace-light.png');
  await page.locator('.ws-proj[data-project="booking"] [data-act="project-menu"]').click();
  await wait(80);
  await page.locator('.ws-menu [data-act="open-project"]').click();
  await wait(160);
  const pvRestored = await page.evaluate(() => ({ count: document.querySelector('.hist-count')?.textContent, items: [...document.querySelectorAll('.hist-item')].map((h) => ({ id: h.dataset.session, active: h.classList.contains('active'), title: h.querySelector('.hist-title')?.textContent })) }));
  check('AC-11/17 项目 AI 工作台同步：历史 10 条且包含已恢复的 b_arch1（仍为当前选中），原时间顺序在第 5 位', pvRestored.count === '10 / 10' && pvRestored.items.some((h) => h.id === 'b_arch1' && h.active && h.title === '讨论会员积分与预约抵扣方案') && pvRestored.items.findIndex((h) => h.id === 'b_arch1') === 4, JSON.stringify({ count: pvRestored.count, order: pvRestored.items.map((h) => h.id) }));

  // 新建 “分叉/置顶/重命名/复制” 菜单行为（工作区）
  await go('?scene=workspace');
  await page.locator('.ws-sess[data-session="b2"]').hover();
  await page.locator('.ws-sess[data-session="b2"] .ws-more-btn').click();
  await wait(100);
  const menu0 = await page.evaluate(() => ({ role: document.querySelector('.ws-row-menu')?.getAttribute('role'), items: [...document.querySelectorAll('.ws-row-menu [role="menuitem"]')].map((b) => ({ act: b.dataset.act, text: b.innerText.trim(), disabled: b.disabled })) }));
  check('v1.2 工作区会话行：「…」悬浮出现，点击下拉 role=menu，含 复制会话 ID/分叉会话/置顶/重命名/归档会话/删除会话（与工作台历史操作一致）', menu0.role === 'menu' && menu0.items.map((i) => i.act).join(',') === 'copy-id,fork-session,pin-session,rename-session,archive-session,ask-delete-session' && menu0.items.map((i) => i.text).join('|') === '复制会话 ID|分叉会话|置顶|重命名|归档会话|删除会话', JSON.stringify(menu0));
  await shot('18b-row-menu-light.png');
  await page.locator('.ws-row-menu [data-act="copy-id"]').click();
  await wait(100);
  check('v1.2 菜单复制会话 ID：提示包含会话 ID', (await textOf('#toast')).includes('已复制会话 ID：b2'));
  await page.locator('.ws-sess[data-session="b2"]').hover();
  await page.locator('.ws-sess[data-session="b2"] .ws-more-btn').click();
  await wait(80);
  await page.locator('.ws-row-menu [data-act="pin-session"]').click();
  await wait(140);
  const pinned1 = await page.evaluate(() => { const rows = [...document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess')].map((r) => r.dataset.session); const b2 = document.querySelector('.ws-sess[data-session="b2"]'); return { first: rows[0], pin: !!b2?.querySelector('.ws-pin-ic'), toast: document.getElementById('toast')?.textContent.trim() || '' }; });
  check('v1.2 菜单置顶：b2 排到项目会话首位并显示置顶图标，提示已置顶会话', pinned1.first === 'b2' && pinned1.pin && pinned1.toast === '已置顶会话', JSON.stringify(pinned1));
  await page.locator('.ws-sess[data-session="b2"]').hover();
  await page.locator('.ws-sess[data-session="b2"] .ws-more-btn').click();
  await wait(80);
  await page.locator('.ws-row-menu [data-act="rename-session"]').click();
  await wait(100);
  await page.locator('#wsRenameInput').fill('已重命名会话');
  await page.keyboard.press('Enter');
  await wait(140);
  const renamed = await page.evaluate(() => ({ title: document.querySelector('.ws-sess[data-session="b2"] .ws-sess-title')?.textContent, toast: document.getElementById('toast')?.textContent.trim() || '' }));
  check('v1.2 菜单重命名：原位输入提交后标题更新并提示已重命名', renamed.title === '已重命名会话' && renamed.toast === '已重命名', JSON.stringify(renamed));
  await page.locator('.ws-sess[data-session="b2"]').hover();
  await page.locator('.ws-sess[data-session="b2"] .ws-more-btn').click();
  await wait(80);
  await page.locator('.ws-row-menu [data-act="fork-session"]').click();
  await wait(180);
  const forked = await page.evaluate(() => { const act = document.querySelector('.ws-sess.active'); return { id: act?.dataset.session, title: act?.querySelector('.ws-sess-title')?.textContent, active: act?.dataset.session, current: act?.getAttribute('aria-current'), toast: document.getElementById('toast')?.textContent.trim() || '' }; });
  check('v1.2 菜单分叉会话：生成「分叉 · 已重命名会话」草稿并选中，提示上下文保留', String(forked.id).startsWith('fork-') && forked.title === '分叉 · 已重命名会话' && forked.active === forked.id && forked.current === 'true' && forked.toast === '已分叉会话，上下文已保留', JSON.stringify(forked));
  // 运行中会话菜单：分叉/归档/删除禁用
  await page.locator('.ws-sess[data-session="o6"]').hover();
  await page.locator('.ws-sess[data-session="o6"] .ws-more-btn').click();
  await wait(100);
  const runMenu = await page.evaluate(() => { const menu = document.querySelector('.ws-row-menu'); const scroller = document.querySelector('.ws-tree-scroll'); const mr = menu?.getBoundingClientRect(); const cr = scroller?.getBoundingClientRect(); return { items: [...document.querySelectorAll('.ws-row-menu [role="menuitem"]')].map((b) => ({ act: b.dataset.act, disabled: b.disabled, title: b.title })), meta: document.querySelector('.ws-sess[data-session="o6"] .ws-sess-meta')?.textContent || '', runTag: !!document.querySelector('.ws-sess[data-session="o6"] .ws-run-tag'), up: menu?.classList.contains('up') === true, menuTop: mr ? Math.round(mr.top) : 0, menuBottom: mr ? Math.round(mr.bottom) : 0, scrollTop: cr ? Math.round(cr.top) : 0, scrollBottom: cr ? Math.round(cr.bottom) : 0 }; });
  check('v1.2 运行中会话菜单：分叉/归档/删除禁用并提示，复制/置顶/重命名可用；行内不再显示「正在执行」下方文字', runMenu.items.find((i) => i.act === 'fork-session').disabled === true && runMenu.items.find((i) => i.act === 'fork-session').title.includes('结束或停止后再分叉') && runMenu.items.find((i) => i.act === 'archive-session').disabled === true && runMenu.items.find((i) => i.act === 'archive-session').title.includes('停止后可归档') && runMenu.items.find((i) => i.act === 'ask-delete-session').disabled === true && runMenu.items.find((i) => i.act === 'ask-delete-session').title.includes('停止后可删除') && runMenu.items.find((i) => i.act === 'copy-id').disabled === false && runMenu.meta === '' && runMenu.runTag === false, JSON.stringify(runMenu));
  check('v1.2 底部会话行菜单空间不足时向上展开，全部菜单项位于树滚动区可见范围内（不被裁切）', runMenu.up && runMenu.menuTop >= runMenu.scrollTop && runMenu.menuBottom <= runMenu.scrollBottom, JSON.stringify({ up: runMenu.up, menuTop: runMenu.menuTop, menuBottom: runMenu.menuBottom, scrollTop: runMenu.scrollTop, scrollBottom: runMenu.scrollBottom }));
  await shot('18c-row-menu-running-light.png');
  await page.keyboard.press('Escape');
  await wait(80);

  // 通过菜单归档 / 删除（旧内联按钮已移除）
  await page.locator('.ws-sess[data-session="b3"]').hover();
  await page.locator('.ws-sess[data-session="b3"] .ws-more-btn').click();
  await wait(80);
  await page.locator('.ws-row-menu [data-act="archive-session"]').click();
  await wait(160);
  const archViaMenu = await page.evaluate(() => ({ rows: document.querySelectorAll('.ws-proj[data-project="booking"] .ws-sess').length, toast: document.getElementById('toast')?.innerText.replace(/\s+/g, ' ') || '', exists: !!document.querySelector('.ws-sess[data-session="b3"]'), inlineButtons: document.querySelectorAll('.ws-sess .ws-act').length }));
  check('v1.2 通过「…」菜单归档 b3：从树隐藏、项目行不显示会话数、提示含撤销，行内不再有内联归档/删除按钮', !archViaMenu.exists && archViaMenu.rows === 5 && archViaMenu.toast.includes('已归档会话「修复候补队列并发写入重复记录」') && archViaMenu.inlineButtons === 0, JSON.stringify(archViaMenu));
  await page.locator('#toast .toast-act').click();
  await wait(160);
  await page.locator('.ws-sess[data-session="b4"]').hover();
  await page.locator('.ws-sess[data-session="b4"] .ws-more-btn').click();
  await wait(80);
  await page.locator('.ws-row-menu [data-act="ask-delete-session"]').click();
  await wait(200);
  const delModal2 = await page.evaluate(() => ({ title: document.querySelector('.modal-mask .modal h3')?.textContent, confirm: document.querySelector('.modal-mask [data-act="confirm-delete-session"]')?.innerText.trim() || '', rowMenu: !!document.querySelector('.ws-row-menu') }));
  check('v1.2 通过菜单删除 b4：弹出删除确认框且菜单关闭', delModal2.title === '删除会话？' && delModal2.confirm === '删除会话' && delModal2.rowMenu === false, JSON.stringify(delModal2));
  await page.locator('.modal-foot [data-act="close-modal"]').click();
  await wait(80);

  // 空归档场景
  await go('?scene=settings-archive-empty');
  await wait(160);
  const archEmpty = await page.evaluate(() => ({ rows: document.querySelectorAll('.arch-row').length, listEmpty: document.querySelector('.arch-empty')?.innerText.replace(/\s+/g, ' ') || '', toolbar: !!document.querySelector('.arch-toolbar'), modal: !!document.querySelector('.arch-modal'), badge: !!document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge'), page: !!document.querySelector('.arch-page') }));
  check('AC-15/17 无归档空态：显示「还没有归档的会话」，隐藏工具条，归档菜单不显示徽标，无分组与详情对话框', archEmpty.rows === 0 && archEmpty.listEmpty.includes('还没有归档的会话') && archEmpty.toolbar === false && archEmpty.modal === false && archEmpty.badge === false && archEmpty.page, JSON.stringify(archEmpty));
  await shot('23-archive-empty-light.png');

  // 设置入口与分类切换 / 关闭
  await go('?scene=workspace');
  await page.locator('#openSettingsBtn').click();
  await wait(140);
  const viaAvatar = await page.evaluate(() => ({ open: !!document.querySelector('.settings-mask'), activeTab: document.querySelector('.set-nav-btn.active')?.dataset.tab, h2: document.querySelector('.set-head h2')?.textContent, groups: document.querySelectorAll('.arch-group').length, expanded: [...document.querySelectorAll('.arch-group-head')].some((h) => h.getAttribute('aria-expanded') === 'true'), badge: document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge')?.textContent || '' }));
  check('AC-14 点击主菜单底部头像/设置入口：打开设置默认归档会话（默认收起：3 组 0 展开、归档菜单不显示徽标）', viaAvatar.open && viaAvatar.activeTab === 'archive' && viaAvatar.h2 === '归档会话' && viaAvatar.groups === 3 && viaAvatar.expanded === false && viaAvatar.badge === '', JSON.stringify(viaAvatar));
  await page.locator('.set-nav-btn[data-tab="general"]').click();
  await wait(100);
  const stub = await page.evaluate(() => ({ h2: document.querySelector('.set-head h2')?.textContent, stub: document.querySelector('.set-stub')?.innerText.replace(/\s+/g, ' ') || '', active: document.querySelector('.set-nav-btn.active')?.dataset.tab }));
  check('AC-14 其他设置分类沿用现有设置中心（占位说明），不破坏归档页', stub.h2 === '通用' && stub.active === 'general' && stub.stub.includes('沿用现有设置中心') && stub.stub.includes('返回归档会话'));
  await page.locator('.set-stub [data-act="set-tab"][data-tab="archive"]').click();
  await wait(120);
  check('AC-14 从占位返回归档会话：分类 active、默认收起 3 组、归档菜单不显示徽标', await page.locator('.set-nav-btn[data-tab="archive"]').getAttribute('aria-current') === 'page' && await count('.arch-group') === 3 && await count('.set-nav-btn[data-tab="archive"] .set-nav-badge') === 0);
  await page.locator('.set-close').click();
  await wait(120);
  check('AC-14 关闭设置：弹窗关闭，工作区保持原页面与当前会话 b1', await count('.settings-mask') === 0 && (await wsLayout()).page === 'workspace' && (await textOf('.ws-conv .conv-title-row b')) === '让 STORY-0102 容量校验通过 AC-02 / AC-03');

  // 归档记录永久删除（默认收起 → 展开 → 确认/取消 → 保留展开并重新懒加载）
  await go('?scene=settings-archive');
  await page.locator('.arch-group-head[data-group-key="booking"]').click();
  await wait(260);
  await page.locator('.arch-row[data-arch-id="b_arch2"] [data-act="ask-delete-archived"]').click();
  await wait(120);
  const delArchModal = await page.evaluate(() => { const m = document.querySelector('.modal'); if (!m) return null; return { title: m.querySelector('h3')?.textContent, body: m.innerText.replace(/\s+/g, ' '), confirm: m.querySelector('.modal-foot [data-act="confirm-delete-archived"]')?.innerText.trim() || '', rows: document.querySelectorAll('.arch-row').length }; });
  check('AC-17 归档记录永久删除确认框：标题「永久删除归档会话？」，说明无法恢复/不影响项目和其他会话，背后列表保持已展开', delArchModal && delArchModal.title === '永久删除归档会话？' && delArchModal.body.includes('永久删除归档会话') && delArchModal.body.includes('尝试把日历同步到团队共享表') && delArchModal.body.includes('无法恢复') && delArchModal.confirm === '永久删除' && delArchModal.rows === 20, JSON.stringify(delArchModal));
  await page.locator('.modal-foot [data-act="close-modal"]').click();
  await wait(80);
  check('AC-17 取消永久删除：弹窗关闭，归档记录仍为 20 行已加载、b_arch2 仍在', await count('.modal') === 0 && await count('.arch-row') === 20 && await count('.arch-row[data-arch-id="b_arch2"]') === 1);
  await page.locator('.arch-row[data-arch-id="b_arch2"] [data-act="ask-delete-archived"]').click();
  await wait(100);
  await page.locator('.modal [data-act="confirm-delete-archived"]').click();
  await wait(420);
  const delArchDone = await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="booking"]'); return { rows: [...document.querySelectorAll('.arch-row')].map((r) => r.dataset.archId), bookingRows: g?.querySelectorAll('.arch-row').length || 0, expanded: g?.querySelector('.arch-group-head')?.getAttribute('aria-expanded'), more: g?.querySelector('.arch-load-more')?.innerText.trim() || '', groupCount: g?.querySelector('.arch-group-count')?.textContent || '', summary: document.querySelector('.arch-summary')?.textContent || '', badge: document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge')?.textContent || '', toast: document.getElementById('toast')?.innerText.replace(/\s+/g, ' ') || '', modal: !!document.querySelector('.modal') }; });
  check('AC-17 确认永久删除 b_arch2：记录移除、汇总「共 24 条已归档会话 · 3 个项目」（归档菜单不显示数量徽标），预约服务分组保留展开并重新懒加载首批 20 条 + 加载更多 2 条', delArchDone.modal === false && !delArchDone.rows.includes('b_arch2') && delArchDone.bookingRows === 20 && delArchDone.expanded === 'true' && delArchDone.more === '加载更多 · 还有 2 条' && delArchDone.groupCount === '22' && delArchDone.summary === '共 24 条已归档会话 · 3 个项目' && delArchDone.badge === '' && delArchDone.toast.includes('已永久删除归档会话「尝试把日历同步到团队共享表」'), JSON.stringify(delArchDone));
  /* ========== 六、UI-SCROLL-001 按需滚动（AC-CR196-19） ========== */
  await go('?scene=workspace');
  const t0 = await scrollState('wsTreeScroll');
  check('AC-19 工作区左树真实溢出（> 60px）且静止时滑块透明隐藏', t0.over > 60 && t0.active === false && /rgba\(0, 0, 0, 0\)|transparent/.test(t0.color), JSON.stringify(t0));
  await page.locator('#wsTreeScroll').hover();
  await wait(140);
  check('AC-19 左树悬停不唤醒滚动条', (await scrollState('wsTreeScroll')).active === false);
  await page.evaluate(() => { document.getElementById('wsTreeScroll').scrollTop = 80; });
  await wait(120);
  const t1 = await page.evaluate(() => ({ tree: { active: document.getElementById('wsTreeScroll').classList.contains('scrollbar-active'), color: getComputedStyle(document.getElementById('wsTreeScroll')).scrollbarColor, top: document.getElementById('wsTreeScroll').scrollTop }, conv: document.getElementById('wsConvScroll').classList.contains('scrollbar-active') }));
  check('AC-19 左树滚动中：仅左树滑块显现（非透明），当前会话不被唤醒', t1.tree.active && t1.tree.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(t1.tree.color) && t1.conv === false, JSON.stringify(t1));
  await page.evaluate(() => { document.getElementById('wsTreeScroll').scrollTop = 130; });
  await wait(260);
  check('AC-19 左树连续滚动：滑块持续显示', (await scrollState('wsTreeScroll')).active === true);
  await shot('24-tree-scroll-active.png');
  await wait(800);
  check('AC-19 左树停止滚动 700ms 后滑块隐藏，且左树 288px / 会话区 928px 宽度不变（无布局跳动）', (await scrollState('wsTreeScroll')).active === false && (await rect('.ws-tree')).w === 288 && (await rect('.ws-conv')).w === 928);
  const c0 = await scrollState('wsConvScroll');
  check('AC-19 当前会话内容真实溢出（> 80px）且静止时滑块隐藏', c0.over > 80 && c0.active === false, JSON.stringify(c0));
  await page.evaluate(() => { document.getElementById('wsConvScroll').scrollTop = 140; });
  await wait(120);
  const c1 = await page.evaluate(() => ({ conv: { active: document.getElementById('wsConvScroll').classList.contains('scrollbar-active'), top: document.getElementById('wsConvScroll').scrollTop, color: getComputedStyle(document.getElementById('wsConvScroll')).scrollbarColor }, tree: document.getElementById('wsTreeScroll').classList.contains('scrollbar-active') }));
  check('AC-19 当前会话滚动中：仅当前会话显现滑块，左树不被唤醒', c1.conv.active && c1.conv.top > 0 && c1.tree === false && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(c1.conv.color), JSON.stringify(c1));
  await shot('25-conv-scroll-active.png');
  await wait(800);
  check('AC-19 当前会话停止滚动 700ms 后滑块隐藏，宽度保持 288 / 928', (await scrollState('wsConvScroll')).active === false && (await rect('.ws-tree')).w === 288 && (await rect('.ws-conv')).w === 928);

  await go('?scene=settings-archive');
  await chooseArchProject('booking');
  await page.locator('.arch-row[data-arch-id="b_arch1"]').click();
  await wait(140);
  const a0 = await scrollState('archViewerScroll');
  const modalW0 = (await rect('.arch-modal')).w;
  const listW0 = (await rect('.arch-list-scroll')).w;
  const listState0 = await scrollState('archListScroll');
  check('AC-19 归档会话查看对话框内容真实溢出（> 100px）且静止隐藏；背后归档列表（已懒加载 20 条可滚动）未被唤醒', a0 && a0.over > 100 && a0.active === false && listState0.over > 0 && listState0.active === false, JSON.stringify({ viewer: a0, list: listState0 }));
  await page.evaluate(() => { document.getElementById('archViewerScroll').scrollTop = 120; });
  await wait(120);
  const a1 = await page.evaluate(() => ({ active: document.getElementById('archViewerScroll').classList.contains('scrollbar-active'), top: document.getElementById('archViewerScroll').scrollTop, list: document.getElementById('archListScroll').classList.contains('scrollbar-active'), color: getComputedStyle(document.getElementById('archViewerScroll')).scrollbarColor }));
  check('AC-19 归档查看对话框滚动中：仅对话框内容滑块显现，背后归档列表不被唤醒', a1.active && a1.top > 0 && a1.list === false && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(a1.color), JSON.stringify(a1));
  await shot('26-archive-scroll-active.png');
  await wait(800);
  const a2 = await scrollState('archViewerScroll');
  check('AC-19 归档查看对话框停止滚动 700ms 后隐藏，对话框 760px 与背后列表宽度不变（无布局跳动）', a2.active === false && modalW0 === 760 && (await rect('.arch-modal')).w === modalW0 && (await rect('.arch-list-scroll')).w === listW0, JSON.stringify({ modalW0, listW0, now: await rect('.arch-modal') }));
  /* ========== 七、主题、视口与可访问性（AC-CR196-20～21） ========== */
  await go('?scene=workspace&theme=dark');
  const dark1 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, navBg: getComputedStyle(document.querySelector('.mnav')).backgroundColor, activeNavBg: getComputedStyle(document.querySelector('.nav-item.active')).backgroundColor, treeBg: getComputedStyle(document.querySelector('.ws-tree')).backgroundColor, sessBg: getComputedStyle(document.querySelector('.ws-sess.active')).backgroundColor, convBg: getComputedStyle(document.querySelector('.ws-conv')).backgroundColor, ink: getComputedStyle(document.querySelector('.ws-sess-title')).color }));
  check('AC-20 深色工作区：主菜单/左树/会话区使用深色表面，活动导航与选中会话深色主色高亮可读', dark1.theme === 'dark' && dark1.navBg === 'rgb(30, 33, 38)' && dark1.activeNavBg === 'rgb(30, 42, 68)' && dark1.treeBg === 'rgb(30, 33, 38)' && dark1.sessBg === 'rgb(30, 42, 68)' && dark1.convBg === 'rgb(30, 33, 38)' && dark1.ink === 'rgb(232, 234, 238)', JSON.stringify(dark1));
  await shot('27-workspace-dark.png');
  await go('?scene=workspace-narrow&theme=dark');
  await shot('28-workspace-narrow-dark.png');
  await go('?scene=settings-archive&theme=dark');
  await chooseArchProject('booking');
  const dark2 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, modalBg: getComputedStyle(document.querySelector('.set-modal')).backgroundColor, titleColor: getComputedStyle(document.querySelector('.arch-row-title')).color, metaColor: getComputedStyle(document.querySelector('.arch-row-meta')).color, searchBg: getComputedStyle(document.querySelector('.arch-search')).backgroundColor, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  check('AC-20 深色归档设置页：弹窗表面 #1e2126、归档记录标题/元信息可读、搜索框深色表面、无横向溢出', dark2.theme === 'dark' && dark2.modalBg === 'rgb(30, 33, 38)' && dark2.titleColor === 'rgb(232, 234, 238)' && dark2.metaColor === 'rgb(154, 163, 174)' && dark2.searchBg === 'rgb(35, 38, 44)' && dark2.docX === 0, JSON.stringify(dark2));
  await shot('29-settings-archive-dark.png');
  await page.locator('.arch-row[data-arch-id="b_arch1"]').click();
  await wait(130);
  const dark2b = await page.evaluate(() => ({ modalBg: getComputedStyle(document.querySelector('.arch-modal')).backgroundColor, badgeBg: getComputedStyle(document.querySelector('.arch-modal .arch-badge')).backgroundColor, msgBg: getComputedStyle(document.querySelector('.arch-modal .msg-user')).backgroundColor }));
  check('AC-20 深色归档会话查看对话框：对话框/用户气泡使用深色表面，已归档徽标深色警告底可辨', dark2b.modalBg === 'rgb(30, 33, 38)' && dark2b.msgBg === 'rgb(42, 46, 53)' && dark2b.badgeBg === 'rgb(43, 36, 22)', JSON.stringify(dark2b));

  // 主题切换按钮
  await go('?scene=workspace');
  await page.locator('#themeBtn').click();
  await wait(100);
  const th1 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, label: document.getElementById('themeBtn').getAttribute('aria-label') }));
  check('AC-20 顶栏主题按钮：浅色点击后切为深色，按钮标签变为切换到浅色主题', th1.theme === 'dark' && th1.label === '切换到浅色主题', JSON.stringify(th1));
  await page.locator('#themeBtn').click();
  await wait(100);
  check('AC-20 再次点击切回浅色', await page.evaluate(() => document.documentElement.dataset.theme === 'light'));

  // 1100×700
  await go('?scene=workspace', 1100, 700);
  const n1100 = await wsLayout();
  check('AC-20 1100×700 普通主菜单：224 + 树 288 + 会话区 588，无横向溢出', n1100.nav === 224 && n1100.tree === 288 && n1100.conv === 588 && await docX() === 0, JSON.stringify(n1100));
  await shot('30-workspace-1100-light.png');
  await page.locator('#navToggle').click();
  await wait();
  const n1100b = await wsLayout();
  check('AC-20 1100×700 折叠为极窄：主菜单 64 + 树 288 + 会话区 748，无横向溢出', n1100b.nav === 64 && n1100b.conv === 748 && await docX() === 0, JSON.stringify(n1100b));
  await page.locator('#auxToggle').click();
  await wait();
  const a1100 = await page.evaluate(() => { const a = document.querySelector('#wsAux'); return { w: Math.round(a.getBoundingClientRect().width), overlay: a.classList.contains('overlay'), conv: Math.round(document.querySelector('.ws-conv').getBoundingClientRect().width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-20 1100×700 极窄 + 辅助栏：可用宽度 388 ≥ 360 停靠显示（64+288+388+360=1100）', a1100.w === 360 && a1100.overlay === false && a1100.conv === 388 && a1100.docX === 0, JSON.stringify(a1100));
  await page.locator('#navToggle').click();
  await wait();
  const a1100b = await page.evaluate(() => { const a = document.querySelector('#wsAux'); return { w: Math.round(a.getBoundingClientRect().width), overlay: a.classList.contains('overlay'), conv: Math.round(document.querySelector('.ws-conv').getBoundingClientRect().width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-20 1100×700 普通 + 辅助栏：空间不足时辅助栏改覆盖层显示（不挤压会话区，会话区仍 588），无横向溢出', a1100b.w === 360 && a1100b.overlay === true && a1100b.conv === 588 && a1100b.docX === 0, JSON.stringify(a1100b));
  await shot('31-workspace-1100-aux-overlay-light.png');
  await page.locator('#wsAux [data-act="close-aux"]').click();
  await wait();
  check('AC-20 关闭覆盖辅助栏后恢复 224+288+588', (await wsLayout()).conv === 588 && await count('#wsAux') === 0);

  // 390×844
  await go('?scene=workspace', 390, 844);
  const m390 = await page.evaluate(() => { const r = (s) => { const el = document.querySelector(s); const b = el.getBoundingClientRect(); return { w: Math.round(b.width), display: getComputedStyle(el).display }; }; return { nav: r('.mnav'), toggleDisplay: getComputedStyle(document.getElementById('navToggle')).display, tree: r('.ws-tree'), conv: r('.ws-conv'), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, activeNav: document.querySelector('.nav-item.active')?.dataset.page }; });
  check('AC-20 390×844：主菜单固定极窄图标栏 64px（折叠按钮隐藏），左树占满剩余宽度、会话区隐藏，无横向溢出', m390.nav.w === 64 && m390.toggleDisplay === 'none' && m390.tree.display !== 'none' && m390.tree.w === 326 && m390.conv.display === 'none' && m390.docX === 0 && m390.activeNav === 'workspace', JSON.stringify(m390));
  await shot('32-workspace-390-tree.png');
  await page.locator('.ws-sess[data-session="b1"]').click();
  await wait(140);
  const m390b = await page.evaluate(() => { const r = (s) => { const el = document.querySelector(s); const b = el.getBoundingClientRect(); return { w: Math.round(b.width), display: getComputedStyle(el).display }; }; return { tree: r('.ws-tree'), conv: r('.ws-conv'), back: getComputedStyle(document.querySelector('.conv-back')).display, title: document.querySelector('.ws-conv .conv-title-row b')?.textContent, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-20 390×844 点击会话：切为会话单栏（左侧树隐藏、会话区 326px 全宽），出现返回按钮，无横向溢出', m390b.tree.display === 'none' && m390b.conv.display !== 'none' && m390b.conv.w === 326 && m390b.back !== 'none' && m390b.title === '让 STORY-0102 容量校验通过 AC-02 / AC-03' && m390b.docX === 0, JSON.stringify(m390b));
  await shot('33-workspace-390-conv.png');
  await page.locator('.conv-back').click();
  await wait(120);
  check('AC-20 390×844 返回会话列表：左侧树恢复显示，会话区隐藏', await page.evaluate(() => getComputedStyle(document.querySelector('.ws-tree')).display !== 'none' && getComputedStyle(document.querySelector('.ws-conv')).display === 'none'));
  await go('?scene=settings-archive', 390, 844);
  await chooseArchProject('booking');
  const s390 = await page.evaluate(() => { const m = document.querySelector('.set-modal').getBoundingClientRect(); const sel = document.querySelector('.arch-select')?.getBoundingClientRect(); const search = document.querySelector('.arch-search')?.getBoundingClientRect(); return { w: Math.round(m.width), h: Math.round(m.height), shellDir: getComputedStyle(document.querySelector('.set-shell')).flexDirection, toolbarWrap: getComputedStyle(document.querySelector('.arch-toolbar')).flexWrap, selectW: sel ? Math.round(sel.width) : 0, searchW: search ? Math.round(search.width) : 0, selectDisplay: getComputedStyle(document.querySelector('.arch-select')).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-20 390×844 归档设置页：弹窗收窄在视口内（≤366px），左侧分类横向、工具条换行（含项目下拉/搜索框）、归档列表单列占满，无横向溢出', s390.w <= 366 && s390.w >= 320 && s390.h <= 812 && s390.shellDir === 'column' && s390.toolbarWrap === 'wrap' && s390.selectDisplay !== 'none' && s390.selectW > 0 && s390.selectW <= 326 && s390.searchW > 0 && s390.searchW <= 326 && s390.docX === 0, JSON.stringify(s390));
  await shot('34-settings-archive-390.png');
  await page.locator('.arch-row[data-arch-id="b_arch1"]').click();
  await wait(130);
  const s390m = await page.evaluate(() => { const m = document.querySelector('.arch-modal').getBoundingClientRect(); return { w: Math.round(m.width), h: Math.round(m.height), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, title: document.querySelector('#archModalTitle')?.textContent }; });
  check('AC-20 390×844 归档会话查看对话框：宽度不超过视口（≤366px），标题正确，无横向溢出', s390m.w <= 366 && s390m.w >= 320 && s390m.title === '讨论会员积分与预约抵扣方案' && s390m.docX === 0, JSON.stringify(s390m));

  // 可访问性与键盘
  await go('?scene=workspace');
  const unnamed = await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => !((b.innerText || '').trim()) && !b.getAttribute('aria-label') && !b.title).map((b) => b.className || b.id));
  check('AC-21 全部按钮均有可读名称（文本、aria-label 或 title）', unnamed.length === 0, unnamed.join(','));
  const roles = await page.evaluate(() => ({ navToggle: { exp: document.getElementById('navToggle').getAttribute('aria-expanded'), controls: document.getElementById('navToggle').getAttribute('aria-controls') }, proj: { exp: document.querySelector('.ws-proj-toggle').getAttribute('aria-expanded'), controls: document.querySelector('.ws-proj-toggle').getAttribute('aria-controls') }, list: document.querySelector('.ws-sessions').getAttribute('role'), item: document.querySelector('.ws-sess').getAttribute('role'), aux: { exp: document.getElementById('auxToggle').getAttribute('aria-expanded'), controls: document.getElementById('auxToggle').getAttribute('aria-controls') } }));
  check('AC-21 语义属性：导航折叠 aria-expanded/aria-controls；项目 aria-expanded/aria-controls；会话区 role=list/listitem；辅助栏开关 aria-controls=wsAux', roles.navToggle.exp === 'true' && roles.navToggle.controls === 'mainNav' && roles.proj.exp === 'true' && roles.proj.controls === 'ws-sess-booking' && roles.list === 'list' && roles.item === 'listitem' && roles.aux.exp === 'false' && roles.aux.controls === 'wsAux', JSON.stringify(roles));
  await page.locator('.ws-sess[data-session="b3"]').focus();
  await page.keyboard.press('Enter');
  await wait(140);
  const kb1 = await page.evaluate(() => ({ active: document.querySelector('.ws-sess.active')?.dataset.session, title: document.querySelector('.ws-conv .conv-title-row b')?.textContent }));
  check('AC-21 键盘 Enter 在会话行打开会话：b3 成为当前会话并更新会话区标题', kb1.active === 'b3' && kb1.title === '修复候补队列并发写入重复记录', JSON.stringify(kb1));
  await page.locator('.ws-proj[data-project="ops"] [data-act="project-menu"]').click();
  await wait(80);
  await page.keyboard.press('Escape');
  await wait(80);
  check('AC-21 Escape 关闭项目菜单（role=menu 及 menuitem 已验证）', await count('.ws-menu') === 0);
  await page.locator('#addProjectBtn').click();
  await wait(80);
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await wait(80);
  const modalRole = await page.evaluate(() => ({ role: document.querySelector('.modal')?.getAttribute('role'), modal: document.querySelector('.modal')?.getAttribute('aria-modal') }));
  await page.keyboard.press('Escape');
  await wait(80);
  check('AC-21 已有项目弹窗 role=dialog aria-modal=true，Escape 关闭', modalRole.role === 'dialog' && modalRole.modal === 'true' && await count('.modal') === 0, JSON.stringify(modalRole));
  await page.locator('#openSettingsBtn').click();
  await wait(100);
  await page.keyboard.press('Escape');
  await wait(100);
  check('AC-21 Escape 关闭设置弹窗并返回工作区', await count('.settings-mask') === 0 && (await wsLayout()).page === 'workspace');
  await go('?scene=settings-archive');
  await chooseArchProject('ops');
  await page.locator('.arch-row[data-arch-id="o_arch1"]').focus();
  await page.keyboard.press('Enter');
  await wait(120);
  check('AC-21 键盘 Enter 在归档行打开只读查看对话框', (await textOf('#archModalTitle')) === '排查旧版日志轮转占满磁盘' && await count('.arch-modal') === 1);

  for (const [w, h] of [[1440, 900], [1100, 700], [390, 844]]) {
    for (const theme of ['light', 'dark']) {
      for (const mode of w <= 960 ? ['narrow'] : ['normal', 'narrow']) {
        await go(`?scene=usage&theme=${theme}&nav=${mode}`, w, h);
        const groups = await navGroups();
        check(`CR-197 AC-06 ${w}×${h} ${theme}/${mode} 分组、间距与无横溢出`, groups.gap === 16 && groups.innerGap === 2 && await count('.nav-item') === 7 && await docX() === 0);
        await page.locator('.nav-item[data-page="schedule"]').click();
        await wait();
        check(`CR-197 AC-05 ${w} ${theme}/${mode} 日程活动项与可读名称`, (await navState()).active === 'schedule' && await page.locator('.nav-item[data-page="schedule"]').getAttribute('aria-label') === '日程' && await page.locator('.nav-item[data-page="usage"]').getAttribute('title') === '用量统计');
        await shot(`197-${w}-${theme}-${mode}.png`);
      }
    }
  }
  for (const mode of ['normal', 'narrow']) {
    await go(`?scene=workspace&nav=${mode}`, 1100, 300);
    const initial = await scrollState('mainNavScroll');
    check(`CR-197 AC-06 超矮${mode}导航溢出且初始隐藏`, initial.over > 0 && !initial.active);
    await shot(`197-short-${mode}-idle.png`);
    await page.locator('#mainNavScroll').hover();
    await wait(100);
    check(`CR-197 AC-06 超矮${mode}悬停不唤醒`, !(await scrollState('mainNavScroll')).active);
    await page.mouse.wheel(0, 55);
    await wait(80);
    const active = await scrollState('mainNavScroll');
    check(`CR-197 AC-06 超矮${mode}滚动仅导航显示、宽度不变`, active.active && active.w === initial.w && !(await scrollState('wsTreeScroll')).active);
    await shot(`197-short-${mode}-active.png`);
    await page.mouse.wheel(0, 20);
    await wait(80);
    check(`CR-197 AC-06 超矮${mode}连续滚动保持显示`, (await scrollState('mainNavScroll')).active);
    await wait(780);
    check(`CR-197 AC-06 超矮${mode}停止700ms隐藏且宽度保持`, !(await scrollState('mainNavScroll')).active && (await scrollState('mainNavScroll')).w === initial.w);
    await shot(`197-short-${mode}-stopped.png`);
    await page.locator('.nav-item[data-page="database"]').focus();
    await page.keyboard.press('Enter');
    await wait();
    check(`CR-197 AC-06 超矮${mode}底部数据库菜单与设置可到达`, (await navState()).active === 'database' && await page.locator('#openSettingsBtn').isVisible() && (await rect('#openSettingsBtn')).bottom <= 300);
  }
  check('AC-20 全部场景 0 页面脚本异常', errors.length === 0, errors.join(' | '));

  const pngs = files();
  fs.writeFileSync(path.join(root, 'docs/Test/cr197-design-results.json'), JSON.stringify({
    task: 'CR-196 UI-CR196-v1.3（CR-197） 可操作设计稿验证',
    time: new Date().toISOString(),
    designVersion: 'UI-CR196-v1.3（CR-197）',
    designFiles: {
      'docs/UI/workspace-cr196/index.html': hashes['index.html'],
      'docs/UI/workspace-cr196/cr196.css': hashes['cr196.css'],
      'docs/UI/workspace-cr196/cr196.js': hashes['cr196.js'],
      'docs/UI/仿真原型UI.html': hashes['仿真原型UI.html']
    },
    browser: 'Microsoft Edge headless（Playwright）',
    viewports: ['1440×900', '1100×700', '390×844'],
    themes: ['light', 'dark'],
    checksPassed: checks.length,
    checks,
    pageErrors: errors,
    screenshots: pngs,
    scope: '仅验证 docs/UI/workspace-cr196/index.html 可操作设计稿的结构、几何、交互、深浅主题、窄屏与 UI-SCROLL-001（700ms）；数据均为合成业务情景夹具，不代表正式软件、真实项目/会话/归档数据或用户验收。'
  }, null, 2) + '\n', 'utf8');
  console.log('CR-196 设计验证 ' + checks.length + '/' + checks.length + ' 通过；截图 ' + pngs.length + ' 张');
  console.log('SHA-256:', JSON.stringify(hashes));
} finally {
  await browser.close();
}
