/* UI-CR132-v1：编码区页签菜单与顶部精简。纯内存设计；文件、保存、会话全为合成演示。 */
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
  const documents = new Map([
    ['src/core/connection.ts',{text:sample,saved:sample}],
    ['README.md',{text:'# 连接配置\n\n项目的连接参数定义与使用说明。\n\n## 参数\n\n- instanceName：实例名称\n- dbName：数据库名称\n- queryLimit：查询条数\n',saved:''}],
    ['src/core/database.ts',{text:'export const databaseName = "demo";\n',saved:''}],
    ['src/core/request.ts',{text:'export async function request() {\n  return true;\n}\n',saved:''}],
    ['package.json',{text:'{\n  "name": "demo-project",\n  "version": "0.0.9"\n}\n',saved:''}]
  ]);
  documents.get('README.md').saved = documents.get('README.md').text;
  documents.get('src/core/database.ts').saved = documents.get('src/core/database.ts').text;
  documents.get('src/core/request.ts').saved = documents.get('src/core/request.ts').text;
  documents.get('package.json').saved = documents.get('package.json').text;
  const state = {active:'src/core/connection.ts',tabs:['src/core/connection.ts'],selected:'src/core/connection.ts',expanded:new Set(['src','src/core']),cache:new Map(),inflight:new Map(),loading:new Set(),generation:0,rows:[],single:false,treeWidth:351,treeOpen:innerWidth>800,aiWidth:468,aiOpen:true,scenario:'normal',fileTarget:null,preview:false,windowOnly:false,saveError:false,model:'gpt-6',provider:'演示供应商',effort:3,menuOpen:false,contextPath:null};
  let toastTimer, saveTimer;
  const notify = text => { $('#toast').textContent=text; $('#toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('#toast').hidden=true,2000); };
  const editor = $('#code-editor');
  const tabElement = path => document.querySelector(`[data-tab="${CSS.escape(path)}"]`);
  const current = () => { if (!state.active) return null; if (!documents.has(state.active)) { const text=`// ${state.active} · 合成样例\nexport const ready = true;\n`; documents.set(state.active,{text,saved:text}); } return documents.get(state.active); };
  const docDirty = path => { const doc=documents.get(path); return !!doc && doc.text!==doc.saved; };
  const dirty = () => { const doc=current(); return !!doc && doc.text!==doc.saved; };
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
  /* CR-132：页签行只保留页签；不渲染保存状态文字、更多按钮和面包屑。 */
  function renderTabs() {
    $('#editor-tabs').innerHTML=state.tabs.map(path=>`<button class="file-tab ${path===state.active?'active':''}" data-tab="${escape(path)}" role="tab" aria-selected="${path===state.active}" title="${escape(path)}" tabindex="${path===state.active?0:-1}"><span class="name">${escape(path.split('/').pop())}${docDirty(path)?' ·':''}</span><span class="close-tab" data-close="${escape(path)}" aria-label="关闭 ${escape(path.split('/').pop())}">×</span></button>`).join('');
    $('#save-error').hidden=!state.saveError;
    $('#empty-editor').hidden=!!state.active;
  }
  function renderEditor() {
    const doc=current();
    if(doc){editor.value=doc.text;updateLines();}else{editor.value='';$('#line-numbers').textContent='';}
    renderTabs();
    $('#mode-bar').hidden=!state.active||!state.active.endsWith('.md');
    $('#code-stage').hidden=state.preview;
    $('#window-preview').hidden=!state.preview;
    $('#markdown-reader').hidden=true;
    $('#back-edit').disabled=state.windowOnly;
    $('#tab-preview').textContent=state.preview?'返回编辑':'窗口预览';
    $('#window-text').textContent=doc?doc.text:'';
  }
  function openFile(path) { clearTimeout(saveTimer); state.active=path; state.selected=path; state.preview=false;state.windowOnly=false;state.saveError=false;if(!state.tabs.includes(path))state.tabs.push(path);renderEditor();renderTree(); }
  function menusClosed(restoreFocus=false) {
    document.querySelectorAll('.menu').forEach(el=>el.hidden=true);
    $('#tree-more').setAttribute('aria-expanded','false');
    const triggerPath = state.contextPath;
    state.menuOpen=false; state.contextPath=null;
    if (restoreFocus && triggerPath) tabElement(triggerPath)?.focus();
  }
  function positionMenu(el, anchor, point) { el.hidden=false; const rect=anchor?.getBoundingClientRect(),x=point?.x ?? rect.right-el.offsetWidth,y=point?.y ?? rect.bottom+4;el.style.left=`${Math.max(8,Math.min(x,innerWidth-el.offsetWidth-8))}px`;el.style.top=`${Math.max(8,Math.min(y,innerHeight-el.offsetHeight-8))}px`; }
  function setDisabled(selector,disabled){$(selector).disabled=!!disabled;}
  function openTabMenu(path,point){
    const idx=state.tabs.indexOf(path); if(idx<0)return;
    state.contextPath=path;state.menuOpen=true;
    $('#tab-menu-tip').textContent=`页签：${path.split('/').pop()}`;
    setDisabled('#tab-close',false);
    setDisabled('#tab-close-others',state.tabs.length<2);
    setDisabled('#tab-close-left',idx<=0);
    setDisabled('#tab-close-right',idx>=state.tabs.length-1);
    setDisabled('#tab-close-all',false);
    setDisabled('#tab-close-unmodified',!state.tabs.some(p=>!docDirty(p)));
    $('#tab-preview').textContent=path===state.active&&state.preview?'返回编辑':'窗口预览';
    setDisabled('#tab-preview',path===state.active&&state.windowOnly);
    setDisabled('#tab-discard',!docDirty(path));
    $('#tab-restore-tree').hidden=state.treeOpen;
    menusClosed();state.contextPath=path;state.menuOpen=true;
    positionMenu($('#tab-menu'),null,point);
    requestAnimationFrame(()=>$('#tab-menu').querySelector('button:not(:disabled):not([hidden])')?.focus());
  }
  function closeDocs(paths){
    const closable=paths.filter(p=>state.tabs.includes(p));
    const original=state.tabs;
    const activeIndex=original.indexOf(state.active);
    const survivors=original.filter(p=>!closable.includes(p));
    for(const path of closable){const doc=documents.get(path);if(doc)doc.text=doc.saved;}
    state.tabs=survivors;
    if(!state.tabs.length){state.active=null;state.selected='';state.preview=false;state.windowOnly=false;state.saveError=false;}
    else if(closable.includes(state.active)){state.active=original.slice(activeIndex+1).find(p=>survivors.includes(p))??original.slice(0,activeIndex).reverse().find(p=>survivors.includes(p));state.selected=state.active;state.preview=false;state.windowOnly=false;state.saveError=false;}
    renderEditor();renderTree();
  }
  function requestClose(paths){
    const dirtyPaths=paths.filter(docDirty);
    if(!dirtyPaths.length){closeDocs(paths);return;}
    const names=dirtyPaths.map(p=>p.split('/').pop());
    const shown=names.slice(0,5).join('、')+(names.length>5?` 等 ${names.length} 个文件`:'');
    confirm('关闭多个未保存文件',`将丢弃 ${dirtyPaths.length} 个文件的未保存草稿：${shown}。取消会完整保留内容、选择和滚动位置。`,()=>closeDocs(paths));
  }
  function menuClose(kind){
    const path=state.contextPath,idx=state.tabs.indexOf(path);if(idx<0)return;
    let targets=[];
    if(kind==='close')targets=[path];
    else if(kind==='others')targets=state.tabs.filter((_,i)=>i!==idx);
    else if(kind==='left')targets=state.tabs.slice(0,idx);
    else if(kind==='right')targets=state.tabs.slice(idx+1);
    else if(kind==='all')targets=state.tabs.slice();
    else if(kind==='unmodified')targets=state.tabs.filter(p=>!docDirty(p));
    menusClosed();
    if(kind==='close'){ if(docDirty(path)){confirm('关闭未保存文件','未保存内容将被丢弃；取消可继续编辑。',()=>closeDocs([path]));}else closeDocs([path]); return; }
    requestClose(targets);
  }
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
  $('#editor-tabs').onclick=event=>{const close=event.target.closest('[data-close]'),tab=event.target.closest('[data-tab]');if(close){event.stopPropagation();const path=close.dataset.close;if(docDirty(path))confirm('关闭未保存文件？','未保存内容将被丢弃；取消可继续编辑。',()=>closeDocs([path]));else closeDocs([path]);}else if(tab){openFile(tab.dataset.tab);}};
  $('#editor-tabs').addEventListener('contextmenu',event=>{const tab=event.target.closest('[data-tab]');if(!tab)return;event.preventDefault();openTabMenu(tab.dataset.tab,{x:event.clientX,y:event.clientY});});
  $('#editor-tabs').addEventListener('keydown',event=>{const tab=event.target.closest('[data-tab]');if(!tab)return;if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();const rect=tab.getBoundingClientRect();openTabMenu(tab.dataset.tab,{x:rect.right-196,y:rect.bottom+4});}});
  editor.addEventListener('input',()=>{const doc=current();if(!doc)return;doc.text=editor.value;updateLines();renderTabs();clearTimeout(saveTimer);if(state.scenario!=='save-error')saveTimer=setTimeout(()=>{doc.saved=doc.text;renderTabs();},1000);});
  editor.addEventListener('scroll',()=>{$('#line-numbers').scrollTop=editor.scrollTop;});
  const save=()=>{const doc=current();if(!doc)return;doc.saved=doc.text;state.saveError=false;renderTabs();};
  $('#retry-save-detail').onclick=save;
  $('#tree-more').onclick=event=>{const el=$('#tree-menu'),open=el.hidden;menusClosed();if(open){positionMenu(el,event.currentTarget);event.currentTarget.setAttribute('aria-expanded','true');el.querySelector('button:not(:disabled)')?.focus();}};
  $('#single-open').onclick=()=>{state.single=!state.single;$('#single-open').setAttribute('aria-checked',String(state.single));$('#single-mark').textContent=state.single?'✓':'';};
  $('#tab-close').onclick=()=>menuClose('close');$('#tab-close-others').onclick=()=>menuClose('others');$('#tab-close-left').onclick=()=>menuClose('left');$('#tab-close-right').onclick=()=>menuClose('right');$('#tab-close-all').onclick=()=>menuClose('all');$('#tab-close-unmodified').onclick=()=>menuClose('unmodified');
  $('#tab-preview').onclick=()=>{state.active=state.contextPath;state.preview=!state.preview;menusClosed();renderEditor();};
  $('#tab-discard').onclick=()=>{const path=state.contextPath;menusClosed();confirm('取消文件修改？',`丢弃「${path.split('/').pop()}」的未保存修改并恢复已保存内容？`,()=>{const doc=documents.get(path);doc.text=doc.saved;state.saveError=false;renderEditor();});};
  $('#tab-restore-tree').onclick=()=>{menusClosed();state.treeOpen=true;layout();};
  $('#back-edit').onclick=()=>{state.preview=false;renderEditor();};
  $('#tree-refresh').onclick=()=>void refreshTree();$('#menu-refresh').onclick=()=>{menusClosed();void refreshTree();};
  function createNode(dir){const selected=state.rows.find(r=>r.path===state.selected),parent=selected?.dir?selected.path:(selected?.path.split('/').slice(0,-1).join('/')||'');confirm(dir?'新建文件夹':'新建文件',`目标目录：${parent||'项目根'}`,name=>{const items=treeData.get(parent)||[];if(items.some(item=>item.name===name)){$('#name-error').textContent='已存在同名项';return false;}items.push({name,dir});treeData.set(parent,items);state.expanded.add(parent);state.cache.delete(parent);void loadDirectory(parent);},true);}
  $('#new-file').onclick=()=>createNode(false);$('#new-dir').onclick=()=>createNode(true);
  $('#context-open').onclick=()=>{menusClosed();const row=state.rows.find(r=>r.path===state.fileTarget);if(row?.dir){state.expanded.add(row.path);void loadDirectory(row.path);}else openFile(state.fileTarget);};
  $('#context-rename').onclick=()=>{const path=state.fileTarget,parent=path.split('/').slice(0,-1).join('/'),oldName=path.split('/').pop();confirm('重命名',path,name=>{const rows=treeData.get(parent)||[];if(rows.some(r=>r.name===name&&r.name!==oldName)){$('#name-error').textContent='已存在同名项';return false;}const row=rows.find(r=>r.name===oldName);if(row)row.name=name;state.cache.delete(parent);void loadDirectory(parent);},true,oldName);};
  $('#context-delete').onclick=()=>confirm('删除文件？',`删除「${state.fileTarget}」？本设计只移除内存样例。`,()=>{const parent=state.fileTarget.split('/').slice(0,-1).join('/'),name=state.fileTarget.split('/').pop();treeData.set(parent,(treeData.get(parent)||[]).filter(r=>r.name!==name));state.cache.delete(parent);void loadDirectory(parent);});
  $('#tree-toggle').onclick=()=>{state.treeOpen=!state.treeOpen;if(state.treeOpen&&innerWidth<=800)state.aiOpen=false;layout();};$('#tree-close').onclick=()=>{state.treeOpen=false;layout();};$('#ai-toggle').onclick=()=>{state.aiOpen=!state.aiOpen;if(state.aiOpen&&innerWidth<=800)state.treeOpen=false;layout();};$('#ai-close').onclick=()=>{state.aiOpen=false;layout();};
  const resize=$('#tree-resize');let drag=null;
  resize.onpointerdown=event=>{if(event.button!==0)return;event.preventDefault();drag={x:event.clientX,width:state.treeWidth};resize.setPointerCapture(event.pointerId);document.body.classList.add('resizing');};
  resize.onpointermove=event=>{if(!drag)return;state.treeWidth=Math.max(180,Math.min(480,drag.width+event.clientX-drag.x));layout();};
  resize.onpointerup=resize.onpointercancel=()=>{drag=null;document.body.classList.remove('resizing');};resize.ondblclick=()=>{state.treeWidth=351;layout();};
  resize.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();state.treeWidth=event.key==='Home'?180:event.key==='End'?480:Math.max(180,Math.min(480,state.treeWidth+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?32:8)));layout();};
  $('#theme').onclick=()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';$('#theme').textContent=dark?'浅色':'深色';};
  const levels=['Off','Low','Medium','High'];
  const providers=['演示供应商','团队模型','路由组',...Array.from({length:16},(_,i)=>`样例供应商 ${i+1}`)];
  const models=['gpt-6','claude-sonnet','text-standard',...Array.from({length:18},(_,i)=>`text-model-${String(i+1).padStart(2,'0')}`)];
  let browsingProvider=state.provider;
  function renderModels(){const q=$('#model-search').value.toLowerCase();$('#providers').innerHTML=providers.map(name=>`<button data-provider="${escape(name)}" class="${name===browsingProvider?'on':''}"><span>${escape(name)}</span></button>`).join('');$('#model-list').innerHTML=models.filter(name=>name.includes(q)).map(name=>`<button data-model="${escape(name)}" class="${name===state.model&&browsingProvider===state.provider?'on':''}"><span>${escape(name)}</span><span class="cap">128K ◇ ✦</span></button>`).join('')||'<div class="model-empty">没有匹配的模型</div>';}
  function positionModel(){if($('#model-pop').hidden)return;const r=$('#model-trigger').getBoundingClientRect(),panel=$('#ai-panel').getBoundingClientRect(),pop=$('#model-pop');pop.style.width=`${Math.min(424,panel.width-16,innerWidth-16)}px`;const minLeft=Math.max(8,panel.left+8),maxLeft=Math.min(innerWidth-pop.offsetWidth-8,panel.right-pop.offsetWidth-8);pop.style.left=`${Math.max(minLeft,Math.min(r.right-pop.offsetWidth,maxLeft))}px`;pop.style.top=`${Math.max(8,Math.min(r.top-pop.offsetHeight-8,innerHeight-pop.offsetHeight-8))}px`;}
  function closeModel(){$('#model-pop').hidden=true;$('#model-trigger').setAttribute('aria-expanded','false');}
  $('#model-trigger').onclick=()=>{const open=$('#model-pop').hidden;menusClosed();$('#model-pop').hidden=!open;$('#model-trigger').setAttribute('aria-expanded',String(open));if(open){renderModels();positionModel();$('#model-search').focus();}};
  $('#model-close').onclick=()=>{closeModel();$('#model-trigger').focus();};$('#model-search').oninput=renderModels;
  function modelLabel(){$('#model-name').textContent=`${state.provider} · ${state.model}`;$('#effort-label').textContent=levels[state.effort];$('#effort-output').textContent=levels[state.effort];}
  $('#providers').onclick=event=>{const button=event.target.closest('[data-provider]');if(button){browsingProvider=button.dataset.provider;renderModels();}};
  $('#model-list').onclick=event=>{const button=event.target.closest('[data-model]');if(button){state.model=button.dataset.model;state.provider=browsingProvider;modelLabel();renderModels();}};
  $('#effort').oninput=event=>{state.effort=Number(event.target.value);modelLabel();};
  $('#send').onclick=()=>{if(!$('#draft').value.trim())return;const node=document.createElement('div');node.className='user-message';node.textContent=$('#draft').value;$('#messages').append(node);$('#draft').value='';notify('已发送内存样例，未调用模型');};
  document.querySelectorAll('[data-inherit]').forEach(button=>button.onclick=()=>notify('沿用现行设计；本稿只评审本次受影响区域'));
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.menu,#tree-more'))menusClosed();if(!event.target.closest('#model-pop,#model-trigger'))closeModel();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){const hadMenu=state.menuOpen;menusClosed(hadMenu);closeModel();}const menu=event.target.closest('.menu');if(menu&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled):not([hidden])')],i=buttons.indexOf(document.activeElement),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}if((event.ctrlKey||event.metaKey)&&event.key==='s'){event.preventDefault();save();}});
  const baseSample = new Map(Array.from(documents, ([path,doc]) => [path,{...doc}]));
  function resetDocs(){documents.clear();Array.from(baseSample,([path,doc])=>[path,{...doc}]).forEach(([path,doc])=>documents.set(path,doc));for(const path of ['README.md','src/core/database.ts','src/core/request.ts','package.json']) documents.get(path).saved=documents.get(path).text;}
  async function scenario(value){state.scenario=value;menusClosed();closeModel();clearTimeout(saveTimer);state.generation++;state.loading.clear();state.inflight.clear();state.saveError=false;state.windowOnly=false;state.preview=false;feedback('');resetDocs();
    const base='src/core/connection.ts';state.active=base;state.tabs=[base];
    if(value==='tabs'||value==='menu'||value==='menu-disabled'||value==='batch-confirm'){
      state.tabs=[base,'README.md','src/core/database.ts','package.json'];
    }
    if(value==='many-tabs'){state.tabs=[base,'README.md','src/core/database.ts','src/core/request.ts','package.json','docs/README.md','src/api/client.ts','src/api/types.ts','src/App.tsx','src/main.tsx'];}
    if(value==='dirty'){state.tabs=[base,'README.md'];documents.get('README.md').text+='// 未保存草稿\n';}
    if(value==='batch-confirm'){documents.get('README.md').text+='// 未保存草稿\n';documents.get('package.json').text+='// 未保存草稿\n';}
    if(value==='save-error'){documents.get(base).text+='// 未保存的草稿\n';state.saveError=true;}
    if(value==='markdown'){state.tabs=[base,'README.md'];state.active='README.md';}
    if(value==='window'){state.preview=true;state.windowOnly=true;state.tabs=[base];}
    if(value==='menu-disabled'){state.tabs=[base];state.active=base;}
    state.selected=state.active;
    renderEditor();modelLabel();renderTree();
    if(['menu','menu-disabled'].includes(value)){
      const path=value==='menu'?'README.md':base;
      requestAnimationFrame(()=>{const rect=document.querySelector(`[data-tab="${CSS.escape(path)}"]`)?.getBoundingClientRect()||{left:300,bottom:110};openTabMenu(path,{x:rect.left+60,y:rect.bottom+4});});
    }
    if(value==='batch-confirm'){state.contextPath=base;state.active=base;setTimeout(()=>{requestClose(state.tabs.filter(p=>p!==base));},0);}
    if(!state.cache.size)await seed();
  }
  $('#scenario').onchange=event=>void scenario(event.target.value);
  $('#open-menu').onclick=()=>{const path=state.tabs[Math.min(1,state.tabs.length-1)]||state.active;const rect=document.querySelector(`[data-tab="${CSS.escape(path)}"]`)?.getBoundingClientRect()||{right:400,bottom:100};openTabMenu(path,{x:rect.right-196,y:rect.bottom+4});};
  $('#read-mode').onclick=()=>{$('#code-stage').hidden=true;$('#markdown-reader').hidden=false;$('#markdown-reader').innerHTML=`<h1>连接配置</h1><pre>${escape(current()?.text||'')}</pre>`;$('#read-mode').setAttribute('aria-pressed','true');$('#edit-mode').setAttribute('aria-pressed','false');};
  $('#edit-mode').onclick=()=>{$('#code-stage').hidden=false;$('#markdown-reader').hidden=true;$('#read-mode').setAttribute('aria-pressed','false');$('#edit-mode').setAttribute('aria-pressed','true');};
  async function seed(){await loadDirectory('');await loadDirectory('src');await loadDirectory('src/core');for(const path of state.expanded)if(!state.cache.has(path))await loadDirectory(path);}
  new ResizeObserver(()=>renderTree()).observe($('#tree'));window.addEventListener('resize',layout);
  if(innerWidth<=800)state.aiOpen=false;
  renderEditor();modelLabel();layout();void seed();
  window.CR132={version:'UI-CR132-v1',kind:'design-only',getState:()=>({tabs:state.tabs.slice(),active:state.active,menuOpen:state.menuOpen,contextPath:state.contextPath,menuItems:[...document.querySelectorAll('#tab-menu button')].filter(button=>!button.hidden).map(button=>({id:button.id,label:button.textContent.trim(),disabled:button.disabled})),saveStateVisible:!!document.querySelector('#save-state'),editorMoreVisible:!!document.querySelector('#editor-more'),breadcrumbsVisible:!!document.querySelector('.breadcrumbs'),treeOpen:state.treeOpen,theme:document.documentElement.dataset.theme}),openMenuFor:(path)=>openTabMenu(path,{x:430,y:120}),closeMenu:()=>menusClosed(),scenario};
})();
