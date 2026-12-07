import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const out = resolve('docs/Test/cr136-v2.1-browser');
mkdirSync(out, { recursive: true });
const folder = mkdtempSync(join(tmpdir(), 'cr136-v2-browser-'));
const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from './src/store/app';
import { ToastProvider } from './src/components/ui';
import { installScrollbarReveal } from './src/components/scrollbar';
import { OrchestrationPanel } from './src/modules/orchestration/OrchestrationPanel';
import { flowTemplate } from './src/modules/orchestration/templates';
import './src/theme/tokens.css';
import './src/theme/base.css';
 window.__fixture.models = [
   { providerId:'fixture', providerName:'合成供应商', modelRowId:'m', modelId:'fixture-model', displayName:'演示模型', protocol:'anthropic', defaultEffort:'', efforts:{low:'low',high:'high'} },
   { providerId:'fixture', providerName:'合成供应商', modelRowId:'n', modelId:'no-effort', displayName:'无可配置档位', protocol:'anthropic', defaultEffort:'', efforts:{} }
 ];
const paired = new URLSearchParams(location.search).has('design-match');
if(paired) window.__fixture.models.unshift({ providerId:'', providerName:'', modelRowId:'codex', modelId:'Codex 默认（已登记）', displayName:'Codex 默认（已登记）', protocol:'openai', defaultEffort:'', efforts:{low:'low',high:'high'} });
window.__fixture.clis = [{ id:'claude', name:'Claude', enabled:true, installState:'installed' },...(paired?[{id:'codex',name:'Codex',enabled:true,installState:'installed'}]:[])];
window.__fixture.definition = flowTemplate('reverse', window.__fixture.models, window.__fixture.clis, ['claude']);
if(paired) { const map=window.__fixture.definition.nodes.find(node=>node.id==='map'); Object.assign(map.config,{cli:'codex',providerId:'',model:'Codex 默认（已登记）',description:'按目录、入口和依赖建立业务域分组；只读清单，不改文件。',prompt:'调研 \`src-tauri\` 与 \`src\` 的目录、入口和依赖关系，按业务域整理模块地图。只做调研，不改文件；保留原始路径，列出证据路径和不确定项。'}); }
installScrollbarReveal();
createRoot(document.getElementById('root')).render(<AppProvider><ToastProvider><OrchestrationPanel project={{id:'fixture',kind:'code',name:'AI_Delelovelop',rootUri:'D:/fixture'}} /></ToastProvider></AppProvider>);
`;
await build({ stdin: { contents: harness, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, outfile: join(folder, 'app.js'), platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' } });
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><header style="height:56px;padding:16px;box-sizing:border-box">栖造 NestCraft · 编排交互验证 · 合成 IPC</header><div id="root" style="height:calc(100dvh - 56px)"></div><script type="module" src="/app.js"></script></body></html>';
const server = createServer((request, response) => {
  const route = new URL(request.url, 'http://localhost').pathname;
  if (route === '/') { response.setHeader('Content-Type','text/html; charset=utf-8'); return response.end(html); }
  const file = route.startsWith('/ui/') ? resolve(`public${route}`) : join(folder, route.slice(1));
  if (!existsSync(file)) { response.statusCode = 404; return response.end(); }
  response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'image/svg+xml');
  response.end(readFileSync(file));
});
await new Promise(done => server.listen(0,'127.0.0.1',done));
const browser = await chromium.launch({ executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true, ignoreDefaultArgs:['--hide-scrollbars'] });
const page = await browser.newPage({ viewport:{width:1280,height:900} });
const errors = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(() => {
  const fixture = window.__fixture = { definition:null, name:'源码逆向 · 需求候选', revision:1, published:false, calls:[] };
  const detail = () => ({ id:'f', projectId:'fixture', scope:'code', name:fixture.name, description:'合成 IPC', revision:fixture.revision, enabled:false, publishedVersionId:fixture.published ? 'v1' : null, versionNo:fixture.published ? 1 : null, trigger:'manual', cron:null, nextRuns:[], lastStatus:null, lastStartedAt:null, updatedAt:0, direction:'reverse', definition:fixture.definition, publishedDefinition:fixture.published ? fixture.definition : null, draftPlanHash:'fixture-hash', publishedPlanHash:fixture.published ? 'fixture-hash' : null });
  window.__TAURI_INTERNALS__ = { transformCallback:()=>1, unregisterCallback:()=>{}, invoke: async (name,args={}) => {
    fixture.calls.push(name);
    if(name==='orchestration_flow_list') return [detail()];
    if(name==='orchestration_flow_get') return detail();
    if(name==='orchestration_capabilities') return {authorized:true,root:'D:/fixture',scope:'code',reasons:[],reviewClis:['claude'],note:''};
    if(name==='model_candidates') return fixture.models;
    if(name==='sdk_cli_candidates') return fixture.clis;
    if(name==='orchestration_files') return [];
    if(name==='orchestration_flow_validate') return [];
    if(name==='orchestration_flow_save') { fixture.definition=args.input.definition; fixture.name=args.input.name; fixture.revision++; return detail(); }
    if(name==='orchestration_flow_publish') { fixture.published=true; return detail(); }
    if(name==='orchestration_plan_prepare') return {projectId:'fixture',flowId:'f',direction:'reverse',planHash:'fixture-hash',publishedVersionId:'v1',versionNo:1,executors:[{nodeId:'map',title:'模块地图',kind:'exec',cli:'claude',providerId:'fixture',model:'fixture-model',effort:fixture.definition.nodes.find(node=>node.id==='map').config.effort,permission:'plan'}],sourceScope:{manifestHash:'scope-hash',fileCount:1284,totalBytes:4096,excludedDirs:['docs','node_modules'],truncated:false},blockers:[]};
    if(name==='get_theme') return 'light';
    if(name.startsWith('plugin:event')) return 1;
    return null;
  } };
});
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log('PASS',name); };
const shot = async name => { await page.waitForTimeout(260); await page.screenshot({path:join(out,`${name}.png`)}); };
const close = async () => page.getByRole('button',{name:'取消',exact:true}).last().click();
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForSelector('[data-node-id="map"]');
  check('v2 单一画布，无常驻属性面板',await page.locator('.orch-inspector').count()===0);
  check('默认逆向流程节点和端点均可见',await page.locator('.orch-flow-node').count()===10);
  await shot('01-canvas-light-1280');
  await page.locator('[data-node-id="map"]').click();
  await page.waitForSelector('.orch-config-drawer[open]');
  const before = await page.locator('#orch-node-title').inputValue();
  const effort = page.locator('#orch-effort');
  check('执行核心区可选等级，流程设置默认折叠',await effort.locator('option').count()===3 && !(await page.locator('#orch-permission').isVisible()));
  await effort.selectOption('high');
  await page.locator('#orch-node-title').fill('未保存修改');
  await close();
  check('取消不更新画布标题',!(await page.locator('[data-node-id="map"]').innerText()).includes('未保存修改'));
  await page.locator('[data-node-id="map"]').click();
  check('取消后恢复标题和原等级',await page.locator('#orch-node-title').inputValue()===before && (await effort.inputValue())==='');
  await shot('02-execution-drawer-light-1280');
  await page.locator('#orch-model').selectOption(JSON.stringify(['fixture','no-effort']));
  check('没有可用档位时只显示不指定',await effort.locator('option').count()===1 && (await effort.inputValue())==='');
  await page.locator('#orch-model').selectOption(JSON.stringify(['fixture','fixture-model']));
  await effort.selectOption('high');
  await page.locator('.orch-execution-advanced summary').click();
  check('仍可展开权限和文件控制',await page.locator('#orch-permission').isVisible());
  await shot('02b-execution-controls-light-1280');
  await page.locator('.orch-execution-advanced summary').click();
  await page.locator('.orch-normalize-btn').click();
  await page.locator('.orch-prompt-review').scrollIntoViewIfNeeded();
  await shot('03-prompt-compare-light-1280');
  const prompt = await page.locator('#orch-prompt').inputValue();
  await page.getByRole('button',{name:'采用候选',exact:true}).click();
  check('采用候选只写入抽屉草稿',(await page.locator('#orch-prompt').inputValue()).includes('【目标】'));
  await page.getByRole('button',{name:'撤销本次规范',exact:true}).click();
  check('撤销恢复原稿',await page.locator('#orch-prompt').inputValue()===prompt);
  await page.locator('#orch-node-title').fill('模块地图已复核');
  await page.getByRole('button',{name:'保存节点',exact:true}).click();
  await page.waitForSelector('.orch-config-drawer',{state:'detached'});
  check('保存后更新画布并使确认失效',(await page.locator('[data-node-id="map"]').innerText()).includes('模块地图已复核') && (await page.locator('.orch-plan-status').innerText()).includes('未确认'));
  await page.locator('.orch-flow-insert').first().click();
  await page.waitForSelector('.orch-add-menu[open]');
  check('连线加号显示六种节点类型',await page.locator('.orch-add-types>button').count()===6);
  await shot('04-node-menu-light-1280');
  await page.locator('.orch-add-types>.type-system').click();
  await page.waitForSelector('#orch-system-action');
  check('插入系统步骤并打开配置',await page.locator('.orch-flow-node').count()===11);
  await close();
  await page.locator('[data-node-id="split"]').click();
  await page.getByRole('button',{name:'＋ 添加分支',exact:true}).click();
  await page.getByRole('button',{name:'保存节点',exact:true}).click();
  await page.waitForSelector('.orch-config-drawer',{state:'detached'});
  check('第三条分支生成执行节点',await page.locator('.orch-flow-node').count()===12);
  for (const id of ['review','merge','scope','approve']) { await page.locator(`[data-node-id="${id}"]`).click(); await page.waitForSelector('.orch-config-drawer[open]'); await shot(`05-${id}-drawer-light-1280`); await close(); }
  await page.locator('.orch-canvas-bar').getByRole('button',{name:'发布',exact:true}).click();
  await page.waitForTimeout(180);
  await page.getByRole('button',{name:'确认计划',exact:true}).click();
  await page.waitForSelector('.orch-send-confirm');
  check('确认计划后独立显示源码发送同意',await page.locator('.orch-send-consent input').count()===1 && !(await page.getByRole('button',{name:'开始逆向',exact:true}).isEnabled()));
  check('确认摘要显示已保存的思考等级',/claude \/ fixture-model \/ high/.test(await page.locator('.orch-send-targets').innerText()));
  await shot('06-confirmed-source-consent-light-1280');
  await page.locator('.orch-send-consent input').check();
  check('源码同意后开始按钮才启用',await page.getByRole('button',{name:'开始逆向',exact:true}).isEnabled());
  check('编辑、发布与确认不启动新旧执行链',await page.evaluate(()=>!window.__fixture.calls.some(name=>['orchestration_run_now','reverse_analysis_start','reverse_analysis_preview'].includes(name))));
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{ document.documentElement.dataset.theme='dark'; });
  await page.locator('[data-node-id="map"]').click();
  await page.waitForSelector('.orch-config-drawer[open]');
  check('390px 抽屉全屏且无横向溢出',await page.locator('.orch-config-drawer').evaluate(element=>Math.round(element.getBoundingClientRect().width))===390 && await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await shot('07-execution-drawer-dark-390');
  const drawer = page.locator('.orch-drawer-body');
  const promptBox = page.locator('#orch-prompt');
  const active = target => target.evaluate(element=>element.classList.contains('scrollbar-active'));
  const longPrompt = '固定长提示词用于核对编辑。\n'.repeat(45);
  await promptBox.fill(longPrompt);
  await promptBox.evaluate(element=>{ element.setSelectionRange(1,3); element.scrollTop=0; });
  await page.waitForTimeout(760);
  check('静止和编辑聚焦不显示滚动条',!(await active(drawer)) && !(await active(promptBox)));
  await promptBox.evaluate(element=>{ element.scrollTop=65; });
  await page.waitForTimeout(100);
  check('嵌套编辑滚动不唤醒抽屉',await active(promptBox) && !(await active(drawer)));
  await shot('08-prompt-scrolling-dark-390');
  await promptBox.evaluate(element=>{ element.scrollTop=130; });
  await page.waitForTimeout(420);
  check('连续滚动延迟隐藏且不改变选区',await active(promptBox) && await promptBox.evaluate(element=>element.selectionStart===1 && element.selectionEnd===3));
  await page.waitForTimeout(350);
  check('停止后隐藏并保持焦点与文本',!(await active(promptBox)) && await promptBox.evaluate((element, expected)=>element===document.activeElement && element.value===expected,longPrompt));
  await shot('09-prompt-idle-dark-390');
  await page.setViewportSize({width:1280,height:900});
  await page.goto(`http://127.0.0.1:${server.address().port}/?design-match`);
  await page.waitForSelector('[data-node-id="map"]');
  await page.locator('[data-node-id="map"]').click();
  await page.waitForSelector('.orch-config-drawer[open]');
  await shot('10-paired-execution-drawer-light-1280');
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{ document.documentElement.dataset.theme='dark'; });
  await shot('11-paired-execution-drawer-dark-390');
  const errorsAfter = errors;
  assert.deepEqual(errorsAfter,[],'浏览器不应出现运行异常');
  const screenshots = readdirSync(out).filter(name=>name.endsWith('.png') && name !== '99-failure.png');
  writeFileSync(join(out,'results.json'),JSON.stringify({checks,screenshots,errors},null,2));
  console.log(JSON.stringify({checks:checks.length,errors:errors.length,screenshots:screenshots.length},null,2));
} catch(error) {
  console.error(error);
  await shot('99-failure').catch(()=>{});
  writeFileSync(join(out,'results.json'),JSON.stringify({checks,errors:errors.length?errors:[String(error.stack??error)]},null,2));
  process.exitCode=1;
} finally { await browser.close(); server.close(); }
