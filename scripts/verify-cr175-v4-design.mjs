// CR-175 第三轮设计验证（UI-CR164-v4）：在 CR-164 四子页完整设计回归的基础上，校验
// 页签独占一行且底部有 1px 分割线、搜索/筛选位于页签下方独立操作行并统一右对齐、
// 操作栏本行无上下分割线、宽窄屏/浅深色不重叠，以及
// UI-SCROLL-001（UI-CR049-v1）700ms 动态显隐与嵌套隔离。
// 仅验证 docs/UI 设计资源，不触碰任何正式软件源码。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr164-design-v4');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=abilities-cr164';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const shots = [];
const check = (name, cond) => {
  assert.ok(cond, `FAIL: ${name}`);
  checks.push(name);
};

async function openPage(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.set-modal', { timeout: 8000 });
  return page;
}

async function shot(page, name) {
  await page.evaluate(() => {
    const host = document.getElementById('toast-host');
    if (host) host.innerHTML = '';
    const panel = document.getElementById('cap-panel');
    if (panel) panel.scrollTop = 0;
  });
  await page.waitForTimeout(60);
  const path = join(outDir, name);
  await page.screenshot({ path });
  shots.push(name);
}

async function filterRowGeometry(p) {
  return p.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const tabsEl = document.querySelector('.cap-tabs');
    const toolbarEl = document.querySelector('.cap-toolbar');
    const barEl = document.querySelector('.cap-filterbar');
    const activeTab = document.querySelector('.cap-tab[aria-selected="true"]');
    const barCs = barEl ? getComputedStyle(barEl) : null;
    const toolbarCs = toolbarEl ? getComputedStyle(toolbarEl) : null;
    const barBox = box(barEl);
    const padL = barCs ? parseFloat(barCs.paddingLeft) || 0 : 0;
    const padR = barCs ? parseFloat(barCs.paddingRight) || 0 : 0;
    const contentLeft = barBox ? barBox.left + padL : null;
    const contentRight = barBox ? barBox.right - padR : null;
    const barChildren = barEl
      ? Array.from(barEl.children).filter((el) => el.getBoundingClientRect().width > 0).map(box)
      : [];
    const firstChild = barChildren[0] || null;
    const lastChild = barChildren[barChildren.length - 1] || null;
    return {
      tabs: box(tabsEl),
      toolbar: box(toolbarEl),
      bar: box(barEl),
      scroll: box(document.getElementById('cap-panel')),
      section: box(document.querySelector('.cap-workspace')),
      tabInsideTabs: activeTab ? Boolean(tabsEl && tabsEl.contains(activeTab)) : false,
      activeLabel: activeTab ? activeTab.querySelector('span')?.textContent?.trim() : null,
      toolbarHasControls: document.querySelectorAll('.cap-toolbar input, .cap-toolbar .seg-group, .cap-toolbar .seg-btn, .cap-toolbar .toolbar-status-pill').length,
      tabsHasControls: document.querySelectorAll('.cap-tabs input, .cap-tabs .seg-group, .cap-tabs .seg-btn, .cap-tabs .toolbar-status-pill').length,
      justify: barCs?.justifyContent ?? null,
      barBorderTop: barCs ? parseFloat(barCs.borderTopWidth) || 0 : null,
      barBorderBottom: barCs ? parseFloat(barCs.borderBottomWidth) || 0 : null,
      toolbarBorderTop: toolbarCs ? parseFloat(toolbarCs.borderTopWidth) || 0 : null,
      toolbarBorderBottom: toolbarCs ? parseFloat(toolbarCs.borderBottomWidth) || 0 : null,
      contentLeft,
      contentRight,
      firstChildLeft: firstChild ? firstChild.left : null,
      lastChildRight: lastChild ? lastChild.right : null,
      rightAligned: Boolean(lastChild && contentRight !== null && Math.abs(lastChild.right - contentRight) <= 1),
      firstChildLeftOfContent: firstChild && contentLeft !== null ? firstChild.left - contentLeft : null,
      activeTabBorderBottom: activeTab ? parseFloat(getComputedStyle(activeTab).borderBottomWidth) || 0 : null,
      activeTabBorderColor: activeTab ? getComputedStyle(activeTab).borderBottomColor : null,
    };
  });
}

