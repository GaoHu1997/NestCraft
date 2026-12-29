// CR-202 / UI-CR202-v1 设计稿验证：仅验证可操作设计原型，不代表正式软件已实现或用户已验收。
// 覆盖：已读不显示灰点；仅未读显示绿/红/橙点；运行中旋转标记；项目历史同步；浅/深、1100/390、无溢出与对齐保持。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/workspace-cr196');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr202-design');
fs.mkdirSync(shotDir, { recursive: true });
const hashes = {};
for (const [name, file] of [['index.html', path.join(dir, 'index.html')], ['cr196.css', path.join(dir, 'cr196.css')], ['cr196.js', path.join(dir, 'cr196.js')], ['仿真原型UI.html', wrapper]]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}
const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: ok ? '' : detail });
const go = async (q, w = 1440, h = 900) => { await page.setViewportSize({ width: w, height: h }); await page.goto(url + q, { waitUntil: 'load' }); await page.waitForTimeout(220); };
const wait = (ms = 120) => page.waitForTimeout(ms);
const shot = async (name) => { await wait(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const rowInfo = (project, session) => page.evaluate(([pid, sid]) => {
  const row = document.querySelector(`.ws-proj[data-project="${pid}"] .ws-sess[data-session="${sid}"]`);
  if (!row) return null;
  const marks = [...row.querySelectorAll('.ws-mk')].map((el) => ({
    cls: el.className, role: el.getAttribute('role'), aria: el.getAttribute('aria-label'), title: el.title,
    bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color,
    w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height),
    cw: getComputedStyle(el).width, ch: getComputedStyle(el).height,
  }));
  const title = row.querySelector('.ws-sess-title');
  const r = title?.getBoundingClientRect();
  return { marks, titleX: r ? Math.round(r.x * 10) / 10 : null, rowText: row.innerText.replace(/\s+/g, ' ').trim() };
}, [project, session]);
const histInfo = (sid) => page.evaluate((id) => {
  const row = document.querySelector(`.wb-hist .hist-item[data-session="${id}"]`);
  if (!row) return null;
  const dots = [...row.querySelectorAll('.hist-dot')].map((el) => ({ cls: el.className, role: el.getAttribute('role'), aria: el.getAttribute('aria-label'), bg: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderColor }));
  const r = row.getBoundingClientRect();
  return { dots, height: Math.round(r.height), text: row.innerText.replace(/\s+/g, ' ').trim() };
}, sid);
const visibleRows = (project) => page.evaluate((pid) => [...document.querySelectorAll(`.ws-proj[data-project="${pid}"] .ws-sess`)].map((row) => ({
  id: row.dataset.session, marks: [...row.querySelectorAll('.ws-mk')].map((el) => el.className),
})), project);

try {
  /* 〇、公开入口转发 */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=workspace-cr196&theme=light', { waitUntil: 'load' });
  await page.waitForSelector('.ws-shell, .ws', { timeout: 6000 });
  await page.waitForTimeout(420);
  const viaWrapper = await page.evaluate(() => ({ shell: !!document.querySelector('.ws'), theme: document.documentElement.dataset.theme, row: !!document.querySelector('.ws-sess[data-session="b2"]') }));
  check('唯一公开入口 仿真原型UI.html?design=workspace-cr196 可进入工作区原型', viaWrapper.shell && viaWrapper.theme === 'light' && viaWrapper.row, JSON.stringify(viaWrapper));

  /* 一、工作区树：已读无点、未读三色点、运行中旋转 */
  await go('?scene=workspace');
  await wait(260);
  check('工作区浅色 1440×900 无横向溢出', await docX() === 0);
  const b1 = await rowInfo('booking', 'b1');
  const b2 = await rowInfo('booking', 'b2');
  const b3 = await rowInfo('booking', 'b3');
  const b4 = await rowInfo('booking', 'b4');
  const o1 = await rowInfo('ops', 'o1');
  const o2 = await rowInfo('ops', 'o2');
  const o6 = await rowInfo('ops', 'o6');
  check('已读会话 b1 无状态点（不渲染 .ws-mk，无灰色圆点）', b1 && b1.marks.length === 0, JSON.stringify(b1));
  check('未读成功 b2 显示绿点（role=img、aria-label=未读 · 成功、非灰色）', b2 && b2.marks.length === 1 && /\bok\b/.test(b2.marks[0].cls) && b2.marks[0].role === 'img' && b2.marks[0].aria === '未读 · 成功' && b2.marks[0].bg !== 'rgb(164, 171, 181)' && b2.marks[0].bg !== 'rgba(0, 0, 0, 0)', JSON.stringify(b2));
  check('未读失败 b3 显示红点（role=img、aria-label=未读 · 失败）', b3 && b3.marks.length === 1 && /\bfail\b/.test(b3.marks[0].cls) && b3.marks[0].role === 'img' && b3.marks[0].aria === '未读 · 失败', JSON.stringify(b3));
  check('已读会话 b4 无状态点', b4 && b4.marks.length === 0, JSON.stringify(b4));
  check('未读待处理 o1 显示橙点（role=img、aria-label=待处理）', o1 && o1.marks.length === 1 && /\bwarn\b/.test(o1.marks[0].cls) && o1.marks[0].role === 'img' && o1.marks[0].aria === '待处理', JSON.stringify(o1));
  check('已读会话 o2 无状态点', o2 && o2.marks.length === 0, JSON.stringify(o2));
  check('运行中 o6 显示旋转标记（role=status、aria-label=运行中、10px）', o6 && o6.marks.length === 1 && /\brun\b/.test(o6.marks[0].cls) && o6.marks[0].role === 'status' && o6.marks[0].aria === '运行中' && o6.marks[0].cw === '10px' && o6.marks[0].ch === '10px', JSON.stringify(o6));
  const visibleMarks = await page.evaluate(() => [...document.querySelectorAll('.ws-sess')].map((row) => ({ id: row.dataset.session, marks: [...row.querySelectorAll('.ws-mk')].map((el) => el.className) })));
  check('工作区树不存在普通灰色 .ws-mk（所有已渲染点均为 run/ok/fail/warn）', visibleMarks.every((r) => r.marks.every((c) => /(^|\s)(run|ok|fail|warn)(\s|$)/.test(c))), JSON.stringify(visibleMarks.filter((r) => r.marks.length)));
  check('已读行与未读行标题左缘对齐一致（无灰点不改变缩进/引导线）', b1 && b2 && Math.abs(b1.titleX - b2.titleX) <= 0.6, JSON.stringify({ b1: b1?.titleX, b2: b2?.titleX }));
  const bookingVisible = await visibleRows('booking');
  check('预约服务默认 5 条中仅未读 b2/b3 有点，b1/b4/b5 无点', bookingVisible.filter((r) => r.id === 'b2' || r.id === 'b3').every((r) => r.marks.length === 1) && bookingVisible.filter((r) => !['b2', 'b3'].includes(r.id)).every((r) => r.marks.length === 0), JSON.stringify(bookingVisible));
  await shot('01-workspace-light.png');

  /* 一·补、BUG-069：点击未读会话后小圆点立即消失且切走不反弹 */
  await page.locator('.ws-proj[data-project="booking"] .ws-sess[data-session="b2"]').click();
  await wait(80);
  const b2AfterClick = await rowInfo('booking', 'b2');
  await page.locator('.ws-proj[data-project="booking"] .ws-sess[data-session="b1"]').click();
  await wait(80);
  const b2AfterLeave = await rowInfo('booking', 'b2');
  check('BUG-069 工作区点击未读会话 b2 后小圆点立即消失，切回 b1 后不再反弹', b2AfterClick && b2AfterClick.marks.length === 0 && b2AfterLeave && b2AfterLeave.marks.length === 0, JSON.stringify({ b2AfterClick, b2AfterLeave }));

  /* 二、项目 AI 工作台历史 */
  await go('?scene=project');
  await wait(240);
  const hb1 = await histInfo('b1');
  const hb2 = await histInfo('b2');
  const hb3 = await histInfo('b3');
  const hb4 = await histInfo('b4');
  check('项目历史已读/当前 b1 无 .hist-dot（无灰点）', hb1 && hb1.dots.length === 0, JSON.stringify(hb1));
  check('项目历史未读 b2 显示 ok 状态点（aria-label=未读 · 成功）', hb2 && hb2.dots.length === 1 && /\bok\b/.test(hb2.dots[0].cls) && hb2.dots[0].aria === '未读 · 成功', JSON.stringify(hb2));
  check('项目历史未读 b3 显示 fail 状态点（aria-label=未读 · 失败）', hb3 && hb3.dots.length === 1 && /\bfail\b/.test(hb3.dots[0].cls) && hb3.dots[0].aria === '未读 · 失败', JSON.stringify(hb3));
  check('项目历史已读 b4 无 .hist-dot', hb4 && hb4.dots.length === 0, JSON.stringify(hb4));
  await shot('02-project-light.png');
  await page.locator('.wb-hist .hist-item[data-session="b2"]').click();
  await wait(80);
  const hb2AfterClick = await histInfo('b2');
  await page.locator('.wb-hist .hist-item[data-session="b1"]').click();
  await wait(80);
  const hb2AfterLeave = await histInfo('b2');
  check('BUG-069 项目历史点击未读 b2 后圆点立即消失，切走不反弹', hb2AfterClick && hb2AfterClick.dots.length === 0 && hb2AfterLeave && hb2AfterLeave.dots.length === 0, JSON.stringify({ hb2AfterClick, hb2AfterLeave }));

  /* 三、深色主题 */
  await go('?scene=workspace&theme=dark');
  await wait(220);
  const darkB2 = await rowInfo('booking', 'b2');
  const darkB1 = await rowInfo('booking', 'b1');
  check('深色主题：未读 b2 仍为绿点，已读 b1 仍无点，无横向溢出', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && darkB1 && darkB1.marks.length === 0 && darkB2 && darkB2.marks.length === 1 && /\bok\b/.test(darkB2.marks[0].cls) && await docX() === 0, JSON.stringify({ darkB1, darkB2 }));
  await shot('03-workspace-dark.png');

  /* 四、1100×700 / 390×844 */
  await go('?scene=workspace', 1100, 700);
  await wait(220);
  const midB2 = await rowInfo('booking', 'b2');
  const midB1 = await rowInfo('booking', 'b1');
  check('1100×700 无横向溢出；未读 b2 有点、已读 b1 无点', await docX() === 0 && midB1 && midB1.marks.length === 0 && midB2 && midB2.marks.length === 1, JSON.stringify({ midB1, midB2 }));
  await shot('04-workspace-1100.png');
  await go('?scene=workspace', 390, 844);
  await wait(220);
  check('390×844 无横向溢出；工作区列表可操作', await docX() === 0);
  const narrowB2 = await page.evaluate(() => { const row = document.querySelector('.ws-sess[data-session="b2"]'); return row ? { dots: row.querySelectorAll('.ws-mk').length, cls: row.querySelector('.ws-mk')?.className || '' } : null; });
  check('390×844 未读 b2 仍有点、已读已移除灰点规则保持', narrowB2 && narrowB2.dots === 1 && /\bok\b/.test(narrowB2.cls), JSON.stringify(narrowB2));
  await shot('05-workspace-390.png');

  /* 五、页面错误 */
  check('全流程 0 未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '));

  const failed = results.filter((r) => !r.ok);
  const report = { generatedAt: new Date().toISOString(), version: 'UI-CR202-v1.1', hashes, passed: results.length - failed.length, failed: failed.length, checks: results, pageErrors, screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort() };
  fs.writeFileSync(path.join(root, 'docs/Test/cr202-design-results.json'), JSON.stringify(report, null, 2));
  console.log(`\nCR-202 design verification: ${report.passed}/${results.length} passed, ${report.failed} failed, pageErrors=${pageErrors.length}`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ` | ${r.detail}`}`);
  await browser.close();
  process.exit(report.failed ? 1 : 0);
} catch (error) {
  console.error('CR-202 design verification aborted:', error);
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
