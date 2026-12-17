// CR-160 正式软件真实组件与交互验证：
// 1) 真实 SettingsCenter + SettingsPlugins + pluginStore（6 大代码语言插件 + 2 个知识库插件、分类筛选、下载进度与抽屉联动）
// 2) 真实 CodeArea + navigation/goto.ts + lspClient.ts + GotoPopup + EditorTabs（LSP 优先跳方法级实现与 JAR 反编译只读页签、链式跳转、Hover 签名、无插件降级、UI-SCROLL-001）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr160-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr160-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const errors = [];
const check = (name, ok) => {
  if (!ok) throw new Error('FAIL: ' + name);
  checks.push(name);
};

const harness = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setupInvoke } from '@/api';
import { ToastProvider } from '@/components/ui';
import { CodeArea } from '@/modules/editor/index.tsx';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr118-routing.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';

setupInvoke();
installScrollbarReveal();

function Harness() {
  const [settings, setSettings] = useState({ open: false, tab: 'plugins', plugin: null });
  useEffect(() => {
    const onOpen = (e) => {
      const d = e.detail || {};
      setSettings({ open: true, tab: d.tab || 'plugins', plugin: d.plugin || null });
    };
    window.addEventListener('app:open-settings', onOpen);
    return () => window.removeEventListener('app:open-settings', onOpen);
  }, []);
  window.__openPlugins = (plugin = null) => setSettings({ open: true, tab: 'plugins', plugin });
  window.__closeSettings = () => setSettings((s) => ({ ...s, open: false }));
  return (
    <ToastProvider>
      <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <CodeArea rootUri="D:/demo-polyglot" projectId="proj-demo" visible={true} />
        {settings.open && (
          <SettingsCenter
            initialTab={settings.tab}
            initialPlugin={settings.plugin}
            onOpenTab={(tab) => setSettings((s) => ({ ...s, tab }))}
            onClose={() => setSettings((s) => ({ ...s, open: false }))}
          />
        )}
      </div>
    </ToastProvider>
  );
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd, args){ return window.__cr160IPC(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen(name, cb){ return window.__cr160Listen(name, cb); }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.12'; }`,
};

const stubPlugin = {
  name: 'cr160-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr160-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr160-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelRouting|ModelProbe|Sdk|Skill|Mcp|Tool|Search)$/ }, args => ({ path: args.path, namespace: 'cr160-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr160-stub' }, args => ({ contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' }));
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
  '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-160 software verify</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>',
  'utf8',
);
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'ui/icon-sprite.svg'));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  let filePath = path.join(outDir, rel);
  if (!fs.existsSync(filePath)) filePath = path.join(root, 'public', rel);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else if (rel === 'favicon.ico') {
    res.writeHead(204);
    res.end();
  } else {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
assert.ok(edgePath, 'Edge executable required');

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = { mock: true };
  const listeners = {};
  window.__cr160Listen = async (name, cb) => {
    (listeners[name] ||= []).push(cb);
    return () => {};
  };
  window.__emitEvent = (name, payload) => {
    for (const cb of listeners[name] || []) cb({ payload });
  };
  const files = {
    'D:/demo-polyglot/PayController.java': [
      'package com.demo.pay;',
      'import org.springframework.web.client.RestTemplate;',
      'public class PayController {',
      '  private final PayService payService;',
      '  public void checkout() {',
      '    RestTemplate rt = new RestTemplate();',
      '    payService.charge("ORD-1");',
      '  }',
      '}',
      ...Array.from({ length: 50 }, (_, i) => `// line ${i + 10}`),
    ].join('\n'),
    'D:/demo-polyglot/AlipayService.java': [
      'package com.demo.pay;',
      'public class AlipayService implements PayService {',
      '  @Override public void charge(String id) {}',
      '}',
    ].join('\n'),
    'D:/demo-polyglot/OrderHandler.cs': [
      'using Microsoft.Extensions.Logging;',
      'public class OrderHandler { public void Handle() {} }',
    ].join('\n'),
  };
  const lspPlugins = [
    { id: 'lsp-java', installed: true, managed: true, phase: 'ready', version: '1.43.0', dir: 'D:/data/plugins/lsp/lsp-java', envSummary: '已检测到本机 JDK 21，仅驱动静态分析进程', error: '', progress: null },
    { id: 'lsp-dotnet', installed: false, managed: true, phase: 'missing', version: '0.16.0', dir: 'D:/data/plugins/lsp/lsp-dotnet', envSummary: '支持受管 csharp-ls 静态分析，不执行 dotnet run', error: '', progress: null },
    { id: 'lsp-web-ts', installed: true, managed: true, phase: 'ready', version: '0.2.9', dir: 'D:/data/plugins/lsp/lsp-web-ts', envSummary: '复用软件私有 Node 运行时', error: '', progress: null },
    { id: 'lsp-python', installed: false, managed: true, phase: 'missing', version: '1.23.1', dir: 'D:/data/plugins/lsp/lsp-python', envSummary: '复用软件私有 Node 运行时，无需本机 Python', error: '', progress: null },
    { id: 'lsp-web-markup', installed: true, managed: true, phase: 'ready', version: '4.10.0', dir: 'D:/data/plugins/lsp/lsp-web-markup', envSummary: '复用软件私有 Node 运行时', error: '', progress: null },
    { id: 'lsp-clangd', installed: false, managed: true, phase: 'missing', version: '19.1.6', dir: 'D:/data/plugins/lsp/lsp-clangd', envSummary: '单文件原生 clangd 静态二进制', error: '', progress: null },
  ];
  window.__cr160IPC = async (cmd, args = {}) => {
    if (cmd === 'get_setting') return null;
    if (cmd === 'fs_perf_dir_page') {
      return {
        items: Object.keys(files).map(p => ({ name: p.split('/').pop(), path: p, isDir: false, size: files[p].length })),
        nextCursor: null,
        directoryRevision: 'rev-1',
        complete: true,
      };
    }
    if (cmd === 'fs_perf_open_document') {
      const content = files[args.path] ?? '';
      return {
        docId: args.path,
        revision: 'r1',
        sizeBytes: String(content.length),
        encoding: 'utf-8',
        initialCursor: '0',
      };
    }
    if (cmd === 'fs_perf_read_window') {
      const content = files[args.docId] ?? '';
      return {
        text: content,
        nextCursor: null,
        eof: true,
        sourceStartByte: '0',
        sourceEndByte: String(content.length),
        canonicalStartByte: '0',
        canonicalEndByte: String(content.length),
        sourceHash: '0'.repeat(64),
      };
    }
    if (cmd === 'fs_perf_close_document') return null;
    if (cmd === 'fs_read_file') return files[args.path] ?? '';
    if (cmd === 'fs_list_tree') {
      return Object.keys(files).map(p => ({ name: p.split('/').pop(), path: p, isDir: false, size: files[p].length }));
    }
    if (cmd === 'kb_onlyoffice_state') return { installed: true, running: true, phase: 'ready', version: '10.0.0.169', dir: 'D:/data/office/onlyoffice', managed: true };
    if (cmd === 'kb_semantic_model_state') return { installed: true, running: false, phase: 'ready', version: 'bge-small-zh-v1.5', dir: 'D:/data/semantic/model', managed: true };
    if (cmd === 'lsp_plugins_state') return lspPlugins;
    if (cmd === 'lsp_plugin_state') return lspPlugins.find(p => p.id === args.pluginId) || { id: args.pluginId, installed: false, phase: 'missing' };
    if (cmd === 'lsp_status') {
      if (String(args.path).endsWith('.java')) {
        return { supported: true, pluginId: 'lsp-java', pluginName: 'Java (JDT.LS)', status: 'ready', progressMessage: null, progressPercent: null, supportsImplementation: true, supportsDecompile: true };
      }
      if (String(args.path).endsWith('.cs')) {
        return { supported: true, pluginId: 'lsp-dotnet', pluginName: '.NET / C#', status: 'uninstalled', progressMessage: null, progressPercent: null, supportsImplementation: true, supportsDecompile: true };
      }
      return { supported: false, pluginId: null, pluginName: null, status: 'unsupported', progressMessage: null, progressPercent: null, supportsImplementation: false, supportsDecompile: false };
    }
    if (cmd === 'lsp_sync_document' || cmd === 'lsp_shutdown_root') return null;
    if (cmd === 'lsp_navigate') {
      if (args.kind === 'implementation') {
        return {
          engineReady: true,
          pluginId: 'lsp-java',
          status: 'ready',
          message: null,
          targets: [
            {
              uri: 'file:///D:/demo-polyglot/AlipayService.java',
              path: 'D:/demo-polyglot/AlipayService.java',
              displayPath: 'AlipayService.java',
              isExternal: false,
              isDecompiled: false,
              packageLabel: null,
              line: 3,
              col: 25,
              name: 'AlipayService.charge',
              kind: 'method',
              relation: 'direct',
              preview: '@Override public void charge(String id) {}',
            },
            {
              uri: 'jdt://contents/spring-web-6.1.3.jar/org/springframework/web/client/RestTemplate.class',
              path: 'jdt://contents/spring-web-6.1.3.jar/org/springframework/web/client/RestTemplate.class',
              displayPath: 'JAR: spring-web-6.1.3.jar › RestTemplate.class',
              isExternal: true,
              isDecompiled: true,
              packageLabel: 'JAR: spring-web-6.1.3.jar',
              line: 3,
              col: 14,
              name: 'RestTemplate.class',
              kind: 'external',
              relation: 'direct',
              preview: '来自依赖包反编译 / 元数据（只读）',
            },
          ],
        };
      }
      return {
        engineReady: true,
        pluginId: 'lsp-java',
        status: 'ready',
        message: null,
        targets: [
          {
            uri: 'jdt://contents/spring-web-6.1.3.jar/org/springframework/web/client/RestTemplate.class',
            path: 'jdt://contents/spring-web-6.1.3.jar/org/springframework/web/client/RestTemplate.class',
            displayPath: 'JAR: spring-web-6.1.3.jar › RestTemplate.class',
            isExternal: true,
            isDecompiled: true,
            packageLabel: 'JAR: spring-web-6.1.3.jar',
            line: 3,
            col: 14,
            name: 'RestTemplate.class',
            kind: 'external',
            relation: null,
            preview: '来自依赖包反编译 / 元数据（只读）',
          },
        ],
      };
    }
    if (cmd === 'lsp_read_readonly_doc') {
      return {
        uri: args.docUri,
        displayName: 'RestTemplate.class',
        displayPath: 'JAR: spring-web-6.1.3.jar › RestTemplate.class',
        packageLabel: 'JAR: spring-web-6.1.3.jar',
        languageId: 'java',
        sourceKind: 'decompiled',
        readOnly: true,
        content: [
          '// Decompiled from spring-web-6.1.3.jar (read-only)',
          'package org.springframework.web.client;',
          'public class RestTemplate extends InterceptingHttpAccessor {',
          '  public void execute() {}',
          '}',
          ...Array.from({ length: 45 }, (_, i) => `// decompiled line ${i + 6}`),
        ].join('\n'),
      };
    }
    if (cmd === 'lsp_hover') {
      return {
        signature: 'void com.demo.pay.PayService.charge(String id)',
        documentation: '执行渠道扣款（LSP 静态语义摘要）',
        engineLabel: 'Java (JDT.LS)',
      };
    }
    return null;
  };
});

