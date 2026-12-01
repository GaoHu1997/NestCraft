/* UI-CR111-v1: synthetic, memory-only UI. No IPC, fetch, persistence or file writes. */
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const product = {id:'markdown', name:'产品计划.md', html:initial};
  const release = {id:'release', name:'发布检查.md', html:'<h1>发布检查</h1><h2 id="release-check">发布前检查</h2><p id="reference-product">按《产品计划》的排期与分工执行发布前检查。</p><p>合成显式链接：[[产品计划#排期与分工]]。</p>'};
  const acceptance = {id:'acceptance', name:'验收清单.md', html:'<h1>验收清单</h1><h2 id="accept-check">需求核对</h2><p id="reference-product">按《产品计划》的本周目标逐项核对交付范围。</p><p>合成显式链接：[[产品计划#本周目标]]。</p>'};
  const architecture = {id:'architecture',name:'技术架构.md',html:'<h1>技术架构</h1><h2 id="architecture-facts">知识处理</h2><p id="architecture-evidence">栖造提供知识库。知识库包含全文索引。文档解析为全文索引提供正文。实体关系图谱从文档解析结果中抽取关系。</p><p>这是合成演示正文，没有任何双链或文档引用。</p>'};
  const documents = [product, release, acceptance, architecture];
  const references = [
    {source:'release', target:'markdown', section:'发布前检查', snippet:'按《产品计划》的排期与分工执行发布前检查。'},
    {source:'acceptance', target:'markdown', section:'需求核对', snippet:'按《产品计划》的本周目标逐项核对交付范围。'}
  ];
  const projects = [{id:'p1',name:'产品工作台',detail:'需求、设计与交付',granted:true},{id:'p2',name:'内部工具',detail:'团队工具与运维资料',granted:false},{id:'p3',name:'演示项目',detail:'只读检索示例',granted:false}];
  let savedGrants = new Set(['p1']), draftGrants = new Set(savedGrants), savedWrites = new Set(), draftWrites = new Set(), savedDeletes = new Set(), draftDeletes = new Set(), grantFeedback = '', grantSaving = false;
  let revision = 4, published = true, hasLinks = true, phase = -1, running = false, timer = 0, updateStatus = '已就绪';
  let updateOutcome = 'success', referenceState = 'normal', grantState = 'normal', graphMode = 'all';
  let refRetry = false, graphDepth = '1', graphAttachments = false, graphUnresolved = false;
  const stages = ['扫描原件','更新全文索引','解析文档链接','抽取实体与关系','校验并发布'];
  const control = document.createElement('span'); control.className = 'review-cr111';
  control.innerHTML = '<label>引用 <select id="reference-scene" aria-label="引用卡片状态"><option value="normal">有引用</option><option value="empty">无引用</option><option value="loading">加载中</option><option value="error">读取失败</option></select></label> <label>更新 <select id="update-scene" aria-label="知识库更新结果"><option value="success">成功</option><option value="empty">完成但无显式链接</option><option value="failed">链接阶段失败</option><option value="never">首次未更新</option></select></label> <label>授权 <select id="grant-scene" aria-label="授权页面状态"><option value="normal">正常</option><option value="loading">加载中</option><option value="empty">无项目</option><option value="load-error">读取失败</option><option value="save-error">保存失败</option><option value="readonly">无管理权限</option><option value="long">长清单</option></select></label>';
  document.querySelector('.review').append(control);
  documents.slice(1).forEach(doc => {
    const button = document.createElement('button'); button.className = 'file'; button.dataset.reviewDoc = doc.id; button.textContent = '▤　' + doc.name;
    button.onclick = () => openDocument(doc.id); byId('file-list').append(button);
  });
  const card = document.createElement('section'); card.className = 'references-card'; card.id = 'references-card'; card.setAttribute('aria-label','引用本文');
  byId('scroll').append(card);

  function openDocument(id, locate = false) {
    const doc = documents.find(item => item.id === id); if (!doc) return;
    window.officeDesign?.inspect().opened && byId('format').dispatchEvent(new Event('change'));
    window.knowledgeDesign.openDocument();
    current = doc.id; currentFormat = 'markdown'; editing = false;
    if (!models.has(doc.id)) models.set(doc.id, model(doc.id, doc.name, doc.html));
    show();
    document.querySelectorAll('#file-list .file').forEach(button => button.classList.toggle('selected',id === 'markdown' ? button.dataset.format === 'markdown' : button.dataset.reviewDoc === id));
    renderReferences();
    if (locate) { const target = editor.querySelector('#reference-product'); target?.classList.add('reference-target'); target?.scrollIntoView({block:'center'}); }
  }
  function renderReferences() {
    card.hidden = !['markdown','html'].includes(currentFormat) || ['loading','new'].includes(scene()) || !!window.officeDesign?.inspect().opened;
    if (card.hidden) return;
    let content;
    if (referenceState === 'loading') content = '<p role="status">正在读取引用来源…</p>';
    else if (referenceState === 'error' && !refRetry) content = '<p role="alert">引用来源读取失败，正文仍可阅读。</p><button id="reference-retry">重试</button>';
    else {
      const rows = referenceState === 'empty' || scene() === 'empty' || !hasLinks || current !== 'markdown' ? [] : references;
      content = rows.length ? rows.map(row => {
        const doc = documents.find(item => item.id === row.source);
        return `<button class="reference-row" data-reference-source="${row.source}"><b>${escape(doc.name)}</b><span class="reference-position">${escape(doc.name)} › ${escape(row.section)}</span><span class="reference-snippet">${escape(row.snippet)}</span></button>`;
      }).join('') : '<p>暂无文档引用本文。</p>';
    }
    card.innerHTML = `<h2>引用本文</h2><p>哪些文档引用了这篇内容</p>${content}`;
    card.querySelectorAll('[data-reference-source]').forEach(button => button.onclick = () => openDocument(button.dataset.referenceSource,true));
    byId('reference-retry')?.addEventListener('click',()=>{refRetry=true;renderReferences();});
  }
  new MutationObserver(renderReferences).observe(editor,{childList:true,subtree:true});
  document.querySelectorAll('[data-format]').forEach(button=>button.addEventListener('click',renderReferences));
  byId('format').addEventListener('change',renderReferences); byId('scene').addEventListener('change',renderReferences);
  byId('reference-scene').onchange = event => {referenceState = event.target.value;refRetry=false;renderReferences();};

  function graph() {
    const header = `<div class="detail-kicker">管理 / 知识图谱</div><h1>知识图谱</h1><p class="detail-lead">从文档之间的显式链接查看关系，点击节点打开来源。</p><div class="detail-actions"><button data-graph-mode="all" class="${graphMode==='all'?'primary':''}">整库视图</button><button data-graph-mode="local" class="${graphMode==='local'?'primary':''}">当前文档关联</button><button id="graph-update">查看知识库更新</button></div>`;
    const filters = `<div class="detail-toolbar"><label>深度 <select id="graph-depth" aria-label="邻居深度">${['1','2','3'].map(n=>`<option ${n===graphDepth?'selected':''}>${n}</option>`).join('')}</select></label><label><input id="graph-attachments" type="checkbox" ${graphAttachments?'checked':''}> 含附件</label><label><input id="graph-unresolved" type="checkbox" ${graphUnresolved?'checked':''}> 只看未解析</label></div>`;
    if (!published) return `<div class="detail-wrap">${header}${filters}<div class="empty-detail">尚未更新知识库。更新后同步提供全文搜索、反向引用和图谱。</div></div>`;
    if (graphUnresolved) return `<div class="detail-wrap">${header}${filters}<p class="update-revision">发布版本 v${revision}</p><div class="empty-detail">没有未解析链接。当前合成样例的两个文档链接均已解析。</div></div>`;
    const nodes = graphMode === 'local' && current !== 'markdown' && graphDepth==='1' ? documents.filter(doc=>doc.id==='markdown'||doc.id===current) : documents;
    const positions = {markdown:[50,49],release:[23,24],acceptance:[77,73],architecture:[77,24]};
    const edges = hasLinks ? references.filter(row=>nodes.some(doc=>doc.id===row.source)) : [];
    return `<div class="detail-wrap">${header}${filters}<p class="update-revision">同一发布版本 v${revision} · ${nodes.length} 个文档 · ${edges.length} 条显式关系</p>${!hasLinks?'<div class="update-banner">已完成更新，文档尚无显式链接。保留文档节点；可添加 [[文档名]] 或文档链接后更新。</div>':''}${running?'<div class="update-banner" role="status">新版本更新中，当前显示上一有效版本。</div>':''}<div class="graph-shell"><svg viewBox="0 0 100 100" role="img" aria-label="文档显式链接图谱">${edges.map(row=>`<line class="edge" x1="${positions[row.source][0]}" y1="${positions[row.source][1]}" x2="50" y2="49"/>`).join('')}${nodes.map(doc=>`<g class="graph-node ${doc.id==='markdown'?'central':''}" data-review-node="${doc.id}" tabindex="0" role="button" aria-label="打开 ${escape(doc.name)}"><circle cx="${positions[doc.id][0]}" cy="${positions[doc.id][1]}" r="${doc.id==='markdown'?12:9}"/><text x="${positions[doc.id][0]}" y="${positions[doc.id][1]}">${escape(doc.name.replace('.md',''))}</text></g>`).join('')}</svg></div><p class="muted small">${graphAttachments?'当前合成样例无附件。':''}文档、引用卡片与关系计数使用同一合成夹具；不自动推断语义关系。</p></div>`;
  }
  function update() {
    return `<div class="detail-wrap"><div class="detail-kicker">管理 / 知识库更新</div><h1>知识库更新</h1><p class="detail-lead">一次更新，同步全文搜索、文档引用、实体与关系图谱。</p><div class="stat-row"><div class="stat-card"><b>${published?documents.length:'—'}</b><span>已发布文档</span></div><div class="stat-card"><b>${published?(hasLinks?references.length:0):'—'}</b><span>文档引用</span></div><div class="stat-card"><b>${published?'v'+revision:'—'}</b><span>共同发布版本</span></div></div><div class="info-card"><h2>当前更新</h2><p id="unified-update-status" role="status">${escape(updateStatus)}</p><ol class="update-stages">${stages.map((name,index)=>`<li data-state="${running&&index===phase?'running':updateStatus.includes('失败')&&index===phase?'failed':'idle'}"><b>${name}</b><span>${phase<index?'等待':running&&phase===index?'进行中':phase>index||updateStatus==='更新完成'?'完成':updateStatus.includes('失败')?'未完成':updateStatus.includes('取消')?'已停止':'等待'}</span></li>`).join('')}</ol><div class="detail-actions"><button id="unified-start" class="primary" ${running?'disabled':''}>${updateStatus.includes('失败')?'重试更新':'更新知识库'}</button><button id="unified-cancel" ${!running?'disabled':''}>取消更新</button><button id="unified-graph">查看知识图谱</button></div></div><p class="detail-note">${published?'更新期间继续使用上一有效版本；失败或取消不发布半成品。':'尚无有效版本，完成正文与关系处理后再发布。'} 向量模型用于相似检索；实体抽取另需具备该能力的模型，配置与用量授权明确后才执行。</p></div>`;
  }
  function refreshTool(view) {window.knowledgeDesign.openManage(view);}
  function start() {
    if (running) return;
    running=true;phase=0;updateStatus=stages[phase]+'中';byId('side-index-status').textContent='更新中';
    refreshTool('index');
    const advance = () => {
      if (!running) return;
      if (phase===2 && updateOutcome==='failed') {running=false;updateStatus='链接阶段失败：本轮未发布，上一有效版本保留。';byId('side-index-status').textContent='需重试';refreshVisible();return;}
      if (phase===3 && window.kgReview && !window.kgReview.canExtract()) {running=false;updateStatus=window.kgReview.blockReason()+'；本轮未发布，原有全文和图谱仍可用。';byId('side-index-status').textContent='图谱未完成';refreshVisible();return;}
      phase++;
      if (phase===stages.length) {running=false;published=true;revision++;hasLinks=updateOutcome!=='empty';window.kgReview?.published(revision);updateStatus='更新完成';byId('side-index-status').textContent='已同步';renderReferences();refreshVisible();return;}
      updateStatus=stages[phase]+'中';refreshVisible();timer=setTimeout(advance,650);
    };
    timer=setTimeout(advance,650);
  }
  function cancel() {if(!running)return;clearTimeout(timer);running=false;updateStatus='本轮更新已取消，上一有效版本保留。';byId('side-index-status').textContent='已取消';refreshVisible();}
  function refreshVisible() {
    if (byId('workspace-view').hidden) return;
    if (byId('unified-update-status')) refreshTool('index');
    else if (byId('graph-update') || byId('kg-update')) refreshTool('graph');
  }
  const entityOutcomes=document.createElement('optgroup');entityOutcomes.label='实体抽取阶段';
  entityOutcomes.innerHTML='<option value="entity-running">正在抽取实体与关系</option><option value="entity-failed">实体关系抽取失败</option>';
  byId('update-scene').append(entityOutcomes);
  byId('update-scene').onchange = event => {
    clearTimeout(timer);running=false;phase=-1;updateOutcome=event.target.value;published=updateOutcome!=='never';hasLinks=updateOutcome!=='empty';
    if(updateOutcome==='entity-running'||updateOutcome==='entity-failed'){
      phase=3;running=updateOutcome==='entity-running';
      updateStatus=running?'正在抽取实体与关系；上一有效版本仍可使用。':'实体关系抽取失败：本轮未发布，上一有效版本保留。';
      byId('side-index-status').textContent=running?'更新中':'需重试';refreshTool('index');return;
    }
    updateStatus=published?'已就绪':'尚未更新';byId('side-index-status').textContent=updateStatus;renderReferences();refreshVisible();
  };

  function grant() {
    let body;
    if(grantState==='loading') body='<p role="status">正在读取项目与授权…</p>';
    else if(grantState==='empty') body='<div class="empty-detail">还没有可授权的项目。</div>';
    else if(grantState==='load-error') body='<p role="alert">授权清单读取失败。</p><button id="grant-retry">重试</button>';
    else {
      const rows = grantState==='long' ? [...projects,...Array.from({length:20},(_,index)=>({id:'extra-'+index,name:'演示项目 '+(index+1),detail:'合成长清单 · 不关联真实项目'}))] : projects;
      body=`${grantState==='readonly'?'<p role="status">当前无管理权限，可查看授权，无法修改。</p>':''}<div class="grant-list">${rows.map(p=>`<div class="grant-row"><span><b>${escape(p.name)}</b><small>${escape(p.detail)}</small></span><div class="grant-permissions">${[["read","读",draftGrants],["write","写",draftWrites],["delete","删",draftDeletes]].map(([key,label,values])=>`<label><input type="checkbox" aria-label="${escape(p.name)} ${label}" data-grant-project="${p.id}" data-grant-action="${key}" ${values.has(p.id)?"checked":""} ${grantSaving||grantState==="readonly"?"disabled":""}>${label}</label>`).join("")}</div><em>${savedGrants.has(p.id)||savedWrites.has(p.id)||savedDeletes.has(p.id)?'已有独立授权':'未授权'}</em></div>`).join('')}</div><div class="detail-actions"><button id="grant-save" class="primary" ${grantSaving||grantState==='readonly'?'disabled':''}>${grantSaving?'正在保存…':'保存授权'}</button><button id="grant-cancel" ${grantSaving||grantState==='readonly'?'disabled':''}>取消修改</button></div>`;
    }
    return `<div class="detail-wrap"><div class="detail-kicker">管理 / AI 授权</div><h1>AI 授权</h1><p class="detail-lead">按项目分别选择读、写、删权限。默认全部关闭；写入需版本校验，删除进入回收站；AI 不能修改授权。</p><div class="info-card"><h2>项目授权</h2>${body}<p id="grant-feedback" class="grant-feedback ${grantFeedback.includes('失败')?'error':''}" role="status">${escape(grantFeedback)}</p></div></div>`;
  }
  byId('grant-scene').onchange=event=>{grantState=event.target.value;grantFeedback='';refreshTool('grant');};
  function wire(view) {
    if(view==='graph') {
      byId('graph-update').onclick=()=>refreshTool('index');
      byId('graph-depth').onchange=event=>{graphDepth=event.target.value;refreshTool('graph');};
      byId('graph-attachments').onchange=event=>{graphAttachments=event.target.checked;refreshTool('graph');};
      byId('graph-unresolved').onchange=event=>{graphUnresolved=event.target.checked;refreshTool('graph');};
      document.querySelectorAll('[data-graph-mode]').forEach(button=>button.onclick=()=>{graphMode=button.dataset.graphMode;refreshTool('graph');});
      document.querySelectorAll('[data-review-node]').forEach(node=>{const open=()=>openDocument(node.dataset.reviewNode);node.onclick=open;node.onkeydown=event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();open();}};});
    }
    if(view==='index') {byId('unified-start').onclick=start;byId('unified-cancel').onclick=cancel;byId('unified-graph').onclick=()=>refreshTool('graph');}
    if(view==='grant') {
      byId('grant-retry')?.addEventListener('click',()=>{grantState='normal';refreshTool('grant');});
      document.querySelectorAll('[data-grant-project]').forEach(input=>input.onchange=()=>{const values=input.dataset.grantAction==='write'?draftWrites:input.dataset.grantAction==='delete'?draftDeletes:draftGrants;input.checked?values.add(input.dataset.grantProject):values.delete(input.dataset.grantProject);grantFeedback='有未保存的授权修改';byId('grant-feedback').textContent=grantFeedback;});
      byId('grant-cancel')?.addEventListener('click',()=>{draftGrants=new Set(savedGrants);draftWrites=new Set(savedWrites);draftDeletes=new Set(savedDeletes);grantFeedback='已取消修改，原授权保持。';refreshTool('grant');});
      byId('grant-save')?.addEventListener('click',()=>{if(grantSaving||grantState==='readonly')return;grantSaving=true;grantFeedback='';refreshTool('grant');setTimeout(()=>{grantSaving=false;if(grantState==='save-error')grantFeedback='保存失败，选择已保留，请重试。';else{savedGrants=new Set(draftGrants);savedWrites=new Set(draftWrites);savedDeletes=new Set(draftDeletes);grantFeedback='授权已保存（合成演示）';}if(byId('grant-feedback'))refreshTool('grant');},450);});
    }
  }
  window.kbReview={graph,update,grant,wire,start,openDocument,inspect:()=>({revision,published,hasLinks,running,phase,updateStatus,savedGrants:[...savedGrants],draftGrants:[...draftGrants],documentCount:documents.length,relationCount:hasLinks?references.length:0})};
  renderReferences();
})();