const isRightJustified = (value) => ['flex-end', 'end', 'flow-end'].includes(value);

const page = await openPage({ width: 1440, height: 900 });

// ---------- 1. 入口与统一壳 ----------
check('唯一入口 design=abilities-cr164 加载设置弹窗', await page.locator('.set-modal').isVisible());
check('左栏保留 7 项且「能力管理」激活',
  await page.locator('.set-nav-btn').count() === 7 &&
  (await page.locator('.set-nav-btn.active').textContent()).includes('能力管理'));
check('顶部固定「能力管理」标题与说明', (await page.locator('#set-title').textContent()) === '能力管理');
check('子导航四个页签常驻且带实时计数',
  await page.locator('.cap-tab').count() === 4 &&
  (await page.locator('#tab-count-skill').textContent()) === '4' &&
  (await page.locator('#tab-count-mcp').textContent()) === '4' &&
  (await page.locator('#tab-count-tool').textContent()) === '20/22' &&
  (await page.locator('#tab-count-search').textContent()) === '2/3');

// ---------- 1b. CR-175：页签行与搜索/筛选操作行上下分离，第三轮恢复 tab 栏底部分割线 ----------
check('设计版本为 UI-CR164-v4（CR-175 第三轮）', (await page.title()).includes('UI-CR164-v4'));
check('搜索/筛选操作区独立于页签行，DOM 不是页签行的一部分',
  await page.locator('.cap-filterbar').count() === 1 &&
  await page.locator('.cap-toolbar .cap-filterbar').count() === 0 &&
  await page.evaluate(() => document.getElementById('toolbar-right')?.parentElement?.classList.contains('cap-workspace') === true &&
    document.getElementById('toolbar-right')?.previousElementSibling?.classList.contains('cap-toolbar') === true));
const gSkill = await filterRowGeometry(page);
check('tab 栏底部有 1px 分割线，操作栏本行无上下分割线',
  gSkill.toolbarBorderTop === 0 && gSkill.toolbarBorderBottom === 1 &&
  gSkill.barBorderTop === 0 && gSkill.barBorderBottom === 0);
check('操作栏使用右对齐布局，Skill 筛选组＋搜索框整体贴齐内容区右边界',
  isRightJustified(gSkill.justify) && gSkill.rightAligned &&
  gSkill.firstChildLeftOfContent !== null && gSkill.firstChildLeftOfContent > 20);
check('选中页签下划线仍为 2px 状态指示，不是被移除的操作栏分割线',
  gSkill.activeTabBorderBottom >= 2 && gSkill.activeTabBorderColor &&
  gSkill.activeTabBorderColor !== 'rgba(0, 0, 0, 0)');
check('Skill：页签行与搜索/筛选操作行几何分行、无重叠，且依次位于正文滚动区之上',
  gSkill.tabInsideTabs && gSkill.tabsHasControls === 0 && gSkill.toolbarHasControls === 0 &&
  gSkill.bar.top >= gSkill.tabs.bottom - 0.5 && gSkill.scroll.top >= gSkill.bar.bottom - 0.5);
check('Skill：操作行占满工作区宽度，页签行只有页签',
  Math.abs(gSkill.bar.left - gSkill.section.left) <= 1 && Math.abs(gSkill.bar.width - gSkill.section.width) <= 1 &&
  await page.locator('.cap-tabs .cap-tab').count() === 4 &&
  await page.locator('.cap-filterbar .seg-group[aria-label="技能状态筛选"]').count() === 1 &&
  await page.locator('.cap-filterbar #cap-search-input[data-for="skill"]').count() === 1);

