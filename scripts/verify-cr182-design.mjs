// UI-CR182-v1.2 设计验证：变更文案、无底色语义色、向上展开、拖动段与统计槽位稳定。
// 仅操作 docs/UI 原型，不连接真实 Git、会话、模型或正式软件。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!edgePath) throw new Error('Edge executable not found');
const entry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=chat-composer-cr182';
const out = path.resolve('docs/Test/screenshots/cr182-design'); fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = []; const checks = [];
page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const check = (name, ok, detail = '') => { assert.ok(ok, `FAIL ${name}${detail ? ` — ${detail}` : ''}`); checks.push(name); };
const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) });
const open = async query => { await page.goto(entry + query, { waitUntil: 'load' }); await page.waitForSelector('#chat'); };

await open('&state=changed&stats=empty');
check('默认无页面异常', errors.length === 0, errors.join('; '));
check('变更摘要位于工作区信息行', await page.isVisible('#changes'));
check('摘要在分支左侧', await page.evaluate(() => $('changes').getBoundingClientRect().right <= $('branch').getBoundingClientRect().left));
const tones = await page.evaluate(() => { const rgb = cls => getComputedStyle(document.querySelector(cls)).color.match(/\d+/g).map(Number); const bg = cls => getComputedStyle(document.querySelector(cls)).backgroundColor; return { add: rgb('.delta-add'), del: rgb('.delta-del'), addBg: bg('.delta-add'), delBg: bg('.delta-del'), label: document.querySelector('#changes-label').textContent }; });
check('变更摘要使用 N个文件已更改 +X -N 文案', tones.label === '106个文件已更改 +13.1k -23', tones.label);
check('新增使用绿色文字且无背景', tones.add[1] > tones.add[0] && tones.add[1] > tones.add[2] && tones.addBg === 'rgba(0, 0, 0, 0)', JSON.stringify(tones));
check('删除使用红色文字且无背景', tones.del[0] > tones.del[1] && tones.del[0] > tones.del[2] && tones.delBg === 'rgba(0, 0, 0, 0)', JSON.stringify(tones));
const before = await page.locator('.composer').boundingBox();
await page.click('#changes');
const rowTones = await page.evaluate(() => [...document.querySelectorAll('.change-row')].every(row => { const add = row.querySelector('.delta-add'), del = row.querySelector('.delta-del'); return add && del && add.textContent.startsWith('+') && del.textContent.startsWith('-') && getComputedStyle(add).color !== getComputedStyle(del).color && getComputedStyle(add).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(del).backgroundColor === 'rgba(0, 0, 0, 0)'; }));
check('展开文件行增删继承文字色且无背景', rowTones);
const pop = await page.locator('#changes-popover').boundingBox(); const trigger = await page.locator('#changes').boundingBox();
check('摘要向上展开', !!pop && !!trigger && pop.y + pop.height <= trigger.y + 1);
check('展开不推挤输入卡', JSON.stringify(before) === JSON.stringify(await page.locator('.composer').boundingBox()));
check('展开状态可访问', await page.getAttribute('#changes', 'aria-expanded') === 'true');
await shot('01-changes-expanded-light');
await page.click('[data-file]'); check('文件打开Diff演示', await page.locator('.diff').isVisible());
await page.click('[data-back]'); check('返回文件清单', await page.locator('[data-file]').count() === 4);
await page.keyboard.press('Escape'); check('Escape关闭并回焦', await page.locator('#changes-popover').isHidden() && await page.evaluate(() => document.activeElement.id) === 'changes');

await page.selectOption('#state-select', 'clean'); check('无变更隐藏入口', !(await page.locator('#changes').isVisible()));
await page.selectOption('#state-select', 'changed'); await page.selectOption('#stats-select', 'empty');
const emptyHeight = await page.locator('#stats-reserve').evaluate(el => el.getBoundingClientRect().height);
check('初始统计空白槽位保留', emptyHeight >= 35 && await page.locator('#stats-line').isHidden());
await page.selectOption('#stats-select', 'full');
const fullHeight = await page.locator('#stats-reserve').evaluate(el => el.getBoundingClientRect().height);
check('有数据时槽位高度不变', Math.abs(emptyHeight - fullHeight) <= 1 && await page.locator('#stats-line').isVisible());
await page.selectOption('#handle-select', 'active');
check('拖动段中段灰色渐隐', await page.locator('.handle-left').evaluate(el => { const s = getComputedStyle(el, '::after'); return s.opacity !== '0' && s.backgroundImage.includes('gradient'); }));
await page.screenshot({ path: path.join(out, '02-stats-reserved-and-handle-light.png') });

await open('&state=changed&stats=empty&theme=dark');
check('深色主题可达', await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
await page.click('#changes');
const darkTones = await page.evaluate(() => { const rgb = cls => getComputedStyle(document.querySelector(cls)).color.match(/\d+/g).map(Number); const bg = cls => getComputedStyle(document.querySelector(cls)).backgroundColor; return { add: rgb('.delta-add'), del: rgb('.delta-del'), addBg: bg('.delta-add'), delBg: bg('.delta-del') }; });
check('深色主题增绿删红且仍无背景', darkTones.add[1] > darkTones.add[0] && darkTones.del[0] > darkTones.del[1] && darkTones.addBg === 'rgba(0, 0, 0, 0)' && darkTones.delBg === 'rgba(0, 0, 0, 0)', JSON.stringify(darkTones));
await page.locator('#changes-popover').evaluate(el => { el.innerHTML = '<h2>工作区变更 · 长清单</h2>' + Array.from({ length: 40 }, (_, i) => `<button class="change-row" type="button" data-file="src/file-${i}.ts"><code>src/file-${i}.ts</code><span class="delta"><span class="delta-add">+1</span> <span class="delta-del">-0</span></span></button>`).join(''); });
const scrollable = await page.locator('#changes-popover').evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== 'hidden');
check('长文件清单可滚动', scrollable);
await page.locator('#changes-popover').evaluate(el => { el.scrollTop = 80; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
await page.waitForTimeout(60);
check('实际滚动激活滚动条状态', await page.locator('#changes-popover').evaluate(el => el.classList.contains('scrollbar-active')));
await page.waitForTimeout(760);
check('停止滚动后隐藏', await page.locator('#changes-popover').evaluate(el => !el.classList.contains('scrollbar-active')));
await shot('03-dark-scroll-state');

check('无页面错误', errors.length === 0, errors.join('; '));
await browser.close();
const result = { version: 'UI-CR182-v1.2', checks: checks.length, errors, passed: checks, generatedAt: new Date().toISOString(), note: '设计原型验证；正式软件另行验证。' };
fs.writeFileSync(path.resolve('docs/Test/cr182-design-results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ checks: checks.length, errors }));