await page.goto(baseUrl, { waitUntil: 'load' });
await page.waitForSelector('.cda-tree-row', { timeout: 10000 });

// 1. 打开 Java 文件并验证底部 LSP 静态就绪状态条
await page.locator('.cda-tree-row', { hasText: 'PayController.java' }).dblclick();
await page.waitForSelector('.cm-content', { timeout: 8000 });
await page.waitForTimeout(250);
const statusJava = await page.locator('.cda-nav-precision').textContent();
check('Java 文件底部展示静态只读 LSP 就绪状态条', statusJava.includes('Java (JDT.LS)') && statusJava.includes('静态只读 LSP 就绪'));

// 2. 触发 Ctrl+Alt+B 弹出包含方法实现与外部 JAR 反编译目标的多目标选择器
await page.locator('.cm-content').click();
await page.keyboard.press('Control+Alt+b');
await page.waitForSelector('.cda-nav-picker', { timeout: 6000 });
const pickerText = await page.locator('.cda-nav-picker').textContent();
check('LSP 方法/类型实现选择器展示项目内方法实现与外部 JAR 反编译条目', pickerText.includes('AlipayService.charge') && pickerText.includes('RestTemplate.class') && pickerText.includes('反编译只读'));
await page.screenshot({ path: path.join(shotDir, '01-software-java-impl-picker.png') });

