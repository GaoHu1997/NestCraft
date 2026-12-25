// CR-194 设计验证（UI-CR194 / UI-CR164-v5 搜索子页 Keenable 增量）。
// 仅验证 docs/UI 设计资源：唯一入口 仿真原型UI.html?design=abilities-cr164。
// 覆盖：4 引擎卡、Keenable 徽标/三态/配置面板/公共档与 API Key 两档、测试就近结果、
// Tavily 配置回归、保存/还原与脏状态、深色、390px 窄屏、UI-SCROLL-001 700ms 动态与输入选区。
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

const outDir = resolve('docs/Test/screenshots/cr194-design');
mkdirSync(outDir, { recursive: true });
const entryUrl = pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href + '?design=abilities-cr164';

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

const checks = [];
const errors = [];
const shots = [];
const check = (name, cond) => {
  assert.ok(cond, `FAIL: ${name}`);
  checks.push(name);
};

async function openPage(viewport, query) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(entryUrl + query, { waitUntil: 'load' });
  await page.waitForSelector('.set-modal', { timeout: 8000 });
  return page;
}

async function shot(page, name, resetScroll = true) {
  await page.evaluate((reset) => {
    const host = document.getElementById('toast-host');
    if (host) host.innerHTML = '';
    if (reset) { const panel = document.getElementById('cap-panel'); if (panel) panel.scrollTop = 0; }
  }, resetScroll);
  await page.waitForTimeout(80);
  await page.screenshot({ path: join(outDir, name) });
  shots.push(name);
}

const wrapText = (page, id, selector) => page.locator(`[data-eng-wrap="${id}"] ${selector}`).innerText();
const pillClass = (page, id, text) => page.evaluate(({ id, text }) => {
  const pills = Array.from(document.querySelectorAll(`[data-eng-wrap="${id}"] .eng-title-row .pill`));
  const hit = pills.find((p) => p.textContent.trim() === text);
  return hit ? hit.className : null;
}, { id, text });

// ================= 1. 搜索主场景（1440×900，浅色） =================
let page = await openPage({ width: 1440, height: 900 }, '&scene=search');
check('设计版本为 UI-CR164-v5（CR-194 搜索接入 Keenable）', (await page.title()).includes('UI-CR164-v5'));
check('能力管理搜索页签计数为 3/4', (await page.locator('#tab-count-search').textContent()).trim() === '3/4');
check('搜索引擎回退链渲染 4 张引擎卡', await page.locator('.eng-wrap').count() === 4);
const order = await page.locator('.eng-wrap').evaluateAll((els) => els.map((e) => e.getAttribute('data-eng-wrap')));
check('回退链顺序：bing → ddg → keenable（启用）→ tavily（停用）', JSON.stringify(order) === JSON.stringify(['bing', 'ddg', 'keenable', 'tavily']));
check('Keenable 序号为 #3、Tavily 停用为 —',
  (await page.locator('[data-eng-wrap="keenable"] .eng-rank').innerText()).trim() === '#3' &&
  (await page.locator('[data-eng-wrap="tavily"] .eng-rank').innerText()).trim() === '—');
check('Keenable 卡片有 K 徽章', (await page.locator('[data-eng-wrap="keenable"] .eng-emblem').innerText()).trim() === 'K');
check('Keenable 徽标为「API Key / 公共档」且为 API Key 警示样式',
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('API Key / 公共档') &&
  (await pillClass(page, 'keenable', 'API Key / 公共档'))?.includes('warn'));
check('Keenable 启用未配置 Key 显示蓝色状态「已启用 · 公共档」',
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用 · 公共档') &&
  (await pillClass(page, 'keenable', '已启用 · 公共档'))?.includes('blue'));
check('Keenable 说明文案包含公共档与按 IP 限流', (await wrapText(page, 'keenable', '.eng-desc')).includes('公共档') && (await wrapText(page, 'keenable', '.eng-desc')).includes('按 IP 限流'));
check('Keenable 配置面板默认展开（API 地址 + API Key）',
  await page.locator('#keenable-base-input').count() === 1 &&
  await page.locator('#keenable-key-input').count() === 1);
