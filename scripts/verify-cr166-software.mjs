// CR-166 FEAT-010 软件组件验证：正式 ChatPanel/MessageList/SubagentPanel + 隔离 IPC。
// 仅启动仓库内临时 Vite server；不访问 DSH Web GUI、真实会话、CLI、凭证或网络。
// 运行：node scripts/verify-cr166-software.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { createServer } from "vite";

const root = resolve(".");
const runId = "cr166-software-rework-eighth";
const outDir = resolve(`docs/Test/screenshots/${runId}`);
const reportPath = resolve(`docs/Test/${runId}-results.json`);
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
const playwrightPath = "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
assert.ok(edgePath, "Edge executable must exist");
const { chromium } = await import(pathToFileURL(playwrightPath).href);

const tracked = [
  "scripts/cr166-software-harness.tsx",
  "scripts/verify-cr166-software.mjs",
  "src/modules/chat/ChatPanel.tsx",
  "src/modules/chat/MessageList.tsx",
  "src/modules/chat/SubagentPanel.tsx",
  "src/modules/chat/AgentStatsMenu.tsx",
  "src/modules/chat/Composer.tsx",
  "src/modules/chat/MessageList.bug052.test.mjs",
  "src/modules/chat/ComposerHat.tsx",
  "src/modules/chat/composer-hat.css",
  "src/modules/chat/composer-reference.css",
  "src/modules/chat/sessionRuntime.ts",
  "src/modules/chat/SubagentPanel.bug052.test.mjs",
  "src/modules/chat/chat.css",
  "src/modules/chat/message-zcode.css",
  "src/modules/chat/chat-reading-column.css",
  "src/modules/chat/chat-narrow.css",
  "src/components/scrollbar.ts",
  "src/api/index.ts",
  "docs/UI/chat-thinking-subagent-cr166/index.html",
  "docs/UI/chat-thinking-subagent-cr166/chat-cr166.css",
  "docs/UI/chat-thinking-subagent-cr166/chat-cr166.js",
  "docs/UI/文档/UI-CR166-AI思考过程与子智能体侧栏优化.md",
  "docs/UI/文档/UI-CR049-滚动条按需显示.md",
];

async function hashes() {
  const pairs = await Promise.all(tracked.map(async file => [
    file,
    createHash("sha256").update(await readFile(resolve(file))).digest("hex").toUpperCase(),
  ]));
  return Object.fromEntries(pairs);
}

const checks = [];
const screenshots = [];
const errors = [];
const pairs = [];
const dynamicPairs = [];
const matchedFixtures = [];
const check = (name, passed, actual = undefined) => {
  const result = { name, passed: Boolean(passed) };
  if (actual !== undefined) result.actual = actual;
  checks.push(result);
  if (!result.passed) console.error(`FAIL ${name}`, actual ?? "");
  return result.passed;
};

const visible = async (page, selector) => {
  const locator = page.locator(selector);
  const count = await locator.count();
  for (let i = 0; i < count; i++) {
    try {
      if (await locator.nth(i).isVisible()) return locator.nth(i);
    } catch { /* 页面正在切换视图 */ }
  }
  return null;
};

const overflowCandidate = async (page, selector) => {
  const locator = page.locator(selector);
  const count = await locator.count();
  for (let i = 0; i < count; i++) {
    const candidate = locator.nth(i);
    try {
      if (!(await candidate.isVisible())) continue;
      const metrics = await candidate.evaluate(el => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      if (metrics.scrollHeight > metrics.clientHeight + 1 || metrics.scrollWidth > metrics.clientWidth + 1) return candidate;
    } catch { /* 动态节点已卸载 */ }
  }
  return null;
};

async function wheelOverTarget(page, target, deltaY) {
  const point = await target.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const xs = [rect.left + 4, rect.left + 12, rect.left + rect.width * 0.5, rect.right - 12, rect.right - 4];
    const ys = [rect.top + 4, rect.top + rect.height * 0.25, rect.top + rect.height * 0.5, rect.top + rect.height * 0.75, rect.bottom - 4];
    for (const y of ys) for (const x of xs) {
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== element && !element.contains(hit))) continue;
      let node = hit;
      let nestedScroll = false;
      while (node && node !== element) {
        const style = getComputedStyle(node);
        const hasYOverflow = /auto|scroll|overlay/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
        const hasXOverflow = /auto|scroll|overlay/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        if (hasYOverflow || hasXOverflow) { nestedScroll = true; break; }
        node = node.parentElement;
      }
      if (node === element && !nestedScroll) return { x, y };
    }
    return null;
  });
  if (!point) throw new Error("No unobstructed hit point on the requested scroll container");
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, deltaY);
  return point;
}

const MAIN_PANEL = ".cr166-software-chat:not(.chat-agent-panel)";
const MAIN_MSGS = `${MAIN_PANEL} .chat-msgs`;
const TEXTAREA = `${MAIN_PANEL} textarea.chat-ta, ${MAIN_PANEL} textarea[data-testid="composer"], ${MAIN_PANEL} textarea`;
const CARD = '[data-testid="chat-subagent-link-card"]';
const UNAVAILABLE_CARD = '[data-testid="chat-subagent-unavailable"]';
const CAP_TRIGGER = '[data-testid="chat-capability-trigger"]';
const CAP_POPOVER = '[data-testid="chat-capability-popover"]';
const CAP_BODY = '[data-testid="chat-capability-popover"]';
const DETAIL = '.chat-agent-panel[aria-label="子智能体只读详情"]';
const DETAIL_CAP = 'details[data-testid="chat-subagent-capabilities"]';
const SIBLING = '[data-testid="chat-subagent-sibling-switcher"] button[aria-label="切换同轮子智能体"]';

async function screenshot(page, name, state, scope) {
  const file = `${name}.png`;
  if (scope) await page.locator(scope).screenshot({ path: join(outDir, file) });
  else await page.screenshot({ path: join(outDir, file), fullPage: false });
  screenshots.push({ file, state });
}

async function openPage(browser, width, height, theme) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const context = { width, height, theme };
  page.on("pageerror", error => errors.push({ ...context, kind: "pageerror", error: String(error) }));
  page.on("console", message => {
    if (message.type() === "error") errors.push({ ...context, kind: "console", error: message.text() });
  });
  const url = `http://127.0.0.1:${vitePort}/?preview=design&theme=${theme}&fixture=cr166-software`;
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.__cr166Software), undefined, { timeout: 12000 });
    await page.waitForSelector(`${MAIN_PANEL} .chat-msgs`, { timeout: 12000 });
    await page.waitForTimeout(280);
  } catch (error) {
    errors.push({ ...context, kind: "navigation", error: String(error), stack: error?.stack });
  }
  return page;
}

async function layoutChecks(page, label, expectedTheme) {
  const metrics = await page.evaluate(() => {
    const panel = document.querySelector(".cr166-software-chat, .chat-panel:not(.chat-agent-panel)");
    const head = panel?.querySelector(".chat-head");
    const controls = [...(head?.querySelectorAll("button, [role=button]") ?? [])]
      .filter(element => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      }).map(element => {
        const box = element.getBoundingClientRect();
        return { label: element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 40) ?? "", left: box.left, right: box.right, top: box.top, bottom: box.bottom };
      });
    let overlap = false;
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i], b = controls[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlap = true;
    }
    const msgs = panel?.querySelector(".chat-msgs");
    const turn = panel?.querySelector(".chat-turn");
    const turnBox = turn?.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      panelWidth: panel?.getBoundingClientRect().width ?? 0,
      mainWidth: msgs?.clientWidth ?? 0,
      mainScrollWidth: msgs?.scrollWidth ?? 0,
      readingWidth: turnBox?.width ?? 0,
      headerControls: controls,
      headerOverlap: overlap,
      theme: document.documentElement.dataset.theme ?? "",
    };
  });
  check(`${label}：全页无横向溢出`, metrics.pageWidth <= metrics.viewport + 1, metrics);
  check(`${label}：消息区无横向溢出`, metrics.mainScrollWidth <= metrics.mainWidth + 1, metrics);
  check(`${label}：头部控件无几何碰撞`, !metrics.headerOverlap, metrics.headerControls);
  if (expectedTheme) check(`${label}：主题属性为 ${expectedTheme}`, metrics.theme === expectedTheme, metrics.theme);
  if (metrics.viewport >= 900) check(`${label}：宽屏阅读列保留可读宽度（几何辅助）`, metrics.readingWidth >= 500 && metrics.readingWidth <= 820, metrics.readingWidth);
  return metrics;
}

