'use strict';
const rows = window.CR111_TOOL_ROWS;
const q = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const openedGroups = new Set(['项目与需求','服务器','其他']);
const enabled = new Map();
let master = true, pending = null;
function el(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
function sw(name,on,callback){const b=el('button',undefined,'switch');b.type='button';b.setAttribute('role','switch');b.setAttribute('aria-label',name);b.setAttribute('aria-checked',String(on));b.onclick=callback;return b;}
function render(){
  const sample=q('#sample').value, c=q('#catalog'); if(sample==='disabled') enabled.set('workbench.reverse_source_read',false); c.replaceChildren();
  const busy=pending!==null||sample==='pending'||sample==='master-pending';
  q('#master').setAttribute('aria-checked',String(master));q('#master').disabled=busy;q('#master').classList.toggle('pending',sample==='master-pending');
  if(sample==='loading'){c.append(el('p','加载工具中…','tree-empty'));return;}
  if(sample==='error'){const p=el('p','工具目录加载失败。','tree-empty'), b=el('button','重试');b.onclick=()=>{q('#sample').value='full';render();};p.setAttribute('role','alert');p.append(b);c.append(p);return;}
  for(const group of ['基础','搜索','项目与需求','知识库','服务器','其他']){
    const items=sample==='empty'?[]:[...window.BASE_TOOL_ROWS.filter(x=>x.group===group),...rows.filter(x=>x[1]===group).map(x=>({name:'workbench.'+x[0],desc:x[4],risk:x[2],gated:x[6]==='gated'}))];
    if(!items.length&&group==='其他')continue;
    const d=el('details',undefined,'tree');d.open=openedGroups.has(group);d.ontoggle=()=>d.open?openedGroups.add(group):openedGroups.delete(group);
    const h=el('summary');h.append(el('b',group),el('span','内置'),el('span',items.length+' 个工具'));d.append(h);
    if(!items.length)d.append(el('div','尚未发现工具','tree-empty'));
    for(const row of items){
      const t=el('div',undefined,'tree-tool');t.append(el('span',row.name,'tree-name'),el('span',row.risk,'risk'+(row.risk==='中'?' medium':row.risk==='高'?' high':'')),el('span',row.desc,'tree-desc'));
      const b=sw('启用工具 '+row.name,enabled.get(row.name)??(row.on!=='false'),()=>{pending=row.name;freeze();setTimeout(()=>{enabled.set(row.name,!(enabled.get(row.name)??(row.on!=='false')));b.setAttribute('aria-checked',String(enabled.get(row.name)));pending=null;freeze();},900);});
      b.disabled=busy||Boolean(row.gated);b.classList.toggle('pending',sample==='pending'&&row.name==='workbench.reverse_source_snapshot');if(row.gated){b.dataset.gated='1';b.setAttribute('aria-checked','false');t.append(el('span','待接入','unavailable'));}t.append(b);d.append(t);
    }
    c.append(d);
  }
  if(['full','pending','master-pending','disabled'].includes(sample))for(const source of window.BASE_MCP_ROWS){const d=el('details',undefined,'tree');d.open=source.name==='browser';const h=el('summary');h.append(el('b',source.name),el('span','MCP'),el('span',source.tools.length+' 个工具'));d.append(h);if(!source.tools.length)d.append(el('div','尚未发现工具　验证连接','tree-empty'));for(const row of source.tools){const t=el('div',undefined,'tree-tool');t.append(el('span',row.name,'tree-name'),el('span','中','risk medium'),el('span',row.desc,'tree-desc'));d.append(t);}c.append(d);}
}
function freeze(){for(const b of document.querySelectorAll('#tools .switch'))b.disabled=pending!==null||b.dataset.gated==='1';}
q('#master').onclick=()=>{pending='all';freeze();setTimeout(()=>{master=!master;q('#master').setAttribute('aria-checked',String(master));pending=null;freeze();},900);};
q('#sample').onchange=render;
q('#theme').value=params.get('theme')==='dark'?'dark':'light';q('#theme').onchange=()=>document.documentElement.dataset.theme=q('#theme').value;q('#theme').onchange();
const fixtures={chunk:['完成',JSON.stringify({encoding:'utf8',content:Array.from({length:44},(_,i)=>'原件示例 · '+String(i+1).padStart(2,'0')+' · 校验后的完整行').join('\n'),nextOffset:2048},null,2)],pending:['完成',JSON.stringify({requestId:'demo-request',state:'pending'})],error:['失败','permission_denied'],unknown:['完成','{"job":{"state":"unknown","completed":false,"jobId":"demo-job"}}'],running:['执行中',''],ready:['完成','{"state":"awaiting_review","analysisContext":"assisted","revision":1}']};
for(const r of rows){const o=el('option','工作台·'+r[5]);o.value=r[0];q('#chat-tool').append(o);}
function chat(){const r=rows.find(x=>x[0]===q('#chat-tool').value),[status,text]=fixtures[q('#chat-state').value];q('#meta').textContent='工作台·'+r[5]+' · '+status;q('#result').textContent=text;q('#result').hidden=!text;q('#messages').classList.toggle('overflow-fixture',q('#chat-state').value==='chunk');}
const sampleTools={pending:'server_request_deployment_approval',unknown:'server_deployment_status',ready:'reverse_revision_read',chunk:'artifact_publication_read'};
function setChatSample(){const tool=sampleTools[q('#chat-state').value];if(tool)q('#chat-tool').value=tool;chat();}
q('#chat-tool').onchange=()=>{const state=q('#chat-state');if(sampleTools[state.value]&&sampleTools[state.value]!==q('#chat-tool').value)state.value='running';chat();};q('#chat-state').onchange=setChatSample;
function tab(which){for(const id of ['tools','chat']){q('#'+id).hidden=id!==which;q('#'+id+'-tab').setAttribute('aria-selected',String(id===which));}}
q('#tools-tab').onclick=()=>tab('tools');q('#chat-tab').onclick=()=>tab('chat');
render();setChatSample();tab(params.get('tab')==='chat'?'chat':'tools');


