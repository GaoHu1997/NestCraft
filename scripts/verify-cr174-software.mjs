// CR-174 正式软件组件、样式与 UI-SCROLL-001 验证（FEAT-014 / STORY-128）
// 使用 esbuild 打包真实 SettingsCenter + SettingsModelRouting + cr118-routing.css + cr168-unified.css + scrollbar.ts
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr174-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr174-software');
const resultFile = path.resolve('docs/Test/cr174-software-results.json');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const screenshots = [];
const errors = [];
const check = (name, ok) => {
  if (!ok) throw new Error(`FAIL: ${name}`);
  checks.push(name);
};

const harnessTsx = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '@/components/ui.tsx';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';

installScrollbarReveal();

function Harness() {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('routes');
  return (
    <ToastProvider>
      {open ? (
        <SettingsCenter initialTab={tab} onOpenTab={setTab} onClose={() => setOpen(false)} />
      ) : (
        <div id="closed-hint">closed</div>
      )}
    </ToastProvider>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harnessTsx, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd, args){ return window.__cr174IPC(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.14'; }`,
};

const stubPlugin = {
  name: 'cr174-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr174-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr174-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelProbe|Sdk|Skill|Mcp|Tool|Search|Plugins)$/ }, args => ({ path: args.path, namespace: 'cr174-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr174-stub' }, args => ({ contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' }));
    build.onResolve({ filter: /^\.\/pluginStore$/ }, args => ({ path: args.path, namespace: 'cr174-plug' }));
    build.onLoad({ filter: /.*/, namespace: 'cr174-plug' }, () => ({
      contents: `export const activePluginTaskCount=()=>0; export const ensurePluginListeners=async()=>{}; export const getPluginsSnapshot=()=>({items:[]}); export const refreshAllPlugins=async()=>{}; export const subscribePlugins=()=>()=>{};`,
      loader: 'js',
    }));
  },
};

await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')],
  bundle: true,
  outdir: outDir,
  format: 'esm',
  jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: '[name]',
  plugins: [stubPlugin],
  define: { 'process.env.NODE_ENV': '"development"' },
});

