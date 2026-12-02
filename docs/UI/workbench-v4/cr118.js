/* UI-CR118-v4：路由组在模型切换中只显示一个原名称；仅合成设计。 */
window.CR118=(()=>{
  const {D,esc,store}=UI;
  const rules={order:'顺序',rotate:'轮流',speed:'速度（流速）'};
  const notes={order:'每次从首个可用模型开始，失败后按顺序切换。',rotate:'每次请求轮到下一个可用模型，失败后继续顺延。',speed:'近期成功输出 token/s 优先；未知流速通过自然请求采样。'};
  const state={groups:[],draft:null,error:'',selected:'',loading:false,readError:false,saving:false,failNextSave:false};
  const options=()=>D.settings.providers.flatMap(p=>(p.models||[]).filter(m=>(m.modalities||[]).includes('文本')&&!m.modalities.includes('生图')).map(m=>({providerId:p.id,modelId:m.id,label:p.name+' · '+m.name,valid:p.enabled&&m.on!==false,context:m.context||32768,levels:m.levels||[]})));
  const key=m=>m.providerId+'\0'+m.modelId;
  const info=m=>options().find(x=>key(x)===key(m));
  const originalProviderCatalog=Object.getOwnPropertyDescriptor(D.ai.modelCatalog,'providers');
  const sourceCatalog=()=>originalProviderCatalog?.get?originalProviderCatalog.get.call(D.ai.modelCatalog):[];
  const baseCatalog=()=>{
    const providers=sourceCatalog().filter(p=>!p.routeGroup);
    const routes=state.groups.filter(g=>g.enabled).flatMap(g=>{
      const matching=g.members.filter(m=>info(m)?.valid).flatMap(member=>{
        const p=D.settings.providers.find(p=>p.id===member.providerId),m=p.models.find(m=>m.id===member.modelId);
        const protocols=/anthropic/i.test(p.protocol)?['anthropic','openai']:['openai','anthropic'];
        const wire=value=>/anthropic/i.test(value)?'anthropic':'openai';
        return protocols.filter(protocol=>(store.aiRunner==='platform'||protocol===(store.aiCli==='claude'?'anthropic':'openai'))&&p.endpoints.some(e=>e.on!==false&&e.url&&wire(e.protocol)===protocol)&&p.keys.some(k=>k.on&&(!k.protocol||wire(k.protocol)===protocol)&&(!(k.models||[]).length||k.models.includes(m.id)))).map(protocol=>({...m,protocol,ctx:m.context?m.context/1000+'K':'—',vision:(m.modalities||[]).includes('图片')}));
      });
      const protocols=[...new Set(matching.map(m=>m.protocol.toLowerCase()))];
      const selected=D.ai.modelCatalog.current;
      const saved=selected.providerId==='__route_groups__'&&selected.modelId?.startsWith(g.id+'::')?selected.modelId.split('::')[1]:null;
      const protocol=protocols.includes(saved)?saved:protocols[0];
      if(!protocol)return [];
      return [protocol].map(protocol=>{
        const rows=matching.filter(m=>m.protocol.toLowerCase()===protocol);
        const windows=rows.map(m=>Number(String(m.ctx||'').replace(/\D/g,''))*({K:1000,M:1000000}[(String(m.ctx||'').match(/[KM]$/i)||[])[0]?.toUpperCase()]||1)).filter(n=>Number.isFinite(n)&&n>0);
        const levels=(rows[0].levels||[]).filter(level=>rows.every(m=>(m.levels||[]).includes(level)));
        const windowSize=windows.length?Math.min(...windows):32768;
        return {name:g.name,id:g.id+'::'+protocol,routeGroup:true,protocol,ctx:windowSize/1000+'K',contextWindow:windowSize,vision:rows.every(m=>m.vision),thinking:levels.length>0,levels,on:true};
      });
    });    return routes.length?[...providers,{id:'__route_groups__',name:'路由组',routeGroup:true,enabled:true,models:routes}]:providers;
  };
  const sync=()=>{};
  function editor(){const d=state.draft;if(!d)return '';
    return `<div class="routing-editor"><div class="routing-fields"><label class="routing-field"><span>组名称</span><input class="input" aria-label="路由组名称" data-route-field="name" value="${esc(d.name)}" maxlength="80"></label><label class="routing-field"><span>路由规则</span><select class="select" aria-label="路由规则" data-route-field="strategy">${Object.entries(rules).map(([k,v])=>`<option value="${k}" ${k===d.strategy?'selected':''}>${v}</option>`).join('')}</select></label></div><p class="routing-note" id="routing-rule-note">${notes[d.strategy]}</p><div class="routing-add"><select class="select" aria-label="添加已配置模型" id="routing-model"><option value="">选择模型管理中已配置的模型</option>${options().filter(m=>!d.members.some(x=>key(x)===key(m))).map(m=>`<option value="${esc(key(m).replace('\0','|'))}" ${m.valid?'':'disabled'}>${esc(m.label)}${m.valid?'':'（不可用）'}</option>`).join('')}</select><button class="btn" data-routing="add" disabled>添加模型</button></div><div class="routing-members" aria-label="路由组成员">${d.members.map((m,i)=>`<div class="routing-member"><span>${i+1}</span><span class="routing-member-info"><b>${esc(info(m)?.label||m.modelId)}</b><small>${info(m)?.valid?'流速未知':'已失效，请检查模型管理'}</small></span><span class="routing-member-actions"><button class="btn" data-routing="up" data-index="${i}" aria-label="上移模型 ${i+1}" ${i?'':'disabled'}>↑</button><button class="btn" data-routing="down" data-index="${i}" aria-label="下移模型 ${i+1}" ${i<d.members.length-1?'':'disabled'}>↓</button><button class="btn" data-routing="remove" data-index="${i}" aria-label="移除模型 ${i+1}">×</button></span></div>`).join('')||'<div class="empty">尚未添加模型</div>'}</div>${state.error?`<p class="routing-error" role="alert">${esc(state.error)}</p>`:''}<div class="routing-actions"><button class="btn" data-routing="cancel">取消</button><button class="btn primary" data-routing="save">保存路由组</button></div></div>`;
  }
  function content(){return `<div class="routing-page"><p class="routing-note">保留完整上下文，仅在尚未输出时自动切换；容量不足的模型会跳过。</p>${state.loading?'<p class="routing-note" role="status">读取模型路由…</p>':''}${state.readError?'<div class="routing-error" role="alert">Error: [DESIGN_PREVIEW] 合成读取故障<button class="btn sm" data-routing="retry">重试</button></div>':''}${state.groups.map(g=>`<div class="routing-card"><div class="routing-head"><button class="routing-title" data-routing="edit" data-id="${g.id}"><b>${esc(g.name)}</b><small>${rules[g.strategy]} · ${g.members.length} 个模型</small></button><button class="switch" role="switch" aria-label="启用路由组 ${esc(g.name)}" aria-checked="${g.enabled}" data-routing="toggle" data-id="${g.id}"></button><button class="icon-btn" data-routing="delete" data-id="${g.id}" aria-label="删除路由组 ${esc(g.name)}">×</button></div>${state.draft?.id===g.id?editor():''}</div>`).join('')}${!state.loading&&!state.readError&&!state.groups.length&&!state.draft?'<div class="empty"><b>尚无路由组</b><p>把已配置的模型加入一个组，按规则自动选择。</p></div>':''}${state.draft&&!state.draft.id?`<div class="routing-card"><div class="routing-head"><b>新建路由组</b></div>${editor()}</div>`:''}<button class="text-add" data-routing="new">＋ 新增路由组</button></div>`;}
  function refresh(){Screens.refreshSettings();}
  document.addEventListener('input',e=>{if(e.target.dataset.routeField==='name'&&state.draft){state.draft.name=e.target.value;state.error='';document.querySelector('.routing-error')?.remove();}});
  document.addEventListener('change',e=>{if(e.target.id==='routing-model'){document.querySelector('[data-routing=add]').disabled=!e.target.value;}if(e.target.dataset.routeField==='strategy'&&state.draft){state.draft.strategy=e.target.value;document.querySelector('#routing-rule-note').textContent=notes[e.target.value];}});
  document.addEventListener('click',e=>{const b=e.target.closest('[data-routing]');if(!b)return;e.preventDefault();const a=b.dataset.routing,i=Number(b.dataset.index),g=state.groups.find(x=>x.id===b.dataset.id);state.error='';
    if(a==='retry'){state.readError=false;state.loading=false;}if(a==='new')state.draft={name:'',strategy:'order',enabled:true,members:[]};
    if(a==='edit')state.draft=JSON.parse(JSON.stringify(g));
    if(a==='cancel')state.draft=null;
    if(a==='toggle')g.enabled=!g.enabled;
    if(a==='delete'){UI.openSubDialog(UI.dlgShell('删除路由组','',`<p>确认删除「${esc(g.name)}」？已绑定会话将无法继续使用该组。</p>`,`<button class="btn" data-act="close-dialog2">取消</button><button class="btn danger" data-routing="confirm-delete" data-id="${g.id}">确认</button>`,'modal-sm'));return;}
    if(a==='confirm-delete'){state.groups=state.groups.filter(x=>x.id!==b.dataset.id);if(state.draft?.id===b.dataset.id)state.draft=null;UI.closeSubDialog();}
    if(a==='add'){const value=document.querySelector('#routing-model').value;const m=options().find(m=>key(m).replace('\0','|')===value);if(m)state.draft.members.push({providerId:m.providerId,modelId:m.modelId});}
    if(a==='remove')state.draft.members.splice(i,1);
    if(a==='up'||a==='down'){const to=i+(a==='up'?-1:1);[state.draft.members[i],state.draft.members[to]]=[state.draft.members[to],state.draft.members[i]];}
    if(a==='save'&&state.failNextSave){state.failNextSave=false;state.error='操作失败，草稿已保留：Error: [DESIGN_PREVIEW] 合成保存故障';refresh();return;}if(a==='save'){const d=state.draft;d.name=d.name.trim();if(!d.name)state.error='请填写路由组名称';else if(state.groups.some(g=>g.id!==d.id&&g.name.toLowerCase()===d.name.toLowerCase()))state.error='路由组名称不能重复';else if(!d.members.length)state.error='请至少添加一个模型';else {if(d.id)state.groups[state.groups.findIndex(g=>g.id===d.id)]=d;else state.groups.push({...d,id:'route-demo-'+(state.groups.length+1)});state.draft=null;}}
    sync();refresh();
  });
  Object.defineProperty(D.ai.modelCatalog,'providers',{configurable:true,get:baseCatalog});
  const actions=window.__actions;
  const existingProviderAction=actions?.['ai-model-provider'];
  if(actions&&existingProviderAction)actions['ai-model-provider']=el=>{
    if(el.dataset.name!=='路由组')return existingProviderAction(el);
    store.aiModelBrowse='路由组';
    const first=baseCatalog().find(p=>p.name==='路由组')?.models[0];
    if(first){D.ai.modelCatalog.current.provider='路由组';D.ai.modelCatalog.current.model=first.name;D.ai.modelCatalog.current.providerId='__route_groups__';D.ai.modelCatalog.current.modelId=first.id;D.ai.modelCatalog.current.level='—';}
    store.aiModelQuery='';UI.render();
  };
  const existingModelAction=actions?.['ai-model-set'];
  if(actions&&existingModelAction)actions['ai-model-set']=el=>{
    const provider=baseCatalog().find(p=>p.name===store.aiModelBrowse),model=provider?.models.find(m=>m.name===el.dataset.name);
    if(!provider?.routeGroup||!model)return existingModelAction(el);
    D.ai.modelCatalog.current.provider='路由组';D.ai.modelCatalog.current.model=model.name;D.ai.modelCatalog.current.providerId='__route_groups__';D.ai.modelCatalog.current.modelId=model.id;D.ai.modelCatalog.current.level='—';
    store.aiPop=null;UI.render();
  };
  const start=()=>{if(new URLSearchParams(location.search).get('settings')==='routes')Screens.openSettings('routes');};setTimeout(start,30);
  return {version:'UI-CR118-v4',content,state,options,sync,baseCatalog};
})();


