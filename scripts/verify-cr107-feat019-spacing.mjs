import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright");
const port = 4326, root = process.cwd(), result = [];
const output = "docs/Test/screenshots/cr107-dispatch-spacing"; await mkdir(output, { recursive: true });
const vite = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { stdio: "ignore", windowsHide: true });
let browser;
const inspect = async (page, selectors) => page.evaluate(selectors => selectors.map(selector => {
  const el = document.querySelector(selector), box = el.getBoundingClientRect(), dialog = el.closest("dialog").getBoundingClientRect(), style = getComputedStyle(el);
  return { selector, text: el.textContent, x: box.x - dialog.x, y: box.y - dialog.y, width: box.width, height: box.height,
    font: style.font, lineHeight: style.lineHeight, margin: style.margin, padding: style.padding, gap: style.gap, display: style.display };
}), selectors);
try {
  for (let i = 0; i < 90; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch {} await wait(100); }
  browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  for (const theme of ["light", "dark"]) for (const width of [1280, 390]) {
    const label = `${theme}-${width}`, height = width === 390 ? 844 : 720;
    const software = await browser.newPage({ viewport: { width, height } }), design = await browser.newPage({ viewport: { width, height } });
    await software.goto(`http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-recovery/?theme=${theme}&comparison=1&project=spacing-${label}`);
    await software.getByRole("button", { name: "打开派发" }).click(); await software.getByText("验收标准与设计场景", { exact: true }).waitFor();
    await design.goto(`http://127.0.0.1:${port}/docs/UI/task-execution-status/dispatch/index.html?theme=${theme}`);
    await design.locator("#open-feature").click(); await design.locator("#mode-STORY-041").waitFor(); await wait(800);
    const actual = await inspect(software, [".rd-head", ".rd-context", ".rd-scope", ".rd-note", ".rd-facts", ".rd-heading", ".rd-story", ".rd-story label", ".rd-story select", ".rd-footer"]);
    const expected = await inspect(design, [".dispatch-head", ".dispatch-main>div:first-child>.muted", ".dispatch-scope", ".dispatch-main>.notice", ".dispatch-meta", ".dispatch-evidence-title", ".dispatch-story", ".dispatch-story label", ".dispatch-story select", ".dispatch-foot"]);
    const deltas = actual.map((value, index) => ({ selector: value.selector, y: value.y - expected[index].y, height: value.height - expected[index].height, width: value.width - expected[index].width }));
    result.push({ label, actual, expected, deltas });
    await software.locator(".rd-dialog").screenshot({ path: `${output}/${label}-software.png` });
    await design.locator("#dispatch-dialog").screenshot({ path: `${output}/${label}-design.png` });
    if (!process.argv.includes("--audit")) for (const delta of deltas) {
      assert(Math.abs(delta.y) <= 0.1 && Math.abs(delta.height) <= 0.1 && Math.abs(delta.width) <= 0.1, `${label} ${delta.selector}: ${JSON.stringify(delta)}`);
    }
    await software.close(); await design.close();
  }
} finally {
  await writeFile(`docs/Test/cr107-dispatch-spacing${process.argv.includes("--audit") ? "-before" : "-after"}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result.map(item => ({ label: item.label, deltas: item.deltas })))); await browser?.close(); vite.kill();
}
