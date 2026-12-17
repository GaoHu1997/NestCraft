// CR-164 软件组件验证（FEAT-013 / FEAT-027）。
// 用 esbuild 打包真实 SettingsCenter + SettingsSkill / SettingsMcp / SettingsTool / SettingsSearch + CSS；
// 仅用隔离 harness 替代 Tauri IPC 与无关的设置子页。未验证真实 Tauri 桌面窗口与用户验收。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr164-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr164-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
const checks = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };

const harness = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr118-routing.css';
import '@/modules/settings/cr164-abilities.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
installScrollbarReveal();
function Harness() {
  const [tab, setTab] = useState('abilities');
  return <SettingsCenter initialTab={tab} onOpenTab={setTab} onClose={() => { window.__cr164Closed = true; }} />;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd,args){ return window.__cr164IPC(cmd,args); }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.12'; }`,
};
const settingsStubPlugin = {
  name: 'cr164-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr164-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr164-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelRouting|ModelProbe|Sdk|Plugins)$/ }, args => ({ path: args.path, namespace: 'cr164-stub' }));
    build.onResolve({ filter: /^\.\/pluginStore$/ }, () => ({ path: 'pluginStore', namespace: 'cr164-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr164-stub' }, args => args.path === 'pluginStore'
      ? { contents: `export const activePluginTaskCount=()=>0;export const ensurePluginListeners=async()=>{};export const getPluginsSnapshot=()=>({});export const refreshAllPlugins=async()=>{};export const subscribePlugins=()=>()=>{};`, loader: 'js' }
      : { contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' });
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
  plugins: [settingsStubPlugin],
  define: { 'process.env.NODE_ENV': '"development"' },
});
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-164 software harness</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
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
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const ipcLog = [];
await page.exposeFunction('__cr164Log', (item) => { ipcLog.push(item); return true; });
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  window.__cr164State = {
    skills: [
      { id: 'skill:code-review-strict', name: 'code-review-strict', description: '按架构边界、并发安全与测试覆盖逐项检查当前改动。', enabled: true, sourceRef: 'D:/data/skills/code-review-strict/SKILL.md', builtin: false },
      { id: 'skill:sql-audit', name: 'sql-audit', description: '核查迁移锁表风险与索引选择性。', enabled: true, sourceRef: 'D:/data/skills/sql-audit/SKILL.md', builtin: false },
      { id: 'skill:legacy-skill', name: 'legacy-skill', description: '已停用的旧技能。', enabled: false, sourceRef: 'D:/data/skills/legacy-skill/SKILL.md', builtin: false },
    ],
    mcps: [
      { id: 'mcp-1', name: 'workspace-files', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], env: { LOG_LEVEL: 'warn' }, url: null, enabled: true, tools: [{ name: 'read_file', description: 'read' }, { name: 'list_dir', description: 'list' }], authStatus: 'unauthenticated', authRevision: 0, authMode: 'oauth', allowInsecureLocalTls: false },
      { id: 'mcp-2', name: 'linear-issues', transport: 'http', command: null, args: [], env: {}, url: 'https://mcp.linear.app/mcp', enabled: true, tools: [{ name: 'list_issues', description: 'list' }], authStatus: 'authenticated', authRevision: 0, authMode: 'oauth', allowInsecureLocalTls: false },
      { id: 'mcp-3', name: 'obsidian-vault', transport: 'http', command: null, args: [], env: {}, url: 'https://127.0.0.1:27124/mcp', enabled: true, tools: [], authStatus: 'unauthenticated', authRevision: 0, authMode: 'oauth', allowInsecureLocalTls: true },
    ],
    tools: [
      { id: 't1', name: 'fs.read', description: '只读查看项目文件内容', risk: 'low', enabled: true, builtin: true },
      { id: 't2', name: 'fs.grep', description: '在项目根目录按正则搜索源码', risk: 'low', enabled: true, builtin: true },
      { id: 't3', name: 'fs.glob', description: '按路径模式匹配项目文件', risk: 'low', enabled: true, builtin: true },
      { id: 't4', name: 'knowledge.search', description: '在已授权知识库中检索', risk: 'low', enabled: true, builtin: true },
      { id: 't5', name: 'ssh.exec', description: '在目标主机执行受控命令', risk: 'high', enabled: false, builtin: true },
    ],
    builtinOn: '1',
    search: { engines: ['bing', 'ddg'], timeout: 20, maxResults: 10, cacheTtl: 5, market: 'zh-CN', safeSearch: 'off', webFetch: true, tavilyBase: 'https://api.tavily.com', hasTavilyKey: false, allEngines: ['bing', 'ddg', 'tavily'], platforms: [] },
  };
  window.__cr164IPC = async (cmd, args) => {
    window.__cr164Log({ cmd, args });
    const S = window.__cr164State;
    if (cmd === 'get_setting') {
      if (args?.key === 'aiTools.enabled') return S.builtinOn;
      if (args?.key?.startsWith('skill.displayName.')) return '';
      return '';
    }
    if (cmd === 'get_avatar_image' || cmd === 'avatar_image_data') return null;
    if (cmd === 'get_avatar_style') return 'b';
    if (cmd === 'skill_list') return S.skills;
    if (cmd === 'skill_set_enabled') { const s = S.skills.find(x => x.name === args.name); if (s) s.enabled = args.enabled; return null; }
    if (cmd === 'skill_read') return '# 正文\\n\\n- 原始正文';
    if (cmd === 'skill_save') return null;
    if (cmd === 'skill_delete') { S.skills = S.skills.filter(x => x.name !== args.name); return null; }
    if (cmd === 'skill_folder_preview') return { path: args.path, valid: true, name: 'OpenAPI 差异核查', slug: 'openapi-diff-check', description: '比对新旧 OpenAPI 规范', body: '# OpenAPI 差异核查\\n' };
    if (cmd === 'skill_import_folder') return { slug: args.slug || 'imported', copied: 1, skipped: [] };
    if (cmd === 'skill_scan_sources') return [{ agent: 'Claude Code', root: 'C:/Users/demo/.claude/skills', exists: true, items: [{ agent: 'Claude Code', source: 'claude:perf', name: '性能热点定位', slug: 'perf-flamegraph', description: '分析 CPU 瓶颈', imported: false, error: null }] }];
    if (cmd === 'pick_project_directory') return 'D:/skills/openapi-diff-check';
    if (cmd === 'mcp_list') return S.mcps;
    if (cmd === 'mcp_set_enabled') { const m = S.mcps.find(x => x.id === args.id); if (m) m.enabled = args.enabled; return null; }
    if (cmd === 'mcp_discover_tools') {
      const m = S.mcps.find(x => x.id === args.serverId);
      if (m && m.id === 'mcp-3') { m.tools = [{ name: 'vault_search', description: 'search' }]; return m.tools; }
      return m ? m.tools : [];
    }
    if (cmd === 'mcp_save') return 'mcp-new';
    if (cmd === 'mcp_delete') { S.mcps = S.mcps.filter(x => x.id !== args.id); return null; }
    if (cmd === 'mcp_auth_start') return { status: 'pending', authorizationUrl: 'https://example.com/auth' };
    if (cmd === 'mcp_auth_status') return 'authenticated';
    if (cmd === 'mcp_auth_logout') return null;
    if (cmd === 'mcp_scan_sources') return [{ agent: 'Claude Code', root: 'C:/Users/demo/.claude.json', exists: true, items: [{ agent: 'Claude Code', source: 'c', name: 'github-mcp', transport: 'http', command: null, args: [], envKeys: ['GITHUB_PAT'], url: 'https://api.githubcopilot.com/mcp/', imported: false, error: null }] }];
    if (cmd === 'mcp_import_source') return 'mcp-imported';
    if (cmd === 'tool_list') return S.tools;
    if (cmd === 'tool_set_enabled') { const t = S.tools.find(x => x.name === args.name); if (t) t.enabled = args.enabled; return null; }
    if (cmd === 'set_setting') { if (args?.key === 'aiTools.enabled') S.builtinOn = args.value; return null; }
    if (cmd === 'search_config_get') return JSON.parse(JSON.stringify(S.search));
    if (cmd === 'search_config_set') { if (Array.isArray(args.engines)) S.search.engines = args.engines; if (args.timeoutSec != null) S.search.timeout = args.timeoutSec; return null; }
    if (cmd === 'search_engine_test') return args.engine === 'bing' ? { engine: 'bing', ok: true, count: 10, elapsedMs: 120, message: '' } : args.engine === 'ddg' ? { engine: 'ddg', ok: false, failureClass: 'rate_limit', message: '限流' } : { engine: 'tavily', ok: false, failureClass: 'auth', message: '未配置' };
    return null;
  };
});

