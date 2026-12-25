// CR-195 软件实现隔离验证：esbuild 打包真实 Workbench + FileManager 组件与真实 CSS，
// 模拟 window.__ipc（合成项目夹具），在 Edge headless 中验证 AC-CR195-01～13 的界面/交互与
// UI-SCROLL-001（真实滚轮、700ms）；只验证前端组件，不代表真实 Tauri/WebView2、真实磁盘或用户验收。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr195-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr195-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));

const harness = `
import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Workbench, emptyAuxState } from '@/modules/workbench/Workbench.tsx';
import { AppProvider } from '@/store/app.tsx';
import { ToastProvider } from '@/components/ui.tsx';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
import { Icon } from '@/components/icons.tsx';
import { requestPanel } from '@/modules/chat/panelRequest.ts';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr044.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/chat/chat.css';
import '@/modules/workbench/project-chat-host.css';
installScrollbarReveal();

const now = 1798093860000;
const mk = (id, title, minsAgo, unread, msgs) => ({ id, projectId: 'p1', serverId: null, title, cliId: 'codex', providerId: null, modelId: null, effort: null, draft: '', unread, createdAt: now - minsAgo * 60000, updatedAt: now - minsAgo * 60000 + 90000, messageCount: msgs, runner: 'cli' });
const controller = {
  sessions: [
    mk('s1', '让 STORY-0102 容量校验通过 AC-02 / AC-03', 1, 'none', 18),
    mk('s2', '核验执行计划模型与失败重试', 12, 'unread', 12),
    mk('s3', '调整统一 AI 侧栏与输入菜单', 24, 'none', 9),
    mk('s4', '研究 Run 生命周期与交付闭环', 70, 'none', 7),
    mk('s5', '梳理项目初始化时的目录与权限边界', 160, 'unread', 6),
    mk('s6', '排查会话草稿在切换项目后丢失', 310, 'failed', 7),
    mk('s7', '给需求树补上折叠状态的键盘操作', 420, 'unread', 8),
    mk('s8', '核验知识库授权变更后的索引重建', 610, 'unread', 8),
    mk('s9', '重构文件树搜索的防抖与高亮', 880, 'unread', 6),
    mk('s10', '处理 CLI 退出码 137 的失败提示', 1180, 'failed', 5),
    mk('s11', '修正深色主题下步骤框对比度不足', 1420, 'unread', 6),
  ],
  currentId: 's1', runningIds: [], total: 60, hasMore: true, loading: 'idle', error: null, keyword: '',
  openSession() {}, newSession() {}, loadMore() {}, search() {}, showAll() {}, retry() {}, remove() {}, copyId() {}, fork() {}, pin() {}, rename() {},
};
const project = { id: 'p1', name: '预约服务', kind: 'code', rootUri: '/demo/booking-service', description: '', createdAt: now, updatedAt: now };

function Chrome() {
  return <>
    <header className="fx-topbar">
      <span className="fx-brand-mark"><img src="/brand/logo-sail.png" alt="" /></span>
      <span className="fx-brand"><strong>栖造</strong><small>NESTCRAFT</small></span>
      <span className="fx-sep" />
      <span className="fx-crumbs"><span>个人工作台</span><i>/</i><span>项目管理</span><i>/</i><b>预约服务</b></span>
      <span className="fx-grow" />
      <span className="fx-update">更新</span>
      <span className="fx-ic"><Icon name="moon" size={16} /></span><span className="fx-ic fx-bell"><Icon name="bell" size={16} /></span>
      <span className="fx-sep" />
      <span className="fx-ic fx-win"><Icon name="minimize" size={14} /></span><span className="fx-ic fx-win"><Icon name="maximize" size={13} /></span><span className="fx-ic fx-win"><Icon name="x" size={15} /></span>
    </header>
    <div className="fx-window-tabs"><span className="fx-wtab"><Icon name="home" size={15} />首页</span><span className="fx-wtab active"><Icon name="folder" size={15} />预约服务<i>×</i></span></div>
    <nav className="fx-project-tabs"><span className="fx-ptab active"><Icon name="monitor" size={15} />工作台</span><span className="fx-ptab">需求</span><span className="fx-ptab">设计</span><span className="fx-ptab">任务</span><span className="fx-ptab">编码</span><span className="fx-share"><Icon name="users" size={12} />项目级共享</span></nav>
  </>;
}
function ChatFixture() {
  return <div className="fx-chat" aria-hidden="true">
    <header className="fx-conv-head"><b>让 STORY-0102 容量校验通过 AC-02 / AC-03</b><div><span>预约服务 · 已完成</span><em>4 智能体</em><em>5 后台任务</em></div></header>
    <div className="fx-msgs">
      <div className="fx-time">14:31</div>
      <div className="fx-proc">› <b>执行过程</b> 已结束 · 4 步 · 18.2s</div>
      <p className="fx-ai">AC-02 已通过。AC-03 还需要事务回滚用例；我先查看项目里已有的测试与容量实现。</p>
      <div className="fx-tool"><span>✓</span> 读取文件 <code>src/booking/capacity.ts</code><em>已完成 · 12ms</em></div>
      <div className="fx-user">继续，把容量校验和回滚用例补齐，不要改动已有接口。<time>14:33</time></div>
      <div className="fx-proc">› <b>执行过程</b> 进行中 · 3 / 5 步</div>
      <div className="fx-running"><i />正在读取 <code>src/booking/capacity.test.ts</code>…</div>
    </div>
    <div className="fx-composer"><div className="fx-composer-box"><div className="fx-ph">描述你想构建的内容，引用文件或对话</div><div className="fx-tools"><span className="fx-circle">＋</span><span>CLI 进程</span><span>默认模式</span><span className="fx-model">MagpieGateway · DeepSeek V4.1 Flash</span><span className="fx-send">↑</span></div></div><div className="fx-stats"><span>4 轮 一步 · 148 tok/s</span><span>6.1M tok · 缓存命中 95%</span><span>6%</span></div></div>
  </div>;
}
function Harness() {
  const [aux, setAux] = useState(emptyAuxState());
  const [slot, setSlot] = useState(null);
  const ctrl = useMemo(() => controller, []);
  return <>
    <Chrome />
    <div className="fx-pw-pane">
      <Workbench project={project} active aux={aux} onAuxChange={setAux} onOpenInTab={(target) => { (window.__opened || (window.__opened = [])).push(target); }} controller={ctrl} chatSlotRef={setSlot} />
    </div>
    {slot && createPortal(<ChatFixture />, slot)}
  </>;
}
window.__requestPanel = requestPanel;
const rootEl = document.getElementById('root');
if (rootEl) createRoot(rootEl).render(<AppProvider><ToastProvider><Harness /></ToastProvider></AppProvider>);
window.addEventListener('error', (event) => { (window.__pageErrors || (window.__pageErrors = [])).push(String(event.error || event.message)); });
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const fixtureCss = `
/* 仅隔离验证夹具：外围顶栏/页签/会话区静态外观，不属于被测 Workbench/FileManager 组件。 */
#root { height: 100vh; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
.fx-topbar { flex: 0 0 56px; height: 56px; display: flex; align-items: center; gap: 13px; padding: 0 14px 0 20px; background: var(--surface); border-bottom: 1px solid var(--line); min-width: 0; }
.fx-brand-mark { width: 34px; height: 34px; padding: 4px; display: grid; place-items: center; border-radius: 9px; background: #effaf6; border: 1px solid #d8ece4; flex: none; }
.fx-brand-mark img { width: 100%; height: 100%; object-fit: contain; display: block; }
.fx-brand { display: flex; flex-direction: column; line-height: 1.15; flex: none; }
.fx-brand strong { font-size: 14.5px; font-weight: 650; }
.fx-brand small { font-size: 8px; font-weight: 600; letter-spacing: .13em; color: var(--muted); }
.fx-sep { width: 1px; height: 18px; background: var(--line-strong); flex: none; }
.fx-crumbs { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); white-space: nowrap; min-width: 0; }
.fx-crumbs i { font-style: normal; color: var(--muted-2); }
.fx-crumbs b { color: var(--ink); font-weight: 600; }
.fx-grow { flex: 1; }
.fx-update { height: 26px; padding: 0 12px; display: inline-flex; align-items: center; border-radius: 6px; border: 1px solid #a9e2c2; background: #effaf3; color: #137a45; font-size: 11.5px; font-weight: 600; flex: none; }
html[data-theme='dark'] .fx-update { border-color: #2d5a41; background: #15291f; color: #6fd39a; }
.fx-ic { width: 30px; height: 30px; display: inline-grid; place-items: center; color: var(--ink-2); font-size: 14px; flex: none; }
.fx-bell { color: var(--muted); }
.fx-win { color: var(--muted); }
.fx-window-tabs { flex: 0 0 44px; height: 44px; display: flex; align-items: flex-end; gap: 4px; padding: 0 14px; background: var(--surface-2); border-bottom: 1px solid var(--line); }
.fx-wtab svg, .fx-ptab svg, .fx-share svg { flex: none; }
.fx-wtab.active .ui-icon { color: var(--primary); }
.fx-wtab i { font-style: normal; color: var(--muted-2); margin-left: 2px; font-size: 11px; }
.fx-wtab { height: 36px; display: inline-flex; align-items: center; gap: 6px; padding: 0 13px 0 10px; border: 1px solid transparent; border-bottom: 0; border-radius: 8px 8px 0 0; color: var(--muted); font-size: 12.5px; white-space: nowrap; }
.fx-wtab.active { height: 37px; margin-bottom: -1px; background: var(--surface); border-color: var(--line); color: var(--ink); font-weight: 600; }
.fx-project-tabs { flex: 0 0 44px; height: 44px; display: flex; align-items: stretch; gap: 4px; padding: 0 16px; background: var(--surface); border-bottom: 1px solid var(--line); }
.fx-ptab { display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; color: var(--ink-2); font-size: 13px; position: relative; white-space: nowrap; }
.fx-ptab.active { color: var(--ink); font-weight: 650; }
.fx-ptab.active::after { content: ""; position: absolute; left: 10px; right: 10px; bottom: 0; height: 2px; border-radius: 2px; background: var(--primary); }
.fx-share { margin-left: auto; align-self: center; height: 24px; padding: 0 9px; display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: 11px; }
.fx-pw-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.fx-pw-pane > .wb-shell { flex: 1 1 auto; height: 100%; }
.fx-chat { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; background: var(--surface); }
.fx-conv-head { flex: none; padding: 11px 44px 4px 18px; }
.fx-conv-head b { display: block; font-size: 13px; font-weight: 650; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-conv-head div { display: flex; align-items: center; gap: 6px; margin-top: 3px; font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; }
.fx-conv-head em { font-style: normal; height: 21px; padding: 0 8px; display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 999px; color: var(--ink-2); font-size: 10px; }
.fx-msgs { flex: 1 1 auto; min-height: 0; padding: 4px 20px 6px; overflow: hidden; max-width: 640px; }
.fx-time { color: var(--muted-2); font-size: 10px; margin: 8px 0 5px 9px; }
.fx-proc { display: flex; align-items: center; gap: 5px; margin: 6px 0 7px 5px; font-size: 11px; color: var(--muted); }
.fx-proc b { font-weight: 500; color: var(--ink-2); }
.fx-ai { margin: 0 0 7px 9px; font-size: 12.5px; line-height: 1.76; color: var(--ink); }
.fx-tool { display: flex; align-items: center; gap: 7px; margin: 8px 0 4px; padding: 7px 10px; border: 1px solid var(--line-soft); border-radius: 8px; background: var(--surface-2); font-size: 11px; color: var(--ink-2); white-space: nowrap; overflow: hidden; }
.fx-tool span { color: var(--success); }
.fx-tool code, .fx-running code { font-family: var(--mono); font-size: 10.5px; }
.fx-tool em { margin-left: auto; font-style: normal; color: var(--muted); font-size: 10px; flex: none; }
.fx-user { width: fit-content; max-width: min(88%, 460px); margin: 13px 0 8px auto; padding: 8px 12px 7px; border-radius: 12px 12px 4px 12px; background: var(--surface-3); font-size: 12.5px; line-height: 1.68; color: var(--ink); }
.fx-user time { display: block; text-align: right; margin-top: 2px; font-size: 9.5px; color: var(--muted); }
.fx-running { display: flex; align-items: center; gap: 6px; padding-left: 8px; margin-top: 7px; font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; }
.fx-running i { width: 12px; height: 12px; flex: none; border-radius: 50%; border: 1.5px solid var(--line-strong); border-top-color: var(--primary); animation: fx-spin 1s linear infinite; }
@keyframes fx-spin { to { transform: rotate(360deg); } }
.fx-composer { flex: none; padding: 4px 18px 7px; }
.fx-composer-box { max-width: 640px; margin: 0 auto; padding: 10px 9px 8px 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); box-shadow: 0 2px 10px rgba(17, 24, 39, .05); }
.fx-ph { min-height: 20px; font-size: 12px; color: var(--muted-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-tools { display: flex; align-items: center; gap: 8px; margin-top: 9px; font-size: 10.5px; color: var(--ink-2); white-space: nowrap; overflow: hidden; }
.fx-circle { width: 26px; height: 26px; display: inline-grid; place-items: center; border: 1px solid var(--line); border-radius: 50%; color: var(--muted); flex: none; }
.fx-model { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--muted); font-size: 10px; }
.fx-send { width: 28px; height: 28px; display: inline-grid; place-items: center; border-radius: 50%; background: var(--primary); color: #fff; flex: none; }
.fx-stats { max-width: 640px; margin: 5px auto 0; display: flex; align-items: center; justify-content: center; gap: 15px; font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; }
@media (max-width: 720px) {
  .fx-crumbs, .fx-topbar > .fx-sep, .fx-update, .fx-bell { display: none; }
  .fx-brand small { display: none; }
  .fx-project-tabs { padding: 0 8px; }
  .fx-win { display: none; }
  .fx-msgs, .fx-composer { padding-left: 10px; padding-right: 10px; }
}
`;
fs.writeFileSync(path.join(outDir, 'fixture.css'), fixtureCss, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen() { return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion() { return '0.0.16'; }`,
};
const plugin = {
  name: 'cr195-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr195-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr195-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
  },
};
await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')], bundle: true, outdir: outDir, format: 'esm', jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' }, assetNames: '[name]', plugins: [plugin],
  define: { 'process.env.NODE_ENV': '"development"' }, alias: { '@': path.resolve('src') },
});
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-195 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
for (const dir of ['ui', 'brand']) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync('public/ui/icon-sprite.svg')) fs.copyFileSync('public/ui/icon-sprite.svg', path.join(outDir, 'ui/icon-sprite.svg'));
if (fs.existsSync('docs/UI/brand-assets-v2/logo-sail.png')) fs.copyFileSync('docs/UI/brand-assets-v2/logo-sail.png', path.join(outDir, 'brand/logo-sail.png'));

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (p === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  try {
    const d = fs.readFileSync(path.join(outDir, p === '/' ? 'index.html' : p.replace(/^\//, '')));
    const e = path.extname(p);
    res.setHeader('content-type', e === '.js' ? 'text/javascript' : e === '.css' ? 'text/css' : e === '.svg' ? 'image/svg+xml' : e === '.png' ? 'image/png' : 'text/html');
    res.end(d);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const checks = [];
const check = (name, ok, detail = '') => { if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : '')); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);

/* ---------------- 合成项目夹具 + __ipc mock（仅验证前端组件，不代表真实磁盘/权限） ---------------- */
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.__copied = text; } }, configurable: true }); } catch { /* ignore */ }
  const wb = {
    readDelay: 170, listDelay: 25, holdPages: false, failApiOnce: false, failRootOnce: false, truncateComponents: false, failWaitlistOnce: true,
    calls: [],
  };
  window.__wb = wb;
  const L = (...lines) => lines.join('\n');
  const CAP = L(
    'import { SLOT_CAPACITY, type SlotId } from "./slot";', '',
    '/** 预订时段剩余容量：扣减失败时不产生部分写入。 */', 'export interface CapacityResult {', '  slotId: SlotId;', '  remaining: number;', '  accepted: boolean;', '}', '',
    'export function reserveSeat(slot: SlotId, held: number): CapacityResult {', '  const total = SLOT_CAPACITY[slot] ?? 0;', '  const remaining = Math.max(0, total - held);', '  if (remaining === 0) {', '    return { slotId: slot, remaining, accepted: false };', '  }', '  return { slotId: slot, remaining: remaining - 1, accepted: true };', '}', '',
    'export function releaseSeat(slot: SlotId, held: number): CapacityResult {', '  const total = SLOT_CAPACITY[slot] ?? 0;', '  const remaining = Math.max(0, total - held);', '  return { slotId: slot, remaining, accepted: held > 0 };', '}', '',
    'export function describeCapacity(result: CapacityResult): string {', '  if (result.accepted) return "已确认，剩余 " + result.remaining + " 位";', '  return "当前时段已满，已加入候补";', '}'
  );
  const README = L('# 预约服务（Booking）', '', '社区活动预约的演示仓库：按时段计算容量，满员后进入候补队列。', '', '## 本地运行', '', '```bash', 'npm install', 'npm run dev', '```', '', '## 目录结构', '', '- `src/booking` — 容量计算与预约主流程', '- `src/web` — 页面、时段选择与座位图', '- `docs` — 需求与架构说明', '', '> 修改容量规则前，请先运行 `npm test`，确认已有用例通过。');
  const SPEC = L('# 预约服务需求规格', '', '## 目标', '', '社区活动开放线上预约，按时段控制容量，满员后进入候补队列。', '', '## 核心规则', '', '- 每个时段有独立容量上限，容量为 0 时拒绝新的预订。', '- 预订失败时不产生部分写入，也不扣减其他预订。', '- 取消预订后释放对应名额。', '- 满员时允许登记候补，并在有空位时按顺序通知。', '', '## 验收范围', '', '- AC-01 时段列表正确展示剩余名额。', '- AC-02 容量校验在并发请求下保持一致。', '- AC-03 事务失败时完整回滚。');
  const RES = L(
    'import { reserveSeat, releaseSeat, describeCapacity, type CapacityResult } from "./capacity";', 'import { type SlotId } from "./slot";', 'import { addToWaitlist, removeFromWaitlist } from "./waitlist";', '',
    'export interface ReservationDraft {', '  slotId: SlotId;', '  partySize: number;', '  contact: string;', '  note?: string;', '}', '', 'export interface ReservationRecord {', '  id: string;', '  slotId: SlotId;', '  partySize: number;', '  status: "held" | "confirmed" | "waitlisted" | "cancelled";', '  createdAt: string;', '}', '',
    'export type ReservationErrorCode = "SLOT_FULL" | "INVALID_SIZE" | "DUPLICATE_REQUEST";', '', 'export class ReservationError extends Error {', '  readonly code: ReservationErrorCode;', '  constructor(code: ReservationErrorCode, message: string) {', '    super(message);', '    this.code = code;', '  }', '}', '',
    'const MAX_PARTY_SIZE = 8;', 'const held = new Map<string, number>();', '', 'function validate(draft: ReservationDraft): void {', '  if (!Number.isInteger(draft.partySize) || draft.partySize < 1) {', '    throw new ReservationError("INVALID_SIZE", "人数必须为 1–8 的整数");', '  }', '  if (draft.partySize > MAX_PARTY_SIZE) {', '    throw new ReservationError("INVALID_SIZE", "单次预订最多 8 位");', '  }', '}', '',
    'export function createReservation(draft: ReservationDraft): ReservationRecord {', '  validate(draft);', '  const current = held.get(draft.slotId) ?? 0;', '  let last: CapacityResult | null = null;', '  for (let i = 0; i < draft.partySize; i += 1) {', '    const result = reserveSeat(draft.slotId, current + i);', '    last = result;', '    if (!result.accepted) break;', '  }', '  if (last && !last.accepted) {', '    for (let i = 0; i < draft.partySize; i += 1) releaseSeat(draft.slotId, current);', '    addToWaitlist(draft.slotId, draft.partySize);', '    return { id: crypto.randomUUID(), slotId: draft.slotId, partySize: draft.partySize, status: "waitlisted", createdAt: new Date().toISOString() };', '  }', '  held.set(draft.slotId, current + draft.partySize);', '  return { id: crypto.randomUUID(), slotId: draft.slotId, partySize: draft.partySize, status: "held", createdAt: new Date().toISOString() };', '}', '',
    'export function cancelReservation(record: ReservationRecord): void {', '  if (record.status === "waitlisted") {', '    removeFromWaitlist(record.id);', '    return;', '  }', '  if (record.status !== "held" && record.status !== "confirmed") return;', '  const current = held.get(record.slotId) ?? 0;', '  held.set(record.slotId, Math.max(0, current - record.partySize));', '  releaseSeat(record.slotId, current);', '}'
  );
  const textFile = (name, text) => ({ name, kind: 'text', text });
  const generic = (name) => textFile(name, '// ' + name + '（合成验证夹具）\n' + L('export interface Options {', '  retries?: number;', '  timeoutMs?: number;', '}', '', 'export async function run(options: Options = {}): Promise<void> {', '  const { retries = 2, timeoutMs = 8000 } = options;', '  await Promise.resolve({ timeoutMs, retries });', '}'));
  const files = new Map();
  const dirs = new Set(['', 'docs', 'docs/images', 'public', 'scripts', 'src', 'src/api', 'src/booking', 'src/web', 'src/web/components', 'src/web/pages', 'tests', 'data']);
  const put = (p, rec) => files.set(p, rec);
  put('README.md', textFile('README.md', README)); put('package.json', textFile('package.json', '{\n  "name": "booking-service",\n  "version": "0.2.0"\n}\n')); put('tsconfig.json', textFile('tsconfig.json', '{ "compilerOptions": { "strict": true } }')); put('vite.config.ts', textFile('vite.config.ts', 'export default { server: { port: 5173 } };')); put('.gitignore', textFile('.gitignore', 'node_modules\ndist\ncoverage\n.env.local'));
  put('docs/需求规格.md', textFile('需求规格.md', SPEC)); put('docs/架构说明.md', textFile('架构说明.md', '# 架构说明\n\n预约服务保持单向依赖。\n\n- `src/booking`：纯函数容量计算与预订编排。\n- `src/api`：请求封装与数据映射。\n- `src/web`：页面与交互组件。'));
  put('docs/验收清单.pdf', { name: '验收清单.pdf', kind: 'unsupported', bytes: 253952 }); put('docs/.gitkeep', { name: '.gitkeep', kind: 'empty', bytes: 0 });
  put('public/seat-map.png', { name: 'seat-map.png', kind: 'image', mime: 'image/png', bytes: 86016, url: seatMap() }); put('public/broken.png', { name: 'broken.png', kind: 'image', mime: 'image/png', bytes: 512, url: 'data:image/png;base64,AAAA' });
  put('scripts/seed.ts', generic('seed.ts')); put('src/main.ts', generic('main.ts')); put('src/api/client.ts', generic('client.ts')); put('src/api/reservations.ts', generic('reservations.ts')); put('src/booking/capacity.ts', textFile('capacity.ts', CAP)); put('src/booking/capacity.test.ts', textFile('capacity.test.ts', 'import { describe, expect, it } from "vitest";\nimport { reserveSeat } from "./capacity";\n\ndescribe("容量校验", () => {\n  it("剩余为 0 时不接受预订", () => {\n    expect(reserveSeat("morning", 24).accepted).toBe(false);\n  });\n});')); put('src/booking/reservation.ts', textFile('reservation.ts', RES)); put('src/booking/slot.ts', textFile('slot.ts', 'export type SlotId = "morning" | "afternoon" | "evening";\n\nexport const SLOT_CAPACITY: Record<SlotId, number> = {\n  morning: 24,\n  afternoon: 32,\n  evening: 18,\n};')); put('src/booking/waitlist.ts', textFile('waitlist.ts', '// 候补队列（合成验证夹具）\nconst queues = new Map<string, number>();\n\nexport function addToWaitlist(slotId: string, partySize: number): number {\n  const next = (queues.get(slotId) ?? 0) + partySize;\n  queues.set(slotId, next);\n  return next;\n}\n\nexport function removeFromWaitlist(id: string): void {\n  queues.delete(id);\n}'));
  for (const n of ['BookingForm.tsx', 'CalendarGrid.tsx', 'SeatMap.tsx', 'StatusBadge.tsx', 'TimeSlotPicker.tsx']) put('src/web/components/' + n, textFile(n, 'import { useState } from "react";\n\nexport function ' + n.replace('.tsx', '') + '() {\n  const [open, setOpen] = useState(false);\n  return <section>{open ? "展开" : "收起"}</section>;\n}'));
  for (const n of ['BookingPage.tsx', 'ReportsPage.tsx', 'SchedulePage.tsx']) put('src/web/pages/' + n, textFile(n, 'export function ' + n.replace('.tsx', '') + '() {\n  return <main>预约服务页面（合成夹具）</main>;\n}'));
  put('src/web/App.tsx', generic('App.tsx')); put('src/web/styles.css', textFile('styles.css', '.booking-page { display: grid; gap: 16px; padding: 24px; }')); put('src/vite-env.d.ts', textFile('vite-env.d.ts', '/// <reference types="vite/client" />')); put('tests/booking.e2e.ts', generic('booking.e2e.ts')); put('tests/capacity.test.ts', generic('capacity.test.ts'));
  put('data/seat-export.csv', { name: 'seat-export.csv', kind: 'tooLarge', bytes: 13002342, limit: 2097152 });
  const names = p => p.split('/').pop();
  function seatMap() {
    const zones = [[104, '#e9a13b', '#fff5e4', 'A 区 · 靠舞台'], [408, '#2b6cf6', '#eef3ff', 'B 区 · 中央'], [712, '#0f9f8f', '#e8f8f3', 'C 区 · 后排']];
    let s = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="640" viewBox="0 0 1200 640"><rect width="1200" height="640" rx="22" fill="#f8fafc"/><rect x="368" y="42" width="464" height="58" rx="18" fill="#dfeaff" stroke="#a9c2f7" stroke-width="2"/><text x="600" y="78" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="22" font-weight="600" fill="#2b5bd7">舞台 · 社区活动厅</text>';
    zones.forEach(([z, color, tint, label], zi) => {
      s += '<rect x="' + z + '" y="128" width="316" height="372" rx="24" fill="' + tint + '" stroke="' + color + '" stroke-opacity=".28" stroke-width="2"/><text x="' + (z + 20) + '" y="164" font-family="Microsoft YaHei, sans-serif" font-size="16" font-weight="600" fill="' + color + '">' + label + '</text>';
      for (let r = 0; r < 6; r++) for (let c = 0; c < 8; c++) {
        const booked = ((r * 8 + c + zi * 3) % 5 === 0) || (r === 2 && c === 4 && zi === 1) || (r === 4 && c === 2 && zi === 0);
        s += '<circle cx="' + (z + 36 + c * 34.5) + '" cy="' + (208 + r * 44) + '" r="10.5" ' + (booked ? 'fill="' + color + '" opacity=".86"' : 'fill="#ffffff" stroke="' + color + '" stroke-width="2" stroke-opacity=".55"') + '/>';
      }
    });
    s += '<circle cx="120" cy="566" r="10" fill="#2b6cf6" opacity=".86"/><text x="140" y="572" font-family="Microsoft YaHei, sans-serif" font-size="17" fill="#4e5969">已预订</text><circle cx="242" cy="566" r="10" fill="#ffffff" stroke="#2b6cf6" stroke-width="2" stroke-opacity=".55"/><text x="262" y="572" font-family="Microsoft YaHei, sans-serif" font-size="17" fill="#4e5969">可选</text><text x="1080" y="572" text-anchor="end" font-family="Microsoft YaHei, sans-serif" font-size="15" fill="#86909c">合成演示座位图 · 1200 × 640</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
  }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  function listing(rel) {
    const prefix = rel ? rel + '/' : '';
    const entries = [];
    for (const d of dirs) {
      if (d === rel || d === '' || !d.startsWith(prefix)) continue;
      const rest = d.slice(prefix.length);
      if (!rest || rest.includes('/')) continue;
      entries.push({ name: rest, path: d, isDir: true, size: null });
    }
    for (const [p, rec] of files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (!rest || rest.includes('/')) continue;
      entries.push({ name: names(p), path: p, isDir: false, size: rec.bytes ?? rec.text.length });
    }
    entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    let truncated = false;
    if (rel === 'src/web/components' && wb.truncateComponents) { entries.splice(3); truncated = true; }
    return { entries, truncated };
  }
  window.__ipc = async (cmd, args) => {
    wb.calls.push(cmd);
    if (cmd === 'browser_command') return { tabs: [] };
    if (cmd === 'fs_read_file') { const rec = files.get(args && args.path); if (rec && rec.kind === 'text') return rec.text; throw '文件不存在或已被移动（ENOENT）'; }
    if (cmd === 'workbench_list_files') {
      const rel = (args && args.relPath) || '';
      wb.calls.push('list:' + rel);
      if (rel === '' && wb.failRootOnce) { wb.failRootOnce = false; await sleep(wb.listDelay); throw '目录不存在或已被移动（ENOENT）'; }
      if (rel === 'src/api' && wb.failApiOnce) { wb.failApiOnce = false; await sleep(wb.listDelay); throw '目录不存在或已被移动（ENOENT）'; }
      if (rel === 'src/web/pages' && wb.holdPages) { return await new Promise(resolve => { window.__releasePages = () => resolve(listing(rel)); }); }
      await sleep(wb.listDelay);
      return listing(rel);
    }
    if (cmd === 'workbench_read_file') {
      const p = args && args.path;
      wb.calls.push('read:' + p);
      if (p === 'src/booking/waitlist.ts' && wb.failWaitlistOnce) { wb.failWaitlistOnce = false; await sleep(240); throw '文件不存在或已被移动（ENOENT）'; }
      const rec = files.get(p);
      if (!rec) { await sleep(40); throw '文件不存在或已被移动（ENOENT）'; }
      await sleep(wb.readDelay);
      if (rec.kind === 'text') return { kind: 'text', text: rec.text, bytes: new TextEncoder().encode(rec.text).length };
      if (rec.kind === 'image') return { kind: 'image', dataUrl: rec.url, mime: rec.mime, bytes: rec.bytes };
      if (rec.kind === 'unsupported') return { kind: 'unsupported', bytes: rec.bytes };
      if (rec.kind === 'tooLarge') return { kind: 'tooLarge', bytes: rec.bytes, limit: rec.limit };
      return { kind: 'empty', bytes: 0 };
    }
    return null;
  };
  window.__pageErrors = [];
});

