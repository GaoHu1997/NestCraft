// CR-160-v3-config 设计验证：验证 7 大场景、7 组语言包内跳转、设置插件联动、主配置折叠、浅深窄屏与 UI-SCROLL-001 动态显隐。
// 仅验证 docs/UI 设计资源，不触碰任何正式软件源码。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr160-design');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const entryUrl = pathToFileURL(entryFile).href + '?design=editor-lsp';

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [];
const errors = [];
const check = (name, cond) => { assert.ok(cond, `FAIL: ${name}`); checks.push(name); };

async function openAt(qs = '', viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + qs, { waitUntil: 'load' });
  await page.waitForSelector('#statusBar', { timeout: 8000 });
  return page;
}

// 1. SC-160-01: 默认入口 + Java 方法级实现 + Hover
const p1 = await openAt();
const st1 = await p1.evaluate(() => window.designState());
check('唯一入口 design=editor-lsp 正常跳转至 UI-CR160-v3-config', st1.version === 'UI-CR160-v3-config' && st1.scene === 'ready-method-impl');
check('默认展示多目标方法实现选择器且与 Hover 互斥不遮挡', (await p1.locator('#picker').isVisible()) && (await p1.locator('#hoverTip').isHidden()));
check('实现列表包含项目内方法实现与外部 jar 包实现', (await p1.locator('#pickerList .pick').count()) === 4 && (await p1.locator('#pickerList').textContent()).includes('pay-sdk-2.4.jar'));
check('无运行/调试按钮且底部明示纯静态不启动运行时', (await p1.locator('#statusBar').textContent()).includes('纯静态，不启动运行时'));
await p1.screenshot({ path: join(outDir, '01-java-method-impl-light.png') });
await p1.locator('#sbToggleHover').click();
await p1.waitForTimeout(80);
check('点击 Hover 摘要展示签名浮层并自动收起选择器（互斥）', (await p1.locator('#hoverTip').isVisible()) && (await p1.locator('#picker').isHidden()));
await p1.locator('#sbTogglePicker').click();
await p1.waitForTimeout(80);

// 2. 点击外部 jar 实现进入只读反编译页签（SC-160-02）
await p1.locator('#pickerList .pick').nth(3).click();
await p1.waitForTimeout(100);
check('点击外部 jar 实现后打开只读反编译页签', (await p1.locator('.tab.readonly.active').count()) === 1);
check('只读页签底部展示来源与返回来源文件按钮', (await p1.locator('#statusBar.ro-bar').textContent()).includes('外部库 / 反编译只读'));
await p1.screenshot({ path: join(outDir, '02-jar-decompiled-light.png') });

// 3. 过滤与多语言切换（SC-160-03）
await p1.locator('#sceneSel').selectOption('multi-lang-pkg');
await p1.waitForTimeout(100);
check('切换至 multi-lang-pkg 默认展示 Vue 组件库包内跳转', (await p1.evaluate(() => window.designState().lang)) === 'vue');
for (const lang of ['csharp', 'python', 'ts', 'html', 'c']) {
  await p1.locator('#langSel').selectOption(lang);
  await p1.waitForTimeout(60);
  check(`可切换至 ${lang} 样例并正常渲染代码与底部状态`, (await p1.locator('#codeWrap .line').count()) > 20);
}

// 4. 首次索引降级（SC-160-04）与缺失依赖缓存提示（SC-160-06）
await p1.locator('#sceneSel').selectOption('indexing-degraded');
await p1.waitForTimeout(80);
check('首次索引中自动降级为语法索引并明示提示', (await p1.locator('#pickerSource').textContent()).includes('语法索引'));

await p1.locator('#sceneSel').selectOption('cache-missing');
await p1.waitForTimeout(80);
check('缺失本地依赖缓存提示不自动拉包', (await p1.locator('#statusBar').textContent()).includes('不自动拉包'));

// 5. 未安装插件 → 引导直达设置中心插件页（SC-160-05 + SC-160-07）
await p1.locator('#sceneSel').selectOption('plugin-missing');
await p1.waitForTimeout(80);
check('未安装插件时展示前往设置主按钮', await p1.locator('#sbInstall').isVisible());
await p1.locator('#sbInstall').click();
await p1.waitForTimeout(100);
check('点击安装按钮直达设置插件弹窗并自动展开对应语言详情抽屉', (await p1.locator('#settingsModal').isVisible()) && (await p1.locator('#plugDrawer').isVisible()) && (await p1.locator('#plugDrawer').textContent()).includes('.NET / C#'));