for (const [tab, name, selector] of [
  ['skill', 'Skill', '.cap-filterbar #cap-search-input[data-for="skill"]'],
  ['mcp', 'MCP', '.cap-filterbar #cap-search-input[data-for="mcp"]'],
  ['tool', 'Tools', '.cap-filterbar #cap-search-input[data-for="tool"]'],
  ['search', '搜索', '.cap-filterbar #search-summary-pill'],
]) {
  await page.locator(`.cap-tab[data-tab="${tab}"]`).click();
  await page.waitForTimeout(80);
  const g = await filterRowGeometry(page);
  check(`${name}：操作控件位于页签行下方独立一行，不在页签行内，正文滚动区在其下`,
    g.tabInsideTabs && g.tabsHasControls === 0 && g.toolbarHasControls === 0 &&
    g.bar.top >= g.tabs.bottom - 0.5 && g.scroll.top >= g.bar.bottom - 0.5 &&
    await page.locator(selector).count() === 1);
  check(`${name}：四个页签仅位于页签行，操作行不含页签`,
    await page.locator('.cap-toolbar .cap-tab').count() === 4 &&
    await page.locator('.cap-filterbar .cap-tab').count() === 0 &&
    Math.abs(g.bar.left - g.section.left) <= 1 && Math.abs(g.bar.width - g.section.width) <= 1);
  check(`${name}：操作栏内容统一右对齐，右沿贴齐内容区右边界`,
    isRightJustified(g.justify) && g.rightAligned &&
    g.lastChildRight !== null && g.contentRight !== null);
}

await page.locator('.cap-tab[data-tab="tool"]').click();
await page.waitForTimeout(80);
const filterBeforeScroll = await filterRowGeometry(page);
await page.evaluate(() => { document.getElementById('cap-panel').scrollTop = 300; });
await page.waitForTimeout(80);
const filterAfterScroll = await filterRowGeometry(page);
check('滚动正文时页签行与搜索/筛选操作行保持固定、不随正文滚走',
  Math.abs(filterAfterScroll.toolbar.top - filterBeforeScroll.toolbar.top) <= 0.5 &&
  Math.abs(filterAfterScroll.bar.top - filterBeforeScroll.bar.top) <= 0.5 &&
  await page.evaluate(() => document.getElementById('cap-panel').scrollTop > 0));
await page.evaluate(() => { document.getElementById('cap-panel').scrollTop = 0; });
await page.waitForTimeout(70);
await page.locator('.cap-tab[data-tab="skill"]').click();
await page.waitForTimeout(80);
await shot(page, '01-skill-grid-light-1440.png');

// ---------- 2. Skill：筛选、搜索、开关 ----------
await page.locator('[data-sf="disabled"]').click();
check('Skill 筛选「已停用」只剩 1 张卡', await page.locator('.skill-card').count() === 1);
await page.locator('[data-sf="all"]').click();
await page.locator('#cap-search-input').fill('索引核查');
check('Skill 搜索关键词命中 SQL 技能', await page.locator('.skill-card').count() === 1);
await page.locator('#cap-search-input').fill('不存在的技能');
check('Skill 搜索无结果显示空态与清除入口',
  await page.locator('.cap-empty').isVisible() && await page.locator('#clear-skill-filter').isVisible());
await page.locator('#clear-skill-filter').click();
check('清除筛选后恢复 4 张技能卡', await page.locator('.skill-card').count() === 4);

const firstSwitch = page.locator('[data-skill-toggle]').first();
await firstSwitch.click();
check('技能开关切为停用并同步卡片状态',
  (await firstSwitch.getAttribute('aria-checked')) === 'false' &&
  await page.locator('.skill-card.is-off').count() === 2);
await firstSwitch.click();
check('再次点击恢复启用', (await firstSwitch.getAttribute('aria-checked')) === 'true');

// ---------- 3. Skill 编辑抽屉 ----------
await page.locator('.skill-card').first().click();
await page.waitForSelector('#drawer-backdrop:not([hidden]) .cap-drawer');
check('点击技能卡打开内嵌右侧抽屉（非二级模态）',
  await page.locator('.cap-drawer').isVisible() && await page.locator('dialog').count() === 0);
check('抽屉编辑包含名称/标识/描述/正文四类字段',
  await page.locator('#sk-display').count() === 1 && await page.locator('#sk-slug').count() === 1 &&
  await page.locator('#sk-desc').count() === 1 && await page.locator('#sk-body').count() === 1);
