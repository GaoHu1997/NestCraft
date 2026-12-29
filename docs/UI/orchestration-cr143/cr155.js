/* UI-CR155-v2.1 · 设计资源层。复用现有 SC-143-03 节点抽屉布局；不调用真实 CLI、IPC、模型或业务数据。 */
(() => {
  'use strict';
  const query = new URLSearchParams(location.search);
  const scene = query.get('scene') || '';
  const routeState = scene.startsWith('cr155-review-') ? scene.slice('cr155-review-'.length) : scene.startsWith('cr155-') ? scene.slice(6) : '';
  const requestedState = query.get('cr155') || routeState;
  const initialState = ['loading','empty','invalid','model-error','permission-error','external-pending'].includes(requestedState) ? requestedState : 'selected';
  const providers = [
    {id:'Claude',model:'Claude Sonnet 4.5',models:['Claude Sonnet 4.5','Claude Opus 4.5'],efforts:['默认','低','中','高'],permissions:[['default','默认模式'],['plan','规划模式'],['agent','代理模式'],['auto','自动审核'],['full','完全访问']]},
    {id:'Codex',model:'GPT-5.2 Codex',models:['GPT-5.2 Codex','GPT-5.2'],efforts:['默认','低','中','高'],permissions:[['default','默认模式'],['plan','规划模式'],['agent','代理模式'],['auto','自动审核'],['full','完全访问']]},
    {id:'Grok',model:'Grok Code',models:['Grok Code'],efforts:['默认','低','中'],permissions:[['default','默认模式'],['agent','代理模式'],['full','完全访问']]},
    {id:'Kimi',model:'Kimi K2.5',models:['Kimi K2.5','Kimi K2'],efforts:['默认','低','中','高'],permissions:[['default','逐次审批']]},
    {id:'MiMo',model:'MiMo-V2-Flash',models:['MiMo-V2-Flash'],efforts:['默认','低','中','高'],permissions:[['default','逐次审批']]}
  ];
  const stateCopy = {
    invalid:'Grok · 本机实例 01 不可用；原选择保留，请检查实例配置。',
    'model-error':'Codex · 本机实例 01 的 GPT-5.2 Codex 配置错误；原选择保留，请修正模型配置。',
    'permission-error':'Codex · 本机实例 01 无法读取本次指定评审材料；原选择保留，请检查该实例的材料权限。',
    'external-pending':'当前普通会话尚未开放 Kimi / MiMo；其它可发送执行器仍保留。'
  };
  const states = new WeakMap();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const provider = id => providers.find(item => item.id === id) || providers[0];
  const option = (value, label, selected = false, disabled = false) => `<option value="${esc(value)}" ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(label)}</option>`;
  const isReview = drawer => (drawer.querySelector('.drawer-head small')?.textContent || '').includes('评审');
  const stateFor = drawer => {
    if(!states.has(drawer)) states.set(drawer,{state:initialState});
    return states.get(drawer);
  };
  const fields = drawer => drawer.querySelector('.drawer-body');
  const readOnlyTemplate = node => node?.closest?.('.drawer')?.dataset.readonlyTemplate === 'refactor-assessment';
  const mark = (element, kind) => { element.classList.add('cr155-native-hook'); element.dataset.cr155Kind = kind; return element; };
  function message(body, kind, text) {
    let line = body.querySelector(`.cr155-inline-${kind}`);
    if(!line){ line=document.createElement('p'); line.className=`cr155-inline-${kind}`; body.prepend(line); }
    line.textContent=text;
    return line;
  }
  function removeMessage(body, kind){body.querySelector(`.cr155-inline-${kind}`)?.remove();}
  function fieldError(select, kind, text) {
    const field=select?.closest('.field') || select?.closest('.field-row');
    if(!field)return;
    let line=field.querySelector(`.cr155-inline-${kind}`);
    if(!line){line=document.createElement('span');line.className=`cr155-inline-${kind}`;line.setAttribute('role','status');field.append(line);}
    line.textContent=text;
  }
  function clearFieldErrors(body) { body.querySelectorAll('.cr155-inline-error,.cr155-inline-review-error').forEach(line=>line.remove()); }
  function modelSelect(body){return body.querySelector('select[data-field="model"]');}
  function cliSelect(body){return body.querySelector('select[data-field="cli"]');}
  function effortSelect(body){return body.querySelector('select[data-field="effort"]');}
  function permissionSelect(body){return body.querySelector('select[data-field="permission"]');}
  function patchPermission(body, selected, label = '权限') {
    let select=permissionSelect(body);
    if(!select){
      const anchor=effortSelect(body)?.closest('.field') || cliSelect(body)?.closest('.field-row') || body.firstElementChild;
      if(!anchor)return;
      const wrap=document.createElement('div'); wrap.className='field cr155-permission-field'; wrap.innerHTML=`<label>${label}</label><select data-field="permission" aria-label="${label}"></select>`; anchor.after(wrap); select=wrap.querySelector('select');
    }
    const p=provider(cliSelect(body)?.value || 'Claude');
    const selectedLabel=p.permissions.find(item=>item[0]===selected)?.[1] || p.permissions[0][1];
    select.innerHTML=p.permissions.map(item=>option(item[0],item[1],item[1]===selectedLabel)).join('');
    mark(select,'permission');
    select.dataset.cr155PermissionId=p.permissions.find(item=>item[1]===selectedLabel)?.[0] || 'default';
    if(!select.getAttribute('aria-label'))select.setAttribute('aria-label',label);
  }
  function patchMain(body, state) {
    const cli=cliSelect(body), model=modelSelect(body), effort=effortSelect(body);
    if(!cli || !model || !effort)return;
    const current=state.state==='invalid' ? 'Grok' : providers.some(item=>item.id===cli.value) ? cli.value : 'Codex';
    const available=state.state==='external-pending' ? providers.slice(0,3) : providers;
    cli.innerHTML=available.map(item=>option(item.id,item.id,item.id===current)).join('');
    mark(cli,'cli');
    const selected=provider(cli.value);
    const preservedModel=state.state==='model-error' && selected.id==='Codex' ? (model.value || selected.model) : '';
    model.innerHTML=(preservedModel ? option(preservedModel,`${preservedModel}（配置错误）`,true,true) : '')+selected.models.map(item=>option(item,item,item===selected.model || item===model.value)).join('');
    if(!selected.models.includes(model.value))model.value=selected.model;
    mark(model,'model');
    const effortValue=effort.value || '默认';
    effort.innerHTML=selected.efforts.map(item=>option(item,item,item===effortValue)).join('');
    if(!selected.efforts.includes(effort.value))effort.value='默认';
    mark(effort,'effort');
    if(readOnlyTemplate(body)){body.querySelectorAll('.cr155-permission-field').forEach(field=>field.remove());}else patchPermission(body, body.querySelector('select[data-field="permission"]')?.value || 'default');
    const stale = state.state==='invalid' && selected.id==='Grok' || state.state==='model-error' && selected.id==='Codex' || state.state==='permission-error' && selected.id==='Codex';
    clearFieldErrors(body);
    if(stale) {
      const target=state.state==='model-error'?model:state.state==='permission-error'?permissionSelect(body):cli;
      fieldError(target,'error',stateCopy[state.state]);
    }
  }
  function patchReviewMember(member, state) {
    const cli=member.querySelector('select[data-review-field="cli"]');
    const model=member.querySelector('select[data-review-field="model"]');
    if(!cli || !model)return;
    const current=providers.some(item=>item.id===cli.value)?cli.value:(state.state==='invalid'?'Grok':'Claude');
    const available=state.state==='external-pending'?providers.slice(0,3):providers;
    cli.innerHTML=available.map(item=>option(item.id,item.id,item.id===current)).join(''); mark(cli,'review-cli');
    const selected=provider(cli.value);
    model.innerHTML=selected.models.map(item=>option(item,item,item===selected.model || item===model.value)).join('');
    if(!selected.models.includes(model.value))model.value=selected.model;
    mark(model,'review-model');
    let effort=member.querySelector('select[data-review-field="effort"]');
    if(!effort){
      const role=member.querySelector('textarea[data-review-field="prompt"]')?.closest('.field') || member.lastElementChild;
      const wrap=document.createElement('div');wrap.className='field cr155-review-effort';wrap.innerHTML='<label>思考等级</label><select data-review-field="effort" aria-label="评审思考等级"></select>';role?.before(wrap);effort=wrap.querySelector('select');
    }
    effort.innerHTML=selected.efforts.map(item=>option(item,item,item===effort.value || item==='默认')).join('');if(!selected.efforts.includes(effort.value))effort.value='默认';mark(effort,'review-effort');
    if(readOnlyTemplate(member))return;
    let permission=member.querySelector('select[data-review-field="permission"]');
    if(!permission){
      const role=member.querySelector('textarea[data-review-field="prompt"]')?.closest('.field') || member.lastElementChild;
      const wrap=document.createElement('div');wrap.className='field cr155-review-permission';wrap.innerHTML='<label>权限</label><select data-review-field="permission" aria-label="评审权限"></select>';role?.before(wrap);permission=wrap.querySelector('select');
    }
    permission.innerHTML=selected.permissions.map(item=>option(item[0],item[1],item[0]==='default')).join('');mark(permission,'review-permission');
    const bad=(state.state==='invalid'&&selected.id==='Grok')||(state.state==='model-error'&&selected.id==='Codex')||(state.state==='permission-error'&&selected.id==='Codex');
    member.querySelectorAll('.cr155-inline-review-error').forEach(line=>line.remove());
    if(bad){const target=state.state==='model-error'?model:state.state==='permission-error'?permission:cli;fieldError(target,'review-error',stateCopy[state.state]);}
  }
  function render(drawer) {
    if(!drawer?.isConnected)return;
    const body=fields(drawer); if(!body)return;
    const state=stateFor(drawer);
    const title=drawer.querySelector('#drawerTitle')?.textContent || '';
    if(!title || !/(执行|评审)/.test(drawer.querySelector('.drawer-head small')?.textContent || ''))return;
    removeMessage(body,'loading');removeMessage(body,'empty');removeMessage(body,'note');
    if(state.state==='loading')message(body,'loading','正在读取 AI 会话中的执行器和模型配置…');
    if(state.state==='empty')message(body,'empty','暂无可发送组合；请重新读取普通会话能力。');
    if(state.state!=='loading' && state.state!=='empty')message(body,'note',readOnlyTemplate(body)?'重构前分析模板固定使用规划模式，只读取冻结源码，不写项目文件。':'沿用 AI 会话中的执行器和模型配置。');
    patchMain(body,state);
    body.querySelectorAll('.reviewer').forEach(member=>patchReviewMember(member,state));
    body.querySelectorAll('.cr155-inline-error').forEach(line=>{if(!line.textContent)line.remove();});
    [...body.querySelectorAll('select[data-field="cli"],select[data-field="model"],select[data-field="effort"],select[data-field="permission"]')].forEach(select=>{select.disabled=state.state==='loading'||state.state==='empty';});
    [...body.querySelectorAll('select[data-review-field]')].forEach(select=>{select.disabled=state.state==='loading'||state.state==='empty';});
  }
  function updateAfterChange(select) {
    const drawer=select.closest('.drawer');if(!drawer)return;
    const state=stateFor(drawer); const body=fields(drawer);
    if(select.dataset.cr155Kind==='cli'){state.state='selected';patchMain(body,state);}
    if(select.dataset.cr155Kind==='review-cli'){state.state='selected';const member=select.closest('.reviewer');if(member)patchReviewMember(member,state);}
    if(select.dataset.cr155Kind==='model' || select.dataset.cr155Kind==='permission')render(drawer);
  }
  document.addEventListener('change',event=>{
    const select=event.target.closest?.('.cr155-native-hook');
    if(!select)return;
    event.preventDefault();event.stopImmediatePropagation();updateAfterChange(select);
  },true);
  document.addEventListener('click',event=>{
    const action=event.target.closest?.('[data-action="add-reviewer"],.cr155-retry');
    if(action)setTimeout(()=>render(action.closest('.drawer') || document.querySelector('.drawer')),0);
  },true);
  function mount(){const drawer=document.querySelector('.drawer');if(drawer)render(drawer);}
  const drawerHost=document.querySelector('#drawerHost') || document.body;
  new MutationObserver(()=>mount()).observe(drawerHost,{childList:true});
  mount();
  if(scene==='cr155'||scene.startsWith('cr155-')){
    const node=document.querySelector(`[data-node="${scene.includes('review')?'review':'work'}"]`);
    if(node)node.click();
  }
})();
