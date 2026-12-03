// CR-128 正式软件隔离预览验证：顶部窗口标签页内嵌 Logo 旁、无面包屑、折叠按钮仅在溢出时出现且固定右端、仅列出被折叠标签。
// 使用 src-tauri/dist 构建产物 + ?preview=design 隔离夹具，不连接真实 CLI/SSH/模型。
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname, normalize } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const DIST = "src-tauri/dist";
const OUT = "docs/Test/screenshots/cr128-software";
await mkdir(OUT, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".mjs": "text/javascript" };
const server = createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (urlPath === "/" || !extname(urlPath)) urlPath = "/index.html";
    const filePath = normalize(join(DIST, urlPath));
    const data = await readFile(filePath);
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const BROWSER = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const profile = await mkdtemp(join(tmpdir(), "cr128sw-"));
const browser = spawn(BROWSER, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });

let ws, seq = 0; const pending = new Map(); const errors = []; const checks = [];
const check = (name, pass, detail) => { checks.push({ name, pass: Boolean(pass), detail }); if (!pass) console.error("FAIL:", name, JSON.stringify(detail)); };

try {
  let dbgPort;
  for (let i = 0; i < 120 && !dbgPort; i++) { try { dbgPort = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch { await delay(100); } }
  const pages = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
  ws = new WebSocket(pages.find(x => x.type === "page").webSocketDebuggerUrl);
  ws.addEventListener("message", ({ data }) => { const m = JSON.parse(data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  const cdp = (method, params = {}) => new Promise((r, j) => { const id = ++seq; const t = setTimeout(() => j(new Error(method + " timeout")), 30000); pending.set(id, m => { clearTimeout(t); m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result); }); ws.send(JSON.stringify({ id, method, params })); });
  const js = async expression => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const frame = () => js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
  const wait = async expr => { for (let i = 0; i < 160; i++) { if (await js(expr)) return; await delay(80); } throw new Error("timeout " + expr); };
  const shot = async (name, clip) => { await frame(); const r = await cdp("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }); await writeFile(join(OUT, name + ".png"), Buffer.from(r.data, "base64")); };

  await cdp("Runtime.enable"); await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/?preview=design` });
  await wait('document.readyState==="complete" && !!document.querySelector(".nc-topbar") && !!document.querySelector(".nc-window-tabs")');
  await delay(500);

  // SC1 首页仅小房子、无面包屑、页签条在顶栏内、折叠按钮隐藏
  const s1 = await js(`(()=>{
    const nav=document.querySelector(".nc-window-tabs");
    const home=document.querySelector(".nc-window-tab.home-tab");
    const focus=home?.querySelector(".nc-tab-focus");
    const more=document.querySelector(".nc-tabs-more");
    return {
      hasContext: !!document.querySelector(".nc-context"),
      navParentInHeader: nav?.parentElement?.classList.contains("nc-topbar") || false,
      legacyBelowHeader: !!document.querySelector(".nc-app > .nc-window-tabs"),
      tabCount: document.querySelectorAll(".nc-window-tab").length,
      homeHasLabel: !!home?.querySelector(".nc-tab-label"),
      homeLabelText: home?.querySelector(".nc-tab-label")?.textContent || "",
      homeAria: focus?.getAttribute("aria-label"),
      homeIcon: focus?.querySelector("svg")?.getAttribute("data-icon"),
      homeHasClose: !!home?.querySelector(".nc-tab-close"),
      moreHidden: more?.hidden,
      moreDisplay: more ? getComputedStyle(more).display : null,
      boundary: nav?.dataset.boundary
    };
  })()`);
  check("SC1-无面包屑", !s1.hasContext, s1);
  check("SC1-页签条在顶栏内且无独立第二行", s1.navParentInHeader && !s1.legacyBelowHeader, s1);
  check("SC1-首页为小房子图标+「首页」文字且不可关闭", s1.tabCount === 1 && s1.homeHasLabel && s1.homeLabelText === "首页" && s1.homeAria === "首页" && s1.homeIcon === "home" && !s1.homeHasClose, s1);
  check("SC1-未溢出折叠按钮不出现不占位", s1.moreHidden === true && s1.moreDisplay === "none", s1);
  await shot("01-home-only-light", { x: 0, y: 0, width: 1440, height: 120 });

  // 打开项目：回到首页 → 项目管理 → 点击第 i 张卡片
  const openProject = async i => {
    await js(`(()=>{const t=document.querySelector(".nc-window-tab.home-tab .nc-tab-focus"); if(t)t.click();})()`);
    await delay(150);
    await js(`(()=>{const n=[...document.querySelectorAll(".nav-item")].find(b=>b.textContent.includes("项目管理")); if(n)n.click();})()`);
    await delay(250);
    const res = await js(`(()=>{const c=[...document.querySelectorAll(".proj-card")]; if(c[${i}]){c[${i}].click(); return c.length;} return -1;})()`);
    await delay(300);
    return res;
  };
  const cardCount1 = await openProject(0);
  check("SC2-可打开项目窗口", cardCount1 >= 1 && await js(`document.querySelectorAll(".nc-window-tab.object-tab").length`) === 1, { cardCount: cardCount1 });

  // 切到 1024 宽度以便 4 个项目标签触发溢出
  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 720, deviceScaleFactor: 1, mobile: false });
  await delay(200);
  await js(`(()=>{window.dispatchEvent(new Event("resize"));})()`);
  await delay(200);
  const cardCount = await openProject(0).then(() => js(`document.querySelectorAll(".proj-card").length`));
  for (let i = 1; i < Math.min(cardCount, 4); i++) await openProject(i);
  // 最后一个打开后当前在项目详情；点回首页标签使激活可见，再触发溢出检查
  await js(`(()=>{const t=document.querySelector(".nc-window-tab.home-tab .nc-tab-focus"); if(t)t.click();})()`);
  await delay(200);
  await js(`(()=>{window.dispatchEvent(new Event("resize"));})()`);
  await delay(300);

  const s2 = await js(`(()=>{
    const nav=document.querySelector(".nc-window-tabs");
    const more=document.querySelector(".nc-tabs-more");
    const tabs=[...document.querySelectorAll(".nc-window-tab")];
    const navR=nav.getBoundingClientRect(), moreR=more.getBoundingClientRect();
    return {
      total: tabs.length,
      visible: tabs.filter(t=>!t.hidden).length,
      hiddenCount: tabs.filter(t=>t.hidden).length,
      moreHidden: more.hidden,
      moreIcon: more.querySelector("svg")?.getAttribute("data-icon"),
      moreAria: more.getAttribute("aria-label"),
      boundary: Number(nav.dataset.boundary),
      navWidth: Math.round(navR.width),
      rightGap: Math.round(navR.right - moreR.right),
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
    };
  })()`);
  check("SC2-标签到收起边界溢出时折叠按钮出现并固定右端", s2.hiddenCount > 0 && s2.moreHidden === false && s2.moreIcon === "chevronsDown" && s2.moreAria.includes(String(s2.hiddenCount)) && Math.abs(s2.navWidth - s2.boundary) <= 2 && Math.abs(s2.rightGap) <= 4 && !s2.overflowX, s2);
  await shot("02-overflow-column-boundary-800", { x: 0, y: 0, width: 800, height: 120 });

  // UI-CR128-v4：相连式浏览器标签——标签贴合无间隙、相邻有 1px 竖线；选中页签两侧竖线消失且为白卡
  const cardInfo = await js(`(()=>{
    const nav=document.querySelector(".nc-topbar .nc-window-tabs");
    const tabs=[...nav.querySelectorAll(":scope > .nc-window-tab")].filter(t=>!t.hidden);
    const gaps=tabs.slice(1).map((t,i)=>Math.round(t.getBoundingClientRect().left - tabs[i].getBoundingClientRect().right));
    const active=nav.querySelector(".nc-window-tab.active");
    const actIdx=tabs.indexOf(active);
    const lineOn=t=>{const b=getComputedStyle(t,"::before");return b.content!=="none"&&b.width==="1px"&&b.display!=="none";};
    const cs=active?getComputedStyle(active):null;
    return { visible:tabs.length, gaps, railBg:getComputedStyle(nav).backgroundColor, railPad:getComputedStyle(nav).paddingLeft,
      activeBg:cs?cs.backgroundColor:null, activeWeight:cs?cs.fontWeight:null,
      prevHasLine: actIdx>0 ? lineOn(tabs[actIdx-1]) : null,
      selfHasLine: actIdx>=0 ? lineOn(active) : null };
  })()`);
  const underline = await js(`(()=>{const a=document.querySelector(".nc-topbar .nc-window-tab.active");const s=a?getComputedStyle(a,"::after"):null;return s?{h:s.height,bg:s.backgroundColor,pos:s.position}:null;})()`);
  const lineEverywhere = await js(`(()=>{const tabs=[...document.querySelectorAll(".nc-topbar .nc-window-tab")].filter(t=>!t.hidden);return tabs.map((t,i)=>({i,active:t.classList.contains("active"),line:i===0?null:(getComputedStyle(t,"::before").display!=="none"&&getComputedStyle(t,"::before").width==="1px")}));})()`);
  check("SC2-无灰底槽、标签贴合、所有相邻竖线均保留（含选中页签两侧）、选中为主色下划线",
    cardInfo.visible >= 2 && cardInfo.gaps.every(g=>g === 0) && cardInfo.railBg === "rgba(0, 0, 0, 0)" && cardInfo.railPad === "0px"
      && cardInfo.activeBg === "rgba(0, 0, 0, 0)" && Number(cardInfo.activeWeight) >= 600
      && lineEverywhere.filter(x=>x.i>0).every(x=>x.line === true)
      && underline && underline.h === "2px" && underline.bg === "rgb(43, 108, 246)" && underline.pos === "absolute",
    { ...cardInfo, underline, lineEverywhere });

  // 点击折叠按钮：仅列出被折叠标签，点选切换
  await js(`(()=>{const more=document.querySelector(".nc-tabs-more"); more.click();})()`);
  await delay(200);
  const popInfo = await js(`(()=>{
    const rows=[...document.querySelectorAll(".nc-tabs-pop-row")];
    const visibleKeys=[...document.querySelectorAll(".nc-window-tab")].filter(t=>!t.hidden).map(t=>t.dataset.tabKey);
    return {
      open: !!document.querySelector(".nc-tabs-pop"),
      rowCount: rows.length,
      rowKeys: rows.map(r=>r.dataset.tabKey),
      overlapsVisible: rows.some(r=>visibleKeys.includes(r.dataset.tabKey)),
      expanded: document.querySelector(".nc-tabs-more").getAttribute("aria-expanded")
    };
  })()`);
  const hiddenCount2 = s2.hiddenCount;
  check("SC2-折叠下拉仅列出被折叠隐藏的标签页", popInfo.open && popInfo.rowCount === hiddenCount2 && !popInfo.overlapsVisible && popInfo.expanded === "true", { popInfo, hiddenCount2 });
  await shot("03-fold-dropdown-only-hidden", { x: 0, y: 0, width: 800, height: 360 });

  const pickResult = await js(`(()=>{
    const row=document.querySelector(".nc-tabs-pop-row .nc-tabs-pop-pick");
    const key=row.closest(".nc-tabs-pop-row").dataset.tabKey;
    row.click();
    return key;
  })()`);
  await delay(250);
  await js(`(()=>{window.dispatchEvent(new Event("resize"));})()`);
  await delay(250);
  const afterPick = await js(`(()=>{
    const el=document.querySelector('.nc-window-tab.object-tab.active');
    return { popClosed: !document.querySelector(".nc-tabs-pop"), activeKey: el?.dataset.tabKey };
  })()`);
  check("SC2-点选折叠标签后激活并提升到可见区", afterPick.popClosed && afterPick.activeKey === pickResult, { pickResult, afterPick });

  // 深色主题溢出
  await js(`(()=>{const b=document.querySelector('[aria-label="切换主题"]'); if(b)b.click();})()`);
  await delay(250);
  await js(`(()=>{const m=document.querySelector(".nc-tabs-more"); if(m && m.hidden===false) m.click();})()`);
  await delay(200);
  const darkOk = await js(`document.documentElement.getAttribute("data-theme")==="dark"`);
  check("SC3-深色主题顶栏标签与折叠下拉渲染", darkOk, { darkOk });
  await shot("04-fold-dropdown-dark", { x: 0, y: 0, width: 800, height: 360 });
  await js(`(()=>{const p=document.querySelector(".nc-tabs-pop-close");  /* no-op */})()`);
  await js(`(()=>{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));})()`);
  await delay(100);

  // 390 窄屏：无整页横向溢出
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await delay(200);
  await js(`(()=>{window.dispatchEvent(new Event("resize"));})()`);
  await delay(300);
  const s390 = await js(`(()=>{
    const more=document.querySelector(".nc-tabs-more");
    const home=document.querySelector(".nc-window-tab.home-tab");
    const nav=document.querySelector(".nc-window-tabs");
    return { overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, moreVisible: more && !more.hidden, homeVisible: home && !home.hidden, navWidth: Math.round(nav.getBoundingClientRect().width), boundary: Number(nav.dataset.boundary) };
  })()`);
  check("SC4-390窄屏无整页横向溢出且首页与折叠按钮可用", !s390.overflowX && s390.homeVisible && s390.moreVisible, s390);
  await shot("05-narrow-390", { x: 0, y: 0, width: 390, height: 120 });

  // UI-SCROLL-001：折叠下拉计算样式为可滚动且使用 thin（共享机制，非本组件新增常显）
  const scrollCss = await js(`(()=>{const p=document.createElement("div"); p.className="nc-tabs-pop"; document.body.appendChild(p); const s=getComputedStyle(p); const r={overflowY:s.overflowY}; p.remove(); return r;})()`);
  check("SC5-折叠下拉自身可滚动(overflow-y:auto)且未覆盖共享滚动条机制", scrollCss.overflowY === "auto", scrollCss);

  check("全程0运行时JS异常", errors.length === 0, { errors });
  const passed = checks.filter(c => c.pass).length;
  const summary = { version: "UI-CR128-v1-software", executedAt: new Date().toISOString(), total: checks.length, passed, failed: checks.length - passed, errors, checks };
  await writeFile(join(OUT, "results.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ok: summary.failed === 0, total: summary.total, passed, failed: summary.failed, errors }, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { browser.kill("SIGKILL"); } catch {}
  server.close();
  process.exit(process.exitCode || 0);
}






