// CR-208 / UI-CR208-v1 设计稿验证：仅验证可操作设计原型，不代表正式软件已实现或用户已验收。
// 覆盖：评分标记七态、详情面板、场景切换、浅/深主题、1440/1100/390 无溢出、UI-SCROLL-001 700ms 动态。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/requirement-score-cr208');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr208-design');
fs.mkdirSync(shotDir, { recursive: true });
const hashes = {};
for (const [name, file] of [['index.html', entry], ['仿真原型UI.html', wrapper]]) {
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
const markInfo = (id) => page.evaluate((fid) => {
  const row = document.querySelector(`.feat[data-id="${fid}"]`);
  if (!row) return null;
  const mark = row.querySelector('.mark');
  const confirmed = row.querySelector('.confirmed');
  return {
    hasMark: !!mark, cls: mark?.className || '', text: mark?.innerText.replace(/\s+/g, ' ').trim() || '',
    aria: mark?.getAttribute('aria-label') || '', confirmed: confirmed ? confirmed.innerText.trim() : '',
    legend: row.querySelector('.legend-empty')?.innerText || '',
  };
}, id);

try {
  /* 〇、公开入口转发 */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=requirement-score-cr208', { waitUntil: 'load' });
  await page.waitForSelector('.feat[data-id="FEAT-101"]', { timeout: 6000 });
  const viaWrapper = await page.evaluate(() => ({ epic: !!document.querySelector('.epic'), rows: document.querySelectorAll('.feat').length }));
  check('唯一公开入口 仿真原型UI.html?design=requirement-score-cr208 可进入原型（10 个特性行）', viaWrapper.epic && viaWrapper.rows === 10, JSON.stringify(viaWrapper));

  /* 一、标记七态 */
  await go('');
  check('1440×900 浅色无横向溢出', await docX() === 0);
  const f101 = await markInfo('FEAT-101');
  check('FEAT-101 高分 86：score-high、文本含 86、aria=评分 86（高）', f101 && /\bscore-high\b/.test(f101.cls) && f101.text.includes('86') && f101.aria.includes('评分 86（高）'), JSON.stringify(f101));
  const f102 = await markInfo('FEAT-102');
  check('FEAT-102 中分 72：score-mid、aria 含（中）', f102 && /\bscore-mid\b/.test(f102.cls) && f102.aria.includes('（中）'), JSON.stringify(f102));
  const f103 = await markInfo('FEAT-103');
  check('FEAT-103 低分 47：score-low、aria 含（低）', f103 && /\bscore-low\b/.test(f103.cls) && f103.aria.includes('（低）'), JSON.stringify(f103));
  const f104 = await markInfo('FEAT-104');
  check('FEAT-104 未评分：中性灰、文本「未评分」、aria=未评分', f104 && /\bscore-none\b/.test(f104.cls) && f104.text.includes('未评分') && f104.aria.includes('未评分'), JSON.stringify(f104));
  const f105 = await markInfo('FEAT-105');
  check('FEAT-105 已确认：评分标记保留 +「已确认」附加标', f105 && /\bscore-mid\b/.test(f105.cls) && f105.confirmed === '已确认', JSON.stringify(f105));
  const f106 = await markInfo('FEAT-106');
  check('FEAT-106 评分已过期：中性灰、文本「评分已过期」、不显示旧分', f106 && /\bscore-none\b/.test(f106.cls) && f106.text.includes('评分已过期') && !/\d{2,}/.test(f106.text.replace('AI逆向', '')), JSON.stringify(f106));
  const f010 = await markInfo('FEAT-010');
  check('FEAT-010 本地人工创建：无评分标记，显示「本地人工创建」占位', f010 && !f010.hasMark && f010.legend.includes('本地人工创建'), JSON.stringify(f010));
  const epicMarks = await page.evaluate(() => document.querySelector('.epic').querySelectorAll('.mark, .confirmed').length);
  check('Epic 行无评分标记', epicMarks === 0, `epicMarks=${epicMarks}`);
  await shot('01-overview-light.png');

  /* 二、详情面板 */
  await page.click('.feat[data-id="FEAT-101"]');
  await wait(160);
  const d101 = await page.evaluate(() => {
    const d = document.getElementById('detail');
    return { num: d.querySelector('.num')?.innerText || '', band: d.querySelector('.band')?.innerText || '',
      dims: [...d.querySelectorAll('.dim')].map((el) => el.innerText.replace(/\s+/g, ' ').trim()),
      meta: d.querySelector('.meta')?.innerText.replace(/\s+/g, ' ').trim() || '',
      policy: d.querySelector('.policy')?.innerText || '', hist: d.querySelectorAll('.hist li').length };
  });
  check('FEAT-101 详情：总分 86、档位「高」、三项分项与公式行', d101.num === '86' && d101.band.includes('高') && d101.dims.length === 4 && d101.dims[0].includes('90') && d101.dims[3].includes('0.4×可证性'), JSON.stringify(d101));
  check('FEAT-101 详情：模型/提示词/运行/文档版本与历史评分 2 条', d101.meta.includes('mimo-v2.5-pro') && d101.meta.includes('reverse-score-v1') && d101.meta.includes('flowrun-a41c') && d101.hist === 2, JSON.stringify(d101));
  check('FEAT-101 详情含「不提供按分覆盖／采纳／删除／验收」声明', d101.policy.includes('不提供按分覆盖／采纳／删除／验收'), d101.policy);
  await shot('02-detail-high.png');
  await page.click('.feat[data-id="FEAT-104"]');
  await wait(140);
  const d104 = await page.evaluate(() => { const d = document.getElementById('detail'); return { text: d.innerText.replace(/\s+/g, ' ').trim(), hasDims: !!d.querySelector('.dims') }; });
  check('FEAT-104 详情：未评分原因（评分节点超时），不显示分项与伪造分数', d104.text.includes('未评分') && d104.text.includes('评分节点超时') && !d104.hasDims, JSON.stringify(d104));
  await page.click('.feat[data-id="FEAT-010"]');
  await wait(140);
  const d010 = await page.evaluate(() => document.getElementById('detail').innerText.replace(/\s+/g, ' ').trim());
  check('FEAT-010 详情：本地人工创建 · 无来源台账记录', d010.includes('本地人工创建') && d010.includes('无来源台账记录'), d010);
  await page.click('.feat[data-id="FEAT-106"]');
  await wait(140);
  const d106 = await page.evaluate(() => document.getElementById('detail').innerText.replace(/\s+/g, ' ').trim());
  check('FEAT-106 详情：旧版 73 分标注「不代表当前文档」', d106.includes('评分已过期') && d106.includes('73') && d106.includes('不代表当前文档'), d106);
  await shot('03-detail-states.png');

  /* 三、场景切换 */
  await go('?scene=none');
  await wait(160);
  const sceneNone = await page.evaluate(() => [...document.querySelectorAll('.feat')].filter((el) => el.style.display !== 'none').map((el) => el.dataset.id).sort());
  check('scene=none 仅显示未评分与已过期（FEAT-104／FEAT-106）', JSON.stringify(sceneNone) === JSON.stringify(['FEAT-104', 'FEAT-106']), JSON.stringify(sceneNone));
  await shot('04-scene-none-light.png');
  await go('?scene=detail-low');
  await wait(160);
  const dLow = await page.evaluate(() => ({ selected: document.querySelector('.feat.selected')?.dataset.id || '', num: document.getElementById('detail').querySelector('.num')?.innerText || '' }));
  check('scene=detail-low 自动选中 FEAT-103 并显示 47 分详情', dLow.selected === 'FEAT-103' && dLow.num === '47', JSON.stringify(dLow));

  /* 四、深色与窄屏 */
  await go('?theme=dark');
  await wait(200);
  const dark = await page.evaluate(() => ({ dark: document.body.classList.contains('dark'), high: !!document.querySelector('.feat[data-id="FEAT-101"] .mark.score-high') }));
  check('深色主题渲染且高分标记类保留、无横向溢出', dark.dark && dark.high && await docX() === 0, JSON.stringify(dark));
  await shot('05-overview-dark.png');
  await go('?theme=dark&scene=all', 1100, 700);
  await wait(200);
  check('1100×700 深色无横向溢出，树与详情双栏可用', await docX() === 0 && await page.evaluate(() => !!document.querySelector('.detail')), '');
  await shot('06-1100-dark.png');
  await go('', 390, 844);
  await wait(200);
  check('390×844 浅色无横向溢出', await docX() === 0);
  const narrowMark = await markInfo('FEAT-101');
  check('390×844 评分标记仍渲染且文本完整', narrowMark && narrowMark.hasMark && narrowMark.text.includes('86'), JSON.stringify(narrowMark));
  await shot('07-390-light.png');

  /* 五、UI-SCROLL-001 动态（树容器） */
  await go('', 1440, 900);
  await wait(200);
  await page.evaluate(() => { const t = document.getElementById('tree'); t.scrollTop = t.scrollHeight; });
  await wait(150);
  const activeNow = await page.evaluate(() => document.getElementById('tree').classList.contains('scrollbar-active'));
  await wait(900);
  const activeAfter = await page.evaluate(() => document.getElementById('tree').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001：滚动时显示滚动条（scrollbar-active），停止 700ms 后隐藏', activeNow && !activeAfter, `activeNow=${activeNow} activeAfter=${activeAfter}`);
  await shot('08-scroll-active.png');

  /* 六、页面错误 */
  check('全流程 0 未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '));

  const failed = results.filter((r) => !r.ok);
  const report = { generatedAt: new Date().toISOString(), version: 'UI-CR208-v1', hashes, passed: results.length - failed.length, failed: failed.length, checks: results, pageErrors, screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort() };
  fs.writeFileSync(path.join(root, 'docs/Test/cr208-design-results.json'), JSON.stringify(report, null, 2));
  console.log(`\nCR-208 design verification: ${report.passed}/${results.length} passed, ${report.failed} failed, pageErrors=${pageErrors.length}`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ` | ${r.detail}`}`);
  await browser.close();
  process.exit(report.failed ? 1 : 0);
} catch (error) {
  console.error('CR-208 design verification aborted:', error);
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
