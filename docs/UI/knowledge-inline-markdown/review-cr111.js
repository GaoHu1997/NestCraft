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
  let referenceState = 'normal', grantState = 'normal', refRetry = false;
  const control = document.createElement('span'); control.className = 'review-cr111';
  control.innerHTML = '<label>引用 <select id="reference-scene" aria-label="引用卡片状态"><option value="normal">有引用</option><option value="empty">无引用</option><option value="loading">加载中</option><option value="error">读取失败</option></select></label> <label>授权 <select id="grant-scene" aria-label="授权页面状态"><option value="normal">正常</option><option value="loading">加载中</option><option value="empty">无项目</option><option value="load-error">读取失败</option><option value="save-error">保存失败</option><option value="readonly">无管理权限</option><option value="long">长清单</option></select></label>';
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
      const rows = referenceState === 'empty' || scene() === 'empty' || current !== 'markdown' ? [] : references;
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

  function refreshTool(view) {window.knowledgeDesign.openManage(view);}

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
    if(view==='grant') {
      byId('grant-retry')?.addEventListener('click',()=>{grantState='normal';refreshTool('grant');});
      document.querySelectorAll('[data-grant-project]').forEach(input=>input.onchange=()=>{const values=input.dataset.grantAction==='write'?draftWrites:input.dataset.grantAction==='delete'?draftDeletes:draftGrants;input.checked?values.add(input.dataset.grantProject):values.delete(input.dataset.grantProject);grantFeedback='有未保存的授权修改';byId('grant-feedback').textContent=grantFeedback;});
      byId('grant-cancel')?.addEventListener('click',()=>{draftGrants=new Set(savedGrants);draftWrites=new Set(savedWrites);draftDeletes=new Set(savedDeletes);grantFeedback='已取消修改，原授权保持。';refreshTool('grant');});
      byId('grant-save')?.addEventListener('click',()=>{if(grantSaving||grantState==='readonly')return;grantSaving=true;grantFeedback='';refreshTool('grant');setTimeout(()=>{grantSaving=false;if(grantState==='save-error')grantFeedback='保存失败，选择已保留，请重试。';else{savedGrants=new Set(draftGrants);savedWrites=new Set(draftWrites);savedDeletes=new Set(draftDeletes);grantFeedback='授权已保存（合成演示）';}if(byId('grant-feedback'))refreshTool('grant');},450);});
    }
  }
  window.kbReview = { grant, wire, openDocument };
  renderReferences();
})();
