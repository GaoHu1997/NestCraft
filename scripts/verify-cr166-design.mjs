// CR-166 设计验证：校验 UI-CR166-v1.1（AI 思考过程统一宽距、子智能体实时活动跳转卡、
// 详情页已传能力快照与兄弟切换、输入框能力浮层、360px 头部零碰撞、1440px 工作台 8px 拖拽线，
// 以及 UI-SCROLL-001 700ms 动态滚动显隐与嵌套隔离）。仅验证 docs/UI 设计资源，不触碰正式软件源码。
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

const outDir = resolve('docs/Test/screenshots/cr166-design-v1.1');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=chat-thinking-cr166';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const shots = [];
const check = (name, cond, detail = '') => {
  assert.ok(cond, `FAIL: ${name}${detail ? ` (${detail})` : ''}`);
  checks.push(name);
};

async function openPage(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('#chat-host', { timeout: 8000 });
  return page;
}

async function shot(page, name) {
  await page.evaluate(() => {
    const host = document.getElementById('toast-host');
    if (host) host.innerHTML = '';
  });
  await page.waitForTimeout(80);
  const path = join(outDir, name);
  await page.screenshot({ path });
  shots.push(name);
}

// ---------- 1. 468px AI 侧栏 · 运行中思考 + 双子智能体实时活动跳转卡 ----------
const page = await openPage({ width: 1440, height: 900 });
check('唯一入口 design=chat-thinking-cr166 加载成功', await page.locator('#main-panel').isVisible());
check('默认侧栏宽度为 468px', await page.evaluate(() => Math.round(document.getElementById('chat-host').getBoundingClientRect().width) === 468));

const subCardCount = await page.locator('#main-msgs .sa-card[data-open-agent]').count();
check('思考过程中渲染 2 张可点击子智能体实时活动跳转卡', subCardCount === 2);

const hasInlineOutputDump = await page.evaluate(() => {
  const cards = Array.from(document.querySelectorAll('#main-msgs .sa-card'));
  // 验证主会话思考区子智能体卡片不含完整输出/长篇会话正文容器
  const forbidden = document.querySelectorAll('#main-msgs .chat-agent-output, #main-msgs .chat-agent-full-task');
  return forbidden.length === 0 && cards.every((c) => c.getBoundingClientRect().height <= 115);
});
check('子智能体卡片紧凑展示「他在干嘛」，绝不内联倾倒会话正文', hasInlineOutputDump);

// 校验思考正文、工具组子项与子智能体卡片共享唯一垂直左对齐轴（x + 28px）
await page.locator('#main-msgs details.tool-group').last().evaluate((el) => { el.open = true; });
const alignMetrics = await page.evaluate(() => {
  const think = document.getElementById('think-body-sample')?.getBoundingClientRect();
  const toolItem = document.querySelector('#active-proc .tool-group-body > .tool-item')?.getBoundingClientRect();
  const saCard = document.querySelector('#active-proc .sa-card')?.getBoundingClientRect();
  if (!think || !toolItem || !saCard) return { maxDiff: 999 };
  const vals = [think.left, toolItem.left, saCard.left];
  return {
    thinkLeft: Math.round(think.left),
    toolLeft: Math.round(toolItem.left),
    saLeft: Math.round(saCard.left),
    maxDiff: Math.max(...vals) - Math.min(...vals),
  };
});
check('思考正文、工具组子项与子智能体跳转卡共享统一左对齐轴（偏差 ≤ 1px）', alignMetrics.maxDiff <= 1, JSON.stringify(alignMetrics));
await page.locator('#main-msgs details.tool-group').last().evaluate((el) => { el.open = false; });

await shot(page, '01-sidebar-running-light-1440.png');

// ---------- 2. 点击子智能体跳转卡 → 进入 SubagentPanel + 能力快照 + 兄弟切换 + 返回保草稿 ----------
await page.locator('#composer-ta').fill('保留中的草稿文本：待子智能体返回后继续补测');
await page.locator('#composer-ta').evaluate((el) => { el.focus(); el.setSelectionRange(4, 10); });