async function exerciseScroll(page, label, selector, parentSelector, shotPrefix, screenshotScope) {
  const target = await overflowCandidate(page, selector);
  if (!target) {
    check(`${label}：找到实际有溢出的目标容器`, false, { selector });
    return;
  }
  await target.scrollIntoViewIfNeeded();
  const resetPoint = await wheelOverTarget(page, target, -10000);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(820);
  const initial = await target.evaluate((element, parentSel) => {
    const parentElement = parentSel ? document.querySelector(parentSel) : null;
    return {
      top: element.scrollTop,
      max: Math.max(element.scrollHeight - element.clientHeight, 0),
      left: element.scrollLeft,
      width: element.clientWidth,
      active: element.classList.contains("scrollbar-active"),
      parentTop: parentElement?.scrollTop ?? null,
      parentActive: parentElement?.classList.contains("scrollbar-active") ?? false,
    };
  }, parentSelector);
  check(`${label}：静止时隐藏且确实存在溢出`, initial.max > 20 && !initial.active, initial);
  await screenshot(page, shotPrefix + "-idle", "idle", screenshotScope);
  await target.evaluate(element => {
    element.__cr166ScrollMarks = [];
    element.addEventListener("scroll", () => {
      element.__cr166ScrollMarks.push({ at: performance.now(), top: element.scrollTop });
    }, { passive: true });
  });

  const beforeScroll = await target.evaluate((element, parentSel) => {
    const beforeParent = parentSel ? document.querySelector(parentSel)?.scrollTop ?? null : null;
    return { top: element.scrollTop, beforeParent };
  }, parentSelector);
  const activePoint = await wheelOverTarget(page, target, 520);
  await page.waitForTimeout(90);
  const active = await target.evaluate((element, parentSel) => {
    const parentElement = parentSel ? document.querySelector(parentSel) : null;
    return {
      top: element.scrollTop,
      width: element.clientWidth,
      active: element.classList.contains("scrollbar-active"),
      parentTop: parentElement?.scrollTop ?? null,
      parentActive: parentElement?.classList.contains("scrollbar-active") ?? false,
    };
  }, parentSelector);
  const moved = { ...beforeScroll, afterTop: active.top, input: "Playwright mouse.wheel(0, 520) over a hit-tested non-nested point of the actual overflow target", resetPoint, activePoint };
  check(`${label}：实际位置变化后目标滚动条显示`, active.active && active.top !== initial.top, { moved, initial, active });
  if (parentSelector) check(`${label}：嵌套目标不唤醒父容器`, active.parentTop === initial.parentTop && !active.parentActive, active);
  await screenshot(page, shotPrefix + "-active", "active", screenshotScope);

  await page.waitForTimeout(380);
  const beforeContinued = await target.evaluate(element => {
    const max = Math.max(element.scrollHeight - element.clientHeight, 0);
    return { top: element.scrollTop, max, deltaY: element.scrollTop < max / 2 ? 520 : -520 };
  });
  const continuedPoint = await wheelOverTarget(page, target, beforeContinued.deltaY);
  await page.waitForTimeout(380);
  const continuous = await target.evaluate(element => ({
    active: element.classList.contains("scrollbar-active"), top: element.scrollTop,
    marks: element.__cr166ScrollMarks, sampledAt: performance.now(),
  }));
  const continued = continuous.top;
  const marks = continuous.marks ?? [];
  check(`${label}：连续滚动真实位置变化并重置700ms计时`, continuous.active && continued !== active.top
    && marks.length >= 2 && marks.at(-1).top !== marks[0].top
    && continuous.sampledAt - marks[0].at >= 700 && continuous.sampledAt - marks.at(-1).at < 700,
  { firstTop: active.top, continued, input: `Playwright mouse.wheel(0, ${beforeContinued.deltaY}) over the actual overflow target`, continuedPoint, ...continuous });
  await screenshot(page, shotPrefix + "-continuous", "continuous", screenshotScope);

  await page.waitForTimeout(820);
  const stopped = await target.evaluate((element, parentSel) => {
    const parentElement = parentSel ? document.querySelector(parentSel) : null;
    return {
      top: element.scrollTop,
      width: element.clientWidth,
      active: element.classList.contains("scrollbar-active"),
      parentActive: parentElement?.classList.contains("scrollbar-active") ?? false,
    };
  }, parentSelector);
  check(`${label}：停止超过 700ms 后隐藏且宽度不变`, !stopped.active && stopped.width === initial.width && !stopped.parentActive, { initial, stopped });
  await screenshot(page, shotPrefix + "-stopped", "stopped", screenshotScope);

  await page.mouse.move(0, 0);
  await target.hover();
  await page.waitForTimeout(100);
  const hoverActive = await target.evaluate(element => element.classList.contains("scrollbar-active"));
  check(`${label}：静止 hover 不唤醒`, !hoverActive, hoverActive);
  const focusable = await target.evaluate(element => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement || element.hasAttribute("tabindex"));
  if (focusable) try {
    await target.focus();
    await page.waitForTimeout(100);
    const focusActive = await target.evaluate(element => element.classList.contains("scrollbar-active"));
    check(`${label}：静止 focus 不唤醒`, !focusActive, focusActive);
  } catch {
    check(`${label}：focus 状态可检查`, false, "目标不可聚焦");
  }
}

