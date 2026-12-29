// UI-CR182-v1.3 设计验证：变更文案、无底色语义色、向上展开、灰色渐隐拖动段、统计槽位稳定，以及 BUG-068 阅读列拖动与下方会话框 1:1 同步联动。
// 仅操作 docs/UI 原型，不连接真实 Git、会话、模型或正式软件。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!edgePath) throw new Error('Edge executable not found');
const entry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=chat-composer-cr182';
const out = path.resolve('docs/Test/screenshots/cr182-design');
fs.mkdirSync(out, { recursive: true });

const hashes = {};
for (const f of ['index.html', 'style.css', 'app.js']) {
  hashes[f] = crypto.createHash('sha256').update(fs.readFileSync(path.resolve('docs/UI/chat-composer-cr182', f))).digest('hex').toUpperCase();
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const checks = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const check = (name, ok, detail = '') => { assert.ok(ok, `FAIL ${name}${detail ? ` — ${detail}` : ''}`); checks.push(name); };
const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) });
const open = async query => { await page.goto(entry + query, { waitUntil: 'load' }); await page.waitForSelector('#chat'); };

const measureColumns = () => page.evaluate(() => {
  const scroller = document.querySelector('#messages');
  const msgStyle = getComputedStyle(scroller);
  const msgBox = scroller.getBoundingClientRect();
  const gutter = Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth));
  const contentLeft = msgBox.left + parseFloat(msgStyle.paddingLeft);
  const contentRight = msgBox.left + scroller.clientWidth - parseFloat(msgStyle.paddingRight);
  const comp = document.querySelector('.composer').getBoundingClientRect();
  const ws = document.querySelector('#workspace-line').getBoundingClientRect();
  const st = document.querySelector('#stats-reserve').getBoundingClientRect();
  return {
    gutter,
    msgWidth: Math.round(contentRight - contentLeft),
    colTotalWidth: Math.round(contentRight - contentLeft + gutter),
    msgLeft: contentLeft,
    msgRight: contentRight,
    compWidth: Math.round(comp.width),
    compLeft: comp.left,
    compRight: comp.right,
    wsLeft: ws.left,
    wsRight: ws.right,
    statsWidth: Math.round(st.width),
  };
});

/* ---------- 1. 既有 CR-182 v1.2 全部 23 项基线回归 ---------- */
await open('&state=changed&stats=empty');
check('默认无页面异常', errors.length === 0, errors.join('; '));
check('变更摘要位于工作区信息行', await page.isVisible('#changes'));
check('摘要在分支左侧', await page.evaluate(() => $('changes').getBoundingClientRect().right <= $('branch').getBoundingClientRect().left));
const tones = await page.evaluate(() => {
  const rgb = cls => getComputedStyle(document.querySelector(cls)).color.match(/\d+/g).map(Number);
  const bg = cls => getComputedStyle(document.querySelector(cls)).backgroundColor;
  return { add: rgb('.delta-add'), del: rgb('.delta-del'), addBg: bg('.delta-add'), delBg: bg('.delta-del'), label: document.querySelector('#changes-label').textContent };
});
check('变更摘要使用 N个文件已更改 +X -N 文案', tones.label === '106个文件已更改 +13.1k -23', tones.label);
check('新增使用绿色文字且无背景', tones.add[1] > tones.add[0] && tones.add[1] > tones.add[2] && tones.addBg === 'rgba(0, 0, 0, 0)', JSON.stringify(tones));
check('删除使用红色文字且无背景', tones.del[0] > tones.del[1] && tones.del[0] > tones.del[2] && tones.delBg === 'rgba(0, 0, 0, 0)', JSON.stringify(tones));
const before = await page.locator('.composer').boundingBox();
await page.click('#changes');
const rowTones = await page.evaluate(() => [...document.querySelectorAll('.change-row')].every(row => {
  const add = row.querySelector('.delta-add'), del = row.querySelector('.delta-del');
  return add && del && add.textContent.startsWith('+') && del.textContent.startsWith('-') && getComputedStyle(add).color !== getComputedStyle(del).color && getComputedStyle(add).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(del).backgroundColor === 'rgba(0, 0, 0, 0)';
}));
check('展开文件行增删继承文字色且无背景', rowTones);
const pop = await page.locator('#changes-popover').boundingBox();
const trigger = await page.locator('#changes').boundingBox();
check('摘要向上展开', !!pop && !!trigger && pop.y + pop.height <= trigger.y + 1);
check('展开不推挤输入卡', JSON.stringify(before) === JSON.stringify(await page.locator('.composer').boundingBox()));
check('展开状态可访问', await page.getAttribute('#changes', 'aria-expanded') === 'true');
await shot('01-changes-expanded-light');
await page.click('[data-file]');
check('文件打开Diff演示', await page.locator('.diff').isVisible());
await page.click('[data-back]');
check('返回文件清单', await page.locator('[data-file]').count() === 4);
await page.keyboard.press('Escape');
check('Escape关闭并回焦', await page.locator('#changes-popover').isHidden() && await page.evaluate(() => document.activeElement.id) === 'changes');

