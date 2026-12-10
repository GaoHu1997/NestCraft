import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');

const root = path.resolve('docs/UI/knowledge-cr142');
const shots = path.join(root, 'screenshots-v2');
fs.mkdirSync(shots, { recursive: true });
const file = path.join(root, 'index.html');
const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const browser = await chromium.launch({ channel: 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const checks = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
const check = (name, value) => { assert.ok(value, name); checks.push(name); };
const shot = name => page.screenshot({ path: path.join(shots, `${name}.png`) });
const url = (params = {}) => {
  const u = new URL(pathToFileURL(file).href);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.href;
};
const go = async (params) => {
  await page.goto(url(params));
  await page.waitForFunction(() => Boolean(window.__CR142__));
  await page.waitForTimeout(120);
};

try {
  // ---------- 1. 外壳与版本 ----------
  await go({ scene: 'markdown', sub: 'idle' });
  check('设计版本为 UI-CR142-v2', await page.evaluate(() => document.documentElement.dataset.designVersion) === 'UI-CR142-v2');
  check('四个场景齐备', await page.evaluate(() => window.__CR142__.scenes.length) === 4);
  check('无横向溢出（1440×900 浅色）', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('顶部栏可见', await page.locator('.bar').isVisible());
  await shot('01-light-shell');

  // ---------- 2. Markdown 快捷输入 ----------
  const md = {
    idle: ['在这里输入 Markdown 语法', 'p'],
    heading: ['三级标题', 'h3'],
    nested: ['引用第一层', 'blockquote'],
    ordered: ['第一步', 'ol'],
    code: ['const a: number = 1;', 'pre'],
    inline: ['粗体', 'strong'],
    undo: ['三级标题', 'h3'],
    hr: ['第一段', 'hr'],
  };
  for (const [sub, [text, tag]] of Object.entries(md)) {
    await go({ scene: 'markdown', sub });
    const paper = page.locator('.md-paper');
    check(`Markdown ${sub}：结果区可见`, await paper.isVisible());
    check(`Markdown ${sub}：含「${text}」`, (await paper.innerText()).includes(text));
    check(`Markdown ${sub}：生成 <${tag}>`, await page.locator(`.md-paper ${tag}`).count() >= 1);
    check(`Markdown ${sub}：输入区可编辑`, await page.locator('.md-source').isEditable());
  }
  // 真实输入：在输入区敲入 ### 后，右侧立即出现 h3
  await go({ scene: 'markdown', sub: 'idle' });
  await page.locator('.md-source').fill('### 实时输入验证\n\n段落文字。');
  await page.waitForTimeout(80);
  check('Markdown 实时输入：出现 h3', await page.locator('.md-paper h3').count() === 1);
  check('Markdown 实时输入：标题文本正确', (await page.locator('.md-paper h3').innerText()) === '实时输入验证');
  await page.locator('.md-source').fill('1. 第一项\n2. 第二项');
  await page.waitForTimeout(80);
  check('Markdown 实时输入：出现 ol', await page.locator('.md-paper ol li').count() === 2);
  await go({ scene: 'markdown', sub: 'heading' });
  await shot('02-light-markdown-heading');
  await go({ scene: 'markdown', sub: 'inline' });
  await shot('03-light-markdown-inline');

  // ---------- 3. 卡片自动整理 ----------
  await go({ scene: 'cards', sub: 'initial' });
  check('卡片画布可见', await page.locator('.cg-canvas').isVisible());
  check('六类图例齐全', await page.locator('.cg-legend span').count() === 6);
  check('卡片详情浮层打开', await page.locator('.cg-sheet').isVisible());
  check('浮层标题为断言句', (await page.locator('.cg-sheet h2').innerText()).includes('分阶段交付'));
  check('浮层含成立条件', (await page.locator('.cg-qualifier').innerText()).includes('成立条件'));
  check('浮层含提到的实体', (await page.locator('.cg-entities').innerText()).includes('提到的实体'));
  check('浮层含关系列表', await page.locator('.cg-sheet ul li').count() >= 2);
  check('浮层含证据引文', await page.locator('.cg-anchor blockquote').count() >= 1);
  check('canvas 已绘制', await page.evaluate(() => {
    const c = document.querySelector('.cg-canvas');
    return c.width > 0 && c.height > 0;
  }));
  await shot('04-light-cards-initial');

  await go({ scene: 'cards', sub: 'running' });
  check('整理中：通知条可见', await page.locator('.cg-notice').isVisible());
  check('整理中：显示进度', (await page.locator('.cg-notice').innerText()).includes('3/12'));
  check('整理中：显示秒级计时', (await page.locator('#cg-elapsed').innerText()).includes('已等待'));
  check('整理中：计时 aria-hidden', await page.locator('#cg-elapsed').getAttribute('aria-hidden') === 'true');
  check('整理中：取消按钮可用', await page.locator('#cg-cancel').isEnabled());
  await shot('05-light-cards-running');

  await go({ scene: 'cards', sub: 'cancelled' });
  check('已取消：保留已生成卡片', (await page.locator('.cg-notice').innerText()).includes('38'));
  check('已取消：提供继续整理', (await page.locator('.cg-notice').innerText()).includes('继续整理'));
  await shot('06-light-cards-cancelled');

  await go({ scene: 'cards', sub: 'limit' });
  check('上限：显示剩余篇数', (await page.locator('.cg-notice').innerText()).includes('剩余'));
  check('上限：显示下次继续', (await page.locator('.cg-notice').innerText()).includes('下次继续'));
  await shot('07-light-cards-limit');

  await go({ scene: 'cards', sub: 'stale' });
  check('过期：显示证据已过期 chip', (await page.locator('.cg-stale').innerText()).includes('证据已过期'));
  check('过期：提供重新定位锚点', (await page.locator('.cg-sheet').innerText()).includes('重新定位锚点'));
  await shot('08-light-cards-stale');

  await go({ scene: 'cards', sub: 'failed' });
  check('失败：单条聚合通知', (await page.locator('.cg-notice').innerText()).includes('整理失败'));
  check('失败：不弹多个错误（仅 1 个通知条）', await page.locator('.cg-notice').count() === 1);
  await shot('09-light-cards-failed');

  await go({ scene: 'cards', sub: 'empty' });
  check('空库：提示自动整理', (await page.locator('.cg-wrap').innerText()).includes('打开视图会自动整理'));
  await shot('10-light-cards-empty');

  await go({ scene: 'cards', sub: 'denied' });
  check('无权限：只提示无权限', (await page.locator('.cg-wrap').innerText()).includes('无权查看'));
  check('无权限：不显示数量', !(await page.locator('.cg-wrap').innerText()).includes('12 篇'));
  await shot('11-light-cards-denied');

  // ---------- 4. Office 嵌入对象 ----------
  await go({ scene: 'embed', sub: 'reading' });
  check('嵌入对象：文档可见', await page.locator('.oo-doc').isVisible());
  check('嵌入对象：占位存在', await page.locator('.oo-embed').isVisible());
  check('嵌入对象：占位文案', (await page.locator('.oo-embed').innerText()).includes('暂不支持预览'));
  check('嵌入对象：占位不可点击', await page.locator('.oo-embed button').count() === 0);
  check('嵌入对象：占位可访问名称', (await page.locator('.oo-embed').getAttribute('aria-label')).includes('嵌入式对象'));
  check('嵌入对象：正文正常', (await page.locator('.oo-doc h1').innerText()).includes('产品说明'));
  await shot('12-light-embed-reading');

  await go({ scene: 'embed', sub: 'editing' });
  check('编辑模式：底部操作条', (await page.locator('.panel-body').innerText()).includes('对象不可交互'));
  await shot('13-light-embed-editing');

  await go({ scene: 'embed', sub: 'saving' });
  check('保存中：单等待核验目的说明', (await page.locator('.kw-onlyoffice-wait').innerText()).includes('正在保存并核验嵌入对象，原件保护中。'));
  check('保存中：不可取消且仅唯一等待', await page.locator('.kw-onlyoffice-wait').count() === 1 && await page.locator('.kw-onlyoffice-wait button').count() === 0);
  await shot('14-light-embed-saving');

  await go({ scene: 'embed', sub: 'rejected' });
  check('反例：宏仍拒绝', (await page.locator('.oo-error').innerText()).includes('UNSUPPORTED_RESTRICTED'));
  check('反例：给出具体部件名', (await page.locator('.oo-error').innerText()).includes('word/vbaProject.bin'));
  check('反例：提供重新打开', (await page.locator('.oo-error').innerText()).includes('重新打开文档'));
  await shot('15-light-embed-rejected');

  await go({ scene: 'embed', sub: 'corrupt' });
  check('反例：结构损坏仍拒绝', (await page.locator('.oo-error').innerText()).includes('CORRUPT'));
  await shot('16-light-embed-corrupt');

  // ---------- 5. Office 等待浮层 ----------
  const phases = {
    checking: '正在检查本机文档服务',
    starting: '正在启动文档服务',
    preparing: '正在准备文档',
    reading: '正在读取文档',
    saving: '正在保存并切换文档',
  };
  for (const [sub, copy] of Object.entries(phases)) {
    await go({ scene: 'wait', sub });
    check(`等待 ${sub}：单一浮层`, await page.locator('.kw-onlyoffice-wait').count() === 1);
    check(`等待 ${sub}：阶段文案「${copy}」`, (await page.locator('.kw-onlyoffice-wait h2').innerText()).includes(copy));
    check(`等待 ${sub}：计时可见`, await page.locator('#wait-elapsed').isVisible());
    check(`等待 ${sub}：计时 aria-hidden`, await page.locator('#wait-elapsed').getAttribute('aria-hidden') === 'true');
    const canCancel = sub !== 'saving';
    check(`等待 ${sub}：取消按钮${canCancel ? '可见' : '隐藏'}`, canCancel ? await page.locator('#wait-cancel').isVisible() : await page.locator('#wait-cancel').count() === 0);
    if (!canCancel) check('等待 saving：提示不可取消', (await page.locator('.kw-onlyoffice-wait').innerText()).includes('不可取消'));
  }
  await go({ scene: 'wait', sub: 'reading' });
  const t1 = await page.locator('#wait-elapsed').innerText();
  await page.waitForTimeout(1200);
  const t2 = await page.locator('#wait-elapsed').innerText();
  check('计时每秒递增', t1 !== t2);
  check('计时格式含「已等待」', t2.includes('已等待'));
  await shot('17-light-wait-reading');

  await go({ scene: 'wait', sub: 'slow' });
  check('超 30 秒：追加提示', await page.locator('#wait-slow').isVisible());
  check('超 30 秒：浮层仍为 1 个', await page.locator('.kw-onlyoffice-wait').count() === 1);
  await shot('18-light-wait-slow');

  await go({ scene: 'wait', sub: 'failed' });
  check('失败：回到错误区', await page.locator('.oo-error').isVisible());
  check('失败：无等待浮层', await page.locator('.kw-onlyoffice-wait').count() === 0);
  check('失败：提供重新打开', (await page.locator('.oo-error').innerText()).includes('重新打开文档'));
  check('失败：提供下载原件', (await page.locator('.oo-error').innerText()).includes('下载原件'));
  await shot('19-light-wait-failed');

  await go({ scene: 'wait', sub: 'cancelled' });
  check('取消：已取消打开', (await page.locator('.oo-error').innerText()).includes('已取消打开'));
  check('取消：计时已复位', (await page.locator('.oo-error').innerText()).includes('计时已复位'));
  await shot('20-light-wait-cancelled');

  // ---------- 6. 深色主题 ----------
  await go({ scene: 'cards', sub: 'running', theme: 'dark' });
  check('深色：data-theme=dark', await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
  check('深色：无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('深色：卡片画布仍可见', await page.locator('.cg-canvas').isVisible());
  await shot('21-dark-cards-running');

  await go({ scene: 'wait', sub: 'preparing', theme: 'dark' });
  check('深色：等待浮层可见', await page.locator('.kw-onlyoffice-wait').isVisible());
  await shot('22-dark-wait-preparing');

  await go({ scene: 'embed', sub: 'reading', theme: 'dark' });
  check('深色：嵌入占位可见', await page.locator('.oo-embed').isVisible());
  await shot('23-dark-embed-reading');

  // ---------- 7. 窄屏 390×844 ----------
  await page.setViewportSize({ width: 390, height: 844 });
  await go({ scene: 'cards', sub: 'stale' });
  check('窄屏：无横向溢出（cards）', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('窄屏：浮层转底部抽屉', await page.evaluate(() => {
    const sheet = document.querySelector('.cg-sheet');
    const wrap = document.querySelector('.cg-wrap');
    if (!sheet || !wrap) return false;
    const cs = getComputedStyle(sheet);
    const sheetRect = sheet.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    // 媒体查询把 top:50px 改为贴底 10px，并左右各 10px 拉伸到容器宽度
    return cs.bottom === '10px' && cs.left === '10px'
      && sheetRect.bottom <= wrapRect.bottom + 1
      && sheetRect.left >= wrapRect.left - 1
      && sheetRect.right <= wrapRect.right + 1;
  }));
  await shot('24-narrow-cards-stale');

  await go({ scene: 'cards', sub: 'running' });
  check('窄屏：整理通知条可见', await page.locator('.cg-notice').isVisible());
  await shot('24b-narrow-cards-running');

  await go({ scene: 'wait', sub: 'reading' });
  check('窄屏：无横向溢出（wait）', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('窄屏：等待浮层可见', await page.locator('.kw-onlyoffice-wait').isVisible());
  await shot('25-narrow-wait-reading');

  await go({ scene: 'markdown', sub: 'heading' });
  check('窄屏：无横向溢出（markdown）', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('26-narrow-markdown-heading');

  await go({ scene: 'embed', sub: 'reading' });
  check('窄屏：无横向溢出（embed）', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('27-narrow-embed-reading');

  // ---------- 8. UI-SCROLL-001 滚动按需 ----------
  await page.setViewportSize({ width: 1440, height: 900 });
  await go({ scene: 'embed', sub: 'reading' });
  const scrollProbe = await page.evaluate(async () => {
    const el = document.querySelector('.oo-doc');
    const fullyTransparent = value => /^rgba\(0, 0, 0, 0\)\s+rgba\(0, 0, 0, 0\)$|^transparent\s+transparent$/.test(value.trim());
    el.scrollTop = 0;
    await new Promise(r => setTimeout(r, 40));
    const beforeHidden = fullyTransparent(getComputedStyle(el).scrollbarColor);
    el.scrollTop = 300;
    await new Promise(r => setTimeout(r, 80));
    const during = el.classList.contains('scrolling');
    const duringShown = !fullyTransparent(getComputedStyle(el).scrollbarColor);
    await new Promise(r => setTimeout(r, 820));
    const after = el.classList.contains('scrolling');
    return { beforeHidden, during, duringShown, after };
  });
  check('SCROLL：初始隐藏', scrollProbe.beforeHidden);
  check('SCROLL：滚动时显示', scrollProbe.during === true && scrollProbe.duringShown === true);
  check('SCROLL：停止 700ms 后隐藏', scrollProbe.after === false);

  // ---------- 9. 无 JS 异常 ----------
  check('无页面脚本异常', errors.length === 0);

  const report = {
    design: 'UI-CR142-v2',
    file: 'docs/UI/knowledge-cr142/index.html',
    sha256: hash,
    ranAt: new Date().toISOString(),
    viewport: '1440x900 / 390x844',
    themes: ['light', 'dark'],
    checks: checks.length,
    failures: 0,
    errors,
    screenshots: fs.readdirSync(shots).filter(n => n.endsWith('.png')).sort(),
  };
  fs.writeFileSync(path.join(root, 'design-validation-v2.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`PASS ${checks.length} checks, 0 failures, ${errors.length} page errors`);
  console.log('sha256', hash);
} catch (error) {
  const report = {
    design: 'UI-CR142-v2',
    file: 'docs/UI/knowledge-cr142/index.html',
    sha256: hash,
    ranAt: new Date().toISOString(),
    checks: checks.length,
    failures: 1,
    failed: String(error && error.message || error),
    errors,
    screenshots: fs.existsSync(shots) ? fs.readdirSync(shots).filter(n => n.endsWith('.png')).sort() : [],
  };
  fs.writeFileSync(path.join(root, 'design-validation-v2.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.error('FAIL', error);
  console.error('checks passed before failure:', checks.length);
} finally {
  await browser.close();
}
