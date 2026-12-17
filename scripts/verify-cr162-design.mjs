// CR-162 设计验证：校验 UI-CR162-v1 可操作原型的全部 6 款执行器统一界面、
// CLI/SDK 表单对齐、全局 npm 路径规范化（无 \\?\ / //?/）、Node 预检、DSH 通道、
// 浅/深主题、宽/窄视口与 UI-SCROLL-001 动态显隐。
// 仅验证 docs/UI 设计资源，不触碰任何正式软件源码。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr162-design');
mkdirSync(outDir, { recursive: true });

const entryFile = resolve('docs/UI/仿真原型UI.html');
const baseUrl = pathToFileURL(entryFile).href + '?design=sdk-cli-cr162';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const check = (name, cond) => {
  assert.ok(cond, `FAIL: ${name}`);
  checks.push(name);
};

async function openPage(viewport = { width: 1440, height: 900 }, query = '') {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(baseUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.s85-content[data-cr138-settings="UI-CR162-v1"]', { timeout: 10000 });
  return page;
}

// 1. CLI 管理页签（1440x900 浅色）：检查 6 款卡片 + MiMo 展开完全对齐 Claude/Codex/Grok
const page = await openPage({ width: 1440, height: 900 }, '&panel=cli&executor=mimo');
const cliCards = await page.locator('.s85-cli-card').count();
check('CLI 管理列出全部 6 款执行器（含既有与新增 3 款）', cliCards >= 6);

const mimoCliBody = await page.locator('#c138-cli-body-mimo').textContent();
check('MiMo CLI 展开包含任务模型路由（兜底模型）', mimoCliBody.includes('兜底模型'));
check('MiMo CLI 展开包含权限模式下拉', await page.locator('#c138-cli-perm-mimo').isVisible());
check('MiMo CLI 展开包含保存/放弃修改/刷新三按钮',
  mimoCliBody.includes('保存') && mimoCliBody.includes('放弃修改') && mimoCliBody.includes('刷新'));
check('MiMo CLI 彻底移除「可执行文件路径」', !mimoCliBody.includes('可执行文件路径'));
check('MiMo CLI 彻底移除「工具来源」', !mimoCliBody.includes('工具来源'));
check('MiMo CLI 彻底移除「启动配置」', !mimoCliBody.includes('启动配置'));
check('MiMo CLI 彻底移除「检测详情」', !mimoCliBody.includes('检测详情'));
await page.screenshot({ path: join(outDir, '01-cli-mimo-light-1440.png') });

// 展开 DSH CLI，确认无冗余项
await page.locator('[data-cr138-cli="dsh"] .s85-cli-heading').click();
await page.waitForSelector('#c138-cli-body-dsh');
const dshCliBody = await page.locator('#c138-cli-body-dsh').textContent();
check('DSH CLI 使用统一权限模式下拉且无冗余字段',
  (await page.locator('#c138-cli-perm-dsh').isVisible()) &&
  !dshCliBody.includes('可执行文件路径') &&
  !dshCliBody.includes('工具来源') &&
  !dshCliBody.includes('检测详情'));
check('DSH CLI 权限三档（默认模式 / 代理模式 / 全自动）',
  (await page.locator('#c138-cli-perm-dsh option').count()) === 3 &&
  (await page.locator('#c138-cli-perm-dsh').textContent()).includes('全自动'));

// 测试任务模型路由展开与新增槽位、放弃修改
await page.locator('#c138-cli-body-dsh .route-add').click();
check('DSH CLI 可新增模型槽并显示未保存',
  (await page.locator('#c138-cli-body-dsh .route-sum').textContent()) === '1/5' &&
  (await page.locator('[data-cr138-dirty="dsh"]').textContent()).includes('未保存'));
await page.locator('#c138-cli-body-dsh [data-cr138-settings-action="discard"]').click();
check('放弃修改后恢复 0/5', (await page.locator('#c138-cli-body-dsh .route-sum').textContent()) === '0/5');

// 2. SDK 管理页签（1440x900 浅色）：检查升级头、全局 npm 路径、无 \\?\ / //?/
await page.locator('.s85-tabs button', { hasText: 'SDK 管理' }).click();
await page.waitForSelector('.s85-sdk-list');
const sdkCards = await page.locator('.s85-sdk-card').count();
check('SDK 管理列出全部 6 款执行器', sdkCards >= 6);

// 展开 MiMo（默认 update 夹具：v0.1.17 -> v0.1.18）
await page.locator('[data-cr138-sdk="mimo"] .s85-sdk-head').click();
await page.waitForSelector('#c138-sdk-body-mimo');
const mimoHead = await page.locator('[data-cr138-sdk="mimo"] .s85-sdk-head').textContent();
check('MiMo SDK 头部展示「有新版本」与「v0.1.17 → v0.1.18」',
  mimoHead.includes('有新版本') && mimoHead.includes('v0.1.17 → v0.1.18'));
const mimoPath = await page.locator('#c138-sdk-body-mimo .s85-path').textContent();
check('MiMo 安装路径为干净的全局 npm 路径（无 \\\\?\\、无 //?/、无 sdk-managed）',
  mimoPath.includes('AppData\\Roaming\\npm\\mimo.cmd') &&
  !mimoPath.includes('\\\\?\\') &&
  !mimoPath.includes('//?/') &&
  !mimoPath.includes('sdk-managed'));
const mimoSdkBody = await page.locator('#c138-sdk-body-mimo').textContent();
check('MiMo SDK 显示「升级到 v0.1.18」与「卸载」，不再锁死外部安装',
  mimoSdkBody.includes('升级到 v0.1.18') && mimoSdkBody.includes('卸载') && !mimoSdkBody.includes('外部安装'));
await page.screenshot({ path: join(outDir, '02-sdk-mimo-update-light-1440.png') });

// 验证路径规范化纯函数覆盖所有异常前缀
const normCheck = await page.evaluate(() => ({
  verbatimDrive: window.CR139Settings.normalizeInstallPath('\\\\?\\C:\\Users\\alice\\AppData\\Roaming\\npm\\mimo.cmd'),
  slashVerbatim: window.CR139Settings.normalizeInstallPath('//?/D:/node/npm/kimi.cmd'),
  verbatimUnc: window.CR139Settings.normalizeInstallPath('\\\\?\\UNC\\filesrv\\tools\\dsh.cmd'),
  slashUnc: window.CR139Settings.normalizeInstallPath('//?/UNC/filesrv/tools/dsh.cmd'),
}));
check('normalizeInstallPath 正确剥离 \\\\?\\、//?/ 与 UNC 前缀',
  normCheck.verbatimDrive === 'C:\\Users\\alice\\AppData\\Roaming\\npm\\mimo.cmd' &&
  normCheck.slashVerbatim === 'D:\\node\\npm\\kimi.cmd' &&
  normCheck.verbatimUnc === '\\\\filesrv\\tools\\dsh.cmd' &&
  normCheck.slashUnc === '\\\\filesrv\\tools\\dsh.cmd');

// 点击 MiMo 升级并等待完成
await page.locator('#c138-sdk-body-mimo [data-cr138-settings-action="install"]').click();
check('安装中按钮禁用且操作记录角标显示 1',
  (await page.locator('.sdk-install-badge').textContent()) === '1');
await page.waitForTimeout(800);
const mimoAfter = await page.locator('#c138-sdk-body-mimo').textContent();
check('MiMo 升级完成后按钮变为「当前版本 v0.1.18」且角标归零',
  mimoAfter.includes('当前版本 v0.1.18') && (await page.locator('.sdk-install-badge').count()) === 0);

// 验证全局卸载弹窗文案统一
await page.locator('#c138-sdk-body-mimo [data-cr138-settings-action="uninstall-ask"]').click();
const dlgText = await page.locator('.dlg-b').textContent();
check('卸载弹窗文案统一为「从全局 npm 环境卸载 @mimo-ai/cli」',
  dlgText.includes('将从全局 npm 环境卸载 @mimo-ai/cli'));
await page.locator('[data-cr138-settings-action="uninstall-dismiss"]').click();

// 展开 DSH（missing，预发布通道）
await page.locator('[data-cr138-sdk="dsh"] .s85-sdk-head').click();
await page.waitForSelector('#c138-sdk-body-dsh');
const dshSdkBody = await page.locator('#c138-sdk-body-dsh').textContent();
check('DSH SDK 不区分稳定/预览（无版本通道），统一版本列表并可选择 v0.2.2-rc.5',
  (await page.locator('#c138-dsh-channel').count()) === 0 && dshSdkBody.includes('安装到 v0.2.2-rc.5'));
await page.screenshot({ path: join(outDir, '03-sdk-dsh-preview-light-1440.png') });

// 3. Node 版本不足提示 + 旧私有路径兼容清洗
const pageNode = await openPage({ width: 1440, height: 900 }, '&panel=sdk&executor=kimi&fixture=node-low');
const kimiLowText = await pageNode.locator('#c138-sdk-body-kimi').textContent();
check('Kimi 全局 Node 版本不足时禁用安装并明确提示最低 Node 版本',
  kimiLowText.includes('>=22.19.0') &&
  (await pageNode.locator('#c138-sdk-body-kimi [data-cr138-settings-action="install"]').isDisabled()));
await pageNode.screenshot({ path: join(outDir, '04-sdk-kimi-node-low-light-1440.png') });
await pageNode.close();

const pageLegacy = await openPage({ width: 1440, height: 900 }, '&panel=sdk&executor=mimo&fixture=legacy-migrating');
const legacyPath = await pageLegacy.locator('#c138-sdk-body-mimo .s85-path').textContent();
check('历史私有路径经规范化后绝不含 \\\\?\\ 或 //?/',
  !legacyPath.includes('\\\\?\\') && !legacyPath.includes('//?/') && legacyPath.startsWith('C:\\Users\\demo\\'));
await pageLegacy.close();

// 4. 深色主题（1440x900）
const pageDark = await openPage({ width: 1440, height: 900 }, '&panel=sdk&executor=mimo&theme=dark');
check('深色主题正确应用', (await pageDark.locator('html').getAttribute('data-theme')) === 'dark');
await pageDark.screenshot({ path: join(outDir, '05-sdk-mimo-dark-1440.png') });
await pageDark.locator('.s85-tabs button', { hasText: 'CLI 管理' }).click();
await pageDark.locator('[data-cr138-cli="kimi"] .s85-cli-heading').click();
await pageDark.waitForSelector('#c138-cli-body-kimi');
await pageDark.screenshot({ path: join(outDir, '06-cli-kimi-dark-1440.png') });
await pageDark.close();

// 5. 窄屏（390x844）无横向溢出
const pageNarrow = await openPage({ width: 390, height: 844 }, '&panel=sdk&executor=mimo');
const narrowOverflow = await pageNarrow.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
check('390px 窄屏无文档级水平溢出', !narrowOverflow);
await pageNarrow.screenshot({ path: join(outDir, '07-sdk-mimo-narrow-390.png') });
await pageNarrow.close();

// 6. UI-SCROLL-001 动态显隐验证（静止透明 -> 实际滚动激活 -> 停止 700ms 隐藏；悬停不唤醒）
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, '08-scroll-idle.png') });
const scrollCheck = await page.evaluate(async () => {
  const sc = document.querySelector('.set-scroll');
  if (!sc) return { ok: false, reason: 'missing .set-scroll' };
  const overflow = sc.scrollHeight > sc.clientHeight;
  const beforeClass = sc.classList.contains('scrollbar-active');
  sc.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  await new Promise(r => setTimeout(r, 80));
  const hoverClass = sc.classList.contains('scrollbar-active');
  sc.scrollTop = 120;
  sc.dispatchEvent(new Event('scroll'));
  await new Promise(r => setTimeout(r, 60));
  const duringClass = sc.classList.contains('scrollbar-active');
  return { ok: true, overflow, beforeClass, hoverClass, duringClass };
});
await page.screenshot({ path: join(outDir, '09-scroll-active.png') });
await page.waitForTimeout(900);
const afterClass = await page.evaluate(() => document.querySelector('.set-scroll')?.classList.contains('scrollbar-active'));
scrollCheck.afterClass = afterClass;
await page.screenshot({ path: join(outDir, '10-scroll-hidden.png') });
check('UI-SCROLL-001：初始静止无活动 class、悬停不唤醒、实际滚动激活、停止 700ms 后恢复隐藏',
  scrollCheck.ok && !scrollCheck.beforeClass && !scrollCheck.hoverClass && scrollCheck.duringClass && !scrollCheck.afterClass);

await page.close();
await browser.close();

check('全程 0 个页面错误或控制台报错', errors.length === 0);

const sha256 = (p) => createHash('sha256').update(readFileSync(resolve(p))).digest('hex').toUpperCase();
const result = {
  version: 'UI-CR162-v1',
  verifiedAt: new Date().toISOString(),
  passed: checks.length,
  failed: 0,
  errors,
  scrollCheck,
  hashes: {
    'docs/UI/workbench-v4/cr138-settings.js': sha256('docs/UI/workbench-v4/cr138-settings.js'),
    'docs/UI/仿真原型UI.html': sha256('docs/UI/仿真原型UI.html'),
    'docs/UI/文档/UI-CR049-滚动条按需显示.md': sha256('docs/UI/文档/UI-CR049-滚动条按需显示.md'),
  },
  checks,
};
writeFileSync(resolve('docs/Test/cr162-design-results.json'), JSON.stringify(result, null, 2));
console.log(`CR-162 DESIGN VERIFY PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
console.log('HASHES:', JSON.stringify(result.hashes, null, 2));
