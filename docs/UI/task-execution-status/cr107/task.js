(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const mode = $('fixture');
  const dialog = $('dialog');
  const statuses = {queued:['排队',''], preparing:['准备中','run'], running:['运行中','run'], stopping:['停止中','wait'], stopped:['已确认停止',''], unknown:['结果未知','fail'], verifying:['待验证','verify'], blocked:['阻塞','wait'], complete:['已完成','ok'], waiting:['等待依赖','wait']};
  const stories = [
    ['STORY-040','等待依赖','本批不改变调度和资源策略。'], ['STORY-041','本次执行','隔离执行、进程监督与结果事实。'],
    ['STORY-046','不纳入','当前批次未选择此工作流。'], ['STORY-058','本次执行','冻结计划与运行能力复检。'],
    ['STORY-059','本次执行','计划授权、版本追溯与安全停止。'], ['STORY-068','本次执行','单特性工作包和缺漏门禁。'],
  ];
  const makeObligations = (story, texts) => texts.map((label,i) => ({id:`AC-${story}-${String(i+1).padStart(2,'0')}`,story,label,kind:'验收',method:i%2 ? '负向回归' : '本机隔离夹具'}));
  const obligationRows = [
    ...makeObligations('STORY-040',['依赖与资源冲突时等待']),
    ...makeObligations('STORY-041',['核对受管 CLI 的版本和配置','使用固定 Git 基线和独立工作树','缺隔离能力时阻断启动','同任务仅允许一个活动执行者','确认整棵进程树退出后再释放资源','保留失败事实','恢复前核对任务和进程身份','未知用量保持未知']),
    ...makeObligations('STORY-058',['禁止未授权组合进入执行']),
    ...makeObligations('STORY-059',['保存计划来源','复检当前授权','更换组合需要新计划','不能覆盖活动计划','单独记录交接与权限','退出后移交验证']),
    ...makeObligations('STORY-068',['核对 Feature 与包版本','核对范围','防止跨 Feature 写入','核对全部 Story 处置','不绕过证据汇总','未知副作用需核对']),
    {id:'SC-FIXTURE-01',story:'STORY-041',label:'用户在任务页请求停止',kind:'场景',method:'浏览器交互回归'},
    {id:'UI-SCROLL-001',story:'STORY-068',label:'仅在实际滚动时显示滚动条',kind:'设计',method:'浅深、宽窄动态对照'},
    {id:'LIM-FIXTURE-01',story:'STORY-046',label:'本批不改变阶段编排',kind:'边界'},
  ];
  const vendors = [{id:'relay',label:'本地登记供应商 A',models:[['model-a','工程模型 A'],['model-b','工程模型 B']]},{id:'edge',label:'本地登记供应商 B',models:[['model-c','工程模型 C']]}];
  const runtime = {phase:'queued', revision:3, confirmed:false, plan:null, authorization:null, pending:'', event:[], attempt:0};
  const secondary = ['工作包范围核对','冻结源复检','旧工作区对账','文档边界复查','运行能力检查','权限审查','进程约束复查','执行日志归集','检查点核对','候选产物封存','证据传递','验证方法补全','旧尝试证据归集','验证环境清单','权限来源复检','历史交付追溯','验收资料校对'];
  let name='ready', selected=1, view='tree', reviewRevision=3, previous=null, dialogKind='', formDraft={provider:'',model:'',effort:'',approved:false};
  let epoch=0;
  const escape = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const badge = (text,type='') => `<span class="badge ${type}">${text}</span>`;
  const statusBadge = phase => badge(...statuses[phase]);
  const control = (id,text,kind='',disabled=false) => `<button class="control ${kind}" id="${id}" type="button"${disabled?' disabled':''}>${text}</button>`;
  const note = (text,type='info') => `<p class="notice ${type}">${text}</p>`;
  const fact = (key,value,extra='') => `<div class="fact"><span class="small muted">${key}</span><b ${extra}>${value}</b></div>`;
  const announce = text => { $('announcement').textContent=text; };
  const selectDetail = focus => { setView('detail'); if(focus) $('task-detail').focus({preventScroll:true}); };
  function setView(next) {
    view=next;$('task-body').dataset.view=next;
    document.querySelectorAll('[data-view]').forEach(el=>{if(el.matches('button')) el.setAttribute('aria-pressed',String(el.dataset.view===next));});
  }
  function setPage(next) {
    $('requirements').hidden=next!=='requirements';$('tasks').hidden=next!=='tasks';
    document.querySelectorAll('.project-tabs [data-page]').forEach(el=>{if(el.dataset.page===next) el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
    $(next==='requirements'?'requirements':'task-list').focus({preventScroll:true});
  }
  function setTheme(next) {
    document.documentElement.dataset.theme=next;$('theme').textContent=next==='dark'?'切换浅色':'切换深色';
  }
  function useFixture(next) {
    epoch++; name=next; selected=1; formDraft={provider:'',model:'',effort:'',approved:false};
    Object.assign(runtime,{phase:'queued',revision:3,confirmed:false,plan:null,authorization:null,pending:'',event:[['09:12','任务加入派发批次。'],['09:11','已更新当前工作包修订。'],['09:10','需求源快照登记。'],['09:09','记录任务与 Story 的归属。'],['09:08','派发范围已固定。'],['09:07','批次已登记。'],['09:06','读取项目任务账本。'],['09:05','项目进入派发预检。']],attempt:0});
    if (['catalog','revoked','expired','unknown','exit'].includes(name)) runtime.confirmed=true;
    if (['revoked','expired','unknown','exit'].includes(name)) runtime.plan={id:'PLAN-DEMO-02',hash:'demo-91a6c3e9f7b082d4',provider:'供应商 A',model:'工程模型 A',effort:'中'};
    if (name==='revoked'||name==='expired') runtime.authorization=name;
    if (name==='unknown'||name==='exit') {runtime.authorization='valid'; runtime.attempt=1;runtime.phase=name==='unknown'?'unknown':'verifying';}
    if (name==='stale') reviewRevision=2; else reviewRevision=3;
    render();setView('tree');
  }
  function addEvent(message) {
    const n=12+runtime.event.length;
    runtime.event.unshift([`09:${String(n).padStart(2,'0')}`,message]);
  }
  function rows() {
    const row=(n,title,phase,story)=>`<button type="button" class="task-row" data-task="${n}"${selected===n?' aria-current="true"':''}><code class="muted">${String(n).padStart(3,'0')}</code><strong>${title}</strong>${statusBadge(phase)}<span class="sr-only">${story}</span></button>`;
    return Array.from({length:3},(_,group)=>`<div class="batch"><div class="batch-head"><b>BATCH-DEMO-0${group+1}</b><span class="small muted">${group===0?7:group===1?6:5} 任务</span></div>${group===0?row(1,'隔离执行与故障恢复',runtime.phase,'STORY-041'):''}${secondary.slice(group*6,group*6+6).map((text,i)=>row(group*6+i+2,text,group===2?'complete':'waiting','相关任务')).join('')}</div>`).join('');
  }
  function render() {
    const unavailable=['empty','error','loading'].includes(name);
    const wait=['queued','blocked'].includes(runtime.phase)?1:0;
    $('stats').innerHTML=[['派发批次',unavailable?'—':3],['任务',unavailable?'—':18],['运行中',unavailable?'—':Number(['preparing','running','stopping','verifying'].includes(runtime.phase))],['等待',unavailable?'—':12+wait],['已完成',unavailable?'—':5]].map(([text,n])=>`<div><span class="small muted">${text}</span><b>${n}</b></div>`).join('');
    $('task-list').innerHTML=`<div class="list-head"><h2>派发树</h2><span class="small muted">预约服务平台</span></div>${name==='loading'?'<div class="empty" role="status">正在读取任务…</div>':name==='empty'?`<div class="empty"><strong>该项目还没有任务</strong><p class="muted">从需求页选择就绪的 Story 派发后，回到这里核对执行计划。</p>${control('requirements-button','查看需求','primary')}</div>`:name==='error'?`<div class="empty"><strong>无法读取任务</strong><p class="muted">任务账本暂时不可用。已记录的任务和执行状态不会因刷新改变。</p>${control('reload','重试')}</div>`:`<div class="batch-list">${rows()}</div>`}`;
    if(unavailable) $('task-detail').innerHTML='<div class="empty"><strong>未选择任务</strong><p class="muted">从派发树选择任务后查看详情。</p></div>';
    else if(selected!==1) $('task-detail').innerHTML=`<div class="detail-head"><div><h1>${secondary[selected-2]}</h1><p class="small muted">task-demo-${String(selected).padStart(3,'0')}</p></div>${statusBadge(selected>=14?'complete':'waiting')}</div>${note('该任务用于演示列表和只读状态。执行操作请选择「隔离执行与故障恢复」。')}`;
    else renderDetail();
  }
  function renderDetail() {
    const r=runtime;const p=r.plan;
    const titles={preparing:'等待宿主完成实际启动。尚未报告进程已运行。',running:'受管进程正在运行。停止后仍需等待宿主确认整棵进程树退出。',stopping:'停止请求已接收。仍在等待整棵进程树退出，执行资料保持只读。',stopped:'宿主已确认整棵进程树退出。历史计划和尝试保留；此处不自动恢复。',unknown:'暂时不能确认旧进程树是否退出或是否已产生写入。保留活动锁；核对前不允许重新启动。',verifying:'进程已退出，产物已封存。仍需运行验证和提交验收，任务尚未完成。'};
    const busy=!!r.pending;
    const queued=r.phase==='queued';
    const authText={valid:'有效',revoked:'已撤回',expired:'已过期'}[r.authorization] ?? '尚未授权';
    $('task-detail').innerHTML=`<header class="detail-head"><div><h1>隔离执行与故障恢复</h1><p class="small muted">task-demo-001 · FEAT-019 / STORY-041</p></div>${statusBadge(r.phase)}</header>
      ${titles[r.phase]?note(titles[r.phase],r.phase==='unknown'?'fail':r.phase==='stopping'?'warn':'info'):''}
      <div class="facts">${fact('任务修订','3')}${fact('Fence',r.attempt||'—')}${fact('尝试',r.attempt?'尝试 1':'尚未启动')}${fact('活动键',['preparing','running','stopping','unknown','verifying'].includes(r.phase)?'持有':'释放')}</div>
      <section class="panel"><div class="section-head"><h2>执行工作包</h2>${badge(r.confirmed?'已确认':name==='blocked'?'存在阻断':'待确认',r.confirmed?'ok':'wait')}</div><p class="small muted">FEAT-019 · ${name==='stale'&&!r.confirmed?'历史 r2，当前 r3':'修订 r3'} · 6 个 Story</p><div class="actions">${control('review',r.confirmed?'查看工作包':'预览工作包',queued&&!r.confirmed?'primary':'',busy)}</div></section>
      <section class="panel"><div class="section-head"><h2>执行计划</h2>${badge(p?'已冻结':'待冻结',p?'ok':'')}</div>${p?`<div class="facts">${fact('计划指纹',p.hash)}${fact('CLI / 档位',`受管 CLI 0.166.0 / ${p.effort}`)}${fact('供应商 / 模型',`${p.provider} / ${p.model}`)}${fact('任务授权',authText,`id="auth-fact"`)}</div>`:'<p class="small muted">确认当前工作包后，从已登记组合选择供应商和模型。</p>'}
      ${queued&&r.confirmed?`<div class="actions">${!p||r.authorization==='revoked'||r.authorization==='expired'?control('choose',p?'核对组合并冻结新计划':'选择组合','',busy):''}${p&&r.authorization!=='valid'?control('authorize',r.authorization?'重新审阅并授权':'审阅并授权','primary',busy||r.authorization==='revoked'||r.authorization==='expired'):''}${p&&r.authorization==='valid'?control('start','启动执行','primary',busy):''}</div>`:''}</section>
      ${r.phase==='running'||r.phase==='preparing'?`<div class="actions">${control('stop','停止执行','danger',busy)}</div>`:''}
      ${r.phase==='unknown'?`<div class="actions">${control('inspect','查看对账信息')}${control('restart','重新启动','',true)}</div>`:''}
      ${r.phase==='verifying'?`<section class="panel"><div class="section-head"><h2>已封存产物</h2>${badge('验证未执行','verify')}</div><p class="small muted">尝试 1 · 补丁与运行日志 · 当前计划 ${p?.id ?? '—'}</p></section>`:''}
      <section><div class="section-head"><h2>事件时间线</h2></div><ol class="timeline">${r.event.map(([t,label])=>`<li><code class="muted">${t}</code><span>${label}</span></li>`).join('')}</ol></section>
      ${note('操作先由本机执行宿主复核。计划、授权、启动和业务验收分别记录。')}`;
  }
  const dialogText = {
    review:['预览执行工作包','task-demo-001 · FEAT-019'], choose:['冻结执行计划','选择已登记的供应商、模型和档位。'],
    authorize:['授权本任务使用冻结计划','请核对任务范围、固定版本和受管权限。'], stop:['停止本次执行','对当前尝试发出停止请求。'],
    inspect:['结果对账','查看宿主最近可确认的执行事实。'],
  };
  function open(kind,trigger) {
    previous=trigger; dialogKind=kind;renderDialog();dialog.showModal();$('dialog-title').focus({preventScroll:true});
  }
  function fillReview() {
    const old=reviewRevision<runtime.revision;
    const blocked=name==='blocked';
    const count=obligationRows.filter(x=>!['STORY-040','STORY-046'].includes(x.story)).length;
    const obligationHtml=obligationRows.map((item,i)=>{
      const excluded=['STORY-040','STORY-046'].includes(item.story);const issue=blocked&&i>=1&&i<=3;
      return `<div class="obligation"><strong>${item.id} · ${item.label}</strong>${badge(excluded?'不适用':issue?'阻断':'已登记',issue?'fail':excluded?'':'ok')}<span class="small muted obligation-meta">${item.kind} · docs/Plan/Story/${item.story}.md#L${21+i} · ${excluded?'见该 Story 的处置原因':issue?['','源缺失','缺验证方法','执行授权不可用'][i]:item.method}</span></div>`;
    }).join('');
    return `<div class="review-tabs"><span class="muted">工作包版本</span>${name==='stale'?`<button class="control" id="revision-old" aria-pressed="${old}">历史 r2</button>`:''}<button class="control" id="revision-current" aria-pressed="${!old}">当前 r3</button></div>
      <div class="facts">${fact('范围','FEAT-019 · 1 个特性')}${fact('工作包',`WP-DEMO-019 / r${reviewRevision}`)}${fact('冻结源版本',old?'demo-src-a603…':'demo-src-e836…')}${fact('必需义务',`${blocked?count-3:count} / ${count} 已登记`)}</div>
      ${old?note('当前源已有新修订。历史 r2 只读，不能确认或用于冻结计划。','warn'):''}
      ${blocked?note('当前 r3 缺少三个前置条件：无法读取已引用的源、缺少验证方法、当前任务执行授权不可用。请核对缺项并回需求页修正。','fail'):''}
      ${runtime.confirmed?note(`当前工作包已确认 · 修订 r${runtime.revision}。`):''}
      <section class="panel"><div class="section-head"><h3>Story 范围与处置</h3>${badge('6 个 Story')}</div><ul class="stories">${stories.map(([id,disposition,reason])=>`<li><b>${id}</b> · ${disposition} · ${reason}</li>`).join('')}</ul></section>
      <section class="panel"><div class="section-head"><h3>全部义务</h3><span class="small muted">${obligationRows.length} 条</span></div><div class="scroll-obligations" id="obligations" tabindex="0" aria-label="全部义务列表">${obligationHtml}</div></section>
      ${note('本次确认仅认当前工作包和义务范围。冻结运行参数和批准启动使用独立步骤。')}`;
  }
  const option = (value,label,selected) => `<option value="${escape(value)}"${value===selected?' selected':''}>${escape(label)}</option>`;
  function fillChoose() {
    const vendor=vendors.find(x=>x.id===formDraft.provider);
    return `${name==='catalog'?note('当前没有受管执行支持的登记组合。请先在设置中登记受支持的供应商和模型。','fail'):note('只列出有登记记录的组合。执行时仍须复核工作包版本和宿主能力。')}
      <label>供应商<select id="provider"${name==='catalog'?' disabled':''}>${option('','选择供应商',formDraft.provider)}${(name==='catalog'?[]:vendors).map(x=>option(x.id,x.label,formDraft.provider)).join('')}</select></label>
      <label>模型<select id="model"${!vendor?' disabled':''}>${option('','选择模型',formDraft.model)}${(vendor?.models??[]).map(([id,label])=>option(id,label,formDraft.model)).join('')}</select></label>
      <label>推理档位<select id="effort">${['','低','中','高'].map(x=>option(x,x||'使用登记默认档位',formDraft.effort)).join('')}</select></label>
      <div class="panel"><h3>冻结后的范围</h3><p>只适用于当前任务和工作包 r${runtime.revision}。后续更换模型、源或权限需要重新核对并授权。</p><p class="muted">准备独立 Git 工作树，固定基线及受管 CLI。冻结成功后仍需单独审阅授权。</p></div>`;
  }
  function renderDialog() {
    const [title,subtitle]=dialogText[dialogKind];const p=runtime.plan;let body,submit='';
    if(dialogKind==='review'){
      body=fillReview();
      if(!runtime.confirmed) submit=control('confirm','确认当前工作包','primary',name==='blocked'||reviewRevision<runtime.revision);
      if(name==='blocked') submit=control('fix-source','返回需求')+submit;
    } else if(dialogKind==='choose') {
      body=fillChoose();submit=control('freeze','冻结计划','primary',!formDraft.provider||!formDraft.model||name==='catalog');
    } else if(dialogKind==='authorize') {
      body=`<div class="facts">${fact('任务','task-demo-001 / STORY-041')}${fact('冻结计划',p.hash)}${fact('工作包','WP-DEMO-019 / r3')}${fact('来源 / 范围','本机用户 · 仅当前任务')}${fact('供应商 / 模型',`${p.provider} / ${p.model}`)}${fact('CLI / 档位',`受管 CLI 0.166.0 / ${p.effort}`)}</div><div class="panel"><h3>执行权限</h3><p>固定 Git 基线 demo-39a8bd2；读写限独立任务工作树。仅使用当前宿主支持的受管能力；审批独立于此授权。</p></div>${note('授权只绑定这个冻结计划。提交授权后仍需在任务详情点击「启动执行」。')}<label class="check"><input type="checkbox" id="approval-check"${formDraft.approved?' checked':''}>我已核对计划，授权当前任务使用此配置。</label>`;
      submit=control('grant','授予任务授权','primary',!formDraft.approved);
    } else if(dialogKind==='stop') {
      body=note('不再继续本次尝试，并请求停止整棵进程树。如果宿主不能确认停止，任务会保留活动锁并进入结果未知。','warn');submit=control('stop-confirm','请求停止','danger');
    } else {
      body=`<div class="facts">${fact('任务尝试','尝试 1 · fence 1')}${fact('最近事实','已请求停止')}${fact('整树退出','未证实')}${fact('活动锁','仍持有')}</div>${note('请先核对进程身份、工作树、已封存产物和副作用。当前界面只显示结论与来源，不允许填入任意人员确认或重新派发。','fail')}`;
    }
    $('dialog-shell').innerHTML=`<header class="dialog-head"><div><h2 id="dialog-title" tabindex="-1">${title}</h2><p class="muted">${subtitle}</p></div><button type="button" class="control" id="dialog-close" aria-label="关闭">×</button></header><div class="dialog-main" id="dialog-main">${body}</div><footer class="dialog-foot actions">${control('dialog-back',submit?'返回':'关闭')}${submit}</footer>`;
  }
  function close() { if(dialog.open) dialog.close(); }
  dialog.addEventListener('close',()=>{if(dialog.open)return;if (previous?.isConnected) previous.focus({preventScroll:true});else if ($('task-detail').offsetWidth) $('task-detail').focus({preventScroll:true});previous=null;dialogKind='';});
  document.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||button.disabled)return;
    const key=button.id;
    if(button.dataset.page) return setPage(button.dataset.page);
    if(button.dataset.view) {setView(button.dataset.view);return $(view==='detail'?'task-detail':'task-list').focus({preventScroll:true});}
    if(button.dataset.task){selected=Number(button.dataset.task);render();return selectDetail(true);}
    if(key==='theme') return setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');
    if(key==='requirements-button'||key==='fix-source'){close();return setPage('requirements');}
    if(key==='reload'){const stamp=++epoch;name='loading';render();setTimeout(()=>{if(epoch===stamp){name='ready';mode.value='ready';render();announce('任务列表已恢复。');}},420);return;}
    if(['review','choose','authorize','stop','inspect'].includes(key))return open(key,button);
    if(key==='dialog-close'||key==='dialog-back')return close();
    if(key==='revision-old'||key==='revision-current'){reviewRevision=key==='revision-old'?2:3;renderDialog();return $(key).focus({preventScroll:true});}
    if(key==='confirm'){if(reviewRevision!==runtime.revision||name==='blocked')return;runtime.confirmed=true;addEvent('已确认当前工作包 r3。');close();render();return announce('已确认当前工作包。');}
    if(key==='freeze'){
      const supplier=vendors.find(v=>v.id===formDraft.provider);const model=supplier?.models.find(m=>m[0]===formDraft.model);
      if(!(runtime.confirmed&&supplier&&model)||runtime.phase!=='queued')return;
      runtime.plan={id:'PLAN-DEMO-03',hash:'demo-c27bd81e6f92e5a0',provider:supplier.label,model:model[1],effort:formDraft.effort||'中'};
      runtime.authorization=null;formDraft.approved=false;addEvent('当前运行组合已冻结，等待独立授权。');close();render();return announce('计划已冻结，尚未授权。');
    }
    if(key==='grant'){
      if(!formDraft.approved||!runtime.plan||runtime.phase!=='queued')return;
      runtime.authorization='valid';formDraft.approved=false;addEvent('用户授予本任务使用当前冻结计划的授权。');close();render();return announce('授权有效，可以单独启动。');
    }
    if(key==='start'){
      if(runtime.authorization!=='valid'||runtime.phase!=='queued')return;
      const stamp=++epoch;runtime.phase='preparing';runtime.attempt=1;addEvent('宿主已接收启动请求，正在准备。');render();announce('准备中。');
      setTimeout(()=>{if(epoch===stamp){runtime.phase='running';addEvent('宿主已确认受管进程开始运行。');render();announce('运行中。');}},850);return;
    }
    if(key==='stop-confirm'){
      if(!['preparing','running'].includes(runtime.phase))return;
      const stamp=++epoch;runtime.phase='stopping';addEvent('宿主接收停止请求，尚未确认进程树退出。');close();render();announce('停止中。');
      setTimeout(()=>{if(epoch===stamp){runtime.phase='stopped';addEvent('宿主已确认整棵进程树退出。');render();announce('已确认停止。');}},870);
    }
  });
  document.addEventListener('change',event=>{
    const el=event.target;
    if(el===mode)return useFixture(el.value);
    if(el.id==='provider'){formDraft.provider=el.value;formDraft.model='';renderDialog();return $('provider').focus({preventScroll:true});}
    if(el.id==='model'){formDraft.model=el.value;$('freeze').disabled=!formDraft.model;}
    if(el.id==='effort')formDraft.effort=el.value;
    if(el.id==='approval-check'){formDraft.approved=el.checked;$('grant').disabled=!formDraft.approved;}
  });
  setTheme(new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light');
  useFixture('ready');
})();