async function verifyMainFlow(page, theme, width) {
  const label = `${width}px ${theme}`;
  const main = await visible(page, MAIN_PANEL);
  check(`${label}：正式 ChatPanel 可见`, Boolean(main));
  check(`${label}：隔离夹具标记存在`, await page.locator('[data-fixture="synthetic-memory-only"]').count() === 1);
  await page.locator(`${MAIN_PANEL} details.chat-turn-process, ${MAIN_PANEL} details[data-process]`).first().evaluate(element => { if (element instanceof HTMLDetailsElement) element.open = true; }).catch(() => {});

  const cardLocator = page.locator(CARD);
  const cardCount = await cardLocator.count();
  const unavailableCount = await page.locator(UNAVAILABLE_CARD).count();
  check(`${label}：主会话存在正式子智能体跳转卡`, cardCount >= 2, { cardCount, unavailableCount });
  const cardText = await cardLocator.allTextContents();
  check(`${label}：跳转卡包含实时 activity 摘要`, cardText.some(text => /正在调用 fs_grep|已完成|等待主会话审批/.test(text)), cardText);
  const mainLeak = await page.locator(MAIN_PANEL).first().evaluate(element => {
    const forbiddenNodes = element.querySelectorAll(".chat-agent-output, .chat-agent-full-task, .chat-agent-raw, [aria-label=\"原始调用参数\"], [aria-label=\"原始调用结果\"], [data-raw-input], [data-raw-result]");
    const text = element.textContent ?? "";
    const forbiddenText = ["CR166_SECRET_FULL_TASK_SHOULD_NEVER_APPEAR_ON_MAIN_CARD", "CR166_SECRET_RAW_INPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD", "CR166_SECRET_RAW_RESULT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD", "CR166_SECRET_OUTPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD", "CR166_OLD_NATIVE_OUTPUT_SHOULD_NOT_APPEAR"];
    return { forbiddenNodes: forbiddenNodes.length, leakedText: forbiddenText.filter(value => text.includes(value)) };
  });
  check(`${label}：主卡不泄露 fullTask/output/raw`, mainLeak.forbiddenNodes === 0 && mainLeak.leakedText.length === 0, mainLeak);
  const legacyCard = page.locator(`${UNAVAILABLE_CARD}[data-agent-id="old-native-without-detail"]`);
  check(`${label}：旧 native/receipt 无详情只显示不可用且不伪造跳转`, await legacyCard.count() === 1 && await page.locator(`${CARD}[data-agent-id="old-native-without-detail"]`).count() === 0, {
    unavailable: await legacyCard.count(), link: await page.locator(`${CARD}[data-agent-id="old-native-without-detail"]`).count(),
  });
  if (unavailableCount > 0) {
    const unavailableText = await page.locator(UNAVAILABLE_CARD).allTextContents();
    check(`${label}：无 runtime 卡不显示伪造 activity`, unavailableText.every(text => !/正在调用|完整过程在详情页|CR166_SECRET_OUTPUT|CR166_OLD_NATIVE_OUTPUT/.test(text)), unavailableText);
  }
  for (const legacyId of ["codex-native:old-codex-no-detail", "old-receipt-no-detail"]) {
    check(`${label}：旧 ${legacyId} 无真实runtime不伪造详情`, await page.locator(`${CARD}[data-agent-id="${legacyId}"]`).count() === 0 && await page.locator(`${UNAVAILABLE_CARD}[data-agent-id="${legacyId}"]`).count() === 1);
  }
  check(`${label}：启动前失败与缺 runtime 记录诚实降级`, /启动失败|未启动|记录不可用|当前状态未知/.test(await page.locator(MAIN_PANEL).innerText()), (await page.locator(MAIN_PANEL).innerText()).slice(0, 2400));

  await screenshot(page, `software-${width}-${theme}-main-running`, "main-running");
  if (width !== 468 || theme !== "light") return;

  const msgsWrap = page.locator(`${MAIN_PANEL} .chat-msgs-wrap`).first();
  const mainMessages = page.locator(MAIN_MSGS).first();
  await wheelOverTarget(page, mainMessages, 800);
  await page.waitForTimeout(60);
  await wheelOverTarget(page, mainMessages, -400);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(240);
  const bottomControl = page.locator(`${MAIN_PANEL} .chat-scroll-bottom`).first();
  const idleBottom = await bottomControl.evaluate(element => ({
    ariaLabel: element.getAttribute("aria-label"), opacity: getComputedStyle(element).opacity,
    pointerEvents: getComputedStyle(element).pointerEvents,
  })).catch(() => null);
  check("468px 浅色：回到底部按钮静止默认不遮挡但保留可访问名称", Boolean(idleBottom && idleBottom.ariaLabel === "回到底部" && idleBottom.opacity === "0" && idleBottom.pointerEvents === "none"), idleBottom);
  await msgsWrap.hover();
  await page.waitForTimeout(180);
  const hoverBottom = await bottomControl.evaluate(element => ({ opacity: getComputedStyle(element).opacity, pointerEvents: getComputedStyle(element).pointerEvents }));
  check("468px 浅色：仅消息容器 hover 显示回到底部按钮", hoverBottom.opacity === "1" && hoverBottom.pointerEvents === "auto", hoverBottom);
  await page.mouse.move(0, 0);
  await bottomControl.focus();
  await page.waitForTimeout(180);
  const focusBottom = await bottomControl.evaluate(element => ({
    focused: document.activeElement === element, opacity: getComputedStyle(element).opacity,
    pointerEvents: getComputedStyle(element).pointerEvents,
  }));
  check("468px 浅色：键盘聚焦回到底部按钮时可见且可操作", focusBottom.focused && focusBottom.opacity === "1" && focusBottom.pointerEvents === "auto", focusBottom);
  await bottomControl.evaluate(element => element.blur());
  await wheelOverTarget(page, mainMessages, 10000);

  // 草稿节点、选区与主消息滚动位在进入子详情前冻结，返回后逐项核验。
  const draft = await visible(page, TEXTAREA);
  const mainMessagesVisible = await visible(page, MAIN_MSGS);
  if (!draft || !mainMessagesVisible) {
    check("468px 浅色：草稿与消息滚动目标可见", false);
    return;
  }
  await draft.fill("保留中的 CR-166 草稿：返回后继续核对能力传递与滚动位置。\n第二行输入内容");
  await draft.evaluate(element => { element.focus(); element.setSelectionRange(4, 16, "backward"); });
  await mainMessages.evaluate(element => {
    element.scrollTop = Math.min(Math.max(0, element.scrollHeight - element.clientHeight), 160);
  });
  await page.waitForTimeout(100);
  const beforeDetail = await page.evaluate(() => {
    const ta = document.querySelector(".cr166-software-chat:not(.chat-agent-panel) textarea.chat-ta, .chat-panel:not(.chat-agent-panel) textarea");
    const msgs = document.querySelector(".cr166-software-chat:not(.chat-agent-panel) .chat-msgs, .chat-panel:not(.chat-agent-panel) .chat-msgs");
    if (!(ta instanceof HTMLTextAreaElement) || !(msgs instanceof HTMLElement)) return null;
    (window).__cr166DraftNode = ta;
    return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, direction: ta.selectionDirection, scrollTop: msgs.scrollTop };
  });

  const firstCard = cardLocator.first();
  await firstCard.click();
  await page.waitForSelector(`${DETAIL}:not([hidden])`, { timeout: 8000 }).catch(() => {});
  const detail = await visible(page, DETAIL);
  check("468px 浅色：点击主卡进入真实 SubagentPanel", Boolean(detail), await page.locator(DETAIL).count());
  if (!detail) return;
  const detailText = await detail.innerText();
  check("468px 浅色：子详情可读完整过程正文", detailText.includes("CR166_DETAIL_CODEX_BODY") || detailText.includes("CR166_DETAIL_THINKING"), detailText.slice(0, 1800));

  const capBar = await visible(page, DETAIL_CAP);
  if (capBar) {
    const summary = capBar.locator("summary").first();
    if (await summary.count()) await summary.click();
  }
  const expandedDetailText = await detail.innerText();
  check("468px 浅色：详情页可核对已传递能力快照", /已传递能力|能力快照|code-review|filesystem/.test(expandedDetailText), expandedDetailText.slice(0, 2400));
  check("468px 浅色：详情能力快照显示跳过原因", /linear-http|HTTP MCP 未授权|自动安全跳过|跳过/.test(expandedDetailText), expandedDetailText.slice(0, 2400));
  await screenshot(page, "software-468-light-subagent-detail", "subagent-detail");

  const sibling = await visible(page, SIBLING);
  if (sibling) {
    await sibling.click();
    await page.locator('button[data-agent-choice="sa-claude-2"]').click();
    await page.waitForTimeout(100);
    const siblingText = await page.locator(DETAIL).innerText();
    check("468px 浅色：兄弟切换器可切换 Claude 子智能体", await page.locator(`${DETAIL}[data-agent-view="sa-claude-2"]`).count() === 1 && /CR166_DETAIL_CLAUDE_BODY|CR166_DETAIL_CLAUDE_FINAL/.test(siblingText), siblingText.slice(0, 1800));
    await page.locator(SIBLING).click();
    await page.locator('button[data-agent-choice="sa-unknown-snapshot"]').click();
    const unknownText = await page.locator(DETAIL).innerText();
    check("468px 浅色：旧数据缺能力快照诚实显示未知", /未上报能力快照|能力未上报|未知/.test(unknownText) && !/已连接：filesystem/.test(unknownText), unknownText.slice(0, 1800));
  } else {
    check("468px 浅色：详情页存在兄弟切换器", false, "未找到 data/aria 选择器");
  }

  await page.keyboard.press("Escape");
  await page.waitForSelector(`${MAIN_PANEL}:not([hidden]) .chat-msgs`, { timeout: 8000 }).catch(() => {});
  const afterDetail = await page.evaluate(() => {
    const ta = document.querySelector(".cr166-software-chat:not(.chat-agent-panel) textarea.chat-ta, .chat-panel:not(.chat-agent-panel) textarea");
    const msgs = document.querySelector(".cr166-software-chat:not(.chat-agent-panel) .chat-msgs, .chat-panel:not(.chat-agent-panel) .chat-msgs");
    return ta instanceof HTMLTextAreaElement && msgs instanceof HTMLElement ? {
      sameNode: ta === (window).__cr166DraftNode,
      value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, direction: ta.selectionDirection, scrollTop: msgs.scrollTop,
    } : null;
  });
  check("468px 浅色：返回主会话保留草稿、选区和消息滚动位", Boolean(beforeDetail && afterDetail && afterDetail.sameNode && afterDetail.value === beforeDetail.value && afterDetail.start === beforeDetail.start && afterDetail.end === beforeDetail.end && afterDetail.direction === beforeDetail.direction && Math.abs(afterDetail.scrollTop - beforeDetail.scrollTop) <= 1), { beforeDetail, afterDetail });

  const capTrigger = await visible(page, CAP_TRIGGER);
  if (capTrigger) {
    await capTrigger.click();
    await page.waitForTimeout(120);
  }
  const capPopover = await visible(page, CAP_POPOVER);
  check("468px 浅色：输入区存在当前能力浮层", Boolean(capPopover));
  if (capPopover) {
    const popText = await page.locator(".chat-cap-pop").innerText().catch(() => capPopover.innerText());
    check("468px 浅色：能力浮层展示 Skill/MCP/Tool/Search 与配置来源", /Skill|MCP|Tool|Search|搜索/.test(popText) && /能力管理配置|配置/.test(popText), popText.slice(0, 2400));
    check("468px 浅色：能力浮层区分待授权 MCP 与本轮注入确认", /待授权/.test(popText) && /本轮注入|当前配置不等于注入确认/.test(popText), popText.slice(0, 2400));
    check("468px 浅色：能力浮层区分配置与本轮注入/连接，且不泄露 secret", /实际派发能力|能力快照|本浮层不展示凭据/.test(popText) && !/TOKEN|secret|password|authorization|mock-\*\*\*\*/i.test(popText), popText.slice(0, 2400));
    const bounds = await capPopover.evaluate(element => {
      const pop = element.getBoundingClientRect();
      const host = document.querySelector(".cr166-software-chat, .chat-panel:not(.chat-agent-panel)")?.getBoundingClientRect();
      return host ? { left: pop.left, right: pop.right, top: pop.top, bottom: pop.bottom, hostLeft: host.left, hostRight: host.right, viewport: window.innerWidth } : null;
    });
    check("468px 浅色：能力浮层无右缘裁剪", Boolean(bounds && bounds.left >= -1 && bounds.right <= (bounds.viewport ?? 0) + 1 && bounds.right <= (bounds.hostRight ?? Number.POSITIVE_INFINITY) + 1), bounds);
    await screenshot(page, "software-468-light-capability-popover", "capability-popover");
    await exerciseScroll(page, "当前能力浮层列表", CAP_BODY, MAIN_MSGS, "software-scroll-capability-popover");
    const searchButton = page.locator('.chat-cap-actions button').filter({ hasText: "搜索授权" });
    if (await searchButton.count()) {
      await searchButton.click();
      await page.waitForTimeout(100);
      check("468px 浅色：当前能力浮层快捷跳转搜索授权", await page.locator('.search-grant').count() > 0);
      await page.keyboard.press("Escape");
    } else check("468px 浅色：当前能力浮层快捷跳转搜索授权", false, "未找到搜索授权操作");
    await page.locator(CAP_TRIGGER).click();
    await page.evaluate(() => {
      window.__cr166SettingsEvents = [];
      window.addEventListener("app:open-settings", event => { window.__cr166SettingsEvents.push(event.detail); });
    });
    const settingsButton = page.locator('.chat-cap-actions button').filter({ hasText: "管理能力" });
    if (await settingsButton.count()) {
      await settingsButton.click();
      check("468px 浅色：能力设置快捷跳转发送现有设置路由事件", await page.evaluate(() => window.__cr166SettingsEvents.some(event => event?.tab === "abilities")));
    } else check("468px 浅色：能力设置快捷跳转发送现有设置路由事件", false, "未找到能力设置操作");
  }

  await page.keyboard.press("Escape");
  await page.locator(`${MAIN_PANEL} details.chat-turn-process`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));
  await page.locator(`${MAIN_PANEL} details.chat-thinking-block, ${MAIN_PANEL} details.chat-tool-group, ${MAIN_PANEL} details.chat-tool-detail`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));

  await exerciseScroll(page, "主消息流", MAIN_MSGS, null, "software-scroll-main-messages");
  await page.waitForTimeout(80);
  await exerciseScroll(page, "展开思考正文", `${MAIN_PANEL} .chat-thinking-content, ${MAIN_PANEL} .think-body, ${MAIN_PANEL} [data-thinking-body]`, MAIN_MSGS, "software-scroll-thinking");
  await exerciseScroll(page, "工具输出", `${MAIN_PANEL} .chat-toolblock pre, ${MAIN_PANEL} .tool-pre, ${MAIN_PANEL} [data-tool-output]`, MAIN_MSGS, "software-scroll-tool-output");
  await draft.fill(Array.from({ length: 60 }, (_, index) => `CR166 草稿第 ${index + 1} 行：滚动后保留原生文本、光标与选区。`).join("\n"));
  await draft.evaluate(element => { element.focus(); element.setSelectionRange(4, 16, "backward"); });
  const inputBefore = await draft.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }));
  await exerciseScroll(page, "高输入框", TEXTAREA, null, "software-scroll-textarea");
  const inputAfter = await draft.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }));
  check("高输入框：滚动后原生草稿、光标和选区保持", JSON.stringify(inputBefore) === JSON.stringify(inputAfter), { before: { ...inputBefore, value: inputBefore.value.length }, after: { ...inputAfter, value: inputAfter.value.length } });

  // 再次进入子详情，验证子详情消息流的实际滚动与父区隔离。
  await page.locator(CARD).first().click();
  await page.waitForSelector(`${DETAIL}:not([hidden])`, { timeout: 8000 }).catch(() => {});
  await exerciseScroll(page, "子智能体详情消息流", `${DETAIL} .chat-msgs, ${DETAIL} .agent-msgs, ${DETAIL} [data-agent-messages]`, null, "software-scroll-subagent-detail");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  if (capPopover && await capPopover.isVisible().catch(() => false)) await page.keyboard.press("Escape");
}