await page.locator('[data-open-agent="sa-codex-1"]').click();
await page.waitForSelector('#subagent-panel:not([hidden])');
check('点击子智能体卡片直接进入 SubagentPanel 且主会话保持挂载隐藏',
  (await page.locator('#subagent-panel').isVisible()) && (await page.locator('#main-panel').isHidden()));
check('子智能体详情页头部显示面包屑与 1/2 兄弟切换器',
  (await page.locator('#sa-crumb-title').textContent()).includes('dispatch.rs') &&
  (await page.locator('#sa-sibling-label').textContent()) === '1/2');

// 展开已传递能力快照条
await page.locator('#sa-cap-bar summary').click();
check('子智能体详情页可展开核对已传递 Skill / MCP / Tools / Search 快照',
  (await page.locator('#sa-cap-bar').evaluate((el) => el.open)) &&
  (await page.locator('#sa-cap-detail').textContent()).includes('已安全跳过 linear-http'));
await shot(page, '02-subagent-detail-light-1440.png');

// 切换到兄弟子智能体 sa-claude-2
await page.locator('#btn-sa-sibling').click();
await page.locator('[data-switch-sib="sa-claude-2"]').click();
check('兄弟切换器成功切至 Claude 子智能体并更新能力快照',
  (await page.locator('#sa-crumb-title').textContent()).includes('CSS') &&
  (await page.locator('#sa-sibling-label').textContent()) === '2/2' &&
  (await page.locator('#sa-cap-detail').textContent()).includes('只读权限'));

// 按 Escape 返回主会话并校验草稿完整保留
await page.keyboard.press('Escape');
check('按 Escape 返回主会话且未丢弃输入框草稿',
  (await page.locator('#main-panel').isVisible()) &&
  (await page.locator('#composer-ta').inputValue()) === '保留中的草稿文本：待子智能体返回后继续补测');
await page.locator('#composer-ta').fill('');

// ---------- 3. 顶部子智能体下拉菜单也可一键进入 ----------
await page.locator('#btn-agents-menu').click();
check('顶部「2 个子智能体」下拉打开并展示实时活动摘要',
  await page.locator('#agents-dropdown').isVisible());
await page.keyboard.press('Escape');
check('Escape 关闭顶部子智能体下拉', await page.locator('#agents-dropdown').isHidden());

// ---------- 4. 已完成态过程收束与统一间距 ----------
await page.selectOption('#scene-select', 'sidebar-completed');
check('已完成场景默认收起执行过程，最终答复清晰突出',
  !(await page.locator('#active-proc').evaluate((el) => el.open)) &&
  await page.locator('#main-msgs .msg-final').last().isVisible());
await shot(page, '03-sidebar-completed-light-1440.png');

// ---------- 5. 输入框「当前能力」状态浮层 ----------
await page.selectOption('#scene-select', 'capability-popover');
const capPopBounds = await page.evaluate(() => {
  const pop = document.getElementById('cap-popover')?.getBoundingClientRect();
  const host = document.getElementById('chat-host')?.getBoundingClientRect();
  return pop && host ? { popRight: Math.round(pop.right), hostRight: Math.round(host.right), popLeft: Math.round(pop.left), hostLeft: Math.round(host.left) } : null;
});
check('能力浮层展示当前配置来源、MCP启用/待授权与搜索设置，贴合面板且不冒称连接成功',
  await page.locator('#cap-popover').isVisible() &&
  (await page.locator('#cap-pop-body').textContent()).includes('非本轮注入快照') &&
  (await page.locator('#cap-pop-body').textContent()).includes('连接状态待 CLI 确认') &&
  (await page.locator('#cap-pop-body').textContent()).includes('网络未测') &&
  (await page.locator('#cap-pop-body').textContent()).includes('Worktree') &&
  capPopBounds !== null &&
  capPopBounds.popLeft >= capPopBounds.hostLeft &&
  capPopBounds.popRight <= capPopBounds.hostRight,
  JSON.stringify(capPopBounds));
await shot(page, '04-capability-popover-light-1440.png');
await page.keyboard.press('Escape');
check('Escape 关闭能力浮层', await page.locator('#cap-popover').isHidden());