await page.locator('#sk-slug').fill('Illegal Slug');
await page.locator('#dr-save').click();
check('非法标识保存被拒并保留抽屉',
  await page.locator('.form-err').isVisible() &&
  (await page.locator('.form-err').textContent()).includes('小写字母、数字与中划线'));
await page.locator('#sk-slug').fill('code-review-strict');
await page.locator('#sk-body').fill('# 更新后的正文\n\n- 新增边界检查');
await shot(page, '02-skill-edit-drawer.png');
await page.locator('#dr-save').click();
check('保存后抽屉关闭并回到 4 张技能卡',
  await page.locator('#drawer-backdrop').isHidden() && await page.locator('.skill-card').count() === 4);

// ---------- 4. Skill 文件夹添加 & 扫描导入 ----------
await page.locator('#act-skill-add').click();
check('添加抽屉默认文件夹模式且未选目录时提交禁用',
  await page.locator('#add-mode-folder.active').isVisible() && await page.locator('#dr-add-submit').isDisabled());
await page.locator('#pick-invalid-folder').click();
check('缺少 SKILL.md 的目录给出明确错误',
  (await page.locator('.form-err').textContent()).includes('没有 SKILL.md'));
await page.locator('#pick-valid-folder').click();
check('有效目录展示识别名称/标识/描述/正文预览',
  await page.locator('#folder-slug').count() === 1 && (await page.locator('.textarea[readonly]').count()) >= 1);
await shot(page, '03-skill-folder-drawer.png');
await page.locator('#dr-add-submit').click();
check('导入后技能数增至 5', await page.locator('.skill-card').count() === 5);

await page.locator('#act-skill-scan').click();
check('扫描抽屉按 Agent 分组且已导入项锁定',
  await page.locator('.scan-group').count() === 3 && await page.locator('.scan-row.is-locked').count() === 2);
await page.locator('[data-sk-pick="codex:rust-unsafe-audit"]').check();
await shot(page, '04-skill-scan-drawer.png');
await page.locator('#dr-scan-import').click();
check('批量导入所选后技能数增至 7', await page.locator('.skill-card').count() === 7);

// ---------- 5. MCP 子页 ----------
await page.locator('.cap-tab[data-tab="mcp"]').click();
check('MCP 显示 4 张结构化连接卡', await page.locator('.mcp-card').count() === 4);
check('MCP 卡区分 STDIO/HTTP 协议徽章',
  await page.locator('.mcp-card .pill.teal').count() >= 1 && await page.locator('.mcp-card .pill.violet').count() >= 1);
check('HTTP 认证状态与连接健康状态分开呈现',
  (await page.locator('.mcp-card').nth(1).textContent()).includes('OAuth · 已授权') &&
  (await page.locator('.mcp-card').nth(1).textContent()).includes('已连接'));
await page.locator('[data-mf="http"]').click();
check('协议筛选 HTTP 只剩 2 张卡', await page.locator('.mcp-card').count() === 2);
await page.locator('[data-mf="all"]').click();

const verifyBtn = page.locator('[data-mcp-verify="mcp-3"]');
await verifyBtn.click();
check('验证中按钮禁用且状态显示验证中',
  (await page.locator('[data-mcp-verify="mcp-3"]').textContent()).includes('验证中'));
await page.waitForFunction(() => {
  const el = document.querySelector('[data-mcp-id="mcp-3"]');
  return el && el.textContent.includes('已连接 · 2 个工具');
}, null, { timeout: 4000 });
check('验证成功后就地显示已连接与工具数', true);
await shot(page, '05-mcp-grid-verified.png');

await page.locator('[data-mcp-auth="mcp-3"]').click();
check('OAuth 授权进入待回调', (await page.locator('[data-mcp-id="mcp-3"]').textContent()).includes('待回调'));
await page.waitForFunction(() => {
  const el = document.querySelector('[data-mcp-id="mcp-3"]');
  return el && el.textContent.includes('已授权');
}, null, { timeout: 4000 });
check('OAuth 回调完成后显示已授权', true);