const designHashes = {};
for (const [name, rel] of [['index.html', 'docs/UI/sidebar-files-cr195/index.html'], ['cr195.css', 'docs/UI/sidebar-files-cr195/cr195.css'], ['cr195.js', 'docs/UI/sidebar-files-cr195/cr195.js']]) designHashes[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex').toUpperCase();

const fresh = async (width = 1440, height = 900, theme = 'light') => {
  await page.setViewportSize({ width, height });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('.wb-shell');
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await sleep(120);
};
const shot = async (name, selector = null) => { await sleep(120); if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) }); else await page.screenshot({ path: path.join(shotDir, name) }); };
const rect = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }; }, sel);
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (sel) => (await page.locator(sel).innerText()).trim();
const openSidebar = async () => { await page.locator('.wb-open-tools').click(); await page.waitForSelector('.wb-tool-home'); await sleep(80); };
const enterFiles = async () => { await page.locator('.wb-tool-card[aria-label="打开文件管理"]').click(); await page.waitForSelector('.wb-fm'); await page.waitForFunction(() => document.querySelectorAll('.wb-fm-tree-list .wb-fm-row').length >= 12); await sleep(80); };
const expandDir = async (path) => { await page.locator(`.wb-fm-row[data-path="${path}"]`).click(); await sleep(90); };
const clickFile = async (path) => { await page.locator(`.wb-fm-row[data-path="${path}"]`).click(); await sleep(40); };
const waitPreviewReady = async (kind) => { await page.waitForFunction((k) => { const body = document.querySelector('.wb-fm-preview-body'); if (!body) return false; if (k === 'any') return !body.querySelector('.wb-fm-skeleton'); return !!body.querySelector(k); }, kind); await sleep(60); };