async function verifyMatchedPairs(browser) {
  // 设计可操作入口只读；软件匹配数据取自同一设计 DOM 的合成文字和状态。
  // 面板截图裁掉设计评审条/背景语境，在报告登记实际浏览器 viewport 与 panel 尺寸。
  const cases = [
    { viewport: { width: 1440, height: 900 }, scene: "sidebar-running", width: 468 },
    { viewport: { width: 390, height: 844 }, scene: "narrow", width: 360 },
    { viewport: { width: 1440, height: 900 }, scene: "workbench-wide", width: 1440 },
  ];
  for (const item of cases) for (const theme of ["light", "dark"]) {
    const design = await browser.newPage({ viewport: item.viewport, deviceScaleFactor: 1 });
    const designUrl = pathToFileURL(resolve("docs/UI/仿真原型UI.html")).href + `?design=chat-thinking-cr166&scene=${item.scene}&theme=${theme}`;
    await design.goto(designUrl, { waitUntil: "load" });
    await design.waitForSelector("#chat-host");
    const matched = await design.evaluate(() => {
      const get = (node, selector) => node.querySelector(selector)?.textContent?.trim() ?? "";
      const getMd = (node, selector) => {
        const el = node.querySelector(selector);
        if (!el) return "";
        const clone = el.cloneNode(true);
        for (const code of clone.querySelectorAll("code")) {
          code.replaceWith(`\`${code.textContent ?? ""}\``);
        }
        return clone.textContent?.trim() ?? "";
      };
      const duration = text => {
        const match = text.match(/([\d.]+)s\b/);
        return match && Number.isFinite(Number(match[1])) ? Math.round(Number(match[1]) * 1000) : null;
      };
      const tokenValue = text => {
        const match = text.match(/([\d.]+)\s*([kKmM]?)/);
        return match ? Number(match[1]) * (match[2].toLowerCase() === "k" ? 1000 : match[2].toLowerCase() === "m" ? 1000000 : 1) : null;
      };
      const tools = node => [...node.querySelectorAll(".tool-item")].map(tool => ({
        name: get(tool, ".tool-summary-text").split(" · ")[0] || "workbench.fs_read",
        output: get(tool, ".tool-pre"),
      }));
      const host = document.querySelector("#chat-host").getBoundingClientRect();
      const stats = get(document, ".stats-bar");
      const counts = stats.match(/(\d+)\s*轮\s*·\s*(\d+)\s*步/);
      const model = stats.match(/模型\s*([\d.]+)s/);
      const context = stats.match(/上下文\s*([\d.]+[kKmM]?)\s*\/\s*([\d.]+[kKmM]?)/);
      return {
        title: get(document, "#session-title"), hostWidth: Math.round(host.width), hostHeight: Math.round(host.height),
        stats: {
          rounds: counts ? Number(counts[1]) : null, steps: counts ? Number(counts[2]) : null,
          modelMs: model ? Math.round(Number(model[1]) * 1000) : null,
          contextUsed: context ? tokenValue(context[1]) : null,
          contextLimit: context ? tokenValue(context[2]) : null,
          cumulativeUsage: null, toolMs: null,
          source: "UI-CR166-v1.1 .stats-bar 合成显示值；没有累计 usage 或工具计时回执",
        },
        turns: [...document.querySelectorAll("#main-msgs > .chat-turn")].map(turn => ({
          user: get(turn, ".msg-user"), thinking: get(turn, ".think-body"), tools: tools(turn), final: getMd(turn, ".msg-final"),
          thinkingMs: duration(get(turn, ".think-dur")), workDurationMs: duration(get(turn, ".proc-label")),
        })),
        cards: [...document.querySelectorAll("#main-msgs .sa-card[data-open-agent]")].map(card => ({
          id: card.getAttribute("data-open-agent"), title: get(card, ".sa-task-title"),
          cli: card.classList.contains("is-done") ? "claude" : "codex", status: get(card, ".status-pill"), activity: get(card, ".sa-act-text"),
        })),
      };
    });
    const agents = [];
    for (const card of matched.cards) {
      await design.locator(`[data-open-agent="${card.id}"]`).click();
      const detail = await design.evaluate(() => {
        const get = selector => document.querySelector(selector)?.textContent?.trim() ?? "";
        const getMd = selector => {
          const el = document.querySelector(selector);
          if (!el) return "";
          const clone = el.cloneNode(true);
          for (const code of clone.querySelectorAll("code")) {
            code.replaceWith(`\`${code.textContent ?? ""}\``);
          }
          return clone.textContent?.trim() ?? "";
        };
        const duration = text => {
          const match = text.match(/([\d.]+)s\b/);
          return match && Number.isFinite(Number(match[1])) ? Math.round(Number(match[1]) * 1000) : null;
        };
        const meta = get("#sa-meta-bar").split("·").map(part => part.trim());
        const tokens = meta.at(-1)?.match(/([\d.]+)([kKmM]?)\s+tokens/);
        return {
          task: get("#sa-msgs .msg-user"), thinking: get("#sa-msgs .think-body"), final: getMd("#sa-msgs .msg-final"),
          model: meta[1] ?? "模型未知", thinkingMs: duration(get("#sa-msgs .think-dur")),
          durationMs: duration(meta[2] ?? ""),
          tokens: tokens ? Number(tokens[1]) * (tokens[2].toLowerCase() === "k" ? 1000 : tokens[2].toLowerCase() === "m" ? 1000000 : 1) : null,
          tools: [...document.querySelectorAll("#sa-msgs .tool-item")].map(tool => {
            const pre = tool.querySelector(".tool-pre")?.textContent?.trim() ?? "";
            const parts = pre.split("\n\n");
            const hasJsonInput = parts.length > 1 && parts[0].trim().startsWith("{");
            return {
              name: tool.querySelector(".tool-summary-text")?.textContent?.split(" · ")[0]?.trim() ?? "workbench.fs_read",
              input: hasJsonInput ? parts[0].trim() : "{}",
              output: hasJsonInput ? parts.slice(1).join("\n\n").trim() : pre,
            };
          }),
        };
      });
      agents.push({ ...card, ...detail });
      await design.locator("#btn-sa-back").click();
    }
    matched.agents = agents;
    matched.clock = Date.UTC(2026, 11, 18, 0, 40, 18);
    matchedFixtures.push({
      scene: item.scene,
      theme,
      viewport: item.viewport,
      designStats: matched.stats,
      mappedStats: {
        rounds: matched.stats.rounds,
        steps: matched.stats.steps,
        modelMs: matched.stats.modelMs,
        contextLimit: matched.stats.contextLimit,
      },
      notMapped: { contextUsed: matched.stats.contextUsed, cumulativeUsage: null, toolMs: null },
    });
    check(`匹配夹具 ${item.width}/${theme}：统计映射来自设计DOM的轮次/步数/模型耗时`,
      matched.stats.rounds === 2 && matched.stats.steps === 6 && matched.stats.modelMs === 18400,
      matched.stats);
    const software = await browser.newPage({ viewport: item.viewport, deviceScaleFactor: 1 });
    await software.addInitScript(data => { window.__CR166_MATCH_DATA = data; Date.now = () => data.clock; }, matched);
    await software.goto(`http://127.0.0.1:${vitePort}/?preview=design&theme=${theme}&fixture=match`, { waitUntil: "networkidle" });
    await software.waitForSelector(CARD);
    await software.waitForFunction(sel => {
      const text = document.querySelector(sel)?.textContent ?? "";
      return Boolean(text) && !text.includes("读取中") && !text.includes("未上报");
    }, CAP_TRIGGER, { timeout: 5000 });
    await software.locator(`${MAIN_PANEL} details.chat-turn-process`).last().evaluate(element => { element.open = true; });
    await software.locator(`${MAIN_PANEL} .chat-thinking-block`).last().evaluate(element => { element.open = true; });
    const pinScroll = async (page, selector, mode, userSelector) => page.locator(selector).evaluate(async (element, { pinMode, userSel }) => {
      const priorBehavior = element.style.getPropertyValue("scroll-behavior");
      const priorPriority = element.style.getPropertyPriority("scroll-behavior");
      element.style.setProperty("scroll-behavior", "auto", "important");
      element.scrollTop = pinMode === "bottom" ? element.scrollHeight : 0;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      element.scrollTop = pinMode === "bottom" ? element.scrollHeight : 0;
      const turns = element.querySelectorAll(":scope > .chat-turn");
      const user = turns[turns.length - 1]?.querySelector(userSel);
      const actualOffset = user ? user.getBoundingClientRect().top - element.getBoundingClientRect().top : null;
      const bottomGap = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
      if (priorBehavior) element.style.setProperty("scroll-behavior", priorBehavior, priorPriority);
      else element.style.removeProperty("scroll-behavior");
      return { anchor: pinMode, text: user?.textContent?.trim() ?? null, offset: actualOffset, top: element.scrollTop, bottomGap };
    }, { pinMode: mode, userSel: userSelector });
    const anchors = {
      design: await pinScroll(design, "#main-msgs", "bottom", ".msg-user-wrap"),
      software: await pinScroll(software, MAIN_MSGS, "bottom", ".chat-msg.user"),
    };
    check(`匹配夹具 ${item.width}/${theme}：主消息流与设计同源贴底锚定`, anchors.design && anchors.software && anchors.design.bottomGap <= 2 && anchors.software.bottomGap <= 2, anchors);
    let currentAnchors = anchors;
    const savePair = async state => {
      await design.mouse.move(0, 0);
      await software.mouse.move(0, 0);
      await design.waitForTimeout(820);
      await software.waitForTimeout(820);
      const prefix = `${item.width}-${theme}-${state}`;
      const designFile = `pair-design-${prefix}.png`;
      const softwareFile = `pair-software-${prefix}.png`;
      await design.locator("#chat-host").screenshot({ path: join(outDir, designFile) });
      await software.locator(".cr166-software-harness").screenshot({ path: join(outDir, softwareFile) });
      screenshots.push({ file: designFile, state: `pair-design-${state}` }, { file: softwareFile, state: `pair-software-${state}` });
      pairs.push({ state, theme, viewport: item.viewport, panel: { width: matched.hostWidth, height: matched.hostHeight }, design: designFile, software: softwareFile, fixture: "UI-CR166-v1.1 合成 DOM 映射为正式 IPC；缺累计 usage 保持未知", initialAnchors: currentAnchors, status: "pending-human-visual-review" });
    };
    check(`匹配夹具 ${item.width}/${theme}：设计与软件主卡标题/活动同源`, await software.locator(CARD).first().textContent().then(text => text.includes(matched.agents[0].title) && text.includes(matched.agents[0].activity)));
    const liveSummary = await software.locator(`${MAIN_PANEL} .chat-thinking-block`).last().locator("summary").innerText();
    check(`匹配夹具 ${item.width}/${theme}：当前工作轮思考中摘要可见`, /思考中/.test(liveSummary) && await software.locator(`${MAIN_PANEL} .chat-thinking-block`).last().locator(".chat-think-live").count() === 1, liveSummary);
    await savePair("main-running");
    if (item.width === 468) {
      await design.locator('[data-open-agent="sa-codex-1"]').click();
      await design.locator("#sa-cap-bar").evaluate(element => { element.open = true; });
      await software.locator(`${CARD}[data-agent-id="sa-codex-1"]`).click();
      await software.locator(DETAIL_CAP).evaluate(element => { element.open = true; });
      await software.locator(`${DETAIL} .chat-turn-process`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));
      await software.locator(`${DETAIL} .chat-thinking-block`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));
      currentAnchors = {
        design: await pinScroll(design, "#sa-msgs", "top", ".msg-user-wrap"),
        software: await pinScroll(software, `${DETAIL}:not([hidden]) .chat-msgs`, "top", ".chat-msg.user"),
      };
      check(`匹配夹具 468/${theme}：子详情顶部锚点对齐`, currentAnchors.design && currentAnchors.software && currentAnchors.design.top === 0 && currentAnchors.software.top === 0 && Math.abs((currentAnchors.design.offset ?? 0) - (currentAnchors.software.offset ?? 0)) <= 2, currentAnchors);
      const expectedThinkingMs = matched.agents.find(agent => agent.id === "sa-codex-1")?.thinkingMs;
      const thinkingDuration = await software.locator(`${DETAIL} .chat-think-duration`).innerText().catch(() => "");
      check(`匹配夹具 468/${theme}：Codex 思考时长来自设计DOM事件间隔`, expectedThinkingMs === 3200 && thinkingDuration.includes("3.2s"), { expectedThinkingMs, thinkingDuration });
      await savePair("subagent-detail");
      await design.locator("#btn-sa-sibling").click();
      await design.locator('[data-switch-sib="sa-claude-2"]').click();
      await software.locator(SIBLING).click();
      await software.locator('button[data-agent-choice="sa-claude-2"]').click();
      await software.locator(`${DETAIL} .chat-turn-process, ${DETAIL} .chat-thinking-block`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));
      currentAnchors = {
        design: await pinScroll(design, "#sa-msgs", "top", ".msg-user-wrap"),
        software: await pinScroll(software, `${DETAIL}:not([hidden]) .chat-msgs`, "top", ".chat-msg.user"),
      };
      check(`匹配夹具 468/${theme}：Claude 子详情顶部锚点对齐`, currentAnchors.design && currentAnchors.software && currentAnchors.design.top === 0 && currentAnchors.software.top === 0 && Math.abs((currentAnchors.design.offset ?? 0) - (currentAnchors.software.offset ?? 0)) <= 2, currentAnchors);
      const claudeThinkingDuration = await software.locator(`${DETAIL} .chat-think-duration`).innerText().catch(() => "");
      check(`匹配夹具 468/${theme}：Claude 思考时长来自设计DOM事件间隔`, matched.agents.find(agent => agent.id === "sa-claude-2")?.thinkingMs === 2100 && claudeThinkingDuration.includes("2.1s"), claudeThinkingDuration);
      await savePair("subagent-detail-claude");
      await design.locator("#btn-sa-back").click();
      await software.keyboard.press("Escape");
      currentAnchors = {
        design: await pinScroll(design, "#main-msgs", "bottom", ".msg-user-wrap"),
        software: await pinScroll(software, MAIN_MSGS, "bottom", ".chat-msg.user"),
      };
      await design.locator("#btn-cap-pop").click();
      await software.locator(CAP_TRIGGER).click();
      await software.waitForSelector(CAP_POPOVER);
      await savePair("capability-popover");
      if (process.argv.includes("--dynamic-pairs")) {
        await verifyMatchedDynamicPairs(browser, design, item, theme, matched);
      }
    }
    await design.close();
    await software.close();
  }
}

