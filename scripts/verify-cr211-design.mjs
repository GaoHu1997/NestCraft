// CR-211 设计原型验证：验证顶栏对象 Tab 直关无弹窗（含折叠下拉与数据源标签）、
// 软件主窗口精简退出弹窗（浅/深/窄屏）及折叠下拉 UI-SCROLL-001 动态显隐。
// 运行：node scripts/verify-cr211-design.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = process.cwd();
const uiDir = path.resolve(root, "docs/UI");
const shotDir = path.resolve(root, "docs/Test/screenshots/cr211-design");
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  const target = path.join(uiDir, p.replace(/^\//, ""));
  if (!target.startsWith(uiDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.statusCode = 404; res.end("nf"); return;
  }
  res.setHeader("content-type", mime[path.extname(target)] || "application/octet-stream");
  res.end(fs.readFileSync(target));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});

const checks = [];
const errors = [];
const check = (name, ok, detail = null) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) throw new Error(`FAIL: ${name} ${detail ? JSON.stringify(detail) : ""}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", e => errors.push(`pageerror: ${e.message}`));
  page.on("console", m => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

  // SC-211-01 & 02: 顶栏多标签与溢出折叠直接关闭无弹窗
  await page.goto(`${base}仿真原型UI.html?design=top-tabs-overflow`, { waitUntil: "networkidle" });
  await page.waitForSelector(".top-window-tabs .wtab.object-tab");
  await page.waitForTimeout(250);

  const beforeTabs = await page.locator(".top-window-tabs .wtab.object-tab").count();
  check("S01 溢出场景初始对象标签>3", beforeTabs > 3, { beforeTabs });

  // 折叠下拉已打开：先验证下拉内点击关闭直接关闭无弹窗
  const popVisible = await page.locator("#top-tabs-pop").isVisible();
  check("S02 折叠下拉初始可见", popVisible);
  const popRowsBefore = await page.locator("#top-tabs-pop .top-tabs-pop-row").count();
  await page.locator("#top-tabs-pop .top-tabs-pop-close").first().click();
  await page.waitForTimeout(150);
  const dialogAfterPopClose = await page.evaluate(() => Boolean(document.getElementById("dialog")?.open));
  const afterPopTabs = await page.locator(".top-window-tabs .wtab.object-tab").count();
  check("S03 折叠下拉点击关闭不弹确认弹窗", !dialogAfterPopClose);
  check("S04 折叠下拉点击关闭立即移除标签", afterPopTabs === beforeTabs - 1, { beforeTabs, afterPopTabs, popRowsBefore });

  // 顶栏直接点击关闭（含正在运行的项目标签）
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  const activeTabKey = await page.evaluate(() => document.querySelector(".top-window-tabs .wtab.object-tab.active")?.dataset.windowId || null);
  const firstVisibleClose = page.locator(".top-window-tabs .wtab.object-tab:not([hidden]) .w-close").first();
  const closingId = await page.locator(".top-window-tabs .wtab.object-tab:not([hidden])").first().getAttribute("data-window-id");
  await firstVisibleClose.click();
  await page.waitForTimeout(150);
  const dialogAfterTopClose = await page.evaluate(() => Boolean(document.getElementById("dialog")?.open));
  const tabsAfterTopClose = await page.locator(".top-window-tabs .wtab.object-tab").count();
  check("S05 顶栏点击对象Tab关闭不弹确认弹窗", !dialogAfterTopClose, { closingId });
  check("S06 顶栏点击关闭立即减少对象标签", tabsAfterTopClose === afterPopTabs - 1, { afterPopTabs, tabsAfterTopClose });
  if (closingId === activeTabKey) {
    const homeActive = await page.locator(".top-window-tabs .wtab.home-tab.active").count();
    check("S07 关闭当前激活标签后回到首页", homeActive === 1);
  } else {
    const stillActive = await page.evaluate((k) => document.querySelector(".top-window-tabs .wtab.active")?.dataset.windowId === k, activeTabKey);
    check("S07 关闭非激活标签保持当前激活窗口不变", stillActive, { activeTabKey });
  }
  await page.screenshot({ path: path.join(shotDir, "01-tabs-direct-close-light.png") });

  // SC-211-04: 主窗口关闭弹窗（浅色）
  await page.locator('.window-control.window-close').click();
  await page.waitForTimeout(160);
  const exitModalLight = await page.evaluate(() => {
    const d = document.getElementById("dialog");
    return {
      open: Boolean(d?.open),
      title: d?.querySelector(".dlg-h h2")?.textContent?.trim() || "",
      body: d?.querySelector(".dlg-b")?.textContent?.trim() || "",
      buttons: [...(d?.querySelectorAll(".dlg-f button") || [])].map(b => b.textContent?.trim() || ""),
    };
  });
  check("S08 主窗口关闭弹出精简确认框", exitModalLight.open && exitModalLight.title === "退出栖造？" && exitModalLight.body === "退出将结束所有运行中的任务。" && JSON.stringify(exitModalLight.buttons) === JSON.stringify(["取消", "退出"]), exitModalLight);
  await page.screenshot({ path: path.join(shotDir, "02-exit-modal-light.png") });

  // 点击取消关闭弹窗
  await page.locator('#dialog .dlg-f button', { hasText: "取消" }).click();
  await page.waitForTimeout(120);
  const closedAfterCancel = await page.evaluate(() => !document.getElementById("dialog")?.open);
  check("S09 点击取消关闭退出弹窗", closedAfterCancel);

  // 深色主题下的精简退出弹窗
  await page.locator('[data-act="theme"]').click();
  await page.waitForTimeout(140);
  await page.locator('.window-control.window-close').click();
  await page.waitForTimeout(160);
  const darkTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  check("S10 深色主题下精简退出弹窗打开", darkTheme === "dark" && await page.evaluate(() => Boolean(document.getElementById("dialog")?.open)));
  await page.screenshot({ path: path.join(shotDir, "03-exit-modal-dark.png") });

  // 点击退出触发确认动作
  await page.locator('#dialog .dlg-f button', { hasText: "退出" }).click();
  await page.waitForTimeout(160);
  const windowStateAfterConfirm = await page.evaluate(() => document.querySelector(".topbar")?.getAttribute("data-window-state"));
  check("S11 点击退出按钮确认关闭", windowStateAfterConfirm === "closed", { windowStateAfterConfirm });

  // SC-211-05: 窄屏 390×844 下精简退出弹窗
  await page.locator('[data-act="theme"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(160);
  await page.locator('.window-control.window-close').click();
  await page.waitForTimeout(160);
  const narrowBox = await page.evaluate(() => {
    const r = document.getElementById("dialog")?.getBoundingClientRect();
    return r ? { width: Math.round(r.width), right: Math.round(r.right), overflow: document.documentElement.scrollWidth > window.innerWidth } : null;
  });
  check("S12 窄屏390退出弹窗无横向溢出", narrowBox && narrowBox.right <= 390 && !narrowBox.overflow, narrowBox);
  await page.screenshot({ path: path.join(shotDir, "04-exit-modal-390.png") });

  // SC-211-03: 数据源对象标签（database-cr184 v30）点击关闭直接关闭无弹窗
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}仿真原型UI.html?design=database-cr184&open=orders,analytics&active=database:analytics`, { waitUntil: "networkidle" });
  await page.waitForSelector('.nc-window-tab[data-tab-key="database:analytics"]');
  await page.locator('.nc-window-tab[data-tab-key="database:analytics"] .tab-close').click();
  await page.waitForTimeout(150);
  const dbAfterClose = await page.evaluate(() => ({
    dialogOpen: document.getElementById("closeDialog")?.classList.contains("open"),
    tabs: [...document.querySelectorAll(".nc-window-tab")].map(el => ({ key: el.dataset.tabKey, active: el.classList.contains("active") })),
  }));
  check("S13 数据源对象Tab直关不弹确认框且激活项回首页", !dbAfterClose.dialogOpen && dbAfterClose.tabs.length === 2 && dbAfterClose.tabs[0].active && dbAfterClose.tabs[1].key === "database:orders", dbAfterClose);
  await page.screenshot({ path: path.join(shotDir, "05-database-tab-direct-close.png") });

  check("S14 设计验证零页面异常", errors.length === 0, errors);

  const summary = { timestamp: new Date().toISOString(), passed: checks.filter(c => c.ok).length, total: checks.length, errors, checks };
  fs.writeFileSync(path.resolve(root, "docs/Test/cr211-design-results.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`CR-211 DESIGN VERIFY: ${summary.passed}/${summary.total} passed, errors=${errors.length}`);
} finally {
  await browser.close();
  server.close();
}