await page.selectOption('#state-select', 'clean');
check('无变更隐藏入口', !(await page.locator('#changes').isVisible()));
await page.selectOption('#state-select', 'changed');
await page.selectOption('#stats-select', 'empty');
const emptyHeight = await page.locator('#stats-reserve').evaluate(el => el.getBoundingClientRect().height);
check('初始统计空白槽位保留', emptyHeight >= 35 && await page.locator('#stats-line').isHidden());
await page.selectOption('#stats-select', 'full');
const fullHeight = await page.locator('#stats-reserve').evaluate(el => el.getBoundingClientRect().height);
check('有数据时槽位高度不变', Math.abs(emptyHeight - fullHeight) <= 1 && await page.locator('#stats-line').isVisible());
await page.selectOption('#handle-select', 'active');
await page.waitForTimeout(160);
check('拖动段中段灰色渐隐', await page.locator('.handle-left').evaluate(el => {
  const s = getComputedStyle(el, '::after');
  return s.opacity !== '0' && s.backgroundImage.includes('gradient') && s.height === '88px';
}));
await shot('02-stats-reserved-and-handle-light');

/* ---------- 2. BUG-068：阅读列拖动与下方会话框 1:1 同步联动 ---------- */
// 2.1 默认宽档：上方消息阅读列与下方 .composer / #workspace-line / #stats-reserve 同宽 780px 且左右边缘对齐
const initCol = await measureColumns();
check(
  'BUG-068 默认宽档上方消息列与下方会话框同宽780且左右对齐',
  Math.abs(initCol.colTotalWidth - 780) <= 2 &&
  Math.abs(initCol.compWidth - initCol.msgWidth) <= 1 &&
  Math.abs(initCol.compLeft - initCol.msgLeft) <= 1 &&
  Math.abs(initCol.compRight - initCol.msgRight) <= 1 &&
  Math.abs(initCol.wsLeft - initCol.msgLeft) <= 1 &&
  Math.abs(initCol.wsRight - initCol.msgRight) <= 1 &&
  Math.abs(initCol.statsWidth - initCol.compWidth) <= 1,
  JSON.stringify(initCol)
);

// 2.2 种入输入框草稿与选区，再向外拖动左右把手（突破旧 860px 锁死，扩宽至 ~1000px）
await page.evaluate(() => {
  const ta = document.querySelector('#composer-ta');
  ta.dataset.nodeRef = 'kept';
  ta.value = '拖动会话记录宽度时，此输入框宽度同步改变且草稿选区保持不变';
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(2, 11);
});

const dragHandleBy = async (selector, dx) => {
  const box = await page.locator(selector).boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(40);
};

await dragHandleBy('#handle-left', -110);
await dragHandleBy('#handle-right', 110);
const wideCol = await measureColumns();
check(
  'BUG-068 向外拖宽突破860px上限且下方会话框1:1同步扩展',
  wideCol.msgWidth >= 980 &&
  Math.abs(wideCol.compWidth - wideCol.msgWidth) <= 1 &&
  Math.abs(wideCol.compLeft - wideCol.msgLeft) <= 1 &&
  Math.abs(wideCol.compRight - wideCol.msgRight) <= 1 &&
  Math.abs(wideCol.wsRight - wideCol.msgRight) <= 1,
  JSON.stringify(wideCol)
);
const draftAfterDrag = await page.evaluate(() => {
  const ta = document.querySelector('#composer-ta');
  return {
    sameNode: ta.dataset.nodeRef === 'kept',
    focused: document.activeElement === ta,
    start: ta.selectionStart,
    end: ta.selectionEnd,
    len: ta.value.length,
  };
});
check(
  'BUG-068 指针拖动后输入框节点、草稿、焦点与选区完整保留',
  draftAfterDrag.sameNode && draftAfterDrag.focused && draftAfterDrag.start === 2 && draftAfterDrag.end === 11 && draftAfterDrag.len > 10,
  JSON.stringify(draftAfterDrag)
);
await shot('04-bug068-drag-wide-1000-light');

