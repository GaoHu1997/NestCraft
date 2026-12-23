// CR-177 设计验证脚本（UI-CR177-v1）：
// 校验：① 思考过程内子智能体行单行呈现、点击直跳 SubagentPanel（与顶部菜单等价）、不内联展开、返回保持草稿/选区/滚动位；
//      ② 启动前失败原地轻量展开脱敏原因、无运行态记录呈不可点击静态行（无右箭头）；
//      ③ 过程体内全部相邻项（含/不含子智能体、子智能体/思考/工具/工具组/过程正文/同消息思考+正文）净距严格 10px ± 1px，摘要行高统一 26px；
//      ④ 1440px 宽屏 / 468px 侧栏 / 372px 窄侧栏 × 浅/深主题零重叠、零横向溢出；
//      ⑤ UI-SCROLL-001（UI-CR049-v1，700ms）真实 mouse.wheel 静止→滚动→连续→停止动态显隐与嵌套隔离（禁用 --hide-scrollbars）。
// 仅验证 docs/UI 设计资源，不触碰正式软件源码。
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

const outDir = resolve('docs/Test/screenshots/cr177-design-v1');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=chat-process-cr177';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const shots = [];
const metrics = {};

const check = (name, cond, detail) => {
  assert.ok(cond, `FAIL: ${name}${detail ? ` (${JSON.stringify(detail)})` : ''}`);
  checks.push(name);
};

async function openPage(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.chat-turn-process-body', { timeout: 8000 });
  return page;
}

async function shot(page, name) {
  await page.waitForTimeout(80);
  await page.screenshot({ path: join(outDir, name) });
  shots.push(name);
}

// 每个滚动容器保存同一位置的四阶段证据；仅实际滚轮改变位置，禁止隐藏滚动条测试样式。
async function verifyScrollRegion(page, selector, label, prefix, parentSelector) {
  const region = page.locator(selector).first();
  await page.waitForTimeout(850);
  await region.evaluate(el => { el.scrollTop = 0; });
  await page.waitForTimeout(850);
  const box = await region.boundingBox();
  assert.ok(box && box.height > 60, `${label} 必须可见`);
  const probe = () => region.evaluate(el => ({
    top: el.scrollTop, width: el.clientWidth, active: el.classList.contains('scrollbar-active'),
    color: getComputedStyle(el).scrollbarColor, overflow: el.scrollHeight > el.clientHeight,
  }));
  const initial = await probe();
  check(`${label}：初始隐藏且存在真实溢出`, initial.overflow && !initial.active, initial);
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(60, box.height / 2));
  await page.waitForTimeout(100);
  check(`${label}：静止悬停不唤醒`, !(await probe()).active);
  await shot(page, `${prefix}-idle.png`);
  await page.mouse.wheel(0, 60);
  await page.waitForTimeout(80);
  const active = await probe();
  check(`${label}：实际滚动显现且宽度保持`, active.top > initial.top && active.active && active.width === initial.width, active);
  await shot(page, `${prefix}-active.png`);
  await page.waitForTimeout(300);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(80);
  const continuous = await probe();
  check(`${label}：连续滚动保持显现`, continuous.active && continuous.top > active.top, continuous);
  await shot(page, `${prefix}-continuous.png`);
  if (parentSelector) {
    check(`${label}：不唤醒父滚动容器`, !(await page.locator(parentSelector).evaluate(el => el.classList.contains('scrollbar-active'))));
  }
  await page.waitForTimeout(850);
  const stopped = await probe();
  check(`${label}：停止700ms后隐藏且位置宽度不跳变`, !stopped.active && stopped.top === continuous.top && stopped.width === initial.width, stopped);
  await shot(page, `${prefix}-stopped.png`);
  metrics[label] = { initial, active, continuous, stopped };
}