fs.writeFileSync(
  path.join(outDir, 'index.html'),
  '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CR-174 Software Harness</title><link rel="stylesheet" href="harness.css"></head><body style="margin:0;background:var(--bg,#eceff4)"><div id="root"></div><script type="module" src="harness.js"></script></body></html>',
  'utf8',
);
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'ui/icon-sprite.svg'));
fs.mkdirSync(path.join(outDir, 'brand'), { recursive: true });
fs.copyFileSync(path.resolve('docs/UI/brand-assets-v2/logo-sail.png'), path.join(outDir, 'brand/logo-sail.png'));

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (pathname === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  const file = path.join(outDir, pathname === '/' ? 'index.html' : pathname.replace(/^\//, ''));
  try {
    const data = fs.readFileSync(file);
    const ext = path.extname(file);
    res.setHeader('content-type', ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : 'text/html');
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const edge = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(fs.existsSync);
if (!edge) throw new Error('Microsoft Edge required');

const browser = await chromium.launch({
  executablePath: edge,
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

function installMockIpc(page, mode = 'default') {
  return page.addInitScript((initMode) => {
    window.__TAURI_INTERNALS__ = {};
    const now = Date.now();
    const providers = [
      {
        id: 'prv-claude', name: 'Anthropic 官方', protocol: 'anthropic', disabled: false,
        models: [
          { id: 'm1', modelId: 'claude-opus-4', displayName: 'Claude Opus 4', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384 },
          { id: 'm2', modelId: 'claude-sonnet-4', displayName: 'Claude Sonnet 4', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384 },
          { id: 'm3', modelId: 'claude-haiku-4', displayName: 'Claude Haiku 4', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 8192 },
        ],
      },
      {
        id: 'prv-openai', name: 'OpenAI 中转', protocol: 'openai', disabled: false,
        models: [
          { id: 'm4', modelId: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 256000, maxTokens: 16384 },
          { id: 'm5', modelId: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384 },
          { id: 'm6', modelId: 'gpt-5-mini', displayName: 'GPT-5 Mini', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192 },
        ],
      },
      {
        id: 'prv-ds', name: 'DeepSeek', protocol: 'openai', disabled: false,
        models: [
          { id: 'm7', modelId: 'deepseek-v4', displayName: 'DeepSeek V4', text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192 },
          { id: 'm8', modelId: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash', text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192 },
        ],
      },
      {
        id: 'prv-local', name: '本地代理（已停用）', protocol: 'openai', disabled: true,
        models: [
          { id: 'm9', modelId: 'legacy-coder-32b', displayName: 'Legacy Coder 32B', text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 64000, maxTokens: 4096 },
        ],
      },
    ];
    const candidates = providers
      .filter(p => !p.disabled)
      .flatMap(p => p.models.map(m => ({ ...m, providerId: p.id, providerName: p.name, protocol: p.protocol, modelRowId: m.id })));
    const speeds = [
      { providerId: 'prv-claude', modelId: 'claude-opus-4', tokensPerSecond: 62, measuredAt: now },
      { providerId: 'prv-claude', modelId: 'claude-sonnet-4', tokensPerSecond: 108, measuredAt: now },
      { providerId: 'prv-claude', modelId: 'claude-haiku-4', tokensPerSecond: 168, measuredAt: now },
      { providerId: 'prv-openai', modelId: 'gpt-6.1-sol', tokensPerSecond: 78, measuredAt: now },
      { providerId: 'prv-openai', modelId: 'gpt-5.2-codex', tokensPerSecond: 95, measuredAt: now },
      { providerId: 'prv-openai', modelId: 'gpt-5-mini', tokensPerSecond: 185, measuredAt: now },
      { providerId: 'prv-ds', modelId: 'deepseek-v4', tokensPerSecond: 132, measuredAt: now },
      { providerId: 'prv-ds', modelId: 'deepseek-v4.1-flash', tokensPerSecond: 215, measuredAt: now },
    ];
    let config = initMode === 'empty'
      ? { version: 3, autoGroup: { id: 'route-auto', name: 'Auto', enabled: true, escalateOnExhausted: true, tiers: { low: [], medium: [], high: [] } }, groups: [] }
      : {
          version: 3,
          autoGroup: {
            id: 'route-auto', name: 'Auto', enabled: true, escalateOnExhausted: true,
            tiers: {
              low: [{ providerId: 'prv-ds', modelId: 'deepseek-v4.1-flash', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-5-mini', weight: 100 }],
              medium: [{ providerId: 'prv-claude', modelId: 'claude-sonnet-4', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-5.2-codex', weight: 100 }],
              high: [{ providerId: 'prv-claude', modelId: 'claude-opus-4', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-6.1-sol', weight: 100 }],
            },
          },
          groups: [
            { id: 'route-main-order', name: '主力编码顺序池', description: '首选 Claude Sonnet 4，限流或超时自动切到 Codex / DeepSeek。', enabled: true, strategy: 'order', members: [{ providerId: 'prv-claude', modelId: 'claude-sonnet-4', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-5.2-codex', weight: 100 }, { providerId: 'prv-ds', modelId: 'deepseek-v4', weight: 100 }] },
            { id: 'route-fast-speed', name: '极速响应池', description: '按近期实测流速优先挑选最快节点，失败自动顺延。', enabled: true, strategy: 'speed', members: [{ providerId: 'prv-ds', modelId: 'deepseek-v4.1-flash', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-5-mini', weight: 100 }, { providerId: 'prv-claude', modelId: 'claude-haiku-4', weight: 100 }, { providerId: 'prv-ds', modelId: 'deepseek-v4', weight: 100 }, { providerId: 'prv-claude', modelId: 'claude-sonnet-4', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-5.2-codex', weight: 100 }, { providerId: 'prv-openai', modelId: 'gpt-6.1-sol', weight: 100 }, { providerId: 'prv-claude', modelId: 'claude-opus-4', weight: 100 }] },
            { id: 'route-rotate-pool', name: '多供应商轮流均衡', description: '分散多个中转配额压力，含一条已停用供应商告警示例。', enabled: true, strategy: 'rotate', members: [{ providerId: 'prv-openai', modelId: 'gpt-5.2-codex', weight: 100 }, { providerId: 'prv-local', modelId: 'legacy-coder-32b', weight: 100 }, { providerId: 'prv-ds', modelId: 'deepseek-v4', weight: 100 }] },
            { id: 'route-flagship-weight', name: '旗舰权重分流', description: '按 65% / 35% 比例分配两款主力旗舰，首位不可用自动切另一款。', enabled: true, strategy: 'weight', members: [{ providerId: 'prv-claude', modelId: 'claude-opus-4', weight: 65 }, { providerId: 'prv-openai', modelId: 'gpt-6.1-sol', weight: 35 }] },
          ],
        };
    window.__cr174Calls = [];
    window.__cr174FailRead = initMode === 'read-error';
    window.__cr174FailSave = false;
    window.__cr174IPC = async (cmd, args) => {
      window.__cr174Calls.push({ cmd, args });
      if (cmd === 'get_setting') return null;
      if (cmd === 'provider_list') return providers;
      if (cmd === 'model_candidates') return candidates;
      if (cmd === 'model_routing_speeds') return speeds;
      if (cmd === 'model_routing_list') {
        if (window.__cr174FailRead) { window.__cr174FailRead = false; throw new Error('模拟读取配置损坏'); }
        return structuredClone(config);
      }
      if (cmd === 'model_routing_save_auto') {
        if (window.__cr174FailSave) { window.__cr174FailSave = false; throw new Error('模拟保存失败'); }
        config = { ...config, autoGroup: structuredClone(args.autoGroup) };
        return structuredClone(config);
      }
      if (cmd === 'model_routing_save') {
        if (window.__cr174FailSave) { window.__cr174FailSave = false; throw new Error('模拟保存失败'); }
        const g = structuredClone(args.routeGroup);
        const idx = config.groups.findIndex(x => x.id === g.id);
        if (idx >= 0) config.groups[idx] = g; else config.groups.push(g);
        return structuredClone(config);
      }
      if (cmd === 'model_routing_delete') {
        config = { ...config, groups: config.groups.filter(x => x.id !== args.id) };
        return structuredClone(config);
      }
      if (cmd === 'model_routing_simulate') throw new Error('FORBIDDEN: simulate IPC must never be invoked');
      return null;
    };
  }, mode);
}

async function shot(page, name) {
  const file = path.join(shotDir, `${name}.png`);
  await page.screenshot({ path: file });
  screenshots.push({ name, path: file });
}

try {
  // 1. 1440×900 浅色完整交互 + 零试算校验 + 弹窗高度恒定校验 + Auto/自定义/权重/未保存/错误
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => { console.error('PAGEERROR:', e); errors.push(`sw-1440-light: ${e.message}`); });
    page.on('console', m => { if (m.type() === 'error') { console.error('CONSOLE_ERR:', m.text()); errors.push(`sw-1440-light: ${m.text()}`); } });
    await installMockIpc(page, 'default');
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForSelector('.cr174-routing .auto-card');

    const shell = await page.locator('dialog.set-modal').evaluate(e => {
      const r = e.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    check('SW 1440 light: CR168 unified modal 1040x700', Math.abs(shell.w - 1040) <= 1 && Math.abs(shell.h - 700) <= 1);
    const navW = await page.locator('.set-nav').evaluate(e => Math.round(e.getBoundingClientRect().width));
    check('SW 1440 light: left nav 224px', navW === 224);

    // 切换一级菜单验证弹窗高度零跳动
    await page.locator('.set-nav button', { hasText: '通用' }).click();
    const shellGeneral = await page.locator('dialog.set-modal').evaluate(e => ({ w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) }));
    await page.locator('.set-nav button', { hasText: '模型路由' }).click();
    await page.waitForSelector('.cr174-routing .auto-card');
    check('SW 1440 light: switching tabs preserves exact modal 1040x700 without jumping', shell.w === shellGeneral.w && shell.h === shellGeneral.h);

    const modalText = await page.locator('dialog.set-modal').innerText();
    check('SW 1440 light: zero simulator/test UI and zero legacy complex controls', !modalText.includes('路由试算') && !modalText.includes('试算') && !modalText.includes('模拟提示词') && !modalText.includes('条件覆写规则') && !modalText.includes('小模型裁判'));
    check('SW 1440 light: header has single primary action button', await page.locator('.set-head .set-head-actions button').count() === 1);
    check('SW 1440 light: Auto card rendered with 3 tiers and no delete button', await page.locator('.auto-card').isVisible() && await page.locator('.auto-card .tier-slot').count() === 3 && await page.locator('.auto-card .icon-btn.danger').count() === 0);
    check('SW 1440 light: 4 custom groups rendered with failover chain chips', await page.locator('.route-card').count() === 4 && await page.locator('.chain-strip').count() === 4);
    await shot(page, '1440-light-default');

    // 搜索过滤（不隐藏默认 Auto 组）
    await page.getByLabel('搜索自定义路由组').fill('权重');
    check('SW 1440 light: search filters custom groups while keeping Auto visible', await page.locator('.auto-card').isVisible() && await page.locator('.route-card').count() === 1);
    await page.getByLabel('搜索自定义路由组').fill('');

    // Auto 抽屉：打开、零子页签、修改向上顺延开关并保存
    await page.locator('.tier-slot.high').click();
    check('SW 1440 light: Auto drawer opens with 3 tier blocks and zero subtabs', await page.locator('.route-drawer').isVisible() && await page.locator('.drawer-subtabs').count() === 0 && await page.locator('.route-drawer .sec-block').count() === 3);
    await shot(page, '1440-light-drawer-auto');
    await page.getByLabel('本档不可用时自动向上顺延').click();
    await page.getByRole('button', { name: '保存 Auto 配置' }).click();
    await page.waitForSelector('.route-drawer', { state: 'detached' });
    check('SW 1440 light: Auto save calls model_routing_save_auto IPC', await page.evaluate(() => window.__cr174Calls.some(c => c.cmd === 'model_routing_save_auto')));

    // 权重分流抽屉：打开编辑、修改权重验证实时百分比与不失焦、验证越界拦截与保存失败留草稿
    await page.locator('.route-card[data-group-id="route-flagship-weight"] button', { hasText: '编辑' }).click();
    await page.waitForSelector('.weight-input');
    check('SW 1440 light: weight drawer shows 4 strategy cards and 2 weight inputs', await page.locator('.strategy-opt').count() === 4 && await page.locator('.weight-input').count() === 2);
    await page.getByLabel('自定义分组模型 1 权重').fill('80');
    await page.getByLabel('自定义分组模型 2 权重').fill('20');
    check('SW 1440 light: live weight percentages updated to 80%/20%', (await page.locator('.weight-pct').nth(0).innerText()) === '80%' && (await page.locator('.weight-pct').nth(1).innerText()) === '20%');
    await shot(page, '1440-light-drawer-weight');
    await page.getByLabel('自定义分组模型 1 权重').fill('150');
    await page.getByRole('button', { name: '保存路由组' }).click();
    check('SW 1440 light: weight > 100 rejected inline', (await page.locator('.drawer-foot-msg').innerText()).includes('1～100'));
    await page.getByLabel('自定义分组模型 1 权重').fill('80');
    await page.evaluate(() => { window.__cr174FailSave = true; });
    await page.getByRole('button', { name: '保存路由组' }).click();
    await page.waitForSelector('.drawer-foot-msg');
    check('SW 1440 light: save failure preserves draft and shows error', (await page.locator('.drawer-foot-msg').innerText()).includes('草稿已保留') && (await page.getByLabel('自定义分组模型 1 权重').inputValue()) === '80');
    // 未保存关闭确认
    await page.getByRole('button', { name: '取消' }).click();
    await page.waitForSelector('.confirm-card');
    check('SW 1440 light: dirty close shows confirmation dialog', (await page.locator('.confirm-card').innerText()).includes('放弃未保存的改动'));
    await page.getByRole('button', { name: '放弃并关闭' }).click();
    await page.waitForSelector('.route-drawer', { state: 'detached' });

    // 新建自定义路由组：验证 Auto 保留名拒绝、正常创建保存、删除确认
    await page.locator('.set-head button', { hasText: '新增路由组' }).click();
    await page.waitForSelector('.route-drawer');
    await shot(page, '1440-light-drawer-new');
    await page.getByLabel('路由组名称').fill('Auto');
    await page.getByRole('button', { name: '保存路由组' }).click();
    check('SW 1440 light: custom group named Auto rejected', (await page.locator('.drawer-foot-msg').innerText()).includes('系统保留'));
    await page.getByLabel('路由组名称').fill('日常编码备选组');
    await page.getByRole('radio', { name: /流速优先/ }).click();
    await page.getByLabel('自定义分组选择已配置模型').selectOption(JSON.stringify(['prv-ds', 'deepseek-v4.1-flash']));
    await page.getByRole('button', { name: '＋ 添加' }).click();
    await page.getByRole('button', { name: '保存路由组' }).click();
    await page.waitForSelector('.route-drawer', { state: 'detached' });
    check('SW 1440 light: newly created custom group rendered in list', await page.locator('.route-card').count() === 5);

    await page.getByLabel('删除路由组 日常编码备选组').click();
    await page.waitForSelector('.confirm-card');
    await page.getByRole('button', { name: '确认删除' }).click();
    await page.waitForSelector('.confirm-card', { state: 'detached' });
    check('SW 1440 light: deleted custom group removed via IPC', await page.locator('.route-card').count() === 4 && await page.evaluate(() => window.__cr174Calls.some(c => c.cmd === 'model_routing_delete')));
    check('SW 1440 light: simulate IPC never called', await page.evaluate(() => !window.__cr174Calls.some(c => c.cmd === 'model_routing_simulate')));
    await page.close();
  }

  // 2. 首次空态与读取异常重试
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(`sw-empty: ${e.message}`));
    await installMockIpc(page, 'empty');
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForSelector('.auto-card');
    check('SW empty: Auto shows 待配置模型 and custom empty state shown', (await page.locator('.auto-card').innerText()).includes('待配置模型') && await page.locator('.route-empty').isVisible());
    await shot(page, '1440-light-empty');
    await page.close();

    const pageErr = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    pageErr.on('pageerror', e => errors.push(`sw-readerr: ${e.message}`));
    await installMockIpc(pageErr, 'read-error');
    await pageErr.goto(baseUrl, { waitUntil: 'load' });
    await pageErr.waitForSelector('.route-alert-banner');
    check('SW read-error: alert shown and retry recovers', await pageErr.locator('.route-alert-banner').isVisible());
    await pageErr.getByRole('button', { name: '重新读取' }).click();
    await pageErr.waitForSelector('.auto-card');
    check('SW read-error: Auto card restored after retry', await pageErr.locator('.auto-card').isVisible());
    await pageErr.close();
  }

  // 3. 深色主题 1440 + 窄屏 390×844（浅/深）
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(`sw-dark: ${e.message}`));
    await installMockIpc(page, 'default');
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.waitForSelector('.auto-card');
    await page.waitForTimeout(260);
    await shot(page, '1440-dark-default');
    await page.locator('.route-card[data-group-id="route-fast-speed"] button', { hasText: '编辑' }).click();
    await page.waitForSelector('.route-drawer');
    await shot(page, '1440-dark-drawer-edit');
    await page.close();
  }

  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', e => errors.push(`sw-390-${theme}: ${e.message}`));
    await installMockIpc(page, 'default');
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForSelector('.auto-card');
    await page.waitForTimeout(260);
    check(`SW 390 ${theme}: zero document horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot(page, `390-${theme}-default`);
    if (theme === 'light') {
      await page.locator('.tier-slot.low').click();
      await page.waitForSelector('.route-drawer');
      check('SW 390 light: Auto drawer fits inside modal without overflow', await page.evaluate(() => {
        const m = document.querySelector('dialog.set-modal').getBoundingClientRect();
        const d = document.querySelector('.route-drawer').getBoundingClientRect();
        return d.left >= m.left - 1 && d.right <= m.right + 1;
      }));
      await shot(page, '390-light-drawer-auto');
    }
    await page.close();
  }

  // 4. UI-SCROLL-001（700ms）正式软件真实滚轮动态显隐、连续滚动、停止隐藏与嵌套隔离
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(`sw-scroll: ${e.message}`));
    await installMockIpc(page, 'default');
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForSelector('.auto-card');

    const routeScroll = page.locator('.cr174-routing .route-scroll');
    check('SW UI-SCROLL-001: route-scroll has real overflow', await routeScroll.evaluate(e => e.scrollHeight > e.clientHeight));
    await page.waitForTimeout(850);
    check('SW UI-SCROLL-001: route-scroll hidden at rest', !(await routeScroll.evaluate(e => e.classList.contains('scrollbar-active'))));
    await routeScroll.hover();
    await page.waitForTimeout(120);
    check('SW UI-SCROLL-001: hover does not reveal scrollbar', !(await routeScroll.evaluate(e => e.classList.contains('scrollbar-active'))));
    await shot(page, 'sw-scroll-01-idle');

    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(120);
    check('SW UI-SCROLL-001: wheel reveals scrollbar', await routeScroll.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')));
    await shot(page, 'sw-scroll-02-active');

    await page.waitForTimeout(400);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(120);
    check('SW UI-SCROLL-001: continuous scroll keeps scrollbar active', await routeScroll.evaluate(e => e.classList.contains('scrollbar-active')));

    await page.waitForTimeout(850);
    check('SW UI-SCROLL-001: hides after 700ms idle', !(await routeScroll.evaluate(e => e.classList.contains('scrollbar-active'))));
    await shot(page, 'sw-scroll-03-hidden');

    // 嵌套隔离：打开 8 成员流速组抽屉，滚内层 .member-list，验证外层 .drawer-scroll 与 .route-scroll 未激活
    await page.locator('.route-card[data-group-id="route-fast-speed"] button', { hasText: '编辑' }).click();
    const memberList = page.locator('.cr174-routing-overlay .member-list');
    const drawerScroll = page.locator('.cr174-routing-overlay .drawer-scroll');
    await memberList.waitFor();
    check('SW UI-SCROLL-001 nested: member-list has real overflow', await memberList.evaluate(e => e.scrollHeight > e.clientHeight));
    await page.waitForTimeout(850);
    const box = await memberList.boundingBox();
    const dbox = await drawerScroll.boundingBox();
    const ty = Math.min(box.y + 28, dbox.y + dbox.height - 16);
    await page.mouse.move(box.x + box.width / 2, ty);
    await page.mouse.wheel(0, 140);
    await page.waitForTimeout(120);
    const nested = await page.evaluate(() => ({
      memberTop: document.querySelector('.cr174-routing-overlay .member-list')?.scrollTop || 0,
      memberActive: document.querySelector('.cr174-routing-overlay .member-list')?.classList.contains('scrollbar-active'),
      drawerActive: document.querySelector('.cr174-routing-overlay .drawer-scroll')?.classList.contains('scrollbar-active'),
      routeActive: document.querySelector('.cr174-routing .route-scroll')?.classList.contains('scrollbar-active'),
    }));
    check('SW UI-SCROLL-001 nested: inner member-list active while outer containers remain hidden', nested.memberTop > 0 && nested.memberActive && !nested.drawerActive && !nested.routeActive);
    await page.waitForTimeout(850);
    check('SW UI-SCROLL-001 nested: inner member-list hides after 700ms', !(await memberList.evaluate(e => e.classList.contains('scrollbar-active'))));
    await page.close();
  }

  check('SW zero console or page errors', errors.length === 0);

  fs.writeFileSync(
    resultFile,
    JSON.stringify({
      suite: 'CR-174 Software Component Verification',
      designBaseline: 'UI-CR174-v2',
      executedAt: new Date().toISOString(),
      passed: checks.length,
      failed: errors.length,
      errors,
      checks,
      screenshots,
    }, null, 2),
  );
  console.log(`CR-174 Software Verification PASSED: ${checks.length}/${checks.length}, errors=${errors.length}, screenshots=${screenshots.length}`);
} finally {
  await browser.close();
  server.close();
}