// 3. 点击 JAR 反编译条目，验证打开只读虚拟页签 + 底部来源条 + 不可编辑
await page.locator('.cda-nav-pick', { hasText: 'RestTemplate.class' }).click();
await page.waitForSelector('.cda-tab-readonly', { timeout: 6000 });
await page.waitForTimeout(200);
check('JAR 包内类打开带「反编译只读」徽章的只读页签', (await page.locator('.cda-tab-readonly .cda-tab-ro-badge').textContent()).includes('反编译只读'));
check('只读页签底部显示包来源条与返回来源按钮', (await page.locator('.cda-ro-bar').textContent()).includes('JAR: spring-web-6.1.3.jar'));
check('反编译只读页签正文渲染完整', (await page.locator('.cm-content').textContent()).includes('public class RestTemplate'));
await page.screenshot({ path: path.join(shotDir, '02-software-jar-readonly-tab.png') });

// 4. 验证 UI-SCROLL-001 动态显隐（实际滚动代码区 → 显示 → 停止 700ms 隐藏）
const scrollerSel = '.cm-scroller';
const beforeScroll = await page.evaluate((sel) => ({
  active: document.querySelector(sel).classList.contains('scrollbar-active'),
  w: document.querySelector(sel).clientWidth,
}), scrollerSel);
check('UI-SCROLL-001 代码区初始静止隐藏滚动条', !beforeScroll.active);
await page.evaluate((sel) => { document.querySelector(sel).scrollTop = 200; }, scrollerSel);
await page.waitForTimeout(120);
const duringScroll = await page.evaluate((sel) => ({
  active: document.querySelector(sel).classList.contains('scrollbar-active'),
  w: document.querySelector(sel).clientWidth,
}), scrollerSel);
check('UI-SCROLL-001 实际滚动显示且正文宽度不变', duringScroll.active && duringScroll.w === beforeScroll.w);
await page.waitForTimeout(850);
const afterStop = await page.evaluate((sel) => document.querySelector(sel).classList.contains('scrollbar-active'), scrollerSel);
check('UI-SCROLL-001 停止滚动 700ms 后自动隐藏', !afterStop);