// ---------- 6. 异常与边界场景（等待审批 / 启动失败 / 记录不可用） ----------
await page.selectOption('#scene-select', 'subagent-edge');
check('异常场景展示等待审批跳转卡、启动失败静态卡与历史记录不可用卡',
  await page.locator('[data-open-agent="sa-grok-approval"]').isVisible() &&
  await page.locator('[data-static-agent="sa-fail-launch"]').isVisible() &&
  await page.locator('[data-static-agent="sa-history-missing"]').isVisible());
await page.locator('.sa-fail-disclosure summary').click();
const failWrapOk = await page.evaluate(() => {
  const pre = document.querySelector('.sa-fail-reason');
  const card = document.querySelector('[data-static-agent="sa-fail-launch"]');
  if (!pre || !card) return false;
  return pre.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1 && pre.scrollWidth <= pre.clientWidth + 1;
});
check('启动失败卡支持原地轻量展开脱敏原因、自动折行不溢出卡片且不跳转空详情页',
  await page.locator('.sa-fail-reason').isVisible() &&
  failWrapOk &&
  await page.locator('#main-panel').isVisible());
await shot(page, '05-subagent-edge-light-1440.png');

// ---------- 7. 宽屏工作台（1440px）780px 阅读列 + 8px 拖宽提示线 ----------
await page.selectOption('#scene-select', 'workbench-wide');
const wbMetrics = await page.evaluate(() => {
  const turn = document.querySelector('#main-msgs .chat-turn').getBoundingClientRect();
  const hl = document.getElementById('handle-left').getBoundingClientRect();
  const hr = document.getElementById('handle-right').getBoundingClientRect();
  const msgs = document.getElementById('main-msgs');
  return {
    width: Math.round(turn.width),
    gapLeft: Math.round(turn.left - hl.right),
    gapRight: Math.round(hr.left - turn.right),
    overflowX: msgs.scrollWidth > msgs.clientWidth + 1,
  };
});
check('宽屏工作台阅读列约 780px、无横向溢出且左右拖拽提示线保持 8px 间距',
  wbMetrics.width >= 760 && wbMetrics.width <= 786 &&
  wbMetrics.gapLeft >= 6 && wbMetrics.gapLeft <= 10 &&
  wbMetrics.gapRight >= 6 && wbMetrics.gapRight <= 10 &&
  !wbMetrics.overflowX,
  JSON.stringify(wbMetrics));
await shot(page, '06-workbench-wide-light-1440.png');

