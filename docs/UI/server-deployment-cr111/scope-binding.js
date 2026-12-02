/* FEAT016 v4 design simulation. No IPC, network, credentials or business execution. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id), esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const states={unbound:'未选择部署会话',loading:'读取关联会话中…',empty:'此主机暂无项目会话',error:'关联会话读取失败',ready:'请选择部署会话',binding:'核验会话与主机权限中…',bound:'当前部署会话：文档服务 / 发布准备',readonly:'当前会话只有查看权限',foreign:'会话已不属于此主机',mismatch:'项目与会话归属不符',revoked:'会话权限或主机授权已变化',refresh:'刷新后请重新选择部署会话',race:'会话选择已变化，旧响应已丢弃',approval:'原审批任务 · 只读查看'};
  let state=new URLSearchParams(location.search).get('binding')||'unbound', selected='', revision=0;
  const bar=document.createElement('div');bar.className='scope-binding';bar.innerHTML='<div class="scope-copy"><strong id="scope-label"></strong><span id="scope-note"></span></div><button class="deploy-button" id="scope-open" type="button">选择部署会话</button>';
  document.querySelector('.host-header').after(bar);
  const ctl=document.createElement('select');ctl.id='binding-scene';ctl.setAttribute('aria-label','作用域演示场景');ctl.innerHTML=Object.entries(states).map(([k,v])=>`<option value="${k}">${v}</option>`).join('');document.querySelector('.design-controls').append(ctl);
  function render(){ctl.value=state;$('scope-label').textContent=states[state]||states.unbound;const offlineScene=document.body.dataset.offlineContext==='true'||/^offline-/.test($('scene').value);$('scope-note').textContent=state==='bound'?(offlineScene?'主机离线：本地冻结；提交审批不执行，核查/取消需原连接与权限':'保存仅冻结，不连接或执行'):'选择不会批准部署；失配或撤权后保持只读。';$('scope-open').disabled=state==='approval';$('scope-open').textContent=state==='bound'?'更换部署会话':'选择部署会话';
    for(const b of document.querySelectorAll('#deployment-actions button'))if(b.textContent.includes('保存')||b.textContent.includes('审批'))b.disabled=state!=='bound';
    if(state==='bound'){const sel=$('scene');if(sel.value==='no-project'){sel.value='draft';sel.dispatchEvent(new Event('change'));}}
  }
  function candidates(){selected='';$('scope-confirm').disabled=true;const blocked=['loading','empty','error'].includes(state);$('scope-result').textContent=blocked?states[state]:state==='binding'?states.binding:'';
    $('scope-candidates').innerHTML=blocked?`<p style="padding:12px">${esc(states[state])}</p>`:Array.from({length:12},(_,i)=>`<label class="scope-candidate"><input type="radio" name="scope-session" value="s${i}" ${i===1||state==='binding'?'disabled':''}><div><b>${i===0?'发布准备':i===1?'只读复核':'发布讨论 '+i}</b><span>文档服务 · ${i<2?'已关联此主机':'未关联主机 · 仅对此部署使用'} · ${i===1?'只有查看权限':'可准备部署 · 执行仍需审批'}</span></div></label>`).join('');
  }
  $('scope-open').onclick=()=>{revision++;if(state==='bound'){state='ready';render();}candidates();$('scope-dialog').showModal();};
  $('scope-candidates').onchange=e=>{selected=e.target.value;$('scope-confirm').disabled=!selected;};
  $('scope-confirm').onclick=()=>{const seq=++revision;state='binding';$('scope-confirm').disabled=true;$('scope-result').textContent=states.binding;render();setTimeout(()=>{if(seq!==revision)return;state='bound';$('scope-dialog').close();render();},350);};
  for(const b of document.querySelectorAll('[data-scope-close]'))b.onclick=()=>{revision++;state='unbound';$('scope-dialog').close();render();};
  $('scope-dialog').oncancel=()=>{revision++;state='unbound';render();};
  ctl.onchange=()=>{revision++;state=ctl.value;if($('scope-dialog').open)candidates();render();};
  $('scene').addEventListener('change',()=>{if($('scene').value==='readonly'){state='approval';revision++;}render();});
  window.ScopeBindingDesign={get state(){return state;},set(v){revision++;state=v;render();},open(){candidates();$('scope-dialog').showModal();}};
  render();
})();