check('Keenable 默认 API 地址为 https://api.keenable.ai',
  (await page.locator('#keenable-base-input').inputValue()) === 'https://api.keenable.ai');
check('Keenable API Key 为密码框、未配置提示与占位正确',
  (await page.locator('#keenable-key-input').getAttribute('type')) === 'password' &&
  (await page.locator('#keenable-key-input').getAttribute('placeholder')).includes('可留空使用公共档') &&
  (await page.locator('[data-eng-wrap="keenable"] .field-hint').innerText()).trim() === '未配置（将使用公共档）');
check('Keenable 面板说明包含公共档限流与密钥托管说明',
  (await page.locator('[data-eng-wrap="keenable"] .eng-config-note').innerText()).includes('公共档') &&
  (await page.locator('[data-eng-wrap="keenable"] .eng-config-note').innerText()).includes('本机受管密钥文件'));
check('就近内联测试结果 3 条：Bing 成功、DDG 失败、Keenable 公共档成功',
  await page.locator('.eng-wrap .eng-test-bar').count() === 3 &&
  (await wrapText(page, 'bing', '.eng-test-bar')).includes('成功') &&
  (await wrapText(page, 'ddg', '.eng-test-bar')).includes('失败（rate_limit）') &&
  (await wrapText(page, 'keenable', '.eng-test-bar')).includes('成功 · 公共档 · 返回 8 条结果'));
check('测试结果位于对应引擎卡正下方（Keenable 测试条在 keenable wrap 内）',
  await page.locator('[data-eng-wrap="keenable"] .eng-test-bar').count() === 1);
await shot(page, '01-search-keenable-public-1440.png');

// --- 配置面板切换与 Tavily 回归 ---
await page.locator('[data-eng-cfg="tavily"]').click();
check('展开 Tavily 配置面板：保留既有 API 地址与 Key 输入，Keenable 面板收起',
  await page.locator('#tavily-base-input').count() === 1 &&
  (await page.locator('#tavily-base-input').inputValue()) === 'https://api.tavily.com' &&
  await page.locator('#keenable-base-input').count() === 0);
check('Tavily 未配置占位仍为「填写 Tavily API Key」',
  (await page.locator('#tavily-key-input').getAttribute('placeholder')) === '填写 Tavily API Key');
await shot(page, '02-search-tavily-config-1440.png');
await page.locator('[data-eng-cfg="keenable"]').click();
check('切回 Keenable 配置面板', await page.locator('#keenable-base-input').count() === 1);

// --- Tavily 保持未配置将跳过（打开 Tavily 开关后） ---
await page.locator('[data-eng-toggle="tavily"]').click();
check('启用 Tavily 后计数 4/4 且状态仍为「未配置，将跳过」',
  (await page.locator('#tab-count-search').textContent()).trim() === '4/4' &&
  (await wrapText(page, 'tavily', '.eng-title-row')).includes('未配置，将跳过') &&
  (await pillClass(page, 'tavily', '未配置，将跳过'))?.includes('warn'));
check('Tavily 仍使用「API Key」徽标（无公共档字样）', (await wrapText(page, 'tavily', '.eng-title-row')).includes('API Key') && !(await wrapText(page, 'tavily', '.eng-title-row')).includes('公共档'));
await page.locator('#act-search-test-all').click();
await page.waitForFunction(() => document.querySelectorAll('.eng-test-bar.ok, .eng-test-bar.fail, .eng-test-bar.skip').length === 4, null, { timeout: 8000 });
check('测试全部：Keenable 公共档成功、Tavily 未配置跳过、Bing 成功、DDG 失败',
  (await wrapText(page, 'keenable', '.eng-test-bar')).includes('成功 · 公共档') &&
  (await wrapText(page, 'tavily', '.eng-test-bar')).includes('已跳过') &&
  (await wrapText(page, 'bing', '.eng-test-bar')).includes('成功') &&
  (await wrapText(page, 'ddg', '.eng-test-bar')).includes('失败（rate_limit）'));