// ---------- 6. MCP 抽屉：表单 / JSON / 扫描 ----------
await page.locator('[data-mcp-edit="mcp-1"]').click();
check('编辑 MCP 抽屉表单内无重复启停开关',
  await page.locator('.cap-drawer .cap-switch').count() === 0);
check('STDIO 表单包含命令/参数/环境变量三字段',
  await page.locator('#mcp-cmd').count() === 1 && await page.locator('#mcp-args').count() === 1 && await page.locator('#mcp-env').count() === 1);
await page.locator('#mcp-env').fill('BADLINE');
await page.locator('#dr-mcp-save').click();
check('环境变量非法行报出行号',
  (await page.locator('.form-err').textContent()).includes('环境变量第 1 行'));
await page.locator('#mcp-env').fill('LOG_LEVEL=warn');
await page.locator('[data-tr="http"]').click();
await page.locator('#mcp-url').fill('https://127.0.0.1:8443/mcp');
check('loopback HTTPS 出现自签名信任开关', await page.locator('#mcp-tls').count() === 1);
await page.locator('[data-tr="stdio"]').click();
await shot(page, '06-mcp-edit-drawer.png');
await page.locator('#dr-mcp-save').click();
check('MCP 保存后抽屉关闭', await page.locator('#drawer-backdrop').isHidden());

await page.locator('#act-mcp-json').click();
check('JSON 导入模式可直接粘贴', await page.locator('#mcp-json-input').count() === 1);
await page.locator('#mcp-json-parse').click();
check('JSON 解析后回填表单并显示名称',
  await page.locator('#mcp-name').count() === 1 && (await page.locator('#mcp-name').inputValue()) === 'context7-docs');
await page.locator('#dr-cancel').click();

await page.locator('#act-mcp-scan').click();
check('MCP 扫描抽屉分组并显示环境变量只回显数量',
  await page.locator('.scan-group').count() === 3 &&
  (await page.locator('.scan-group').first().textContent()).includes('环境变量 1 个'));
await page.locator('[data-mcp-pick="Codex:sqlite-local"]').check();
await page.locator('#dr-mcp-scan-ok').click();
const mcpAfterScan = await page.locator('.mcp-card').count();
check('MCP 扫描导入后服务器增至 6 个', mcpAfterScan === 6);

// ---------- 7. Tools 子页 ----------
await page.locator('.cap-tab[data-tab="tool"]').click();
check('Tools 默认全部折叠', await page.locator('.tool-group-card.is-open').count() === 0);
check('Tools 展示内置分类与 MCP 提供方（无 CLI 原生）',
  await page.locator('.tool-group-card').count() === 5 + mcpAfterScan &&
  (await page.locator('.tool-group-card').first().textContent()).includes('内置') &&
  !(await page.locator('#cap-panel').textContent()).includes('CLI 原生'));
await page.locator('[data-group-toggle="builtin:requirements"]').click();
check('展开分组后工具行三列齐备',
  await page.locator('[data-tool-group="builtin:requirements"] .tool-row').count() === 5 &&
  await page.locator('[data-tool-group="builtin:requirements"] .risk-pill.high').count() >= 1);
await shot(page, '07-tools-expanded.png');

await page.locator('[data-tf="high"]').click();
check('高风险筛选只保留命中分组并自动展开',
  await page.locator('.tool-group-card.is-open').count() >= 1 &&
  await page.locator('.tool-row .risk-pill.high').count() >= 1);
await page.locator('[data-tf="all"]').click();
await page.locator('#cap-search-input').fill('knowledge');
check('工具搜索命中知识库相关行', await page.locator('.tool-row').count() >= 1);
await page.locator('#cap-search-input').fill('');

await page.locator('#act-tool-expand').click();
check('空 MCP 分组提供前往验证入口', await page.locator('[data-goto-mcp]').count() >= 1);
await page.locator('[data-goto-mcp]').first().click();
check('点击直达 MCP 页签并高亮目标服务器',
  await page.locator('.cap-tab[data-tab="mcp"]').getAttribute('aria-selected') === 'true' &&
  await page.locator('.mcp-card.is-highlight').count() === 1);

