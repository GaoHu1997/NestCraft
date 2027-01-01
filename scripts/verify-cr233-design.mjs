import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";

const root = process.cwd();
const chrome = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const outputDir = path.join(root, "docs/Test/screenshots/cr233-design");
const profileDir = path.join(root, "docs/tmp", `cr233-cdp-${process.pid}`);
const port = 19333 + (process.pid % 400);
const publicEntry = path.join(root, "docs/UI/仿真原型UI.html");
const resourceRoot = path.join(root, "docs/UI/orchestration-cr232/v4.2");
const results = [];
const errors = [];
let chromeProcess;
let socket;
let sequence = 0;
const pending = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, pass, detail = "") {
  results.push({ name, pass: Boolean(pass), detail });
  if (!pass) errors.push(`${name}${detail ? `：${detail}` : ""}`);
}

async function waitFor(fn, timeout = 12000, interval = 100) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw lastError || new Error("等待超时");
}

function send(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error(`CDP ${method} 等待 10 秒超时`));
    }, 10000);
    pending.set(id, {
      resolve(value) {
        clearTimeout(timer);
        resolve(value);
      },
      reject(error) {
        clearTimeout(timer);
        reject(error);
      },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (response.exceptionDetails)
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result?.value;
}

async function navigate(query, viewport = { width: 1560, height: 980, deviceScaleFactor: 1, mobile: false }) {
  const target = `${pathToFileURL(path.join(resourceRoot, "index.html")).href}?${query}`;
  socket?.close();
  socket = null;
  pending.clear();
  const opened = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(target)}`,
    { method: "PUT" },
  );
  if (!opened.ok) throw new Error(`创建页面失败：${opened.status}`);
  const page = await opened.json();
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    if (message.id && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else waiter.resolve(message.result);
    }
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", viewport);
  await waitFor(async () => {
    const state = await evaluate(`(() => ({
      ready: document.readyState,
      internal: location.pathname.includes('/orchestration-cr232/v4.2/'),
      title: document.querySelector('#templateTitle')?.textContent || ''
    }))()`);
    return state.ready === "complete" && state.internal && state.title;
  });
  await sleep(180);
}

async function screenshot(name) {
  const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  await writeFile(path.join(outputDir, name), Buffer.from(shot.data, "base64"));
}

async function main() {
  await mkdir(outputDir, { recursive: true });
  await mkdir(path.dirname(profileDir), { recursive: true });
  const entryText = await readFile(publicEntry, "utf8");
  check(
    "唯一公开入口映射到 v4.2",
    entryText.includes("'orchestration-designer-cr232'] = 'orchestration-cr232/v4.2/index.html'"),
  );
  chromeProcess = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--remote-debugging-port=" + port,
      "--remote-allow-origins=*",
      "--user-data-dir=" + profileDir,
      "--window-size=1560,980",
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );

  await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const tabs = await response.json();
    return (
      tabs.find(
        (tab) =>
          tab.type === "page" &&
          tab.webSocketDebuggerUrl &&
          tab.url.includes("orchestration-cr232/v4.2"),
      ) || tabs.find((tab) => tab.type === "page" && tab.webSocketDebuggerUrl)
    );
  }, 15000);

  await navigate("template=forward&scene=forward-return");
  let state = await evaluate(`(() => ({
    title: document.querySelector('#templateTitle')?.textContent,
    tabs: [...document.querySelectorAll('[data-template]')].map(button => ({
      key: button.dataset.template,
      selected: button.getAttribute('aria-selected'),
      text: button.textContent.replace(/\\s+/g, ' ').trim()
    })),
    selectedEdge: document.querySelector('[data-edge].selected')?.dataset.edge,
    returnEdges: document.querySelectorAll('.return-edge').length,
    returnTag: document.querySelector('.return-edge .edge-tag')?.textContent.replace(/\\s+/g, ' ').trim(),
    inspector: document.querySelector('#inspector')?.textContent,
    save: document.querySelector('#save')?.textContent.replace(/\\s+/g, ' ').trim()
  }))()`);
  check("正向模板从唯一入口打开", state?.title === "正向开发");
  check("三套模板页签可见", state?.tabs?.length === 3 && state.tabs.every((item) => item.key && item.text));
  check("正向类型化退回边存在", state?.selectedEdge === "e-gate-return" && state.returnEdges === 1);
  check("退回标签展示字段表达式", /passed/.test(state?.returnTag || ""));
  check("退回条件在右栏配置", /退回条件/.test(state?.inspector || "") && /上游 JSON 字段/.test(state?.inspector || ""));
  check("模板保存入口文案明确", /保存模板/.test(state?.save || ""));
  await screenshot("verify-forward-light.png");

  await navigate("template=reverse&scene=reverse-host");
  state = await evaluate(`(() => ({
    title: document.querySelector('#templateTitle')?.textContent,
    revision: document.querySelector('#templateRevision')?.textContent,
    hostNodes: document.querySelectorAll('.host-node').length,
    hostOutput: document.querySelector('.host-mode-banner')?.textContent,
    ports: document.querySelectorAll('[data-host-port]').length,
    projection: document.querySelector('.projection-flow')?.textContent.replace(/\\s+/g, ' ').trim(),
    inspector: document.querySelector('#inspector')?.textContent,
    nodeCount: document.querySelectorAll('[data-node]').length,
    edgeCount: document.querySelectorAll('[data-edge]').length
  }))()`);
  check("逆向模板版本显示 reverse@9", state?.title === "逆向整理" && state.revision === "模板 v9");
  check("逆向模板包含专用宿主节点", state?.hostNodes >= 6 && state.nodeCount === 14 && state.edgeCount === 18);
  check("右栏明确区分模型原件与宿主投影", /宿主输出投影/.test(state?.inspector || "") && /模型原始交付/.test(state?.inspector || ""));
  check("宿主 JSON／文档／记忆端口可查看", state?.ports === 3 && /文档/.test(state?.inspector || "") && /运行分层记忆/.test(state?.inspector || ""));
  await screenshot("verify-reverse-host.png");

  const scrollState = await evaluate(`(() => {
    const target = document.querySelector('#inspectorBody');
    const overflow = target.scrollHeight > target.clientHeight;
    target.scrollTop = target.scrollHeight;
    target.dispatchEvent(new Event('scroll', { bubbles: true }));
    return { overflow, active: target.classList.contains('is-scrolling') };
  })()`);
  check("右栏是实际可滚动目标", scrollState?.overflow);
  check("实际滚动时显示滚动条状态", scrollState?.active);
  await screenshot("verify-scroll-active.png");
  await sleep(820);
  state = await evaluate(`document.querySelector('#inspectorBody')?.classList.contains('is-scrolling')`);
  check("停止滚动 700ms 后隐藏", state === false);
  await screenshot("verify-scroll-idle.png");

  await navigate("template=refactor&scene=refactor-host");
  state = await evaluate(`(() => ({
    title: document.querySelector('#templateTitle')?.textContent,
    revision: document.querySelector('#templateRevision')?.textContent,
    inspector: document.querySelector('#inspector')?.textContent,
    projection: document.querySelector('.projection-flow')?.textContent.replace(/\\s+/g, ' ').trim(),
    returnEdge: [...document.querySelectorAll('[data-edge]')].some(edge => edge.dataset.edge === 'e-gate-return')
  }))()`);
  check("重构前分析模板版本显示 v2", state?.title === "重构前重大问题分析" && state.revision === "模板 v2");
  check("评分节点显示宿主投影", /报告评分/.test(state?.inspector || "") && /continue/.test(state?.inspector || ""));
  check("评分投影来源为宿主校验事实", /宿主校验/.test(state?.projection || "") || /宿主封存/.test(state?.projection || ""));
  check("重构模板保留专用退回边", state?.returnEdge);
  await screenshot("verify-refactor-host.png");

  await navigate("template=refactor&scene=refactor-return");
  state = await evaluate(`(() => ({
    selectedEdge: document.querySelector('[data-edge].selected')?.dataset.edge,
    inspector: document.querySelector('#inspector')?.textContent,
    label: document.querySelector('.return-edge .edge-tag')?.textContent.replace(/\\s+/g, ' ').trim()
  }))()`);
  check("重构退回线可在线选择", state?.selectedEdge === "e-gate-return");
  check("重构退回条件引用 score_projection", /score_projection/.test(state?.inspector || "") && /continue/.test(state?.label || ""));
  check("退回次数和达到上限语义可见", /最多退回/.test(state?.inspector || "") && /保持原问题并继续/.test(state?.inspector || ""));
  await screenshot("verify-refactor-return.png");

  await navigate("template=forward&state=legacy");
  await waitFor(() => evaluate(`document.querySelector('#modal')?.open === true`));
  state = await evaluate(`(() => ({
    open: document.querySelector('#modal')?.open,
    text: document.querySelector('#modal')?.textContent.replace(/\\s+/g, ' ').trim(),
    status: document.querySelector('[data-template="forward"] em')?.textContent
  }))()`);
  check("旧模板显示待适配", state?.status === "待适配");
  check("适配前展示新旧差异", /旧编排/.test(state?.text || "") && /新编排/.test(state?.text || ""));
  check("适配不会直接保存", /放入草稿并预览/.test(state?.text || ""));
  await screenshot("verify-legacy-preview.png");
  await evaluate(`document.querySelector('#confirmLegacyAdapt')?.click()`);
  await sleep(120);
  state = await evaluate(`(() => ({
    modalOpen: document.querySelector('#modal')?.open,
    saveState: document.querySelector('#saveState')?.textContent,
    saveDisabled: document.querySelector('#save')?.disabled,
    builtinRevision: draft?.builtinRevision
  }))()`);
  check("确认适配后进入未保存草稿", state?.modalOpen === false && state.saveState === "未保存" && state.saveDisabled === false);
  check("适配标记写入草稿而非生效模板", state?.builtinRevision === 5);
  await screenshot("verify-legacy-draft.png");

  await navigate("template=forward&state=save-error");
  await evaluate(`(() => {
    mutate(() => { node('prepare').title = '理解需求与设计（保存失败样例）'; });
    render();
    document.querySelector('#save').click();
  })()`);
  await waitFor(() => evaluate(`document.querySelector('#modal')?.open === true`));
  state = await evaluate(`(() => ({
    text: document.querySelector('#modal')?.textContent.replace(/\\s+/g, ' ').trim(),
    dirty: document.querySelector('#saveState')?.textContent
  }))()`);
  check("保存失败保留未保存草稿", /保存失败/.test(state?.text || "") && state?.dirty === "未保存");
  await screenshot("verify-save-error.png");

  await navigate("template=reverse&scene=reverse-host&theme=dark");
  state = await evaluate(`(() => ({
    dark: document.body.classList.contains('dark'),
    title: document.querySelector('#templateTitle')?.textContent,
    canvasBackground: getComputedStyle(document.querySelector('.canvas')).backgroundColor,
    inspector: document.querySelector('#inspector')?.textContent.includes('宿主输出投影')
  }))()`);
  check("深色主题覆盖模板画布与宿主投影", state?.dark && state.title === "逆向整理" && state.inspector);
  await screenshot("verify-reverse-dark.png");

  await navigate(
    "template=forward",
    { width: 390, height: 844, deviceScaleFactor: 1, mobile: true },
  );
  state = await evaluate(`(() => {
    if (innerWidth <= 820) showPanel(false);
    const save = document.querySelector('#save')?.getBoundingClientRect();
    const strip = document.querySelector('.template-tabs');
    return {
      title: document.querySelector('#templateTitle')?.textContent,
      bodyClass: document.body.className,
      inspectorDisplay: getComputedStyle(document.querySelector('#inspector')).display,
      saveVisible: !!save && save.left >= 0 && save.right <= innerWidth && save.width > 0,
      templateOverflow: strip.scrollWidth > strip.clientWidth,
      returnEdges: document.querySelectorAll('.return-edge').length
    };
  })()`);
  check("390px 优先显示画布", state?.inspectorDisplay === "none" && state.returnEdges === 1);
  check("390px 保存入口仍在视口内", state?.saveVisible);
  check("390px 三模板通过横向滚动可达", state?.templateOverflow);
  await screenshot("verify-forward-mobile.png");

  const hashes = {};
  for (const file of ["index.html", "template-model.js", "templates.js", "templates.css"]) {
    hashes[file] = createHash("sha256")
      .update(await readFile(path.join(resourceRoot, file)))
      .digest("hex");
  }
  const record = {
    time: new Date().toISOString(),
    total: results.length,
    passed: results.filter((item) => item.pass).length,
    failed: results.filter((item) => !item.pass).length,
    results,
    errors,
    hashes,
    viewport: "1560×980 与 390×844；浅色与深色",
    scroll: {
      contract: "UI-SCROLL-001 / UI-CR049-v1",
      target: "#inspectorBody",
      hideAfterMs: 700,
      activeScreenshot: "docs/Test/screenshots/cr233-design/verify-scroll-active.png",
      idleScreenshot: "docs/Test/screenshots/cr233-design/verify-scroll-idle.png",
    },
    scope:
      "唯一公开入口的静态设计资源、三模板切换、宿主投影右栏、类型化退回线、旧模板预览、保存失败、深色、390px 与滚动动态；不连接业务、模型、数据库或 Tauri。",
  };
  await writeFile(
    path.join(root, "docs/Test/cr233-design-results.json"),
    JSON.stringify(record, null, 2),
    "utf8",
  );
  console.log(JSON.stringify({ total: record.total, passed: record.passed, failed: record.failed }));
  if (record.failed) process.exitCode = 1;
}

try {
  await main();
} finally {
  socket?.close();
  chromeProcess?.kill();
  await sleep(150);
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
}