await shot(page, '03-search-tests-all-1440.png');

// --- 脏状态、输入节点/焦点/选区保持 ---
const inputState = await page.evaluate(async () => {
  const base = document.getElementById('keenable-base-input');
  base.focus();
  const nodeBefore = base;
  base.value = 'https://api.keenable.ai/';
  base.dispatchEvent(new Event('input', { bubbles: true }));
  base.setSelectionRange(4, 9);
  await new Promise((r) => setTimeout(r, 30));
  const same = document.getElementById('keenable-base-input') === nodeBefore;
  const focusKept = document.activeElement === nodeBefore;
  const sel = [nodeBefore.selectionStart, nodeBefore.selectionEnd];
  const dirtyBase = document.querySelector('.dock-status.dirty') !== null;
  return { same, focusKept, sel, dirtyBase };
});
check('Keenable API 地址输入保持同一节点、焦点与选区且触发未保存状态',
  inputState.same && inputState.focusKept && inputState.sel[0] === 4 && inputState.sel[1] === 9 && inputState.dirtyBase);
const keyState = await page.evaluate(async () => {
  const key = document.getElementById('keenable-key-input');
  key.focus();
  key.value = 'keen_test_placeholder';
  key.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  const same = document.getElementById('keenable-key-input') === key && document.activeElement === key;
  return { same };
});
check('Keenable API Key 输入保持节点与焦点', keyState.same);
await page.locator('#search-disclosure-btn').click();
check('草稿填写 Keenable API Key 后重绘状态显示为「已启用」', (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用'));
await page.locator('#search-disclosure-btn').click();
await page.locator('#search-reset-btn').click();
check('还原后草稿密钥清空、地址恢复默认、未保存标记消失',
  (await page.locator('#keenable-base-input').inputValue()) === 'https://api.keenable.ai' &&
  (await page.locator('#keenable-key-input').inputValue()) === '' &&
  await page.locator('.dock-status.dirty').count() === 0);
// 保存带 Key 场景：重置后重新启用 Keenable，填写 Key 后保存
if ((await page.locator('[data-eng-toggle="keenable"]').getAttribute('aria-checked')) === 'false') {
  await page.locator('[data-eng-toggle="keenable"]').click();
}
check('重置后重新启用 Keenable，状态回到「已启用 · 公共档」', (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用 · 公共档'));
await page.locator('#keenable-key-input').fill('keen_test_placeholder');
check('填写 Keenable Key 后底栏显示未保存改动', await page.locator('.dock-status.dirty').count() === 1);
await page.locator('#search-save-btn').click();
await page.waitForTimeout(120);
check('保存后 Keenable 状态变为「已启用」、面板提示「已配置」且密钥不再回显',
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用') &&
  (await page.locator('#keenable-key-input').inputValue()) === '' &&
  (await page.locator('[data-eng-wrap="keenable"] .field-hint').innerText()).trim() === '已配置' &&
  (await page.locator('#keenable-key-input').getAttribute('placeholder')) === '已配置（留空保持不变）');
check('保存后测试入口仍可用、未保存标记消失', await page.locator('.dock-status.dirty').count() === 0);
await shot(page, '04-search-keenable-saved-key-1440.png');
await page.close();

// ================= 2. Keenable 已配置 API Key 场景 =================
page = await openPage({ width: 1440, height: 900 }, '&scene=search-keenable-key');
check('已配置 Key 场景：状态为「已启用」（ok），徽标仍含 API Key / 公共档',
  (await pillClass(page, 'keenable', '已启用'))?.includes('ok') &&
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('API Key / 公共档'));
check('已配置 Key 场景：field-hint「已配置」、占位「已配置（留空保持不变）」、输入框不回显',
  (await page.locator('[data-eng-wrap="keenable"] .field-hint').innerText()).trim() === '已配置' &&
  (await page.locator('#keenable-key-input').getAttribute('placeholder')) === '已配置（留空保持不变）' &&
  (await page.locator('#keenable-key-input').inputValue()) === '');
check('已配置 Key 场景：测试结果标注 API Key 档', (await wrapText(page, 'keenable', '.eng-test-bar')).includes('成功 · API Key'));
await shot(page, '05-search-keenable-key-1440.png');
await page.close();

// ================= 3. Keenable 停用态场景 =================
page = await openPage({ width: 1440, height: 900 }, '&scene=search-keenable-off');
check('停用态：Keenable 位于停用区、序号 —、状态「已停用」',
  (await page.locator('.eng-wrap').last().getAttribute('data-eng-wrap')) === 'keenable' &&
  (await page.locator('[data-eng-wrap="keenable"] .eng-rank').innerText()).trim() === '—' &&
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('已停用') &&
  (await pillClass(page, 'keenable', '已停用'))?.includes('muted'));
check('停用态：开关 aria-checked=false、卡片仍保留 K 徽章与公共档徽标',
  (await page.locator('[data-eng-toggle="keenable"]').getAttribute('aria-checked')) === 'false' &&
  (await page.locator('[data-eng-wrap="keenable"] .eng-emblem').innerText()).trim() === 'K' &&
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('API Key / 公共档'));
check('停用态：配置面板仍可展开且无测试结果条', await page.locator('#keenable-base-input').count() === 1 && await page.locator('[data-eng-wrap="keenable"] .eng-test-bar').count() === 0);
await shot(page, '06-search-keenable-off-1440.png');
await page.locator('[data-eng-toggle="keenable"]').click();
check('在停用态打开开关后 Keenable 进入回退链并显示「已启用 · 公共档」',
  (await page.locator('#tab-count-search').textContent()).trim() === '3/4' &&
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用 · 公共档'));
await page.close();

// ================= 4. 深色主题 =================
page = await openPage({ width: 1440, height: 900 }, '&scene=search&theme=dark');
check('深色主题生效', (await page.locator('html').getAttribute('data-theme')) === 'dark');
const darkEmblem = await page.evaluate(() => {
  const el = document.querySelector('[data-eng-wrap="keenable"] .eng-emblem');
  const cs = getComputedStyle(el);
  return { bg: cs.backgroundColor, color: cs.color };
});
check('深色主题下 Keenable 徽章使用深色令牌（背景 rgb(20, 49, 40)）', darkEmblem.bg === 'rgb(20, 49, 40)' && darkEmblem.color === 'rgb(95, 211, 174)');
check('深色主题下 Keenable 状态与配置面板可见', (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用 · 公共档') && await page.locator('#keenable-base-input').count() === 1);
await shot(page, '07-search-keenable-dark-1440.png');
await page.close();

// ================= 5. 390px 窄屏 =================
page = await openPage({ width: 390, height: 844 }, '&scene=search');
check('390px 窄屏无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check('390px 窄屏仍有 4 张引擎卡且 Keenable 徽标/状态/面板可见',
  await page.locator('.eng-wrap').count() === 4 &&
  (await wrapText(page, 'keenable', '.eng-title-row')).includes('已启用 · 公共档') &&
  await page.locator('#keenable-base-input').isVisible() &&
  await page.locator('#keenable-key-input').isVisible());
check('390px 窄屏 Keenable 配置栅格为单列', await page.evaluate(() => {
  const grid = document.querySelector('[data-eng-wrap="keenable"] .eng-config-grid');
  return grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === 1;
}));
const narrowOverflow = await page.locator('[data-eng-wrap="keenable"] .eng-card').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
check('390px 窄屏 Keenable 卡片无内部横向溢出', narrowOverflow);
await page.evaluate(() => { const el = document.querySelector('[data-eng-wrap="keenable"]'); const panel = document.getElementById('cap-panel'); if (el && panel) panel.scrollTop = el.offsetTop - 8; });
await page.waitForTimeout(900);
await shot(page, '08-search-keenable-narrow-390.png', false);
await page.close();

// ================= 6. UI-SCROLL-001 动态显隐与输入保持 =================
page = await openPage({ width: 1440, height: 700 }, '&scene=search&theme=light');
const overflow = await page.evaluate(() => {
  const p = document.getElementById('cap-panel');
  return { sw: p.scrollWidth, cw: p.clientWidth, sh: p.scrollHeight, ch: p.clientHeight };
});
check('搜索页展开 Keenable 配置面板后正文滚动区可溢出（用于动态滚动验证）', overflow.sh > overflow.ch && overflow.sw <= overflow.cw + 1);
const scrollProbe = await page.evaluate(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const outer = document.getElementById('cap-panel');
  const key = document.getElementById('keenable-key-input');
  key.focus();
  key.value = 'keen_ab';
  key.dispatchEvent(new Event('input', { bubbles: true }));
  key.setSelectionRange(2, 5);
  const before = outer.classList.contains('scrollbar-active');
  outer.scrollTop = 40;
  outer.dispatchEvent(new Event('scroll'));
  await wait(60);
  const during = outer.classList.contains('scrollbar-active');
  const sameFocus = document.activeElement === key;
  const sel = [key.selectionStart, key.selectionEnd];
  outer.scrollTop = 90;
  outer.dispatchEvent(new Event('scroll'));
  await wait(400);
  const continuous = outer.classList.contains('scrollbar-active');
  await wait(900);
  const after = outer.classList.contains('scrollbar-active');
  return { before, during, continuous, after, sameFocus, sel };
});
check('UI-SCROLL-001：初始静止时正文滚动条隐藏', scrollProbe.before === false);
check('UI-SCROLL-001：实际滚动时显现', scrollProbe.during === true);
check('UI-SCROLL-001：连续滚动保持显现', scrollProbe.continuous === true);
check('UI-SCROLL-001：停止 700ms 后隐藏', scrollProbe.after === false);
check('UI-SCROLL-001：滚动期间 Keenable 输入框焦点与选区保持', scrollProbe.sameFocus && scrollProbe.sel[0] === 2 && scrollProbe.sel[1] === 5);
await shot(page, '09-search-keenable-scroll-1440.png');
await page.close();

await browser.close();
assert.deepEqual(errors, [], `页面出现异常：\n${errors.join('\n')}`);

const resources = [
  'docs/UI/abilities-cr164/index.html',
  'docs/UI/abilities-cr164/abilities.css',
  'docs/UI/abilities-cr164/abilities.js',
  'docs/UI/仿真原型UI.html',
];
const fingerprints = Object.fromEntries(resources.map((p) => [
  p,
  createHash('sha256').update(readFileSync(resolve(p))).digest('hex').toUpperCase(),
]));

const result = {
  cr: 'CR-194',
  design: 'UI-CR194-v1（原型 UI-CR164-v5，继承 UI-CR164-v4 页面布局）',
  checkedAt: new Date().toISOString(),
  checks: checks.length,
  failures: 0,
  pageErrors: errors.length,
  screenshots: shots,
  fingerprints,
  scrollbar: {
    obligation: 'UI-SCROLL-001 / UI-CR049-v1（700ms）',
    containers: ['.cap-scroll（仅此为主滚动容器）', '.set-nav-list（未改）'],
    dynamic: '初始隐藏→滚动显现→连续保持→停止 900ms 隐藏；输入框焦点/选区保持；未使用 --hide-scrollbars',
  },
  boundary: '仅设计稿验证（无头 Edge，file:// 唯一入口）；正式软件与成对视觉另记，未用户验收。',
};
writeFileSync(resolve('docs/Test/cr194-design-results.json'), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(`CR-194 设计验证通过：${checks.length} 项，0 页面异常，截图 ${shots.length} 张。\n`);

