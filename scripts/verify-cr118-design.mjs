// UI-CR118-v1 设计稿检查：隔离浏览器，仅操作合成内存夹具。
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const out = resolve('docs/Test/screenshots/cr118-design');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'cr118-design-'));
const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
let socket, seq = 0;
const pending = new Map();
const results = { version: 'UI-CR118-v1', checks: [], screenshots: [], errors: [] };
const check = (name, pass, detail = null) => { results.checks.push({ name, pass, detail }); if (!pass) throw new Error(`${name}：${JSON.stringify(detail)}`); };
async function waitFor(fn, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { if (await fn()) return; } catch {} await delay(80); }
  throw new Error('等待页面条件超时');
}
async function cdp(method, params = {}) {
  const id = ++seq;
  socket.send(JSON.stringify({ id, method, params }));
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP超时：${method}`)); }, 60000);
    pending.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
  });
}
async function js(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本异常');
  return result.result.value;
}
async function shot(name) {
  const image = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const path = join(out, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, 'base64'));
  results.screenshots.push(path);
}
try {
  const activePortPath = join(profile, 'DevToolsActivePort');
  await waitFor(async () => { try { return (await readFile(activePortPath, 'utf8')).trim().length > 0; } catch { return false; } });
  const [port, browserPath] = (await readFile(activePortPath, 'utf8')).trim().split(/\r?\n/);
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  socket = new WebSocket(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  socket.addEventListener('message', event => { const message = JSON.parse(event.data); if (message.id && pending.has(message.id)) { const done = pending.get(message.id); pending.delete(message.id); done(message); } });
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  await cdp('Page.enable'); await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `${pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href}?design=model-routing` });
  await waitFor(() => js('!!window.CR118 && !!window.Screens && !!document.querySelector(".routing-page")'));
  const initial = await js(`({title:document.querySelector('.set-head h2')?.textContent,nav:[...document.querySelectorAll('.set-nav-list .s-item')].map(x=>x.textContent.trim()),empty:!!document.querySelector('.routing-page .empty')})`);
  check('设置入口与空态', initial.title === '模型路由' && initial.nav.includes('模型管理') && initial.nav.indexOf('模型路由') === initial.nav.indexOf('模型管理') + 1 && initial.empty, initial);
  await shot('01-empty-light');
  await js(`document.querySelector('[data-routing="new"]').click()`);
  await js(`(()=>{const i=document.querySelector('[data-route-field="name"]');i.value='会话稳定组';i.dispatchEvent(new Event('input',{bubbles:true}));const s=document.querySelector('[data-route-field="strategy"]');s.value='speed';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const options = await js(`(()=>{const s=document.querySelector('#routing-model');return [...s.options].map(o=>({value:o.value,text:o.textContent.trim(),disabled:o.disabled}))})()`);
  check('只选择模型管理的既有文本模型', options.length > 1 && options.slice(1).every(o => o.value && o.text.includes('·')), options);
  await js(`(()=>{const s=document.querySelector('#routing-model');s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-routing="add"]').click()})()`);
  await shot('02-editor-speed-light');
  const editor = await js(`({strategy:document.querySelector('[data-route-field="strategy"]')?.value,note:document.querySelector('#routing-rule-note')?.textContent,members:document.querySelectorAll('.routing-member').length,ruleLabels:[...document.querySelectorAll('[data-route-field="strategy"] option')].map(x=>x.textContent)})`);
  check('流速规则和成员编辑器', editor.strategy === 'speed' && editor.members === 1 && editor.ruleLabels.length === 3 && editor.note.includes('token/s'), editor);
  await js(`document.querySelector('[data-routing="save"]').click()`);
  const saved = await js(`({groups:CR118.state.groups.map(g=>({id:g.id,name:g.name,strategy:g.strategy,members:g.members.length})),routeProvider:UI.D.ai.modelCatalog.providers.find(p=>p.routeGroup),listText:document.querySelector('.routing-page').innerText})`);
  check('组保存及模型选择器路由组虚拟供应商', saved.groups.length === 1 && saved.groups[0].name === '会话稳定组' && saved.routeProvider?.name === '路由组' && saved.routeProvider.models[0].name === '会话稳定组', saved);
  await shot('03-saved-list-light');
  await js(`document.querySelector('.settings-close').click();UI.openWindow('project','PRJ-1042','预约服务');UI.store.aiOpen=true;UI.store.projectTab='requirements';UI.render()`);
  await js(`document.querySelector('#ai-anchor-model')?.click()`);
  await delay(150);
  const popupCheck = await js(`(()=>{const row=[...document.querySelectorAll('.model-providers .provider-row')].find(x=>x.textContent.includes('路由组'));return{row:!!row}})()`);
  check('AI 模型浮层展示独立路由组供应商', popupCheck.row, popupCheck);
  await shot('04-model-picker-route');
  await js(`document.querySelector('.model-providers .provider-row[data-name="路由组"]')?.click()`);
  const routeRows = await js(`({providers:[...document.querySelectorAll('.model-providers .provider-row')].map(x=>x.textContent.trim()),models:[...document.querySelectorAll('.model-list .model-row')].map(x=>x.textContent.trim())})`);
  check('路由组供应商列出已保存组', routeRows.providers.some(x=>x.includes('路由组')) && routeRows.models.some(x=>x.includes('会话稳定组')), routeRows);
  await shot('05-model-picker-groups');
  await js(`document.documentElement.dataset.theme='dark';`);
  await shot('06-model-picker-dark');
  await js(`document.documentElement.dataset.theme='light';Screens.openSettings('routes');document.querySelector('[data-routing="edit"]').click()`);
  const selectionPreserved = await js(`({name:document.querySelector('[data-route-field="name"]')?.value,members:document.querySelectorAll('.routing-member').length,hasScroll:document.querySelector('.set-scroll').scrollHeight>=document.querySelector('.set-scroll').clientHeight})`);
  check('返回编辑保留组字段与成员', selectionPreserved.name === '会话稳定组' && selectionPreserved.members === 1, selectionPreserved);
  results.environment = { date: new Date().toISOString(), chrome: (await cdp('Browser.getVersion')).product, viewport: '1440x900', profile: profile, browserDevtools: browserPath };
} catch (error) {
  results.errors.push(String(error?.stack || error));
} finally {
  try { if (socket?.readyState === WebSocket.OPEN) socket.close(); } catch {}
  try { chrome.kill(); } catch {}
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
  if (results.errors.length || results.checks.some(x => !x.pass)) process.exitCode = 1;
}