// 测量过程体内全部视觉单元（展开的 .chat-card 子项和各顶层项）的相邻净间距与摘要行高
async function measureProcessRows(page) {
  return page.evaluate(() => {
    const body = document.querySelector('#main-msgs .chat-turn-process-body');
    if (!body) return null;
    const visualBlocks = [];
    for (const child of Array.from(body.children)) {
      if (child.matches('.chat-msg.assistant')) {
        const card = child.querySelector('.chat-card');
        if (card) {
          for (const part of Array.from(card.children)) {
            const r = part.getBoundingClientRect();
            if (r.height > 0) visualBlocks.push({ tag: part.tagName, cls: part.className, top: r.top, bottom: r.bottom, height: r.height });
          }
          continue;
        }
      }
      const r = child.getBoundingClientRect();
      if (r.height > 0) visualBlocks.push({ tag: child.tagName, cls: child.className, top: r.top, bottom: r.bottom, height: r.height });
    }
    const gaps = [];
    for (let i = 1; i < visualBlocks.length; i += 1) {
      gaps.push(Number((visualBlocks[i].top - visualBlocks[i - 1].bottom).toFixed(2)));
    }
    const summarySelectors = [
      '.chat-thinking-block > summary',
      '.chat-tool-detail > summary.chat-tool-summary',
      '.chat-tool-group > summary',
      '.chat-agent-event-row',
      '.chat-agent-event > summary.chat-agent-event-head',
    ].join(',');
    const summaryHeights = Array.from(body.querySelectorAll(summarySelectors))
      .map((el) => ({ cls: el.className || el.tagName, h: Number(el.getBoundingClientRect().height.toFixed(2)) }));
    const bodyRect = body.getBoundingClientRect();
    const processSummaryRect = document.querySelector('#main-msgs .chat-turn-process > summary').getBoundingClientRect();
    const topGap = Number((visualBlocks[0].top - processSummaryRect.bottom).toFixed(2));
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
    const msgs = document.getElementById('main-msgs');
    const msgsOverflowX = msgs ? msgs.scrollWidth > msgs.clientWidth + 1 : false;
    return { count: visualBlocks.length, gaps, topGap, summaryHeights, overflowX, msgsOverflowX, bodyWidth: Math.round(bodyRect.width) };
  });
}