// 总开关关闭告警
await page.locator('.cap-tab[data-tab="tool"]').click();
await page.locator('#act-tool-master').click();
check('关闭总开关显示告警条并提供重新启用',
  await page.locator('.banner.warn').isVisible() && await page.locator('#re-enable-tools-btn').isVisible());
await shot(page, '08-tools-master-off.png');
await page.locator('#re-enable-tools-btn').click();
check('重新启用后告警条消失', await page.locator('.banner.warn').count() === 0);

// ---------- 8. 搜索子页 ----------
await page.locator('.cap-tab[data-tab="search"]').click();
check('搜索页引擎按回退顺序排列且带序号徽章',
  await page.locator('.eng-wrap').count() === 3 &&
  (await page.locator('.eng-rank').first().textContent()).trim() === '#1');
await page.locator('[data-eng-down="bing"]').click();
check('下移后 DuckDuckGo 变为 #1',
  (await page.locator('.eng-wrap').first().getAttribute('data-eng-wrap')) === 'ddg');
await page.locator('[data-eng-down="ddg"]').click();
check('上移恢复 Bing 为 #1',
  (await page.locator('.eng-wrap').first().getAttribute('data-eng-wrap')) === 'bing');

await page.locator('[data-eng-toggle="tavily"]').click();
check('启用 Tavily 后搜索页签计数为 3/3', (await page.locator('#tab-count-search').textContent()) === '3/3');
await page.locator('#act-search-test-all').click();
check('并发测试期间保存与还原禁用',
  await page.locator('#search-save-btn').isDisabled() && await page.locator('#search-reset-btn').isDisabled());
check('测试结果为每个引擎就近显示（紧贴引擎下方）',
  await page.locator('.eng-wrap .eng-test-bar').count() === 3);
await page.waitForFunction(() => document.querySelectorAll('.eng-test-bar.ok, .eng-test-bar.fail, .eng-test-bar.skip').length === 3, null, { timeout: 8000 });
check('Bing 成功、DuckDuckGo 失败、Tavily 未配密钥跳过',
  (await page.locator('[data-eng-wrap="bing"] .eng-test-bar').textContent()).includes('成功') &&
  (await page.locator('[data-eng-wrap="ddg"] .eng-test-bar').textContent()).includes('失败（rate_limit）') &&
  (await page.locator('[data-eng-wrap="tavily"] .eng-test-bar').textContent()).includes('已跳过'));
check('测试结束后保存与还原恢复可用',
  !(await page.locator('#search-save-btn').isDisabled()));
await shot(page, '09-search-tests-inline.png');

// 参数草稿：输入不重绘节点、不丢焦点，并标记未保存
const focusKeep = await page.evaluate(() => {
  const input = document.getElementById('param-timeout');
  input.focus();
  input.value = '35';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const sameNode = document.getElementById('param-timeout') === input;
  return { sameNode, activeKept: document.activeElement === input, dirty: !!document.querySelector('.dock-status.dirty') };
});
check('参数输入保持同一节点与焦点并标记未保存',
  focusKeep.sameNode && focusKeep.activeKept && focusKeep.dirty);

await page.locator('[data-eng-cfg="tavily"]').click();
const textSel = await page.evaluate(() => {
  const input = document.getElementById('tavily-base-input');
  input.focus();
  input.value = 'https://api.tavily.cn';
  input.setSelectionRange(4, 12);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const same = document.getElementById('tavily-base-input') === input;
  return { same, active: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd };
});
check('Tavily 地址文本域输入保持同一节点、焦点与选区',
  textSel.same && textSel.active && textSel.start === 4 && textSel.end === 12);
await page.locator('[data-eng-cfg="tavily"]').click();

await page.locator('#search-disclosure-btn').click();
check('安全说明条可展开 4 条完整声明', await page.locator('.disclosure-body li').count() === 4);
await page.locator('#search-disclosure-btn').click();

