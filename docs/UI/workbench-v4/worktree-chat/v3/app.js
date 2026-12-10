// UI-CR146-v1.2：合成工作区与统计布局。
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const shapes = {
  plus:'<path d="M12 5v14M5 12h14"/>',
  arrow:'<path d="M12 19V5m-6 6 6-6 6 6"/>',
  down:'<path d="m7 10 5 5 5-5"/>',
  branch:'<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10m12-10a6 6 0 0 1-6 6H6"/>',
  tree:'<rect x="3" y="3" width="6" height="6" rx="1.4"/><rect x="15" y="15" width="6" height="6" rx="1.4"/><path d="M6 9v6a3 3 0 0 0 3 3h6M9 6h6a3 3 0 0 1 3 3v6"/>',
  local:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  shield:'<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z"/>',
  folder:'<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  alert:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v1"/>',
  gauge:'<path d="M4 17a9 9 0 1 1 16 0m-8-5 4-4"/>',
  tokens:'<ellipse cx="12" cy="5" rx="7" ry="3"/><path d="M5 5v14c0 1.7 3.1 3 7 3s7-1.3 7-3V5M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  context:'<circle cx="12" cy="12" r="8" opacity=".25"/><path d="M12 4a8 8 0 0 1 7.6 10.5" stroke-width="2.4"/>',
};
const icon = (name, cls='') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
const branch = 'feature/booking-idempotency';
const worktreeBranch = 'feature/booking-worktree';
const path = 'C:\\示例\\栖造\\chat-worktrees\\60182b07\\checkout';
const created = () => ['ready','checked-out','missing'].includes(state);
let state='local', ticket=0, opened=null, timer;
for(const [id,name] of [['new','plus'],['add','plus'],['permission','shield'],['send','arrow'],['model-arrow','down']]) $(id).innerHTML=icon(name);
function close(refocus=false) { const trigger=opened; opened=null; $('popover').hidden=true; for(const id of ['placement','repository','stat-session','stat-tokens','stat-context']) $(id)?.setAttribute('aria-expanded','false'); if(refocus&&trigger) $(trigger)?.focus(); }
function show(next) {
  state=next; close();
  const wt=created()||['draft','creating','failed'].includes(state);
  const locked=created()||['creating','used','unavailable'].includes(state);
  $('workspace-line').hidden=state==='unsupported';
  $('placement').innerHTML=icon(wt?'tree':'local')+`<span>${wt?'工作树':'本地'}</span>`+icon('down','chevron');
  $('placement').dataset.worktree=String(wt);
  $('placement').disabled=state==='creating';
  $('placement').title=locked?'查看会话工作区':'选择会话工作区';
  $('placement').setAttribute('aria-label',`工作区：${wt?'工作树':'本地'}`);
  $('state').textContent=({draft:'首发创建',creating:'正在创建…',missing:'目录失效',failed:'创建失败'})[state]||'';
  $('state').dataset.error=String(state==='failed');
  const ref = state==='ready'?'分离 HEAD · 4fa8c21':state==='checked-out'?worktreeBranch:branch;
  $('repository').hidden=['unavailable','missing'].includes(state);
  $('repository').innerHTML=icon('branch')+`<span class="branch-label">${ref}</span>`+icon('down','chevron');
  $('repository').title=state==='ready'?ref:`${wt&&!created()?'起始分支':'当前分支'}：${ref}`;
  $('repository').setAttribute('aria-label',$('repository').title);
  $('send').disabled=state==='creating';
  $('error').hidden=!['missing','failed'].includes(state);
  $('error').textContent=state==='missing'?'工作目录不可用。请恢复原目录，或新建会话。':state==='failed'?'Worktree 创建失败，草稿已保留。可重试，或切回本地。':'';
}
function popover(id, content) {
  if(opened===id) {close();return;}
  close(); const trigger=$(id),pop=$('popover');
  pop.innerHTML=content; pop.hidden=false; opened=id; trigger.setAttribute('aria-expanded','true');
  const r=trigger.getBoundingClientRect(), width=pop.offsetWidth;
  pop.style.left=`${Math.max(12,Math.min(innerWidth-width-12,id==='placement'?r.left:r.right-width))}px`;
  const height=pop.offsetHeight;
  const above=r.top-height-8;
  pop.style.top=`${Math.max(12,above>=12?above:Math.min(r.bottom+8,innerHeight-height-12))}px`;
  pop.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
}
$('placement').onclick=()=>{
  const wt=created()||['draft','creating','failed'].includes(state);
  const locked=created()||['used','unavailable'].includes(state);
  const option=(mode,label,description,symbol)=>`<button class="choice" type="button" role="menuitemradio" aria-checked="${wt===(mode==='worktree')}" data-mode="${mode}" ${locked?'disabled':''}>${icon(symbol)}<span><b>${label}</b><small>${description}</small></span>${wt===(mode==='worktree')?icon('check'):''}</button>`;
  const directory = created() ? `<div class="directory"><code>${path}</code><p>起始提交 4fa8c21</p><button type="button" class="copy-path" data-copy>复制路径</button></div>` : '';
  popover('placement',`<h2>会话工作区</h2><div role="menu">${option('local','本地','直接在项目目录工作。','local')}${option('worktree','工作树','从已提交版本创建独立工作目录。','tree')}</div><p class="footnote">${state==='unavailable'?'Git 仓库需要至少一条提交。':locked?'本会话的工作目录已固定。需要更换时，请新建会话。':'选择工作树后，首次发送时创建；不带入未提交的改动。'}</p>${directory}`);
};
$('repository').onclick=()=>{
  const detached=state==='ready';
  const ref=state==='checked-out'?worktreeBranch:branch;
  popover('repository',`<h2>${detached?'分离 HEAD · 4fa8c21':['draft','failed','creating'].includes(state)?'起始分支':'当前分支'}</h2><div class="branch-list" role="menu">${[ref,'main',...Array.from({length:24},(_,i)=>`feature/iteration-${i+1}`)].map((name,i)=>`<button role="menuitem" type="button" data-branch>${i===0&&!detached?'✓　':'　　'}${name}</button>`).join('')}</div><p class="footnote">${detached?'工作树当前没有检出分支。分支列表仅供查看。':created()?'分支列表仅供查看。':'分支列表仅供查看。切换分支请在编码页 Git 面板操作。'}</p>`);
};
// 固定业务夹具：非空数据必须同源，未知不填0；三组全无可信值时整行隐藏。
const samples={
  full:{session:'12 轮 36 步 · 24 tok/s',tokens:'22K tok · 缓存 60%',context:'30%',sessionRows:[['会话轮次','12 轮'],['执行步数','36 步'],['输出速度','24 tok/s']],tokenRows:[['Token 总量','22K tok'],['未缓存输入','6K tok'],['缓存读取','9K tok'],['输出','7K tok'],['缓存命中','60%']],contextRows:[['已用 tokens','38.4K tok'],['窗口上限','128K tok'],['剩余','89.6K tok']]},
  partial:{session:'12 轮',tokens:'已知 7K tok',context:'~38.4K tok',sessionRows:[['会话轮次','12 轮'],['执行步数','未上报'],['输出速度','未上报']],tokenRows:[['Token 总量','未上报'],['未缓存输入','未上报'],['缓存读取','未上报'],['输出','7K tok'],['缓存命中','未上报']],contextRows:[['已用 tokens','38.4K tok'],['窗口上限','未上报'],['剩余','未上报']]},
  large:{session:'128 轮 1024 步 · ~36 tok/s',tokens:'1.2M tok · 缓存 99%',context:'96%',sessionRows:[['会话轮次','128 轮'],['执行步数','1024 步'],['输出速度','~36 tok/s（实时估算）']],tokenRows:[['Token 总量','1.2M tok'],['未缓存输入','10K tok'],['缓存读取','990K tok'],['输出','200K tok'],['缓存命中','99%']],contextRows:[['已用 tokens','123.4K tok'],['窗口上限','128K tok'],['剩余','4.6K tok']]},
};
function renderStats(){
  close();const data=samples[$('stats-fixture').value];
  $('stats-line').hidden=!data;
  $('stats-line').innerHTML=data?[['session','会话统计','gauge'],['tokens','Token 用量','tokens'],['context','上下文用量','context']].map(([id,label,symbol])=>`<button class="stat-button" type="button" id="stat-${id}" data-stat="${id}" aria-label="${label}" aria-haspopup="dialog" aria-expanded="false">${icon(symbol)}<span>${data[id]}</span></button>`).join(''):'';
}
$('stats-line').onclick=e=>{
  const button=e.target.closest('[data-stat]');if(!button)return;
  const key=button.dataset.stat,data=samples[$('stats-fixture').value];
  const title={session:'会话统计',tokens:'Token 用量',context:'上下文'}[key];
  const rows=data[{session:'sessionRows',tokens:'tokenRows',context:'contextRows'}[key]];
  popover(button.id,`<h2>${title}</h2><div class="stats-detail">${rows.map(([label,value])=>`<div><span>${label}</span><b>${value}</b></div>`).join('')}<p class="footnote">${key==='context'?'当前窗口占用，不是会话累计用量。':'合成设计样例，不代表实际执行或费用。'}</p></div>`);
};
$('stats-fixture').onchange=renderStats;
$('popover').onclick=e=>{
  const mode=e.target.closest('[data-mode]');
  if(mode&&!mode.disabled) { show(mode.dataset.mode==='worktree'?'draft':'local'); $('placement').focus(); }
  if(e.target.closest('[data-branch]'))close(true);
  if(e.target.closest('[data-copy]')) { close(true);$('toast').textContent='已复制工作目录路径（演示）';$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,2200); }
};
document.addEventListener('pointerdown',e=>{if(opened&&!$('popover').contains(e.target)&&!$(opened).contains(e.target))close();});
document.addEventListener('keydown',e=>{if(opened&&e.key==='Escape'){e.preventDefault();close(true);}});
window.addEventListener('resize',()=>close());
function fixture(value){ticket++;show(value);$('prompt').value=['missing','failed','draft'].includes(value)?'检查登录流程，并补齐边界处理。':'';}
$('scene').onchange=e=>fixture(e.target.value);
$('new').onclick=()=>{$('scene').value='local';fixture('local');};
$('send').onclick=()=>{
  if(state==='missing'||!$('prompt').value.trim())return;
  if(['draft','failed'].includes(state)){show('creating');const t=++ticket;setTimeout(()=>{if(t===ticket){show('ready');$('prompt').value='';}},850);}
  else if(state!=='creating'){$('prompt').value='';if(state==='local')show('used');}
};
function setTheme(value){document.documentElement.dataset.theme=value;$('theme').textContent=value==='dark'?'切换浅色':'切换深色';close();}
function setLayout(value){$('chat').dataset.layout=value;$('layout').textContent=value==='sidebar'?'切换工作台':'切换侧栏';close();}
$('theme').onclick=()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');
$('layout').onclick=()=>setLayout($('chat').dataset.layout==='sidebar'?'workbench':'sidebar');
setTheme(query.get('theme')==='dark'?'dark':'light');setLayout(query.get('layout')==='sidebar'?'sidebar':'workbench');
const initial=query.get('scenario')||'local';if([...$('scene').options].some(o=>o.value===initial))$('scene').value=initial;
fixture($('scene').value);
if(['full','partial','large','empty'].includes(query.get('stats'))) $('stats-fixture').value=query.get('stats');
renderStats();
