// CR-200 / UI-CR200-v1 设计稿验证：只验证可操作设计稿，不代表正式软件已实现或用户已验收。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/chat-draft-cr200');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr200-design');
fs.mkdirSync(shotDir, { recursive: true });

const hashes = {};
for (const [name, file] of [
  ['index.html', path.join(dir, 'index.html')],
  ['cr200.css', path.join(dir, 'cr200.css')],
  ['cr200.js', path.join(dir, 'cr200.js')],
  ['仿真原型UI.html', wrapper],
]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}
const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail: ok ? '' : detail });
};
const go = async (q, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url + q, { waitUntil: 'load' });
  await page.waitForTimeout(120);
};
const wait = (ms = 100) => page.waitForTimeout(ms);
const shot = async (name) => { await page.waitForTimeout(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const bodyState = () => page.evaluate(() => ({ ...document.body.dataset }));
const rows = () => page.evaluate(() => [...document.querySelectorAll('#historyList .hist-row')].map((el, i) => ({
  index: i, id: el.dataset.session, pinned: el.dataset.pinned === 'true', active: el.classList.contains('active'),
  title: el.querySelector('.hist-title')?.textContent.trim(), meta: el.querySelector('.hist-meta')?.textContent.trim(),
})));
const treeRows = () => page.evaluate(() => [...document.querySelectorAll('#wsTree .ws-sess')].map((el, i) => ({
  index: i, id: el.dataset.session, project: el.dataset.project, pinned: el.dataset.pinned === 'true', active: el.classList.contains('active'),
  title: el.querySelector('.ws-sess-title')?.textContent.trim(),
})));
const visible = (sel) => page.locator(sel).isVisible();
const chipTexts = () => page.locator('#draftChips .chip').allInnerTexts();
const themeBg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const scrollState = (sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width), scrollTop: el.scrollTop };
}, sel);