// 5. 切到未装插件的 C# 文件，验证底部降级提示 + 一键直达「设置 → 插件」对应详情抽屉
await page.locator('.cda-tree-row', { hasText: 'OrderHandler.cs' }).dblclick();
await page.waitForTimeout(250);
const statusCs = await page.locator('.cda-nav-precision').textContent();
check('未安装 C# 插件时展示语法索引降级提示与「安装语言插件」入口', statusCs.includes('基于语法索引') && statusCs.includes('安装语言插件'));
await page.locator('.cda-nav-precision button', { hasText: '安装语言插件' }).click();
await page.waitForSelector('.plug-workspace', { timeout: 8000 });
await page.waitForTimeout(200);
check('点击安装入口直达设置「插件」页并自动展开 .NET / C# 详情抽屉', (await page.locator('.plug-drawer').textContent()).includes('.NET / C#'));

// 6. 验证 6 大代码语言插件 + 2 个知识库插件与分类筛选
await page.locator('.plug-drawer-head button', { hasText: '关闭' }).click();
await page.waitForTimeout(100);
check('全部类型下共展示 8 张插件卡片（2 知识库 + 6 代码语言）', (await page.locator('.plug-card').count()) === 8);
await page.locator('.plug-cat-btn', { hasText: '代码语言分析' }).click();
check('代码语言分析分类筛选展示全部 6 大语言插件', (await page.locator('.plug-card').count()) === 6);
await page.locator('.plug-cat-btn', { hasText: '文档与知识' }).click();
check('文档与知识分类保留 2 个既有插件', (await page.locator('.plug-card').count()) === 2);
await page.locator('.plug-cat-btn', { hasText: '全部类型' }).click();
await page.locator('.plug-card[data-open-detail="lsp-java"]').click();
await page.waitForTimeout(150);
check('点击 Java 插件卡片打开详情抽屉并展示静态只读环境检测信息', (await page.locator('.plug-drawer').textContent()).includes('已检测到本机 JDK 21'));
await page.screenshot({ path: path.join(shotDir, '03-software-settings-lsp-plugins.png') });

await browser.close();
server.close();
if (errors.length) console.error('PAGE ERRORS:', errors);
check('全程零未捕获页面异常', errors.length === 0);

const result = {
  version: 'CR-160-software',
  executedAt: new Date().toISOString(),
  passed: checks.length,
  failed: 0,
  errors,
  checks,
  screenshots: [
    'docs/Test/screenshots/cr160-software/01-software-java-impl-picker.png',
    'docs/Test/screenshots/cr160-software/02-software-jar-readonly-tab.png',
    'docs/Test/screenshots/cr160-software/03-software-settings-lsp-plugins.png',
  ],
};
fs.writeFileSync(path.resolve('docs/Test/cr160-software-results.json'), JSON.stringify(result, null, 2));
console.log(`CR-160 software verify PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