try {
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.set-modal .cap-toolbar', { timeout: 20000 });
  await page.waitForTimeout(500);

  // 1. 统一壳与实时计数
  check('SettingsCenter 渲染能力管理双层头部', (await page.locator('.set-head h2').innerText()).trim() === '能力管理' && (await page.locator('.set-head-sub').innerText()).includes('技能'));
  check('统一子导航 4 页签带图标与实时计数', await page.locator('.cap-tab').count() === 4 && (await page.locator('.cap-tab-count').allInnerTexts()).join('|') === '3|3|4/5|2/3');
  check('头部右侧切换为 Skill 上下文操作', (await page.locator('.cr164-head-actions').innerText()).includes('扫描导入') && (await page.locator('.cr164-head-actions').innerText()).includes('添加技能'));
  check('工具栏右侧是 Skill 筛选与搜索', await page.locator('.cap-toolbar-right .seg-group').count() === 1 && await page.locator('.cap-toolbar-right .cap-search').count() === 1);
  check('Skill 以双列定高卡渲染 3 张', await page.locator('.skill-card').count() === 3 && (await page.evaluate(() => getComputedStyle(document.querySelector('.cap-grid')).gridTemplateColumns.split(' ').length)) === 2);
  check('统一开关尺寸 32×18', await page.evaluate(() => { const s = document.querySelector('.skill-card .cap-switch'); const r = s.getBoundingClientRect(); return Math.round(r.width) === 32 && Math.round(r.height) === 18; }));
  await page.screenshot({ path: path.join(shotDir, '01-skill-grid-1440.png') });

  // 2. Skill 筛选、开关与抽屉
  await page.locator('.seg-btn', { hasText: '已停用' }).click();
  check('Skill 状态筛选只剩 1 张', await page.locator('.skill-card').count() === 1);
  await page.locator('.seg-btn', { hasText: '全部' }).click();
  await page.locator('.skill-card').first().locator('.cap-switch').click();
  check('技能开关调用 skill_set_enabled 并更新计数', ipcLog.some(x => x.cmd === 'skill_set_enabled') && (await page.locator('.cap-tab-count').first().innerText()) === '3');
  await page.locator('.skill-card').first().locator('.cap-switch').click();
  await page.locator('.skill-card').first().click();
  await page.waitForSelector('.cap-drawer');
  check('点击技能卡在设置弹窗内打开右侧抽屉（无第二 dialog）', await page.locator('dialog.set-modal[open]').count() === 1 && await page.locator('.cap-drawer').isVisible());
  await page.screenshot({ path: path.join(shotDir, '02-skill-drawer-1440.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Escape 只收起能力抽屉，不关闭设置弹窗', await page.locator('dialog.set-modal[open]').count() === 1 && await page.locator('.cap-drawer').count() === 0);

  // 3. MCP 双列连接卡
  await page.locator('.cap-tab').nth(1).click();
  await page.waitForTimeout(200);
  check('MCP 页签显示 3 张结构化连接卡', await page.locator('.mcp-card').count() === 3);
  check('MCP 卡区分 STDIO/HTTP 徽章并分离连接健康与认证状态', (await page.locator('.mcp-card').first().innerText()).includes('STDIO') && (await page.locator('.mcp-card').nth(1).innerText()).includes('OAuth · 已授权'));
  check('头部右侧切换为 MCP 上下文操作', (await page.locator('.cr164-head-actions').innerText()).includes('添加 MCP') && (await page.locator('.cr164-head-actions').innerText()).includes('JSON 导入'));
  await page.screenshot({ path: path.join(shotDir, '03-mcp-grid-1440.png') });
  await page.locator('.mcp-card').first().locator('button', { hasText: '验证连接' }).click();
  await page.waitForFunction(() => document.querySelector('.mcp-card')?.textContent?.includes('已连接 · 2 个工具'), null, { timeout: 4000 });
  check('MCP 验证连接就地更新「已连接 · N 个工具」', true);
  await page.locator('.mcp-card').first().locator('button', { hasText: '编辑' }).click();
  await page.waitForSelector('.cap-drawer');
  check('MCP 编辑抽屉表单内无重复启停开关', await page.locator('.cap-drawer .cap-switch').count() === 0 && await page.locator('#mcp-cmd').count() === 1);
  await page.screenshot({ path: path.join(shotDir, '04-mcp-drawer-1440.png') });
  await page.locator('.cap-drawer .drawer-foot .btn', { hasText: '取消' }).click();

  // 4. Tools 分域折叠 + 筛选 + 总开关
  await page.locator('.cap-tab').nth(2).click();
  await page.waitForTimeout(200);
  check('Tools 默认全部折叠', await page.locator('.tool-group-card.is-open').count() === 0);
  check('Tools 分域分组按业务分类展示（内置 + MCP）', await page.locator('.tool-group-card').count() === 5 + 3);
  await page.locator('.tool-group-head').first().click();
  check('展开分组显示三列对齐工具行', await page.locator('.tool-row').count() === 1);
  await page.locator('.seg-btn', { hasText: '高' }).click();
  check('高风险筛选自动展开命中组并显示高风险工具', await page.locator('.tool-row .risk-pill.high').count() === 1);
  await page.screenshot({ path: path.join(shotDir, '05-tools-filter-1440.png') });
  await page.locator('.seg-btn', { hasText: '全部风险' }).click();
  await page.locator('.cr164-head-actions .master-pill .cap-switch').click();
  await page.waitForTimeout(100);
  check('关闭总开关显示琥珀告警条与重新启用', await page.locator('.cap-banner.warn').isVisible());
  check('关闭总开关后 tab 计数归零 0/5', (await page.locator('.cap-tab-count').nth(2).innerText()) === '0/5');
  await page.locator('.cap-banner.warn .btn', { hasText: '重新启用' }).click();
  await page.waitForTimeout(100);
  check('重新启用后计数恢复 4/5', (await page.locator('.cap-tab-count').nth(2).innerText()) === '4/5');

  // 5. 搜索页
  await page.locator('.cap-tab').nth(3).click();
  await page.waitForTimeout(200);
  check('搜索页渲染 3 张回退流水线卡与序号徽章', await page.locator('.eng-card').count() === 3 && (await page.locator('.eng-rank').first().innerText()).trim() === '#1');
  check('搜索页底部停靠栏出现', await page.locator('.cap-dock-foot').isVisible());
  await page.locator('.cr164-head-actions .btn', { hasText: '测试全部引擎' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.eng-test-bar.ok, .eng-test-bar.fail, .eng-test-bar.skip').length === 2, null, { timeout: 8000 });
  await page.waitForTimeout(200);
  check('测试结果紧贴引擎下方显示（各引擎内联）', await page.locator('.eng-wrap .eng-test-bar').count() === 2);
  check('Bing 成功、DDG 失败内联显示', (await page.locator('.eng-wrap').first().locator('.eng-test-bar').innerText()).includes('成功') && (await page.locator('.eng-wrap').nth(1).locator('.eng-test-bar').innerText()).includes('失败'));
  await page.screenshot({ path: path.join(shotDir, '06-search-inline-1440.png') });
  await page.locator('.param-grid input[type="number"]').first().fill('35');
  await page.waitForTimeout(100);
  check('修改参数后停靠栏出现未保存提示', await page.locator('.dock-status.dirty').count() === 1);

  // 6. UI-SCROLL-001
  await page.waitForTimeout(850);
  const probe = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const el = document.querySelector('.cap-scroll');
    const rest = el.classList.contains('scrollbar-active');
    el.scrollTop = 30; el.dispatchEvent(new Event('scroll'));
    await wait(60); const active = el.classList.contains('scrollbar-active');
    await wait(400); const continuous = el.classList.contains('scrollbar-active');
    await wait(500); const hidden = el.classList.contains('scrollbar-active');
    return { rest, active, continuous, hidden, overflow: el.scrollHeight > el.clientHeight };
  });
  check('UI-SCROLL-001：主滚动区静止隐藏→滚动显现→连续保持→停止隐藏', probe.overflow && !probe.rest && probe.active && probe.continuous && !probe.hidden);

  // 7. 深色与窄屏
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.evaluate(() => { const el = document.querySelector('.cap-scroll'); if (el) el.scrollTop = 0; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, '07-search-dark-1440.png') });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  check('390px 窄屏无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.locator('.cap-tab').nth(0).click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, '08-skill-narrow-390.png') });

  const report = { task: 'CR-164 软件组件与样式验证', time: new Date().toISOString(), browser: browser.version(), viewport: '1440x900; 390x844', scope: '真实 SettingsCenter + SettingsSkill / SettingsMcp / SettingsTool / SettingsSearch + CSS；esbuild 打包、Tauri IPC 与无关设置子页由隔离 harness 替代；未验证真实 Tauri 桌面窗口与用户验收', checksPassed: checks.length, checks, pageErrors: errors };
  fs.writeFileSync('docs/Test/cr164-software-results.json', JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`CR-164 软件组件检查 ${checks.length}/${checks.length} 通过；pageErrors=${errors.length}`);
  if (errors.length) console.log(errors.slice(0, 20));
} catch (error) {
  console.error('CR164_SOFTWARE_TEST_FAILED', error);
  try { await page.screenshot({ path: path.join(shotDir, 'failure.png') }); } catch {}
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