async function verifyMatchedDynamicPairs(browser, design, item, theme, original) {
  // 只扩充合成正文/能力名称/草稿形成两边真实overflow；不改设计资源文件或任何CSS。
  // 设计与软件的外壳、容器高度与实际位置可能不同，作为同条件行为序列供人工逐图复核。
  const extra = Array.from({ length: 50 }, (_, index) => `CR166 动态同源扩展 ${index + 1}：仅用于验证真实滚动与700ms显隐，不代表真实用户会话或执行输出。`).join("\n");
  const data = structuredClone(original);
  data.dynamic = true;
  for (const turn of data.turns) {
    turn.thinking += "\n" + extra;
    for (const tool of turn.tools) tool.output += "\n" + extra;
  }
  data.agents[0].final += "\n" + extra;
  const software = await browser.newPage({ viewport: item.viewport, deviceScaleFactor: 1 });
  await software.addInitScript(value => { window.__CR166_MATCH_DATA = value; Date.now = () => value.clock; }, data);
  await software.goto(`http://127.0.0.1:${vitePort}/?preview=design&theme=${theme}&fixture=dynamic-match`, { waitUntil: "networkidle" });
  await software.waitForSelector(CARD);
  await design.keyboard.press("Escape");
  await design.evaluate(text => {
    for (const element of document.querySelectorAll("#main-msgs .think-body, #main-msgs .tool-pre")) element.textContent += "\n" + text;
    for (const element of document.querySelectorAll("#main-msgs details")) element.open = true;
  }, extra);
  await software.locator(`${MAIN_PANEL} details.chat-turn-process, ${MAIN_PANEL} details.chat-thinking-block, ${MAIN_PANEL} details.chat-tool-group, ${MAIN_PANEL} details.chat-tool-detail`).evaluateAll(elements => elements.forEach(element => { element.open = true; }));
  const runRegion = async (scope, designSelector, softwareSelector, designParent, softwareParent) => {
    const left = `pair-dynamic-design-${scope}-${theme}`;
    const right = `pair-dynamic-software-${scope}-${theme}`;
    await exerciseScroll(design, `设计${theme} ${scope}`, designSelector, designParent, left, "#chat-host");
    await exerciseScroll(software, `软件匹配${theme} ${scope}`, softwareSelector, softwareParent, right, ".cr166-software-harness");
    for (const state of ["idle", "active", "continuous", "stopped"]) {
      dynamicPairs.push({ region: scope, state, theme, viewport: item.viewport, panel: { width: data.hostWidth, height: data.hostHeight }, design: `${left}-${state}.png`, software: `${right}-${state}.png`, fixture: "UI-CR166-v1.1 同源合成正文扩展；无CSS隐藏注入", status: "pending-human-visual-review" });
    }
  };
  await runRegion("main-messages", "#main-msgs", MAIN_MSGS, null, null);
  await runRegion("thinking", "#main-msgs .think-body", `${MAIN_PANEL} .chat-thinking-content`, "#main-msgs", MAIN_MSGS);
  await runRegion("tool-output", "#main-msgs .tool-pre", `${MAIN_PANEL} .chat-tool-detail pre`, "#main-msgs", MAIN_MSGS);
  await design.locator("#btn-cap-pop").click();
  await software.locator(CAP_TRIGGER).click();
  await design.evaluate(() => {
    const target = document.querySelector("#cap-pop-body > div:last-child .cap-items");
    if (!target) throw new Error("CR166 Search capability group was not found");
    for (let index = 0; index < 32; index++) {
      const badge = document.createElement("span"); badge.className = "cap-badge muted";
      badge.textContent = `fixture-engine-${index + 1}`; target.appendChild(badge);
    }
  });
  await software.waitForSelector(CAP_POPOVER);
  const engineGroups = {
    design: await design.locator("#cap-pop-body > div:last-child .cap-items").innerText(),
    software: await software.locator(`${CAP_BODY} > section:last-child .chat-cap-items`).innerText(),
    designSkill: await design.locator("#cap-pop-body > div:first-child .cap-items").innerText(),
    softwareSkill: await software.locator(`${CAP_BODY} > section:first-child .chat-cap-items`).innerText(),
  };
  const expectedEngines = ["Tavily", "Bing", ...Array.from({ length: 32 }, (_, index) => `fixture-engine-${index + 1}`)];
  check(`匹配动态 ${theme}：设计与软件 Search 保留原引擎并追加同样extras`, expectedEngines.every(engine => engineGroups.design.includes(engine) && engineGroups.software.includes(engine)) && !engineGroups.designSkill.includes("fixture-engine-") && !engineGroups.softwareSkill.includes("fixture-engine-"), engineGroups);
  await runRegion("capability-popover", "#cap-pop-body", CAP_BODY, "#main-msgs", MAIN_MSGS);
  await design.keyboard.press("Escape");
  await software.keyboard.press("Escape");
  const draft = Array.from({ length: 60 }, (_, index) => `CR166 草稿第 ${index + 1} 行：两边相同文本，仅滚动不丢编辑状态。`).join("\n");
  await design.locator("#composer-ta").fill(draft);
  await software.locator(TEXTAREA).first().fill(draft);
  await design.locator("#composer-ta").evaluate(element => { element.setSelectionRange(4, 16, "backward"); });
  await software.locator(TEXTAREA).first().evaluate(element => { element.setSelectionRange(4, 16, "backward"); });
  await runRegion("textarea", "#composer-ta", TEXTAREA, null, null);
  for (const [side, page, selector] of [["设计", design, "#composer-ta"], ["软件", software, TEXTAREA]]) {
    const edit = await page.locator(selector).first().evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }));
    check(`${side}${theme}匹配动态输入：草稿与反选区保持`, edit.value === draft && edit.start === 4 && edit.end === 16 && edit.direction === "backward", { ...edit, value: edit.value.length });
  }
  await design.locator('[data-open-agent="sa-codex-1"]').click();
  await software.locator(`${CARD}[data-agent-id="sa-codex-1"]`).click();
  await design.evaluate(text => { document.querySelector("#sa-msgs .msg-final").textContent += "\n" + text; }, extra);
  await runRegion("subagent-detail", "#sa-msgs", `${DETAIL} .chat-msgs`, null, null);
  await software.close();
}