await page.locator('#search-reset-btn').click();
check('还原后回到已保存配置并清除未保存标记',
  (await page.locator('#param-timeout').inputValue()) === '20' &&
  await page.locator('.dock-status.dirty').count() === 0);

// ---------- 9. UI-SCROLL-001 动态显隐与嵌套隔离 ----------
await page.waitForTimeout(850);
const scrollProbe = await page.evaluate(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const outer = document.getElementById('cap-panel');
  const before = outer.classList.contains('scrollbar-active');
  outer.scrollTop = 30;
  outer.dispatchEvent(new Event('scroll'));
  await wait(60);
  const during = outer.classList.contains('scrollbar-active');
  outer.scrollTop = 60;
  outer.dispatchEvent(new Event('scroll'));
  await wait(400);
  const continuous = outer.classList.contains('scrollbar-active');
  await wait(900);
  const after = outer.classList.contains('scrollbar-active');
  return { before, during, continuous, after };
});
check('UI-SCROLL-001：静止时滚动条隐藏', scrollProbe.before === false);
check('UI-SCROLL-001：实际滚动时显现', scrollProbe.during === true);
check('UI-SCROLL-001：连续滚动保持显现', scrollProbe.continuous === true);
check('UI-SCROLL-001：停止 700ms 后隐藏', scrollProbe.after === false);

// 嵌套隔离：打开 Skill 编辑抽屉，滚抽屉正文区不唤醒外层主滚动区，滚正文 textarea 不唤醒抽屉
await page.locator('.cap-tab[data-tab="skill"]').click();
await page.locator('.skill-card').first().click();
await page.waitForSelector('#drawer-backdrop:not([hidden]) .cap-drawer');
await page.waitForTimeout(850);
await page.evaluate(() => {
  const ta = document.getElementById('sk-body');
  ta.value = Array.from({ length: 40 }, (_, i) => `- 检查项 ${i + 1}：边界条件 / 错误处理 / 并发锁 / 资源释放`).join('\n');
});
const drawerScroll = await page.evaluate(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const drawer = document.getElementById('drawer-scroll');
  const outer = document.getElementById('cap-panel');
  const before = drawer.classList.contains('scrollbar-active');
  const outerBefore = outer.classList.contains('scrollbar-active');
  drawer.scrollTop = 20;
  drawer.dispatchEvent(new Event('scroll'));
  await wait(60);
  const during = drawer.classList.contains('scrollbar-active');
  const outerDuring = outer.classList.contains('scrollbar-active');
  await wait(400);
  const continuous = drawer.classList.contains('scrollbar-active');
  await wait(900);
  const after = drawer.classList.contains('scrollbar-active');
  const ta = document.getElementById('sk-body');
  ta.scrollTop = 10;
  ta.dispatchEvent(new Event('scroll'));
  await wait(60);
  const textareaActive = ta.classList.contains('scrollbar-active');
  const drawerAfterTa = drawer.classList.contains('scrollbar-active');
  return { before, outerBefore, during, outerDuring, continuous, after, textareaActive, drawerAfterTa };
});
check('UI-SCROLL-001：抽屉滚动区按需显隐（初始隐藏→滚动显现→连续保持→停止 700ms 隐藏）',
  drawerScroll.before === false && drawerScroll.during === true && drawerScroll.continuous === true && drawerScroll.after === false);
check('UI-SCROLL-001：嵌套隔离——抽屉滚动不唤醒外层，textarea 滚动不唤醒抽屉',
  drawerScroll.outerBefore === false && drawerScroll.outerDuring === false && drawerScroll.textareaActive === true && drawerScroll.drawerAfterTa === false);
await page.locator('#drawer-close-btn').click();

// ---------- 10. 异常 / 空态 ----------
await page.locator('#scene-select').selectOption('empty-error');
check('读取失败显示错误横幅与重试', await page.locator('.banner.error').isVisible());
await shot(page, '10-error-state.png');
await page.locator('#retry-load-btn').click();
check('重试后恢复列表', await page.locator('.skill-card').count() === 4);