// 2.3 单侧非对称向内大幅收窄至最小可读宽度 520px（含原生滚动条槽位），并在位移后打开变更浮层验证锚定
await dragHandleBy('#handle-left', 600);
await page.click('#changes');
const narrowCol = await measureColumns();
const popAfterResize = await page.evaluate(() => {
  const p = document.querySelector('#changes-popover').getBoundingClientRect();
  const t = document.querySelector('#changes').getBoundingClientRect();
  return { above: p.bottom <= t.top + 1, alignedRight: Math.abs(p.right - t.right) <= 16 };
});
check(
  'BUG-068 单侧收窄至520px下限时下方会话框非对称同步移动且变更浮层重锚定',
  Math.abs(narrowCol.colTotalWidth - 520) <= 2 &&
  Math.abs(narrowCol.compWidth - narrowCol.msgWidth) <= 1 &&
  Math.abs(narrowCol.compLeft - narrowCol.msgLeft) <= 1 &&
  Math.abs(narrowCol.compRight - narrowCol.msgRight) <= 1 &&
  popAfterResize.above && popAfterResize.alignedRight,
  JSON.stringify({ narrowCol, popAfterResize })
);
await shot('05-bug068-drag-narrow-520-asymmetric-light');
await page.keyboard.press('Escape');

// 2.4 双击重置 + 键盘 8px / 32px / Home 同步微调
await page.dblclick('#handle-left');
await page.waitForTimeout(40);
const resetCol = await measureColumns();
check('BUG-068 双击把手同步恢复780px默认阅读列', Math.abs(resetCol.colTotalWidth - 780) <= 2 && Math.abs(resetCol.compWidth - resetCol.msgWidth) <= 1, JSON.stringify(resetCol));

await page.focus('#handle-left');
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(30);
const step8Col = await measureColumns();
await page.keyboard.press('Shift+ArrowRight');
await page.waitForTimeout(30);
const step40Col = await measureColumns();
check(
  'BUG-068 键盘8px与Shift+32px微调上下同步',
  Math.abs((resetCol.compLeft + 8) - step8Col.compLeft) <= 1 &&
  Math.abs(step8Col.compLeft - step8Col.msgLeft) <= 1 &&
  Math.abs((resetCol.compLeft + 40) - step40Col.compLeft) <= 1 &&
  Math.abs(step40Col.compLeft - step40Col.msgLeft) <= 1,
  JSON.stringify({ resetCol, step8Col, step40Col })
);
await page.keyboard.press('Home');
await page.waitForTimeout(30);
const homeCol = await measureColumns();
check('BUG-068 Home键同步恢复默认布局', Math.abs(homeCol.compLeft - resetCol.compLeft) <= 1 && Math.abs(homeCol.colTotalWidth - 780) <= 2, JSON.stringify(homeCol));

// 2.5 空会话欢迎态同样保留左右拖动把手并同步联动下方会话框
await page.selectOption('#view-select', 'welcome');
await page.waitForTimeout(40);
check('BUG-068 空会话欢迎态宽档把手可见', await page.isVisible('#handle-left') && await page.isVisible('#handle-right'));
await dragHandleBy('#handle-right', 90);
const welcomeCol = await measureColumns();
check(
  'BUG-068 空会话欢迎态拖动把手下方会话框同步变宽',
  welcomeCol.compWidth >= 865 && Math.abs(welcomeCol.compLeft - welcomeCol.msgLeft) <= 1 && Math.abs(welcomeCol.compRight - welcomeCol.msgRight) <= 1,
  JSON.stringify(welcomeCol)
);
await shot('06-bug068-welcome-drag-sync-light');

// 2.6 消息区长内容 UI-SCROLL-001 动态滚动验证
await page.selectOption('#view-select', 'record');
await page.evaluate(() => {
  const stream = document.querySelector('#record-stream');
  for (let i = 0; i < 8; i++) {
    const p = document.createElement('p');
    p.textContent = `合成长会话记录段落 #${i + 1}：验证拖宽后消息滚动条按 UI-SCROLL-001 静止透明、滚动显现、停止 700ms 后隐藏。`;
    p.style.padding = '18px 0';
    stream.appendChild(p);
  }
});
await page.waitForTimeout(60);
check('BUG-068 消息区静止无活动滚动条类', await page.locator('#messages').evaluate(el => el.scrollHeight > el.clientHeight && !el.classList.contains('scrollbar-active')));
await page.locator('#messages').evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
await page.waitForTimeout(60);
check('BUG-068 消息区实际滚动激活滚动条', await page.locator('#messages').evaluate(el => el.classList.contains('scrollbar-active')));
await page.waitForTimeout(760);
check('BUG-068 消息区停止滚动700ms后隐藏滚动条', await page.locator('#messages').evaluate(el => !el.classList.contains('scrollbar-active')));

