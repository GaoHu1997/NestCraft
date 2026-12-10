import { deepStrictEqual, ok } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const profile = await mkdtemp(join(tmpdir(), 'cr145-chrome-'));
const output = resolve(process.env.CR145_SHOTS ?? 'docs/Test/screenshots/cr145');
await mkdir(output, { recursive: true });
const chrome = spawn(process.env.CHROME_EXE ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore', windowsHide: true });
let socket, server;
try {
  let port;
  for (let n = 0; n < 80 && !port; n++) {
    try { port = +(await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await delay(75); }
  }
  ok(port, 'Chrome 启动失败');
  const [page] = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(row => row.type === 'page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  const errors = [];
  let sequence = 0;
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.exception?.description ?? event.params.exceptionDetails.text);
    pending.get(event.id)?.(event);
  };
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const cdp = (method, params = {}) => new Promise((done, fail) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); fail(Error(`${method} 超时`)); }, 10000);
    pending.set(id, event => { clearTimeout(timer); pending.delete(id); event.error ? fail(Error(event.error.message)) : done(event.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    for (let n = 0; n < 120; n++) { if (await js(expression)) return; await delay(30); }
    throw Error(`条件未出现：${expression}`);
  };
  const shot = async (name, selector) => {
    await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const clip = selector ? await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, scale: 1}; })()`) : undefined;
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
    await writeFile(join(output, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const viewport = (width, height) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  const entry = pathToFileURL(resolve('docs/UI/仿真原型UI.html'));
  entry.searchParams.set('design', 'chat-worktree');
  const open = async (theme, layout) => {
    entry.searchParams.set('theme', theme); entry.searchParams.set('layout', layout);
    await cdp('Page.navigate', { url: entry.href });
    await until(`location.pathname.endsWith('/worktree-chat/index.html') && document.readyState === 'complete' && document.documentElement.dataset.theme === '${theme}'`);
  };
  const scenario = name => js(`(() => { const s = document.getElementById('scenario'); s.value = '${name}'; s.dispatchEvent(new Event('change')); })()`);
  const read = () => js(`(() => { const q = k => document.getElementById(k); return [q('worktree').checked,q('worktree').disabled,q('option').hidden,q('status').hidden?'':q('status').textContent,q('location').hidden?'':q('location').textContent]; })()`);
  await viewport(1440, 900);
  await open('light', 'workbench');
  deepStrictEqual(await read(), [false, false, false, '', '']);
  const draft = '请保留这段草稿';
  await js(`document.getElementById('prompt').value = '${draft}'; document.getElementById('worktree').click()`);
  deepStrictEqual(await read(), [true, false, false, '首发创建', '']);
  await shot('design-wide-light-draft', '.ai-hat');
  await js(`document.getElementById('worktree').click()`);
  deepStrictEqual(await read(), [false, false, false, '', '']);
  deepStrictEqual(await js(`document.getElementById('prompt').value`), draft);
  await js(`document.getElementById('worktree').click(); document.getElementById('send').click()`);
  deepStrictEqual(await read(), [true, true, false, '准备中…', '']);
  await shot('design-wide-light-creating', '.ai-hat');
  await until("document.getElementById('location').textContent === '工作目录' && !document.getElementById('location').hidden");
  deepStrictEqual(await read(), [true, true, false, '', '工作目录']);
  await shot('design-wide-light-ready', '.ai-hat');
  await js(`document.getElementById('location').click()`);
  ok(await js(`document.getElementById('notice').textContent.includes('已复制')`));
  await scenario('failed');
  await js(`document.getElementById('send').click()`);
  await until("!document.getElementById('feedback').hidden");
  deepStrictEqual(await read(), [true, false, false, '首发创建', '']);
  deepStrictEqual(await js(`document.getElementById('prompt').value`), '请检查当前工作区。');
  await shot('design-wide-light-failed');
  for (const [name, expected] of [['used', [false,true,false,'','']], ['unavailable', [false,true,false,'','']], ['unsupported', [false,true,true,'','']]]) {
    await scenario(name); deepStrictEqual(await read(), expected, name);
    await shot(`design-wide-light-${name}`, '.ai-hat');
  }
  await viewport(390, 844);
  await open('dark', 'sidebar');
  await scenario('missing');
  deepStrictEqual(await read(), [true, true, false, '', '目录失效']);
  await js(`document.getElementById('send').click()`);
  deepStrictEqual(await js(`document.getElementById('prompt').value`), '请检查当前工作区。');
  ok(await js(`document.getElementById('feedback').textContent.includes('恢复原目录')`));
  ok(await js(`document.documentElement.scrollWidth === innerWidth`));
  await shot('design-narrow-dark-missing', '.ai-hat');
  await scenario('ready');
  await shot('design-narrow-dark-ready', '.ai-hat');
  await scenario('local');
  await js(`document.getElementById('branch').click()`);
  const wheel = async (selector, deltaY) => {
    const { x, y } = await js(`(() => {const r = document.querySelector('${selector}').getBoundingClientRect(); return {x: r.x + 20, y: r.y + 40};})()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaY, deltaX: 0 });
  };
  await shot('design-scroll-initial');
  await wheel('#branches', 70);
  await until("document.getElementById('branches').scrollTop > 0");
  await shot('design-scroll-active');
  await wheel('#branches', 90);
  await until("document.getElementById('branches').scrollTop > 70");
  await shot('design-scroll-continuous');
  await delay(760);
  await shot('design-scroll-stopped');
  await viewport(1440, 900);
  await cdp('Page.navigate', { url: pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href });
  await until("document.readyState === 'complete' && !!window.AIPanel && !!window.CR079 && !!window.UI");
  await js(`UI.openWindow('project', 'PRJ-1042', '预约服务'); UI.store.aiOpen = true; UI.render(); AIPanel.newSession()`);
  await until(`!!document.querySelector('[data-act="ai-worktree"]:enabled')`);
  await js(`document.querySelector('[data-act="ai-worktree"]').click()`);
  await until(`document.querySelector('.ai-hat-worktree-status')?.textContent === '首发创建'`);
  await js(`UI.store.aiInput = '请检查当前工作区。'; AIPanel.send()`);
  await until(`document.querySelector('.ai-hat-worktree-status')?.textContent === '准备中…'`);
  await until(`!!document.querySelector('[data-act="ai-worktree-location"]')`);
  await js(`AIPanel.newSession()`);
  await until(`document.querySelector('[data-act="ai-worktree"]')?.checked === false`);
  deepStrictEqual(errors, []);
  console.log('UI-CR145-v1：首发、切换、成功、失败、失效、不可用、窄深与长分支列表通过；默认入口也复查了首发和新会话隔离。');
  if (process.env.CR145_SOFTWARE === '1') {
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: ['scripts/cr145-worktree-harness.tsx'], bundle: true, format: 'esm', platform: 'browser',
      target: 'chrome105', jsx: 'automatic', outdir: output, write: false, alias: { '@': resolve('src') }, logLevel: 'warning',
    });
    const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).contents;
    const publicRoot = resolve('public');
    server = createServer(async (req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/') return res.writeHead(200, {'content-type':'text/html; charset=utf-8'}).end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
      if (path === '/fixture.css') return res.writeHead(200, {'content-type':'text/css; charset=utf-8'}).end(css);
      if (path === '/fixture.js') return res.writeHead(200, {'content-type':'text/javascript; charset=utf-8'}).end(script);
      const target = resolve(publicRoot, `.${decodeURIComponent(path)}`);
      if (!target.startsWith(`${publicRoot}${process.platform === 'win32' ? '\\' : '/'}`)) return res.writeHead(403).end();
      const file = await readFile(target).catch(() => null);
      if (!file) return res.writeHead(404).end();
      const type = path.endsWith('.json') ? 'application/json' : path.endsWith('.png') ? 'image/png' : path.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
      return res.writeHead(200, {'content-type': type}).end(file);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${server.address().port}/?preview=design`;
    const checkbox = '.chat-hat-worktree input';
    const locationButton = '.chat-hat-worktree-location';
    const textArea = 'textarea.chat-ta';
    const ready = async (url) => {
      await cdp('Page.navigate', { url });
      try { await until(`!!document.querySelector('${checkbox}:enabled')`); }
      catch (error) {
        console.error('正式组件初始化状态', JSON.stringify({errors, state: await js('({body:document.body.innerText.slice(0,2500),text:document.querySelector(".chat-hat")?.outerHTML})')}));
        throw error;
      }
    };
    const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const type = async text => {
      await js(`document.querySelector('${textArea}').focus()`);
      await cdp('Input.insertText', { text });
    };
    const selectWorktree = async () => {
      await click(checkbox);
      await until(`document.querySelector('.chat-hat-worktree-status')?.textContent === '首发创建' && !!document.querySelector('${checkbox}:enabled')`);
    };
    const send = () => click('.chat-composer button[aria-label="发送"]');
    const planText = '请检查当前工作区。';
    await viewport(1440, 900);
    await ready(base);
    await type(planText);
    await selectWorktree();
    deepStrictEqual(await js(`document.querySelector('${textArea}').value`), planText);
    await shot('software-wide-light-draft', '.chat-hat');
    await click(checkbox);
    await until(`document.querySelector('${checkbox}')?.checked === false && !!document.querySelector('${checkbox}:enabled')`);
    await selectWorktree();
    await js('worktreeProbe.failNext()');
    await send();
    await until(`document.querySelector('.chat-hat-worktree-status')?.textContent === '准备中…'`);
    await shot('software-wide-light-creating', '.chat-hat');
    await until(`document.body.textContent.includes('无法创建 Worktree') && !!document.querySelector('${checkbox}:enabled')`);
    deepStrictEqual(await js(`document.querySelector('${textArea}').value`), planText);
    await shot('software-wide-light-failed');
    await send();
    await until(`document.querySelector('${locationButton}')?.textContent === '工作目录'`);
    deepStrictEqual(await js(`worktreeProbe.operations.map(operation => operation.expected)`), [true, true]);
    ok(await js(`document.querySelector('${checkbox}').disabled && document.querySelector('${locationButton}').title.includes('4fa8c21')`));
    await shot('software-wide-light-ready', '.chat-hat');

    await viewport(390, 844);
    await ready(`${base}&theme=dark&sidebar=1`);
    await click('.chat-hat-branch');
    await until(`!!document.querySelector('.chat-hat-branch-menu')`);
    await shot('software-scroll-initial');
    await wheel('.chat-hat-branch-menu', 70);
    await until(`document.querySelector('.chat-hat-branch-menu').scrollTop > 0`);
    await shot('software-scroll-active');
    await wheel('.chat-hat-branch-menu', 90);
    await until(`document.querySelector('.chat-hat-branch-menu').scrollTop > 70`);
    await shot('software-scroll-continuous');
    await delay(760);
    await shot('software-scroll-stopped');
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });
    await until(`!document.querySelector('.chat-hat-branch-menu') && document.activeElement.matches('.chat-hat-branch')`);
    await selectWorktree();
    await type(planText);
    await send();
    await until(`document.querySelector('${locationButton}')?.textContent === '工作目录'`);
    await shot('software-narrow-dark-ready', '.chat-hat');
    const sidebarSession = await js('worktreeProbe.currentId');
    await js(`worktreeProbe.setMissing(${JSON.stringify(sidebarSession)})`);
    await type('请保留本次草稿');
    await send();
    await until(`document.querySelector('${locationButton}')?.textContent === '目录失效'`);
    deepStrictEqual(await js(`document.querySelector('${textArea}').value`), '请保留本次草稿');
    ok(await js(`document.documentElement.scrollWidth === innerWidth`));
    await shot('software-narrow-dark-missing', '.chat-hat');
    deepStrictEqual(errors, []);
    console.log('正式 React 会话组件：已验证选择及撤销、失败重试与草稿、工作区期待值、窄栏失效状态和滚动。IPC 为隔离夹具。');
  }
} finally {
  socket?.close();
  chrome.kill();
  server?.close();
}