try {
  // ---------- 1. 截图同款场景（1440 宽屏浅色）：行距统一 + 子智能体直跳 ----------
  const p1 = await openPage({ width: 1440, height: 900 }, '&scene=screenshot-match&layout=workbench&theme=light');
  const m1 = await measureProcessRows(p1);
  metrics.screenshotMatch1440 = m1;
  check('1440 截图同款：渲染全部 12 个过程视觉块（含同消息思考+正文与跨消息）', m1 && m1.count === 12, m1);
  check('1440 截图同款：所有相邻行净间距严格为 10px（±1px）', m1.gaps.length === 11 && m1.gaps.every((g) => Math.abs(g - 10) <= 1), m1.gaps);
  check('1440 截图同款：过程首行距折叠头底边为 10px（±1px）', Math.abs(m1.topGap - 10) <= 1, m1.topGap);
  check('1440 截图同款：所有摘要行（子智能体/思考/工具）高度统一 26px（±1px）', m1.summaryHeights.every((x) => Math.abs(x.h - 26) <= 1), m1.summaryHeights);
  check('1440 截图同款：纯思考消息无空 .chat-md 节点', (await p1.locator('#main-msgs .chat-turn-process-body .chat-md:empty').count()) === 0);
  check('1440 截图同款：可跳转子智能体渲染为按钮而非 details 折叠块', (await p1.locator('#main-msgs .chat-turn-process-body button.chat-agent-event-row.is-clickable').count()) === 3);
  check('1440 截图同款：无内联子智能体详情区 .chat-agent-details', (await p1.locator('#main-msgs .chat-agent-details').count()) === 0);
  check('1440 截图同款：页面与消息流零横向溢出', !m1.overflowX && !m1.msgsOverflowX, m1);
  await shot(p1, '01-screenshot-match-light-1440.png');

  // 预设草稿、选区、滚动位，然后从思考过程点击第一个子智能体 → 直跳 SubagentPanel → Esc 返回核对保活
  await p1.evaluate(() => {
    const ta = document.getElementById('composer-draft');
    ta.value = '保留这条未发送草稿：含光标选区校验';
    ta.focus();
    ta.setSelectionRange(4, 10);
    const msgs = document.getElementById('main-msgs');
    msgs.scrollTop = 40;
  });
  const scrollBefore = await p1.evaluate(() => document.getElementById('main-msgs').scrollTop);
  await p1.locator('#main-msgs button.chat-agent-event-row[data-open-agent="sa-claude"]').click();
  await p1.waitForSelector('#subagent-panel:not([hidden])');
  check('点击过程内子智能体行直接跳转到 SubagentPanel 只读页',
    (await p1.locator('#subagent-panel').getAttribute('data-agent-id')) === 'sa-claude' &&
    (await p1.locator('#sa-title').textContent()).includes('调研内容创作与知识变现副业') &&
    (await p1.locator('#main-panel').isHidden()));
  check('过程内点击后主面板不展开任何子智能体内容', (await p1.locator('#main-msgs .chat-agent-details').count()) === 0);
  await shot(p1, '02-subagent-detail-from-process-1440.png');

  // 按 Esc 返回主会话并核对草稿/选区/滚动位保活
  await p1.keyboard.press('Escape');
  await p1.waitForSelector('#main-panel:not([hidden])');
  const preserved = await p1.evaluate(() => {
    const ta = document.getElementById('composer-draft');
    return {
      value: ta.value,
      start: ta.selectionStart,
      end: ta.selectionEnd,
      scrollTop: document.getElementById('main-msgs').scrollTop,
    };
  });
  check('Esc 返回主会话后草稿、选区与滚动位完整保留',
    preserved.value === '保留这条未发送草稿：含光标选区校验' &&
    preserved.start === 4 && preserved.end === 10 &&
    Math.abs(preserved.scrollTop - scrollBefore) <= 1, preserved);

  // 验证顶部「3 个子智能体」下拉跳转进入同一 SubagentPanel（等价性）
  await p1.locator('#btn-top-agents').click();
  await p1.waitForSelector('#top-agents-drop:not([hidden])');
  const topChevSize = await p1.evaluate(() => {
    const svg = document.querySelector('#top-agents-list .chat-agent-row .chat-chevron');
    const r = svg?.getBoundingClientRect();
    return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null;
  });
  check('顶部子智能体下拉菜单右箭头尺寸正常（14×14）', topChevSize && topChevSize.w === 14 && topChevSize.h === 14, topChevSize);
  await shot(p1, '03-top-agents-menu-1440.png');
  await p1.locator('#top-agents-list button[data-open-agent="sa-codex"]').click();
  await p1.waitForSelector('#subagent-panel:not([hidden])');
  const stateAfterTop = await p1.evaluate(() => window.CR177Design.getState());
  check('顶部菜单跳转与过程行跳转进入同一 SubagentPanel',
    stateAfterTop.activeAgentId === 'sa-codex' &&
    stateAfterTop.lastOpenSource === 'top-menu' &&
    (await p1.locator('#sa-title').textContent()).includes('调研技术与数字产品副业'));
  await p1.locator('#btn-sa-back-crumb').click();
  await p1.waitForSelector('#main-panel:not([hidden])');
  check('面包屑「主会话」可正常返回主会话', await p1.locator('#main-panel').isVisible());
  for (const key of ['Enter', 'Space']) {
    await p1.locator('#main-msgs button[data-open-agent="sa-claude"]').focus();
    await p1.keyboard.press(key);
    check(`子智能体行可用 ${key} 键直接进入只读页`, await p1.locator('#subagent-panel').isVisible());
    await p1.locator('#btn-sa-back-foot').click();
  }
  await p1.close();

  // ---------- 2. 无子智能体场景：确认与含子智能体场景完全同一 10px 间距 ----------
  const p2 = await openPage({ width: 1440, height: 900 }, '&scene=no-subagent&layout=workbench&theme=light');
  const m2 = await measureProcessRows(p2);
  metrics.noSubagent1440 = m2;
  check('无子智能体场景：所有相邻行净间距同样严格 10px（无 8px vs 16px 跳变）',
    m2.gaps.length >= 4 && m2.gaps.every((g) => Math.abs(g - 10) <= 1), m2.gaps);
  check('无子智能体场景：顶部子智能体入口自动隐藏', await p2.locator('#agents-anchor').isHidden());
  await p2.locator('.chat-tool-group > summary').click();
  const groupGaps = await p2.locator('.chat-tool-group-body').evaluate(el => {
    const boxes = Array.from(el.children).map(n => n.getBoundingClientRect());
    return boxes.slice(1).map((r,i) => r.top - boxes[i].bottom);
  });
  check('工具组展开后的组内工具行也统一10px净距', groupGaps.length > 0 && groupGaps.every(g => Math.abs(g - 10) <= 1), groupGaps);
  const groupRows = await measureProcessRows(p2);
  check('工具组展开后其上下过程项仍保持10px净距', groupRows.gaps.every(g => Math.abs(g - 10) <= 1), groupRows);
  await shot(p2, '04-no-subagent-light-1440.png');
  await p2.close();

  // ---------- 3. 子智能体边界态：可跳转 / 启动失败原地展开 / 不可跳静态行 ----------
  const p3 = await openPage({ width: 1440, height: 900 }, '&scene=edge-states&layout=workbench&theme=light');
  const m3 = await measureProcessRows(p3);
  metrics.edgeStates1440 = m3;
  check('边界态：所有相邻行净间距严格 10px', m3.gaps.every((g) => Math.abs(g - 10) <= 1), m3.gaps);
  check('边界态：3 个有运行态子智能体（运行中/等待审批/执行失败）均为可跳转按钮',
    (await p3.locator('#main-msgs button.chat-agent-event-row.is-clickable').count()) === 3);
  check('边界态：2 个无运行态非启动失败记录（派发中/历史）呈不可点击静态行且无右箭头',
    (await p3.locator('#main-msgs .chat-agent-event-row.is-static').count()) === 2 &&
    (await p3.locator('#main-msgs .chat-agent-event-row.is-static .chat-chevron').count()) === 0);
  // 点击启动前失败行：原地展开脱敏原因，不跳 SubagentPanel
  await p3.locator('#main-msgs details.is-launch-fail > summary').click();
  check('边界态：启动前失败点击原地展开脱敏原因且停留在主会话不跳空页',
    (await p3.locator('#main-msgs details.is-launch-fail .chat-agent-fail-detail').isVisible()) &&
    (await p3.locator('#main-panel').isVisible()) &&
    (await p3.locator('#subagent-panel').isHidden()));
  check('启动失败原因展开后与下一行仍保持10px净距', (await measureProcessRows(p3)).gaps.every(g => Math.abs(g - 10) <= 1));
  await shot(p3, '05-edge-states-light-1440.png');
  await p3.close();

  // ---------- 4. 展开态（思考正文 + 工具输出）：缩进与后续行距 ----------
  const p4 = await openPage({ width: 1440, height: 900 }, '&scene=expanded&layout=workbench&theme=light');
  const m4 = await measureProcessRows(p4);
  metrics.expanded1440 = m4;
  check('展开态：展开思考正文与工具详情后，后续行之间净距仍严格 10px', m4.gaps.every((g) => Math.abs(g - 10) <= 1), m4.gaps);
  const indentOk = await p4.evaluate(() => {
    const think = document.querySelector('#main-msgs .chat-thinking-content');
    const tool = document.querySelector('#main-msgs .chat-toolblock-body');
    return {
      thinkML: parseFloat(getComputedStyle(think).marginLeft),
      toolML: parseFloat(getComputedStyle(tool).marginLeft),
    };
  });
  check('展开态：思考正文与工具详情左缩进对齐为 27px', indentOk.thinkML === 27 && indentOk.toolML === 27, indentOk);
  await shot(p4, '06-expanded-light-1440.png');
  await p4.close();

  // ---------- 5. 深色主题（1440） + 标准侧栏（468px） + 窄侧栏（372px） ----------
  const pDark = await openPage({ width: 1440, height: 900 }, '&scene=screenshot-match&layout=workbench&theme=dark');
  const mDark = await measureProcessRows(pDark);
  check('深色 1440：行距严格 10px 且零横向溢出', mDark.gaps.every((g) => Math.abs(g - 10) <= 1) && !mDark.overflowX, mDark);
  await shot(pDark, '07-screenshot-match-dark-1440.png');
  await pDark.close();

  const pSide = await openPage({ width: 1280, height: 840 }, '&scene=screenshot-match&layout=sidebar&theme=light');
  const mSide = await measureProcessRows(pSide);
  check('468px 侧栏：行距严格 10px 且零横向溢出', mSide.gaps.every((g) => Math.abs(g - 10) <= 1) && !mSide.overflowX && !mSide.msgsOverflowX, mSide);
  const headNoCollide = await pSide.evaluate(() => {
    const t = document.getElementById('chat-title').getBoundingClientRect();
    const b = document.getElementById('btn-top-agents').getBoundingClientRect();
    return { titleRight: Math.round(t.right), btnLeft: Math.round(b.left), ok: t.right <= b.left - 2 };
  });
  check('468px 侧栏：头部标题与顶部子智能体入口零重叠', headNoCollide.ok, headNoCollide);
  await shot(pSide, '08-sidebar-468-light.png');
  await pSide.close();

  const pNarrow = await openPage({ width: 390, height: 844 }, '&scene=screenshot-match&layout=narrow&theme=dark');
  const mNarrow = await measureProcessRows(pNarrow);
  check('372px 窄侧栏深色：行距严格 10px 且零横向溢出', mNarrow.gaps.every((g) => Math.abs(g - 10) <= 1) && !mNarrow.overflowX && !mNarrow.msgsOverflowX, mNarrow);
  check('窄侧栏保持372px容器，不被整窗390px拉伸', Math.round((await pNarrow.locator('#chat-host').boundingBox()).width) === 372);
  await shot(pNarrow, '09-narrow-372-dark.png');
  await pNarrow.close();

  for (const [layout, theme, width, name] of [
    ['sidebar', 'dark', 1280, '13-sidebar-468-dark.png'],
    ['narrow', 'light', 390, '14-narrow-372-light.png'],
  ]) {
    const page = await openPage({ width, height: 844 }, `&scene=screenshot-match&layout=${layout}&theme=${theme}`);
    const rows = await measureProcessRows(page);
    check(`${layout}/${theme}：补齐宽窄主题矩阵，净距10px且无横向溢出`, rows.gaps.every(g => Math.abs(g - 10) <= 1) && !rows.msgsOverflowX && !rows.overflowX, rows);
    await shot(page, name);
    await page.close();
  }
  for (const layout of ['sidebar', 'narrow']) {
    for (const theme of ['light', 'dark']) {
      const page = await openPage({ width: layout === 'sidebar' ? 1280 : 390, height: 844 }, `&scene=expanded&layout=${layout}&theme=${theme}`);
      const rows = await measureProcessRows(page);
      const indents = await page.locator('#main-msgs .chat-thinking-content, #main-msgs .chat-toolblock-body').evaluateAll(nodes => nodes.map(el => parseFloat(getComputedStyle(el).marginLeft)));
      check(`展开态 ${layout}/${theme}：10px净距、27px缩进、无横向溢出`, rows.gaps.every(g => Math.abs(g - 10) <= 1) && indents.every(x => x === 27) && !rows.msgsOverflowX && !rows.overflowX, {rows,indents});
      await shot(page, `20-expanded-${layout}-${theme}.png`);
      await page.close();
    }
  }

  // ---------- 6. UI-SCROLL-001（UI-CR049-v1，700ms）真实滚轮动态与嵌套隔离 ----------
  const pScroll = await openPage({ width: 1440, height: 900 }, '&scene=scroll-long&layout=workbench&theme=light');
  const initActive = await pScroll.evaluate(() => ({
    main: document.getElementById('main-msgs').classList.contains('scrollbar-active'),
    think: document.querySelector('#main-msgs .chat-thinking-content').classList.contains('scrollbar-active'),
  }));
  check('UI-SCROLL-001：初始静止态主消息流与思考区无 scrollbar-active', !initActive.main && !initActive.think, initActive);

  // 悬停不唤醒
  const mainBox = await pScroll.locator('#main-msgs').boundingBox();
  await pScroll.mouse.move(mainBox.x + mainBox.width - 20, mainBox.y + 160);
  await pScroll.waitForTimeout(120);
  check('UI-SCROLL-001：悬停主消息流不唤醒滚动条', !(await pScroll.evaluate(() => document.getElementById('main-msgs').classList.contains('scrollbar-active'))));
  await shot(pScroll, '10-scroll-idle.png');

  // 真实滚轮滚动主消息流
  await pScroll.mouse.wheel(0, 260);
  await pScroll.waitForTimeout(100);
  const duringMain = await pScroll.evaluate(() => ({
    active: document.getElementById('main-msgs').classList.contains('scrollbar-active'),
    top: document.getElementById('main-msgs').scrollTop,
  }));
  check('UI-SCROLL-001：真实滚轮滚动主消息流显现滚动条且位置变化', duringMain.active && duringMain.top > 0, duringMain);
  await shot(pScroll, '11-scroll-active.png');

  // 400ms 后连续续滚仍保持显示
  await pScroll.waitForTimeout(400);
  await pScroll.mouse.wheel(0, 120);
  await pScroll.waitForTimeout(80);
  check('UI-SCROLL-001：连续滚动重置计时并保持显示', await pScroll.evaluate(() => document.getElementById('main-msgs').classList.contains('scrollbar-active')));

  // 停止 850ms (>700ms) 自动隐藏
  await pScroll.waitForTimeout(850);
  check('UI-SCROLL-001：停止滚动 >700ms 后主消息流滚动条自动隐藏', !(await pScroll.evaluate(() => document.getElementById('main-msgs').classList.contains('scrollbar-active'))));
  await shot(pScroll, '12-scroll-stopped.png');

  // 嵌套隔离：滚回顶部并滚动思考正文 .chat-thinking-content，不得唤醒父级 #main-msgs
  await pScroll.evaluate(() => { document.getElementById('main-msgs').scrollTop = 0; });
  await pScroll.waitForTimeout(850);
  const thinkBox = await pScroll.locator('#main-msgs .chat-thinking-content').first().boundingBox();
  await pScroll.mouse.move(thinkBox.x + 80, thinkBox.y + 60);
  await pScroll.mouse.wheel(0, 120);
  await pScroll.waitForTimeout(100);
  const nested = await pScroll.evaluate(() => ({
    thinkActive: document.querySelector('#main-msgs .chat-thinking-content').classList.contains('scrollbar-active'),
    thinkTop: document.querySelector('#main-msgs .chat-thinking-content').scrollTop,
    mainActive: document.getElementById('main-msgs').classList.contains('scrollbar-active'),
  }));
  check('UI-SCROLL-001：嵌套滚动思考正文仅激活自身，不唤醒外层主消息流', nested.thinkActive && nested.thinkTop > 0 && !nested.mainActive, nested);

  // 顶部 16 项子智能体长列表按需滚动
  await pScroll.locator('#btn-top-agents').click();
  await pScroll.waitForSelector('#top-agents-drop:not([hidden])');
  const dropBox = await pScroll.locator('#top-agents-list').boundingBox();
  await pScroll.mouse.move(dropBox.x + 80, dropBox.y + 80);
  await pScroll.mouse.wheel(0, 180);
  await pScroll.waitForTimeout(100);
  const dropScroll = await pScroll.evaluate(() => ({
    active: document.getElementById('top-agents-list').classList.contains('scrollbar-active'),
    top: document.getElementById('top-agents-list').scrollTop,
  }));
  check('UI-SCROLL-001：顶部 16 条子智能体长列表真实滚轮显现滚动条', dropScroll.active && dropScroll.top > 0, dropScroll);
  await pScroll.waitForTimeout(850);
  check('UI-SCROLL-001：顶部子智能体列表停止 >700ms 后隐藏滚动条', !(await pScroll.evaluate(() => document.getElementById('top-agents-list').classList.contains('scrollbar-active'))));
  await verifyScrollRegion(pScroll, '#top-agents-list', '顶部子智能体列表', '15-menu-scroll', '#main-msgs');
  await pScroll.keyboard.press('Escape');
  await pScroll.evaluate(() => { document.getElementById('main-msgs').scrollTop = 0; });
  await verifyScrollRegion(pScroll, '#main-msgs .chat-thinking-content', '思考展开正文', '16-think-scroll', '#main-msgs');
  await pScroll.locator('#main-msgs .chat-tool-pre').first().scrollIntoViewIfNeeded();
  await verifyScrollRegion(pScroll, '#main-msgs .chat-tool-pre', '工具展开输出', '17-tool-scroll', '#main-msgs');
  await pScroll.locator('#btn-top-agents').click();
  await pScroll.locator('#top-agents-list button[data-open-agent="sa-claude"]').click();
  await verifyScrollRegion(pScroll, '#subagent-msgs', '子智能体详情流', '18-child-scroll');
  await pScroll.locator('#btn-sa-back-foot').click();
  await verifyScrollRegion(pScroll, '#main-msgs', '主会话消息流', '19-main-scroll');
  await pScroll.close();

  check('全程 0 页面异常 / 0 console error', errors.length === 0, errors);

  const sha256 = (rel) => createHash('sha256').update(readFileSync(resolve(rel))).digest('hex').toUpperCase();
  const hashes = {
    'docs/UI/chat-process-cr177/index.html': sha256('docs/UI/chat-process-cr177/index.html'),
    'docs/UI/chat-process-cr177/style.css': sha256('docs/UI/chat-process-cr177/style.css'),
    'docs/UI/chat-process-cr177/app.js': sha256('docs/UI/chat-process-cr177/app.js'),
    'docs/UI/仿真原型UI.html': sha256('docs/UI/仿真原型UI.html'),
  };

  const result = {
    design: 'UI-CR177-v1',
    checkedAt: new Date().toISOString(),
    checks: checks.length,
    failures: 0,
    pageErrors: errors.length,
    shots,
    metrics,
    hashes,
    items: checks,
  };
  writeFileSync(resolve('docs/Test/cr177-design-results.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`CR-177 设计验证通过：${checks.length} 项，0 页面异常，截图 ${shots.length} 张。`);
  console.log('SHA-256:', JSON.stringify(hashes, null, 2));
} finally {
  await browser.close();
}
