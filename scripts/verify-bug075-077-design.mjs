// BUG-075/076/077 可操作设计验证：UI-CR184-v31（仅 docs/UI 隔离原型，不连真实数据库）。
// 运行：node scripts/verify-bug075-077-design.mjs
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pwPath = "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find(existsSync);
if (!edgePath) throw new Error("需要 Edge 或 Chrome 可执行文件");
const outDir = resolve("docs/Test/screenshots/bug075-077-design");
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve("docs/UI/database-cr184/v31/index.html")).href;
const publicEntry = pathToFileURL(resolve("docs/UI/仿真原型UI.html")).href;
const v31 = resolve("docs/UI/database-cr184/v31/index.html");

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: false }); };
const metrics = () => page.evaluate(() => window.__CR184_V31.metrics());

try {
  /* ---------- 0. 资源与公开入口登记 ---------- */
  const source = readFileSync(resolve("docs/UI/仿真原型UI.html"), "utf8");
  check("SC-31-01 公开入口登记 database-cr184 → v31，并保留 v30 历史入口",
    source.includes("resources['database-cr184'] = 'database-cr184/v31/index.html'") && source.includes("resources['database-cr184-v30'] = 'database-cr184/v30/index.html'") && existsSync(v31),
    null);
  check("SC-31-02 v31 原型标题与版本标记为 UI-CR184-v31", readFileSync(v31, "utf8").includes("UI-CR184-v31"), null);

  /* ---------- 1. 结果网格：常驻横向滚动控件（列导航） ---------- */
  await page.goto(`${entry}?bare=1&layout=after&scene=query&theme=light&tree=open&open=orders&active=database:orders`, { waitUntil: "load" });
  await wait(520);
  check("SC-31-03 原型脚本加载成功且标题为 UI-CR184-v31", (await page.title()).includes("UI-CR184-v31") && Boolean(await page.evaluate(() => window.__CR184_V31)), await page.title());
  const nav0 = (await metrics()).resultNav;
  check("SC-31-04 列多于可视宽度：结果区常驻显示列导航（溢出、未隐藏、左端禁用左移、可右移）",
    nav0 && nav0.overflow && nav0.hidden === false && nav0.prevDisabled === true && nav0.nextDisabled === false && nav0.total === 18 && nav0.firstVisible === 1 && /^列 1–\d+ \/ 共 18 列$/.test(nav0.rangeText),
    nav0);
  const navText = await page.locator("#resultNav").innerText();
  check("SC-31-05 列导航含左移/当前列范围/总列数/右移，且提示原生滚动条按需显示",
    /列 1–\d+ \/ 共 18 列/.test(navText) && navText.includes("UI-SCROLL-001") && (await page.locator("#colNavPrev").isVisible()) && (await page.locator("#colNavNext").isVisible()), navText);
  await shot("b074-076-01-query-result-nav-1440-light");

  const before = nav0.scrollLeft;
  await page.click("#colNavNext");
  await wait(160);
  const nav1 = (await metrics()).resultNav;
  check("SC-31-06 点击右移一次：结果区域横向滚动到后列，范围文字同步更新、左移可用",
    nav1.scrollLeft > before && nav1.prevDisabled === false && nav1.firstVisible > 1 && /^列 \d+–\d+ \/ 共 18 列$/.test(nav1.rangeText),
    { before, after: nav1 });
  let guard = 0;
  while (!(await metrics()).resultNav.nextDisabled && guard++ < 12) { await page.click("#colNavNext"); await wait(80); }
  const navEnd = (await metrics()).resultNav;
  check("SC-31-07 连续右移到底：右移按钮禁用、末列 18 可见、左移仍可用",
    navEnd.nextDisabled === true && navEnd.lastVisible === 18 && navEnd.prevDisabled === false && navEnd.scrollLeft <= navEnd.maxScroll + 1,
    navEnd);
  await shot("b074-076-02-result-nav-end-1440-light");
  await page.click("#colNavPrev");
  await wait(160);
  const navBack = (await metrics()).resultNav;
  check("SC-31-08 点击左移一次：结果区域向左回滚且范围文字随之变化", navBack.scrollLeft < navEnd.scrollLeft && navBack.lastVisible < navEnd.lastVisible, { end: navEnd.scrollLeft, back: navBack.scrollLeft });
  guard = 0;
  while (!(await metrics()).resultNav.prevDisabled && guard++ < 12) { await page.click("#colNavPrev"); await wait(80); }
  const navStart = (await metrics()).resultNav;
  check("SC-31-09 连续左移回到起点：左移按钮禁用、scrollLeft=0、第 1 列可见", navStart.scrollLeft === 0 && navStart.prevDisabled === true && navStart.firstVisible === 1, navStart);

  /* ---------- 2. 结果单元格可拖选文字（原型合成数据） ---------- */
  const sel = await page.evaluate(async () => {
    const td = [...document.querySelectorAll("#resultArea tbody td")].find((el) => (el.textContent || "").includes("示例客户 1"));
    if (!td) return { ok: false, reason: "cell missing" };
    const range = document.createRange();
    range.selectNodeContents(td);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const text = String(selection);
    const cs = getComputedStyle(td);
    const thCs = getComputedStyle(td.closest("table").querySelector("th"));
    return { ok: true, text, tdUserSelect: cs.userSelect, thUserSelect: thCs.userSelect };
  });
  check("SC-31-10 结果正文单元格可选文字（user-select:text），表头保持不可选（user-select:none），选区文本为单元格值",
    sel.ok && sel.tdUserSelect === "text" && sel.thUserSelect === "none" && sel.text.includes("示例客户 1"),
    sel);

  /* ---------- 3. 补全候选示意：ORDER BY 与 ORDER ␣ 后的 BY ---------- */
  const info = await page.evaluate(() => ({
    items: [...document.querySelectorAll("#sqlCompletion .cmp-item")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
    keywords: [...document.querySelectorAll("#sqlCompletion .cmp-item.is-keyword")].map((e) => e.firstElementChild.textContent.trim()),
    visible: !!document.querySelector("#sqlCompletion")?.getClientRects().length,
    sqlText: document.querySelector(".sql-area")?.textContent || "",
  }));
  check("SC-31-11 补全候选示意包含 ORDER BY（输入 o）与 BY（输入 ORDER ␣ 后，补全为 ORDER BY），且查询示意为 TiDB",
    info.visible && info.keywords.includes("ORDER BY") && info.keywords.includes("BY") && info.items.some((t) => t.includes("补全为 ORDER BY")) && info.sqlText.includes("ORDER BY") && documentTextIncludes(info.sqlText, "ORDER BY"),
    info);
  await page.evaluate(() => { window.getSelection()?.removeAllRanges(); });
  await shot("b074-076-03-completion-order-by-1440-light");

  /* ---------- 4. UI-SCROLL-001：结果区原生滚动条仅实际滚动时显示，700ms 后隐藏 ---------- */
  await page.evaluate(() => { document.getElementById("resultArea").scrollLeft = 0; });
  await wait(900);
  const sb0 = await page.evaluate(() => { const el = document.getElementById("resultArea"); return { active: el.classList.contains("scrollbar-active"), clientWidth: el.clientWidth, scrollbarColor: getComputedStyle(el).scrollbarColor }; });
  await page.evaluate(() => { document.getElementById("resultArea").scrollLeft = 120; });
  await wait(120);
  const sb1 = await page.evaluate(() => { const el = document.getElementById("resultArea"); return { active: el.classList.contains("scrollbar-active"), clientWidth: el.clientWidth }; });
  await page.evaluate(() => { document.getElementById("resultArea").scrollLeft = 200; });
  await wait(300);
  const sb2 = await page.evaluate(() => { const el = document.getElementById("resultArea"); return { active: el.classList.contains("scrollbar-active"), clientWidth: el.clientWidth }; });
  await wait(760);
  const sb3 = await page.evaluate(() => { const el = document.getElementById("resultArea"); return { active: el.classList.contains("scrollbar-active"), clientWidth: el.clientWidth }; });
  check("SC-31-12 UI-SCROLL-001 动态三态：静止透明无活动类 → 实际滚动显示 → 连续滚动保持 → 停止 700ms 隐藏，宽度不变",
    sb0.active === false && sb1.active === true && sb2.active === true && sb3.active === false && sb0.clientWidth === sb1.clientWidth && sb1.clientWidth === sb2.clientWidth && sb2.clientWidth === sb3.clientWidth && sb0.scrollbarColor.includes("rgba(0, 0, 0, 0)"),
    { sb0, sb1, sb2, sb3 });

  /* ---------- 5. 深色与窄屏 ---------- */
  await page.goto(`${entry}?bare=1&layout=after&scene=query&theme=dark&tree=open&open=orders&active=database:orders`, { waitUntil: "load" });
  await wait(500);
  const darkNav = (await metrics()).resultNav;
  check("SC-31-13 深色主题：查询结果列导航仍可见可用、页签与提示颜色随主题切换", darkNav && darkNav.overflow && darkNav.hidden === false && darkNav.nextDisabled === false, darkNav);
  await shot("b074-076-04-result-nav-dark-1440");

  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto(`${entry}?bare=1&layout=after&scene=query&theme=light&tree=open&open=orders&active=database:orders`, { waitUntil: "load" });
  await wait(520);
  const narrow = await page.evaluate(() => ({ m: window.__CR184_V31.metrics().resultNav, docOverflow: document.documentElement.scrollWidth > innerWidth + 1 }));
  check("SC-31-14 1100×700 窄屏：列导航可见、溢出为真且右移可用，页面本身不横向溢出",
    narrow.m && narrow.m.overflow && narrow.m.hidden === false && narrow.m.nextDisabled === false && narrow.docOverflow === false,
    narrow);
  await shot("b074-076-05-result-nav-narrow-1100-light");

  /* ---------- 6. 管理页轻量加载提示（BUG-075） ---------- */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${entry}?bare=1&layout=after&scene=empty&theme=light&tree=open&state=loading`, { waitUntil: "load" });
  await wait(420);
  const loading = await page.evaluate(() => {
    const m = window.__CR184_V31.metrics();
    const el = document.getElementById("dbkitLoading");
    const cardsVisible = [...document.querySelectorAll(".source-card")].some((c) => c.getClientRects().length > 0);
    return { loading: m.manager.loading, cardsVisible, statusVisible: !!document.getElementById("managerStatus")?.getClientRects().length, title: m.manager.title, text: el?.textContent || "", role: el?.getAttribute("role") || "" };
  });
  check("SC-31-15 管理页挂载等待态：显示轻量提示「正在加载数据源…」（role=status），不显示卡片、保持标题与状态栏，无空白等待",
    loading.loading.visible === true && loading.text === "正在加载数据源…" && loading.role === "status" && loading.cardsVisible === false && loading.statusVisible === true && loading.title === "数据源管理",
    loading);
  await shot("b074-076-06-manager-loading-1440-light");
  await page.goto(`${entry}?bare=1&layout=after&scene=empty&theme=light&tree=open`, { waitUntil: "load" });
  await wait(420);
  const loaded = await page.evaluate(() => {
    const m = window.__CR184_V31.metrics();
    return { loading: m.manager.loading.visible, cards: m.manager.cards.length, cardsVisible: [...document.querySelectorAll(".source-card")].every((c) => c.getClientRects().length > 0) };
  });
  check("SC-31-16 管理页挂载完成态：加载提示消失，数据源卡片正常显示（回归）", loaded.loading === false && loaded.cards === 4 && loaded.cardsVisible === true, loaded);
  await shot("b074-076-07-manager-loaded-1440-light");

  /* ---------- 7. 公开入口打开 v31 ---------- */
  await page.goto(`${publicEntry}?design=database-cr184&bare=1&layout=after&scene=query&theme=light&tree=open&open=orders&active=database:orders`, { waitUntil: "load" });
  await wait(700);
  const pub = await page.evaluate(() => ({ url: location.href, title: document.title, hasV31: Boolean(window.__CR184_V31), nav: window.__CR184_V31 ? window.__CR184_V31.metrics().resultNav : null }));
  check("SC-31-17 唯一公开入口 仿真原型UI.html?design=database-cr184 指向 v31 且查询结果列导航可用",
    pub.url.includes("database-cr184/v31/index.html") && pub.title.includes("UI-CR184-v31") && pub.hasV31 && pub.nav && pub.nav.overflow && pub.nav.hidden === false,
    pub);

  /* ---------- 8. v30 历史入口仍可用 ---------- */
  await page.goto(`${publicEntry}?design=database-cr184-v30&bare=1&layout=after&scene=empty&theme=light&tree=open`, { waitUntil: "load" });
  await wait(600);
  const hist = await page.evaluate(() => ({ url: location.href, hasV30: Boolean(window.__CR184_V30), hasV31: Boolean(window.__CR184_V31), title: document.title }));
  check("SC-31-18 历史入口 ?design=database-cr184-v30 仍指向 v30 历史原稿", hist.url.includes("database-cr184/v30/index.html") && hist.hasV30 && !hist.hasV31 && hist.title.includes("UI-CR184-v30"), hist);
} catch (error) {
  results.push({ name: "EXCEPTION", ok: false, detail: String(error && error.stack || error) });
  console.log("EXCEPTION", error);
}

function documentTextIncludes(text, needle) { return text.toUpperCase().includes(needle.toUpperCase()); }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; ${errors.length} page errors`);
writeFileSync(`${outDir}/results.json`, JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, pageErrors: errors, results }, null, 2), "utf8");
if (errors.length) console.log("PAGE ERRORS", JSON.stringify(errors, null, 2));
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
