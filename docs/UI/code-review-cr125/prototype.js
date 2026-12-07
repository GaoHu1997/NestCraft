/* UI-CR125-v2：纯内存设计；延时、目录缓存、保存、会话及模型全为合成演示。 */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const paths = {folder:'<path d="M3 6h6l2 2h10v12H3z"/>',file:'<path d="M6 3h8l4 4v14H6zM14 3v5h5"/>',branch:'<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M8 12h4a6 6 0 0 0 6-3"/>',external:'<path d="M14 3h7v7M21 3 11 13M10 5H3v16h16v-7"/>',refresh:'<path d="M20 10a8 8 0 1 0-2 8M20 3v7h-7"/>',more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',history:'<path d="M3 12a9 9 0 1 0 3-7M3 3v6h6M12 7v5l3 2"/>',plus:'<path d="M12 5v14M5 12h14"/>',down:'<path d="m6 9 6 6 6-6"/>',right:'<path d="m9 6 6 6-6 6"/>',up:'<path d="m6 10 6-6 6 6M12 4v16"/>',shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6"/>',loader:'<path d="M12 3a9 9 0 1 1-9 9"/>'};
  const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.file}</svg>`;
  document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = svg(el.dataset.icon); });
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const treeData = new Map([
    ['', [{name:'src',dir:true},{name:'docs',dir:true},{name:'fixtures',dir:true},{name:'README.md'},{name:'package.json'},{name:'tsconfig.json'}]],
    ['src', [{name:'core',dir:true},{name:'components',dir:true},{name:'api',dir:true},{name:'App.tsx'},{name:'main.tsx'},{name:'styles.css'}]],
    ['src/core', [{name:'connection.ts'},{name:'database.ts'},{name:'request.ts'}]],
    ['src/components', Array.from({length:25}, (_,i) => ({name:`Component${String(i+1).padStart(2,'0')}.tsx`}))],
    ['src/api', [{name:'client.ts'},{name:'types.ts'}]],
    ['docs', [{name:'README.md'},{name:'开发说明.md'}]],
    ['fixtures', Array.from({length:260}, (_,i) => ({name:`sample-${String(i+1).padStart(3,'0')}.json`}))]
  ]);
  const sample = 'export interface ConnectionParams {\n  instanceName: string;\n  dbName: string;\n  queryLimit: string;\n}\n';
  const documents = new Map([['src/core/connection.ts',{text:sample,saved:sample}],['README.md',{text:'# 连接配置\n\n项目的连接参数定义与使用说明。\n\n## 参数\n\n- instanceName：实例名称\n- dbName：数据库名称\n- queryLimit：查询条数\n',saved:''}]]);
  documents.get('README.md').saved = documents.get('README.md').text;
  const state = {active:'src/core/connection.ts',tabs:['src/core/connection.ts'],selected:'src/core/connection.ts',expanded:new Set(['src','src/core']),cache:new Map(),inflight:new Map(),loading:new Set(),generation:0,rows:[],single:false,treeWidth:351,treeOpen:innerWidth>800,aiWidth:468,aiOpen:true,scenario:'normal',fileTarget:null,preview:false,windowOnly:false,saveError:false,model:'gpt-6',provider:'演示供应商',effort:3};
  let toastTimer, saveTimer;
  const notify = text => { $('#toast').textContent=text; $('#toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('#toast').hidden=true,2000); };
  const editor = $('#code-editor');
  const current = () => { if (!documents.has(state.active)) { const text=`// ${state.active} · 合成样例\nexport const ready = true;\n`; documents.set(state.active,{text,saved:text}); } return documents.get(state.active); };
  const dirty = () => current().text !== current().saved;
  const feedback = (text,error=false) => { const el=$('#tree-feedback'); el.hidden=!text; el.textContent=text; el.classList.toggle('error',error); };
  function loadDirectory(path, force=false) {
    if (!force && state.cache.has(path)) return Promise.resolve(state.cache.get(path));
    const key = `${state.generation}:${path}`;
    if (state.inflight.has(key)) return state.inflight.get(key);
    const gen=state.generation; state.loading.add(path); renderTree();
    const promise = new Promise(resolve => setTimeout(() => {
      if(gen !== state.generation) { resolve([]); return; }
      const children=(treeData.get(path)||[]).map(item=>({...item,path:path?`${path}/${item.name}`:item.name}));
      state.cache.set(path,children); state.loading.delete(path); state.inflight.delete(key); renderTree(); resolve(children);
    },300));
    state.inflight.set(key,promise); return promise;
  }
  function renderTree() {
    const rows=[];
    function walk(path, depth) { for (const item of state.cache.get(path)||[]) { rows.push({...item,depth}); if(item.dir && state.expanded.has(item.path)) walk(item.path,depth+1); } }
    walk('',0); state.rows=rows;
    const viewport=$('#tree'),space=$('#tree-space');
    space.style.height=`${rows.length*26}px`;
    const start=Math.max(0,Math.floor(viewport.scrollTop/26)-6),end=Math.min(rows.length,Math.ceil((viewport.scrollTop+viewport.clientHeight)/26)+6);
    space.innerHTML=rows.slice(start,end).map((row,index)=>`<button class="tree-row ${state.selected===row.path?'active':''}" data-path="${escape(row.path)}" role="treeitem" aria-selected="${state.selected===row.path}" ${row.dir?`aria-expanded="${state.expanded.has(row.path)}"`:''} aria-level="${row.depth+1}" style="top:${(start+index)*26}px;padding-left:${8+row.depth*14}px" title="${escape(row.path)}"><span class="chevron">${row.dir?svg(state.expanded.has(row.path)?'down':'right'):''}</span><span class="${row.dir?'folder-icon':'type-icon'}">${svg(row.dir?'folder':'file')}</span><span class="file-name">${escape(row.name)}</span>${state.loading.has(row.path)?`<span class="row-loading" role="status" aria-label="正在加载">${svg('loader')}</span>`:''}</button>`).join('');
    viewport.setAttribute('aria-busy',String(state.loading.has('')));
  }
  function updateLines() { $('#line-numbers').textContent=Array.from({length:editor.value.split('\n').length},(_,i)=>i+1).join('\n'); $('#line-numbers').scrollTop=editor.scrollTop; }
  function renderTabs() {
    $('#editor-tabs').innerHTML=state.tabs.map(path=>`<button class="file-tab ${path===state.active?'active':''}" data-tab="${escape(path)}" role="tab" aria-selected="${path===state.active}" title="${escape(path)}"><span class="name">${escape(path.split('/').pop())}${documents.get(path)?.text!==documents.get(path)?.saved?' ·':''}</span><span class="close-tab" data-close="${escape(path)}" aria-label="关闭 ${escape(path.split('/').pop())}">×</span></button>`).join('');
    $('#save-state').textContent=state.windowOnly?'只读窗口':state.saveError?'保存失败':dirty()?'未保存':'已保存';
    $('#retry-save').hidden=!state.saveError; $('#save-error').hidden=!state.saveError;
    $('#discard').disabled=!dirty() || state.windowOnly;
  }
  function renderEditor() {
    editor.value=current().text; updateLines(); renderTabs();
    $('#breadcrumbs').innerHTML=`<button class="file-crumb" title="${escape(state.active)}">${escape(state.active.split('/').pop())}</button><span>›</span><button id="symbol-crumb">${state.active.endsWith('.ts')?'ConnectionParams':'文档'}</button>`;
    $('#symbol-crumb').onclick=()=>{editor.focus();editor.setSelectionRange(0,Math.min(46,editor.value.length));editor.scrollTop=0;};
    $('#mode-bar').hidden=!state.active.endsWith('.md');
    $('#code-stage').hidden=state.preview; $('#window-preview').hidden=!state.preview; $('#markdown-reader').hidden=true;
    $('#back-edit').disabled=state.windowOnly; $('#preview').textContent=state.preview?'返回编辑':'窗口预览';
    $('#window-text').textContent=current().text;
  }
  function openFile(path) { clearTimeout(saveTimer); state.active=path; state.selected=path; state.preview=false;state.windowOnly=false;state.saveError=false;if(!state.tabs.includes(path))state.tabs.push(path);renderEditor();renderTree(); }
  function menusClosed() { document.querySelectorAll('.menu').forEach(el=>el.hidden=true);['tree-more','editor-more'].forEach(id=>$('#'+id).setAttribute('aria-expanded','false')); }
  function positionMenu(el, anchor, point) { el.hidden=false; const rect=anchor?.getBoundingClientRect(),x=point?.x ?? rect.right-el.offsetWidth,y=point?.y ?? rect.bottom+4;el.style.left=`${Math.max(8,Math.min(x,innerWidth-el.offsetWidth-8))}px`;el.style.top=`${Math.max(8,Math.min(y,innerHeight-el.offsetHeight-8))}px`; }
  function menuToggle(id,button) { const el=$(id),open=el.hidden;menusClosed();if(open){positionMenu(el,button);button.setAttribute('aria-expanded','true');el.querySelector('button:not(:disabled)')?.focus();} }
  let previousNarrow=innerWidth<=800,wideVisibility={tree:true,ai:true};
  function layout() {
    const narrow=innerWidth<=800;
    if(narrow!==previousNarrow){
      if(narrow){wideVisibility={tree:state.treeOpen,ai:state.aiOpen};state.treeOpen=false;state.aiOpen=false;}
      else{state.treeOpen=wideVisibility.tree;state.aiOpen=wideVisibility.ai;}
      previousNarrow=narrow;
    }
    const ai=state.aiOpen&&!narrow?state.aiWidth:0,budget=Math.max(0,innerWidth-44-ai-320);
    const effective=narrow?Math.min(state.treeWidth,innerWidth-56):Math.min(state.treeWidth,budget);
    $('#tree-pane').hidden=!state.treeOpen||(!narrow&&budget<180); $('#tree-pane').style.width=`${Math.max(narrow?0:180,effective)}px`;
    $('#ai-panel').hidden=!state.aiOpen;$('#ai-panel').style.width=`${state.aiWidth}px`;$('#ai-panel').classList.toggle('mobile-open',narrow&&state.aiOpen);
    $('#tree-toggle').classList.toggle('on',!$('#tree-pane').hidden);$('#tree-resize').setAttribute('aria-valuenow',String(Math.round(effective)));renderTree();positionModel();
  }
  async function refreshTree() { feedback('正在刷新目录…'); const loaded=[...state.cache.keys()]; await loadDirectory('',true); for(let i=0;i<loaded.length;i+=4) await Promise.all(loaded.slice(i,i+4).filter(p=>p!=='').map(p=>loadDirectory(p,true)));feedback(''); }
  const dialog=$('#confirm');let confirmAction=null;
  function confirm(title,text,action,naming=false,value='') { menusClosed();$('#confirm-title').textContent=title;$('#confirm-text').textContent=text;$('#name-label').hidden=!naming;$('#name-input').value=value;$('#name-error').textContent='';confirmAction=action;dialog.showModal(); if(naming)requestAnimationFrame(()=>{$('#name-input').focus();const dot=value.lastIndexOf('.');$('#name-input').setSelectionRange(0,dot>0?dot:value.length);}); }
  $('#confirm-ok').onclick=event=>{event.preventDefault();const value=$('#name-input').value.trim();if(!$('#name-label').hidden&&(!value||/[\\/:*?"<>|]/.test(value))){$('#name-error').textContent='请输入合法名称';return;}if(confirmAction?.(value)===false)return;dialog.close('ok');};
  $('#tree').addEventListener('scroll',renderTree);
  $('#tree').addEventListener('click',async event=>{const row=event.target.closest('[data-path]');if(!row)return;const item=state.rows.find(r=>r.path===row.dataset.path);state.selected=item.path;if(item.dir){if(state.expanded.has(item.path))state.expanded.delete(item.path);else{state.expanded.add(item.path);void loadDirectory(item.path);}renderTree();}else{renderTree();if(state.single)openFile(item.path);}});
  $('#tree').addEventListener('dblclick',event=>{const row=event.target.closest('[data-path]');if(row&&!state.rows.find(r=>r.path===row.dataset.path)?.dir)openFile(row.dataset.path);});
  $('#tree').addEventListener('contextmenu',event=>{const row=event.target.closest('[data-path]');if(!row)return;event.preventDefault();state.fileTarget=row.dataset.path;menusClosed();positionMenu($('#file-menu'),null,{x:event.clientX,y:event.clientY});});
  $('#tree').addEventListener('keydown',event=>{const idx=state.rows.findIndex(r=>r.path===state.selected);let next=idx;if(event.key==='ArrowDown')next=Math.min(state.rows.length-1,idx+1);else if(event.key==='ArrowUp')next=Math.max(0,idx-1);else if(event.key==='Home')next=0;else if(event.key==='End')next=state.rows.length-1;else if(event.key==='Enter'){const row=state.rows[idx];if(row){if(row.dir){state.expanded.add(row.path);void loadDirectory(row.path);}else openFile(row.path);}event.preventDefault();return;}else return;event.preventDefault();if(!state.rows[next])return;state.selected=state.rows[next].path;$('#tree').scrollTop=Math.max(0,next*26-$('#tree').clientHeight/2);renderTree();});
  $('#editor-tabs').onclick=event=>{const close=event.target.closest('[data-close]'),tab=event.target.closest('[data-tab]');if(close){const path=close.dataset.close,drop=()=>{state.tabs=state.tabs.filter(p=>p!==path);if(state.active===path)state.active=state.tabs[0]||'src/core/connection.ts';if(!state.tabs.length)state.tabs.push(state.active);renderEditor();};const doc=documents.get(path);if(doc&&doc.text!==doc.saved)confirm('关闭未保存文件？','未保存内容将被丢弃；取消可继续编辑。',drop);else drop();}else if(tab)openFile(tab.dataset.tab);};
  editor.addEventListener('input',()=>{current().text=editor.value;updateLines();renderTabs();clearTimeout(saveTimer);if(state.scenario!=='save-error')saveTimer=setTimeout(()=>{current().saved=current().text;renderTabs();},1000);});
  editor.addEventListener('scroll',()=>{$('#line-numbers').scrollTop=editor.scrollTop;});
  const save=()=>{current().saved=current().text;state.saveError=false;renderTabs();};
  $('#retry-save').onclick=save;$('#retry-save-detail').onclick=save;
  $('#tree-more').onclick=event=>menuToggle('#tree-menu',event.currentTarget);$('#editor-more').onclick=event=>menuToggle('#editor-menu',event.currentTarget);
  $('#single-open').onclick=()=>{state.single=!state.single;$('#single-open').setAttribute('aria-checked',String(state.single));$('#single-mark').textContent=state.single?'✓':'';};
  $('#preview').onclick=()=>{state.preview=!state.preview;menusClosed();renderEditor();};$('#back-edit').onclick=()=>{state.preview=false;renderEditor();};
  $('#discard').onclick=()=>confirm('取消文件修改？',`丢弃「${state.active.split('/').pop()}」的未保存修改并恢复已保存内容？`,()=>{current().text=current().saved;state.saveError=false;renderEditor();});
  $('#tree-refresh').onclick=()=>void refreshTree();$('#menu-refresh').onclick=()=>{menusClosed();void refreshTree();};
  function createNode(dir){const selected=state.rows.find(r=>r.path===state.selected),parent=selected?.dir?selected.path:(selected?.path.split('/').slice(0,-1).join('/')||'');confirm(dir?'新建文件夹':'新建文件',`目标目录：${parent||'项目根'}`,name=>{const items=treeData.get(parent)||[];if(items.some(item=>item.name===name)){$('#name-error').textContent='已存在同名项';return false;}items.push({name,dir});treeData.set(parent,items);state.expanded.add(parent);state.cache.delete(parent);void loadDirectory(parent);},true);}
  $('#new-file').onclick=()=>createNode(false);$('#new-dir').onclick=()=>createNode(true);
  $('#context-open').onclick=()=>{menusClosed();const row=state.rows.find(r=>r.path===state.fileTarget);if(row?.dir){state.expanded.add(row.path);void loadDirectory(row.path);}else openFile(state.fileTarget);};
  $('#context-rename').onclick=()=>{const path=state.fileTarget,parent=path.split('/').slice(0,-1).join('/'),oldName=path.split('/').pop();confirm('重命名',path,name=>{const rows=treeData.get(parent)||[];if(rows.some(r=>r.name===name&&r.name!==oldName)){$('#name-error').textContent='已存在同名项';return false;}const row=rows.find(r=>r.name===oldName);if(row)row.name=name;state.cache.delete(parent);void loadDirectory(parent);},true,oldName);};
  $('#context-delete').onclick=()=>confirm('删除文件？',`删除「${state.fileTarget}」？本设计只移除内存样例。`,()=>{const parent=state.fileTarget.split('/').slice(0,-1).join('/'),name=state.fileTarget.split('/').pop();treeData.set(parent,(treeData.get(parent)||[]).filter(r=>r.name!==name));state.cache.delete(parent);void loadDirectory(parent);});
  $('#restore-tree').onclick=()=>{menusClosed();state.treeOpen=true;layout();};$('#tree-toggle').onclick=()=>{state.treeOpen=!state.treeOpen;if(state.treeOpen&&innerWidth<=800)state.aiOpen=false;layout();};$('#tree-close').onclick=()=>{state.treeOpen=false;layout();};$('#ai-toggle').onclick=()=>{state.aiOpen=!state.aiOpen;if(state.aiOpen&&innerWidth<=800)state.treeOpen=false;layout();};$('#ai-close').onclick=()=>{state.aiOpen=false;layout();};
  const resize=$('#tree-resize');let drag=null;
  resize.onpointerdown=event=>{if(event.button!==0)return;event.preventDefault();drag={x:event.clientX,width:state.treeWidth};resize.setPointerCapture(event.pointerId);document.body.classList.add('resizing');};
  resize.onpointermove=event=>{if(!drag)return;state.treeWidth=Math.max(180,Math.min(480,drag.width+event.clientX-drag.x));layout();};
  resize.onpointerup=resize.onpointercancel=()=>{drag=null;document.body.classList.remove('resizing');};resize.ondblclick=()=>{state.treeWidth=351;layout();};
  resize.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();state.treeWidth=event.key==='Home'?180:event.key==='End'?480:Math.max(180,Math.min(480,state.treeWidth+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?32:8)));layout();};
  $('#ai-width').oninput=event=>{state.aiWidth=Number(event.target.value);$('#ai-width-value').textContent=`${state.aiWidth}px`;layout();};
  $('#theme').onclick=()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';$('#theme').textContent=dark?'浅色':'深色';};
  const levels=['Off','Low','Medium','High'];
  const providers=['演示供应商','团队模型','路由组',...Array.from({length:16},(_,i)=>`样例供应商 ${i+1}`)];
  const models=['gpt-6','claude-sonnet','text-standard',...Array.from({length:18},(_,i)=>`text-model-${String(i+1).padStart(2,'0')}`)];
  let browsingProvider=state.provider;
  function renderModels(){const q=$('#model-search').value.toLowerCase();$('#providers').innerHTML=providers.map(name=>`<button data-provider="${escape(name)}" class="${name===browsingProvider?'on':''}"><span>${escape(name)}</span></button>`).join('');$('#model-list').innerHTML=state.scenario==='model-empty'?'<div class="model-empty">当前没有可用模型，请检查供应商配置。</div>':models.filter(name=>name.includes(q)).map(name=>`<button data-model="${escape(name)}" class="${name===state.model&&browsingProvider===state.provider?'on':''}"><span>${escape(name)}</span><span class="cap">128K ◇ ✦</span></button>`).join('')||'<div class="model-empty">没有匹配的模型</div>';}
  function positionModel(){if($('#model-pop').hidden)return;const r=$('#model-trigger').getBoundingClientRect(),panel=$('#ai-panel').getBoundingClientRect(),pop=$('#model-pop');pop.style.width=`${Math.min(424,panel.width-16,innerWidth-16)}px`;const minLeft=Math.max(8,panel.left+8),maxLeft=Math.min(innerWidth-pop.offsetWidth-8,panel.right-pop.offsetWidth-8);pop.style.left=`${Math.max(minLeft,Math.min(r.right-pop.offsetWidth,maxLeft))}px`;pop.style.top=`${Math.max(8,Math.min(r.top-pop.offsetHeight-8,innerHeight-pop.offsetHeight-8))}px`;}
  function closeModel(){$('#model-pop').hidden=true;$('#model-trigger').setAttribute('aria-expanded','false');}
  $('#model-trigger').onclick=()=>{const open=$('#model-pop').hidden;menusClosed();$('#model-pop').hidden=!open;$('#model-trigger').setAttribute('aria-expanded',String(open));if(open){renderModels();positionModel();$('#model-search').focus();}};
  $('#model-close').onclick=()=>{closeModel();$('#model-trigger').focus();};$('#model-search').oninput=renderModels;
  function modelLabel(){$('#model-name').textContent=state.scenario==='long'?'某个很长的演示供应商 · very-long-model-name-preview-2026':state.scenario==='model-stale'?'当前模型不可用':state.scenario==='model-empty'?'选择模型':`${state.provider} · ${state.model}`;$('#model-trigger').title=`${$('#model-name').textContent} ${levels[state.effort]}`;$('#effort-label').textContent=levels[state.effort];$('#effort-output').textContent=levels[state.effort];}
  $('#providers').onclick=event=>{const button=event.target.closest('[data-provider]');if(button){browsingProvider=button.dataset.provider;renderModels();}};
  $('#model-list').onclick=event=>{const button=event.target.closest('[data-model]');if(button){state.model=button.dataset.model;state.provider=browsingProvider;modelLabel();renderModels();}};
  $('#effort').oninput=event=>{state.effort=Number(event.target.value);modelLabel();};
  $('#send').onclick=()=>{if(!$('#draft').value.trim())return;const node=document.createElement('div');node.className='user-message';node.textContent=$('#draft').value;$('#messages').append(node);$('#draft').value='';notify('已发送内存样例，未调用模型');};
  document.querySelectorAll('[data-inherit]').forEach(button=>button.onclick=()=>notify('沿用现行设计；本稿只评审本次受影响区域'));
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.menu,#tree-more,#editor-more'))menusClosed();if(!event.target.closest('#model-pop,#model-trigger'))closeModel();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){menusClosed();closeModel();}const menu=event.target.closest('.menu');if(menu&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}if((event.ctrlKey||event.metaKey)&&event.key==='s'){event.preventDefault();save();}});
  async function scenario(value){state.scenario=value;menusClosed();closeModel();clearTimeout(saveTimer);state.generation++;state.loading.clear();state.inflight.clear();state.saveError=false;state.windowOnly=false;state.preview=false;feedback('');$('#model-trigger').disabled=value==='locked';$('#worktree').disabled=value==='locked';$('#send').disabled=['locked','model-empty','model-stale'].includes(value);state.active='src/core/connection.ts';if(!state.tabs.includes(state.active))state.tabs.push(state.active);
    if(value==='loading'){state.cache.clear();feedback('正在加载目录…');renderTree();}
    else if(value==='empty'){state.cache.clear();feedback('目录为空');renderTree();}
    else if(value==='error'){feedback('目录读取失败，请重试。',true);}
    else if(value==='refresh'){void refreshTree();}
    else if(value==='save-error'){current().text+='// 未保存的草稿\n';state.saveError=true;}
    else if(value==='window'){state.preview=true;state.windowOnly=true;}
    else if(value==='markdown'){state.active='README.md';if(!state.tabs.includes(state.active))state.tabs.push(state.active);}
    modelLabel();renderEditor();
    if(!['loading','empty','error'].includes(value)&&!state.cache.size)await seed();
  }
  $('#scenario').onchange=event=>void scenario(event.target.value);
  $('#read-mode').onclick=()=>{$('#code-stage').hidden=true;$('#markdown-reader').hidden=false;$('#markdown-reader').innerHTML=`<h1>连接配置</h1><pre>${escape(current().text)}</pre>`;$('#read-mode').setAttribute('aria-pressed','true');$('#edit-mode').setAttribute('aria-pressed','false');};
  $('#edit-mode').onclick=()=>{$('#code-stage').hidden=false;$('#markdown-reader').hidden=true;$('#read-mode').setAttribute('aria-pressed','false');$('#edit-mode').setAttribute('aria-pressed','true');};
  async function seed(){await loadDirectory('');await loadDirectory('src');await loadDirectory('src/core');for(const path of state.expanded)if(!state.cache.has(path))await loadDirectory(path);}
  new ResizeObserver(()=>renderTree()).observe($('#tree'));window.addEventListener('resize',layout);
  if(innerWidth<=800)state.aiOpen=false;
  renderEditor();modelLabel();layout();void seed();
  window.CR125={version:'UI-CR125-v2',kind:'design-only',getState:()=>({treeWidth:state.treeWidth,cache:[...state.cache.keys()],rows:state.rows.length,active:state.active}),loadDirectory,scenario};
})();
