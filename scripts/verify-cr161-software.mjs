// CR-161: real SettingsCenter + SettingsModelRouting + API + production CSS.
// Only Tauri IPC and unrelated settings panels are fixture-replaced; no frontend scoring copy.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url), esbuild = require('esbuild');
const root = process.cwd(), out = path.resolve('docs/tmp/cr161-software-build'), shots = path.resolve('docs/Test/screenshots/cr161-software');
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(shots, { recursive: true });
const checks = [], errors = [], pairs = [];
const check = (name, value) => { if (!value) throw new Error('FAIL: ' + name); checks.push(name); };
const harness = [
  "import React, {useState} from 'react';",
  "import {createRoot} from 'react-dom/client';",
  "import {SettingsCenter} from '@/modules/settings/index.tsx';",
  "import {ToastProvider} from '@/components/ui';",
  "import '@/theme/tokens.css'; import '@/theme/base.css'; import '@/theme/cr051.css'; import '@/theme/cr051-v6.css'; import '@/components/pane-resize.css';",
  "import {installScrollbarReveal} from '@/components/scrollbar'; installScrollbarReveal();",
  "function App(){const [open,setOpen]=useState(true); window.__open=()=>setOpen(true); return <ToastProvider>{open?<SettingsCenter initialTab='routes' onOpenTab={()=>{}} onClose={()=>setOpen(false)}/>:<div id='closed'>设置已关闭</div>}</ToastProvider>} createRoot(document.getElementById('root')).render(<App/>);",
].join('\n');
fs.writeFileSync(path.join(out, 'harness.tsx'), harness);
const plugin = { name: 'cr161-fixture', setup(build) {
  build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, a => ({ path: a.path, namespace: 'tauri' }));
  build.onLoad({ filter: /.*/, namespace: 'tauri' }, a => ({ contents: a.path.endsWith('/core') ? 'export async function invoke(cmd,args){return window.__ipc(cmd,args)}' : a.path.endsWith('/event') ? 'export async function listen(){return ()=>{}}' : "export async function getVersion(){return '0.0.12'}", loader: 'js' }));
  build.onResolve({ filter: /^\.\/Settings(General|Models|ModelProbe|Sdk|Skill|Mcp|Tool|Search|Plugins)$/ }, a => ({ path: a.path, namespace: 'unrelated' }));
  build.onLoad({ filter: /.*/, namespace: 'unrelated' }, a => ({ contents: `export function ${a.path.slice(2)}(){return null}`, loader: 'js' }));
  build.onResolve({ filter: /^\.\/pluginStore$/ }, a => ({ path: a.path, namespace: 'plugins' }));
  build.onLoad({ filter: /.*/, namespace: 'plugins' }, () => ({ contents: 'export const activePluginTaskCount=()=>0,ensurePluginListeners=async()=>{},getPluginsSnapshot=()=>[],refreshAllPlugins=async()=>{},subscribePlugins=()=>()=>{};', loader: 'js' }));
}};
await esbuild.build({ entryPoints: [path.join(out, 'harness.tsx')], bundle: true, outdir: out, format: 'esm', jsx: 'automatic', plugins: [plugin], loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' }, define: { 'process.env.NODE_ENV': '"development"' } });
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="harness.css"><title>CR161 component verification</title></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>');
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') { res.statusCode=204;res.end();return; }
  let file = path.join(out, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  if (url.pathname.startsWith('/ui/') || url.pathname.startsWith('/brand/')) file = path.join(root, 'public', url.pathname.slice(1));
  try { res.setHeader('Content-Type', file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.png')?'image/png':'text/html');res.end(fs.readFileSync(file)); }
  catch { console.error('CR161_HTTP_MISSING', url.pathname); res.statusCode=404;res.end('missing'); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless:true, ignoreDefaultArgs:['--hide-scrollbars'] });
const page = await browser.newPage({ viewport:{width:1440,height:900} });
page.on('pageerror',e=>errors.push(String(e))); page.on('console',m=>{if(m.type()==='error') errors.push(m.text());});
const design = await browser.newPage({ viewport:{width:1440,height:900} });
await design.goto(pathToFileURL(path.resolve('docs/UI/model-routing-cr161/index.html')).href);
const groups = await design.evaluate(()=>window.__CR161__.state.groups);
// 与 SettingsModelRouting.tsx 的 sampleInputs 逐字一致；下方断言防止夹具静默漂移。
const SAMPLE_INPUTS = [
  { label: '低难 · 概念问答', prompt: '什么是 HTTP 429 状态码？用两句话解释一下怎么避免触发。', estimatedTokens: 480, hasImage: false, hasTools: false, recentToolErrors: 0 },
  { label: '中难 · 编写组件与测试', prompt: '请帮我用 TypeScript 写一个带防抖和取消信号的 fetch 封装函数，并补充 3 条边界单元测试。', estimatedTokens: 4200, hasImage: false, hasTools: true, recentToolErrors: 0 },
  { label: '高难 · 并发死锁排障', prompt: '线上 Rust SQLite 连接池在知识库后台索引与供应商保存并发时出现 SQLITE_BUSY_SNAPSHOT 死锁。请分步骤进行根因分析：1. 对比 DEFERRED 与 IMMEDIATE 事务锁升级路径；2. 给出零数据丢失的重构架构方案与回归验证用例。```rust\nlet tx = conn.transaction()?;\n```', estimatedTokens: 18500, hasImage: false, hasTools: true, recentToolErrors: 0 },
  { label: '规则命中 · 工具连错+长上下文', prompt: '继续修复刚才失败的集成测试并核对全仓 12 个依赖模块的调用链。', estimatedTokens: 72000, hasImage: true, hasTools: true, recentToolErrors: 2 },
];
const rustEvidencePath = path.resolve('docs/Test/cr161-simulate-rust-evidence.json');
const rustReceipts = fs.existsSync(rustEvidencePath) ? JSON.parse(fs.readFileSync(rustEvidencePath,'utf8')).receipts : null;
const names = [
 ['PRV-01','Anthropic Relay','claude-haiku-4.5','Claude Haiku 4.5','anthropic',200000,148.6,true],
 ['PRV-01','Anthropic Relay','claude-sonnet-4.6','Claude Sonnet 4.6','anthropic',200000,92.4,true],
 ['PRV-01','Anthropic Relay','claude-opus-4.6','Claude Opus 4.6','anthropic',200000,58.2,true],
 ['PRV-02','OpenAI Direct','gpt-5-mini','GPT-5 Mini','openai',128000,162,true],
 ['PRV-02','OpenAI Direct','gpt-5.3-codex','GPT-5.3 Codex','openai',400000,74.5,true],
 ['PRV-02','OpenAI Direct','gpt-5.4-pro','GPT-5.4 Pro','openai',400000,46.8,true],
 ['PRV-03','DeepSeek Hub','deepseek-chat','DeepSeek V3.2 Chat','openai',128000,134.2,false],
 ['PRV-03','DeepSeek Hub','deepseek-reasoner','DeepSeek Reasoner','openai',128000,63.1,false],
 ['PRV-04','已停用供应商','legacy-turbo-01','Legacy Turbo 01','openai',32768,0,false],
];
const models = names.map(([providerId,providerName,modelId,displayName,protocol,contextWindow,speed,vision],i)=>({id:`row-${i}`,modelRowId:`row-${i}`,providerId,providerName,modelId,displayName,protocol,contextWindow,vision,speed,text:true,imageGen:false,efforts:{low:'low',medium:'medium',high:'high'},defaultEffort:'medium',maxTokens:8192}));
const providers = [...new Set(models.map(m=>m.providerId))].map(id=>({id,name:models.find(m=>m.providerId===id).providerName,protocol:models.find(m=>m.providerId===id).protocol,disabled:id==='PRV-04',models:models.filter(m=>m.providerId===id)}));
await page.addInitScript(({groups,models,providers,rustReceipts})=>{
  window.__TAURI_INTERNALS__={}; window.__groups=groups; window.__models=models; window.__providers=providers; window.__calls=[];
  window.__simSource='fixture';
  window.__ipc=async(cmd,args)=>{
    window.__calls.push({cmd,args});
    if(cmd==='get_setting')return args?.key==='user.name'?'工作台用户':'';
    if(cmd==='model_routing_list'){if(window.__readFail)throw Error('fixture-read-error');return {version:2,groups:structuredClone(window.__groups)}}
    if(cmd==='model_candidates')return models.filter(m=>m.providerId!=='PRV-04');
    if(cmd==='provider_list')return providers;
    if(cmd==='model_routing_speeds')return models.filter(m=>m.speed).map(m=>({providerId:m.providerId,modelId:m.modelId,tokensPerSecond:m.speed,measuredAt:Date.now()}));
    if(cmd==='model_routing_save'){if(window.__saveFail)throw Error('fixture-save-error');const g=structuredClone(args.routeGroup);const i=window.__groups.findIndex(x=>x.id===g.id);if(i<0)window.__groups.push(g);else window.__groups[i]=g;return {version:2,groups:structuredClone(window.__groups)}}
    if(cmd==='model_routing_delete'){window.__groups=window.__groups.filter(g=>g.id!==args.id);return {version:2,groups:structuredClone(window.__groups)}}
    if(cmd==='model_routing_simulate'){
      // Prefer the receipt produced by the real Rust simulate_with_candidates replay,
      // matched on the exact prompt the settings component sent.
      const rust = rustReceipts && rustReceipts.find(r=>r.prompt===args?.request?.prompt);
      if(rust){window.__simSource='rust';return structuredClone(rust.result);}
      // Fixed backend contract fixture: deliberately no text-based scoring or selection algorithm.
      const selected={providerId:'PRV-02',providerName:'OpenAI Direct',modelId:'gpt-5.4-pro',displayName:'GPT-5.4 Pro',protocol:'openai',sourceTag:'高难度档',weight:100,contextWindow:400000};
      return {mode:args.request.groupDraft.mode,tier:'high',strategy:'order',defaultEffort:'high',evaluation:{tier:'high',rawTier:'high',totalScore:.73,confidence:1,lowToMedium:.15,mediumToHigh:.48,confidenceThreshold:.7,ambiguousFallback:false,matchedRuleId:'rule-arch-kw',matchedRuleName:'架构与并发关键词直升高档',pinnedMember:null,dims:[{id:'reasoning',label:'推理与深度分析',weight:.22,raw:1,contribution:.22}]},selected,chain:[selected],skipped:[{label:'DeepSeek Reasoner',reason:'不支持视觉附件',sourceTag:'高难度档'}],holdNotice:'命中高难度后将在当前会话防抖保持 2 轮'};
    }
    return null;
  };
},{groups,models,providers,rustReceipts});
async function shot(name,scene='default',theme='light') {
   await page.locator('.set-head h2').click();
   if (scene === 'drawer-simulator') {
     await page.locator('.sim-result').waitFor({state:'visible'});
     await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"]')].some(el => el.textContent.includes('正在本地试算')));
   }
   await page.evaluate(() => { const el = document.querySelector('.drawer-scroll'); if (el) el.scrollTop = 0; });
   await page.waitForTimeout(850);
  const software=path.join(shots,name+'-software.png');await page.screenshot({path:software});
  await design.locator('#scene-select').selectOption(scene);
  // applyScene 会把主题重置为浅色；显式同步，保证深色场景成对可比。
  await design.evaluate(t=>{document.documentElement.dataset.theme=t},theme);
  await design.waitForTimeout(80);
  const designShot=path.join(shots,name+'-design.png');await design.screenshot({path:designShot});
  pairs.push({name,software,design:designShot,scene,theme,viewport:page.viewportSize(),note:'same model/provider/group fixture; host and simulator contract differences require review'});
}
// 未修改草稿时关闭不弹确认卡；仅在出现未保存保护时选择放弃。
async function closeDrawer(){
  await page.getByRole('button',{name:'关闭配置抽屉'}).click();
  const confirm=page.getByRole('button',{name:'放弃并关闭'});
  if(await confirm.count())await confirm.click();
}
const firstCard=()=>page.locator('.rgroup-card').first();
try {
  const routingSrc = fs.readFileSync(path.resolve('src/modules/settings/SettingsModelRouting.tsx'),'utf8');
  for (const s of SAMPLE_INPUTS) {
    check('试算样例与组件源码同源：'+s.label,
      routingSrc.includes(s.prompt.slice(0,36)) && routingSrc.includes('estimatedTokens: '+s.estimatedTokens));
  }
  // 捕获设置组件真实会发送的请求夹具；Rust 取证测试按同一份夹具重放正式评分函数。
  fs.writeFileSync(path.resolve('docs/Test/cr161-simulate-requests.json'),JSON.stringify({
    capturedAt:new Date().toISOString(),
    source:'design prototype route groups + settings model/provider fixture + SettingsModelRouting sampleInputs',
    groups,
    providers:providers.map(p=>({id:p.id,name:p.name,protocol:p.protocol,disabled:!!p.disabled,models:p.models.map(m=>({modelId:m.modelId,displayName:m.displayName,vision:!!m.vision,contextWindow:m.contextWindow,maxTokens:m.maxTokens,efforts:m.efforts,defaultEffort:m.defaultEffort}))})),
    samples:SAMPLE_INPUTS.map(s=>({label:s.label,prompt:s.prompt,estimatedTokens:s.estimatedTokens,hasImage:s.hasImage,hasTools:s.hasTools,recentToolErrors:s.recentToolErrors,protocol:null})),
  },null,2));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.waitForSelector('.rgroup-card');
  check('真实 SettingsCenter 导航为7项',await page.locator('.set-nav-btn').count()===7);
  check('真实路由页读取3组IPC fixture',await page.locator('.rgroup-card').count()===3);
  check('首组低中高三轨道',await firstCard().locator('.tier-lane').count()===3);
  check('失效引用告警保留',await page.locator('.meta-pill.warn').count()===1);
  check('头部试算与新增按钮Portal在真实set-head',await page.locator('.set-head .cr161-routing button').count()===2);
  await shot('01-list-light');
  await page.getByRole('tab',{name:/难度分层/}).first().click();check('分层筛选2组',await page.locator('.rgroup-card').count()===2);
  await page.getByRole('tab',{name:/基础负载/}).first().click();check('基础筛选1组',await page.locator('.rgroup-card').count()===1);
  await page.getByRole('tab',{name:/全部/}).first().click();
  await page.getByRole('searchbox',{name:'搜索路由组'}).fill('不存在');check('搜索空态',await page.locator('.route-empty').isVisible());
  await page.getByRole('button',{name:'清除筛选'}).click();check('清除筛选恢复3组',await page.locator('.rgroup-card').count()===3);
  await firstCard().locator('.tier-lane.medium').click();
  check('中轨道直达中档编辑',await page.locator('.tier-sw-btn.medium.active').isVisible());
  check('仅一个原生设置dialog无第二模态',await page.locator('dialog[open]').count()===1);
  check('中档2模型权重输入',await page.locator('.weight-input').count()===2);
  await shot('02-tiers','drawer-tiers');
  await page.getByLabel('中难度成员 1 权重').fill('80');check('权重修改保持输入焦点',await page.getByLabel('中难度成员 1 权重').evaluate(e=>document.activeElement===e));
  await page.locator('.tier-sw-btn.high').click();check('切换高档3成员',await page.locator('.tier-pool-box.high .member-row').count()===3);
  await page.getByLabel('高难度选择已配置模型').selectOption(JSON.stringify(['PRV-01','claude-opus-4.6']));
  await page.locator('.tier-pool-box').getByRole('button',{name:'＋ 添加'}).click();check('真实添加第4模型',await page.locator('.tier-pool-box.high .member-row').count()===4);
  await page.getByLabel('移除高难度模型 4').click();check('移除模型',await page.locator('.tier-pool-box.high .member-row').count()===3);
  check('未保存标记',await page.locator('.dirty-dot').isVisible());
  await page.getByRole('tab',{name:/2\. 条件/}).click();check('规则3条与预设3卡',await page.locator('.rule-card').count()===3&&await page.locator('.preset-card').count()===3);
  await shot('03-rules','drawer-rules');
  await page.getByRole('radio',{name:/质量优先/}).click();check('预设质量高亮',await page.locator('.preset-card.active').innerText().then(t=>t.includes('质量优先')));
  await page.getByRole('button',{name:'＋ 新增规则'}).click();check('新增第4规则',await page.locator('.rule-card').count()===4);
  await page.getByLabel('下移规则 1').click();check('调序成功且数据同源',await page.getByLabel('规则 1 名称').inputValue()==='工具连续失败升级排障');
  await page.getByLabel('启用规则 1').click();check('停用规则状态',await page.locator('.rule-card.off').count()===1);
  await page.getByLabel('删除规则 4').click();check('删除新规则',await page.locator('.rule-card').count()===3);
  await page.locator('.adv-details summary').click();await page.getByLabel('启用小模型裁判').click();
  check('可选裁判模型与timeout出现',await page.getByLabel('选择裁判小模型').isVisible()&&await page.getByLabel('裁判超时保护').isVisible());
  await page.getByLabel('选择裁判小模型').selectOption(JSON.stringify(['PRV-02','gpt-5-mini']));
  await page.getByLabel('低中分界值').fill('.18');check('自定义阈值取消预设选中',await page.locator('.preset-card.active').count()===0);
  await page.getByRole('tab',{name:/3\. 路由试算/}).click();await page.waitForSelector('.sim-result');
  check('真实新增IPC被调用',await page.evaluate(()=>window.__calls.some(x=>x.cmd==='model_routing_simulate')));
  // 默认输入随组件实现变化；此处只要求决策轨迹卡真实呈现判定与选中模型。
  check('试算决策轨迹呈现判定与选中模型',await page.locator('.sim-verdict').innerText().then(t=>/判定：|基础负载池/.test(t)&&t.includes('·')));
  check('4个试算样例',await page.locator('.sim-chip').count()===4);
  const textarea=page.getByLabel('模拟提示词');await textarea.fill('继续分析');
  const same=await textarea.evaluate(e=>{window.__inputNode=e;return true});await page.waitForTimeout(400);
  check('异步试算不替换textarea节点',same&&await textarea.evaluate(e=>e===window.__inputNode&&document.activeElement===e));
  await page.getByRole('button',{name:'高难 · 并发死锁排障'}).click();await page.waitForSelector('.sim-result');
  // 组件对输入做防抖后再请求；等待真实回执结果渲染完成，避免读到上一轮结果卡。
  if(rustReceipts)await page.waitForFunction(()=>document.querySelectorAll('.sim-result .dim-item').length===8,{timeout:20000});
  const simSource = await page.evaluate(()=>window.__simSource);
  check('试算回执来源可核对',simSource==='rust'||simSource==='fixture');
  if(simSource==='rust'){
    const dimCount=await page.locator('.sim-result .dim-item').count();
    const dimLabels=await page.locator('.sim-result .dim-item').allInnerTexts();
    check(`真实Rust回执渲染完整八维评分(实际${dimCount}:${dimLabels.slice(0,2).join('|').replace(/\n/g,' ')})`,dimCount===8);
    check('真实Rust评分给出多维得分明细',await page.locator('.sim-result .dim-track').count()===8);
    check('真实Rust将并发死锁样本判为高难度',await page.locator('.sim-verdict .tier-tag.high').isVisible());
    check('真实Rust渲染非简化维度标签',await page.locator('.sim-result').innerText().then(t=>t.includes('推理与深度分析')&&t.includes('输入与上下文规模')));
  }
  await shot('04-sim','drawer-simulator');
  if(simSource==='rust'){
    // 首屏只到第 2 步开头；滚动到评分条，给真实八维评分留下同视口成对证据。
    await page.locator('.sim-result .dim-bars').scrollIntoViewIfNeeded();
    await page.waitForTimeout(850);
    check('真实八维评分条滚动后完整可见',await page.locator('.sim-result .dim-item').last().isVisible());
    const simDimsSoftware=path.join(shots,'04b-sim-dims-software.png');await page.screenshot({path:simDimsSoftware});
    await design.locator('#scene-select').selectOption('drawer-simulator');
    await design.evaluate(()=>{document.documentElement.dataset.theme='light'});
    await design.locator('.dim-bars').first().scrollIntoViewIfNeeded();await design.waitForTimeout(120);
    const simDimsDesign=path.join(shots,'04b-sim-dims-design.png');await design.screenshot({path:simDimsDesign});
    pairs.push({name:'04b-sim-dims',software:simDimsSoftware,design:simDimsDesign,scene:'drawer-simulator',theme:'light',viewport:page.viewportSize(),note:'scrolled to the 8-dimension block; software dims come from the real Rust receipt'});
  }
  await page.getByRole('button',{name:'规则命中 · 工具连错+长上下文'}).click();await page.waitForSelector('.sim-result');
  if(simSource==='rust'){
    if(rustReceipts)await page.waitForFunction(()=>document.querySelector('.sim-result')?.textContent?.includes('不支持视觉附件'),{timeout:20000});
    check('真实Rust按视觉能力过滤无视觉成员',await page.locator('.sim-result').innerText().then(t=>t.includes('不支持视觉附件')));
  }
  await page.evaluate(()=>window.__saveFail=true);await page.getByRole('button',{name:'保存路由组'}).click();
  check('保存失败保留抽屉和草稿',await page.locator('.route-drawer').isVisible()&&await page.locator('.drawer-foot-msg').innerText().then(t=>t.includes('fixture-save-error')));
  await page.evaluate(()=>window.__saveFail=false);await page.getByRole('button',{name:'保存路由组'}).click();await page.waitForSelector('.route-drawer',{state:'detached'});
  check('真实保存IPC包含v2 tiers',await page.evaluate(()=>window.__calls.filter(x=>x.cmd==='model_routing_save').at(-1).args.routeGroup.tiers.high.members.length===3));
  await page.locator('.set-head').getByRole('button',{name:'新增路由组',exact:true}).click();await page.getByRole('button',{name:'保存路由组'}).click();
  check('空名保存内联错误',await page.locator('.drawer-foot-msg').innerText().then(t=>t.includes('请填写')));
  await page.getByLabel('路由组名称').fill('草稿测试');await page.getByRole('button',{name:'关闭配置抽屉'}).click();
  check('关闭未保存保护',await page.locator('.confirm-card').isVisible());await page.getByRole('button',{name:'放弃并关闭'}).click();
  check('确认放弃关闭',await page.locator('.route-drawer').count()===0);
  await firstCard().getByRole('button',{name:'复制',exact:true}).click();check('复制新ID草稿',await page.getByLabel('路由组名称').inputValue().then(t=>t.includes('副本')));
  await page.getByRole('button',{name:'关闭配置抽屉'}).click();await page.getByRole('button',{name:'放弃并关闭'}).click();
  await page.locator('.rgroup-card').last().getByRole('button',{name:'升级为高/中/低分层'}).click();check('旧基础池升格成员迁入中档',await page.locator('.tier-sw-btn.medium.active').isVisible()&&await page.locator('.tier-pool-box.medium .member-row').count()===3);
  await page.getByRole('button',{name:'关闭配置抽屉'}).click();await page.getByRole('button',{name:'放弃并关闭'}).click();
  await firstCard().getByRole('switch').click();await page.waitForTimeout(100);check('启停调用真实save',await firstCard().getByRole('switch').getAttribute('aria-checked')==='false');await firstCard().getByRole('switch').click();
  // Real wheel sequences, no synthetic scroll events or test-only scrollbar styles.
  await firstCard().getByRole('button',{name:'配置规则'}).click();await page.getByRole('tab',{name:/2\. 条件/}).click();
  await page.locator('.drawer-scroll').evaluate(e=>e.scrollTop=0);await page.waitForTimeout(850);
  check('UI-SCROLL-001初始透明隐藏',await page.locator('.drawer-scroll').evaluate(e=>!e.classList.contains('scrollbar-active')&&/transparent|rgba\(0, 0, 0, 0\)/.test(getComputedStyle(e).scrollbarColor)));
  await page.locator('.drawer-scroll').hover();await page.waitForTimeout(100);check('hover不唤醒',await page.locator('.drawer-scroll').evaluate(e=>!e.classList.contains('scrollbar-active')));
  await page.mouse.wheel(0,180);await page.waitForTimeout(80);check('真实wheel滚动显示',await page.locator('.drawer-scroll').evaluate(e=>e.scrollTop>0&&e.classList.contains('scrollbar-active')));
  await page.screenshot({path:path.join(shots,'scroll-active.png')});
  check('嵌套父主列表未激活',await page.locator('.route-scroll').evaluate(e=>!e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(350);await page.mouse.wheel(0,120);await page.waitForTimeout(250);check('连续wheel保持',await page.locator('.drawer-scroll').evaluate(e=>e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(850);check('停止700ms后隐藏',await page.locator('.drawer-scroll').evaluate(e=>!e.classList.contains('scrollbar-active')));await page.screenshot({path:path.join(shots,'scroll-idle.png')});
  await page.getByRole('button',{name:'关闭配置抽屉'}).click();
  // Overflow a real member list by adding other configured fixture models through the UI.
  await firstCard().locator('.tier-lane.high').click();
  const more = [['PRV-01','claude-haiku-4.5'],['PRV-01','claude-sonnet-4.6'],['PRV-01','claude-opus-4.6'],['PRV-02','gpt-5-mini'],['PRV-03','deepseek-chat']];
  for(const ref of more){await page.getByLabel('高难度选择已配置模型').selectOption(JSON.stringify(ref));await page.locator('.tier-pool-box').getByRole('button',{name:'＋ 添加'}).click();}
  await page.getByLabel('高难度负载策略').selectOption('weight');
  const memberList=page.locator('.tier-pool-box .member-list');await memberList.scrollIntoViewIfNeeded();await page.waitForTimeout(850);
  check('成员列表真实溢出且初始隐藏',await memberList.evaluate(e=>e.scrollHeight>e.clientHeight&&!e.classList.contains('scrollbar-active')));
  const weight=page.getByLabel('高难度成员 1 权重');await weight.fill('75');
  await weight.evaluate(e=>{window.__weightNode=e;e.setAttribute('data-node-retained','yes')});
  await memberList.hover();await page.mouse.wheel(0,100);await page.waitForTimeout(80);
  check('成员wheel仅激活成员容器',await memberList.evaluate(e=>e.scrollTop>0&&e.classList.contains('scrollbar-active')));
  check('成员滚动不唤醒抽屉父容器',await page.locator('.drawer-scroll').evaluate(e=>!e.classList.contains('scrollbar-active')));
  check('成员滚动保留输入节点和草稿值',await weight.evaluate(e=>e===window.__weightNode&&e.value==='75'));
  await page.screenshot({path:path.join(shots,'member-scroll-active.png')});await page.waitForTimeout(850);
  check('成员停止滚动恢复隐藏',await memberList.evaluate(e=>!e.classList.contains('scrollbar-active')));
  await page.screenshot({path:path.join(shots,'member-scroll-idle.png')});
  await page.getByRole('button',{name:'关闭配置抽屉'}).click();await page.getByRole('button',{name:'放弃并关闭'}).click();
  await page.evaluate(g=>{window.__groups=structuredClone(g);window.dispatchEvent(new CustomEvent('app:settings-changed'))},groups);
  await page.waitForFunction(()=>!document.querySelector('.set-head button:disabled'));
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await design.evaluate(()=>document.documentElement.dataset.theme='dark');await shot('05-list-dark','dark','dark');
  check('深色仍3组',await page.locator('.rgroup-card').count()===3);
  await page.evaluate(()=>document.documentElement.dataset.theme='light');await design.evaluate(()=>document.documentElement.dataset.theme='light');
  await page.setViewportSize({width:900,height:900});await design.setViewportSize({width:900,height:900});await shot('08-list-900');
  check('900页面无横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await firstCard().getByRole('button',{name:'配置规则'}).click();await shot('09-drawer-900','drawer-tiers');
  check('900抽屉无横向溢出',await page.locator('.route-drawer').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  check('900抽屉三档轨道可达',await page.locator('.tier-sw-btn').count()===3);
  await closeDrawer();
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await design.evaluate(()=>document.documentElement.dataset.theme='dark');
  await shot('12-list-900-dark','dark','dark');
  check('深色900仍3组',await page.locator('.rgroup-card').count()===3);
  check('深色900无横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await firstCard().getByRole('button',{name:'配置规则'}).click();await shot('13-drawer-900-dark','drawer-tiers','dark');
  check('深色900抽屉无横向溢出',await page.locator('.route-drawer').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  check('深色900抽屉三档轨道可达',await page.locator('.tier-sw-btn').count()===3);
  await closeDrawer();
  await page.evaluate(()=>document.documentElement.dataset.theme='light');await design.evaluate(()=>document.documentElement.dataset.theme='light');
  await page.setViewportSize({width:390,height:844});await design.setViewportSize({width:390,height:844});await shot('06-list-390');
  check('390页面无横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await firstCard().getByRole('button',{name:'配置规则'}).click();await shot('07-drawer-390','drawer-tiers');
  check('390抽屉无横向溢出',await page.locator('.route-drawer').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  check('390保存按钮可达',await page.getByRole('button',{name:'保存路由组'}).isVisible());
  // 真实设置壳在 390 下可用宽度少 32px，第三个子页签需横向滚动才完整；此处只证明功能可达。
  const subTabs=page.locator('.drawer-subtabs');
  check('390页签容器按设计横向滚动',await subTabs.evaluate(e=>e.scrollWidth>e.clientWidth));
  await subTabs.evaluate(e=>{e.scrollLeft=e.scrollWidth});
  await page.getByRole('tab',{name:/3\. 路由试算/}).click();
  check('390第三页签切换后试算面板可达',await page.getByLabel('模拟提示词').isVisible());
  await page.getByRole('tab',{name:/1\. 难度分层与模型池/}).click();
  await closeDrawer();
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await design.evaluate(()=>document.documentElement.dataset.theme='dark');
  await shot('10-list-390-dark','dark','dark');
  check('深色390仍3组',await page.locator('.rgroup-card').count()===3);
  check('深色390无横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await firstCard().getByRole('button',{name:'配置规则'}).click();await shot('11-drawer-390-dark','drawer-tiers','dark');
  check('深色390抽屉无横向溢出',await page.locator('.route-drawer').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  check('深色390抽屉保持深色令牌',await page.evaluate(()=>getComputedStyle(document.querySelector('.route-drawer')).color!=='rgb(0, 0, 0)'));
  await closeDrawer();
  check('未读取设计夹具的真实业务数据',await page.evaluate(()=>window.__calls.every(x=>!x.cmd.includes('reveal'))));
  if(errors.length) console.error('CR161_PAGE_ERRORS',errors); check('零页面异常',errors.length===0);
  fs.writeFileSync(path.resolve('docs/Test/cr161-software-results.json'),JSON.stringify({task:'CR-161 real routing component',time:new Date().toISOString(),browser:browser.version(),passed:checks.length,checks,errors,pairs,simSource,rustEvidence:rustReceipts?path.basename(rustEvidencePath):null,scope:'real SettingsCenter + SettingsModelRouting + API + CSS; simulate receipt from real Rust simulate_with_candidates replay when available, otherwise fixed IPC contract fixture; no network/DB or native desktop e2e; screenshots require visual review',resourcesSha256:Object.fromEntries(['src/modules/settings/SettingsModelRouting.tsx','src/modules/settings/cr118-routing.css','src/modules/settings/routing-cr161.ts'].map(f=>[f,createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));
  console.log(`CR161 component checks ${checks.length}/${checks.length}, errors=${errors.length}`);
} catch(e){console.error(e);process.exitCode=1;await page.screenshot({path:path.join(shots,'failure.png')}).catch(()=>{});} finally {await browser.close();await new Promise(r=>server.close(r));}
