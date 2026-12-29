// CR-215 / UI-CR215-v2 设计稿验证：仅验证可操作设计稿，不代表正式软件实现或用户验收。
// 覆盖：@// 空态只显示「没有匹配项」且 0 分组标题；部分候选只显示有候选的分组标题；@ 递归深层命中；
//      ! 在输入框为任务清单中的每条任务指定已配置 CLI（两步选择）、输入区 chip、任务 dock 标记、
//      发送时附加 [任务执行 CLI 指定] 指令块并演示平台主代理按任务派发独立子智能体；边界（无任务/无 CLI/CLI 主会话/已完成不写入）；
//      浮层与卡片同宽（CR-212 保持）、UI-SCROLL-001 动态显隐、主题与视口无溢出。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = process.cwd();
const dir = path.join(root, "docs/UI/chat-composer-cr215");
const entry = path.join(dir, "index.html");
const wrapper = path.join(root, "docs/UI/仿真原型UI.html");
const shotDir = path.join(root, "docs/Test/screenshots/cr215-design");
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const hashes = {};
for (const [name, file] of [
  ["index.html", path.join(dir, "index.html")],
  ["cr215.css", path.join(dir, "cr215.css")],
  ["cr215.js", path.join(dir, "cr215.js")],
  ["仿真原型UI.html", wrapper],
]) {
  hashes[name] = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase();
}