try {
  /* ======================= A. 1440×900 浅色主流程 ======================= */
  await fresh(1440, 900, 'light');
  check('初始工作台：侧栏关闭、无横向溢出', await page.locator('.wb-aux').count() === 0 && await docX() === 0);
  await openSidebar();
  const homeGeo = await page.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) }; };
    return { aux: r('.wb-aux'), hist: r('.wb-hist'), conv: r('.wb-conv'), cards: [...document.querySelectorAll('.wb-tool-card')].map(el => ({ title: el.querySelector('.wb-tool-card-title').textContent, h: Math.round(el.getBoundingClientRect().height) })), head: document.querySelector('.wb-tool-home-head').innerText, hero: document.querySelector('.wb-tool-hero').innerText, note: document.querySelector('.wb-tool-note').innerText };
  });
  check('AC-01 工具卡片页：360px 侧栏、两张 72px 等高卡片（文件管理/浏览器）、只读声明', homeGeo.aux.w === 360 && homeGeo.aux.h === 756 && homeGeo.cards.length === 2 && homeGeo.cards[0].title === '文件管理' && homeGeo.cards[1].title === '浏览器' && homeGeo.cards[0].h === 72 && homeGeo.cards[0].h === homeGeo.cards[1].h && homeGeo.note.includes('只读访问，不会修改项目文件') && homeGeo.head.includes('工具') && homeGeo.head.includes('只读'));
  check('工具卡片页：三栏 288 + 792 + 360', homeGeo.hist.w === 288 && homeGeo.conv.w === 792);
  await shot('01-home-light.png');

  await enterFiles();
  const filesGeo = await page.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
    return { aux: r('.wb-aux'), tree: r('.wb-fm-tree-pane'), split: r('.wb-fm-split'), preview: r('.wb-fm-preview'), rows: document.querySelectorAll('.wb-fm-row').length, headTitle: document.querySelector('.wb-fm-head-title').textContent, rootName: document.querySelector('.wb-fm-root').textContent.trim() };
  });
  check('AC-02 进入文件管理：720px、248+1+470 两栏、根目录 12 行、头部齐全', filesGeo.aux.w === 720 && filesGeo.tree.w === 248 && filesGeo.split.w === 1 && filesGeo.preview.w === 470 && filesGeo.rows === 12 && filesGeo.headTitle === '文件管理' && filesGeo.rootName.includes('预约服务'));
  check('AC-02 未选文件：空态文案与只读预览，无预览头/底栏', (await textOf('.wb-fm-preview-empty')).includes('选择文件查看内容') && (await textOf('.wb-fm-preview-empty')).includes('不会修改原件') && await page.locator('.wb-fm-preview-head').count() === 0 && await page.locator('.wb-fm-preview-foot').count() === 0);
  await shot('02-files-empty-light.png');

  /* 目录树：展开折叠、读取中、空文件夹、目录错误重试、截断 */
  await expandDir('docs'); await expandDir('docs/images');
  check('AC-03 目录展开：docs/images 为空显示「空文件夹」', (await textOf('.wb-fm-tree-pane')).includes('空文件夹') && await page.locator('.wb-fm-row[data-path="docs/images"]').getAttribute('aria-expanded') === 'true');
  await expandDir('docs');
  check('AC-03 目录折叠：docs 收起隐藏子项', await page.locator('.wb-fm-row[data-path="docs/需求规格.md"]').count() === 0);
  await page.evaluate(() => { window.__wb.holdPages = true; window.__wb.failApiOnce = true; });
  await expandDir('src');
  await expandDir('src/web');
  await page.waitForSelector('.wb-fm-row[data-path="src/web/pages"]');
  await page.locator('.wb-fm-row[data-path="src/web/pages"]').click();
  await sleep(110);
  check('AC-03 目录加载中：行内旋转指示 +「正在读取目录…」', await page.locator('.wb-fm-row[data-path="src/web/pages"] .wb-fm-row-spin').count() === 1 && (await textOf('.wb-fm-tree-pane')).includes('正在读取目录…'));
  await page.evaluate(() => { window.__wb.holdPages = false; window.__releasePages && window.__releasePages(); });
  await page.waitForSelector('.wb-fm-row[data-path="src/web/pages/BookingPage.tsx"]');
  await expandDir('src/api');
  await sleep(120);
  check('AC-03 目录读取失败：就地错误与重试链接', await page.locator('.wb-fm-note.error').count() === 1 && (await textOf('.wb-fm-note.error')).includes('ENOENT') && await page.locator('.wb-fm-note.error .wb-fm-link').count() === 1);
  await page.locator('.wb-fm-note.error .wb-fm-link').click();
  await page.waitForSelector('.wb-fm-row[data-path="src/api/client.ts"]');
  check('AC-03 目录重试成功：错误消失并加载子项', await page.locator('.wb-fm-note.error').count() === 0);

  await expandDir('src/booking');
  check('AC-03 展开 src 与 src/booking：显示 5 个预订文件', await page.locator('.wb-fm-row[data-path="src/booking/capacity.ts"]').count() === 1 && await page.locator('.wb-fm-row[data-path="src/booking/reservation.ts"]').count() === 1);
  await clickFile('src/booking/capacity.ts');
  check('AC-05 点击文件：立即显示读取骨架与文件名', await page.locator('.wb-fm-skeleton[role="status"]').count() === 1 && (await textOf('.wb-fm-pv-name')) === 'capacity.ts');
  await waitPreviewReady('.wb-fm-code');
  const codeState = await page.evaluate(() => ({
    lines: document.querySelectorAll('.wb-fm-code-line').length, firstLn: document.querySelector('.wb-fm-ln').textContent,
    path: document.querySelector('.wb-fm-pv-path').textContent, tag: document.querySelector('.wb-fm-pv-tools .wb-fm-tag')?.textContent,
    meta: document.querySelector('.wb-fm-meta').textContent, btn: document.querySelector('.wb-fm-preview-foot .wb-fm-btn').textContent.trim(),
    current: document.querySelector('.wb-fm-row[aria-current="true"]')?.dataset.path, keywords: document.querySelectorAll('.wb-tok-keyword').length,
    editable: document.querySelectorAll('.wb-fm-preview textarea, .wb-fm-preview [contenteditable="true"]').length,
  }));
  check('AC-06 代码只读预览：28 行行号、关键字着色、路径/只读标签/元信息/回退、无编辑控件', codeState.lines === 28 && codeState.firstLn === '1' && codeState.keywords > 5 && codeState.path === '预约服务 / src / booking' && codeState.tag === '只读' && codeState.meta.includes('TypeScript · 28 行') && codeState.btn === '在编码中打开' && codeState.editable === 0);
  check('AC-03/05 当前文件行 aria-current=true 且高亮', codeState.current === 'src/booking/capacity.ts' && await page.locator('.wb-fm-row.selected[data-path="src/booking/capacity.ts"]').count() === 1);
  await shot('03-file-code-light.png');
  await shot('03b-sidebar-code-light.png', '.wb-aux');

  /* 复制路径 / 回退 / 刷新反馈 */
  await page.locator('.wb-fm-iconbtn[aria-label="复制文件路径"]').click();
  await sleep(80);
  check('复制路径：剪贴板写入相对路径并播报已复制', await page.evaluate(() => window.__copied === 'src/booking/capacity.ts') && (await textOf('.wb-fm-sr')) === '已复制路径');
  await page.locator('.wb-fm-preview-foot .wb-fm-btn').click();
  await sleep(80);
  check('「在编码中打开」真实回退：onOpenInTab 收到文件目标', await page.evaluate(() => Array.isArray(window.__opened) && window.__opened.some(t => t.kind === 'file' && t.path === 'src/booking/capacity.ts')));

  /* Markdown */
  await clickFile('README.md');
  await page.waitForSelector('.wb-fm-md h1');
  await sleep(80);
  const md = await page.evaluate(() => ({ h1: document.querySelector('.wb-fm-md h1')?.textContent, h2: [...document.querySelectorAll('.wb-fm-md h2')].map(n => n.textContent).join('|'), pre: document.querySelector('.wb-fm-md pre code')?.textContent || '', lis: document.querySelectorAll('.wb-fm-md li').length, quote: document.querySelector('.wb-fm-md blockquote')?.textContent || '', seg: [...document.querySelectorAll('.wb-fm-seg button')].map(b => ({ text: b.textContent, pressed: b.getAttribute('aria-pressed') })), meta: document.querySelector('.wb-fm-meta').textContent, name: document.querySelector('.wb-fm-pv-name').textContent }));
  check('AC-07 Markdown 渲染：标题/列表/代码块/引用 + 预览/源码控件 + 元信息', md.name === 'README.md' && md.h1 === '预约服务（Booking）' && md.h2 === '本地运行|目录结构' && md.pre.includes('npm install') && md.lis === 3 && md.quote.includes('npm test') && md.seg.length === 2 && md.seg[0].pressed === 'true' && md.meta.includes('Markdown · 18 行'));
  await shot('04-file-md-rendered-light.png');
  await page.locator('.wb-fm-seg button', { hasText: '源码' }).click();
  await page.waitForSelector('.wb-fm-md-source');
  check('AC-07 源码切换：显示原始标记，aria-pressed 更新', (await textOf('.wb-fm-md-source')).includes('# 预约服务（Booking）') && (await textOf('.wb-fm-md-source')).includes('```bash') && await page.locator('.wb-fm-md').count() === 0 && await page.locator('.wb-fm-seg button[aria-pressed="true"]').innerText() === '源码');
  await page.locator('.wb-fm-seg button', { hasText: '预览' }).click();
  await page.waitForSelector('.wb-fm-md');
  check('AC-07 切回预览：恢复渲染视图', await page.locator('.wb-fm-md-source').count() === 0 && await page.locator('.wb-fm-md h1').count() === 1);

  /* PDF 不支持 / 图片 / 坏图 / 过大 / 空文件 / 读取失败重试 */
  await expandDir('docs');
  await clickFile('docs/验收清单.pdf'); await waitPreviewReady('.wb-fm-state');
  check('AC-09 PDF 不支持：信息态文案 + 无只读标签 + 底栏回退', (await textOf('.wb-fm-state')).includes('暂不支持在侧栏预览此文件') && (await textOf('.wb-fm-state')).includes('PDF') && await page.locator('.wb-fm-pv-tools .wb-fm-tag').count() === 0 && (await textOf('.wb-fm-meta')).includes('PDF · 248 KB') && await page.locator('.wb-fm-code, .wb-fm-md, .wb-fm-img-view').count() === 0);
  await shot('06-file-pdf-light.png');

  await expandDir('public');
  await clickFile('public/seat-map.png');
  await page.waitForSelector('.wb-fm-img-canvas img');
  await page.waitForFunction(() => { const img = document.querySelector('.wb-fm-img-canvas img'); return img && img.complete && img.naturalWidth >= 1200; });
  await sleep(80);
  const imgState = await page.evaluate(() => ({ nw: document.querySelector('.wb-fm-img-canvas img').naturalWidth, nh: document.querySelector('.wb-fm-img-canvas img').naturalHeight, alt: document.querySelector('.wb-fm-img-canvas img').alt, meta: document.querySelector('.wb-fm-meta').textContent }));
  check('AC-08 图片预览：等比显示合成图 1200×640、图注与尺寸元信息', imgState.nw === 1200 && imgState.nh === 640 && imgState.alt.includes('图片预览') && imgState.meta.includes('1200 × 640') && imgState.meta.includes('84 KB') && await page.locator('.wb-fm-img-caption').count() === 1);
  await shot('05-file-image-light.png');
  await clickFile('public/broken.png');
  await page.waitForSelector('.wb-fm-state.error');
  check('AC-08 图片无法解码：错误态 + 重试，不显示破图', (await textOf('.wb-fm-state.error')).includes('图片无法解码或文件已损坏') && await page.locator('.wb-fm-state.error .wb-fm-btn').count() === 1);

  await expandDir('data');
  await clickFile('data/seat-export.csv'); await waitPreviewReady('.wb-fm-state');
  check('AC-09 大文件：提示超过 2 MB 上限，不加载正文', (await textOf('.wb-fm-state')).includes('文件较大，未在侧栏预览') && (await textOf('.wb-fm-state')).includes('12.4 MB') && (await textOf('.wb-fm-state')).includes('2 MB') && (await textOf('.wb-fm-meta')) === 'CSV · 12.4 MB' && await page.locator('.wb-fm-code').count() === 0);
  await clickFile('docs/.gitkeep'); await waitPreviewReady('.wb-fm-state');
  check('AC-09 空文件：空文件说明与 0 字节元信息', (await textOf('.wb-fm-state')).includes('这是一个空文件') && (await textOf('.wb-fm-meta')) === '文本 · 0 字节');

  await clickFile('src/booking/waitlist.ts');
  await sleep(40);
  check('AC-05 读取中：骨架 role=status 标注文件名，底栏读取中…', await page.locator('.wb-fm-skeleton[role="status"]').count() === 1 && (await page.locator('.wb-fm-skeleton').getAttribute('aria-label')).includes('waitlist.ts') && (await textOf('.wb-fm-meta')) === '读取中…');
  await page.waitForSelector('.wb-fm-state.error[role="alert"]');
  check('AC-09 读取失败：告警态、ENOENT 原因与重试', (await textOf('.wb-fm-state.error')).includes('无法读取这个文件') && (await textOf('.wb-fm-state.error')).includes('ENOENT') && await page.locator('.wb-fm-state.error .wb-fm-btn').count() === 1 && await page.locator('.wb-fm-pv-tools .wb-fm-tag').count() === 0 && (await textOf('.wb-fm-meta')).includes('无法读取'));
  await shot('07-file-error-light.png');
  await page.locator('.wb-fm-state.error .wb-fm-btn').click();
  await sleep(35);
  check('重试立即进入读取骨架', await page.locator('.wb-fm-skeleton').count() === 1);
  await waitPreviewReady('.wb-fm-code');
  check('重试成功：错误消失并显示代码预览', await page.locator('.wb-fm-state.error').count() === 0 && (await textOf('.wb-fm-pv-name')) === 'waitlist.ts' && (await textOf('.wb-fm-meta')).includes('TypeScript'));

  /* 整树读取失败与重试 */
  await page.evaluate(() => { window.__wb.failRootOnce = true; });
  await page.locator('.wb-fm-iconbtn[aria-label="刷新目录"]').click();
  await page.waitForSelector('.wb-fm-tree-error[role="alert"]');
  check('AC-03 整树读取失败：告警与重试按钮，预览保持', (await textOf('.wb-fm-tree-error')).includes('无法读取项目目录') && (await textOf('.wb-fm-tree-error')).includes('ENOENT') && await page.locator('.wb-fm-tree-error .wb-fm-btn').count() === 1 && await page.locator('.wb-fm-pv-name').count() === 1);
  await page.locator('.wb-fm-tree-error .wb-fm-btn').click();
  await page.waitForSelector('.wb-fm-tree-list .wb-fm-row');
  await page.waitForFunction(() => document.querySelectorAll('.wb-fm-row').length >= 12);
  check('AC-03 整树重试成功：恢复目录树', await page.locator('.wb-fm-tree-error').count() === 0 && await page.locator('.wb-fm-row').count() >= 12);

  /* ======================= B. 筛选、键盘、分隔条、最大化、恢复、浏览器 ======================= */
  await fresh(); await openSidebar(); await enterFiles();
  await expandDir('src'); await expandDir('src/booking'); await expandDir('tests');
  await page.locator('.wb-fm-search input').fill('capacity'); await sleep(120);
  const names = await page.locator('.wb-fm-row .wb-fm-name').allInnerTexts();
  check('AC-04 筛选：仅保留匹配文件及祖先目录并高亮', names.includes('capacity.ts') && names.includes('capacity.test.ts') && !names.includes('package.json') && await page.locator('.wb-fm-mark').count() >= 1);
  await shot('13-search-filter-light.png');
  await page.locator('.wb-fm-search input').fill('zzz'); await sleep(120);
  check('AC-04 筛选无结果：空态提示', (await textOf('.wb-fm-search-empty')).includes('没有匹配「zzz」的文件') && await page.locator('.wb-fm-row').count() === 0);
  await page.locator('.wb-fm-search-clear').click(); await sleep(120);
  check('AC-04 清空筛选：恢复加载树（根 12 行 + 已展开子项）、输入与高亮清空', await page.locator('.wb-fm-row').count() > 12 && await page.locator('.wb-fm-row[data-path="package.json"]').count() === 1 && await page.locator('.wb-fm-row[data-path="src/booking/capacity.ts"]').count() === 1 && await page.locator('.wb-fm-mark').count() === 0 && (await page.locator('.wb-fm-search input').inputValue()) === '');

  await fresh(); await openSidebar(); await enterFiles();
  await page.locator('.wb-fm-row[data-path=""]').focus();
  await page.keyboard.press('ArrowDown'); await sleep(60);
  check('AC-12 键盘 ↓：根 → 首个目录 data（目录在前、名称排序）', await page.evaluate(() => document.activeElement?.dataset?.path) === 'data');
  await page.keyboard.press('ArrowRight'); await sleep(130);
  check('AC-12 键盘 →：展开 data 并保持焦点', await page.locator('.wb-fm-row[data-path="data"]').getAttribute('aria-expanded') === 'true' && await page.evaluate(() => document.activeElement?.dataset?.path) === 'data');
  await page.keyboard.press('ArrowDown'); await sleep(60);
  check('AC-12 键盘 ↓：进入子项 data/seat-export.csv', await page.evaluate(() => document.activeElement?.dataset?.path) === 'data/seat-export.csv');
  await page.keyboard.press('ArrowLeft'); await sleep(60);
  check('AC-12 键盘 ←：文件回到父目录 data', await page.evaluate(() => document.activeElement?.dataset?.path) === 'data');
  await page.locator('.wb-fm-row[data-path="docs"]').focus();
  await page.keyboard.press('ArrowRight'); await sleep(130);
  check('AC-12 键盘 →：展开 docs', await page.locator('.wb-fm-row[data-path="docs"]').getAttribute('aria-expanded') === 'true');
  await page.locator('.wb-fm-row[data-path="docs/需求规格.md"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.wb-fm-md h1');
  check('AC-12 键盘 Enter：打开需求规格.md 并渲染 Markdown', (await textOf('.wb-fm-pv-name')) === '需求规格.md' && (await textOf('.wb-fm-md h1')) === '预约服务需求规格' && await page.locator('.wb-fm-row[aria-current="true"][data-path="docs/需求规格.md"]').count() === 1);
  await page.locator('.wb-fm-row[data-path="docs/需求规格.md"]').focus();
  await page.keyboard.press('ArrowLeft'); await sleep(60);
  check('AC-12 键盘 ←：文件移至父目录 docs', await page.evaluate(() => document.activeElement?.dataset?.path) === 'docs');
  await page.keyboard.press('ArrowLeft'); await sleep(90);
  check('AC-12 键盘 ←：展开目录 docs 收起', await page.locator('.wb-fm-row[data-path="docs"]').getAttribute('aria-expanded') === 'false');

  await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts'); await waitPreviewReady('.wb-fm-code');
  const beforeTree = (await rect('.wb-fm-tree-pane')).w; const beforePv = (await rect('.wb-fm-preview')).w;
  const sp = await page.locator('.wb-fm-split').boundingBox();
  await page.mouse.move(sp.x + sp.width / 2, sp.y + 180); await page.mouse.down(); await page.mouse.move(sp.x + sp.width / 2 + 40, sp.y + 180, { steps: 4 }); await page.mouse.up();
  await sleep(120);
  const afterTree = (await rect('.wb-fm-tree-pane')).w; const afterPv = (await rect('.wb-fm-preview')).w;
  check('AC-10 拖动分隔条：树 248→288、预览互补、侧栏仍 720', beforeTree === 248 && Math.abs(afterTree - 288) <= 1 && Math.abs((afterTree + afterPv) - (beforeTree + beforePv)) <= 1 && (await rect('.wb-aux')).w === 720, JSON.stringify({ beforeTree, afterTree, beforePv, afterPv }));
  await page.locator('.wb-fm-split').focus(); await page.keyboard.press('ArrowLeft'); await sleep(80);
  check('AC-10 分隔条键盘 ←：宽度 288→276，aria-valuenow 同步', Math.abs((await rect('.wb-fm-tree-pane')).w - 276) <= 1 && Number(await page.locator('.wb-fm-split').getAttribute('aria-valuenow')) === Math.round((await rect('.wb-fm-tree-pane')).w));

  await fresh(); await openSidebar(); await enterFiles(); await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts'); await waitPreviewReady('.wb-fm-code');
  const handle = await page.locator('.pane-handle.right').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200); await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2 - 40, handle.y + 200, { steps: 5 }); await page.mouse.up(); await sleep(160);
  const resized = await page.evaluate(() => ({ aux: Math.round(document.querySelector('.wb-aux').getBoundingClientRect().width), conv: Math.round(document.querySelector('.wb-conv').getBoundingClientRect().width) }));
  check('AC-11 外侧拖动条：侧栏 720→760、会话仍 ≥360', Math.abs(resized.aux - 760) <= 2 && resized.conv === 1440 - 288 - resized.aux && resized.conv >= 360, JSON.stringify(resized));

  await fresh(); await openSidebar(); await enterFiles(); await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts'); await waitPreviewReady('.wb-fm-code');
  await page.locator('.wb-fm-iconbtn[aria-label="最大化文件管理"]').click(); await sleep(140);
  const maxDbg = await page.evaluate(() => ({ aux: Math.round(document.querySelector('.wb-aux').getBoundingClientRect().width), conv: Math.round(document.querySelector('.wb-conv').getBoundingClientRect().width), labels: [...document.querySelectorAll('.wb-fm-head .wb-fm-iconbtn')].map(b => b.getAttribute('aria-label')), auxStyle: document.querySelector('.wb-aux').getAttribute('style'), auxClass: document.querySelector('.wb-aux').className }));
  check('AC-11 最大化：侧栏 792px、会话保持 360px、按钮变还原', maxDbg.aux === 792 && maxDbg.conv === 360 && maxDbg.labels.includes('还原文件管理'), JSON.stringify(maxDbg));
  await page.locator('.wb-fm-iconbtn[aria-label="还原文件管理"]').click(); await sleep(140);
  check('AC-11 还原：侧栏回到 720px', (await rect('.wb-aux')).w === 720 && await page.locator('.wb-fm-iconbtn[aria-label="最大化文件管理"]').count() === 1);
  await page.locator('.wb-fm-back').click(); await sleep(120);
  check('AC-01 返回工具：显示卡片页、侧栏回到 360px', await page.locator('.wb-tool-home').count() === 1 && (await rect('.wb-aux')).w === 360);
  await page.locator('.wb-tool-card[aria-label="打开文件管理"]').click(); await sleep(140);
  check('AC-11 再次进入文件管理：保留当前文件 capacity.ts 与展开状态', await page.locator('.wb-fm').count() === 1 && (await textOf('.wb-fm-pv-name')) === 'capacity.ts' && await page.locator('.wb-fm-tree-list').count() === 1 && await page.locator('.wb-fm-row[data-path="src/booking/capacity.ts"]').count() === 1);
  await waitPreviewReady('.wb-fm-code');
  await page.locator('.wb-open-tools').click(); await sleep(120);
  check('AC-11 关闭侧栏：会话占满 1152px、开关 aria-expanded=false', await page.locator('.wb-aux').count() === 0 && (await rect('.wb-conv')).w === 1152 && await page.locator('.wb-open-tools').getAttribute('aria-expanded') === 'false');
  await page.locator('.wb-open-tools').click(); await sleep(140);
  check('AC-11 再打开侧栏：恢复上次文件管理视图与文件', await page.locator('.wb-fm').count() === 1 && (await textOf('.wb-fm-pv-name')) === 'capacity.ts' && (await rect('.wb-aux')).w === 720);

  await fresh(); await openSidebar();
  /* O-15 兼容：文件管理内收到 AI/会话链接请求 → 既有只读预览标签接管，不破坏文件管理内存状态 */
  await fresh(); await openSidebar(); await enterFiles(); await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts'); await waitPreviewReady('.wb-fm-code');
  const reqResult = await page.evaluate(() => window.__requestPanel('p1', { kind: 'file', key: 'README.md' }));
  await page.waitForSelector('.wb-aux-tab'); await page.waitForSelector('.wb-aux-code'); await sleep(120);
  check('O-15 兼容：AI/会话链接请求切回既有只读预览标签（文件管理状态保留）', reqResult.ok === true && (await textOf('.wb-aux-tab')).includes('README.md') && await page.locator('.wb-fm').count() === 0 && (await textOf('.wb-aux-code')).includes('预约服务（Booking）'));

  await fresh(); await openSidebar();
  await page.locator('.wb-tool-card[aria-label="打开浏览器"]').click(); await sleep(200);
  check('AC-01 浏览器卡片：进入现有浏览器视图并出现返回工具', await page.locator('.browser-pane').count() === 1 && await page.locator('.wb-browser-back').count() === 1);
  await page.locator('.wb-browser-back').click(); await sleep(120);
  check('AC-01 浏览器返回工具：回到卡片页', await page.locator('.wb-tool-home').count() === 1 && await page.locator('.wb-tool-card').count() === 2);

  await fresh(); await openSidebar(); await sleep(50);
  await page.locator('.wb-aux .wb-fm-iconbtn[aria-label="关闭辅助栏"]').click(); await sleep(100);
  check('AC-11 卡片页关闭再打开：提示无 overflow，再打开回卡片页', await page.locator('.wb-aux').count() === 0 && (await page.locator('.wb-open-tools').click(), await sleep(120), await page.locator('.wb-tool-home').count() === 1));

  /* ======================= C. 长文件 / 长目录 + UI-SCROLL-001（真实滚轮 700ms） ======================= */
  await fresh(); await openSidebar(); await enterFiles(); await expandDir('src'); await expandDir('src/booking');
  await clickFile('src/booking/reservation.ts'); await waitPreviewReady('.wb-fm-code');
  await shot('08-file-long-light.png');
  const bodyBox = await page.locator('.wb-fm-preview-body').boundingBox();
  const sbBefore = await page.evaluate(() => { const el = document.querySelector('.wb-fm-preview-body'); return { over: el.scrollHeight - el.clientHeight, cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop, w: Math.round(el.getBoundingClientRect().width) }; });
  check('UI-SCROLL-001：长文件预览真实溢出、静止滑块隐藏、无活动类', sbBefore.over > 200 && sbBefore.cls === false && /rgba\(0, 0, 0, 0\)|transparent/.test(sbBefore.color), JSON.stringify(sbBefore));
  await shot('10-scroll-preview-initial.png', '.wb-aux');
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + Math.min(220, bodyBox.height / 2));
  await page.mouse.wheel(0, 180); await sleep(90);
  const sbActive = await page.evaluate(() => { const el = document.querySelector('.wb-fm-preview-body'); return { cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop, treeActive: document.querySelector('.wb-fm-tree-scroll').classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; });
  check('UI-SCROLL-001：真实滚轮后仅预览容器显现滑块（非透明、位置变化），目录树不被唤醒', sbActive.cls === true && sbActive.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(sbActive.color) && sbActive.treeActive === false, JSON.stringify(sbActive));
  await shot('10-scroll-preview-active.png', '.wb-aux');
  await page.mouse.wheel(0, 120); await sleep(300);
  check('UI-SCROLL-001：连续滚动期间保持显示', await page.evaluate(() => document.querySelector('.wb-fm-preview-body').classList.contains('scrollbar-active')) === true);
  await sleep(780);
  const sbAfter = await page.evaluate(() => { const el = document.querySelector('.wb-fm-preview-body'); return { cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, w: Math.round(el.getBoundingClientRect().width) }; });
  check('UI-SCROLL-001：停止 700ms 后滑块隐藏，宽度不变（无布局跳动）', sbAfter.cls === false && /rgba\(0, 0, 0, 0\)|transparent/.test(sbAfter.color) && sbAfter.w === sbBefore.w);
  await shot('10-scroll-preview-stop700.png', '.wb-aux');

  await expandDir('src/web'); await expandDir('src/web/components'); await expandDir('src/web/pages'); await expandDir('tests'); await expandDir('src/api');
  await clickFile('src/booking/slot.ts'); await waitPreviewReady('.wb-fm-code');
  await sleep(920);
  const treeScroll = await page.evaluate(() => { const el = document.querySelector('.wb-fm-tree-scroll'); const pv = document.querySelector('.wb-fm-preview-body'); return { over: el.scrollHeight - el.clientHeight, cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, pvOver: pv.scrollHeight - pv.clientHeight, w: Math.round(el.getBoundingClientRect().width), rows: document.querySelectorAll('.wb-fm-row').length }; });
  check('UI-SCROLL-001：长目录真实溢出、静止滑块隐藏（预览当前内容未溢出）', treeScroll.over > 120 && treeScroll.cls === false && /rgba\(0, 0, 0, 0\)|transparent/.test(treeScroll.color) && treeScroll.pvOver <= 1 && treeScroll.rows >= 28, JSON.stringify(treeScroll));
  const treeBox = await page.locator('.wb-fm-tree-scroll').boundingBox();
  await shot('11-scroll-tree-initial.png', '.wb-aux');
  await page.mouse.move(treeBox.x + treeBox.width / 2, treeBox.y + Math.min(220, treeBox.height / 2));
  await page.mouse.wheel(0, 160); await sleep(90);
  const treeActive = await page.evaluate(() => { const el = document.querySelector('.wb-fm-tree-scroll'); return { cls: el.classList.contains('scrollbar-active'), top: el.scrollTop, color: getComputedStyle(el).scrollbarColor, pvActive: document.querySelector('.wb-fm-preview-body').classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; });
  check('UI-SCROLL-001：目录树真实滚动后仅自己显现，预览区不被唤醒', treeActive.cls === true && treeActive.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\([^)]*\)|transparent transparent/.test(treeActive.color) && treeActive.pvActive === false, JSON.stringify(treeActive));
  await shot('11-scroll-tree-active.png', '.wb-aux');
  await page.mouse.wheel(0, 100); await sleep(300);
  check('UI-SCROLL-001：目录树连续滚动保持显示', await page.evaluate(() => document.querySelector('.wb-fm-tree-scroll').classList.contains('scrollbar-active')) === true);
  await sleep(780);
  check('UI-SCROLL-001：目录树停止 700ms 后隐藏，宽度不变', await page.evaluate((w) => { const el = document.querySelector('.wb-fm-tree-scroll'); return !el.classList.contains('scrollbar-active') && Math.round(el.getBoundingClientRect().width) === w; }, treeScroll.w));
  await shot('11-scroll-tree-stop700.png', '.wb-aux');

  /* ======================= D. 深色主题 ======================= */
  await fresh(1440, 900, 'dark'); await openSidebar(); await enterFiles(); await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts'); await waitPreviewReady('.wb-fm-code');
  const dark = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, aux: getComputedStyle(document.querySelector('.wb-aux')).backgroundColor, tree: getComputedStyle(document.querySelector('.wb-fm-tree-pane')).backgroundColor, row: getComputedStyle(document.querySelector('.wb-fm-row.selected')).backgroundColor, preview: getComputedStyle(document.querySelector('.wb-fm-preview')).backgroundColor }));
  check('AC-13 深色主题：侧栏/树/预览深色表面，当前行高亮可辨', dark.theme === 'dark' && dark.aux === 'rgb(30, 33, 38)' && dark.tree === 'rgb(35, 38, 44)' && dark.row === 'rgb(30, 42, 68)' && dark.preview === 'rgb(30, 33, 38)', JSON.stringify(dark));
  await shot('09-file-code-dark.png');
  await fresh(1440, 900, 'dark'); await openSidebar();
  check('AC-13 深色工具卡片页：卡片深色表面', await page.evaluate(() => getComputedStyle(document.querySelector('.wb-tool-card')).backgroundColor === 'rgb(30, 33, 38)'));
  await shot('12-home-dark.png');

  /* ======================= E. 1100×700 窄侧栏单栏 ======================= */
  await fresh(1100, 700, 'light'); await openSidebar();
  check('1100×700 工具卡片页：侧栏 360px、无横向溢出', (await rect('.wb-aux')).w === 360 && await docX() === 0);
  await enterFiles(); await sleep(180);
  const nf = await page.evaluate(() => { const aux = document.querySelector('.wb-aux'); const fm = document.querySelector('.wb-fm'); const pv = document.querySelector('.wb-fm-preview'); return { auxW: Math.round(aux.getBoundingClientRect().width), convW: Math.round(document.querySelector('.wb-conv').getBoundingClientRect().width), narrow: fm.dataset.narrow, nv: fm.dataset.narrowView, split: document.querySelectorAll('.wb-fm-split').length, pvDisplay: getComputedStyle(pv).display, treeW: Math.round(document.querySelector('.wb-fm-tree-pane').getBoundingClientRect().width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-10 1100×700：侧栏 452px 自动单栏，树 451px、无分隔条、预览隐藏、无横向溢出', nf.auxW === 452 && nf.convW === 360 && nf.narrow === 'true' && nf.nv === 'tree' && nf.split === 0 && nf.pvDisplay === 'none' && nf.treeW === 451 && nf.docX === 0, JSON.stringify(nf));
  await shot('10-narrow-files-1100.png');
  await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts');
  await page.waitForSelector('.wb-fm-code'); await sleep(100);
  const np = await page.evaluate(() => { const fm = document.querySelector('.wb-fm'); const pv = document.querySelector('.wb-fm-preview'); const back = document.querySelector('.wb-fm-pv-back'); return { nv: fm.dataset.narrowView, pvDisplay: getComputedStyle(pv).display, pvW: Math.round(pv.getBoundingClientRect().width), back: getComputedStyle(back).display, name: document.querySelector('.wb-fm-pv-name').textContent, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('AC-10 窄侧栏点击文件：预览单栏全宽 451px + 返回目录按钮', np.nv === 'preview' && np.pvDisplay === 'flex' && np.pvW === 451 && np.back !== 'none' && np.name === 'capacity.ts' && np.docX === 0, JSON.stringify(np));
  await shot('11-narrow-preview-1100.png');
  await page.locator('.wb-fm-pv-back').click(); await sleep(120);
  check('AC-10 返回目录：预览隐藏、目录树恢复、选中行保留', await page.evaluate(() => document.querySelector('.wb-fm').dataset.narrowView === 'tree' && getComputedStyle(document.querySelector('.wb-fm-preview')).display === 'none') && await page.locator('.wb-fm-row[aria-current="true"][data-path="src/booking/capacity.ts"]').count() === 1);
  await clickFile('src/booking/capacity.ts'); await page.waitForSelector('.wb-fm-code'); await sleep(60);
  await page.keyboard.press('Escape'); await sleep(100);
  check('AC-10 窄侧栏 Esc：预览返回目录树', await page.evaluate(() => document.querySelector('.wb-fm').dataset.narrowView === 'tree'));

  /* ======================= F. 390×844 抽屉 ======================= */
  await fresh(390, 844, 'light');
  await openSidebar();
  const m390 = await page.evaluate(() => { const aux = document.querySelector('.wb-aux').getBoundingClientRect(); return { auxW: Math.round(aux.width), right: Math.round(aux.right), hist: getComputedStyle(document.querySelector('.wb-hist')).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cards: [...document.querySelectorAll('.wb-tool-card')].map(el => Math.round(el.getBoundingClientRect().width)) }; });
  check('AC-13 390×844 工具卡片页：抽屉 360px 覆盖、历史隐藏、卡片不溢出、无横向溢出', m390.auxW === 360 && m390.right === 390 && m390.hist === 'none' && m390.docX === 0 && m390.cards.every(w => w <= 332), JSON.stringify(m390));
  await shot('13-home-narrow-390.png');
  await enterFiles(); await sleep(150);
  const f390 = await page.evaluate(() => { const aux = document.querySelector('.wb-aux'); const fm = document.querySelector('.wb-fm'); return { auxW: Math.round(aux.getBoundingClientRect().width), narrow: fm.dataset.narrow, nv: fm.dataset.narrowView, hist: getComputedStyle(document.querySelector('.wb-hist')).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, treeW: Math.round(document.querySelector('.wb-fm-tree-pane').getBoundingClientRect().width) }; });
  check('AC-13 390×844 文件管理：抽屉 366px 单栏树优先、无横向溢出', f390.auxW === 366 && f390.narrow === 'true' && f390.nv === 'tree' && f390.hist === 'none' && f390.docX === 0 && f390.treeW === 365, JSON.stringify(f390));
  await expandDir('src'); await expandDir('src/booking'); await clickFile('src/booking/capacity.ts');
  await page.waitForSelector('.wb-fm-code'); await sleep(100);
  const p390 = await page.evaluate(() => ({ nv: document.querySelector('.wb-fm').dataset.narrowView, pvW: Math.round(document.querySelector('.wb-fm-preview').getBoundingClientRect().width), back: getComputedStyle(document.querySelector('.wb-fm-pv-back')).display, name: document.querySelector('.wb-fm-pv-name').textContent, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  check('AC-13 390×844 点击文件：预览内容宽 365px、返回目录可见、无横向溢出', p390.nv === 'preview' && p390.pvW === 365 && p390.back !== 'none' && p390.name === 'capacity.ts' && p390.docX === 0, JSON.stringify(p390));
  await shot('14-file-narrow-390.png');

  /* ======================= G. 全局异常 ======================= */
  const pageErrors = await page.evaluate(() => window.__pageErrors || []);
  check('全部场景 0 页面脚本异常', errors.length === 0 && pageErrors.length === 0, [...errors, ...pageErrors].join(' | '));

  const pngs = fs.readdirSync(shotDir).filter(f => f.endsWith('.png')).sort();
  const result = {
    task: 'CR-195 UI-CR195-v1 软件实现隔离验证（真实 Workbench + FileManager 组件，mock __ipc）',
    time: new Date().toISOString(),
    designVersion: 'UI-CR195-v1', designHashes,
    browser: 'Microsoft Edge headless（Playwright，ignoreDefaultArgs 含 --hide-scrollbars 关闭）',
    viewports: ['1440×900', '1100×700', '390×844'], themes: ['light', 'dark'],
    checksPassed: checks.length, checks, pageErrors: [...errors, ...pageErrors], screenshots: pngs,
    scrollbar: { obligation: 'UI-SCROLL-001 / UI-CR049-v1（700ms）', method: '真实 page.mouse.wheel 滚动目录树与预览，初始/滚动中/连续/停止 >700ms 三态断言 + 容器截图帧', containers: ['.wb-fm-tree-scroll', '.wb-fm-preview-body'] },
    scope: '仅前端真实组件 + 真实全局 CSS + 隔离 IPC mock（合成项目夹具）。未验证真实 Rust 命令运行时、真实磁盘/权限、Tauri/WebView2 整窗或用户验收；夹具外围顶栏/页签/会话区为静态验证夹具，不属于被测组件。',
  };
  fs.writeFileSync(path.join(root, 'docs/Test/cr195-software-results.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log('CR-195 软件隔离验证 ' + checks.length + '/' + checks.length + ' 通过；截图 ' + pngs.length + ' 张');
} finally {
  await browser.close();
  server.close();
}