let vitePort = 0;
const initialHashes = await hashes();
assert.ok(!existsSync(outDir) && !existsSync(reportPath), `Evidence already exists for ${runId}; choose a new runId to preserve prior evidence`);
await mkdir(outDir, { recursive: true });
const tempRoot = await mkdtemp(join(tmpdir(), "cr166-software-vite-"));
let server;
let browser;
try {
  const built = await build({
    absWorkingDir: root,
    entryPoints: ["scripts/cr166-software-harness.tsx"],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    outdir: tempRoot,
    write: false,
    alias: { "@": resolve("src") },
    logLevel: "warning",
  });
  const outputFiles = new Map(built.outputFiles.map(file => [basename(file.path), file.contents]));
  const jsName = [...outputFiles.keys()].find(file => extname(file) === ".js");
  const cssName = [...outputFiles.keys()].find(file => extname(file) === ".css");
  assert.ok(jsName, "esbuild must emit the harness JavaScript bundle");
  await writeFile(join(tempRoot, jsName), outputFiles.get(jsName));
  if (cssName) await writeFile(join(tempRoot, cssName), outputFiles.get(cssName));
  const html = [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">',
    cssName ? `<link rel="stylesheet" href="/${cssName}">` : "",
    '</head><body><div id="root"></div>',
    `<script type="module" src="/${jsName}"></script>`,
    "</body></html>",
  ].join("");
  await writeFile(join(tempRoot, "index.html"), html, "utf8");

  server = await createServer({ root: tempRoot, publicDir: resolve("public"), configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false } });
  await server.listen();
  const address = server.httpServer?.address();
  vitePort = typeof address === "object" && address ? address.port : 0;
  assert.ok(vitePort, "temporary Vite server must expose a local port");
  console.log(`CR-166 temporary Vite server: http://127.0.0.1:${vitePort}/ (repository fixture only)`);

  browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  const cases = [
    [468, 844, "light"], [468, 844, "dark"],
    [360, 844, "light"], [360, 844, "dark"],
    [1440, 900, "light"], [1440, 900, "dark"],
  ];
  for (const [width, height, theme] of cases) {
    const page = await openPage(browser, width, height, theme);
    try {
      await layoutChecks(page, `${width}px ${theme}`, theme);
      await verifyMainFlow(page, theme, width);
      if (width === 1440) await screenshot(page, `software-${width}-${theme}-wide`, "wide-layout");
      if (width === 360) await screenshot(page, `software-${width}-${theme}-narrow`, "narrow-layout");
    } catch (error) {
      errors.push({ width, height, theme, kind: "verification", error: String(error), stack: error?.stack });
    } finally {
      await page.close();
    }
  }
  await verifyMatchedPairs(browser);
} catch (error) {
  errors.push({ kind: "runner", error: String(error), stack: error?.stack });
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await server.close().catch(() => {});
  // 只清理本次 mkdtemp 创建的受管临时目录，不作用于用户或仓库目录。
  if (resolve(tempRoot) === tempRoot && basename(tempRoot).startsWith("cr166-software-vite-")) {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  } else errors.push({ kind: "cleanup", error: "Unexpected temporary directory; cleanup refused" });
}