/* ---------- 3. 深色主题、变更长清单滚动与窄屏响应式 ---------- */
await open('&state=changed&stats=empty&theme=dark');
check('深色主题可达', await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
await page.click('#changes');
const darkTones = await page.evaluate(() => {
  const rgb = cls => getComputedStyle(document.querySelector(cls)).color.match(/\d+/g).map(Number);
  const bg = cls => getComputedStyle(document.querySelector(cls)).backgroundColor;
  return { add: rgb('.delta-add'), del: rgb('.delta-del'), addBg: bg('.delta-add'), delBg: bg('.delta-del') };
});
check('深色主题增绿删红且仍无背景', darkTones.add[1] > darkTones.add[0] && darkTones.del[0] > darkTones.del[1] && darkTones.addBg === 'rgba(0, 0, 0, 0)' && darkTones.delBg === 'rgba(0, 0, 0, 0)', JSON.stringify(darkTones));
await page.locator('#changes-popover').evaluate(el => {
  el.innerHTML = '<h2>工作区变更 · 长清单</h2>' + Array.from({ length: 40 }, (_, i) => `<button class="change-row" type="button" data-file="src/file-${i}.ts"><code>src/file-${i}.ts</code><span class="delta"><span class="delta-add">+1</span> <span class="delta-del">-0</span></span></button>`).join('');
});
const scrollable = await page.locator('#changes-popover').evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== 'hidden');
check('长文件清单可滚动', scrollable);
await page.locator('#changes-popover').evaluate(el => { el.scrollTop = 80; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
await page.waitForTimeout(60);
check('实际滚动激活滚动条状态', await page.locator('#changes-popover').evaluate(el => el.classList.contains('scrollbar-active')));
await page.waitForTimeout(760);
check('停止滚动后隐藏', await page.locator('#changes-popover').evaluate(el => !el.classList.contains('scrollbar-active')));
await shot('03-dark-scroll-state');

// 中档 760×700 与窄屏 390×844 把手隐藏且上下对齐无溢出
await page.keyboard.press('Escape');
await page.setViewportSize({ width: 760, height: 700 });
await page.waitForTimeout(80);
const midCol = await measureColumns();
check(
  'BUG-068 中档(760px)隐藏把手且上下左右边缘一致',
  !(await page.isVisible('#handle-left')) &&
  Math.abs(midCol.compLeft - midCol.msgLeft) <= 1 &&
  Math.abs(midCol.compRight - midCol.msgRight) <= 1,
  JSON.stringify(midCol)
);

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(80);
const mobileCol = await measureColumns();
const noOverflow390 = await page.evaluate(() => {
  const p = document.querySelector('#placement').getBoundingClientRect();
  const c = document.querySelector('#changes').getBoundingClientRect();
  const b = document.querySelector('#branch').getBoundingClientRect();
  const tools = [...document.querySelectorAll('.toolbar .tool')].map(el => el.getBoundingClientRect());
  return {
    noDocOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    wsNoOverlap: p.right <= c.left + 1 && c.right <= b.left + 1 && p.height <= 28,
    toolsSingleLine: tools.every(r => r.height <= 32),
  };
});
check(
  'BUG-068 窄屏(390×844)隐藏把手、上下对齐、控件无重叠且无横向溢出',
  !(await page.isVisible('#handle-left')) &&
  noOverflow390.noDocOverflow &&
  noOverflow390.wsNoOverlap &&
  noOverflow390.toolsSingleLine &&
  Math.abs(mobileCol.compLeft - mobileCol.msgLeft) <= 1 &&
  Math.abs(mobileCol.compRight - mobileCol.msgRight) <= 1,
  JSON.stringify({ mobileCol, noOverflow390 })
);
await shot('07-bug068-narrow-390-dark');

check('无页面错误', errors.length === 0, errors.join('; '));
await browser.close();

const result = {
  version: 'UI-CR182-v1.3',
  bug: 'BUG-068',
  hashes,
  checks: checks.length,
  errors,
  passed: checks,
  generatedAt: new Date().toISOString(),
  note: '设计原型验证（含 BUG-068 阅读列拖动与下方会话框同步）；正式软件待用户授权编码后另行验证。',
};
fs.writeFileSync(path.resolve('docs/Test/cr182-design-results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ version: result.version, checks: checks.length, errors }));
