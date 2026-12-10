// UI-CR148-v1：纯演示；无真实CLI、网络、上传、剪贴板或业务执行。
let currentRuntime = 'platform', currentPermission = '受限', extras = [], sendGeneration = 0;
const runtimeNames = {platform:'栖造 NestCraft',codex:'Codex',claude:'Claude Code',grok:'Grok'};
const runtimeLogo = id => id==='platform' ? '<img src="../../../brand-assets-v2/logo-sail.png" alt="">' : WorkbenchCliIcons.render(id,{size:16});
function renderControls() {
  $('runtime').innerHTML=runtimeLogo(currentRuntime);
  $('runtime').title=`切换运行时：${runtimeNames[currentRuntime]}`;
  $('runtime').setAttribute('aria-label',$('runtime').title);
  $('permission').innerHTML=icon('shield')+`<span>${currentPermission}</span>`;
  $('permission').title=`权限模式：${currentPermission}`;
  $('permission').setAttribute('aria-label',$('permission').title);
}
function renderExtras() {
  $('draft-extras').hidden=!extras.length;
  $('draft-extras').replaceChildren(...extras.map(text=>{const chip=document.createElement('span');chip.textContent=text;return chip;}));
}
function clearConfigStates() { for(const id of ['runtime','permission']) $(id).setAttribute('aria-expanded','false'); }
$('runtime').onclick=()=>{
  clearConfigStates();
  popover('runtime',`<h2>切换运行时</h2><div role="menu">${Object.entries(runtimeNames).map(([id,label])=>`<button class="choice" type="button" data-runtime="${id}" role="menuitemradio" aria-checked="${id===currentRuntime}">${runtimeLogo(id)}<span><b>${label}</b><small>${id==='platform'?'内置运行时':'已安装CLI · 演示版本'}</small></span>${id===currentRuntime?icon('check'):''}</button>`).join('')}</div>`);
  $('popover').setAttribute('aria-label','切换运行时');
};
$('permission').onclick=()=>{
  clearConfigStates();
  const names=currentRuntime==='platform'?['只读','受限','完全访问']:currentRuntime==='grok'?['默认','代理','完全访问']:['默认','只读','代理','自动审核','完全访问'];
  popover('permission',`<h2>权限模式</h2><div role="menu">${names.map(label=>`<button class="choice" type="button" data-permission="${label}" role="menuitemradio" aria-checked="${label===currentPermission}">${icon('shield')}<span><b>${label}</b><small>沿用该运行时已保存的权限策略。</small></span>${label===currentPermission?icon('check'):''}</button>`).join('')}</div>`);
  $('popover').setAttribute('aria-label','权限模式');
};
$('popover').addEventListener('click',event=>{
  const runtime=event.target.closest('[data-runtime]'), permission=event.target.closest('[data-permission]');
  if(runtime){currentRuntime=runtime.dataset.runtime;currentPermission=currentRuntime==='platform'?'受限':'自动审核';if(currentRuntime==='grok')currentPermission='默认';close(true);clearConfigStates();renderControls();}
  if(permission){currentPermission=permission.dataset.permission;close(true);clearConfigStates();renderControls();}
});
document.addEventListener('pointerdown',event=>{if(!$('popover').contains(event.target)&&!$('runtime').contains(event.target)&&!$('permission').contains(event.target))clearConfigStates();});
document.addEventListener('keydown',event=>{if(event.key==='Escape')clearConfigStates();});
$('add').onclick=()=>{extras=['引用：需求说明','附件：示例.png'];renderExtras();};
function appendMessage(role,text){
  const list=$('messages');list.dataset.conversation='true';
  if(list.querySelector('.welcome'))list.replaceChildren();
  const row=document.createElement('div');row.className=`message ${role}`;row.textContent=text;list.append(row);list.scrollTop=list.scrollHeight;return row;
}
function appendFailure(title,detail){
  const row=appendMessage('system',''), details=document.createElement('details'), summary=document.createElement('summary'), body=document.createElement('code');
  summary.textContent=title;body.textContent=detail;details.append(summary,body);row.append(details);
}
$('send').onclick=()=>{
  const text=$('prompt').value, snapshot=[...extras], scenario=$('send-case').value;
  if(!text.trim()||state==='missing'||state==='creating')return;
  const generation=++sendGeneration;
  $('prompt').value='';extras=[];renderExtras();
  const row=appendMessage('user',text), status=appendMessage('system','正在准备会话…');
  if(scenario==='new-draft')$('prompt').value='这是下一条消息，失败恢复不能覆盖它。';
  setTimeout(()=>{
    if(generation!==sendGeneration)return;
    if(scenario==='reject'||scenario==='new-draft'){
      row.remove();status.textContent='发送未受理。'+($('prompt').value?'当前新草稿已保留；原稿保留在下方。':'本次草稿已恢复，可修改后重试。');
      if(!$('prompt').value&&!extras.length){$('prompt').value=text;extras=snapshot;renderExtras();}
      else appendFailure('未发送的原稿',text+'\n'+snapshot.join('\n'));
    } else {
      status.textContent='本次消息已受理。';
      if(scenario==='tool-failed')appendFailure('工具初始化失败','workbench：未取得本轮工具目录，未执行工具；请检查初始化回执。');
      else if(scenario==='dispatch-failed')appendFailure('子代理未启动','nestcraft_dispatch：本轮派发入口初始化失败。Codex／Claude／Grok均未启动，没有伪造执行身份。');
      else appendMessage('assistant','已收到本次任务。此处为设计演示，不代表真实CLI执行。');
    }
  },scenario==='slow'?1800:1200);
};
$('new').addEventListener('click',()=>{sendGeneration++;extras=[];renderExtras();$('messages').dataset.conversation='false';$('messages').innerHTML='<div class="welcome"><img src="../../../brand-assets-v2/logo-sail.png" alt="栖造"><h1>从一个想法开始</h1><p>描述目标，一起把它变成结果。</p></div>';});
$('send-case').onchange=()=>{if(!$('prompt').value)$('prompt').value='检查工具目录，并启动三种CLI子代理返回结果。';};
const requestedCase=query.get('send');if([...$('send-case').options].some(option=>option.value===requestedCase)){$('send-case').value=requestedCase;$('send-case').onchange();}
if(Object.hasOwn(runtimeNames,query.get('runtime')))currentRuntime=query.get('runtime');
if(query.get('permission'))currentPermission=query.get('permission');else currentPermission=currentRuntime==='platform'?'受限':currentRuntime==='grok'?'默认':'自动审核';
renderControls();renderExtras();