const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({
  executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") pageErrors.push("console: " + m.text()); });
page.on("response", (r) => { if (r.status() >= 400) pageErrors.push(`http ${r.status()}: ${r.url()}`); });

const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail: ok ? "" : detail });
const go = async (q, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url + q, { waitUntil: "load" });
  await page.waitForTimeout(180);
};
const shot = async (name) => { await page.waitForTimeout(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const measure = () => page.evaluate(() => window.__cr215.measure());
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  /* ========== 0. 唯一公开入口转发 ========== */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + "?design=chat-composer-cr215", { waitUntil: "load" });
  await page.waitForSelector("#chat-panel", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(320);
  const viaWrapper = await page.evaluate(() => ({
    hasPanel: !!document.getElementById("chat-panel"),
    scene: document.getElementById("scene-select")?.value,
    popOpen: !document.getElementById("pop-at").hidden,
    titles: document.querySelectorAll("#body-at .chat-ref-group-title").length,
    empty: document.querySelector("#body-at .chat-ref-empty")?.textContent?.trim() || "",
  }));
  check("唯一公开入口 仿真原型UI.html?design=chat-composer-cr215 默认转发 @ 空态场景（只显示「没有匹配项」、0 标题）",
    viaWrapper.hasPanel && viaWrapper.scene === "at-empty" && viaWrapper.popOpen && viaWrapper.titles === 0 && viaWrapper.empty === "没有匹配项",
    JSON.stringify(viaWrapper));

  await page.goto(wrapperUrl + "?design=chat-composer-cr215&scene=task-excl-assigned&theme=dark", { waitUntil: "load" });
  await page.waitForSelector("#chat-panel", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(320);
  const viaParams = await page.evaluate(() => ({
    scene: document.getElementById("scene-select")?.value,
    theme: document.documentElement.dataset.theme,
    chips: [...document.querySelectorAll("#task-chips .chat-task-chip")].map((c) => c.getAttribute("data-chip-task") + ":" + c.getAttribute("data-chip-cli")),
    badges: [...document.querySelectorAll("#todo-list li")].map((li) => (li.getAttribute("data-task-id") || "") + ":" + (li.getAttribute("data-assigned") || "-")),
  }));
  check("唯一公开入口透传 scene/theme（task-excl-assigned + dark）：输入区 chip 与任务 dock 标记均出现",
    viaParams.scene === "task-excl-assigned" && viaParams.theme === "dark" && viaParams.chips.join(",") === "t1:codex,t2:claude" && viaParams.badges.join(",") === "t1:codex,t2:claude,t3:-",
    JSON.stringify(viaParams));

  /* ========== 1. @／/ 空态只提示不显示标题 ========== */
  for (const [scene, popId, bodyId] of [["at-empty", "pop-at", "body-at"], ["slash-empty", "pop-slash", "body-slash"]]) {
    await go(`?scene=${scene}`);
    const dom = await page.evaluate(({ bid, pid }) => ({
      titles: document.querySelectorAll(`#${bid} .chat-ref-group-title`).length,
      rows: document.querySelectorAll(`#${bid} .chat-ref-row`).length,
      empties: [...document.querySelectorAll(`#${bid} .chat-ref-empty`)].map((e) => ({ text: e.textContent.trim(), role: e.getAttribute("role") })),
      hints: [...document.querySelectorAll(`#${bid} .chat-menu-hint`)].map((e) => e.textContent.trim()),
      bodyText: document.getElementById(bid).innerText.replace(/\n+/g, " | ").trim(),
      inputValue: document.querySelector(`#${pid} input`)?.value || "",
    }), { bid: bodyId, pid: popId });
    check(`@／/ 空态（${scene}）：只显示一行「没有匹配项」(role=status)，0 个分组标题、0 候选行、无多余「暂无匹配…」提示`,
      dom.titles === 0 && dom.rows === 0 && dom.empties.length === 1 && dom.empties[0].text === "没有匹配项" && dom.empties[0].role === "status" && dom.hints.length === 0 && dom.bodyText === "没有匹配项",
      JSON.stringify(dom));
    await shot(`01-${scene}-light.png`);
  }

  /* ========== 2. 加载中／失败不显示标题与空态提示 ========== */
  await go("?scene=at-loading");
  const atLoading = await page.evaluate(() => ({
    titles: document.querySelectorAll("#body-at .chat-ref-group-title").length,
    empties: document.querySelectorAll("#body-at .chat-ref-empty").length,
    text: document.getElementById("body-at").innerText.trim(),
    busy: document.getElementById("pop-at").getAttribute("aria-busy"),
  }));
  check("@ 加载中：只显示「加载中…」，无标题、无空态提示、aria-busy=true", atLoading.titles === 0 && atLoading.empties === 0 && atLoading.text === "加载中…" && atLoading.busy === "true", JSON.stringify(atLoading));
  await go("?scene=at-error");
  const atError = await page.evaluate(() => ({
    titles: document.querySelectorAll("#body-at .chat-ref-group-title").length,
    empties: document.querySelectorAll("#body-at .chat-ref-empty").length,
    alerts: [...document.querySelectorAll('#body-at [role="alert"]')].map((e) => e.textContent.trim()),
    busy: document.getElementById("pop-at").getAttribute("aria-busy"),
  }));
  check("@ 读取失败：只显示 role=alert 的「加载失败：…」，无标题、无空态提示、aria-busy=false",
    atError.titles === 0 && atError.empties === 0 && atError.alerts.length === 1 && atError.alerts[0].startsWith("加载失败：") && atError.busy === "false", JSON.stringify(atError));
  await shot("02-at-error-light.png");
  await go("?scene=slash-error");
  const slashError = await page.evaluate(() => ({
    titles: document.querySelectorAll("#body-slash .chat-ref-group-title").length,
    empties: document.querySelectorAll("#body-slash .chat-ref-empty").length,
    alerts: [...document.querySelectorAll('#body-slash [role="alert"]')].map((e) => e.textContent.trim()),
  }));
  check("/ 能力读取失败：只显示 role=alert「加载失败：…」，无标题、无空态提示", slashError.titles === 0 && slashError.empties === 0 && slashError.alerts.length === 1 && slashError.alerts[0].startsWith("加载失败："), JSON.stringify(slashError));
  await go("?scene=slash-loading");
  const slashLoading = await page.evaluate(() => ({
    titles: document.querySelectorAll("#body-slash .chat-ref-group-title").length,
    text: document.getElementById("body-slash").innerText.trim(),
  }));
  check("/ 加载中：只显示「加载中…」，无标题", slashLoading.titles === 0 && slashLoading.text === "加载中…", JSON.stringify(slashLoading));

  /* ========== 3. 有候选时只显示含候选的分组标题 ========== */
  await go("?scene=at-some");
  const atSome = await page.evaluate(() => {
    const titles = [...document.querySelectorAll("#body-at .chat-ref-group-title")].map((e) => e.textContent.trim());
    const rows = [...document.querySelectorAll("#body-at .chat-ref-row")].map((e) => e.innerText.replace(/\n+/g, " | ").trim());
    return { titles, rows, empties: document.querySelectorAll("#body-at .chat-ref-empty").length };
  });
  check("@ 部分分组有候选（booking）：只显示含候选的「项目文件」与「已授权知识」标题（无空分组「当前项目会话」标题与占位提示），空态提示不出现",
    atSome.titles.length === 2 && atSome.titles[0] === "项目文件" && atSome.titles[1] === "已授权知识" && atSome.empties === 0 &&
    !atSome.titles.includes("当前项目会话") && atSome.rows.some((r) => r.includes("idempotency.ts")) && atSome.rows.some((r) => r.includes("预约服务技术方案")),
    JSON.stringify(atSome));
  await shot("03-at-some-partial-groups-light.png");

  await go("?scene=slash-some");
  const slashSome = await page.evaluate(() => {
    const titles = [...document.querySelectorAll("#body-slash .chat-ref-group-title")].map((e) => e.textContent.trim());
    const rows = [...document.querySelectorAll("#body-slash .chat-ref-row")].map((e) => e.innerText.replace(/\n+/g, " | ").trim());
    return { titles, rows, summaries: [...document.querySelectorAll("#body-slash details > summary")].map((e) => e.textContent.trim()) };
  });
  check("/ 部分能力有候选（play）：只显示含候选的 MCP 分组标题（playwright），未出现的 Skill／Tool／goal 不显示标题或空占位",
    slashSome.titles.length === 1 && slashSome.titles[0] === "MCP" && !slashSome.titles.includes("Skill") && !slashSome.titles.includes("Tool") && slashSome.rows.some((r) => r.includes("navigate")) && slashSome.summaries.some((s) => s.includes("playwright") && s.includes("3 个已发现工具")),
    JSON.stringify(slashSome));
  await shot("04-slash-some-partial-groups-light.png");

  /* ========== 4. @ 递归穿透子目录 ========== */
  await go("?scene=at-deep");
  const deep = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#body-at .chat-ref-row")].map((e) => ({ name: e.querySelector(".name")?.textContent || "", sub: e.querySelector(".sub")?.textContent || "", value: e.getAttribute("data-value") || "" }));
    return { titles: [...document.querySelectorAll("#body-at .chat-ref-group-title")].map((e) => e.textContent.trim()), rows, empty: document.querySelectorAll("#body-at .chat-ref-empty").length };
  });
  check("@ 关键词「Composer」直接命中深层文件 src/modules/chat/Composer.tsx（无需逐层进入目录），行显示文件名 + 所在目录相对路径",
    deep.empty === 0 && deep.titles[0] === "项目文件" && deep.rows.length >= 1 && deep.rows[0].name === "Composer.tsx" && deep.rows[0].sub === "src/modules/chat/" && deep.rows[0].value === "src/modules/chat/Composer.tsx" &&
    deep.rows.some((r) => r.value === "src/modules/chat/Composer.tsx"),
    JSON.stringify(deep));
  await shot("05-at-deep-composer-light.png");

  await page.evaluate(() => window.__cr215.setQuery("at", "fs_tree"));
  await page.waitForTimeout(100);
  const deepPath = await page.evaluate(() => [...document.querySelectorAll("#body-at .chat-ref-row")].map((e) => ({ name: e.querySelector(".name")?.textContent || "", sub: e.querySelector(".sub")?.textContent || "", value: e.getAttribute("data-value") || "" })));
  check("@ 关键词「fs_tree」穿透到 src-tauri/src/commands/fs_tree.rs（匹配相对路径／深层目录）",
    deepPath.some((r) => r.value === "src-tauri/src/commands/fs_tree.rs" && r.name === "fs_tree.rs" && r.sub === "src-tauri/src/commands/"),
    JSON.stringify(deepPath));
  await shot("06-at-deep-path-fs-tree-light.png");

  await page.evaluate(() => window.__cr215.setQuery("at", "chat"));
  await page.waitForTimeout(100);
  const rank = await page.evaluate(() => [...document.querySelectorAll("#body-at .chat-ref-row")].map((e) => e.getAttribute("data-value")));
  check("@ 排序：文件名命中（chat.css 等）排在前，仅路径命中（src/modules/chat/*）排在后",
    rank.length > 0 && ["src/modules/chat/chat.css"].includes(rank[0]) && rank.indexOf("src/modules/chat/chat.css") < rank.indexOf("src/modules/chat/Composer.tsx"),
    JSON.stringify(rank.slice(0, 8)));

  await go("?scene=at-all");
  const all = await page.evaluate(() => ({
    rows: document.querySelectorAll("#body-at .chat-ref-row:not(.dir)").length,
    dirs: document.querySelectorAll("#body-at .chat-ref-row.dir").length,
    titles: [...document.querySelectorAll("#body-at .chat-ref-group-title")].map((e) => e.textContent.trim()),
    scrollable: (() => { const b = document.getElementById("body-at"); return b.scrollHeight > b.clientHeight; })(),
    fileSubs: [...document.querySelectorAll("#body-at .chat-ref-row:not(.dir) .sub")].slice(0, 3).map((e) => e.textContent),
  }));
  check("@ 空关键词：列出全部文件（有界）并显示各相对路径，目录进入仅作为可选行不影响直接检索",
    all.rows >= 25 && all.dirs >= 3 && all.titles.includes("项目文件") && all.fileSubs.every((s) => s.includes("/")),
    JSON.stringify(all));
  await shot("07-at-all-files-light.png");

  const dirRow = await page.evaluate(() => [...document.querySelectorAll("#body-at .chat-ref-row.dir")].map((e) => e.getAttribute("data-dir")));
  await page.click('#body-at .chat-ref-row.dir[data-dir="src"]');
  await page.waitForTimeout(120);
  const scoped = await page.evaluate(() => ({
    scopeVisible: !document.getElementById("at-scope").hidden,
    scopePath: document.getElementById("at-scope-path").textContent,
    values: [...document.querySelectorAll('#body-at .chat-ref-row[data-pick="file"]')].map((e) => e.getAttribute("data-value")),
    title: document.querySelector("#body-at .chat-ref-group-title")?.textContent || "",
  }));
  check("可选目录收窄：点击目录行把范围缩到 src 并显示面包屑，文件均属于该目录",
    dirRow.includes("src") && scoped.scopeVisible && scoped.scopePath === "src" && scoped.title === "项目文件 · src" && scoped.values.length >= 10 && scoped.values.every((v) => v.startsWith("src/")),
    JSON.stringify({ dirRow, scoped }));
  await page.click("#at-scope-back");
  await page.waitForTimeout(120);
  const unscoped = await page.evaluate(() => ({ scopeHidden: document.getElementById("at-scope").hidden, rows: document.querySelectorAll('#body-at .chat-ref-row[data-pick="file"]').length }));
  check("「‹ 返回全部目录」清除收窄范围恢复整棵树", unscoped.scopeHidden && unscoped.rows >= 25, JSON.stringify(unscoped));

  await go("?scene=at-deep");
  await page.click('#body-at .chat-ref-row[data-pick="file"]');
  await page.waitForTimeout(140);
  const picked = await page.evaluate(() => ({
    popHidden: document.getElementById("pop-at").hidden,
    value: document.getElementById("chat-ta").value,
    focused: document.activeElement === document.getElementById("chat-ta"),
    expanded: document.getElementById("btn-at").getAttribute("aria-expanded"),
  }));
  check("@ 选中深层文件：引用写入输入区（@相对路径）且浮层关闭、回焦输入框、aria-expanded 复位",
    picked.popHidden && picked.value.includes("@src/modules/chat/Composer.tsx") && picked.focused && picked.expanded === "false", JSON.stringify(picked));

  /* ========== 5. ! 为任务清单中的每条任务指定 CLI ========== */
  await go("?scene=task-excl-tasks");
  const tasksStep = await page.evaluate(() => {
    const pop = document.getElementById("pop-excl");
    const rows = [...pop.querySelectorAll(".task-row")].map((e) => ({ task: e.getAttribute("data-task-choose"), num: e.querySelector(".task-num")?.textContent || "", text: e.querySelector(".task-main b")?.textContent || "", state: e.querySelector(".task-main span")?.textContent || "", assigned: e.querySelector(".task-assigned")?.textContent.trim() || null, label: e.getAttribute("aria-label") || "" }));
    return { open: !pop.hidden, title: document.getElementById("excl-title").textContent.trim(), sub: document.getElementById("excl-sub").textContent.trim(), rows, titles: pop.querySelectorAll(".chat-ref-group-title").length, expanded: document.getElementById("btn-excl").getAttribute("aria-expanded"), chips: document.querySelectorAll("#task-chips .chat-task-chip").length, role: pop.getAttribute("role"), aria: pop.getAttribute("aria-label") };
  });
  check("! 第一步（选择任务）：浮层列出当前会话任务清单 任务1/任务2/任务3（与任务 dock 同序同文、显示状态与已指定 CLI），无分组标题；可访问名称与 aria-expanded 完整；尚未指定时无 chip",
    tasksStep.open && tasksStep.title === "为任务指定 CLI" && tasksStep.sub === "选择要指定 CLI 的任务" && tasksStep.rows.length === 3 &&
    tasksStep.rows.map((r) => r.num).join(",") === "任务1,任务2,任务3" && tasksStep.rows[0].text === "检查预约创建幂等键校验" && tasksStep.rows[1].text === "补充退款回调幂等测试" && tasksStep.rows[2].text === "核对超时回滚后的库存快照一致性" &&
    tasksStep.rows.every((r) => r.state.includes("待处理") && r.assigned === null) && tasksStep.titles === 0 && tasksStep.chips === 0 && tasksStep.expanded === "true" && tasksStep.role === "dialog" && tasksStep.aria === "为任务指定 CLI",
    JSON.stringify(tasksStep));
  await shot("08-task-excl-step1-tasks-light.png");

  // 点任务1 → 第二步 CLI 列表（只列已配置的启用且已安装 CLI）
  await page.click('#pop-excl .task-row[data-task-choose="t1"]');
  await page.waitForTimeout(140);
  const clisStep = await page.evaluate(() => {
    const pop = document.getElementById("pop-excl");
    const rows = [...pop.querySelectorAll("[data-cli-choose]")].map((e) => ({ cli: e.getAttribute("data-cli-choose"), pressed: e.getAttribute("aria-pressed"), text: e.innerText.replace(/\n+/g, " | ").trim() }));
    return { title: document.getElementById("excl-title").textContent.trim(), sub: document.getElementById("excl-sub").textContent.trim(), rows, clear: pop.querySelector("[data-cli-clear]")?.innerText.replace(/\n+/g, " | ").trim() || "", back: Boolean(pop.querySelector('[data-excl-action="back"]')), groupTitles: pop.querySelectorAll(".chat-ref-group-title").length };
  });
  check("! 第二步（为任务1 选择 CLI）：标题为「任务1 · 选择 CLI」，列出已配置 CLI codex／claude／grok／mimo（含版本），另有「不指定（由主代理决定）」与返回任务列表；不出现未配置/未安装/已禁用 CLI",
    clisStep.title === "任务1 · 选择 CLI" && clisStep.sub.includes("检查预约创建幂等键校验") && clisStep.rows.length === 4 &&
    ["codex", "claude", "grok", "mimo"].every((id) => clisStep.rows.some((r) => r.cli === id && r.pressed === "false")) &&
    clisStep.rows.some((r) => r.text.includes("v0.1.0")) && clisStep.rows.some((r) => r.text.includes("v1.2.3")) &&
    !clisStep.rows.some((r) => /zcode|antigravity|未安装|已禁用/.test(r.text)) && clisStep.clear.includes("不指定") && clisStep.clear.includes("由平台主代理按实际情况决定") && clisStep.back && clisStep.groupTitles === 0,
    JSON.stringify(clisStep));
  await shot("09-task-excl-step2-clis-light.png");

  // 返回任务列表
  await page.click('#pop-excl [data-excl-action="back"]');
  await page.waitForTimeout(120);
  const backOk = await page.evaluate(() => ({ title: document.getElementById("excl-title").textContent.trim(), rows: document.querySelectorAll("#pop-excl .task-row").length }));
  check("「‹ 返回任务列表」回到第一步任务选择", backOk.title === "为任务指定 CLI" && backOk.rows === 3, JSON.stringify(backOk));

  // 交互：任务1 → codex；任务2 → claude；检查 chip、任务 dock 标记、回焦、不发送
  await page.click('#pop-excl .task-row[data-task-choose="t1"]');
  await page.waitForTimeout(100);
  await page.click('#pop-excl [data-cli-choose="codex"]');
  await page.waitForTimeout(160);
  const after1 = await page.evaluate(() => ({
    popHidden: document.getElementById("pop-excl").hidden,
    focused: document.activeElement === document.getElementById("chat-ta"),
    expanded: document.getElementById("btn-excl").getAttribute("aria-expanded"),
    chips: [...document.querySelectorAll("#task-chips .chat-task-chip")].map((c) => ({ task: c.getAttribute("data-chip-task"), cli: c.getAttribute("data-chip-cli"), text: c.innerText.replace(/\n+/g, " ").trim() })),
    badges: [...document.querySelectorAll("#todo-list li")].map((li) => (li.getAttribute("data-task-id") || "") + ":" + (li.getAttribute("data-assigned") || "-")),
    sent: Boolean(document.querySelector("#sent-stream [data-sent-directive]")),
    taValue: document.getElementById("chat-ta").value,
    toasts: window.__cr215.measure().toastCalls,
    toastHidden: window.__cr215.measure().toastHidden,
  }));
  check("为任务1 选定 codex：浮层关闭并回焦输入框、aria-expanded 复位；输入区出现可移除 chip「! 任务1 · 检查预约创建幂等键校验 → codex ×」；任务 dock 任务1 行显示 `! codex` 标记；未自动发送、未弹提示",
    after1.popHidden && after1.focused && after1.expanded === "false" && after1.chips.length === 1 && after1.chips[0].task === "t1" && after1.chips[0].cli === "codex" && after1.chips[0].text.includes("任务1") && after1.chips[0].text.includes("codex") &&
    after1.badges.join(",") === "t1:codex,t2:-,t3:-" && !after1.sent && after1.taValue === "" && after1.toasts === 0 && after1.toastHidden,
    JSON.stringify(after1));
  await shot("10-task-excl-assigned-task1-codex-light.png");

  // 任务2 → claude（不同任务不同 CLI）
  await page.click("#btn-excl");
  await page.waitForTimeout(120);
  await page.click('#pop-excl .task-row[data-task-choose="t2"]');
  await page.waitForTimeout(100);
  await page.click('#pop-excl [data-cli-choose="claude"]');
  await page.waitForTimeout(160);
  const after2 = await page.evaluate(() => ({
    chips: [...document.querySelectorAll("#task-chips .chat-task-chip")].map((c) => c.getAttribute("data-chip-task") + ":" + c.getAttribute("data-chip-cli")),
    badges: [...document.querySelectorAll("#todo-list li")].map((li) => (li.getAttribute("data-task-id") || "") + ":" + (li.getAttribute("data-assigned") || "-")),
    sessionRunner: window.__cr215.state().sessionRunner,
  }));
  check("不同任务可分别指定不同 CLI：任务2 选 claude 后输入区 chip 为 t1:codex、t2:claude，任务 dock 标记 t1:codex、t2:claude、t3 未指定；会话运行器保持平台主代理不变",
    after2.chips.join(",") === "t1:codex,t2:claude" && after2.badges.join(",") === "t1:codex,t2:claude,t3:-" && after2.sessionRunner === "platform",
    JSON.stringify(after2));
  await shot("11-task-excl-two-clis-chips-light.png");

  // 再次打开：第一步显示已指定标记；改任务1 为「不指定」→ 清除该任务指定
  await page.click("#btn-excl");
  await page.waitForTimeout(120);
  const reopen = await page.evaluate(() => [...document.querySelectorAll("#pop-excl .task-row")].map((e) => ({ task: e.getAttribute("data-task-choose"), assigned: e.querySelector(".task-assigned")?.textContent.trim() || null })));
  await page.click('#pop-excl .task-row[data-task-choose="t1"]');
  await page.waitForTimeout(100);
  const pressedInStep2 = await page.evaluate(() => ({ codex: document.querySelector('#pop-excl [data-cli-choose="codex"]')?.getAttribute("aria-pressed"), clear: document.querySelector("#pop-excl [data-cli-clear]")?.getAttribute("aria-pressed") }));
  await page.click("#pop-excl [data-cli-clear]");
  await page.waitForTimeout(160);
  const afterClear = await page.evaluate(() => ({
    chips: [...document.querySelectorAll("#task-chips .chat-task-chip")].map((c) => c.getAttribute("data-chip-task") + ":" + c.getAttribute("data-chip-cli")),
    badges: [...document.querySelectorAll("#todo-list li")].map((li) => (li.getAttribute("data-task-id") || "") + ":" + (li.getAttribute("data-assigned") || "-")),
    popHidden: document.getElementById("pop-excl").hidden,
  }));
  check("再次打开 ! 第一步显示任务1 已指定 codex、任务2 已指定 claude；第二步当前项 codex 打勾；选择「不指定」清除任务1 指定（chip 与 dock 标记同时移除），任务2 保留",
    reopen.length === 3 && reopen[0].assigned?.includes("codex") && reopen[1].assigned?.includes("claude") && reopen[2].assigned === null && pressedInStep2.codex === "true" && pressedInStep2.clear === "false" &&
    afterClear.chips.join(",") === "t2:claude" && afterClear.badges.join(",") === "t1:-,t2:claude,t3:-" && afterClear.popHidden,
    JSON.stringify({ reopen, pressedInStep2, afterClear }));

  // 点 chip × 清除任务2
  await page.click('#task-chips [data-chip-remove="t2"]');
  await page.waitForTimeout(140);
  const afterChipX = await page.evaluate(() => ({ chips: document.querySelectorAll("#task-chips .chat-task-chip").length, chipsHidden: document.getElementById("task-chips").hidden, badges: [...document.querySelectorAll("#todo-list li")].map((li) => (li.getAttribute("data-assigned") || "-")) }));
  check("点击 chip × 可清除该任务指定，任务 dock 标记同步消失；无指定时 chip 区隐藏",
    afterChipX.chips === 0 && afterChipX.chipsHidden && afterChipX.badges.join(",") === "-,-,-", JSON.stringify(afterChipX));

  /* ========== 6. ! 边界与输入触发 ========== */
  await go("?scene=task-excl-empty");
  const emptyTasks = await page.evaluate(() => {
    const pop = document.getElementById("pop-excl");
    return { taskRows: pop.querySelectorAll(".task-row").length, empty: pop.querySelector(".chat-ref-empty")?.textContent.trim() || "", panelHidden: document.getElementById("todo-panel").hidden, titles: pop.querySelectorAll(".chat-ref-group-title").length };
  });
  check("! 会话尚无任务：任务 dock 隐藏，浮层只显示「当前会话还没有任务；先让 AI 列出任务后再用 ! 指定」，不伪造任务、无分组标题",
    emptyTasks.taskRows === 0 && emptyTasks.empty === "当前会话还没有任务；先让 AI 列出任务后再用 ! 指定" && emptyTasks.panelHidden && emptyTasks.titles === 0, JSON.stringify(emptyTasks));
  await shot("12-task-excl-no-tasks-light.png");

  await go("?scene=task-excl-none");
  const noCli = await page.evaluate(() => {
    const pop = document.getElementById("pop-excl");
    return { cliRows: pop.querySelectorAll("[data-cli-choose]").length, empty: pop.querySelector(".chat-ref-empty")?.textContent.trim() || "", settings: pop.querySelector('[data-excl-action="settings"]')?.innerText.replace(/\n+/g, " | ").trim() || "", clearRows: pop.querySelectorAll("[data-cli-clear]").length };
  });
  check("! 未配置可用 CLI：第二步不列任何可选 CLI（含不指定项也不伪造可选），只提示「未配置可用 CLI」并给出「前往 CLI 配置管理（设置 → SDK 与 CLI）」入口",
    noCli.cliRows === 0 && noCli.empty === "未配置可用 CLI" && noCli.settings.includes("前往 CLI 配置管理") && noCli.settings.includes("设置 → SDK 与 CLI") && noCli.clearRows === 0, JSON.stringify(noCli));
  await shot("13-task-excl-no-cli-light.png");

  await go("?scene=task-excl-cli-main");
  const cliMain = await page.evaluate(() => {
    const pop = document.getElementById("pop-excl");
    return { taskRows: pop.querySelectorAll(".task-row").length, cliRows: pop.querySelectorAll("[data-cli-choose]").length, lock: pop.querySelector(".excl-lock")?.textContent.trim() || "", sub: document.getElementById("excl-sub").textContent.trim(), chips: document.querySelectorAll("#task-chips .chat-task-chip").length };
  });
  await page.evaluate(() => window.__cr215.chooseTask("t1"));
  await page.waitForTimeout(100);
  const cliMainAfter = await page.evaluate(() => ({ cliRows: document.querySelectorAll("#pop-excl [data-cli-choose]").length, assignments: Object.keys(window.__cr215.state().assignments).length }));
  check("! CLI 主会话（runner=cli）：浮层只显示「当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，不列任务/CLI、不记录指定",
    cliMain.taskRows === 0 && cliMain.cliRows === 0 && cliMain.lock.includes("当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话") && cliMain.chips === 0 && cliMainAfter.cliRows === 0 && cliMainAfter.assignments === 0,
    JSON.stringify({ cliMain, cliMainAfter }));
  await shot("14-task-excl-cli-main-light.png");

  // 输入框直接键入 ! 触发；句末感叹号不触发
  await go("?scene=closed");
  await page.evaluate(() => { window.__cr215.clearTaskCli("t1"); window.__cr215.clearTaskCli("t2"); });
  await page.click("#chat-ta");
  await page.keyboard.type("!");
  await page.waitForTimeout(180);
  const typedExcl = await page.evaluate(() => ({ open: !document.getElementById("pop-excl").hidden, expanded: document.getElementById("btn-excl").getAttribute("aria-expanded"), title: document.getElementById("excl-title").textContent.trim(), step: window.__cr215.state().exclStep }));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  const escExcl = await page.evaluate(() => ({ open: !document.getElementById("pop-excl").hidden, focused: document.activeElement === document.getElementById("chat-ta"), expanded: document.getElementById("btn-excl").getAttribute("aria-expanded") }));
  await page.evaluate(() => { const ta = document.getElementById("chat-ta"); ta.value = ""; ta.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.click("#chat-ta");
  await page.keyboard.type("完成了!");
  await page.waitForTimeout(180);
  const bangNoTrigger = await page.evaluate(() => ({ open: !document.getElementById("pop-excl").hidden, value: document.getElementById("chat-ta").value }));
  check("输入框行首键入 ! 打开任务 CLI 指定浮层（第一步），Escape 关闭并回焦输入框、aria-expanded 复位；句末感叹号「完成了!」不触发浮层",
    typedExcl.open && typedExcl.expanded === "true" && typedExcl.title === "为任务指定 CLI" && typedExcl.step === "tasks" && !escExcl.open && escExcl.focused && escExcl.expanded === "false" && !bangNoTrigger.open && bangNoTrigger.value === "完成了!",
    JSON.stringify({ typedExcl, escExcl, bangNoTrigger }));

  /* ========== 7. 发送：指令块 + 按任务派发子智能体（演示） ========== */
  await go("?scene=task-excl-sent");
  const sent = await page.evaluate(() => {
    const m = window.__cr215.measure();
    const reply = document.querySelector("#sent-stream [data-sent-reply]")?.textContent || "";
    const cards = [...document.querySelectorAll("#sent-stream .subagent-card")].map((c) => ({ cli: c.getAttribute("data-subagent-cli"), task: c.getAttribute("data-subagent-task"), state: c.getAttribute("data-subagent-state"), text: c.innerText.replace(/\n+/g, " ").trim() }));
    return {
      directive: m.sentDirective,
      reply,
      cards,
      userText: document.querySelector("#sent-stream .user-bubble")?.textContent || "",
      chips: m.chips.map((c) => c.taskId + ":" + c.cli),
      tasks: m.tasks.rows.map((r) => r.id + ":" + r.state + ":" + (r.assigned || "-")),
      assignments: m.assignments,
      toast: m.toastCalls,
    };
  });
  const expectedDirective = "[任务执行 CLI 指定]\n- 任务1「检查预约创建幂等键校验」：由 codex 执行\n- 任务2「补充退款回调幂等测试」：由 claude 执行";
  check("发送后：用户消息末尾附加 [任务执行 CLI 指定] 指令块（仅含仍待处理且已指定的 任务1→codex、任务2→claude，任务3 未指定不写入），输入区 chip 与任务 dock 标记保留",
    sent.directive === expectedDirective && sent.userText.includes("按任务清单推进，遇到问题随时汇报") && sent.chips.join(",") === "t1:codex,t2:claude" && sent.assignments.t1 === "codex" && sent.assignments.t2 === "claude" && !("t3" in sent.assignments) && sent.toast === 0,
    JSON.stringify({ sent, expectedDirective }));
  check("平台主代理按任务派发独立子智能体（演示）：任务1 由 codex、任务2 由 claude 各自一个子智能体且运行中，任务3 未指定不派发（由主代理按实际情况直接处理）；任务 dock 状态同步为任务1/任务2 进行中、任务3 待处理",
    sent.cards.length === 2 && sent.cards[0].cli === "codex" && sent.cards[0].task === "t1" && sent.cards[0].state === "running" && sent.cards[0].text.includes("检查预约创建幂等键校验") &&
    sent.cards[1].cli === "claude" && sent.cards[1].task === "t2" && sent.cards[1].state === "running" && sent.cards[1].text.includes("补充退款回调幂等测试") &&
    !sent.cards.some((c) => c.cli === "grok" || c.cli === "mimo") && sent.reply.includes("派发 2 个独立子智能体") && sent.reply.includes("任务1 由 codex 执行") && sent.reply.includes("任务2 由 claude 执行") && sent.reply.includes("任务3 未指定 CLI") &&
    sent.tasks.join(",") === "t1:running:codex,t2:running:claude,t3:pending:-",
    JSON.stringify(sent));
  await shot("15-task-excl-sent-directive-subagents-light.png");

  // 已完成任务不写入指令块
  await go("?scene=closed");
  await page.evaluate(() => { window.__cr215.setTaskState("t1", "completed"); window.__cr215.send("继续推进剩余任务"); });
  await page.waitForTimeout(140);
  const sentCompleted = await page.evaluate(() => {
    const m = window.__cr215.measure();
    return { directive: m.sentDirective, cards: m.sent.subagents.map((s) => s.task + ":" + s.cli + ":" + s.state), tasks: m.tasks.rows.map((r) => r.id + ":" + r.state) };
  });
  check("已完成任务不再写入指令块、不再派发：任务1 置为已完成后发送，指令块只含任务2→claude，只派发 1 个子智能体（任务2）；任务1 保留已完成状态",
    sentCompleted.directive === "[任务执行 CLI 指定]\n- 任务2「补充退款回调幂等测试」：由 claude 执行" && sentCompleted.cards.join(",") === "t2:claude:running" && sentCompleted.tasks.join(",") === "t1:completed,t2:running,t3:pending",
    JSON.stringify(sentCompleted));

  // 无任何指定：不附加指令块、不派发
  await go("?scene=closed");
  await page.evaluate(() => { window.__cr215.clearTaskCli("t1"); window.__cr215.clearTaskCli("t2"); window.__cr215.send("直接开始吧"); });
  await page.waitForTimeout(140);
  const sentNone = await page.evaluate(() => {
    const m = window.__cr215.measure();
    return { directive: m.sentDirective, cards: m.sent.subagents.length, reply: m.sent.reply, chips: m.chips.length };
  });
  check("无任何任务指定时发送：不附加指令块、不派发任何子智能体，由平台主代理按实际情况处理（回复说明任务未指定 CLI）",
    sentNone.directive === null && sentNone.cards === 0 && sentNone.reply.includes("未指定 CLI") && sentNone.chips === 0, JSON.stringify(sentNone));

  /* ========== 8. 几何：浮层与输入卡片同宽同左右边缘（CR-212 保持） ========== */
  const popCheck = async (scene, label) => {
    await go(`?scene=${scene}`);
    const m = await measure();
    const p = m.popover || {};
    return { label, deltaLeft: p.deltaLeft, deltaRight: p.deltaRight, deltaWidth: p.deltaWidth, cardWidth: p.cardWidth, width: p.width };
  };
  const popGeom = [];
  for (const [scene, label] of [["at-empty", "@空"], ["at-deep", "@深"], ["slash-empty", "/空"], ["slash-some", "/部分"], ["task-excl-tasks", "!任务"], ["task-excl-clis", "!CLI"]]) popGeom.push(await popCheck(scene, label));
  check("浮层几何（1440 宽档）：@／/／! 浮层与输入卡片 left/right/width 偏差均 ≤1px（CR-212 同宽保持）",
    popGeom.every((p) => Math.abs(p.deltaLeft) <= 1 && Math.abs(p.deltaRight) <= 1 && Math.abs(p.deltaWidth) <= 1),
    JSON.stringify(popGeom));

  await go("?scene=at-deep", 390, 844);
  const narrowAt = await measure();
  await go("?scene=task-excl-tasks", 390, 844);
  const narrowExcl = await measure();
  check("390×844 窄视口：@ 与 ! 浮层仍与卡片同宽（偏差 ≤1px）、无横向溢出、浮层内部无横向溢出",
    [narrowAt, narrowExcl].every((m) => m.popover && Math.abs(m.popover.deltaLeft) <= 1 && Math.abs(m.popover.deltaRight) <= 1 && Math.abs(m.popover.deltaWidth) <= 1 && !m.horizontalOverflow && !m.popBodyOverflowX),
    JSON.stringify({ narrowAt: narrowAt.popover, narrowExcl: narrowExcl.popover, docX: await docX() }));
  await shot("16-task-excl-narrow-390-light.png");

  await go("?scene=task-excl-clis", 1100, 700);
  const midExcl = await measure();
  check("1100×700 中档：! 浮层与卡片同宽（偏差 ≤1px）、无横向溢出",
    midExcl.popover && Math.abs(midExcl.popover.deltaLeft) <= 1 && Math.abs(midExcl.popover.deltaRight) <= 1 && Math.abs(midExcl.popover.deltaWidth) <= 1 && !midExcl.horizontalOverflow,
    JSON.stringify(midExcl.popover));

  /* ========== 9. UI-SCROLL-001 浮层列表动态显隐 ========== */
  await go("?scene=at-all");
  const scrollInit = await page.evaluate(() => {
    const body = document.getElementById("body-at");
    return { scrollable: body.scrollHeight > body.clientHeight, active: body.classList.contains("scrollbar-active"), color: getComputedStyle(body).scrollbarColor };
  });
  const bodyBox = await page.locator("#body-at").boundingBox();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + 40);
  await page.waitForTimeout(160);
  const hoverActive = await page.evaluate(() => document.getElementById("body-at").classList.contains("scrollbar-active"));
  await page.mouse.wheel(0, 180);
  await page.waitForTimeout(120);
  const scrollDuring = await page.evaluate(() => {
    const body = document.getElementById("body-at");
    return { active: body.classList.contains("scrollbar-active"), color: getComputedStyle(body).scrollbarColor, top: body.scrollTop };
  });
  await shot("17-at-list-scroll-active-light.png");
  await page.waitForTimeout(860);
  const scrollAfter = await page.evaluate(() => {
    const body = document.getElementById("body-at");
    return { active: body.classList.contains("scrollbar-active"), color: getComputedStyle(body).scrollbarColor };
  });
  check("UI-SCROLL-001 @ 浮层列表：可滚动、初始与悬停不显示、实滚显示（类 + scrollbar-color 变化）、停止 700ms 后隐藏复原",
    scrollInit.scrollable && !scrollInit.active && !hoverActive && scrollDuring.active && scrollDuring.top > 0 && scrollDuring.color !== scrollInit.color && !scrollAfter.active && scrollAfter.color === scrollInit.color,
    JSON.stringify({ scrollInit, hoverActive, scrollDuring, scrollAfter }));
  await shot("18-at-list-scroll-hidden-light.png");

  /* ========== 10. 主题、视口与异常 ========== */
  await go("?scene=task-excl-assigned&theme=dark");
  const darkAssigned = await measure();
  check("1440×900 深色：任务1→codex、任务2→claude 的输入区 chip 与任务 dock 标记可见、无横向溢出",
    darkAssigned.theme === "dark" && darkAssigned.chips.length === 2 && darkAssigned.chips[0].cli === "codex" && darkAssigned.chips[1].cli === "claude" &&
    darkAssigned.tasks.rows[0].badge === "!codex" && darkAssigned.tasks.rows[1].badge === "!claude" && darkAssigned.tasks.rows[2].badge === null && !darkAssigned.horizontalOverflow && (await docX()) === 0,
    JSON.stringify(darkAssigned));
  await shot("19-task-excl-assigned-dark.png");

  await go("?scene=at-empty&theme=dark");
  const darkAt = await measure();
  check("1440×900 深色 @ 空态：0 分组标题、只显示「没有匹配项」、无横向溢出",
    darkAt.theme === "dark" && darkAt.popover && darkAt.popover.groupTitles === 0 && darkAt.popover.emptyText === "没有匹配项" && !darkAt.horizontalOverflow,
    JSON.stringify(darkAt.popover));
  await shot("20-at-empty-dark.png");

  await go("?scene=task-excl-sent", 390, 844);
  const narrowSent = await measure();
  check("390×844 浅色发送后：指令块与 2 张子智能体卡可见、无横向溢出",
    narrowSent.sent && narrowSent.sent.subagents.length === 2 && narrowSent.sentDirective.includes("[任务执行 CLI 指定]") && (await docX()) === 0 && !narrowSent.horizontalOverflow,
    JSON.stringify({ docX: await docX(), overflow: narrowSent.horizontalOverflow }));
  await shot("21-task-excl-sent-390x844-light.png");

  check("全程 0 页面异常、0 控制台错误与 0 资源加载失败", pageErrors.length === 0, JSON.stringify(pageErrors));
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
const out = {
  designVersion: "UI-CR215-v2",
  executedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  pageErrors,
  hashes,
  results,
};
fs.writeFileSync(path.join(root, "docs/Test/cr215-design-results.json"), JSON.stringify(out, null, 2));
console.log(`CR-215 design checks: ${passed}/${results.length} passed, ${failed} failed, ${pageErrors.length} pageErrors`);
for (const r of results.filter((x) => !x.ok)) console.log("FAIL:", r.name, r.detail);
if (failed > 0) process.exit(1);