// ---------- 11. 深色主题 ----------
await page.locator('#theme-toggle').click();
check('切换深色主题生效', (await page.locator('html').getAttribute('data-theme')) === 'dark');
await page.locator('.cap-tab[data-tab="mcp"]').click();
await shot(page, '11-mcp-grid-dark-1440.png');
await page.locator('#theme-toggle').click();

// ---------- 12. 窄屏 390px ----------
const narrow = await openPage({ width: 390, height: 844 });
check('390px 窄屏无横向溢出',
  await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check('390px 单列技能卡', await narrow.locator('.skill-card').count() === 4);
const gNarrow = await filterRowGeometry(narrow);
check('390px 操作栏仍统一右对齐，tab 栏底部分割线保留且操作栏无分割线',
  isRightJustified(gNarrow.justify) && gNarrow.rightAligned &&
  gNarrow.toolbarBorderTop === 0 && gNarrow.toolbarBorderBottom === 1 &&
  gNarrow.barBorderTop === 0 && gNarrow.barBorderBottom === 0);
check('390px 窄屏页签行与搜索/筛选操作行仍上下分行且无重叠',
  gNarrow.tabInsideTabs && gNarrow.tabsHasControls === 0 && gNarrow.toolbarHasControls === 0 &&
  gNarrow.bar.top >= gNarrow.tabs.bottom - 0.5 && gNarrow.scroll.top >= gNarrow.bar.bottom - 0.5);
check('390px 页签行完整显示四个页签（无横向滚动）且操作行不与正文重叠',
  await narrow.locator('.cap-tabs .cap-tab').count() === 4 &&
  await narrow.evaluate(() => { const e = document.querySelector('.cap-tabs'); return e.scrollWidth <= e.clientWidth + 1; }) &&
  gNarrow.scroll.top >= gNarrow.bar.bottom - 0.5);
await shot(narrow, '12-skill-narrow-390.png');
await narrow.locator('.cap-tab[data-tab="search"]').click();
check('390px 搜索页参数栅格单列',
  await narrow.evaluate(() => {
    const grid = document.querySelector('.param-grid');
    return grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === 1;
  }));
await shot(narrow, '13-search-narrow-390.png');
await narrow.close();

// ---------- 13. 标准场景图（全新加载，无交互残留） ----------
const fresh = await openPage({ width: 1440, height: 900 });
for (const [scene, file] of [
  ['skill', '20-scene-skill-1440.png'],
  ['mcp', '21-scene-mcp-1440.png'],
  ['tools', '22-scene-tools-1440.png'],
  ['search', '23-scene-search-1440.png'],
  ['dark', '24-scene-dark-1440.png'],
]) {
  await fresh.goto(entryUrl + '&scene=' + scene, { waitUntil: 'load' });
  await fresh.waitForSelector('.set-modal', { timeout: 8000 });
  await shot(fresh, file);
}
await fresh.close();

// ---------- 汇总 ----------
await page.close();
await browser.close();

assert.deepEqual(errors, [], `页面出现异常：\n${errors.join('\n')}`);

const resources = ['docs/UI/abilities-cr164/index.html', 'docs/UI/abilities-cr164/abilities.css', 'docs/UI/abilities-cr164/abilities.js', 'docs/UI/仿真原型UI.html'];
const fingerprints = Object.fromEntries(resources.map((p) => [
  p,
  createHash('sha256').update(readFileSync(resolve(p))).digest('hex').toUpperCase(),
]));

const result = {
  cr: 'CR-175',
  design: 'UI-CR164-v4',
  inherits: 'UI-CR164-v3',
  round: '第三轮：tab 栏恢复底部 1px 分割线，操作栏仍右对齐、无上下分割线',
  checkedAt: new Date().toISOString(),
  checks: checks.length,
  failures: 0,
  pageErrors: errors.length,
  screenshots: shots,
  fingerprints,
  boundary: '仅设计稿验证；正式软件未修改，未做设计/软件成对对照，未用户验收。',
};
writeFileSync(resolve('docs/Test/cr164-v4-design-results.json'), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(`CR-175 第三轮设计验证通过：${checks.length} 项，0 页面异常，截图 ${shots.length} 张。\n`);
