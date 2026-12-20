import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=resolve('.'),output=resolve(process.env.CR146_OUTPUT??resolve(tmpdir(),'cr146-software-v1.2'));await mkdir(output,{recursive:true});
const assets=new Map();
for(const [name,source] of [['fixture','scripts/cr146-software-harness.tsx'],['integration','scripts/cr145-worktree-harness.tsx']]){
  const bundle=await build({entryPoints:[source],bundle:true,format:'esm',platform:'browser',target:'chrome105',jsx:'automatic',outdir:output,write:false,alias:{'@':resolve('src')},logLevel:'warning'});
  for(const file of bundle.outputFiles)assets.set(`/${name}${extname(file.path)}`,file.contents);
  assets.set(`/${name}.html`,Buffer.from(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${name}.css"><div id="root"></div><script type="module" src="/${name}.js"></script></html>`));
}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server=createServer(async(req,res)=>{
  try{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=resolve(root,`.${name.startsWith('/brand/')||name.startsWith('/ui/')?'/public'+name:name}`);
    if(!file.startsWith(root+'\\')&&!file.startsWith(root+'/'))throw Error('outside');
    const body=assets.get(name)??await readFile(file);res.writeHead(200,{'Content-Type':types[extname(name)]??'application/octet-stream','Cache-Control':'no-store'}).end(body);
  }catch{res.writeHead(404).end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));const base=`http://127.0.0.1:${server.address().port}`;
if(process.env.CR146_PREVIEW==='1'){console.log(`CR146正式组件预览 ${base}/fixture.html?width=372&theme=dark&stats=large&scenario=ready`);await new Promise(()=>{});}
const {chromium}=await import(pathToFileURL('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs').href);
const browser=await chromium.launch({headless:true,channel:'chrome',ignoreDefaultArgs:['--hide-scrollbars']});
const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],checks=[];
let failure=null;
page.on('pageerror',e=>errors.push(e.message));
const shot=async(name,locator)=>{await(locator??page).screenshot({path:resolve(output,`${name}.png`)});};
const frame=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
const scene=async value=>{await page.evaluate(v=>window.cr146Probe.setScene(v),value);await frame();};
const stats=async value=>{await page.evaluate(v=>window.cr146Probe.setSample(v),value);await frame();};
const geometry=()=>page.evaluate(()=>{
  const r=s=>document.querySelector(s)?.getBoundingClientRect(),ws=r('.chat-workspace'),card=r('.chat-composer'),input=r('textarea.chat-ta'),bar=r('.chat-stats');
  const boxes=[...document.querySelectorAll('.chat-stat-btn')].map(el=>el.getBoundingClientRect());
  return{workspaceInCard:Boolean(ws&&card&&ws.top>=card.top-1&&ws.bottom<=card.bottom+1),
    workspaceFirst:document.querySelector('.chat-composer')?.firstElementChild===document.querySelector('.chat-workspace'),
    workspaceBeforeInput:Boolean(ws&&input&&ws.bottom<=input.top),bottom:!bar||Boolean(card&&bar.top>=card.bottom),overflow:document.documentElement.scrollWidth>innerWidth,
    statsCount:boxes.length,fontsize:[...document.querySelectorAll('.chat-stat-btn')].map(el=>getComputedStyle(el).fontSize),
    fits:boxes.every(b=>b.left>=card.left-2&&b.right<=card.right+2),rows:new Set(boxes.map(b=>Math.round(b.top))).size,
    overlap:boxes.some((a,i)=>boxes.some((b,j)=>i!==j&&a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top))};
});
const popup=()=>page.locator('.chat-config-pop[data-chat-positioned=true]');
const checkPopup=async()=>{const r=await popup().boundingBox();assert(r&&r.x>=0&&r.x+r.width<=page.viewportSize().width+1);assert.equal(await popup().count(),1);};
const expectedGroups={full:['session','tokens','context'],partial:['session','tokens','context'],large:['session','tokens','context'],empty:[],zero:['session','tokens','context'],sessionOnly:['session'],tokensOnly:['tokens'],contextOnly:['context'],metadataOnly:[]};
try{
  await page.goto(`${base}/fixture.html?width=372`);await page.getByRole('button',{name:'工作区：本地'}).waitFor();
  const text=page.getByRole('textbox',{name:'描述',exact:false}).or(page.locator('textarea.chat-ta'));await page.locator('textarea.chat-ta').fill('保留当前草稿');
  await page.getByRole('button',{name:'工作区：本地'}).click();await page.getByRole('menuitemradio',{name:/工作树/}).click();
  await page.getByRole('button',{name:'工作区：工作树'}).waitFor();assert.equal(await page.locator('textarea.chat-ta').inputValue(),'保留当前草稿');
  await page.getByRole('button',{name:'工作区：工作树'}).click();await page.getByRole('menuitemradio',{name:/本地/}).click();
  assert.equal(await page.locator('textarea.chat-ta').inputValue(),'保留当前草稿');checks.push('模式选择和撤销保留草稿');
  for(const theme of ['light','dark'])for(const width of [320,372,480,620,1100]){
    await page.setViewportSize({width:width===1100?1440:Math.max(width+24,390),height:900});
    await page.goto(`${base}/fixture.html?width=${width}&theme=${theme}`);await page.locator('.chat-workspace').waitFor();await frame();await page.evaluate(color=>document.documentElement.dataset.theme=color,theme);
    for(const sample of Object.keys(expectedGroups)){
      await stats(sample);const g=await geometry();assert(g.workspaceInCard&&g.workspaceFirst&&g.workspaceBeforeInput&&g.bottom&&!g.overflow&&!g.overlap&&g.fits,JSON.stringify({theme,width,sample,g}));
      assert.deepEqual(await page.locator('.chat-stats .chat-stat-btn').evaluateAll(els=>els.map(el=>el.dataset.chatOverlayTrigger)),expectedGroups[sample]);assert(g.fontsize.every(s=>s==='11px'));
      assert.equal(await page.locator('.chat-stats').count(),expectedGroups[sample].length?1:0);
      if(width===320&&sample==='large')assert(g.rows>1);
      if(sample==='partial')assert((await page.locator('.chat-stats').innerText()).includes('已知 7K tok'));
      if(sample==='zero'){
        assert((await page.getByRole('button',{name:'会话统计',exact:true}).innerText()).includes('0 轮 0 步 · 0 tok/s'));
        assert((await page.getByRole('button',{name:'Token 用量',exact:true}).innerText()).includes('0 tok'));
        assert((await page.getByRole('button',{name:'上下文用量',exact:true}).innerText()).includes('0%'));
      }
    }
    if(width===1100){await stats('full');await shot(`pair-${theme}-1100-local`,page.locator('.chat-composer-wrap'));}
    await stats('large');await scene('ready');await shot(`pair-${theme}-${width}-software`,page.locator('.chat-composer-wrap'));
    if(width<=372){await page.getByRole('button',{name:'工作区：工作树'}).click();await checkPopup();assert((await popup().innerText()).includes('60182b07'));await page.getByRole('button',{name:'复制路径',exact:true}).click();assert((await page.evaluate(()=>window.cr146Probe.copy)).includes('60182b07'));}
  }
  checks.push('UI-CR166-v1.1卡内首行工作区与输入区有序，浅深五宽度无溢出');
  checks.push('完整／部分／长值／空／零及各单已知组／仅元数据共九类统计，11px字号和整组换行保持');
  await page.setViewportSize({width:390,height:844});await page.goto(`${base}/fixture.html?width=320&theme=dark&stats=large&scenario=ready`);
  await frame();await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await page.getByRole('button',{name:'工作区：工作树'}).click();assert.equal(await page.locator('.chat-workspace-choice:disabled').count(),2);
  for(const name of ['会话统计','Token 用量','上下文用量']){
    await page.getByRole('button',{name,exact:true}).click();await checkPopup();assert.equal(await page.locator('[data-chat-overlay="workspace"]').count(),0);
    await page.keyboard.press('Escape');assert(await page.getByRole('button',{name,exact:true}).evaluate(el=>document.activeElement===el));
  }
  checks.push('工作区和统计弹层互斥、边界正确、Escape回焦');
  await scene('creating');assert(await page.getByRole('button',{name:'工作区：工作树'}).isDisabled());assert.equal(await page.locator('.chat-workspace-state').innerText(),'正在创建…');
  await scene('missing');await page.locator('textarea.chat-ta').fill('失效时保留');await page.getByRole('button',{name:'发送',exact:true}).click();assert.equal(await page.locator('textarea.chat-ta').inputValue(),'失效时保留');
  await scene('used');await page.getByRole('button',{name:'工作区：本地'}).click();assert.equal(await page.locator('.chat-workspace-choice:disabled').count(),2);await page.keyboard.press('Escape');
  await scene('unavailable');assert.equal(await page.locator('.chat-workspace-repository').count(),0);await page.getByRole('button',{name:'工作区：本地'}).click();assert((await popup().innerText()).includes('Git 提交'));await page.keyboard.press('Escape');
  await scene('unsupported');
  assert.equal(await page.locator('.chat-workspace').count(),1);
  assert.equal(await page.getByRole('button',{name:/工作区：/}).count(),0);
  const capability=page.getByRole('button',{name:'当前能力状态'});await capability.waitFor();
  await capability.click();await page.getByTestId('chat-capability-popover').waitFor();await page.keyboard.press('Escape');
  assert.equal(await page.locator('.chat-stats .chat-stat-btn').count(),3);
  checks.push('创建中锁定、失效保草稿、历史／无提交禁止切换、非编码保留能力入口及统计');
  await scene('local');await page.locator('.chat-workspace-repository').click();const list=page.locator('.chat-workspace-branch-list');await list.waitFor();
  const revealed=target=>target.evaluate(el=>el.classList.contains('scrollbar-active'));
  const branchWidth=await list.evaluate(el=>el.clientWidth);
  await list.hover();assert.equal(await revealed(list),false);await shot('scroll-initial-software');
  await page.mouse.wheel(0,90);await page.waitForFunction(()=>document.querySelector('.chat-workspace-branch-list.scrollbar-active')?.scrollTop>0);
  assert.equal(await revealed(page.locator('.chat-panel')),false);await shot('scroll-active-software');
  const branchTop=await list.evaluate(el=>el.scrollTop);
  await page.mouse.wheel(0,120);await page.waitForFunction(top=>document.querySelector('.chat-workspace-branch-list.scrollbar-active')?.scrollTop>top,branchTop);
  await shot('scroll-continuous-software');await page.waitForTimeout(800);assert.equal(await revealed(list),false);
  assert.equal(await list.evaluate(el=>el.clientWidth),branchWidth);await shot('scroll-stopped-software');
  await page.keyboard.press('Escape');await page.locator('textarea.chat-ta').fill(Array(40).fill('保留编辑内容和选区').join('\n'));
  const longInput=page.locator('textarea.chat-ta');
  await longInput.evaluate(el=>{el.focus();el.setSelectionRange(3,9);el.scrollTop=0;});
  await page.waitForTimeout(800);await longInput.hover();assert.equal(await revealed(longInput),false);
  await page.mouse.wheel(0,110);await page.waitForFunction(()=>document.querySelector('.chat-ta.scrollbar-active')?.scrollTop>0);
  await shot('input-active-software');await page.waitForTimeout(800);assert.equal(await revealed(longInput),false);await shot('input-stopped-software');
  assert.deepEqual(await page.locator('textarea.chat-ta').evaluate(el=>[el.selectionStart,el.selectionEnd,el.value.split('\n').length]),[3,9,40]);checks.push('动态分支与长输入真实滚轮、连续／停止截图和选区保持');
  // 真正ChatPanel与API回调组合，验证持久选择、失败恢复和预期模式随发送携带。
  await page.goto(`${base}/integration.html?preview=design&sidebar=1&theme=dark`);await page.getByRole('button',{name:'工作区：本地'}).waitFor();
  await page.locator('textarea.chat-ta').fill('请检查当前工作区。');await page.getByRole('button',{name:'工作区：本地'}).click();await page.getByRole('menuitemradio',{name:/工作树/}).click();
  await page.getByRole('button',{name:'工作区：工作树'}).waitFor();await page.evaluate(()=>window.worktreeProbe.failNext());await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.locator('.chat-workspace-feedback').filter({hasText:'Worktree 创建失败，草稿已保留'}).waitFor();
  assert.equal(await page.locator('.chat-workspace-state').innerText(),'创建失败');
  assert.equal(await page.locator('textarea.chat-ta').inputValue(),'请检查当前工作区。');
  await shot('creation-failed-software',page.locator('.chat-composer-wrap'));
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const gitTrigger=page.locator('.chat-workspace-repository');
  await page.getByRole('button',{name:/分离 HEAD · 76051fe/}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.worktreeProbe.operations.map(op=>op.expected)),[true,true]);
  await page.evaluate(()=>window.worktreeProbe.setWorktreeBranch('feature/booking-worktree'));
  await gitTrigger.click();
  await page.getByRole('button',{name:'当前分支：feature/booking-worktree'}).waitFor();
  await page.getByRole('menuitem',{name:'feature/booking-worktree',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await shot('worktree-branch-software',page.locator('.chat-composer-wrap'));
  await page.getByRole('button',{name:'工作区：工作树'}).click();
  assert((await popup().innerText()).includes('60182b07'));
  await shot('worktree-directory-software');
  checks.push('ChatPanel发送回调与路径隔离：失败保留草稿、重试、实际提交号、独立分支和左侧路径');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({checks,errors},null,2));
}catch(error){failure=error instanceof Error?error.stack:String(error);await shot('failure');console.error(error);process.exitCode=1;}finally{await writeFile(resolve(output,'result.json'),JSON.stringify({status:failure?'failed':'passed',checks,errors,failure,output,at:new Date().toISOString()},null,2));await browser.close();server.close();}