// ---------- 8. 深色主题对比度 ----------
await page.selectOption('#scene-select', 'dark');
check('深色主题生效且无横向溢出',
  (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark' &&
  (await page.evaluate(() => document.getElementById('main-msgs').scrollWidth <= document.getElementById('main-msgs').clientWidth + 1)));
await shot(page, '07-sidebar-dark-1440.png');

// ---------- 9. 360px 超窄侧栏：头部零碰撞 & 零横向溢出 ----------
const narrowPage = await openPage({ width: 390, height: 844 }, '&scene=narrow');
const narrowCheck = await narrowPage.evaluate(() => {
  const hist = document.getElementById('btn-history').getBoundingClientRect();
  const title = document.getElementById('session-title').getBoundingClientRect();
  const agents = document.getElementById('btn-agents-menu').getBoundingClientRect();
  const plus = document.getElementById('btn-new-session').getBoundingClientRect();
  const noOverlap = hist.right <= title.left + 1 && title.right <= agents.left + 1 && agents.right <= plus.left + 1;
  const msgs = document.getElementById('main-msgs');
  const host = document.getElementById('chat-host');
  return {
    noOverlap,
    overflowMsgs: msgs.scrollWidth > msgs.clientWidth + 1,
    overflowPage: document.documentElement.scrollWidth > window.innerWidth + 1,
    hostW: Math.round(host.getBoundingClientRect().width),
  };
});
check('360px 超窄侧栏头部按钮零碰撞且全页零横向溢出',
  narrowCheck.noOverlap && !narrowCheck.overflowMsgs && !narrowCheck.overflowPage,
  JSON.stringify(narrowCheck));
await shot(narrowPage, '08-narrow-360-light.png');
await narrowPage.close();

// ---------- 10. UI-SCROLL-001 (UI-CR049-v1, 700ms) 动态显隐与嵌套隔离 ----------
await page.selectOption('#scene-select', 'sidebar-running');
await page.evaluate(() => {
  // 注入足够高度以形成可滚动溢出（仅用于滚动验证）
  const el = document.getElementById('think-body-sample');
  if (el) el.textContent += '\n' + Array.from({ length: 14 }, (_, i) => `补充推理步骤 #${i + 4}：核对能力注入与滚动隔离状态。`).join('\n');
  const msgs = document.getElementById('main-msgs');
  msgs.scrollTop = 0;
});
await page.waitForTimeout(850);

const idleHidden = await page.evaluate(() => !document.getElementById('main-msgs').classList.contains('scrollbar-active'));
check('UI-SCROLL-001：主消息流静止时无 scrollbar-active', idleHidden);
await shot(page, '09-scroll-idle.png');

// 实际滚动主消息流
await page.evaluate(() => {
  const msgs = document.getElementById('main-msgs');
  msgs.scrollTop = 120;
  msgs.dispatchEvent(new Event('scroll'));
});
await page.waitForTimeout(80);
const activeScroll = await page.evaluate(() => document.getElementById('main-msgs').classList.contains('scrollbar-active'));
check('UI-SCROLL-001：实际滚动后目标容器立即显示 scrollbar-active', activeScroll);
await shot(page, '10-scroll-active.png');

// 连续滚动 400ms 后再滚一次应保持显示
await page.waitForTimeout(400);
await page.evaluate(() => {
  const msgs = document.getElementById('main-msgs');
  msgs.scrollTop = 180;
  msgs.dispatchEvent(new Event('scroll'));
});
await page.waitForTimeout(400);
const continuousKeep = await page.evaluate(() => document.getElementById('main-msgs').classList.contains('scrollbar-active'));
check('UI-SCROLL-001：连续滚动重置 700ms 计时并保持显示', continuousKeep);

// 停止超过 700ms 后隐藏
await page.waitForTimeout(850);
const stoppedHidden = await page.evaluate(() => !document.getElementById('main-msgs').classList.contains('scrollbar-active'));
check('UI-SCROLL-001：停止滚动超过 700ms 后自动隐藏滚动条', stoppedHidden);
await shot(page, '11-scroll-stopped.png');

// 嵌套隔离：滚动思考正文容器不激活外层主消息流
await page.evaluate(() => {
  const think = document.getElementById('think-body-sample');
  think.scrollTop = 60;
  think.dispatchEvent(new Event('scroll'));
});
await page.waitForTimeout(80);
const nestedIsolation = await page.evaluate(() => {
  const think = document.getElementById('think-body-sample').classList.contains('scrollbar-active');
  const outer = document.getElementById('main-msgs').classList.contains('scrollbar-active');
  return think && !outer;
});
check('UI-SCROLL-001：嵌套滚动思考正文时不唤醒外层消息流滚动条', nestedIsolation);

await page.close();
await browser.close();

check('全程 0 个页面异常与 console error', errors.length === 0, errors.join('; '));

// 计算设计资源 SHA-256 指纹
const sha256 = (p) => createHash('sha256').update(readFileSync(resolve(p))).digest('hex').toUpperCase();
const fingerprints = {
  'docs/UI/chat-thinking-subagent-cr166/index.html': sha256('docs/UI/chat-thinking-subagent-cr166/index.html'),
  'docs/UI/chat-thinking-subagent-cr166/chat-cr166.css': sha256('docs/UI/chat-thinking-subagent-cr166/chat-cr166.css'),
  'docs/UI/chat-thinking-subagent-cr166/chat-cr166.js': sha256('docs/UI/chat-thinking-subagent-cr166/chat-cr166.js'),
  'docs/UI/仿真原型UI.html': sha256('docs/UI/仿真原型UI.html'),
};

const report = {
  cr: 'CR-166',
  designVersion: 'UI-CR166-v1.1',
  timestamp: new Date().toISOString(),
  passed: checks.length,
  total: checks.length,
  errors,
  checks,
  screenshots: shots,
  fingerprints,
};
writeFileSync(resolve('docs/Test/cr166-design-v1.1-results.json'), JSON.stringify(report, null, 2));
console.log(`CR-166 Design Verification: ${checks.length}/${checks.length} PASSED, ${errors.length} errors, ${shots.length} screenshots.`);
console.log(JSON.stringify(fingerprints, null, 2));
