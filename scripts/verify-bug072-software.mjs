// BUG-072 正式前端导航接线验证（真实 CodeArea + lspClient/goto + 合成 IPC）：
// 1) 含 Java 构建标记的项目挂载编码区时调用 lsp_prewarm；
// 2) Ctrl+左键点击注解 "@" 与注解名时，lsp_navigate 收到的是点击原位置（不再预偏移）；
// 3) 返回 jdt 只读页签可正常打开；4) 全程零页面异常。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const outDir = path.resolve('docs/tmp/bug072-software-build');
const shotDir = path.resolve('docs/Test/screenshots/bug072-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const errors = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { setupInvoke } from '@/api';
import { ToastProvider } from '@/components/ui';
import { CodeArea } from '@/modules/editor/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/components/pane-resize.css';

setupInvoke();

function Harness() {
  return (
    <ToastProvider>
      <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <CodeArea rootUri="D:/demo-java" projectId="proj-bug072" visible={true} />
      </div>
    </ToastProvider>
  );
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd, args){ return window.__bug072IPC(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.19'; }`,
};
const stubPlugin = {
  name: 'bug072-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'bug072-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'bug072-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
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
fs.writeFileSync(path.join(outDir, 'index.html'),
  '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>BUG-072 software verify</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'ui/icon-sprite.svg'));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(outDir, rel);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else if (rel === 'favicon.ico') {
    res.writeHead(204);
    res.end();
  } else { res.writeHead(404); res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
assert.ok(edgePath, 'Edge executable required');
const browser = await chromium.launch({ executablePath: edgePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = { mock: true };
  window.__calls = [];
  const files = {
    'D:/demo-java/Demo.java': [
      'package demo;',
      '',
      '@MyAnno',
      'public class Demo {',
      '  @MyAnno',
      '  public void run() {}',
      '}',
    ].join('\n'),
    'D:/demo-java/MyAnno.java': [
      'package demo;',
      'public @interface MyAnno {}',
    ].join('\n'),
  };
  window.__bug072IPC = async (cmd, args = {}) => {
    window.__calls.push({ cmd, args });
    if (cmd === 'get_setting') return null;
    if (cmd === 'lsp_prewarm') return true;
    if (cmd === 'fs_perf_dir_page') {
      return { items: Object.keys(files).map(p => ({ name: p.split('/').pop(), path: p, isDir: false, size: files[p].length })), nextCursor: null, directoryRevision: 'rev-1', complete: true };
    }
    if (cmd === 'fs_perf_open_document') return { docId: args.path, revision: 'r1', sizeBytes: String((files[args.path] ?? '').length), encoding: 'utf-8', initialCursor: '0' };
    if (cmd === 'fs_perf_read_window') {
      const content = files[args.docId] ?? '';
      return { text: content, nextCursor: null, eof: true, sourceStartByte: '0', sourceEndByte: String(content.length), canonicalStartByte: '0', canonicalEndByte: String(content.length), sourceHash: '0'.repeat(64) };
    }
    if (cmd === 'fs_perf_close_document') return null;
    if (cmd === 'fs_read_file') return files[args.path] ?? '';
    if (cmd === 'fs_list_tree') return [];
    if (cmd === 'lsp_plugins_state') return [];
    if (cmd === 'lsp_plugin_state') return { id: 'lsp-java', installed: true, managed: true, phase: 'ready', version: '1.43.0', dir: 'D:/data/plugins/lsp/lsp-java', envSummary: '', error: '', progress: null };
    if (cmd === 'lsp_status') return { supported: true, pluginId: 'lsp-java', pluginName: 'Java (JDT.LS)', status: 'ready', progressMessage: null, progressPercent: null, supportsImplementation: true, supportsDecompile: true };
    if (cmd === 'lsp_sync_document' || cmd === 'lsp_shutdown_root') return null;
    if (cmd === 'lsp_navigate') {
      return {
        engineReady: true, pluginId: 'lsp-java', status: 'ready', message: null,
        targets: [{
          uri: 'file:///D:/demo-java/MyAnno.java', path: 'D:/demo-java/MyAnno.java', displayPath: 'MyAnno.java',
          isExternal: false, isDecompiled: false, packageLabel: null, line: 2, col: 18, name: 'MyAnno', kind: 'annotation', relation: null, preview: 'public @interface MyAnno {}',
        }],
      };
    }
    if (cmd === 'lsp_hover') return null;
    return null;
  };
});

await page.goto(baseUrl, { waitUntil: 'load' });
await page.waitForSelector('.cda-tree-row', { timeout: 10000 });
await page.waitForTimeout(200);

// 1) 挂载编码区时预热
const prewarm = await page.evaluate(() => window.__calls.filter(c => c.cmd === 'lsp_prewarm'));
check('挂载含 Java 构建标记的项目时调用 lsp_prewarm', prewarm.length >= 1 && prewarm[0].args.rootUri === 'D:/demo-java');

// 2) 打开 Demo.java
await page.locator('.cda-tree-row', { hasText: 'Demo.java' }).dblclick();
await page.waitForSelector('.cm-content', { timeout: 8000 });
await page.waitForTimeout(300);

const charPoint = async (lineIndex, charIndex) => page.evaluate(({ lineIndex, charIndex }) => {
  const line = document.querySelectorAll('.cm-content .cm-line')[lineIndex];
  if (!line) return null;
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let remaining = charIndex;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.textContent.length;
    if (remaining < len) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.setEnd(node, remaining + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, text: node.textContent.slice(remaining, remaining + 1) };
    }
    remaining -= len;
  }
  return null;
}, { lineIndex, charIndex });

const ctrlClick = async (pt) => {
  await page.keyboard.down('Control');
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Control');
  await page.waitForTimeout(450);
};

// 点击第 3 行 "@MyAnno" 的 '@'
const atPoint = await charPoint(2, 0);
check('定位到注解 @ 字符', Boolean(atPoint) && atPoint.text === '@');
await ctrlClick(atPoint);
let navCalls = await page.evaluate(() => window.__calls.filter(c => c.cmd === 'lsp_navigate'));
check('点击 @ 触发 lsp_navigate 并传入原位置（line=2, character=0）', navCalls.length >= 1 && navCalls[0].args.line === 2 && navCalls[0].args.character === 0);
check('导航目标 MyAnno.java 成功打开为当前页签', (await page.locator('.cda-tab', { hasText: 'MyAnno.java' }).count()) >= 1);
check('导航请求携带 definition 与当前文档路径', navCalls[0].args.kind === 'definition' && navCalls[0].args.docPath === 'D:/demo-java/Demo.java');
await page.screenshot({ path: path.join(shotDir, '01-at-sign-jump.png') });

// 回到 Demo.java 再点注解名 'M'
await page.locator('.cda-tab', { hasText: 'Demo.java' }).click();
await page.waitForTimeout(250);
const namePoint = await charPoint(2, 1);
check('定位到注解名首字符 M', Boolean(namePoint) && namePoint.text === 'M');
await ctrlClick(namePoint);
navCalls = await page.evaluate(() => window.__calls.filter(c => c.cmd === 'lsp_navigate'));
check('点击注解名同样传入原位置（line=2, character=1），未偏移到其它列', navCalls.length >= 2 && navCalls[1].args.line === 2 && navCalls[1].args.character === 1);
await page.screenshot({ path: path.join(shotDir, '02-name-jump.png') });

await browser.close();
server.close();
if (errors.length) console.error('PAGE ERRORS:', errors);
check('全程零未捕获页面异常', errors.length === 0);

const result = {
  version: 'BUG-072-software',
  executedAt: new Date().toISOString(),
  passed: checks.length,
  failed: 0,
  errors,
  checks,
  screenshots: [
    'docs/Test/screenshots/bug072-software/01-at-sign-jump.png',
    'docs/Test/screenshots/bug072-software/02-name-jump.png',
  ],
};
fs.writeFileSync(path.resolve('docs/Test/bug072-software-results.json'), JSON.stringify(result, null, 2));
console.log(`BUG-072 software verify PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
