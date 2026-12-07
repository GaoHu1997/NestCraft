// CR-128 设计原型自动化验证与截图脚本：顶部窗口标签页移至 Logo 旁、移除面包屑、双向下折叠按钮与 UI-SCROLL-001 动态验证。
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const OUT = "docs/Test/screenshots/cr128-design";
await mkdir(OUT, { recursive: true });

const BROWSER_CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const browserExe = BROWSER_CANDIDATES.find(p => existsSync(p));
if (!browserExe) throw new Error("No Chromium browser found");

const profile = await mkdtemp(join(tmpdir(), "cr128-"));
const browser = spawn(browserExe, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--disable-background-networking",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "about:blank",
], { stdio: "ignore", windowsHide: true });

let ws, seq = 0;
const pending = new Map();
const errors = [];
const assertions = [];

function check(name, pass, detail) {
  assertions.push({ name, pass: Boolean(pass), detail });
  if (!pass) console.error("FAIL:", name, detail);
}

try {
  let port;
  for (let i = 0; i < 120 && !port; i++) {
    try {
      port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
    } catch {
      await delay(100);
    }
  }
  if (!port) throw new Error("DevToolsActivePort not ready");
  const versionInfo = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(pages.find(x => x.type === "page").webSocketDebuggerUrl);
  ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    }
    if (m.method === "Runtime.exceptionThrown") {
      errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    }
  });
  await new Promise((r, j) => {
    ws.addEventListener("open", r, { once: true });
    ws.addEventListener("error", j, { once: true });
  });

  const cdp = (method, params = {}) => new Promise((r, j) => {
    const id = ++seq;
    const t = setTimeout(() => j(new Error(method + " timeout")), 20000);
    pending.set(id, m => {
      clearTimeout(t);
      m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  };
  const frame = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  const wait = async expr => {
    for (let i = 0; i < 400; i++) {
      if (await js(expr)) return;
      await delay(80);
    }
    throw new Error("timeout waiting for " + expr);
  };
  const shot = async (name, clip) => {
    await frame();
    const r = await cdp("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    const file = join(OUT, name + ".png");
    await writeFile(file, Buffer.from(r.data, "base64"));
    return file;
  };

  await cdp("Runtime.enable");
  await cdp("Page.enable");

  const entryUrl = pathToFileURL(join(process.cwd(), "docs/UI/仿真原型UI.html")).href;

  // ========== 场景 1：仅首页（1440×900 浅色） ==========
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: entryUrl });
  await wait('document.readyState === "complete" && !!window.UI && !!window.CR128TopTabs');
  await delay(500);

  const s1 = await js(`(() => {
    const ctx = document.querySelector(".top-context");
    const legacyBar = document.querySelector(".main > .tabbar");
    const topTabs = document.querySelector(".topbar .top-window-tabs");
    const homeTab = topTabs?.querySelector(".wtab.home-tab");
    const homeBtn = homeTab?.querySelector(".wtab-focus");
    const moreBtn = topTabs?.querySelector(".top-tabs-more");
    const drag = document.querySelector(".topbar .window-drag-guide");
    const brand = document.querySelector(".topbar .brand");
    const tabbarVar = getComputedStyle(document.body).getPropertyValue("--tabbar-h").trim();
    return {
      hasBreadcrumb: Boolean(ctx),
      hasLegacyTabbar: Boolean(legacyBar),
      hasTopTabs: Boolean(topTabs),
      tabbarVar,
      totalTabs: topTabs ? topTabs.querySelectorAll(".wtab").length : 0,
      homeText: homeBtn ? (homeBtn.textContent || "").trim() : null,
      homeAria: homeBtn ? homeBtn.getAttribute("aria-label") : null,
      homeTitle: homeBtn ? homeBtn.getAttribute("title") : null,
      homeHasClose: Boolean(homeTab?.querySelector(".w-close")),
      homeIconHref: homeBtn?.querySelector("use")?.getAttribute("href") || null,
      homeRect: homeTab ? homeTab.getBoundingClientRect().toJSON() : null,
      brandRect: brand ? brand.getBoundingClientRect().toJSON() : null,
      dragWidth: drag ? Math.round(drag.getBoundingClientRect().width) : 0,
      moreHidden: moreBtn ? moreBtn.hidden : null,
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
    };
  })()`);

  check("SC01-移除顶栏面包屑", !s1.hasBreadcrumb, s1);
  check("SC01-移除独立第二行窗口页签条且--tabbar-h为0px", !s1.hasLegacyTabbar && s1.tabbarVar === "0px", s1);
  check("SC01-首页为小房子图标+「首页」文字、不可关闭、位于Logo右侧",
    s1.hasTopTabs && s1.totalTabs === 1 && s1.homeText === "首页" && s1.homeAria === "首页" && s1.homeIconHref === "#home" && !s1.homeHasClose && s1.homeRect.left > s1.brandRect.right,
    s1);
  check("SC01-未溢出隐藏折叠按钮并保留拖拽区", s1.moreHidden === true && s1.dragWidth >= 64 && !s1.docOverflowX, s1);

  await shot("01-home-only-light-topbar", { x: 0, y: 0, width: 1440, height: 140 });
  await shot("01b-home-only-light-full");

  // ========== 场景 2：展开 3 个对象标签（全部放得下，无折叠按钮） ==========
  const s2 = await js(`(() => {
    const D = UI.D;
    UI.openWindow("project", D.projects[0].id, D.projects[0].name);
    UI.openWindow("library", D.knowledge.libraries[0].id, D.knowledge.libraries[0].name);
    UI.openWindow("server", D.servers[0].id, D.servers[0].name);
    UI.switchWindow("project:" + D.projects[0].id);
    CR128TopTabs.layout();
    const topTabs = document.querySelector(".topbar .top-window-tabs");
    const tabs = [...topTabs.querySelectorAll(".wtab")];
    const moreBtn = topTabs.querySelector(".top-tabs-more");
    const drag = document.querySelector(".topbar .window-drag-guide");
    return {
      count: tabs.length,
      visibleCount: tabs.filter(t => !t.hidden).length,
      labels: tabs.map(t => (t.textContent || "").trim()),
      activeIndex: tabs.findIndex(t => t.classList.contains("active")),
      moreHidden: moreBtn.hidden,
      moreDisplayed: getComputedStyle(moreBtn).display !== "none",
      dragWidth: Math.round(drag.getBoundingClientRect().width),
      barWidth: Math.round(topTabs.getBoundingClientRect().width),
      boundary: Number(topTabs.dataset.boundary),
      barScrollOverflow: topTabs.scrollWidth > topTabs.clientWidth + 1
    };
  })()`);

  check("SC02-依次展开3个对象标签且小房子在首位",
    s2.count === 4 && s2.visibleCount === 4 && s2.labels[0] === "首页" && s2.activeIndex === 1 && s2.moreHidden === true && s2.dragWidth >= 36,
    s2);
  check("SC02-未溢出时折叠按钮不出现不占位（标签区收缩到内容宽，小于定义边界）",
    s2.moreHidden === true && !s2.moreDisplayed && s2.barWidth < s2.boundary,
    s2);

  // UI-CR128-v4：相连式浏览器标签——标签贴合无间隙、相邻之间有 1px 竖线；选中页签两侧竖线消失且为白卡
  const cardInfo = await js(`(()=>{
    const nav=document.querySelector(".topbar .top-window-tabs");
    const tabs=[...nav.querySelectorAll(":scope > .wtab")].filter(t=>!t.hidden);
    const gaps=tabs.slice(1).map((t,i)=>Math.round(t.getBoundingClientRect().left - tabs[i].getBoundingClientRect().right));
    const active=nav.querySelector(".wtab.active");
    const actIdx=tabs.indexOf(active);
    const lineOn=t=>{const b=getComputedStyle(t,"::before");return b.content!=="none"&&b.width==="1px"&&b.display!=="none";};
    const activeCs=active?getComputedStyle(active):null;
    return { visible:tabs.length, gaps, railBg:getComputedStyle(nav).backgroundColor, railPad:getComputedStyle(nav).paddingLeft,
      activeBg:activeCs?activeCs.backgroundColor:null, activeWeight:activeCs?activeCs.fontWeight:null,
      prevHasLine: actIdx>0 ? lineOn(tabs[actIdx-1]) : null,
      selfHasLine: actIdx>=0 ? lineOn(active) : null,
      neighborLineWhenInactive: tabs.length>1 ? lineOn(tabs[tabs.length-1]) : null };
  })()`);
  const underline = await js(`(()=>{const a=document.querySelector(".topbar .top-window-tabs .wtab.active");const s=a?getComputedStyle(a,"::after"):null;return s?{h:s.height,w:s.width,bg:s.backgroundColor,pos:s.position}:null;})()`);
  const lineEverywhere = await js(`(()=>{const tabs=[...document.querySelectorAll(".topbar .top-window-tabs > .wtab")].filter(t=>!t.hidden);return tabs.map((t,i)=>({i,active:t.classList.contains("active"),line:i===0?null:(getComputedStyle(t,"::before").display!=="none"&&getComputedStyle(t,"::before").width==="1px")}));})()`);
  check("SC02-无灰底槽、标签贴合、所有相邻竖线均保留（含选中页签两侧）、选中为主色下划线",
    cardInfo.visible >= 2 && cardInfo.gaps.every(g=>g === 0) && cardInfo.railBg === "rgba(0, 0, 0, 0)" && cardInfo.railPad === "0px"
      && cardInfo.activeBg === "rgba(0, 0, 0, 0)" && Number(cardInfo.activeWeight) >= 600
      && lineEverywhere.filter(x=>x.i>0).every(x=>x.line === true)
      && underline && underline.h === "2px" && underline.bg === "rgb(43, 108, 246)" && underline.pos === "absolute",
    { ...cardInfo, underline, lineEverywhere });

  // 验证重复打开同一稳定 ID 只激活不新增
  const dupCount = await js(`(() => {
    const D = UI.D;
    UI.openWindow("library", D.knowledge.libraries[0].id, D.knowledge.libraries[0].name);
    return document.querySelectorAll(".topbar .top-window-tabs .wtab").length;
  })()`);
  check("SC02-重复打开同一对象不新建重复标签", dupCount === 4, { dupCount });

  await shot("02-three-tabs-expanded-light", { x: 0, y: 0, width: 1440, height: 140 });

  // ========== 场景 3：标签过多触发折叠按钮 `》`（向下双箭头）及点击弹出折叠列表 ==========
  const s3 = await js(`(() => {
    const D = UI.D;
    D.projects.forEach(p => UI.openWindow("project", p.id, p.name));
    D.knowledge.libraries.forEach(l => UI.openWindow("library", l.id, l.name));
    D.servers.forEach(s => UI.openWindow("server", s.id, s.name));
    UI.switchWindow("project:" + D.projects[0].id);
    CR128TopTabs.layout();
    const topTabs = document.querySelector(".topbar .top-window-tabs");
    const tabs = [...topTabs.querySelectorAll(".wtab")];
    const moreBtn = topTabs.querySelector(".top-tabs-more");
    const drag = document.querySelector(".topbar .window-drag-guide");
    const barR = topTabs.getBoundingClientRect();
    const moreR = moreBtn.getBoundingClientRect();
    return {
      totalTabs: tabs.length,
      visibleCount: tabs.filter(t => !t.hidden).length,
      hiddenCount: tabs.filter(t => t.hidden).length,
      hiddenIds: CR128TopTabs.getHiddenWindowIds(),
      moreHidden: moreBtn.hidden,
      moreIcon: moreBtn.querySelector("use")?.getAttribute("href"),
      moreAria: moreBtn.getAttribute("aria-label"),
      dragWidth: Math.round(drag.getBoundingClientRect().width),
      homeVisible: !tabs[0].hidden,
      barWidth: Math.round(barR.width),
      boundary: Number(topTabs.dataset.boundary),
      /* 折叠按钮固定贴在标签区右端边界：右缘与容器右缘距离应很小 */
      moreRightGapToBarRight: Math.round(barR.right - moreR.right)
    };
  })()`);

  check("SC03-标签过多自动隐藏超出项并显示双向下折叠按钮",
    s3.hiddenCount > 0 && s3.moreHidden === false && s3.moreIcon === "#chevronsDown" && s3.homeVisible && s3.dragWidth >= 36 && s3.moreAria.includes(String(s3.hiddenCount)),
    s3);
  check("SC03-折叠按钮固定在标签区右端定义边界且容器宽度即为该边界",
    Math.abs(s3.barWidth - s3.boundary) <= 2 && Math.abs(s3.moreRightGapToBarRight) <= 4,
    s3);

  await shot("03-overflow-collapsed-button-light", { x: 0, y: 0, width: 1440, height: 120 });

  // 点击折叠按钮展开被折叠的标签页浮层
  const s3Pop = await js(`(() => {
    const moreBtn = document.querySelector(".topbar .top-tabs-more");
    moreBtn.click();
    const pop = document.querySelector(".top-tabs-pop");
    const rows = pop ? [...pop.querySelectorAll(".top-tabs-pop-row")] : [];
    const r = pop ? pop.getBoundingClientRect().toJSON() : null;
    return {
      open: Boolean(pop),
      expandedAttr: moreBtn.getAttribute("aria-expanded"),
      rowCount: rows.length,
      rowIds: rows.map(el => el.dataset.windowId),
      rowLabels: rows.map(el => (el.textContent || "").trim()),
      inViewport: r ? (r.left >= 8 && r.right <= window.innerWidth - 8 && r.bottom <= window.innerHeight - 8) : false
    };
  })()`);

  check("SC03-点击折叠按钮仅列出被折叠隐藏的标签页",
    s3Pop.open && s3Pop.expandedAttr === "true" && s3Pop.rowCount === s3.hiddenCount && JSON.stringify(s3Pop.rowIds) === JSON.stringify(s3.hiddenIds) && s3Pop.inViewport,
    s3Pop);

  await shot("04-overflow-dropdown-open-light", { x: 0, y: 0, width: 1440, height: 340 });
  await shot("04b-overflow-dropdown-open-full-light");

  // 点击折叠浮层中的最后一项切换，验证浮层关闭且该标签提升进入顶栏可见区
  const pickedTargetId = s3Pop.rowIds[s3Pop.rowIds.length - 1];
  const s3Pick = await js(`(() => {
    const target = ${JSON.stringify(pickedTargetId)};
    const btn = document.querySelector('.top-tabs-pop [data-cr128-pick="' + target + '"]');
    btn.click();
    CR128TopTabs.layout();
    const activeEl = document.querySelector('.topbar .top-window-tabs .wtab[data-window-id="' + target + '"]');
    return {
      popStillOpen: Boolean(document.querySelector(".top-tabs-pop")),
      activeWindow: UI.store.active,
      targetVisibleInBar: Boolean(activeEl && !activeEl.hidden && activeEl.classList.contains("active")),
      homeStillVisible: !document.querySelector(".topbar .top-window-tabs .wtab.home-tab").hidden
    };
  })()`);

  check("SC03-点击折叠列表项激活对应窗口并显示在顶栏可见区",
    !s3Pick.popStillOpen && s3Pick.activeWindow === pickedTargetId && s3Pick.targetVisibleInBar && s3Pick.homeStillVisible,
    s3Pick);

  // 验证 Escape 关闭折叠浮层
  await js(`document.querySelector(".topbar .top-tabs-more").click()`);
  await frame();
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await frame();
  const escClosed = await js(`!document.querySelector(".top-tabs-pop") && document.querySelector(".topbar .top-tabs-more").getAttribute("aria-expanded") === "false"`);
  check("SC03-Escape键可关闭折叠浮层", escClosed, { escClosed });

  // 验证关闭有运行态的项目标签触发关闭确认保护
  const closeGuard = await js(`(() => {
    UI.switchWindow("project:PRJ-1042");
    CR128TopTabs.layout();
    const closeBtn = document.querySelector('.topbar .top-window-tabs .wtab[data-window-id="project:PRJ-1042"] .w-close');
    closeBtn.click();
    const dlg = document.getElementById("dialog");
    const open = Boolean(dlg && dlg.open);
    if (open) UI.closeDialog();
    return { open, stillExists: UI.store.windows.some(w => w.id === "project:PRJ-1042") };
  })()`);
  check("SC03-关闭运行中或未保存草稿标签保留确认保护", closeGuard.open && closeGuard.stillExists, closeGuard);

  // ========== 场景 4：深色主题对照（1440×900） ==========
  await js(`(() => {
    document.querySelector('[data-act="theme"]').click();
    CR128TopTabs.layout();
    document.querySelector(".topbar .top-tabs-more").click();
  })()`);
  await delay(200);
  const darkCheck = await js(`document.documentElement.getAttribute("data-theme") === "dark" && Boolean(document.querySelector(".top-tabs-pop"))`);
  check("SC04-深色主题顶栏标签与折叠浮层正常渲染", darkCheck, { darkCheck });
  await shot("05-overflow-dropdown-dark", { x: 0, y: 0, width: 1440, height: 340 });
  await js(`CR128TopTabs.closePop(); document.querySelector('[data-act="theme"]').click();`);

  // ========== 场景 5：窄屏视口（900×720 与 390×844）无横向溢出 ==========
  await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 720, deviceScaleFactor: 1, mobile: false });
  await delay(200);
  const narrow900 = await js(`(() => {
    CR128TopTabs.layout();
    const more = document.querySelector(".topbar .top-tabs-more");
    more.click();
    const pop = document.querySelector(".top-tabs-pop")?.getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      moreVisible: !more.hidden,
      popInBounds: pop ? (pop.left >= 8 && pop.right <= 892) : false
    };
  })()`);
  check("SC05-900px窄视口自动收敛折叠且无横向溢出", !narrow900.overflowX && narrow900.moreVisible && narrow900.popInBounds, narrow900);
  await shot("06-narrow-900-dropdown", { x: 0, y: 0, width: 900, height: 360 });
  await js(`CR128TopTabs.closePop()`);

  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await delay(200);
  const narrow390 = await js(`(() => {
    UI.switchWindow("home");
    CR128TopTabs.layout();
    const more = document.querySelector(".topbar .top-tabs-more");
    const home = document.querySelector(".topbar .top-window-tabs .wtab.home-tab");
    const moreR = more.getBoundingClientRect();
    const homeR = home.getBoundingClientRect();
    more.click();
    const pop = document.querySelector(".top-tabs-pop")?.getBoundingClientRect();
    const topbar = document.querySelector(".topbar").getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      topbarRight: Math.round(topbar.right),
      moreVisible: !more.hidden && moreR.width >= 24 && moreR.right <= 390,
      homeVisible: !home.hidden && homeR.width >= 28 && homeR.left > 0,
      popInBounds: pop ? (pop.left >= 8 && pop.right <= 382) : false
    };
  })()`);
  check("SC05-390px窄屏无整页横向溢出且小房子与折叠按钮完整可见",
    !narrow390.overflowX && narrow390.moreVisible && narrow390.homeVisible && narrow390.popInBounds,
    narrow390);
  await shot("07-narrow-390-dropdown", { x: 0, y: 0, width: 390, height: 420 });

  // ========== 场景 6：UI-SCROLL-001 动态显隐验证（折叠下拉超高纵向滚动） ==========
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const scrollUrl = pathToFileURL(join(process.cwd(), "docs/UI/workbench-v4/index.html")).href + "?demo=top-tabs-scroll&openPop=1";
  await cdp("Page.navigate", { url: scrollUrl });
  await wait('document.readyState === "complete" && !!document.querySelector(".top-tabs-pop")');
  await delay(250);

  const scrollRest = await js(`(() => {
    const pop = document.querySelector(".top-tabs-pop");
    const r = pop.getBoundingClientRect();
    return {
      scrollHeight: pop.scrollHeight,
      clientHeight: pop.clientHeight,
      activeAtRest: pop.classList.contains("scrollbar-active"),
      rect: { x: Math.max(0, Math.round(r.x - 8)), y: Math.max(0, Math.round(r.y - 8)), width: Math.round(r.width + 16), height: Math.round(r.height + 16) },
      cx: Math.round(r.left + r.width / 2),
      cy: Math.round(r.top + r.height / 2)
    };
  })()`);
  check("SC06-UI-SCROLL-001初始静止透明无scrollbar-active", scrollRest.scrollHeight > scrollRest.clientHeight && !scrollRest.activeAtRest, scrollRest);
  await shot("08-scroll-1-rest", scrollRest.rect);

  // 静止悬停不唤醒
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: scrollRest.cx, y: scrollRest.cy });
  await delay(120);
  const hoverAwake = await js(`document.querySelector(".top-tabs-pop").classList.contains("scrollbar-active")`);
  check("SC06-UI-SCROLL-001仅悬停不唤醒滚动条", !hoverAwake, { hoverAwake });

  // 实际滚轮滚动唤醒
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: scrollRest.cx, y: scrollRest.cy, deltaX: 0, deltaY: 60 });
  await delay(100);
  const scrollActive1 = await js(`(() => {
    const pop = document.querySelector(".top-tabs-pop");
    return { scrollTop: pop.scrollTop, scrollHeight: pop.scrollHeight, clientHeight: pop.clientHeight, active: pop.classList.contains("scrollbar-active") };
  })()`);
  check("SC06-UI-SCROLL-001实际滚动唤醒scrollbar-active", scrollActive1.scrollTop > 0 && scrollActive1.active, scrollActive1);
  await shot("08-scroll-2-active", scrollRest.rect);

  // 连续滚动重置计时保持显示（400ms 后再滚一次，再等 400ms 合计距首次 900ms > 700ms 仍保持显示）
  await delay(400);
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: scrollRest.cx, y: scrollRest.cy, deltaX: 0, deltaY: 60 });
  await delay(400);
  const scrollContinuous = await js(`(() => {
    const pop = document.querySelector(".top-tabs-pop");
    return { scrollTop: pop.scrollTop, active: pop.classList.contains("scrollbar-active") };
  })()`);
  check("SC06-UI-SCROLL-001连续滚动重置计时保持可见", scrollContinuous.scrollTop > scrollActive1.scrollTop && scrollContinuous.active, scrollContinuous);
  await shot("08-scroll-3-continuous", scrollRest.rect);

  // 停止滚动 >700ms 自动隐藏
  await delay(420); // 距上次滚动 820ms > 700ms
  const scrollIdle = await js(`(() => {
    const pop = document.querySelector(".top-tabs-pop");
    return { scrollTop: pop.scrollTop, active: pop.classList.contains("scrollbar-active") };
  })()`);
  check("SC06-UI-SCROLL-001停止滚动700ms后自动隐藏且保持滚动位置", scrollIdle.scrollTop > 0 && !scrollIdle.active, scrollIdle);
  await shot("08-scroll-4-idle-hidden", scrollRest.rect);

  check("全程0运行时JS异常", errors.length === 0, { errors });

  const passed = assertions.filter(a => a.pass).length;
  const summary = {
    version: "UI-CR128-v1",
    executedAt: new Date().toISOString(),
    browser: versionInfo.Browser,
    total: assertions.length,
    passed,
    failed: assertions.length - passed,
    errors,
    assertions,
  };
  await writeFile(join(OUT, "results.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ok: summary.failed === 0, browser: summary.browser, total: summary.total, passed: summary.passed, failed: summary.failed, errors }, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { browser.kill("SIGKILL"); } catch {}
  process.exit(process.exitCode || 0);
}







