// CR-210 / UI-CR210-v1.2 设计稿验证：仅验证可操作设计稿，不代表正式软件实现或用户验收。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/chat-new-cr210');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/bug071-design');
fs.mkdirSync(shotDir, { recursive: true });

const hashes = {};
for (const [name, file] of [
  ['index.html', path.join(dir, 'index.html')],
  ['cr210.css', path.join(dir, 'cr210.css')],
  ['cr210.js', path.join(dir, 'cr210.js')],
  ['仿真原型UI.html', wrapper],
]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: ok ? '' : detail });
const go = async (q, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url + q, { waitUntil: 'load' });
  await page.waitForTimeout(120);
};
const shot = async (name) => {
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(shotDir, name) });
};
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  /* ========== 0. 唯一公开入口转发 ========== */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=chat-new-cr210&scene=workspace-code-draft&theme=dark', { waitUntil: 'load' });
  await page.waitForSelector('#wsTree', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const viaWrapper = await page.evaluate(() => ({
    hasApp: !!document.querySelector('.app-shell'),
    scene: document.body.dataset.scene,
    view: document.body.dataset.view,
    theme: document.documentElement.dataset.theme,
  }));
  check('唯一公开入口 仿真原型UI.html?design=chat-new-cr210 正常转发 scene/theme', viaWrapper.hasApp && viaWrapper.scene === 'workspace-code-draft' && viaWrapper.theme === 'dark', JSON.stringify(viaWrapper));

  /* ========== 1. 工作区编码项目新会话：临时行置顶后非置顶第一 + 顶栏工作树+项目标识 + 居中欢迎卡片 ========== */
  await go('?scene=workspace-code-draft');
  check('1440×900 浅色无横向溢出', await docX() === 0);
  const codeTree = await page.evaluate(() => {
    const items = [...document.querySelectorAll('#wsTree .ws-proj[data-project="p-code"] .ws-sess')];
    return items.map((el, i) => ({
      i,
      draft: el.dataset.wsDraft === 'true',
      id: el.dataset.session || '',
      pinned: el.dataset.pinned === 'true',
      active: el.classList.contains('active'),
      hasMore: !!el.querySelector('.ws-sess-more'),
      hasDot: !!el.querySelector('.ws-mk'),
      title: el.querySelector('.ws-sess-title')?.textContent.trim(),
    }));
  });
  check(
    '工作区编码项目新建会话：左侧树立即出现选中临时「新会话」行，位于置顶之后非置顶第一，无灰点、无更多菜单',
    codeTree.length === 5 && codeTree[0].pinned && codeTree[1].draft && codeTree[1].active && codeTree[1].title === '新会话' && !codeTree[1].hasMore && !codeTree[1].hasDot,
    JSON.stringify(codeTree),
  );
  const codeCounts = await page.evaluate(() => ({
    projCount: document.body.dataset.projectPersisted,
    totalCount: document.body.dataset.persistedTotal,
    hatWorktree: !document.getElementById('worktreeBtn').hidden,
    hatProjectText: document.getElementById('hatProjectName').textContent.trim(),
    hatProjectTitle: document.getElementById('hatProject').title,
    hatProjectTagName: document.getElementById('hatProject').tagName,
    hatBranchVisible: !document.getElementById('hatDetail').hidden,
    welcomeVisible: !document.getElementById('welcomeStage').hidden,
    cardCount: document.querySelectorAll('.welcome-card, #welcomeCards').length,
    tipsVisible: !document.getElementById('welcomeTips').hidden,
  }));
  check('临时新会话不计入正式会话数（p-code 仍为 4）', codeCounts.projCount === '4' && codeCounts.totalCount === '8', JSON.stringify(codeCounts));
  check('编码 Git 项目顶栏：本地/工作树可见 + 旁侧只读项目标识「预约服务」（非按钮）+ 完整路径 title + 分支可见', codeCounts.hatWorktree && codeCounts.hatProjectText === '预约服务' && codeCounts.hatProjectTagName === 'SPAN' && codeCounts.hatProjectTitle.includes('booking-service') && codeCounts.hatBranchVisible, JSON.stringify(codeCounts));
  check('未开始会话区：居中简洁欢迎视图可见、无快捷提示卡片、/ @ 轻提示可见', codeCounts.welcomeVisible && codeCounts.cardCount === 0 && codeCounts.tipsVisible, JSON.stringify(codeCounts));

  const composerBottomBefore = await page.evaluate(() => Math.round(document.querySelector('.chat-composer-wrap').getBoundingClientRect().bottom));
  check('输入框固定停靠会话区底部（贴近窗口底缘）', Math.abs(composerBottomBefore - 900) <= 6, `bottom=${composerBottomBefore}`);
  await shot('01-workspace-code-draft-light.png');

  /* ========== 2. 输入草稿 + 切走消失 + 再次新建恢复草稿 ========== */
  await page.locator('#chatInput').fill('请先检查当前分支最近的代码改动，梳理受影响模块与潜在风险点。');
  await page.waitForTimeout(80);
  const afterTyped = await page.evaluate(() => ({
    val: document.getElementById('chatInput').value,
    draft: document.body.dataset.draft,
    persisted: document.body.dataset.projectPersisted,
    sub: document.querySelector('#wsTree .ws-sess-draft .ws-sess-meta')?.textContent.trim(),
  }));
  check('草稿态输入内容：仍为草稿态、不增加正式会话数、临时行副行变为草稿已暂存', afterTyped.val.includes('最近的代码改动') && afterTyped.draft === 'active' && afterTyped.persisted === '4' && afterTyped.sub === '草稿已暂存 · 未发送', JSON.stringify(afterTyped));

  await page.locator('#wsTree .ws-sess[data-session="c-1"]').click();
  await page.waitForTimeout(80);
  const afterLeave = await page.evaluate(() => ({
    draftRowCount: document.querySelectorAll('#wsTree .ws-sess-draft').length,
    draft: document.body.dataset.draft,
    selected: document.body.dataset.selected,
    stored: document.body.dataset.storedDraft,
    welcomeHidden: document.getElementById('welcomeStage').hidden,
    msgsVisible: !document.getElementById('messages').hidden,
    composerBottom: Math.round(document.querySelector('.chat-composer-wrap').getBoundingClientRect().bottom),
  }));
  check('未发送切走其他会话：临时「新会话」行立即消失、进入正式消息流、原草稿按项目保存、底部输入位置稳定', afterLeave.draftRowCount === 0 && afterLeave.draft === 'idle' && afterLeave.selected === 'c-1' && afterLeave.stored === 'yes' && afterLeave.welcomeHidden && afterLeave.msgsVisible && Math.abs(afterLeave.composerBottom - composerBottomBefore) <= 2, JSON.stringify(afterLeave));

  await page.locator('#wsTree .ws-mini[data-act="new"][data-project="p-code"]').click();
  await page.waitForTimeout(80);
  const afterReturn = await page.evaluate(() => ({
    draftRowCount: document.querySelectorAll('#wsTree .ws-sess-draft').length,
    val: document.getElementById('chatInput').value,
    restoredVisible: !document.getElementById('welcomeRestoredPill').hidden,
  }));
  check('再次点击同项目 + 新建：临时行重新出现、草稿正文自动恢复、欢迎区显示轻恢复标记', afterReturn.draftRowCount === 1 && afterReturn.val.includes('最近的代码改动') && afterReturn.restoredVisible, JSON.stringify(afterReturn));

  await page.locator('#wsTree .ws-mini[data-act="new"][data-project="p-code"]').click();
  await page.waitForTimeout(60);
  const afterDupClick = await page.evaluate(() => document.querySelectorAll('#wsTree .ws-sess-draft').length);
  check('重复点击同项目 + 不会产生第二条临时行', afterDupClick === 1, `count=${afterDupClick}`);

  /* ========== 3. 空白草稿离开丢弃 ========== */
  await page.locator('#chatInput').fill('');
  await page.locator('#wsTree .ws-sess[data-session="c-1"]').click();
  await page.waitForTimeout(60);
  const afterEmptyLeave = await page.evaluate(() => ({
    draftRowCount: document.querySelectorAll('#wsTree .ws-sess-draft').length,
    stored: document.body.dataset.storedDraft,
  }));
  check('空白草稿离开：临时行消失且不保存草稿', afterEmptyLeave.draftRowCount === 0 && afterEmptyLeave.stored === 'no', JSON.stringify(afterEmptyLeave));

  /* ========== 4. 默认项目 / 办公项目 / 非 Git 编码 / 超长项目名 ========== */
  await go('?scene=workspace-default-draft');
  const defState = await page.evaluate(() => ({
    draftInDefault: document.querySelectorAll('#wsTree .ws-proj[data-project="default"] .ws-sess-draft').length,
    worktreeHidden: document.getElementById('worktreeBtn').hidden,
    detailHidden: document.getElementById('hatDetail').hidden,
    hatName: document.getElementById('hatProjectName').textContent.trim(),
    hatTagVisible: !document.getElementById('hatProjectTag').hidden,
    hatTitle: document.getElementById('hatProject').title,
    ctx: document.getElementById('welcomeContext').textContent.trim(),
  }));
  check('默认项目新会话：默认项目组出现临时行；顶栏隐藏本地/工作树与分支，显示只读「默认项目 + 默认标」及 data/default-project', defState.draftInDefault === 1 && defState.worktreeHidden && defState.detailHidden && defState.hatName === '默认项目' && defState.hatTagVisible && defState.hatTitle.includes('data/default-project') && defState.ctx.includes('默认项目'), JSON.stringify(defState));
  await shot('02-workspace-default-draft-light.png');

  await go('?scene=workspace-office-draft');
  const workState = await page.evaluate(() => ({
    draftInWork: document.querySelectorAll('#wsTree .ws-proj[data-project="p-work"] .ws-sess-draft').length,
    worktreeHidden: document.getElementById('worktreeBtn').hidden,
    hatName: document.getElementById('hatProjectName').textContent.trim(),
    hatKind: document.getElementById('hatProject').dataset.kind,
    ctx: document.getElementById('welcomeContext').textContent.trim(),
    cardCount: document.querySelectorAll('.welcome-card, #welcomeCards').length,
  }));
  check('办公项目新会话：办公项目组出现临时行（置顶后）；顶栏仅显示办公项目只读标识；欢迎区显示办公上下文且无快捷提示卡片', workState.draftInWork === 1 && workState.worktreeHidden && workState.hatName === '品牌发布方案' && workState.hatKind === 'work' && workState.ctx.includes('办公项目') && workState.cardCount === 0, JSON.stringify(workState));
  await shot('03-workspace-office-draft-light.png');

  await go('?scene=workspace-nongit-draft');
  const nongitState = await page.evaluate(() => ({
    draftInNonGit: document.querySelectorAll('#wsTree .ws-proj[data-project="p-nongit"] .ws-sess-draft').length,
    emptyTextCount: document.querySelectorAll('#wsTree .ws-proj[data-project="p-nongit"] .ws-proj-empty').length,
    worktreeHidden: document.getElementById('worktreeBtn').hidden,
    hatName: document.getElementById('hatProjectName').textContent.trim(),
  }));
  check('无历史会话的非 Git 编码项目：临时行替代「暂无会话」空提示，顶栏显示编码项目只读标识且不显示工作树/分支', nongitState.draftInNonGit === 1 && nongitState.emptyTextCount === 0 && nongitState.worktreeHidden && nongitState.hatName === '脚本工具集', JSON.stringify(nongitState));

  await go('?scene=workspace-longname-draft');
  const longState = await page.evaluate(() => {
    const hat = document.getElementById('composerHat').getBoundingClientRect();
    const proj = document.getElementById('hatProject').getBoundingClientRect();
    const branch = document.getElementById('hatBranch').getBoundingClientRect();
    const nameEl = document.getElementById('hatProjectName');
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      truncated: nameEl.scrollWidth > nameEl.clientWidth,
      noOverlap: proj.right <= branch.left - 2,
      withinHat: proj.right <= hat.right && branch.right <= hat.right + 1,
    };
  });
  check('超长项目名：自动展开折叠项目、项目标识单行省略截断且不与右侧分支重叠、零横向溢出', longState.overflow === 0 && longState.truncated && longState.noOverlap && longState.withinHat, JSON.stringify(longState));
  await shot('04-workspace-longname-light.png');

  /* ========== 5. 项目 AI 工作台视图：临时新会话行 + 搜索时隐藏 + 首发转正式 ========== */
  await go('?scene=project-draft');
  const projView = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#historyList .hist-row')].map((el, i) => ({
      i,
      draft: el.dataset.historyDraft === 'true',
      pinned: el.dataset.pinned === 'true',
      active: el.classList.contains('active'),
      hasMore: !!el.querySelector('.hist-more'),
      title: el.querySelector('.hist-title')?.textContent.trim(),
    }));
    return {
      rows,
      count: document.getElementById('historyCount').textContent.trim(),
      hatName: document.getElementById('hatProjectName').textContent.trim(),
    };
  });
  check('项目 AI 工作台新会话：左栏历史置顶后非置顶第一立即出现选中临时行、计数仍 4 / 4、无更多菜单、顶栏带项目标识', projView.rows.length === 5 && projView.rows[0].pinned && projView.rows[1].draft && projView.rows[1].active && !projView.rows[1].hasMore && projView.count === '4 / 4' && projView.hatName === '预约服务', JSON.stringify(projView));
  await shot('05-project-workbench-draft-light.png');

  await page.locator('#histSearchInput').fill('库存');
  await page.waitForTimeout(60);
  const searchDraftCount = await page.evaluate(() => document.querySelectorAll('#historyList .hist-row-draft').length);
  await page.locator('#histSearchClear').click();
  await page.waitForTimeout(60);
  const afterClearDraftCount = await page.evaluate(() => document.querySelectorAll('#historyList .hist-row-draft').length);
  check('历史搜索有关键字时不插入临时行，清空搜索后恢复临时行', searchDraftCount === 0 && afterClearDraftCount === 1, `search=${searchDraftCount}, cleared=${afterClearDraftCount}`);

  /* ========== 6. 首条消息发送原地转正式会话 ========== */
  await page.locator('#chatInput').fill('帮我排查登录刷新令牌的时钟偏差问题。');
  await page.locator('#addRefBtn').click();
  const firstFrame = await page.evaluate(() => {
    document.getElementById('sendBtn').click();
    return new Promise((resolve) => requestAnimationFrame(() => resolve({
      visible: !document.getElementById('messages').hidden && document.getElementById('welcomeStage').hidden,
      text: document.querySelector('#messages .user')?.textContent,
      assistant: document.querySelectorAll('#messages .assistant').length,
      clock: document.getElementById('firstClock')?.textContent,
      count: document.getElementById('historyCount').textContent,
      input: document.getElementById('chatInput').value,
    })));
  });
  check('首帧已展示用户原文与引用、清输入、启动唯一计时，不提前计数或展示答复', firstFrame.visible && firstFrame.text?.includes('时钟偏差问题。') && firstFrame.text?.includes('@ README.md') && firstFrame.assistant === 0 && firstFrame.clock === '0 秒' && firstFrame.count === '4 / 4' && firstFrame.input === '', JSON.stringify(firstFrame));
  await shot('11-first-frame-light.png');
  await page.waitForFunction(() => document.querySelector('#messages .first-status [role=status]')?.textContent === '等待模型响应');
  const waiting = await page.evaluate(() => ({ clock: document.querySelector('#firstClock')?.textContent, count: document.querySelector('#historyCount').textContent, rows: document.querySelectorAll('#messages .user').length, replies: document.querySelectorAll('#messages .assistant').length }));
  check('写入后原位转正式；等待连接时秒数继续、用户气泡只有一个、无提前回复', Number.parseInt(waiting.clock) >= 2 && waiting.count === '5 / 5' && waiting.rows === 1 && waiting.replies === 0, JSON.stringify(waiting));
  await shot('12-model-wait-light.png');
  const firstId = await page.locator('body').getAttribute('data-selected');
  await page.locator('.hist-row[data-session="c-1"]').click();
  check('切至旧会话不显示首发临时气泡或计时', await page.locator('#firstClock').count() === 0 && !(await page.locator('#messages').textContent()).includes('时钟偏差问题。'));
  await page.locator(`.hist-row[data-session="${firstId}"]`).click();
  check('返回同会话接回同一计时', Number.parseInt(await page.locator('#firstClock').textContent()) >= Number.parseInt(waiting.clock));
  await page.waitForSelector('#messages .assistant');
  check('约第 6 秒收到第一段，计时仍连续', Number.parseInt(await page.locator('#firstClock').textContent()) >= 6);
  await page.waitForSelector('#firstClock', { state: 'detached' });
  check('自然结束固定耗时，不残留运行状态', /^已工作 [89] 秒/.test(await page.locator('#messages .first-status').textContent()));
  const promoted = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#historyList .hist-row')].map((el, i) => ({
      i,
      draft: el.dataset.historyDraft === 'true',
      pinned: el.dataset.pinned === 'true',
      active: el.classList.contains('active'),
      hasMore: !!el.querySelector('.hist-more'),
      title: el.querySelector('.hist-title')?.textContent.trim(),
    }));
    return {
      rows,
      count: document.getElementById('historyCount').textContent.trim(),
      draft: document.body.dataset.draft,
      welcomeHidden: document.getElementById('welcomeStage').hidden,
      msgCount: document.querySelectorAll('#messages .msg').length,
      hatName: document.getElementById('hatProjectName').textContent.trim(),
    };
  });
  check('发送首条消息：临时行原地转为正式会话（置顶后非置顶第一）、计数 5 / 5、开放更多菜单、欢迎区切消息流、项目标识保留', promoted.rows.length === 5 && !promoted.rows[1].draft && promoted.rows[1].active && promoted.rows[1].hasMore && promoted.count === '5 / 5' && promoted.draft === 'idle' && promoted.welcomeHidden && promoted.msgCount === 2 && promoted.hatName === '预约服务', JSON.stringify(promoted));
  await shot('06-promoted-session-light.png');

  await go('?scene=workspace-default-draft&theme=dark', 390, 844);
  await page.locator('#firstScenario').selectOption('rejected');
  await page.locator('#chatInput').fill('保存这段原文');
  await page.locator('#chatInput').press('Enter');
  await page.locator('#chatInput').press('Enter');
  check('窄屏深色连续 Enter 不提交第二轮', await page.locator('#messages .user').count() === 1 && await page.locator('#firstClock').isVisible());
  await shot('13-first-frame-dark-390.png');
  await page.locator('#chatInput').fill('继续编辑另一段文字');
  await page.waitForSelector('#firstDraftFeedback');
  check('确认未写入：回到草稿、保留新输入与首发原稿、正式计数不变', (await page.locator('#firstDraftStatus').textContent()).includes('消息未写入') && await page.locator('#chatInput').inputValue() === '继续编辑另一段文字' && await page.locator('#restoreFirst').isDisabled() && await page.locator('body').getAttribute('data-project-persisted') === '1');
  await shot('14-rejected-dark-390.png');
  await page.locator('#chatInput').fill('');
  await page.locator('#restoreFirst').click();
  check('用户可取回首发原稿', await page.locator('#chatInput').inputValue() === '保存这段原文');

  await go('?scene=workspace-office-draft');
  await page.locator('#chatInput').fill('还没写入时停止');
  await page.locator('#sendBtn').click();
  await page.locator('#sendBtn[aria-label="停止本轮"]').click();
  check('写入前确认停止，撤回临时消息并复原文', await page.locator('#chatInput').inputValue() === '还没写入时停止' && (await page.locator('#firstDraftStatus').textContent()).includes('消息未发送'));
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => document.querySelector('#messages .first-status [role=status]')?.textContent === '等待模型响应');
  await page.locator('#sendBtn[aria-label="停止本轮"]').click();
  await shot('15-stopped-light.png');
  await page.waitForTimeout(4200);
  check('已写入后停止，保留用户记录；超过模拟首段时间也不再回复或恢复计时', await page.locator('#messages .user').count() === 1 && await page.locator('#messages .assistant,#firstClock').count() === 0 && (await page.locator('#messages .first-status').textContent()).includes('已停止，消息已保留'));

  await go('?scene=project-draft&theme=dark', 1100, 700);
  await page.locator('#firstScenario').selectOption('failed');
  await page.locator('#chatInput').fill('验证已写入后连接失败');
  await page.locator('#sendBtn').click();
  await page.waitForSelector('#firstClock', { state: 'detached' });
  check('模型连接失败保留正式记录和消息，停止工作计时，不显示合成回复', await page.locator('#messages .user').count() === 1 && await page.locator('#messages .assistant').count() === 0 && (await page.locator('#messages .first-status').textContent()).includes('连接模型失败，消息已保留'));
  await shot('16-model-error-dark.png');

  /* ========== 7. 草稿恢复 + 深色主题 + 1100×700 + 390×844 ========== */
  await go('?scene=restored-draft&theme=dark');
  const darkRestored = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    restoredVisible: !document.getElementById('welcomeRestoredPill').hidden,
    chips: document.querySelectorAll('#draftChips .chip').length,
    val: document.getElementById('chatInput').value,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check('深色主题 + 草稿恢复场景：背景切换深色、已恢复标记/引用/正文完整、零横向溢出', darkRestored.theme === 'dark' && darkRestored.bg !== 'rgb(245, 246, 248)' && darkRestored.restoredVisible && darkRestored.chips === 1 && darkRestored.val.includes('预约表单') && darkRestored.overflow === 0, JSON.stringify(darkRestored));
  await shot('07-restored-draft-dark.png');

  await go('?scene=workspace-code-draft', 1100, 700);
  const mid = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    sendBottom: Math.round(document.getElementById('sendBtn').getBoundingClientRect().bottom),
  }));
  check('1100×700 中等视口：零横向溢出、发送按钮完整落在视口内', mid.overflow === 0 && mid.sendBottom <= 700, JSON.stringify(mid));
  await shot('08-workspace-1100.png');

  await go('?scene=workspace-code-draft', 390, 844);
  const mobile = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    sendBottom: Math.round(document.getElementById('sendBtn').getBoundingClientRect().bottom),
    hatName: document.getElementById('hatProjectName').textContent.trim(),
    cardCount: document.querySelectorAll('.welcome-card, #welcomeCards').length,
  }));
  check('390×844 窄屏：零横向溢出、欢迎区无快捷卡片、项目标识与发送按钮可见', mobile.overflow === 0 && mobile.sendBottom <= 844 && mobile.hatName === '预约服务' && mobile.cardCount === 0, JSON.stringify(mobile));
  await shot('09-mobile-390-welcome.png');

  /* ========== 8. UI-SCROLL-001 动态验证（700ms、悬停不唤醒、嵌套隔离、输入框保持） ========== */
  await go('?scene=long-scroll', 1440, 900);
  const initScroll = await page.evaluate(() => ({
    histOver: document.getElementById('historyList').scrollHeight - document.getElementById('historyList').clientHeight,
    msgOver: document.getElementById('messageArea').scrollHeight - document.getElementById('messageArea').clientHeight,
    histActive: document.getElementById('historyList').classList.contains('scrollbar-active'),
    msgActive: document.getElementById('messageArea').classList.contains('scrollbar-active'),
    histWidth: Math.round(document.getElementById('historyList').getBoundingClientRect().width),
  }));
  check('UI-SCROLL-001 初始静止：长历史与长消息均溢出且滑块默认隐藏', initScroll.histOver > 100 && initScroll.msgOver > 100 && !initScroll.histActive && !initScroll.msgActive, JSON.stringify(initScroll));

  const histBox = await page.locator('#historyList').boundingBox();
  await page.mouse.move(histBox.x + histBox.width / 2, histBox.y + histBox.height / 2);
  await page.waitForTimeout(150);
  const hoverOnly = await page.evaluate(() => document.getElementById('historyList').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001 静止悬停不唤醒滑块', !hoverOnly);

  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(80);
  const duringHistScroll = await page.evaluate(() => ({
    histActive: document.getElementById('historyList').classList.contains('scrollbar-active'),
    msgActive: document.getElementById('messageArea').classList.contains('scrollbar-active'),
    histWidth: Math.round(document.getElementById('historyList').getBoundingClientRect().width),
    scrollTop: document.getElementById('historyList').scrollTop,
  }));
  check('UI-SCROLL-001 真实滚动仅目标历史列表显现、邻区消息区不唤醒且宽度不变', duringHistScroll.histActive && !duringHistScroll.msgActive && duringHistScroll.scrollTop > 0 && duringHistScroll.histWidth === initScroll.histWidth, JSON.stringify(duringHistScroll));
  await shot('10-scroll-active-light.png');

  await page.waitForTimeout(450);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(450);
  const stillActive = await page.evaluate(() => document.getElementById('historyList').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001 连续滚动续期保持显示', stillActive);

  await page.waitForTimeout(820);
  const afterStop = await page.evaluate(() => document.getElementById('historyList').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001 停止滚动 700ms 后自动隐藏', !afterStop);

  const longDraft = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 行长草稿测试文本：验证多行输入框滚动时正文与选区保持不变。`).join('\n');
  await page.locator('#chatInput').fill(longDraft);
  await page.locator('#chatInput').focus();
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.setSelectionRange(6, 14);
  });
  const taBox = await page.locator('#chatInput').boundingBox();
  await page.mouse.move(taBox.x + 60, taBox.y + 30);
  await page.mouse.wheel(0, 140);
  await page.waitForTimeout(80);
  const taScroll = await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    return {
      active: ta.classList.contains('scrollbar-active'),
      len: ta.value.length,
      selStart: ta.selectionStart,
      selEnd: ta.selectionEnd,
      focused: document.activeElement === ta,
    };
  });
  await page.waitForTimeout(820);
  const taAfterStop = await page.evaluate(() => document.getElementById('chatInput').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001 多行输入框实滚显示、停止隐藏且保留草稿/选区/焦点', taScroll.active && !taAfterStop && taScroll.len === longDraft.length && taScroll.selStart === 6 && taScroll.selEnd === 14 && taScroll.focused, JSON.stringify({ taScroll, taAfterStop }));

  check('全程 0 页面异常与 0 控制台错误', pageErrors.length === 0, JSON.stringify(pageErrors));
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
const out = {
  designVersion: 'UI-CR210-v1.2',
  executedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  pageErrors,
  hashes,
  results,
};
fs.writeFileSync(path.join(root, 'docs/Test/bug071-design-results.json'), JSON.stringify(out, null, 2));
console.log(`CR-210 design checks: ${passed}/${results.length} passed, ${failed} failed, ${pageErrors.length} pageErrors`);
for (const r of results.filter((x) => !x.ok)) console.log('FAIL:', r.name, r.detail);
if (failed > 0) process.exit(1);
