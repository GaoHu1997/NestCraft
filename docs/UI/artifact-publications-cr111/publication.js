/* Deterministic synthetic fixture, no IPC, network, production reads or side effects. */
(() => {
  'use strict';
  const version='UI-CR111-FEAT020-PUB-v1.1', $=id=>document.getElementById(id);
  const fixtures={ready:'当前候选可发布',missingProof:'缺少必要证明',sourceChanged:'复制前源已变化',budget:'封存预算超限',publishing:'正在复制并提交',published:'精确修订已发布',failed:'发布明确失败',unknown:'提交结果未知',historical:'源变化，保留历史',cleaned:'原目录清理，封存完整',revoked:'发布已撤销',corrupt:'封存内容损坏',unavailable:'封存资源不可读取',noPermission:'无可信操作权限',empty:'无命名产物',loading:'状态加载中',error:'状态读取失败',legacy:'旧版候选，尚未发布',many:'多修订与长清单'};
  const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const state={fixture:'ready',operation:null,publications:[],events:[],draft:'',modal:null,lastFocus:null,selected:null,file:null,offset:0,previewAccepted:false,revokeAccepted:false};
  const bytes=s=>new TextEncoder().encode(s).byteLength;
  const sha=async s=>'sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
  const content={
    artifact:JSON.stringify({schemaVersion:1,service:'booking',operations:[{id:'createBooking',method:'POST',path:'/bookings',rules:['预约日期必填','重复时段返回冲突','取消保留原记录']},{id:'readBooking',method:'GET',path:'/bookings/{id}'}]},null,2)+'\n'+Array.from({length:72},(_,i)=>`规则说明 ${i+1}：合成领域契约，用于验证完整原件阅读和精确版本消费。`).join('\n'),
    source:Array.from({length:55},(_,i)=>`${String(i+1).padStart(3,'0')}  export function syntheticBookingRule${i+1}(input) { return input.date != null; }`).join('\n'),
    command:Array.from({length:64},(_,i)=>`[synthetic verification ${i+1}] expected preserved identity; outcome passed in fixture only`).join('\n'),
    visual:'合成设计证据清单\n浅/深 × 宽/窄 × 主/异常状态\n'+Array.from({length:60},(_,i)=>`视觉证据条目 ${i+1}：仅仿真归属，无真实软件验收。`).join('\n'),
    review:'合成最终差异审查记录\n关联规则、AC、源、设计与验证身份完整。\n'+Array.from({length:50},(_,i)=>`审查项 ${i+1}：输出声明与封存目录一致；本条为合成夹具。`).join('\n'),
    binary:'Synthetic binary proof fixture'
  };
  let entries=[], identity, previewHash, proofSetHash,publicationHashes={};
  const statusText={current:'当前修订',historical:'历史修订',revoked:'已撤销',corrupt:'封存损坏',unavailable:'封存不可用'};
  const statusClass=s=>s==='current'?'ok':s==='historical'?'warn':'fail';
  const tag=(text,kind='')=>`<span class="pub-tag ${kind}">${escape(text)}</span>`;
  const button=(id,text,kind='',disabled=false)=>`<button type="button" id="${id}" class="pub-button ${kind}" ${disabled?'disabled':''}>${escape(text)}</button>`;
  function total(es=entries){return es.reduce((n,e)=>n+e.bytes,0);}
  function requestedEntries(){return state.fixture==='budget'?[entries[0],...[65,65,65,65,8].map((m,i)=>({fileId:`BUDGET-DEMO-${i+1}`,relativeUri:`proof/required-resource-${i+1}.bin`,role:i===4?'finalReview':'verificationProof',bytes:m*1024*1024,sha256:null,mediaType:'application/octet-stream'}))]:entries;}
  const formatSize=n=>n<1024?`${n} B`:`${(n/1024).toFixed(1)} KiB`;
  function publication(index=1,status='current',currency='current'){
    return {...identity,publicationId:`PUB-DEMO-${String(index).padStart(3,'0')}`,publicationHash:publicationHashes[index],revisionId:identity.revisionId,status,sourceCurrency:currency,archiveIntegrity:status==='corrupt'?'corrupt':status==='unavailable'?'unavailable':'verified',title:'booking.contract',fileCount:1,proofCount:entries.length-1,totalArchiveBytes:total(),publishedAt:`2026-11-29T09:${String(20-index).padStart(2,'0')}:00+08:00`,technicalGrade:'technicalVerifiedPendingAcceptance',historicalReason:currency==='unverifiable'?'原目录已清理，源当前性不可核验':status==='historical'?'生产源或声明已变化':null,revokedAt:status==='revoked'?'2026-11-29T10:15:00+08:00':null};
  }
  function setFixture(fixture){
    if(!fixtures[fixture])throw new Error('Unknown fixture');
    close(false);state.fixture=fixture;state.operation=null;state.events=[];state.publications=[];state.selected=null;
    if(['published','historical','cleaned','revoked','corrupt','unavailable','many'].includes(fixture)){
      const status=fixture==='cleaned'?'historical':['historical','revoked','corrupt','unavailable'].includes(fixture)?fixture:'current';
      state.publications=[publication(1,status,fixture==='cleaned'?'unverifiable':status==='historical'?'changed':'current')];
      if(fixture==='many')state.publications=Array.from({length:14},(_,i)=>publication(i+1,i?'historical':'current',i?'changed':'current'));
      state.events=[{title:'精确快照获准复用',body:'2026-11-29 09:19 · 合成用户决定 · 原生产任务 TASK-DEMO-042，必要证明同包封存。'}];
      if(fixture==='revoked')state.events.unshift({title:'发布已撤销，历史保留',body:'2026-11-29 10:15 · 理由：后续接口规则更新。运行消费者的停止与结果由消费域对账。'});
    }
    if(['publishing','unknown','failed'].includes(fixture))state.operation={requestId:'REQ-PUB-DEMO-001',state:fixture==='publishing'?'preparing':fixture,errorCode:fixture==='failed'?'PUBLICATION_RESOURCE_BUDGET':fixture==='unknown'?'PUBLICATION_OPERATION_UNKNOWN':null};
    $('fixture').value=fixture;render();
  }
  function blockers(){
    const f=state.fixture;
    if(f==='missingProof')return [{code:'PUBLICATION_PROOF_INCOMPLETE',message:'动态视觉证明文件缺失：scroll-continuous.png；不可截断证明后批准。'}];
    if(f==='sourceChanged')return [{code:'PUBLICATION_PREVIEW_CHANGED',message:'源清单与当前预览不一致；旧预览与决定已失效，请重新准备。'}];
    if(f==='budget')return [{code:'PUBLICATION_RESOURCE_BUDGET',message:'必要封存预算元数据约 268 MiB，超过 256 MiB；单证明 65 MiB，超过 64 MiB。预算预检已拒绝，未读取或复制这些资源。'}];
    if(f==='legacy')return [{code:'PUBLICATION_PROOF_INCOMPLETE',message:'旧版候选缺完整发布证明与可信决定，保留旧记录，不能自动补成发布。'}];
    if(f==='noPermission')return [{code:'PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED',message:'当前窗口没有本项目发布决定权限。'}];
    return [];
  }
  function render(){
    const f=state.fixture,blocked=blockers();
    $('fixture').value=f;
    const uncertain=['loading','error','noPermission'].includes(f),notReady=['missingProof','sourceChanged','budget','legacy','empty'].includes(f),historic=['historical','cleaned','revoked','corrupt','unavailable'].includes(f);
    $('task-grade').textContent=uncertain?'状态未核验':notReady?'发布条件未满足':historic?'原技术记录保留':'候选已核验';$('task-grade').className='pub-tag '+(uncertain||notReady||historic?'warn':'ok');
    $('task-summary').textContent=uncertain?'工作包修订 3 · 当前发布条件尚未核验':notReady?'工作包修订 3 · 发布预检存在阻断':'工作包修订 3 · 原技术验证已记录，业务验收另行进行';
    $('verification-summary').textContent=uncertain?'未读取当前证明状态':f==='missingProof'?'必要证明文件缺失，原记录仍保留':f==='legacy'?'旧版证明不满足发布契约':f==='sourceChanged'?'当前源已变化，原验证不得直接沿用':f==='budget'?'必要证明预算预检不通过':'规定验证与最终差异评审已记录';
    $('artifact-summary').textContent=f==='empty'?'没有声明的命名产物':uncertain?'当前候选待查询':'命名产物 booking.contract · 修订 3';
    $('candidate-state').className='pub-tag '+(['unknown','missingProof','sourceChanged','budget','legacy'].includes(f)?'warn':f==='failed'?'fail':f==='publishing'?'run':f==='ready'?'ok':'');
    $('candidate-state').textContent=fixtures[f];
    let notice='',candidate='',actions='';
    if(f==='loading')notice='<div class="pub-notice">正在读取当前候选与发布目录…</div>';
    else if(f==='error'){notice='<div class="pub-notice fail">状态读取失败。未发生发布操作，可重试只读查询。</div>';actions=button('retry-status','重新读取');}
    else if(f==='empty')notice='<div class="pub-notice">当前任务没有已声明的命名产物。原任务记录保留。</div>';
    else if(f==='noPermission')notice='<div class="pub-notice warn">当前窗口无发布决定或封存原件读取权限。AI不能自行授予权限。</div>';
    else {
      const desc=f==='unknown'?'提交结果未知，先查询原请求。不要重复发布或重跑生产者。':f==='failed'?'发布明确失败，未产生可见发布记录。原请求结果已保存。':f==='publishing'?'正在复制文件及必要证明，提交前复检当前源和决定。':f==='historical'?'生产源或声明已变化。保留精确封存与原验证时刻，新消费计划需明确确认历史版本。':f==='cleaned'?'原工作目录已清理。当前源不可核验，完整封存仍可审阅；消费需明确历史确认。':f==='revoked'?'已撤销：新读取与新启动已阻断，历史与已消费来源仍保留。':f==='corrupt'?'封存文件hash不符。原件与新消费均阻断，不自动改用其他修订。':f==='unavailable'?'必要封存证明不可读取。源历史确认不能覆盖封存不可用。':blocked.length?blocked.map(b=>b.message).join(' '):'批准精确快照以供后续任务复用。业务验收和外部部署仍分别记录。';
      notice=`<div class="pub-notice ${['failed','corrupt','unavailable','revoked'].includes(f)?'fail':['unknown','cleaned','historical',...Object.keys(fixtures).filter(k=>blockersFor(k))].includes(f)?'warn':''}">${escape(desc)}</div>`;
      candidate=`<div class="pub-candidate"><strong>booking.contract</strong><p class="pub-muted">修订 3 · 1 个产物 · ${requestedEntries().length-1} 个必要证明 · ${f==='budget'?(total(requestedEntries())/1024/1024).toFixed(1)+' MiB（合成预算元数据）':formatSize(total())}</p><p class="pub-small">生产来源 STORY-DEMO-042 · FEAT-DEMO-020 · BATCH-DEMO-03</p><p class="pub-hash">${escape(identity.revisionId)}</p>${state.operation?`<p class="pub-small">原请求 ${state.operation.requestId} · ${state.operation.state}</p>`:''}</div>`;
      if(f==='unknown')actions=button('reconcile','查询原请求','primary');
      else if(f==='publishing')actions=button('processing','发布处理中','',true);
      else if(f==='failed')actions=button('read-failure','查看原请求结果');
      else if(['ready','missingProof','sourceChanged','budget','legacy','many'].includes(f))actions=button('preview','查看发布预览','primary');
      else if(f==='published')actions=button('preview','查看当前候选预览');
    }
    $('notice').innerHTML=notice;$('candidate').innerHTML=candidate;$('candidate-actions').innerHTML=actions;
    $('count').textContent=`${state.publications.length} 个修订`;
    $('publication-list').innerHTML=state.publications.length?state.publications.map(p=>`<article class="pub-row"><div><h3>${escape(p.title)} · 修订 3</h3><p class="pub-small">${escape(p.producerStoryId)} · ${escape(p.producerFeatureId)} · ${escape(p.producerBatchId)}</p></div><button type="button" data-detail="${p.publicationId}" class="pub-button">查看修订</button><div class="pub-row-info">${tag(statusText[p.status],statusClass(p.status))}${tag(p.archiveIntegrity==='verified'?'封存可核验':'封存无法使用',p.archiveIntegrity==='verified'?'':'fail')}<span class="pub-small">${p.publicationId} · ${p.fileCount} 文件 / ${p.proofCount} 证明 · ${p.publishedAt}</span></div>${p.historicalReason?`<p class="pub-small">${escape(p.historicalReason)}</p>`:''}</article>`).join(''):'<div class="pub-empty">尚无可枚举的发布记录。候选、加载和失败不计为已发布。</div>';
    $('events').innerHTML=state.events.length?state.events.map(e=>`<li><strong>${escape(e.title)}</strong><span class="pub-small">${escape(e.body)}</span></li>`).join(''):'<li><span class="pub-small">尚无发布或撤销事件。</span></li>';
    $('preview')?.addEventListener('click',openPreview);
    $('retry-status')?.addEventListener('click',()=>{setFixture('ready');announce('仿真只读查询恢复，未提交发布');});
    $('reconcile')?.addEventListener('click',()=>{state.operation.state='committed';state.publications=[publication()];state.events.unshift({title:'按原请求查回已提交记录',body:'REQ-PUB-DEMO-001 保持原请求；不重复复制，不重跑任务。'});state.fixture='published';render();announce('已查回原请求的发布记录');});
    $('read-failure')?.addEventListener('click',()=>open('operation','原请求结果',`<div class="pub-notice fail">确定失败，未形成发布记录。</div><dl class="pub-kv"><dt>原请求</dt><dd>${state.operation.requestId}</dd><dt>错误码</dt><dd>${state.operation.errorCode}</dd></dl>`,button('close-dialog','关闭')));
    document.querySelectorAll('[data-detail]').forEach(b=>b.addEventListener('click',()=>openDetail(state.publications.find(p=>p.publicationId===b.dataset.detail))));
  }
  function blockersFor(f){return ['missingProof','sourceChanged','budget','legacy'].includes(f);}
  function announce(s){$('announcement').textContent=s;}
  function open(kind,title,body,foot){
    const wasOpen=$('dialog').open;if(!wasOpen)state.lastFocus=document.activeElement;
    state.modal=kind;$('dialog').classList.toggle('pub-dialog-original',kind==='file');$('dialog-shell').innerHTML=`<header class="pub-dialog-head"><div><h2 id="dialog-title">${escape(title)}</h2>${kind==='file'?'':'<p class="pub-small">合成设计演示 · 不执行真实业务</p>'}</div>${button('x-close','×','pub-close')}</header><div class="pub-dialog-body" id="dialog-body" tabindex="-1">${body}</div><footer class="pub-dialog-foot">${foot}</footer>`;
    $('x-close').addEventListener('click',()=>close());$('close-dialog')?.addEventListener('click',()=>close());
    if(!wasOpen)$('dialog').showModal();$('x-close').focus();
  }
  function close(restore=true){if(!$('dialog').open)return;if(state.modal==='revoke')state.draft=$('revoke-reason')?.value??state.draft;$('dialog').close();state.modal=null;if(restore&&state.lastFocus?.isConnected)state.lastFocus.focus();}
  function fullIdentity(p){return `<details class="pub-full-id"><summary>展开完整生产与验证身份</summary><dl class="pub-kv">${Object.entries(p).filter(([k,v])=>typeof v==='string'&&['publicationId','publicationHash','projectId','producerFeatureId','producerBatchId','producerStoryId','producerTaskId','artifactKey','revisionId','attemptId','packageHash','planHash','sourceManifestHash','declarationHash','deliveryBindingHash','archiveManifestHash','proofSetHash','finalReviewHash','sourceSnapshotHash','publishedAt'].includes(k)).map(([k,v])=>`<dt>${escape(k)}</dt><dd class="pub-hash">${escape(v)}</dd>`).join('')}<dt>taskFence</dt><dd>7</dd><dt>packageRevision</dt><dd>3</dd><dt>AC / 设计 / 环境</dt><dd class="pub-hash">${escape(identity.verifiedRevision.context.acHash)}<br>${escape(identity.verifiedRevision.context.designHash)}<br>synthetic-local-fixture-v1</dd></dl></details>`;}
  function fileList(canRead=true){return `<div class="pub-files" tabindex="0" aria-label="封存文件及必要证明">${requestedEntries().map(e=>`<div class="pub-file"><strong>${escape(e.relativeUri)}</strong><button class="pub-button" type="button" data-file="${e.fileId}" ${canRead&&e.sha256?'':'disabled'}>打开原件</button><p class="pub-small">${escape(e.role)} · ${formatSize(e.bytes)} · ${escape(e.sha256??'合成预算元数据，预检拒绝，未读取字节')}</p></div>`).join('')}</div>`;}
  function wireFiles(back){document.querySelectorAll('[data-file]').forEach(b=>b.addEventListener('click',()=>openFile(entries.find(e=>e.fileId===b.dataset.file),back)));}
  function openPreview(){
    state.previewAccepted=false;const bs=blockers(),isBlocked=bs.length>0;
    open('preview','批准精确产物快照',`<div class="pub-notice ${isBlocked?'warn':''}">${isBlocked?'存在阻断，不能批准当前预览。':'将当前精确修订与必要证明封存为可复用版本。此操作不替代业务验收。'}</div>${bs.length?`<ul class="pub-blockers">${bs.map(b=>`<li>${escape(b.code)}：${escape(b.message)}</li>`).join('')}</ul>`:''}<dl class="pub-kv"><dt>产物 / 修订</dt><dd>booking.contract · 修订 3</dd><dt>技术等级</dt><dd>技术验证通过，待业务验收</dd><dt>预览绑定</dt><dd class="pub-hash">${isBlocked?'预检阻断，未签发有效可批准预览':previewHash}</dd><dt>封存预算</dt><dd>${state.fixture==='budget'?(total(requestedEntries())/1024/1024).toFixed(1)+' MiB（合成预算元数据）':formatSize(total())} / 256 MiB · ${requestedEntries().length} / 2048 项 · 单文件 ≤64 MiB</dd><dt>生产与授权</dt><dd>TASK-DEMO-042 · attempt-1 · fence 7 · 本次可信预览</dd></dl>${fullIdentity(identity)}<h3 class="pub-subtitle">完整文件与必要证明</h3>${fileList()}<ul class="pub-checklist"><li>当前完整源、AC、设计、验证与最终评审复检。</li><li>包括源快照、完整验证日志、视觉证明及最终差异评审。</li><li>后续查询从受管封存读取，不依赖原临时工作树。</li><li>AI不能替用户批准发布或消费历史版本。</li></ul><label class="pub-check"><input id="preview-accept" type="checkbox" ${isBlocked?'disabled':''}><span>我批准当前预览绑定的精确快照供本项目复用；业务验收仍另行记录。</span></label>`,button('cancel-preview','取消')+button('approve-preview','批准并封存','primary',true));
    $('cancel-preview').addEventListener('click',()=>close());$('preview-accept').addEventListener('change',e=>{state.previewAccepted=e.target.checked;$('approve-preview').disabled=!e.target.checked||isBlocked;});
    $('approve-preview').addEventListener('click',()=>{if(!state.previewAccepted||isBlocked)return;close(false);state.fixture='publishing';state.operation={requestId:'REQ-PUB-DEMO-002',state:'preparing'};render();setTimeout(()=>{if(state.fixture!=='publishing')return;state.fixture='published';state.operation.state='committed';state.publications=[publication()];state.events.unshift({title:'合成快照批准与封存完成',body:'REQ-PUB-DEMO-002 · 保存 1 产物和全部必要证明；本行为为仿真。'});render();announce('仿真发布完成');},500);});
    wireFiles(openPreview);
  }
  function openDetail(p){
    state.selected=p;const readable=['current','historical'].includes(p.status);
    open('detail',`${p.title} · ${p.publicationId}`,`<div class="pub-sealed-state">${tag(statusText[p.status],statusClass(p.status))}${tag(p.archiveIntegrity==='verified'?'封存可核验':'封存无法使用',p.archiveIntegrity==='verified'?'':'fail')}${tag('技术验证通过，待业务验收')}</div><div class="pub-notice ${p.status==='current'?'':['historical'].includes(p.status)?'warn':'fail'}">${escape(p.historicalReason??(p.status==='revoked'?'已撤销。新读取与新消费阻断，来源历史仍保留。':p.status==='corrupt'?'完整性核验失败，禁止继续读取或消费。':p.status==='unavailable'?'必要封存资源不可读取，禁止继续消费。':'源当前可复核一致，封存文件与证明完整。'))}</div><dl class="pub-kv"><dt>发布时间</dt><dd>${p.publishedAt}</dd><dt>原验证时刻</dt><dd>2026-11-29 09:10（合成）</dd><dt>源时效</dt><dd>${p.sourceCurrency==='unverifiable'?'原目录清理，当前性不可核验':p.sourceCurrency==='changed'?'原生产源已变化':'当前可复核一致'}</dd><dt>消费影响</dt><dd>已冻结 2 个合成消费者；选择和运行对账由消费任务负责。</dd></dl>${fullIdentity(p)}<h3 class="pub-subtitle">原件与必要证明</h3>${fileList(readable)}${!readable?'<p class="pub-small">原件打开已禁用：该封存状态不允许新的读取。</p>':''}<p class="pub-muted">后续任务需选择明确修订。历史确认只影响新消费计划，不会重跑原生产者或更换已冻结输入。</p>`,button('close-dialog','关闭')+(['current','historical'].includes(p.status)?button('revoke-open','撤销发布','danger'):''));
    $('revoke-open')?.addEventListener('click',()=>openRevoke(p));wireFiles(()=>openDetail(p));
  }
  function openRevoke(p){
    state.revokeAccepted=false;
    open('revoke','撤销该发布修订',`<div class="pub-notice warn">撤销为单向事件，不删除历史。新读取与新启动将阻断；运行中消费者按原任务停止并对账，不直接计为全部已停止。</div><dl class="pub-kv"><dt>精确发布</dt><dd>${p.publicationId} · booking.contract</dd><dt>发布hash</dt><dd class="pub-hash">${p.publicationHash}</dd><dt>冻结消费影响</dt><dd>2 个合成消费者：TASK-DEMO-124-A（准备中）、TASK-DEMO-124-B（运行中）。历史来源仍保留。</dd></dl><label class="pub-field" for="revoke-reason"><span>撤销理由（必填，最多 2000 字）</span><textarea id="revoke-reason" maxlength="2000" placeholder="说明这份修订为何不再允许新的复用">${escape(state.draft)}</textarea></label><p id="reason-error" class="pub-field-error" role="status"></p><label class="pub-check"><input id="revoke-accept" type="checkbox"><span>我确认撤销精确发布及其后续复用权限，保留历史与已消费来源。</span></label><p class="pub-small">取消关闭保留未提交理由；不能使用原批准直接替换为新修订。</p>`,button('cancel-revoke','取消')+button('confirm-revoke','确认撤销','danger',true));
    const update=()=>{state.draft=$('revoke-reason').value;state.revokeAccepted=$('revoke-accept').checked;$('confirm-revoke').disabled=!state.draft.trim()||!state.revokeAccepted;};
    $('revoke-reason').addEventListener('input',update);$('revoke-accept').addEventListener('change',update);$('cancel-revoke').addEventListener('click',()=>close());
    $('confirm-revoke').addEventListener('click',()=>{if(!state.draft.trim()||!state.revokeAccepted)return;p.status='revoked';p.revokedAt='2026-11-29T10:15:00+08:00';state.events.unshift({title:'合成发布撤销已记录',body:`${p.publicationId} · ${state.draft.trim()} · 运行消费者待原任务对账。`});close(false);state.fixture='revoked';render();announce('仿真撤销已记录，历史保留');});
  }
  function openFile(e,back,offset=0){
    state.file=e.fileId;state.offset=offset;const original=content[e.contentKey],isBinary=e.contentKey==='binary',raw=new TextEncoder().encode(original);
    let end=Math.min(offset+4096,raw.length);while(end<raw.length&&(raw[end]&0xc0)===0x80)end--;
    const chunk=isBinary?btoa(original):new TextDecoder('utf-8',{fatal:true}).decode(raw.slice(offset,end)),next=isBinary||end>=raw.length?null:end;
    const pageStatus=next===null?'原件内容已全部读取。':'当前仅展示本页，继续读取下一段。';
    open('file',`原件 · ${e.relativeUri}`,`<dl class="pub-kv pub-original-meta"><dt>fileId / 版本</dt><dd>${e.fileId} · ${identity.revisionId}</dd><dt>整文件核验</dt><dd class="pub-hash">${e.sha256} · ${formatSize(e.bytes)}</dd><dt>读取编码</dt><dd>${isBinary?'base64':'UTF-8'} · 当前字节偏移 ${offset}</dd></dl><pre id="file-content" tabindex="0" aria-label="完整原件分段内容">${escape(chunk)}</pre><div class="pub-navigation"><span>${pageStatus}</span>${button('next-chunk','下一段','',next===null)}</div>`,button('back-file','返回清单')+button('close-dialog','关闭'));
    $('back-file').addEventListener('click',back);$('next-chunk').addEventListener('click',()=>{if(next!==null)openFile(e,back,next);});
  }
  async function init(){
    entries=await Promise.all([['artifact','outputs/booking-contract.json','artifact','application/json'],['source','proof/source-snapshot.txt','sourceProof','text/plain'],['command','proof/verification.log','verificationProof','text/plain'],['visual','proof/visual-index.txt','verificationProof','text/plain'],['review','proof/final-review.txt','finalReview','text/plain'],['binary','proof/fixture.bin','verificationProof','application/octet-stream']].map(async([key,uri,role,mediaType],i)=>({fileId:`FILE-DEMO-${i+1}`,relativeUri:uri,role,mediaType,sha256:await sha(content[key]),bytes:bytes(content[key]),contentKey:key})));
    const h=await sha('synthetic-booking-delivery-context-v1');proofSetHash=await sha(JSON.stringify(entries.map(({contentKey,...e})=>e)));
    const context={projectId:'PROJECT-DEMO-BOOKING',taskId:'TASK-DEMO-042',attemptId:'ATTEMPT-DEMO-1',taskFence:7,packageId:'PACKAGE-DEMO-03',packageRevision:3,planHash:h,requirementHash:h,sourceManifestHash:h,acHash:h,designHash:h,consumedBaseline:'synthetic-baseline-3',environmentFingerprint:'synthetic-local-fixture-v1'};
    identity={projectId:context.projectId,producerFeatureId:'FEAT-DEMO-020',producerBatchId:'BATCH-DEMO-03',producerStoryId:'STORY-DEMO-042',producerTaskId:context.taskId,artifactKey:'booking.contract',revisionId:await sha('revision:'+entries[0].sha256),attemptId:context.attemptId,fencingToken:7,packageHash:h,planHash:h,sourceManifestHash:h,declarationHash:h,deliveryBindingHash:h,archiveManifestHash:proofSetHash,proofSetHash,finalReviewHash:entries[4].sha256,sourceSnapshotHash:entries[1].sha256,verifiedRevision:{revisionId:await sha('revision:'+entries[0].sha256),producerStoryId:'STORY-DEMO-042',artifactKey:'booking.contract',declarationHash:h,file:{relativeUri:entries[0].relativeUri,sha256:entries[0].sha256,bytes:entries[0].bytes},context,deliveryBindingHash:h}};
    previewHash=await sha(JSON.stringify({domain:'synthetic-publication-preview/v1',identity,entries:entries.map(({contentKey,...e})=>e)}));
    for(let i=1;i<=14;i++)publicationHashes[i]=await sha(JSON.stringify({domain:'synthetic-publication/v1',identity,archiveManifestHash:proofSetHash,publicationId:`PUB-DEMO-${String(i).padStart(3,'0')}`,publishedAt:`2026-11-29T09:${String(20-i).padStart(2,'0')}:00+08:00`}));
    $('fixture').innerHTML=Object.entries(fixtures).map(([value,text])=>`<option value="${value}">${text}</option>`).join('');$('fixture').addEventListener('change',e=>setFixture(e.target.value));
    const theme=new URLSearchParams(location.search).get('theme');if(theme==='dark')document.documentElement.dataset.theme='dark';
    $('theme').addEventListener('click',()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';$('theme').textContent=document.documentElement.dataset.theme==='dark'?'切换浅色':'切换深色';});$('theme').textContent=document.documentElement.dataset.theme==='dark'?'切换浅色':'切换深色';
    $('dialog').addEventListener('cancel',e=>{e.preventDefault();close();});
    window.publicationDesign={version,setFixture,getState:()=>({fixture:state.fixture,operation:state.operation,publicationCount:state.publications.length,draft:state.draft,modal:state.modal,fileId:state.file,offset:state.offset,entries:entries.map(({contentKey,...e})=>e),previewHash,identity,selected:state.selected?.publicationId??null}),openPreview,openDetail:id=>openDetail(state.publications.find(p=>p.publicationId===id)),openRevoke:()=>openRevoke(state.selected??state.publications[0])};
    setFixture(new URLSearchParams(location.search).get('fixture')??'ready');
  }
  init().catch(error=>{$('notice').innerHTML=`<div class="pub-notice fail">设计夹具初始化失败：${escape(error.message)}</div>`;console.error(error);});
})();