const finalHashes = await hashes();
const changed = tracked.filter(file => initialHashes[file] !== finalHashes[file]);
const report = {
  cr: "CR-166",
  feature: "FEAT-010 / STORY-124 + STORY-080",
  scope: "正式 React ChatPanel / MessageList / SubagentPanel 组件；隔离内存 IPC；Edge headless；不访问真实用户会话",
  designBaseline: "UI-CR166-v1.1",
  scrollBaseline: "UI-CR049-v1 / UI-SCROLL-001 / 700ms",
  executedAt: new Date().toISOString(),
  environment: { platform: process.platform, node: process.version, browser: browser ? browser.version() : "unknown", edgePath, vite: true, hideScrollbars: false, deviceScaleFactor: 1, browserZoom: "100% default", nativeWebView: false },
  passed: checks.filter(item => item.passed).length,
  failed: checks.filter(item => !item.passed).length,
  errors,
  checks,
  screenshots,
  pairs,
  matchedFixtures,
  evidence: { report: reportPath, screenshots: outDir },
  dynamicPairs,
  sourceHashes: { initial: initialHashes, final: finalHashes },
  changed,
  visualBoundary: "UI-CR166-v1.1 设计截图已生成，待与软件截图成对逐张目视审查；本脚本的结构/几何检查不能替代视觉判读，也不宣称像素一致。",
  fixtureMapping: {
    stress: "内存 IPC：4 个可信子运行态 + 能力未知行 + 启动失败/旧 native 无详情；长消息/思考/工具/能力/子详情/输入形成真实 overflow。所有时间、tokens、数目均为合成值。",
    matched: "同一设计 DOM 的 2 轮主正文、思考/工作时长、工具、2 个子智能体标题/activity/耗时/tokens/详情思考时长映射为正式组件数据。设计 .stats-bar 的轮/步/模型耗时只通过既有统计API映射；没有累计usage字段，消息usage省略，不复制context为累计Token。上下文显示值只保留为设计来源记录，未伪造usage注入产品；工具耗时保持未知。",
  },
  visualReview: {
    status: "current-rework-awaiting-lead-visual-review",
    previousFindings: ["V166-01 头缺简题", "V166-02 timeline/外CLI节点/状态点/蓝running/能力徽章", "V166-03 浮层分组徽章全宽", "V166-04 顶栏兄弟胶囊/能力布局", "V166-05 工作区帽栏/统计", "V166-06 间距强弱"],
    notes: ["上一版匹配截图由 lead 逐图审查为视觉failed并退回FEAT-010；本版新截图须逐图审查，不继承历史功能或视觉结果。", "静态对照将双方最后回合用户消息定位到共同锚点：窄屏 y=16px、宽屏 y=48px；宽屏原型内容不足以滚到16px。", "设计 host 截图有亚像素取整造成约1px高度差异，不能据此宣称像素一致。"],
    unresolved: ["StatsBar 主栏与 UI 原型不同：真实组件按可信数据分组，只展示已知片段；匹配夹具没有累计usage/工具计时源，Token、工具用时及当前上下文用量保持未知。F010 本轮不改 StatsBar 或 UI 设计。"],
  },
  previousReworkRuns: [
    {
      report: "docs/Test/cr166-software-rework-fourth-results.json",
      screenshots: "docs/Test/screenshots/cr166-software-rework-fourth/",
      passed: 22, failed: 29, errors: 43, screenshotCount: 0,
      note: "第四轮在 MessageList 由空态切换到有消息时触发 Hook 次序错误；openMarkdownGallery 的 useCallback 已移到空态早退前。第四轮失败报告保留作根因证据。",
    },
    {
      report: "docs/Test/cr166-software-rework-fifth-results.json",
      screenshots: "docs/Test/screenshots/cr166-software-rework-fifth/",
      passed: 250, failed: 15, errors: 1, screenshotCount: 130,
      note: "第五轮组件已正常渲染；动态滚轮中心点落入嵌套滚动内容/边界、宽屏固定16px超出共同可滚范围，且 stress 回到底部检查未真正滚动。第六轮验证脚本将对容器做 hit-test 选点并采用宽屏48px共同锚点；第五轮证据保留。",
    },
    {
      report: "docs/Test/cr166-software-rework-sixth-results.json",
      screenshots: "docs/Test/screenshots/cr166-software-rework-sixth/",
      passed: 262, failed: 3, errors: 1, screenshotCount: 130,
      note: "第六轮全部6区域动态滚动通过；图审发现设计DOM提取textContent丢失<code>反引号导致<details>被Markdown渲染为折叠标签、主运行态应按设计贴底而子详情按顶部锚定，以及stress初始scrollTop=0时向上滚轮未触发滚动。第七轮仅修正验证脚本并保留第六轮证据。",
    },
    {
      report: "docs/Test/cr166-software-rework-seventh-results.json",
      screenshots: "docs/Test/screenshots/cr166-software-rework-seventh/",
      passed: 315, failed: 1, errors: 0, screenshotCount: 156,
      note: "第七轮12组静态与12组6区域动态滚动全部就位、0异常；仅回到底部按钮采样等待120ms短于CSS 140ms淡出过渡导致1项过渡采样未到0。第八轮等待240ms完成淡出采样并保留第七轮证据。",
    },
  ],
  previousRun: { report: "docs/Test/cr166-software-first-run-results.json", screenshots: "docs/Test/screenshots/cr166-software-first-run/", passed: 107, failed: 11, errors: 1, note: "首轮基线元数据仍为 v1；只用于失败追踪，不作为 v1.1 成对视觉证据。" },
  unverified: [
    "真实 Tauri 桌面窗口、真实 CLI、真实供应商与真实用户会话未执行。",
    "本地 Vite server 仅服务本仓库 harness，未验证 DSH Web GUI。",
    "设计/软件12组成对静态图（24张）等待 lead 逐张视觉审查；发现视觉偏离须回 FEAT-010 修复，不以功能通过代视觉通过。",
    ...(process.argv.includes("--dynamic-pairs")
      ? ["6区域浅深设计/软件匹配动态序列已执行；动态视觉仍待lead逐图审查，不能以位置/class断言通过替代视觉。"]
      : ["6个适用软件区域均有 idle/active/continuous/stopped 动态序列；6区域匹配动态设计/软件对尚未执行，可在writer稳定后以 --dynamic-pairs 运行。"]),
  ],
};
await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ passed: report.passed, failed: report.failed, errors: errors.length, screenshots: screenshots.length, changed, report: reportPath, screenshotDirectory: outDir }, null, 2));
if (report.failed || errors.length || changed.length) process.exitCode = 1;