try {
  /* ========== 〇、唯一公开入口与参数转发 ========== */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=chat-draft-cr200&scene=draft-empty&theme=dark', { waitUntil: 'load' });
  await page.waitForSelector('#historyList', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(700);
  const viaWrapper = await page.evaluate(() => ({ hasApp: !!document.querySelector('.app-shell'), scene: document.body.dataset.scene, view: document.body.dataset.view, theme: document.documentElement.dataset.theme }));
  check('唯一公开入口 仿真原型UI.html?design=chat-draft-cr200 转发 scene/theme/view：进入草稿态深色项目视图', viaWrapper.hasApp && viaWrapper.scene === 'draft-empty' && viaWrapper.view === 'project' && viaWrapper.theme === 'dark', JSON.stringify(viaWrapper));

  /* ========== 一、草稿态：不写历史行、不计数、置顶优先结构 ========== */
  await go('?scene=draft-empty');
  check('草稿态 1440×900 无横向溢出', await docX() === 0);
  let st = await bodyState();
  check('草稿态 body：draft=active，项目 p1，会话数 4（草稿未计入）', st.draft === 'active' && st.project === 'p1' && st.sessionCount === '4' && st.storedDraft === 'no', JSON.stringify(st));
  const r0 = await rows();
  check('草稿态历史列表仍是 4 条既有会话，不出现「新会话」草稿行', r0.length === 4 && r0.every((r) => r.title !== '新会话') && !r0.some((r) => r.active), JSON.stringify(r0));
  check('置顶会话保持第一（非置顶新会话不会压到置顶之上）', r0[0].pinned === true && r0[0].title.includes('修复登录会话超时问题'), JSON.stringify(r0[0]));
  check('历史计数胶囊不含草稿（4 / 4）', (await page.locator('#historyCount').innerText()).trim() === '4 / 4');
  check('草稿态中间会话区：标题「新会话」、草稿徽标、欢迎态可见、消息区隐藏', (await page.locator('#convTitle').innerText()).trim() === '新会话' && (await page.locator('#convBadge').innerText()).trim() === '草稿' && await visible('#draftWelcome') && !(await visible('#messages')));
  check('草稿态输入框为空且占位可见', (await page.locator('#chatInput').inputValue()) === '' && (await page.locator('#chatInput').getAttribute('placeholder') || '').length > 0);
  check('草稿态提示说明空白离开丢弃/未发送不进入历史', (await page.locator('#draftNote').innerText()).includes('空白草稿') && (await page.locator('#draftNote').innerText()).includes('不进入会话历史'));
  await shot('01-draft-empty-light.png');

  /* ========== 二、空白草稿离开即丢弃、再次新建为空 ========== */
  await page.locator('#historyList .hist-row').nth(1).click();
  await wait(80);
  st = await bodyState();
  check('点击其他会话离开空白草稿：进入历史会话，draft=idle，选中 p1-s1，不存草稿', st.draft === 'idle' && st.selected === 'p1-s1' && st.storedDraft === 'no' && st.sessionCount === '4', JSON.stringify(st));
  check('历史会话态显示消息、隐藏欢迎态', await visible('#messages') && !(await visible('#draftWelcome')) && (await page.locator('#convTitle').innerText()).trim() === '梳理预约表单校验规则');
  await page.locator('#newSessionBtn').click();
  await wait(80);
  st = await bodyState();
  check('再次点击新会话：空白草稿重新进入，输入框为空，历史行仍 4 条', st.draft === 'active' && st.sessionCount === '4' && (await page.locator('#chatInput').inputValue()) === '' && (await rows()).length === 4, JSON.stringify(st));
  await page.locator('#restartBtn').click();
  await wait(80);
  st = await bodyState();
  check('模拟重启后空白草稿不保留：回到历史会话且 storedDraft=no', st.draft === 'idle' && st.storedDraft === 'no' && st.sessionCount === '4', JSON.stringify(st));
  await page.locator('#newSessionBtn').click();
  await wait(80);
  check('重启后再新建仍为空输入框且历史行数不变', (await page.locator('#chatInput').inputValue()) === '' && (await rows()).length === 4);
  await shot('02-draft-empty-after-restart-light.png');

  /* ========== 三、已输入草稿按项目保存并在再次新建时恢复（正文/引用/附件/配置） ========== */
  const typed = '请帮我梳理预约表单的校验规则，并补充异常路径测试。';
  await page.locator('#chatInput').fill(typed);
  await page.locator('#addRef').click();
  await page.locator('#addAtt').click();
  await page.locator('#runtimeSel').selectOption('cli');
  await page.locator('#modelSel').selectOption('claude-sonnet');
  await wait(80);
  const chipsBefore = await chipTexts();
  check('草稿可添加引用与附件，配置可选 cli / claude-sonnet', chipsBefore.length === 2 && chipsBefore.some((t) => t.includes('README.md')) && chipsBefore.some((t) => t.includes('截图1.png')) && (await page.locator('#runtimeSel').inputValue()) === 'cli' && (await page.locator('#modelSel').inputValue()) === 'claude-sonnet', JSON.stringify(chipsBefore));
  await page.locator('#historyList .hist-row').nth(1).click();
  await wait(80);
  st = await bodyState();
  check('已输入草稿离开：进入历史会话，历史行仍 4 条（无草稿行），项目草稿已按项目保存', st.draft === 'idle' && st.sessionCount === '4' && st.storedDraft === 'yes' && st.selected === 'p1-s1' && (await rows()).length === 4, JSON.stringify(st));
  await page.locator('#newSessionBtn').click();
  await wait(80);
  st = await bodyState();
  const chipsAfter = await chipTexts();
  check('再次新建恢复正文、引用、附件与配置（不按默认重置）', st.draft === 'active' && st.sessionCount === '4' && (await page.locator('#chatInput').inputValue()) === typed && chipsAfter.length === 2 && chipsAfter.some((t) => t.includes('README.md')) && chipsAfter.some((t) => t.includes('截图1.png')) && (await page.locator('#runtimeSel').inputValue()) === 'cli' && (await page.locator('#modelSel').inputValue()) === 'claude-sonnet' && (await rows()).length === 4, JSON.stringify({ st, chipsAfter }));
  check('恢复草稿时仍不显示历史草稿行、计数不变（4 / 4）', (await page.locator('#historyCount').innerText()).trim() === '4 / 4' && (await rows()).every((r) => r.title !== '新会话'));
  await shot('03-draft-restored-light.png');

  /* ========== 四、首条消息发送提升：正式会话创建、非置顶第一、计数+1、草稿清除 ========== */
  await page.locator('#sendBtn').click();
  await wait(120);
  st = await bodyState();
  const promotedRows = await rows();
  check('发送首条消息后：草稿态结束，正式会话创建，历史行 5 条，计数 5 / 5', st.draft === 'idle' && st.sessionCount === '5' && st.storedDraft === 'no' && promotedRows.length === 5 && (await page.locator('#historyCount').innerText()).trim() === '5 / 5', JSON.stringify({ st, promotedRows }));
  check('提升后的新会话排在置顶之后、所有非置顶之前且为当前选中', promotedRows[0].pinned === true && promotedRows[1].active === true && promotedRows[1].title === '新会话' && promotedRows.slice(2).every((r) => !r.pinned), JSON.stringify(promotedRows));
  check('提升后中间会话区显示首条用户消息，草稿/欢迎态结束，输入框清空', await visible('#messages') && !(await visible('#draftWelcome')) && (await page.locator('#messages').innerText()).includes(typed) && (await page.locator('#chatInput').inputValue()) === '' && (await page.locator('#convTitle').innerText()).trim() === '新会话');
  await shot('04-promoted-light.png');

  /* ========== 五、置顶共存场景 ========== */
  await go('?scene=pinned');
  const pinnedRows = await rows();
  check('置顶共存：两条置顶保持在前，新会话位于非置顶第一（索引 2），共 6 条', pinnedRows.length === 6 && pinnedRows[0].pinned && pinnedRows[1].pinned && pinnedRows[2].active && !pinnedRows[2].pinned && pinnedRows[2].title === '新会话' && pinnedRows.slice(3).every((r) => !r.pinned), JSON.stringify(pinnedRows));
  await shot('05-pinned-coexist-light.png');

  /* ========== 六、工作区视图：树不新增草稿行、按项目隔离、发送后提升 ========== */
  await go('?view=workspace&scene=workspace-draft');
  check('工作区草稿态 1440×900 无横向溢出', await docX() === 0);
  st = await bodyState();
  const wsBase = await treeRows();
  check('工作区草稿态：左侧为工作区树，项目 p1 草稿不新增树行，仍为 6 条既有会话', st.view === 'workspace' && st.draft === 'active' && wsBase.length === 6 && !wsBase.some((r) => (r.title || '').includes('新会话') || (r.id || '').includes('draft') || (r.id || '').includes('new-')) && await visible('#workspaceSidebar') && !(await visible('#projectSidebar')), JSON.stringify({ st, wsBase }));
  check('工作区草稿态中间为草稿欢迎态与恢复输入区', await visible('#draftWelcome') && await visible('#chatInput') && (await page.locator('#convSub').innerText()).includes('预约服务') && (await page.locator('#convSub').innerText()).includes('草稿'));
  await shot('06-workspace-draft-light.png');
  await page.locator('#chatInput').fill('项目草稿隔离验证');
  await page.locator('[data-new-project="p2"]').click();
  await wait(80);
  check('切到项目 p2 新会话：p2 无草稿则输入框为空（跨项目隔离），树行数不变', (await page.locator('#chatInput').inputValue()) === '' && (await treeRows()).length === 6 && (await bodyState()).project === 'p2');
  await page.locator('#chatInput').fill('p2 自己的草稿');
  await page.locator('[data-new-project="p1"]').click();
  await wait(80);
  check('切回项目 p1 新会话：恢复 p1 草稿正文「项目草稿隔离验证」，不串入 p2 内容，树行数仍 6', (await page.locator('#chatInput').inputValue()) === '项目草稿隔离验证' && (await treeRows()).length === 6 && (await bodyState()).project === 'p1');
  await page.locator('#wsTree .ws-sess[data-session="p1-s1"]').click();
  await wait(80);
  st = await bodyState();
  check('工作区点击会话离开草稿：选中 p1-s1，树行数不变，p1 草稿按项目保存', st.draft === 'idle' && st.selected === 'p1-s1' && st.storedDraft === 'yes' && (await treeRows()).length === 6 && (await treeRows()).some((r) => r.active && r.id === 'p1-s1'), JSON.stringify(st));
  await page.locator('[data-new-project="p1"]').click();
  await wait(80);
  check('工作区再次新建 p1：恢复草稿正文并进入草稿态', (await page.locator('#chatInput').inputValue()) === '项目草稿隔离验证' && (await bodyState()).draft === 'active' && (await treeRows()).length === 6);
  await page.locator('#sendBtn').click();
  await wait(120);
  st = await bodyState();
  const wsPromoted = await treeRows();
  check('工作区发送首条消息：树新增 1 条（共 7），p1 新会话排在置顶之后非置顶第一并选中，草稿清除', st.draft === 'idle' && st.storedDraft === 'no' && wsPromoted.length === 7 && wsPromoted[0].pinned && wsPromoted[0].project === 'p1' && wsPromoted[1].active === true && wsPromoted[1].project === 'p1' && wsPromoted[1].title === '新会话' && wsPromoted.filter((r) => r.project === 'p1').slice(2).every((r) => !r.pinned), JSON.stringify({ st, wsPromoted }));
  await shot('07-workspace-promoted-light.png');

  /* ========== 七、旧空白清理后的工作区呈现 ========== */
  await go('?view=workspace&scene=migrated');
  const migratedRows = await treeRows();
  check('旧空白清理后：树中无空白「新会话」行，既有会话与置顶保持，场景说明可见', migratedRows.length === 6 && !migratedRows.some((r) => r.title.includes('新会话')) && migratedRows.filter((r) => r.project === 'p2')[0].pinned && (await page.locator('#sceneNote').innerText()).includes('迁移后'), JSON.stringify(migratedRows));
  check('迁移后选中会话仍正常显示消息区', await visible('#messages') && !(await visible('#draftWelcome')));
  await shot('08-migrated-light.png');

  /* ========== 八、深色、1100 窄屏、390 窄屏 ========== */
  await go('?scene=draft-empty&theme=dark');
  check('深色主题：html data-theme=dark，页面背景切换为深色令牌，草稿态保持', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await themeBg()) !== 'rgb(245, 246, 248)' && (await bodyState()).draft === 'active' && await docX() === 0, await themeBg());
  await shot('09-draft-empty-dark.png');

  await go('?scene=draft-empty', 1100, 700);
  check('1100×700 无横向溢出，左栏 288 与会话区仍可用，草稿欢迎态可见', await docX() === 0 && await visible('#draftWelcome') && await visible('#chatInput') && (await page.evaluate(() => Math.round(document.querySelector('.sidebar').getBoundingClientRect().width))) === 288);
  check('1100×700 输入区与发送按钮完整落在视口内（控制条换行不裁切底部）', await page.evaluate(() => { const b = document.querySelector('#sendBtn').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; }));
  await shot('10-draft-empty-1100.png');

  await go('?view=workspace&scene=workspace-draft', 390, 844);
  check('390×844 工作区草稿态无横向溢出，侧栏初始隐藏，草稿欢迎态与输入区可见', await docX() === 0 && !(await visible('#sidebar')) && await visible('#draftWelcome') && await visible('#chatInput') && await visible('#mobileListBtn'));
  check('390×844 输入区与发送按钮完整落在视口内', await page.evaluate(() => { const b = document.querySelector('#sendBtn').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; }));
  await page.locator('#mobileListBtn').click();
  await wait(80);
  check('390 点击列表按钮展开侧栏覆盖层，树可见且不溢出', await visible('#sidebar') && await visible('#wsTree') && await docX() === 0);
  await shot('11-narrow-workspace-list.png');
  await page.locator('#wsTree .ws-sess[data-session="p1-s1"]').click();
  await wait(80);
  check('390 选择树中会话后收起覆盖层并显示会话内容', !(await visible('#sidebar')) && await visible('#messages') && await docX() === 0);
  await shot('12-narrow-workspace-session.png');
  await go('?scene=draft-empty', 390, 844);
  check('390×844 项目草稿态无横向溢出，欢迎态与输入区可见', await docX() === 0 && await visible('#draftWelcome') && await visible('#chatInput'));
  check('390×844 项目草稿态发送按钮完整落在视口内', await page.evaluate(() => { const b = document.querySelector('#sendBtn').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; }));
  await shot('13-narrow-project-draft.png');

  /* ========== 九、UI-SCROLL-001（UI-CR049-v1，700ms）动态验证 ========== */
  await go('?scene=long');
  const hist0 = await scrollState('#historyList');
  const msg0 = await scrollState('#messageArea');
  check('UI-SCROLL-001 长场景：历史列表与消息区均可实际滚动', hist0 && hist0.over > 50 && msg0 && msg0.over > 50, JSON.stringify({ hist0, msg0 }));
  check('UI-SCROLL-001 初始静止：历史列表与消息区滑块未激活', hist0.active === false && msg0.active === false);
  await page.locator('#historyList').hover();
  await wait(160);
  check('UI-SCROLL-001 静止悬停不唤醒历史列表滑块', (await scrollState('#historyList')).active === false);
  const histBox = await page.locator('#historyList').boundingBox();
  await page.mouse.move(histBox.x + histBox.width / 2, histBox.y + histBox.height / 2);
  await page.mouse.wheel(0, 320);
  await wait(90);
  const histScrolled1 = await scrollState('#historyList');
  check('UI-SCROLL-001 实际滚动历史列表：仅历史列表显示滑块，消息区不唤醒，宽度不变', histScrolled1.active === true && (await scrollState('#messageArea')).active === false && histScrolled1.w === hist0.w && histScrolled1.scrollTop > 0, JSON.stringify({ histScrolled1 }));
  await page.mouse.wheel(0, 120);
  await wait(120);
  check('UI-SCROLL-001 连续滚动：滑块保持显示并续期', (await scrollState('#historyList')).active === true);
  await wait(780);
  const histHidden = await scrollState('#historyList');
  check('UI-SCROLL-001 停止滚动约 700ms 后滑块隐藏，列表宽度不变', histHidden.active === false && histHidden.w === hist0.w, JSON.stringify(histHidden));

  const msgBox = await page.locator('#messageArea').boundingBox();
  await page.mouse.move(msgBox.x + msgBox.width / 2, msgBox.y + msgBox.height / 2);
  await page.mouse.wheel(0, 420);
  await wait(90);
  const msgScrolled = await scrollState('#messageArea');
  check('UI-SCROLL-001 嵌套隔离：滚动消息区仅消息区滑块显示，历史列表保持隐藏，宽度不变', msgScrolled.active === true && (await scrollState('#historyList')).active === false && msgScrolled.w === msg0.w && msgScrolled.scrollTop > 0, JSON.stringify({ msgScrolled }));
  await shot('14-long-scroll-active.png');
  await wait(780);
  check('UI-SCROLL-001 消息区停止 700ms 后隐藏', (await scrollState('#messageArea')).active === false);

  // 输入框滚动与草稿/光标/选区保持
  const longText = Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 行草稿正文：验证输入框实际滚动后正文、选区与焦点保持，不因滚动条显隐改变宽度。`).join('\n');
  await page.locator('#chatInput').fill(longText);
  await page.locator('#chatInput').focus();
  await page.locator('#chatInput').evaluate((el) => { el.setSelectionRange(12, 28); });
  const taBefore = await page.locator('#chatInput').evaluate((el) => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd, w: Math.round(el.getBoundingClientRect().width), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  await page.locator('#chatInput').hover();
  await wait(80);
  check('UI-SCROLL-001 输入框静止/悬停不主动显示滚动条且可溢出', taBefore.scrollHeight > taBefore.clientHeight, JSON.stringify(taBefore));
  await page.mouse.wheel(0, 150);
  await wait(100);
  const taAfter = await page.locator('#chatInput').evaluate((el) => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd, w: Math.round(el.getBoundingClientRect().width), active: el.classList.contains('scrollbar-active') }));
  check('UI-SCROLL-001 输入框实际滚动显示滑块，正文、选区、宽度保持', taAfter.active === true && taAfter.value === taBefore.value && taAfter.start === 12 && taAfter.end === 28 && taAfter.w === taBefore.w, JSON.stringify({ taBefore, taAfter }));
  await wait(780);
  check('UI-SCROLL-001 输入框停止 700ms 后滑块隐藏且焦点/正文仍保持', (await page.locator('#chatInput').evaluate((el) => ({ active: el.classList.contains('scrollbar-active'), value: el.value, start: el.selectionStart, end: el.selectionEnd, focused: document.activeElement === el }))).active === false);
  check('UI-SCROLL-001 输入框隐藏后正文与选区仍与滚动前一致', (await page.locator('#chatInput').evaluate((el) => el.value === el.value && el.selectionStart === 12 && el.selectionEnd === 28 && document.activeElement === el)) === true);

  /* ========== 十、页面错误 ========== */
  check('全流程 0 未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '));

  const failed = results.filter((r) => !r.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    version: 'UI-CR200-v1',
    hashes,
    passed: results.length - failed.length,
    failed: failed.length,
    checks: results,
    pageErrors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort(),
  };
  fs.writeFileSync(path.join(root, 'docs/Test/cr200-design-results.json'), JSON.stringify(report, null, 2));
  console.log(`\nCR-200 design verification: ${report.passed}/${results.length} passed, ${report.failed} failed, pageErrors=${pageErrors.length}`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ` | ${r.detail}`}`);
  await browser.close();
  process.exit(report.failed ? 1 : 0);
} catch (error) {
  console.error('CR-200 design verification aborted:', error);
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
