import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const playwrightModule = process.env.CR141_PLAYWRIGHT_MODULE ?? "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(playwrightModule);
const output = resolve(process.env.CR141_F011_OUTPUT ?? "docs/Test/cr141-f011/frontend");
const designRoot = resolve("docs/UI");
const origin = "http://cr141-f011.test";
const viewportCases = [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"], [390, 844, "dark"]];
const selection = process.argv.find(arg => arg.startsWith("--case="));
const cases = selection ? viewportCases.slice(Number(selection.slice(7)), Number(selection.slice(7)) + 1)
  : process.argv.includes("--smoke") ? viewportCases.slice(0, 1) : viewportCases;
const suffix = selection ? `-${selection.slice(7)}` : process.argv.includes("--smoke") ? "-smoke" : "";
const assets = new Map();
const files = ["src/modules/chat/ChatPanel.tsx", "src/modules/chat/ComposerApproval.tsx", "src/modules/chat/chat-approval.css",
  "src/modules/chat/chatApprovals.ts", "src/modules/chat/Composer.tsx", "src/modules/chat/MessageList.tsx", "src/modules/chat/HistoryBody.tsx", "src/modules/chat/sessionSelectionFence.ts",
  "src/components/scrollbar.ts", "src/theme/base.css", "src/api/index.ts", "scripts/cr141-f011-harness.tsx", "scripts/verify-cr141-f011-frontend.mjs",
  "docs/UI/chat-feedback-cr141/index.html", "docs/UI/chat-feedback-cr141/design.js", "docs/UI/chat-feedback-cr141/style.css",
  "docs/UI/文档/UI-CR049-滚动条按需显示.md", "docs/PRD/CR-049-滚动条仅在滚动时显示.md"];
const hashes = async () => Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
const originalHashes = await hashes();
await mkdir(output, { recursive: true });
const bundle = await build({ entryPoints: ["scripts/cr141-f011-harness.tsx"], alias: { "@": resolve("src") }, bundle: true, write: false,
  outdir: "docs/tmp/cr141-f011-bundle", format: "esm", platform: "browser", target: "chrome105", jsx: "automatic", logLevel: "warning" });
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
for (const file of bundle.outputFiles) {
  const ext = extname(file.path);
  assets.set(`/fixture${ext}`, { body: Buffer.from(file.contents), contentType: types[ext] });
}
assets.set("/app", { contentType: types[".html"], body: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' });
const browser = await chromium.launch({ executablePath: process.env.CR141_CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const browserVersion = browser.version();
const results = [], screenshots = [], errors = [];
const prompt = "调用 Codex、Claude Code 和 Grok 各生成一个随机数，只返回结果。";
const draftText = "保留这段尚未发送的草稿";

try {
  for (const [width, height, theme] of cases) {
    const environment = { width, height, theme };
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(15000);
    let activeCase = "启动";
    page.on("pageerror", error => errors.push({ ...environment, activeCase, error: error.message }));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const asset = assets.get(url.pathname);
      if (asset) return route.fulfill(asset);
      const requested = decodeURIComponent(url.pathname);
      const root = requested.startsWith("/design/") ? designRoot : requested.startsWith("/ui/") ? resolve("public") : null;
      if (!root) return route.abort();
      const file = resolve(root, `.${root === designRoot ? requested.slice("/design".length) : requested}`);
      if (!file.startsWith(`${root}${sep}`)) return route.abort();
      try { return await route.fulfill({ contentType: types[extname(file)], body: await readFile(file) }); }
      catch { return route.abort(); }
    });
    const screenshot = async (name, target = page) => {
      const file = `${width}-${theme}-${name}${suffix}.png`;
      await target.screenshot({ path: join(output, file), animations: "disabled" });
      screenshots.push({ ...environment, name, file });
    };
    const check = async (name, run) => {
      activeCase = name;
      try {
        await run(); results.push({ ...environment, name, passed: true });
      } catch (error) {
        results.push({ ...environment, name, passed: false, error: error.message });
        console.error(`${width}/${theme}/${name}: ${error.message}`);
        await screenshot(`failure-${results.length}`).catch(() => {});
      }
    };
    const call = (name, ...args) => page.evaluate(([method, values]) => window.__cr141F011[method](...values), [name, args]);
    const state = () => call("state");
    const shownSession = id => page.evaluate(id => window.__cr141F011.controller().sessions.find(row => row.id === id), id);
    const showAll = () => page.evaluate(() => window.__cr141F011.controller().showAll());
    const waitForReply = key => page.waitForFunction(key => window.__cr141F011.state().heldReplies.includes(key), key);
    const waitForTitle = (id, title) => page.waitForFunction(([id, title]) => window.__cr141F011.controller().sessions.find(row => row.id === id)?.title === title, [id, title]);
    const approval = page.locator(".chat-composer-approval");
    const draft = page.locator("textarea.chat-ta");
    const messages = page.locator(".chat-msgs");
    const allow = () => approval.getByRole("button", { name: "允许一次" }).click();
    const deny = () => approval.getByRole("button", { name: "拒绝" }).click();
    let ids;
    const boot = async () => {
      await page.goto(`${origin}/app?theme=${theme}`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForFunction(() => window.__cr141F011?.controller()?.currentId === window.__cr141F011?.mainId);
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      ids = await page.evaluate(() => ({ main: window.__cr141F011.mainId, other: window.__cr141F011.otherId }));
    };
    const begin = async (text = prompt) => {
      await draft.fill(text);
      await page.getByRole("button", { name: "发送", exact: true }).click();
      await page.waitForFunction(id => window.__cr141F011.state().busy.includes(id), ids.main);
      await page.waitForFunction(() => document.querySelector("textarea.chat-ta").value === "");
    };
    const verifyDraft = () => draft.evaluate(input => ({ value: input.value, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, focused: document.activeElement === input, sameNode: input === window.__cr141Input }));
    const markDraft = async (text = draftText) => {
      await draft.fill(text);
      await draft.evaluate(input => { input.focus(); input.setSelectionRange(2, 8, "backward"); window.__cr141Input = input; });
    };
    const scrollState = target => target.evaluate(el => ({ top: el.scrollTop, width: el.clientWidth, active: el.classList.contains("scrollbar-active"),
      color: getComputedStyle(el).scrollbarColor }));
    const scrollEvidence = async (target, prefix) => {
      await target.evaluate(el => { el.scrollTop = 0; });
      await target.hover(); await delay(730);
      const idle = await scrollState(target);
      assert.equal(idle.active, false);
      await screenshot(`${prefix}-idle`, target);
      await page.mouse.wheel(0, 65);
      await delay(215);
      const first = await scrollState(target);
      assert.ok(first.active && first.top > 0 && first.width === idle.width);
      assert.notEqual(first.color, idle.color);
      await screenshot(`${prefix}-scrolling`, target);
      await page.mouse.wheel(0, 45);
      await delay(260);
      assert.ok((await scrollState(target)).active);
      await screenshot(`${prefix}-continuous`, target);
      await delay(525);
      const stopped = await scrollState(target);
      assert.ok(!stopped.active && stopped.top >= first.top && stopped.width === idle.width);
      assert.equal(stopped.color, idle.color);
      await screenshot(`${prefix}-stopped`, target);
    };

    await check("原请求按顺序结算，提交中可停并保留反向选区", async () => {
      await boot(); await begin(); await markDraft();
      const before = await verifyDraft();
      const beforeBox = await page.locator(".chat-composer-input").boundingBox();
      const first = await call("request", "first");
      await call("request", "second"); await call("request", "first");
      await approval.waitFor();
      assert.equal(await approval.count(), 1);
      assert.match(await approval.innerText(), /共 2 项待审/);
      assert.match(await approval.innerText(), /Grok.*生成随机数/);
      assert.ok(await draft.isHidden());
      assert.equal(await page.locator("[aria-modal='true']:visible, dialog[open]").count(), 0);
      assert.equal(await page.locator(".chat-msgs .chat-composer-approval").count(), 0);
      assert.equal(Math.round((await approval.boundingBox()).width), Math.round(beforeBox.width));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await screenshot("approval");
      await scrollEvidence(approval.locator("pre"), "approval-parameters");
      assert.equal((await scrollState(messages)).active, false);
      await call("hold", true); await allow();
      await approval.getByText("提交中，原调用继续等待。").waitFor();
      assert.ok(await approval.getByRole("button", { name: "允许一次" }).isDisabled());
      assert.ok(await approval.getByRole("button", { name: "拒绝" }).isDisabled());
      assert.ok(await approval.getByRole("button", { name: "停止任务" }).isEnabled());
      assert.ok((await state()).busy.includes(ids.main));
      await screenshot("approval-submitting");
      await call("emit", ids.main, { ...first, type: "approvalSettled", status: "denied", generation: 7 });
      assert.equal(await approval.getAttribute("data-approval-request"), "first");
      await call("release", "first");
      await page.locator('[data-approval-request="second"]').waitFor();
      await call("hold", false); await deny(); await approval.waitFor({ state: "hidden" });
      assert.deepEqual(await verifyDraft(), before);
      const decisions = (await state()).calls.filter(row => row.command === "chat_approve_tool");
      assert.equal(decisions.length, 2);
      assert.deepEqual(decisions.map(row => [row.args.requestId, row.args.decision, row.args.sessionId, row.args.turnId, row.args.toolId]), [
        ["first", "allowOnce", ids.main, first.turnId, first.toolId], ["second", "deny", ids.main, first.turnId, "tool-second"],
      ]);
      await messages.getByText("你拒绝了本次操作，操作未执行", { exact: false }).waitFor();
      await call("finish");
      await messages.getByText("已取得并核对本次随机数：47。").waitFor();
      await screenshot("approval-settled");
    });

    await check("服务器审批定位原会话、携带原操作标识且可重试提交", async () => {
      const longDraft = Array.from({ length: 22 }, (_, i) => `${draftText} ${i + 1}`).join("\n");
      await boot(); await begin("检查演示主机的 Docker 容器状态。"); await markDraft(longDraft);
      const before = await verifyDraft();
      const size = await draft.evaluate(input => input.clientHeight);
      await call("open", ids.other);
      await page.waitForFunction(id => window.__cr141F011.state().currentId === id, ids.other);
      const request = await call("request", "server", { source: "server", agentId: null, generation: null, agentTask: null,
        toolName: "ssh_exec", toolTitle: "服务器命令审批", inputJson: JSON.stringify({
          target: { name: "演示主机", host: "192.0.2.10", port: 22, username: "", hostId: "fixture-host" },
          command: "docker ps --format '{{.Names}} {{.Status}}'\n\n" + Array.from({ length: 9 }, (_, i) => `审阅上下文 ${i + 1}：只读查询，不改动服务器。`).join("\n"),
        }) });
      assert.equal(await approval.count(), 0);
      assert.equal(await draft.inputValue(), "另一会话草稿");
      await page.getByRole("button", { name: "查看待审批会话" }).click();
      await approval.waitFor();
      await page.waitForFunction(id => window.__cr141F011.state().currentId === id, ids.main);
      assert.match(await approval.innerText(), /等待服务器操作审批.*docker ps/s);
      assert.match(await approval.locator(".chat-composer-approval-source").innerText(), /演示主机 · 192\.0\.2\.10 · 本次连接 · 仅本条命令/);
      assert.ok(!(await approval.locator("pre").innerText()).includes("hostId"));
      assert.equal(await page.locator("[aria-modal='true']:visible, dialog[open]").count(), 0);
      await screenshot("approval-server");
      await call("rejectOnce", "server"); await allow();
      await approval.getByRole("alert").getByText(/合成回执暂时无法提交/).waitFor();
      assert.ok(await approval.getByRole("button", { name: "允许一次" }).isEnabled());
      assert.ok((await state()).busy.includes(ids.main));
      await allow(); await approval.waitFor({ state: "hidden" });
      assert.deepEqual({ ...await verifyDraft(), focused: true }, before);
      assert.equal(await draft.evaluate(input => input.clientHeight), size);
      const decisions = (await state()).calls.filter(row => row.command === "server_decide_approval");
      assert.equal(decisions.length, 2);
      assert.deepEqual(decisions[1].args, { requestId: "server", decision: "approve", sessionId: ids.main, turnId: request.turnId, toolId: request.toolId });
      assert.equal((await state()).calls.filter(row => row.command === "chat_approve_tool").length, 0);
      await call("finish"); await messages.getByText("已取得并核对本次随机数：47。").waitFor();
      await call("remount");
      await page.waitForFunction(id => window.__cr141F011.state().currentId === id, ids.main);
      await messages.getByText(/已允许一次，原调用继续执行/).waitFor();
      assert.equal(await approval.count(), 0);
    });

    await check("重开正在运行的会话仍能取到第二条审批与终态", async () => {
      await boot(); await begin(); await markDraft();
      await call("request", "restore-first"); await approval.waitFor();
      await call("remount");
      await page.locator('[data-approval-request="restore-first"]').waitFor();
      await allow();
      await call("request", "restore-second");
      await page.locator('[data-approval-request="restore-second"]').waitFor();
      assert.ok((await state()).busy.includes(ids.main));
      await deny();
      await approval.waitFor({ state: "hidden" });
      assert.equal(await draft.inputValue(), draftText);
      await call("finish");
      await messages.getByText("已取得并核对本次随机数：47。").waitFor();
      assert.equal((await state()).calls.filter(row => row.command === "chat_approve_tool").length, 2);
    });

    await check("过期、缺身份、停止期间的迟到决定分别结算", async () => {
      await boot(); await begin();
      const invalid = await call("request", "wrong-session", { sessionId: ids.other });
      await call("emit", ids.main, { ...invalid, requestId: "missing", sessionId: undefined });
      assert.equal(await approval.count(), 0);
      await messages.getByText(/审批通知未送达/).waitFor();
      await call("request", "expired", { expiresAt: Date.now() + 200 });
      await approval.getByText(/审批有效期已过/).waitFor();
      assert.ok(await approval.getByRole("button", { name: "允许一次" }).isDisabled());
      await call("settle", "expired", "expired"); await approval.waitFor({ state: "hidden" });
      await call("request", "stop"); await call("hold", true); await allow();
      await approval.getByText(/提交中/).waitFor();
      await call("deferAbort");
      await approval.getByRole("button", { name: "停止任务" }).click();
      await approval.waitFor({ state: "hidden" });
      await call("settle", "stop", "cancelled");
      await call("release", "stop");
      await messages.getByText(/未执行的操作已取消/).waitFor();
      assert.equal((await state()).busy.length, 0);
      assert.equal((await state()).approvals.find(row => row.requestId === "stop").status, "cancelled");
      assert.equal((await state()).calls.filter(row => row.command === "chat_approve_tool").length, 1);
    });

    await check("首条消息接收后历史行立即显示标题", async () => {
      await boot();
      const firstQuestion = "项目切换后，为什么历史会话加载这么慢？";
      const generatedTitle = "项目切换后的历史会话加载";
      await call("firstTitle", generatedTitle);
      await begin(firstQuestion);
      await waitForTitle(ids.main, generatedTitle);
      if (width <= 960) await page.getByRole("button", { name: "历史抽屉" }).click();
      await page.getByText(generatedTitle, { exact: true }).first().waitFor();
      assert.equal((await state()).busy.includes(ids.main), true);
      assert.equal(await messages.getByText("已取得并核对本次随机数：47。").count(), 0);
      assert.equal((await state()).calls.filter(row => row.command === "chat_session_generate_title").length, 0);
      await screenshot("title-first-accepted");
      if (width <= 960) await page.getByRole("button", { name: "历史抽屉" }).click();
      await messages.getByText(firstQuestion, { exact: true }).waitFor();
      await call("finish", ids.main, "合成回复失败");
      await messages.locator(".chat-error-strip-desc").filter({ hasText: "合成回复失败" }).waitFor();
      assert.equal((await shownSession(ids.main)).title, generatedTitle);
    });

    await check("后台模型标题单行替换与人工改名保护", async () => {
      await boot();
      await call("firstTitle", "项目切换后的历史会话加载");
      await begin("项目切换后，为什么历史会话加载这么慢？");
      await waitForTitle(ids.main, "项目切换后的历史会话加载");
      await markDraft("保留模型标题生成期间的输入草稿");
      const before = await verifyDraft();
      const active = (await state()).currentId;
      await call("sidecarTitle", ids.main, "优化跨项目历史会话加载");
      await waitForTitle(ids.main, "优化跨项目历史会话加载");
      assert.deepEqual(await verifyDraft(), before);
      assert.equal((await state()).currentId, active);
      await call("emit", ids.main, { type: "turnAccepted", userMessageId: "late", generatedTitle: "旧的本地标题" });
      assert.equal((await shownSession(ids.main)).title, "优化跨项目历史会话加载");
      await screenshot("sidecar-generated");
      await call("holdReply", `get:${ids.main}`);
      await call("sidecarTitle", ids.main, "迟到模型结果");
      await waitForReply(`get:${ids.main}`);
      await call("rename", ids.main, "我的人工标题");
      await waitForTitle(ids.main, "我的人工标题");
      await call("releaseReply", `get:${ids.main}`);
      await delay(100);
      assert.equal((await shownSession(ids.main)).title, "我的人工标题");
      await call("sidecarTitle", ids.main, "伪造的迟到事件正文", true);
      await delay(100);
      assert.equal((await shownSession(ids.main)).title, "我的人工标题");
      await call("finish");
    });

    await check("后台补齐刷新已加载的历史行并保护较新名称", async () => {
      await boot();
      await call("patchSession", ids.other, { title: "待生成任务标题" });
      await showAll();
      await waitForTitle(ids.other, "待生成任务标题");
      await call("holdReply", `get:${ids.other}`);
      await call("backfillTitle", ids.other, "检查历史会话加载");
      await waitForReply(`get:${ids.other}`);
      await call("rename", ids.other, "我的历史记录");
      await waitForTitle(ids.other, "我的历史记录");
      await call("releaseReply", `get:${ids.other}`);
      assert.equal((await shownSession(ids.other)).title, "我的历史记录");
      await call("sidecarTitle", ids.main, "检查历史会话加载");
      await waitForTitle(ids.main, "检查历史会话加载");
      if (width <= 960) await page.getByRole("button", { name: "历史抽屉" }).click();
      await page.getByText("检查历史会话加载", { exact: true }).first().waitFor();
      await screenshot("title-history-backfilled");
    });

    await check("自动标题保留原文且迟到结果不覆盖手动名称", async () => {
      await boot(); await call("title", "deferred"); await begin(); await call("finish");
      await messages.getByText("已取得并核对本次随机数：47。").waitFor();
      await page.waitForFunction(() => window.__cr141F011.state().titlePending === 1);
      await call("rename", ids.main, "我保存的任务名称");
      await page.waitForFunction(id => window.__cr141F011.state().sessions.find(row => row.id === id)?.title === "我保存的任务名称", ids.main);
      await call("open", ids.other); await page.waitForFunction(id => window.__cr141F011.state().currentId === id, ids.other);
      await call("resolveTitle", "三个 CLI 分别生成随机数", true);
      await call("open", ids.main); await page.waitForFunction(id => window.__cr141F011.state().currentId === id, ids.main);
      await messages.getByText(prompt, { exact: true }).waitFor();
      assert.equal(await page.evaluate(id => window.__cr141F011.controller().sessions.find(row => row.id === id).title, ids.main), "我保存的任务名称");
      assert.equal((await state()).sessions.find(row => row.id === ids.other).title, "另一项任务");
      await screenshot("title-manual");
      await boot(); await call("title", "failure"); await begin(); await call("finish");
      await messages.getByText("已取得并核对本次随机数：47。").waitFor();
      await page.getByText(/任务标题暂未生成：合成标题保存失败/).waitFor();
      assert.equal((await state()).calls.filter(row => row.command === "chat_send").length, 1);
      await boot(); await begin(); await call("finish");
      await page.waitForFunction(id => window.__cr141F011.controller().sessions.find(row => row.id === id)?.title === "生成随机数", ids.main);
      assert.equal((await state()).calls.filter(row => row.command === "chat_send").length, 1);
      await screenshot("title-automatic");
    });

    await check("旧分页保留确认标题，新鲜读取可刷新其余字段与外部名称", async () => {
      await boot();
      await call("patchSession", ids.other, { unread: "success" });
      await call("holdReply", "page"); await showAll(); await waitForReply("page");
      await call("rename", ids.main, "我手动保存的标题");
      await waitForTitle(ids.main, "我手动保存的标题");
      await call("releaseReply", "page");
      await page.waitForFunction(() => window.__cr141F011.controller().loading === "idle");
      assert.equal((await shownSession(ids.main)).title, "我手动保存的标题");
      assert.equal((await shownSession(ids.other)).title, "另一项任务");
      assert.equal((await shownSession(ids.other)).unread, "success");
      await screenshot("title-stale-page-protected");

      await call("patchSession", ids.main, { title: "宿主更新的名称" });
      await call("holdReply", "page"); await showAll(); await waitForReply("page");
      await call("failRename", ids.main);
      await call("rename", ids.main, "未保存的名称");
      await page.getByText(/合成名称保存失败/).waitFor();
      assert.equal((await shownSession(ids.main)).title, "我手动保存的标题");
      await call("releaseReply", "page");
      await waitForTitle(ids.main, "宿主更新的名称");

      await call("patchSession", ids.main, { title: "更早的分页名称" });
      await call("holdReply", "page"); await showAll(); await waitForReply("page");
      await call("rename", ids.main, "宿主更新的名称");
      await page.waitForFunction(id => window.__cr141F011.state().sessions.find(row => row.id === id)?.title === "宿主更新的名称", ids.main);
      await call("releaseReply", "page");
      await page.waitForFunction(() => window.__cr141F011.controller().loading === "idle");
      assert.equal((await shownSession(ids.main)).title, "宿主更新的名称");

      await call("holdReply", `rename:${ids.main}`);
      await call("rename", ids.main, "先保存的名称"); await waitForReply(`rename:${ids.main}`);
      await call("rename", ids.main, "后保存的名称");
      await waitForTitle(ids.main, "后保存的名称");
      await call("releaseReply", `rename:${ids.main}`);
      assert.equal((await shownSession(ids.main)).title, "后保存的名称");
    });

    await check("轮次读取与清除未读的迟到响应保留手动名称", async () => {
      await boot(); await begin();
      await call("holdReply", `get:${ids.main}`);
      await call("holdReply", `unread:${ids.main}`);
      await call("finish");
      await waitForReply(`get:${ids.main}`);
      await call("rename", ids.main, "整理轮次结果");
      await waitForTitle(ids.main, "整理轮次结果");
      await call("releaseReply", `get:${ids.main}`);
      await waitForReply(`unread:${ids.main}`);
      assert.equal((await shownSession(ids.main)).title, "整理轮次结果");
      await call("rename", ids.main, "核对轮次结果");
      await waitForTitle(ids.main, "核对轮次结果");
      await call("releaseReply", `unread:${ids.main}`);
      await page.waitForFunction(id => !window.__cr141F011.controller().runningIds.includes(id), ids.main);
      assert.equal((await shownSession(ids.main)).title, "核对轮次结果");
      assert.equal((await shownSession(ids.main)).unread, null);
      assert.equal((await state()).calls.filter(row => row.command === "chat_session_generate_title").length, 0);
      await messages.getByText(prompt, { exact: true }).waitFor();
    });

    await check("派发前读取及自动摘要后的旧分页不能倒退标题", async () => {
      await boot(); await call("holdReply", `get:${ids.main}`);
      await draft.fill(prompt); await page.getByRole("button", { name: "发送", exact: true }).click();
      await waitForReply(`get:${ids.main}`);
      await call("rename", ids.main, "派发期间保存的名称");
      await waitForTitle(ids.main, "派发期间保存的名称");
      await call("releaseReply", `get:${ids.main}`);
      await page.waitForFunction(id => window.__cr141F011.state().busy.includes(id), ids.main);
      assert.equal((await shownSession(ids.main)).title, "派发期间保存的名称");
      await call("finish");
      await page.waitForFunction(id => !window.__cr141F011.controller().runningIds.includes(id), ids.main);

      await boot(); await call("title", "deferred"); await begin(); await call("finish");
      await page.waitForFunction(() => window.__cr141F011.state().titlePending === 1);
      await call("holdReply", "page"); await showAll(); await waitForReply("page");
      await call("resolveTitle", "三个 CLI 分别生成随机数");
      await waitForTitle(ids.main, "三个 CLI 分别生成随机数");
      await call("releaseReply", "page");
      await page.waitForFunction(() => window.__cr141F011.controller().loading === "idle");
      assert.equal((await shownSession(ids.main)).title, "三个 CLI 分别生成随机数");
      assert.equal((await shownSession(ids.other)).title, "另一项任务");
    });

    await check("原生滚动不改变草稿、选区及容器宽度", async () => {
      await boot(); await begin();
      await call("longMessages", 60);
      await page.waitForFunction(() => document.querySelector(".chat-msgs").scrollHeight > document.querySelector(".chat-msgs").clientHeight + 140);
      await markDraft(Array.from({ length: 24 }, (_, i) => `未发送的合成草稿第 ${i + 1} 行`).join("\n"));
      const previous = await verifyDraft();
      await scrollEvidence(draft, "textarea");
      assert.deepEqual(await verifyDraft(), previous);
      await scrollEvidence(messages, "messages");
      assert.deepEqual(await verifyDraft(), previous);
    });

    await check("采用原型与正式审批卡同视口主题截图", async () => {
      for (const scene of ["pending", "server-pending", "title", "title-sidecar"]) {
        await page.goto(`${origin}/design/${encodeURIComponent("仿真原型UI.html")}?design=chat-feedback-cr141&scene=${scene}&theme=${theme}`, { waitUntil: "commit", timeout: 30000 });
        await page.waitForFunction(scene => document.documentElement.dataset.theme && window.cr141Design?.getState().scenario === scene, scene);
        await screenshot(`design-${scene}`);
        if (scene === "pending") await scrollEvidence(page.locator("#approval-slot pre"), "design-approval-parameters");
      }
    });

    await check("补齐后的历史列表按需显示滚动条", async () => {
      await boot(); await call("longHistory");
      await waitForTitle("history-35", "历史会话 35");
      if (width <= 960) await page.getByRole("button", { name: "历史抽屉" }).click();
      await call("backfillTitle", ids.main, "检查历史会话加载");
      await waitForTitle(ids.main, "检查历史会话加载");
      const history = page.locator(".chat-history-list:visible");
      const before = await draft.inputValue();
      await scrollEvidence(history, "title-history-software");
      const position = await history.evaluate(el => ({top:el.scrollTop,width:el.clientWidth}));
      await call("sidecarTitle", ids.main, "后台模型替换后的历史名称");
      await waitForTitle(ids.main, "后台模型替换后的历史名称");
      assert.deepEqual(await history.evaluate(el => ({top:el.scrollTop,width:el.clientWidth})),position);
      assert.equal(await messages.evaluate(el => el.classList.contains("scrollbar-active")), false);
      assert.equal(await draft.inputValue(), before);

      await page.goto(`${origin}/design/${encodeURIComponent("仿真原型UI.html")}?design=chat-feedback-cr141&scene=title-sidecar&theme=${theme}`);
      await page.selectOption("#sidecar-title-mode", "fallback");
      if (width <= 960) await page.click("#title-drawer");
      await page.click("#title-many");
      await scrollEvidence(page.locator(".review-history-list"), "title-history-design");
      const designHistory = page.locator(".review-history-list");
      const designPosition = await designHistory.evaluate(el => ({top:el.scrollTop,width:el.clientWidth}));
      await page.evaluate(() => document.querySelector("#sidecar-late-title").click());
      assert.deepEqual(await designHistory.evaluate(el => ({top:el.scrollTop,width:el.clientWidth})),designPosition);
      assert.equal(await page.locator("#messages").evaluate(el => el.classList.contains("scrollbar-active")), false);
    });
    await page.close();
  }
} finally {
  await browser.close();
  const finalHashes = await hashes();
  await writeFile(join(output, `results${suffix}.json`), `${JSON.stringify({ date: new Date().toISOString(), browserVersion, originalHashes, finalHashes, results, screenshots, errors }, null, 2)}\n`);
}
const passed = results.filter(row => row.passed).length;
console.log(`FEAT-011 正式组件 ${passed}/${results.length} 走查通过，${errors.length} 项页面异常。`);
if (passed !== results.length || errors.length) process.exitCode = 1;