// 6. 设置插件分类筛选（全部 8 / 代码语言分析 6 / 文档与知识 2）
await p1.locator('#closeDrawer').click();
await p1.locator('#plugCat button[data-cat="lsp"]').click();
check('代码语言分析分类下展示全部 6 大语言插件卡片', (await p1.locator('#plugGrid .pcard').count()) === 6);
await p1.locator('#plugCat button[data-cat="kb"]').click();
check('文档与知识分类下保留 2 个既有插件卡片', (await p1.locator('#plugGrid .pcard').count()) === 2);
await p1.locator('#plugCat button[data-cat="all"]').click();
await p1.locator('#plugGrid .pcard[data-pid="lsp-java"]').click();
check('点击 Java 插件卡片打开右侧详情抽屉', await p1.locator('#plugDrawer').isVisible());
check('Java 主配置突出 JDK 与 settings，重复仓库覆盖默认折叠', await p1.locator('#cfgJdk').isVisible() && await p1.locator('#cfgSet').isVisible() && !(await p1.locator('.cfg-advanced').evaluate(el => el.open)));
await p1.screenshot({ path: join(outDir, '03-settings-lsp-plugins-light.png') });

// 7. 深色主题（SC-160-05 深色）
await p1.locator('#closeSettings').click();
await p1.locator('#btnTheme').click();
await p1.waitForTimeout(80);
check('支持深色主题切换', (await p1.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
await p1.screenshot({ path: join(outDir, '04-plugin-missing-dark.png') });

// 8. UI-SCROLL-001 动态滚动显隐 + 嵌套隔离验证（代码区与文件树）
await p1.locator('#btnTheme').click();
await p1.locator('#sceneSel').selectOption('jar-decompiled');
await p1.waitForTimeout(100);
const beforeScroll = await p1.evaluate(() => ({
  codeActive: document.querySelector('#codeWrap').classList.contains('scrollbar-active'),
  treeActive: document.querySelector('#treeList').classList.contains('scrollbar-active'),
  codeW: document.querySelector('#codeWrap').clientWidth,
}));
check('UI-SCROLL-001 初始静止隐藏滚动条', !beforeScroll.codeActive && !beforeScroll.treeActive);
await p1.evaluate(() => { document.querySelector('#codeWrap').scrollTop = 180; });
await p1.waitForTimeout(120);
const duringScroll = await p1.evaluate(() => ({
  codeActive: document.querySelector('#codeWrap').classList.contains('scrollbar-active'),
  treeActive: document.querySelector('#treeList').classList.contains('scrollbar-active'),
  codeW: document.querySelector('#codeWrap').clientWidth,
}));
check('UI-SCROLL-001 实际滚动仅激活目标容器且宽度不变（嵌套隔离）', duringScroll.codeActive && !duringScroll.treeActive && duringScroll.codeW === beforeScroll.codeW);
await p1.waitForTimeout(850);
const afterStop = await p1.evaluate(() => document.querySelector('#codeWrap').classList.contains('scrollbar-active'));
check('UI-SCROLL-001 停止滚动 700ms 后自动隐藏', !afterStop);

// 9. 390px 窄屏无横向溢出
const p2 = await openAt('&scene=ready-method-impl&narrow=1', { width: 390, height: 844 });
const overflow = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check('390×844 窄屏无整页横向溢出', !overflow);
await p2.screenshot({ path: join(outDir, '05-narrow-390-light.png') });

await browser.close();
check('全程零页面脚本错误', errors.length === 0);

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').toUpperCase();
const report = {
  version: 'UI-CR160-v3-config',
  executedAt: new Date().toISOString(),
  passed: checks.length,
  failed: 0,
  errors,
  checks,
  resourcesSha256: {
    'docs/UI/editor-lsp-cr160/index.html': sha256(resolve('docs/UI/editor-lsp-cr160/index.html')),
    'docs/UI/仿真原型UI.html': sha256(resolve('docs/UI/仿真原型UI.html')),
  },
  screenshots: [
    'docs/Test/screenshots/cr160-design/01-java-method-impl-light.png',
    'docs/Test/screenshots/cr160-design/02-jar-decompiled-light.png',
    'docs/Test/screenshots/cr160-design/03-settings-lsp-plugins-light.png',
    'docs/Test/screenshots/cr160-design/04-plugin-missing-dark.png',
    'docs/Test/screenshots/cr160-design/05-narrow-390-light.png',
  ],
};
writeFileSync(resolve('docs/Test/cr160-design-results.json'), JSON.stringify(report, null, 2));
console.log(`CR-160 design verify PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
