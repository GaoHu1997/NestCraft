/* UI-CR111-v2. Explicitly synthetic extraction preview; never calls a model. */
(() => {
  const api=window.kbReview, oldGraph=api.graph, oldWire=api.wire;
  let view='entities', state='ready', selected=0, graphRevision=api.inspect().revision;
  const entities=[{id:'app',name:'栖造',type:'产品',x:105,y:100},{id:'kb',name:'知识库',type:'能力',x:295,y:100},{id:'search',name:'全文索引',type:'能力',x:510,y:100},{id:'parser',name:'文档解析',type:'处理过程',x:295,y:280},{id:'graph',name:'实体关系图谱',type:'能力',x:600,y:280}];
  const relations=[
    {source:'app',predicate:'提供',target:'kb',quote:'栖造提供知识库。'},
    {source:'kb',predicate:'包含',target:'search',quote:'知识库包含全文索引。'},
    {source:'parser',predicate:'提供正文给',target:'search',quote:'文档解析为全文索引提供正文。'},
    {source:'graph',predicate:'从中抽取关系',target:'parser',quote:'实体关系图谱从文档解析结果中抽取关系。'}
  ];
  const label=id=>entities.find(e=>e.id===id).name;
  const controls=document.createElement('label');controls.className='review-cr111';controls.innerHTML='实体图谱 <select id="kg-scene" aria-label="实体图谱设计状态"><option value="ready">合成抽取结果</option><option value="reading">正在读取图谱</option><option value="read-error">图谱读取失败</option><option value="unconfigured">抽取模型未配置</option><option value="running">抽取中</option><option value="failed">抽取失败</option><option value="empty">未抽取到实体</option><option value="stale">原文更新待重建</option></select>';document.querySelector('.review').append(controls);
  const refresh=()=>window.knowledgeDesign.openManage('graph');
  document.getElementById('kg-scene').onchange=event=>{state=event.target.value;view='entities';refresh();};
  function graph(){
    const tabs=`<div class="kg-view-tabs" role="tablist" aria-label="图谱内容"><button id="kg-entities" role="tab" aria-selected="${view==='entities'}">实体关系</button><button id="kg-documents" role="tab" aria-selected="${view==='documents'}">文档引用</button></div>`;
    if(view==='documents')return tabs+oldGraph().replaceAll('管理 / 知识图谱','管理 / 文档引用').replaceAll('<h1>知识图谱</h1>','<h1>文档引用图</h1>');
    const header=`<div class="detail-kicker">管理 / 知识图谱</div><h1>知识图谱</h1><p class="detail-lead">从正文识别实体及其关系；不要求文档先写引用链接。</p><div class="update-banner">设计演示 · 以下为合成抽取结果，不是现有模型实测。当前本地 BGE 模型只用于相似检索。</div>`;
    const actions='<div class="detail-actions"><button id="kg-update" class="primary">更新知识库</button><button id="kg-model">选择抽取模型</button></div><div id="kg-model-panel" hidden></div>';
    let body='';
    if(state==='reading')body='<div class="empty-detail" role="status"><h2>正在读取实体关系…</h2></div>';
    else if(state==='read-error')body='<div class="empty-detail" role="alert"><h2>实体关系读取失败</h2><p>暂时无法读取发布的图谱。</p><button id="kg-read-retry">重试</button></div>';
    else if(state==='unconfigured')body='<div class="empty-detail"><h2>尚未配置实体抽取模型</h2><p>已有向量模型可继续检索；生成实体关系需要具备抽取能力的模型。请选择本机模型或已授权的模型服务。</p></div>';
    else if(state==='running')body='<div class="empty-detail" role="status"><h2>正在抽取实体与关系</h2><p>正文索引与文档引用状态单独显示，本阶段尚未完成。</p></div>';
    else if(state==='failed')body='<div class="empty-detail" role="alert"><h2>实体关系抽取失败</h2><p>保留上一版有效图谱与全文索引；可调整模型后重新更新。</p></div>';
    else if(state==='empty')body='<div class="empty-detail"><h2>本轮未抽取到可用实体关系</h2><p>正文已处理，未发现可附原文证据的关系。不是“没有文档引用”。</p></div>';
    else {
      const byId=Object.fromEntries(entities.map(e=>[e.id,e]));
      const relation=relations[selected];
      body=`<p class="update-revision">5 个实体 · 4 条关系 · 原文 v${graphRevision} · 无显式文档引用亦可抽取</p>${state==='stale'?'<p class="update-banner" role="status">原文已更新：当前结果已过期，待重新抽取；过期关系不能当当前事实发送给 AI。</p>':''}<div class="kg-canvas"><svg viewBox="0 0 800 380" role="img" aria-label="从正文抽取的实体关系示意"><defs><marker id="kg-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0 0 7 3 0 6" fill="none" stroke="currentColor"/></marker></defs>${relations.map((r,i)=>{const a=byId[r.source],b=byId[r.target];const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),sx=a.x+dx/len*49,sy=a.y+dy/len*35,tx=b.x-dx/len*52,ty=b.y-dy/len*35;return `<g class="kg-relation ${selected===i?'selected':''}" data-kg-relation="${i}" role="button" tabindex="0" aria-label="查看关系 ${label(r.source)} ${r.predicate} ${label(r.target)}"><line x1="${sx}" y1="${sy}" x2="${tx}" y2="${ty}" marker-end="url(#kg-arrow)"/><text x="${(a.x+b.x)/2}" y="${(a.y+b.y)/2-12}">${r.predicate}</text></g>`;}).join('')}${entities.map(e=>`<g class="kg-entity"><rect x="${e.x-66}" y="${e.y-31}" width="132" height="62" rx="12"/><text x="${e.x}" y="${e.y-2}">${e.name}</text><text class="entity-kind" x="${e.x}" y="${e.y+17}">${e.type}</text></g>`).join('')}</svg></div><div class="kg-relations" aria-label="抽取关系清单">${relations.map((r,i)=>`<button data-kg-relation="${i}" aria-pressed="${selected===i}">${label(r.source)} <span>${r.predicate}</span> ${label(r.target)}</button>`).join('')}</div><section class="info-card kg-evidence"><h2>关系依据</h2><p><b>${label(relation.source)} — ${relation.predicate} → ${label(relation.target)}</b></p><p class="muted small">模型抽取 · 合成夹具 · 待核验 · 原文版本 v${graphRevision}</p><blockquote>${relation.quote}</blockquote><p>技术架构.md › 知识处理</p><button id="kg-source">查看原文位置</button><p class="muted small">保留实体类型、来源片段、文件身份、修订和抽取模型／规则版本；冲突与不确定关系分别展示，不把共现或相似度当事实。</p></section>`;
    }
    return tabs+`<div class="detail-wrap">${header}${actions}${body}</div>`;
  }
  function wire(v){
    if(v!=='graph'){oldWire(v);return;}
    if(view==='documents')oldWire(v);
    document.getElementById('kg-entities').onclick=()=>{view='entities';refresh();};
    document.getElementById('kg-documents').onclick=()=>{view='documents';refresh();};
    if(view!=='entities')return;
    document.getElementById('kg-update').onclick=()=>api.start();
    document.getElementById('kg-read-retry')?.addEventListener('click',()=>{state='ready';document.getElementById('kg-scene').value=state;refresh();});
    document.getElementById('kg-model').onclick=()=>{
      const panel=document.getElementById('kg-model-panel');panel.hidden=!panel.hidden;
      panel.innerHTML='<form class="info-card" id="kg-config-form" style="max-height:480px;overflow:auto"><h2>抽取模型配置</h2><p>选择设置中已启用的文本模型；本机兼容服务也可作为供应商配置。BGE 向量模型不能担任关系抽取器，仅用于相似检索。</p><label style="display:grid;gap:6px;margin:14px 0">抽取模型<select required id="kg-config-model" style="width:100%;min-width:0"><option value="">请选择模型</option><option value="demo">演示供应商 / 结构化文本模型 / openai（合成候选）</option></select></label><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));gap:12px"><label style="display:grid;gap:6px">每轮正文字数上限<input id="kg-config-input" type="number" min="1" max="2000000" value="100000" required></label><label style="display:grid;gap:6px">每轮输出 token 上限<input id="kg-config-output" type="number" min="256" max="262144" value="16000" required></label><label style="display:grid;gap:6px">每轮最多请求数<input id="kg-config-requests" type="number" min="1" max="128" value="16" required></label></div><p style="margin:14px 0;font-size:12px">超出预算整轮停止，保留上一有效版本；不自动重试。实际费用按所选服务价格收取，输出 token 按请求分配；当前配置不会发送正文，点击“更新知识库”才运行。取消勾选并保存可撤回正文发送同意。</p><label style="display:flex;align-items:flex-start;gap:8px"><input id="kg-config-consent" type="checkbox"><span>同意将本知识库参与索引的正文片段发送至所选供应商端点，仅用于实体关系抽取。</span></label><div class="detail-actions"><button class="primary" type="submit">保存抽取配置</button><button id="kg-config-cancel" type="button">取消</button></div><p id="kg-config-result" role="status"></p></form>';
      panel.querySelector('#kg-config-cancel').onclick=()=>{panel.hidden=true;};
      panel.querySelector('#kg-config-form').onsubmit=event=>{event.preventDefault();panel.querySelector('#kg-config-result').textContent='演示配置已保存；未连接供应商、未发送正文。更新知识库后生效。';};
    };
    document.querySelectorAll('[data-kg-relation]').forEach(button=>{const choose=()=>{selected=Number(button.dataset.kgRelation);refresh();};button.onclick=choose;button.onkeydown=event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();choose();}};});
    document.getElementById('kg-source')?.addEventListener('click',()=>{api.openDocument('architecture');const p=document.getElementById('architecture-evidence');p?.classList.add('reference-target');p?.scrollIntoView({block:'center'});});
  }
  api.graph=graph;api.wire=wire;
  window.kgReview={canExtract:()=>!['unconfigured','failed'].includes(state),blockReason:()=>state==='unconfigured'?'实体图谱待配置抽取模型':'实体关系抽取失败',published(revision){graphRevision=revision;},inspect:()=>({view,state,graphRevision,entities:5,relations:4,hasExplicitReferences:false,synthetic:true})};
  document.querySelectorAll('[data-design-version]').forEach(e=>e.dataset.designVersion='UI-CR111-v2');
})();

