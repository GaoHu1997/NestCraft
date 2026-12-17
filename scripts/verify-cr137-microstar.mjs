// CR-137 v3 微星节点：真实 CardGraph + 隔离合成 IPC，用 Edge/Playwright 校验绘制与命中。
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const esbuild = require('esbuild');
const root = process.cwd();
const out = path.join(root, 'docs/Test/cr137-microstar');
const lab = path.join(root, 'docs/tmp/cr137-microstar-browser');
await fs.mkdir(out, { recursive: true });
await fs.mkdir(lab, { recursive: true });
await esbuild.build({ entryPoints: ['scripts/cr137-microstar-harness.tsx'], bundle: true, format: 'esm', jsx: 'automatic', outfile: path.join(lab, 'app.js'), sourcemap: true });
await fs.writeFile(path.join(lab, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/src/theme/tokens.css"><link rel="stylesheet" href="app.css"><style>*{box-sizing:border-box}html,body,#root{height:100%;margin:0}body{font:13px/1.6 var(--font);color:var(--ink);background:var(--surface-2)}button,input,select,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line-strong);border-radius:6px;padding:4px 9px}button{cursor:pointer}.stage{height:100%;padding:16px}@media(max-width:640px){.stage{padding:10px}}</style><div id="root"></div><script type="module" src="app.js"></script></html>`);

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const full = path.resolve(root, '.' + pathname);
    if (!full.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    const body = await fs.readFile(full);
    res.setHeader('Content-Type', full.endsWith('.css') ? 'text/css' : full.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const software = base + '/docs/tmp/cr137-microstar-browser/index.html';
const design = base + '/docs/UI/knowledge-cards-cr137/index.html';

const instrument = `(() => {
  window.__drawLog = [];
  const P = CanvasRenderingContext2D.prototype;
  const clear = P.clearRect;
  P.clearRect = function(...a) { window.__drawLog.push({ op: 'clearRect' }); return clear.apply(this, a); };
  const begin = P.beginPath;
  P.beginPath = function() { this.__arcs = []; return begin.call(this); };
  const arc = P.arc;
  P.arc = function(x, y, r, ...rest) { (this.__arcs ??= []).push({ x, y, r }); return arc.call(this, x, y, r, ...rest); };
  const fill = P.fill;
  P.fill = function(...a) { window.__drawLog.push({ op: 'fill', fillStyle: String(this.fillStyle), path: [...(this.__arcs ?? [])] }); return fill.apply(this, a); };
  const stroke = P.stroke;
  P.stroke = function(...a) { window.__drawLog.push({ op: 'stroke', strokeStyle: String(this.strokeStyle), lineWidth: this.lineWidth, path: [...(this.__arcs ?? [])] }); return stroke.apply(this, a); };
  const radial = P.createRadialGradient;
  P.createRadialGradient = function(...a) { window.__drawLog.push({ op: 'createRadialGradient' }); return radial.apply(this, a); };
  const linear = P.createLinearGradient;
  P.createLinearGradient = function(...a) { window.__drawLog.push({ op: 'createLinearGradient' }); return linear.apply(this, a); };
})();`;

function hash(text) {
  let value = 2166136261;
  for (const ch of text) value = Math.imul(value ^ ch.charCodeAt(0), 16777619);
  return value >>> 0;
}
function layout(cards) {
  const hubs = cards.filter(card => card.cardType === 'method' || card.cardType === 'concept');
  const hubIds = new Set(hubs.map(card => card.cardId));
  const hubPosition = new Map();
  hubs.forEach((hub, index) => {
    if (index === 0) hubPosition.set(hub.cardId, [0, 18, 0]);
    else {
      const angle = -2.4 + (index - 1) * (Math.PI * 2 / Math.max(1, hubs.length - 1));
      hubPosition.set(hub.cardId, [Math.cos(angle) * 138, Math.sin(angle) * 74 + 8, Math.sin(angle) * 92]);
    }
  });
  const positions = new Map();
  for (const card of cards) {
    const fixed = hubPosition.get(card.cardId);
    if (fixed) { positions.set(card.cardId, fixed); continue; }
    const owner = card.hubIds.find(id => hubIds.has(id)) ?? hubs[0]?.cardId;
    const base = owner ? hubPosition.get(owner) ?? [0, 0, 0] : [0, 0, 0];
    const seed = hash(card.cardId);
    const angle = (seed % 6283) / 1000;
    const radius = 58 + (seed % 37);
    positions.set(card.cardId, [base[0] + Math.cos(angle) * radius, base[1] + Math.sin(angle * 1.7) * radius * 0.72, base[2] + Math.sin(angle) * radius]);
  }
  return { positions, hubIds };
}
function project(point, view, width, height) {
  const cosY = Math.cos(view.yaw), sinY = Math.sin(view.yaw), cosP = Math.cos(view.pitch), sinP = Math.sin(view.pitch);
  let x = point[0] * cosY - point[2] * sinY;
  let z = point[0] * sinY + point[2] * cosY;
  let y = point[1] * cosP - z * sinP;
  z = point[1] * sinP + z * cosP;
  const depth = view.dist + z;
  const factor = Math.min(width, height) * 1.16 / Math.max(60, depth);
  return { x: width / 2 + x * factor, y: height / 2 - y * factor, depth };
}

function lastFrame(log) {
  for (let i = log.length - 1; i >= 0; i--) if (log[i].op === 'clearRect') return log.slice(i + 1);
  return log;
}
function nodesOf(frame) {
  return frame.filter(e => e.op === 'fill' && e.path.length === 1).map(e => ({ x: e.path[0].x, y: e.path[0].y, r: e.path[0].r, color: e.fillStyle }));
}
function ringsOf(frame) {
  return frame.filter(e => e.op === 'stroke' && e.path.length === 1).map(e => ({ x: e.path[0].x, y: e.path[0].y, r: e.path[0].r, color: e.strokeStyle, lineWidth: e.lineWidth }));
}
function colorOf(frame, op) { return frame.filter(e => e.op === op).length; }
const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function idOfNearest(map, node) {
  let id = null, best = Infinity;
  for (const [key, value] of map) { const d = dist(value.actual, node); if (d < best) { best = d; id = key; } }
  return id;
}

const checks = [];
const errors = [];
function check(name, condition, detail) {
  checks.push({ name, pass: !!condition, detail });
  if (!condition) throw new Error(`CHECK FAILED: ${name} ${JSON.stringify(detail)}`);
}

async function frameOf(page) {
  const log = await page.evaluate(() => window.__drawLog);
  return lastFrame(log);
}
async function canvasBox(page) {
  return page.locator('canvas').boundingBox();
}
async function openSoftware(page, state = 'normal', theme = 'light') {
  await page.goto(`${software}?state=${state}&theme=${theme}`);
  await page.waitForSelector('canvas');
  await page.waitForFunction(() => window.__drawLog?.length > 0);
  if (state === 'normal') {
    await page.waitForFunction(() => {
      const notice = document.querySelector('.cg-notice[data-kind="auto"]');
      return !!notice && !/正在自动整理|正在取消/.test(notice.textContent || '');
    });
    const close = page.locator('.cg-notice[data-kind="auto"]').getByRole('button', { name: '关闭', exact: true });
    if (await close.count()) await close.first().click();
    await page.waitForFunction(() => !document.querySelector('.cg-notice[data-kind="auto"]'));
  }
  await page.waitForTimeout(80);
}
async function expectedCenters(page, frame) {
  const cards = await page.evaluate(() => window.__test.cards);
  const box = await canvasBox(page);
  const { positions, hubIds } = layout(cards);
  const view = { yaw: -0.42, pitch: 0.24, dist: 430 };
  const nodes = nodesOf(frame);
  const map = new Map();
  for (const [id, point] of positions) {
    const expected = project(point, view, box.width, box.height);
    const actual = nodes.reduce((best, node) => dist(node, expected) < dist(best, expected) ? node : best, nodes[0]);
    map.set(id, { expected, actual, error: dist(actual, expected), hub: hubIds.has(id) });
  }
  return { cards, box, map, nodes };
}
async function pointIsCanvas(page, x, y) {
  return page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName === 'CANVAS', [x, y]);
}
async function sheetTitle(page) {
  return (await page.locator('.cg-sheet h2').count()) ? page.locator('.cg-sheet h2').innerText() : null;
}
async function closeSheet(page) {
  if (await page.locator('.cg-sheet').count()) {
    await page.getByRole('button', { name: '关闭卡片详情' }).click();
    await page.waitForFunction(() => !document.querySelector('.cg-sheet'));
  }
}
async function isolatedNode(page, frame) {
  const { cards, box, map, nodes } = await expectedCenters(page, frame);
  const candidates = nodes.map(node => ({ node, min: Math.min(...nodes.filter(other => other !== node).map(other => dist(node, other))) })).sort((a, b) => b.min - a.min);
  for (const candidate of candidates) {
    const pageX = box.x + candidate.node.x, pageY = box.y + candidate.node.y;
    if (await pointIsCanvas(page, pageX, pageY)) {
      const entry = [...map.entries()].find(([, value]) => value.actual === candidate.node);
      return { ...candidate, pageX, pageY, id: entry?.[0], title: cards.find(card => card.cardId === entry?.[0])?.title, map };
    }
  }
  throw new Error('no isolated visible node');
}

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
let page;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript(instrument);
  page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));

  // 1. 初始全景：普通 4px、枢纽 7px（含景深 88%～112%），无渐变／高光／光晕／常驻外环。
  await openSoftware(page);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(50);
  await page.screenshot({ path: path.join(out, 'software-1440-light-overview.png') });
  let frame = await frameOf(page);
  let nodes = nodesOf(frame);
  let { cards, box, map } = await expectedCenters(page, frame);
  check('初始节点数等于卡片数（14）', nodes.length === cards.length && cards.length === 14, { nodes: nodes.length, cards: cards.length });
  check('14 个节点的预期中心与实测绘制一致', [...map.values()].every(value => value.error < 0.6), [...map.values()].map(value => value.error));
  const normal = nodes.filter(node => node.r <= 2.5), hubs = nodes.filter(node => node.r > 2.5);
  check('普通卡节点 12 个、枢纽 2 个', normal.length === 12 && hubs.length === 2, { normal: normal.length, hubs: hubs.length });
  check('普通卡直径 4px 且景深 88%～112%（3.52～4.48px）', normal.every(node => node.r * 2 >= 3.52 - 0.02 && node.r * 2 <= 4.48 + 0.02), normal.map(node => +(node.r * 2).toFixed(3)));
  check('枢纽直径 7px 且景深 88%～112%（6.16～7.84px）', hubs.every(node => node.r * 2 >= 6.16 - 0.03 && node.r * 2 <= 7.84 + 0.03), hubs.map(node => +(node.r * 2).toFixed(3)));
  check('普通卡存在景深直径变化', Math.max(...normal.map(node => node.r)) - Math.min(...normal.map(node => node.r)) > 0.05, normal.map(node => +node.r.toFixed(3)));
  check('枢纽存在景深直径变化', Math.max(...hubs.map(node => node.r)) - Math.min(...hubs.map(node => node.r)) > 0.05, hubs.map(node => +node.r.toFixed(3)));
  check('无径向渐变／高光', colorOf(frame, 'createRadialGradient') === 0, colorOf(frame, 'createRadialGradient'));
  check('无线性渐变', colorOf(frame, 'createLinearGradient') === 0, colorOf(frame, 'createLinearGradient'));
  check('默认全景无节点描边／光晕外环', ringsOf(frame).length === 0, ringsOf(frame));
  check('不存在大于 7.84px 的节点圆', Math.max(...nodes.map(node => node.r * 2)) <= 7.84 + 0.03, Math.max(...nodes.map(node => node.r * 2)));

  // 2. 滚轮缩放：投影移动但节点屏幕尺寸仍在设计区间，不随相机放大。
  const beforeZoom = nodes.map(node => ({ x: node.x, y: node.y, r: node.r }));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(100);
  frame = await frameOf(page);
  nodes = nodesOf(frame);
  check('放大相机后节点数不变', nodes.length === 14, nodes.length);
  check('放大相机后普通节点仍在 3.52～4.48px', nodes.filter(node => node.r <= 2.5).every(node => node.r * 2 >= 3.52 - 0.02 && node.r * 2 <= 4.48 + 0.02), nodes.filter(node => node.r <= 2.5).map(node => +(node.r * 2).toFixed(3)));
  check('放大相机后枢纽仍在 6.16～7.84px', nodes.filter(node => node.r > 2.5).every(node => node.r * 2 >= 6.16 - 0.03 && node.r * 2 <= 7.84 + 0.03), nodes.filter(node => node.r > 2.5).map(node => +(node.r * 2).toFixed(3)));
  check('放大相机移动了投影中心', nodes.some((node, index) => dist(node, beforeZoom[index]) > 2), nodes.map((node, index) => +dist(node, beforeZoom[index]).toFixed(1)));
  await page.mouse.wheel(0, -1600);
  await page.waitForTimeout(100);
  frame = await frameOf(page);
  nodes = nodesOf(frame);
  check('缩小相机后节点仍不超出 4／7px 景深上限', nodes.every(node => node.r * 2 <= (node.r > 2.5 ? 7.84 : 4.48) + 0.03), nodes.map(node => +(node.r * 2).toFixed(3)));
  await page.screenshot({ path: path.join(out, 'software-1440-light-zoomed.png') });

  // 3. 悬停／选中：不放大点；外沿 3px 同色细环，线宽 .85／1.05px。
  await openSoftware(page);
  await page.mouse.move(2, 2);
  frame = await frameOf(page);
  const hoverTarget = await isolatedNode(page, frame);
  const hoverBefore = hoverTarget.node;
  await page.mouse.move(hoverTarget.pageX, hoverTarget.pageY);
  await page.waitForTimeout(100);
  frame = await frameOf(page);
  let rings = ringsOf(frame);
  check('悬停出现 1 个节点环', rings.length === 1, rings);
  check('悬停环距点外沿 3px、线宽 .85px、同色', near(rings[0].r, hoverBefore.r + 3) && near(rings[0].lineWidth, 0.85, 0.001) && rings[0].color === hoverBefore.color, { ring: rings[0], node: hoverBefore });
  check('悬停不改变节点直径', nodesOf(frame).some(node => near(node.r, hoverBefore.r) && near(node.x, hoverBefore.x) && near(node.y, hoverBefore.y)), nodesOf(frame).map(node => node.r));
  await page.screenshot({ path: path.join(out, 'software-1440-light-hover.png') });
  const widthBefore = box.width;
  await page.mouse.click(hoverTarget.pageX, hoverTarget.pageY);
  await page.waitForSelector('.cg-sheet');
  frame = await frameOf(page);
  rings = ringsOf(frame);
  check('选中出现 1 个 1.05px 节点环', rings.length === 1 && near(rings[0].lineWidth, 1.05, 0.001), rings);
  check('选中环距点外沿 3px 且同色', near(rings[0].r, hoverBefore.r + 3) && rings[0].color === hoverBefore.color, rings[0]);
  check('点击打开右侧卡片详情', (await sheetTitle(page)) === hoverTarget.title, { title: await sheetTitle(page), expected: hoverTarget.title });
  check('打开详情不改变画布宽度', (await canvasBox(page)).width === widthBefore, { before: widthBefore, after: (await canvasBox(page)).width });
  await page.screenshot({ path: path.join(out, 'software-1440-light-selected.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.cg-sheet'));
  await page.mouse.move(2, 2);
  await page.waitForTimeout(100);
  frame = await frameOf(page);
  check('关闭详情并移出节点后无节点环', ringsOf(frame).length === 0, ringsOf(frame));

  // 4. 鼠标命中半径 11px：中心外 10px 可点，12px 不可点。
  await page.mouse.click(hoverTarget.pageX + 10, hoverTarget.pageY);
  await page.waitForSelector('.cg-sheet');
  check('鼠标在中心外 10px 命中并打开详情', (await sheetTitle(page)) === hoverTarget.title, await sheetTitle(page));
  await closeSheet(page);
  await page.mouse.click(hoverTarget.pageX + 12, hoverTarget.pageY);
  await page.waitForTimeout(120);
  check('鼠标在中心外 12px 不命中（11px 半径）', await page.locator('.cg-sheet').count() === 0, await page.locator('.cg-sheet').count());
  await page.mouse.move(2, 2);

  // 5. 重合命中区选中心最近点。
  await openSoftware(page);
  frame = await frameOf(page);
  nodes = nodesOf(frame);
  ({ cards, box, map } = await expectedCenters(page, frame));
  let closePair = null;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const d = dist(nodes[i], nodes[j]);
    if (d < 20 && (!closePair || d < closePair.d)) closePair = { a: nodes[i], b: nodes[j], d };
  }
  check('合成夹具含一对重合命中区（中心距 <20px）', !!closePair, closePair?.d);
  const idOfNode = node => idOfNearest(map, node);
  const titleOf = id => cards.find(card => card.cardId === id)?.title;
  const nearPoint = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  let point = nearPoint(closePair.a, closePair.b, 0.4);
  await page.mouse.click(box.x + point.x, box.y + point.y);
  await page.waitForSelector('.cg-sheet');
  check('重合命中区更靠近 a 时选 a', (await sheetTitle(page)) === titleOf(idOfNode(closePair.a)), { actual: await sheetTitle(page), expected: titleOf(idOfNode(closePair.a)) });
  await closeSheet(page);
  point = nearPoint(closePair.a, closePair.b, 0.6);
  await page.mouse.click(box.x + point.x, box.y + point.y);
  await page.waitForSelector('.cg-sheet');
  check('重合命中区更靠近 b 时选 b', (await sheetTitle(page)) === titleOf(idOfNode(closePair.b)), { actual: await sheetTitle(page), expected: titleOf(idOfNode(closePair.b)) });
  await closeSheet(page);

  // 6. 拖动旋转不误选；键盘选点保留。
  await openSoftware(page);
  frame = await frameOf(page);
  const dragTarget = await isolatedNode(page, frame);
  const centersBefore = nodesOf(frame).map(node => ({ x: node.x, y: node.y }));
  await page.mouse.move(dragTarget.pageX, dragTarget.pageY);
  await page.mouse.down();
  await page.mouse.move(dragTarget.pageX + 30, dragTarget.pageY + 8, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  check('拖动旋转不打开卡片详情', await page.locator('.cg-sheet').count() === 0, await page.locator('.cg-sheet').count());
  frame = await frameOf(page);
  check('拖动后无选中／悬停环', ringsOf(frame).length === 0, ringsOf(frame));
  check('拖动确实旋转了投影', nodesOf(frame).some((node, index) => dist(node, centersBefore[index]) > 1), nodesOf(frame).map((node, index) => +dist(node, centersBefore[index]).toFixed(1)));
  await page.locator('canvas').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cg-sheet');
  check('键盘 Enter 仍可打开卡片详情', await page.locator('.cg-sheet').count() === 1, 'keyboard');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.cg-sheet'));

  // 7. 既有空／无权限状态不回归。
  await openSoftware(page, 'empty');
  check('空库仍显示空状态', (await page.locator('.card-graph').innerText()).includes('还没有卡片'), 'empty');
  check('空库不绘制节点', nodesOf(await frameOf(page)).length === 0, nodesOf(await frameOf(page)).length);
  await openSoftware(page, 'denied');
  check('无权限仍不显示图与数量', (await page.locator('.card-graph').innerText()).includes('当前无权') && await page.locator('.cg-top').count() === 0, 'denied');

  // 8. 深色主题：同一微星尺寸，截图留证。
  await openSoftware(page, 'normal', 'dark');
  await page.mouse.move(2, 2);
  await page.waitForTimeout(80);
  frame = await frameOf(page);
  nodes = nodesOf(frame);
  check('深色主题普通节点仍在 3.52～4.48px', nodes.filter(node => node.r <= 2.5).every(node => node.r * 2 >= 3.52 - 0.02 && node.r * 2 <= 4.48 + 0.02), nodes.map(node => +(node.r * 2).toFixed(3)));
  check('深色主题枢纽仍在 6.16～7.84px', nodes.filter(node => node.r > 2.5).every(node => node.r * 2 >= 6.16 - 0.03 && node.r * 2 <= 7.84 + 0.03), nodes.map(node => +(node.r * 2).toFixed(3)));
  await page.screenshot({ path: path.join(out, 'software-1440-dark-overview.png') });
  await context.close();

  // 9. 触控：中心外 15px 命中（22px 半径），中心外 24px 不命中。
  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  await touchContext.addInitScript(instrument);
  const touchPage = await touchContext.newPage();
  touchPage.on('pageerror', error => errors.push('touch: ' + String(error)));
  await openSoftware(touchPage);
  await touchPage.waitForTimeout(80);
  await touchPage.screenshot({ path: path.join(out, 'software-390-light-overview.png') });
  frame = await frameOf(touchPage);
  nodes = nodesOf(frame);
  ({ cards, box, map } = await expectedCenters(touchPage, frame));
  let touchTarget = null;
  for (const node of nodes) {
    const entry = idOfNearest(map, node);
    const pageX = box.x + node.x, pageY = box.y + node.y;
    if (!(await pointIsCanvas(touchPage, pageX, pageY))) continue;
    const dx = 15, dy = 0;
    const point2 = { x: pageX + dx, y: pageY + dy };
    if (!(await pointIsCanvas(touchPage, point2.x, point2.y))) continue;
    const closestOther = Math.min(...nodes.filter(other => other !== node).map(other => Math.hypot((box.x + other.x) - point2.x, (box.y + other.y) - point2.y)));
    if (closestOther > 16) { touchTarget = { node, pageX, pageY, entry, closestOther }; break; }
  }
  check('窄屏存在可用的触控测试节点', !!touchTarget, nodes.map(node => ({ x: node.x, y: node.y })));
  const touchTitle = cards.find(card => card.cardId === touchTarget.entry)?.title;
  await touchPage.touchscreen.tap(touchTarget.pageX + 15, touchTarget.pageY);
  await touchPage.waitForSelector('.cg-sheet');
  check('触控中心外 15px 命中（22px 半径）', (await sheetTitle(touchPage)) === touchTitle, { actual: await sheetTitle(touchPage), expected: touchTitle });
  await touchPage.screenshot({ path: path.join(out, 'software-390-light-touch-selected.png') });
  await touchPage.getByRole('button', { name: '关闭卡片详情' }).click();
  await touchPage.waitForFunction(() => !document.querySelector('.cg-sheet'));
  await touchPage.touchscreen.tap(touchTarget.pageX + 24, touchTarget.pageY);
  await touchPage.waitForTimeout(120);
  check('触控中心外 24px 不命中（22px 半径）', await touchPage.locator('.cg-sheet').count() === 0, await touchPage.locator('.cg-sheet').count());
  await touchContext.close();

  // 10. 设计侧同视口截图（设计资源不变，仅作对照留证）。
  const designContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const designPage = await designContext.newPage();
  await designPage.goto(design);
  await designPage.waitForSelector('canvas');
  await designPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await designPage.waitForTimeout(150);
  await designPage.screenshot({ path: path.join(out, 'design-1440-light-overview.png') });
  await designPage.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await designPage.waitForTimeout(150);
  await designPage.screenshot({ path: path.join(out, 'design-1440-dark-overview.png') });
  await designPage.setViewportSize({ width: 390, height: 844 });
  await designPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await designPage.waitForTimeout(150);
  await designPage.screenshot({ path: path.join(out, 'design-390-light-overview.png') });
  await designContext.close();

  check('页面无脚本异常', errors.length === 0, errors);
  const result = { at: new Date().toISOString(), checks, errors, scope: '真实 CardGraph 组件 + 隔离合成 IPC；Edge headless；非 Tauri 桌面宿主、非真实知识库', design: 'UI-CR137-v3 21c2f873…' };
  await fs.writeFile(path.join(out, 'component-results.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ checks: checks.length, failed: checks.filter(c => !c.pass).length, errors, out }));
} catch (error) {
  errors.push(String(error?.stack ?? error));
  await fs.writeFile(path.join(out, 'component-results.json'), JSON.stringify({ at: new Date().toISOString(), checks, errors, scope: '真实 CardGraph 组件 + 隔离合成 IPC；失败中止' }, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
