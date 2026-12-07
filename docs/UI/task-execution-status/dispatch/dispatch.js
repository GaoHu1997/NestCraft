(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const dialog = byId('dispatch-dialog');
  const main = byId('dispatch-main');
  const foot = byId('dispatch-foot');
  const stories = [
    ['STORY-041', 'CLI 隔离执行与故障恢复', '已就绪', ['受管组合准入', '独立工作树与固定基线', '整树停止', '未知结果保锁']],
    ['STORY-059', '冻结执行计划的重试与交接追溯', '已就绪', ['确认同一工作包版本', '独立冻结执行计划', '计划引用与检查点']],
    ['STORY-068', '单特性执行会话与范围门禁', '设计中', ['单特性身份', '阻断跨项目／跨特性', '工作包全集复检']],
  ].map(([id, title, status, criteria]) => ({id, title, status, criteria}));
  const obligations = stories.flatMap((story, i) => story.criteria.flatMap((description, j) => {
    const n = String(j + 1).padStart(2, '0');
    const scenarioId = `SC-DEMO-E19-${i+1}${n}`;
    const base = {owner:story.id, description, source:`docs/Plan/Story/${story.id}.md#L${28+j*4}`,
      fullSource:`D:\\DesignDemo\\isolated-project\\docs\\Plan\\Story\\${story.id}.md#L${28+j*4}`, method:`manual:${scenarioId}`};
    return [{...base, id:`AC-${story.id}-${n}`}, {...base, id:scenarioId}];
  }));
  const baseline = ['39a8bd2fc93f2f57a874a3f061b76a96ee95844b', 'a603d0376466ca2d38df1ab5274b0595d7191eb4'];
  const sourceHash = ['sha256:e83697d76ac8c6b91e606b0882a84f015dcc269486714fa263b0a924a6aa5a94', 'sha256:98ca9dc715f5137ca5fb5b097b1e4055f955e0b25cc4f50d3e3f388cb8710ac4'];
  const labels = {execute:'本次执行', deferred:'延期', cancelled:'已取消', notReady:'未就绪'};
  const appearance = {execute:'run', deferred:'wait', cancelled:'fail', notReady:'wait'};
  const answerRequired = new Set(['deferred','cancelled','notReady']);
  const notes = (text, style='info', id='', role='') => `<div class="notice ${style}"${id?` id="${id}"`:''}${role?` role="${role}"`:''}>${text}</div>`;
  const control = (id, text, primary=false, disabled=false) => `<button type="button" id="${id}" class="control${primary?' primary':''}"${disabled?' disabled':''}>${text}</button>`;
  const badge = (text, style='') => `<span class="badge ${style}">${text}</span>`;
  const esc = text => String(text??'').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const utf8Length = text => new TextEncoder().encode(text).length;
  let scenario = 'ready', scope = 'feature', opener, state = 'closed', sourceVersion = 0, acknowledged = false, retriedRead = false;
  let draft = {}, requestOrdinal = 0, request = null, receipt = null, draftKey = '';
  const recoveryKey = 'nestcraft-design:d1:pending:v1';
  const recovery = () => {
    if(scenario==='storageInvalid') return false;
    try {
      const raw = sessionStorage.getItem(recoveryKey);
      if (!raw) return null;
      const item = JSON.parse(raw);
      return item?.version===2 && Number.isInteger(item.request?.id) && typeof item.request.requestId==='string' && Array.isArray(item.request.decisions) && item.receipt ? item : false;
    } catch { return false; }
  };
  const isStory = () => scope.startsWith('STORY-');
  const scopeStory = () => stories.find(item => item.id === scope);
  const canExecute = story => story.status === '已就绪' && (!isStory() || scope === story.id);
  const mode = story => draft[story.id]?.mode||'';
  const reason = story => draft[story.id]?.reason||'';
  const executed = () => stories.filter(story => mode(story) === 'execute');
  const reasonValid = story => Boolean(reason(story).trim()) && utf8Length(reason(story).trim())<=2000 && !/[\u0000-\u001f\u007f-\u009f]/.test(reason(story));
  const methodBlocker = item => scenario === 'methods' ? ({'AC-STORY-041-01':'缺少验证方法','SC-DEMO-E19-101':'同一义务的验证方法不唯一'})[item.id] : undefined;
  const blockers = () => {
    let list = [];
    if (scenario === 'baseline') list.push('Git 工作区有未提交变更，无法核对正式提交。请处理变更后重新预检。');
    if (scenario === 'incomplete') list.push('权威源不完整：未读取到 STORY-068 的设计依据。请修正正式来源后重新预检。');
    if (isStory() && !canExecute(scopeStory())) list.push(`${scope} 尚未就绪，不能在本次执行。`);
    if (stories.some(story=>!mode(story))) list.push('请为全部 Story 选择本次处置。');
    if (!executed().length) list.push('至少选择一条已就绪的 Story 本次执行。');
    if (stories.some(story => answerRequired.has(mode(story)) && !reasonValid(story))) list.push('请为每条未执行 Story 填写处置依据（最多 2000 字节）。');
    const unresolved = obligations.filter(item => executed().some(story=>story.id===item.owner) && methodBlocker(item));
    if (unresolved.length) list.push(`有 ${unresolved.length} 条必需义务缺少唯一验证方法，请回到正式来源修正。`);
    return list;
  };
  const ensureDraft = () => {
    const newKey = `${scope}:${scenario}`;
    if(newKey===draftKey) return;
    draftKey = newKey;
    draft=Object.fromEntries(stories.map(story=>[story.id,{mode:story.id===scope&&canExecute(story)?'execute':'',reason:''}]));
  };
  const footer = (controls, text='') => { foot.innerHTML=(text?`<span class="count muted" id="dispatch-count">${text}</span>`:'')+controls; };
  const notify = text => {byId('dispatch-status').textContent=text;};
  const focusHeader = () => byId('dispatch-title').focus({preventScroll:true});
  const updateReview = () => {
    if(state!=='review') return;
    for(const story of stories) {
      const group=byId(`reason-group-${story.id}`);
      const input=byId(`reason-${story.id}`);
      group.hidden=!answerRequired.has(mode(story));
      input.required=!group.hidden;
      input.setAttribute('aria-invalid',String(input.required&&!!input.value&&!reasonValid(story)));
      const badgeEl=byId(`disposition-${story.id}`);
      badgeEl.textContent=labels[mode(story)]||'未选择';
      badgeEl.className=`badge ${appearance[mode(story)]||''}`;
    }
    for(const item of obligations) {
      const relevant=mode(stories.find(story=>story.id===item.owner));
      const blocker=methodBlocker(item);
      const label=byId(`obligation-tag-${item.id}`);
      label.textContent=relevant==='execute'?'本次必需':!relevant?'待选处置':'本次不适用';
      label.className=`badge ${relevant==='execute'?'run':''}`;
      const method=byId(`method-${item.id}`);
      method.textContent=blocker?`${blocker} · ${item.source}`:`${item.method} · ${item.source}`;
      method.classList.toggle('method-error',Boolean(blocker&&relevant==='execute'));
    }
    const issues=blockers();
    byId('review-issues').hidden=!issues.length;
    const summary=byId('review-issue-text');
    const issueText=issues.join(' ');
    if(summary.textContent!==issueText) summary.textContent=issueText;
    byId('acknowledge').checked=acknowledged;
    byId('acknowledge').disabled=issues.length>0;
    byId('prepare').disabled=issues.length>0||!acknowledged;
    byId('dispatch-count').textContent=`本次执行 ${executed().length} / ${stories.length} 条${issues.length?' · 有待处理事项':''}`;
  };
  const storyCard = story => {
    const restriction=canExecute(story)?'':(isStory()&&scope!==story.id?'不在所选 Story 的执行范围内。':'需求状态尚未就绪。');
    return `<section class="dispatch-story" aria-label="${story.id} ${story.title}"><div class="dispatch-story-heading"><span class="muted">${story.id}</span><strong>${story.title}</strong>${badge(story.status,story.status==='已就绪'?'ok':'wait')}<span id="disposition-${story.id}" class="badge"></span></div>
      <label><span>本次处置</span><select id="mode-${story.id}" data-story-mode="${story.id}"${restriction?` aria-describedby="restriction-${story.id}"`:''}><option value="">请选择</option>${Object.entries(labels).map(([value,text])=>`<option value="${value}"${value==='execute'&&!canExecute(story)?' disabled':''}${value===mode(story)?' selected':''}>${text}</option>`).join('')}</select></label>
      ${restriction?`<span class="muted dispatch-draft-hint" id="restriction-${story.id}">${restriction}</span>`:''}
      <label id="reason-group-${story.id}" class="reason-group" hidden><span>处置依据</span><input id="reason-${story.id}" data-story-reason="${story.id}" type="text" maxlength="2000" value="${esc(reason(story))}" placeholder="填写依据，例如延期原因或批准记录编号"></label></section>`;
  };
  const sourceDetails = item => `<details class="dispatch-source"><summary><code id="method-${item.id}" class="method"></code></summary><div class="dispatch-source-content"><span class="muted">完整来源</span><code>${esc(item.fullSource)}</code><span class="muted">原文</span><pre>${esc(item.id.startsWith('AC-')?`- ${item.id}：${item.description}`:JSON.stringify({id:item.id,title:item.description,given:'已冻结本次范围',when:'进行受管处理',then:'满足该场景的验收条件'},null,2))}</pre></div></details>`;
  const renderReview = () => {
    const scopeLabel=isStory()?`${scope} · ${scopeStory().title}`:'FEAT-019 · 依赖调度与受管执行';
    main.innerHTML=`<div><div class="muted">预约服务平台 / FEAT-019</div><h3 class="dispatch-scope">${scopeLabel}</h3></div>
      ${notes('准备仅保存批次、任务和待确认工作包。工作包确认、计划冻结、授权和启动须在任务页分别进行。')}
      <div class="dispatch-meta"><div class="fact"><span class="muted">权威来源指纹</span><code id="source-hash">${sourceHash[sourceVersion]}</code></div><div class="fact"><span class="muted">Git 基线</span><code id="baseline">${scenario==='baseline'?'未核对':baseline[sourceVersion]}</code></div></div>
      <div class="dispatch-evidence-title"><h3>逐条核对 Story</h3><span class="muted">全集 ${stories.length} 条 · 未执行也须留依据</span></div>
      ${stories.map(storyCard).join('')}
      <div class="dispatch-evidence-title"><h3>验收标准与设计场景</h3><span class="muted">从正式来源只读编译 · ${obligations.length} 条</span></div>
      <section class="dispatch-evidence" id="dispatch-evidence" aria-label="验收标准与设计场景" tabindex="0">${obligations.map(item=>`<article class="dispatch-obligation"><header><strong>${item.id}</strong><span class="muted">${item.owner}</span><span id="obligation-tag-${item.id}"></span></header><span>${item.description}</span>${sourceDetails(item)}</article>`).join('')}</section>
      <div class="notice warn" id="review-issues"><span id="review-issue-text" class="dispatch-summary"></span></div>
      <label class="dispatch-review"><input type="checkbox" id="acknowledge">我已核对本次执行范围、未执行依据和当前来源版本。</label>`;
    footer(control('session','创建特性会话')+control('recheck','重新预检')+control('close','关闭')+control('prepare','准备工作包',true,true),'');
    foot.insertAdjacentHTML('afterbegin','<span class="count muted" id="dispatch-count"></span>');
    updateReview();
  };
  const renderReceipt = () => {
    const link='../../仿真原型UI.html?design=cr107-task-execution';
    main.innerHTML=`<section class="dispatch-receipt" aria-labelledby="receipt-title"><h3 id="receipt-title">批次已准备，工作包待确认</h3>
      ${notes('这一步没有确认工作包、冻结计划、授予权限或启动执行。', 'info')}
      <dl><dt>派发批次</dt><dd><code>${receipt.batch}</code></dd><dt>待确认工作包</dt><dd><code>${receipt.package} / r${receipt.revision}</code></dd><dt>本次任务</dt><dd>${receipt.stories.join('、')}</dd><dt>执行特性</dt><dd>FEAT-019 · 依赖调度与受管执行</dd><dt>义务映射</dt><dd>${receipt.mapped} / ${receipt.mapped} 条已映射</dd><dt>下一步</dt><dd>前往任务页选择本次返回的任务，查看工作包并单独确认。</dd></dl></section>`;
    footer(`<a class="control primary" id="open-tasks" href="${link}">前往任务页</a>`+control('close','关闭'));
  };
  const receiptFor = original => ({batch:`batch-00000000-0000-4000-8000-${String(original.id).padStart(12,'0')}`,package:`wp-00000000-0000-4000-8000-${String(original.id).padStart(12,'0')}`,
    revision:original.id,stories:original.decisions.filter(item=>item.mode==='execute').map(item=>item.story),mapped:obligations.filter(item=>original.decisions.some(decision=>decision.story===item.owner&&decision.mode==='execute')).length});
  const render = () => {
    byId('close-icon').disabled=state==='saving';
    switch(state) {
      case 'blockedScope':
        main.innerHTML=`<h3>EPIC-002 · 研发需求与交付</h3>${notes('不能合并多个特性为一次执行。返回需求树，选择一个 Feature 或其下的 Story。','warn','scope-blocker','alert')}`;
        footer(control('close','返回需求',true));break;
      case 'loading':
        main.innerHTML=notes('正在读取权威来源与 Git 基线…','info','dispatch-loading','status');
        footer(control('close','关闭'));break;
      case 'readError':
        main.innerHTML=notes('无法读取派发预检。未准备批次。可重试读取，或返回需求页检查来源。','fail','dispatch-error','alert');
        footer(control('close','关闭')+control('recheck','重新预检',true));break;
      case 'review':
        renderReview();break;
      case 'saving':
        main.innerHTML=notes('正在准备工作包。请等候本次提交结果。','info','dispatch-saving','status');
        footer(control('prepare','准备中…',true,true));break;
      case 'changed':
        main.innerHTML=notes('需求来源或 Git 基线已改变。本次未准备批次，请重新预检并核对新版本。','warn','dispatch-error','alert');
        footer(control('close','关闭')+control('recheck','重新预检',true));break;
      case 'denied':
        main.innerHTML=notes('当前窗口无权准备工作包。本次未准备批次，请返回主窗口重新预检。','fail','dispatch-error','alert');
        footer(control('close','返回需求',true));break;
      case 'active':
        main.innerHTML=notes(`${request.decisions.find(item=>item.mode==='execute').story} 已有关联活动任务，本次未准备批次。请先到任务页核对现有任务。`,'warn','dispatch-error','alert');
        footer(control('close','返回需求',true)+'<a class="control" href="../../仿真原型UI.html?design=cr107-task-execution">查看现有任务</a>');break;
      case 'unknown':
        main.innerHTML=`<section class="notice warn dispatch-unknown" id="dispatch-error" role="alert"><strong>提交结果未知，已锁定原请求</strong><span>${sourceVersion?'已从本机恢复原请求。请勿创建新提交；核对仍使用原提交的范围和完整内容。':'未收到可确认的提交回执。请勿创建新提交；核对时会原样使用此请求。'}</span><span>不要另开一次派发。核对只会用原请求键、基线、来源指纹和完整 Story 处置重送相同内容。</span><span>原派发范围：FEAT-019 · ${request.decisions.filter(item=>item.mode==='execute').map(item=>item.story).join('、')}</span><code id="original-request">${request.requestId}</code></section>`;
        footer(control('session','创建特性会话')+control('resolve','核对原提交',true)+control('close','暂时关闭'));break;
      case 'recoveryInvalid':
        main.innerHTML=notes('<strong>无法核对本机的派发记录</strong><p>此项目的原提交记录无法读取或不兼容。暂不能继续派发，请保留原记录。</p>','fail','dispatch-error','alert');
        footer(control('session','创建特性会话')+control('recheck','重试读取')+control('close','关闭'));break;
      case 'recoveryUnavailable':
        main.innerHTML=notes('<strong>无法核对本机的派发记录</strong><p>无法在本机保存原请求，本次未发送。请重试读取后重新审阅。</p>','fail','dispatch-error','alert');
        footer(control('session','创建特性会话')+control('recheck','重试读取')+control('close','关闭'));break;
      case 'receipt': renderReceipt();break;
      case 'sessionReady':
        main.innerHTML=`<h3>FEAT-019 · 特性会话归属已选择</h3>${notes('正式软件会打开绑定该特性的新会话。本设计仅演示入口，未创建会话、批次或任务。')}`;
        footer(control('close','关闭',true));break;
    }
  };
  const load = () => {
    acknowledged=false;request=null;
    state='loading';render();focusHeader();
    setTimeout(()=>{
      if(!dialog.open||state!=='loading')return;
      state=scenario==='readError'&&!retriedRead?'readError':'review';
      render();focusHeader();
    },160);
  };
  const open = (target, button) => {
    opener=button;
    const pending=recovery();
    if(pending || pending===false){
      request=pending?.request||null;state=pending?'unknown':'recoveryInvalid';
      if(pending && scenario!=='unknown') sourceVersion=1;
      dialog.showModal();render();focusHeader();return;
    }
    if(state==='receipt' && scope===target){ dialog.showModal();render();focusHeader();return; }
    scope=target;
    ensureDraft();
    dialog.showModal();
    if(scope==='epic') {state='blockedScope';render();focusHeader();return;}
    load();
  };
  const close = () => {if(state!=='saving')dialog.close();};
  const commitDemo = repeat => {
    if(!repeat){
      if(state!=='review'||blockers().length||!acknowledged) return;
      const scopeId=isStory()?scope:null;
      request={id:++requestOrdinal,requestId:`00000000-0000-4000-8000-${String(requestOrdinal).padStart(12,'0')}`,scopeId,baseline:baseline[sourceVersion],sourceHash:sourceHash[sourceVersion],decisions:stories.map(story=>({story:story.id,mode:mode(story),reason:mode(story)==='execute'?null:reason(story).trim()}))};
      if(scenario==='storageFailure'){state='recoveryUnavailable';render();return;}
      if(scenario==='unknown') {
        try {sessionStorage.setItem(recoveryKey, JSON.stringify({version:2,request,receipt:receiptFor(request)}));}
        catch {state='recoveryUnavailable';render();return;}
      }
    } else if(state!=='unknown'||!request)return;
    state='saving';render();focusHeader();
    setTimeout(()=>{
      if(scenario==='changed'&&!sourceVersion){state='changed';request=null;}
      else if(scenario==='denied'){state='denied';request=null;}
      else if(scenario==='active'){state='active';}
      else if(scenario==='unknown'&&!repeat){state='unknown';}
      else {
        const pending=repeat?recovery():null;
        if(repeat && !pending) {state='recoveryInvalid';}
        else {
          receipt=pending?.receipt??receiptFor(request);
          if(repeat) sessionStorage.removeItem(recoveryKey);
          state='receipt';
        }
      }
      render();focusHeader();notify(byId('receipt-title')?.textContent||byId('dispatch-error')?.textContent||'');
    },180);
  };
  dialog.addEventListener('close', ()=>{ if(opener?.isConnected) opener.focus({preventScroll:true}); });
  dialog.addEventListener('cancel', event=>{event.preventDefault();close();});
  dialog.addEventListener('click', event=>{
    if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientY<r.top||event.clientX>r.right||event.clientY>r.bottom)close();return;}
    const button=event.target.closest('button'); if(!button||button.disabled)return;
    if(button.id==='close'||button.id==='close-icon')close();
    if(button.id==='recheck'){
      if(state==='recoveryInvalid'){render();focusHeader();return;}
      if(state==='changed')sourceVersion=1;
      retriedRead=true;load();
    }
    if(button.id==='prepare')commitDemo(false);
    if(button.id==='resolve')commitDemo(true);
    if(button.id==='session'){state='sessionReady';render();focusHeader();}
  });
  dialog.addEventListener('change', event=>{
    const id=event.target.dataset.storyMode;
    if(id){draft[id].mode=event.target.value;acknowledged=false;updateReview();}
    if(event.target.id==='acknowledge'){acknowledged=event.target.checked;updateReview();}
  });
  dialog.addEventListener('input', event=>{
    const id=event.target.dataset.storyReason;
    if(id){draft[id].reason=event.target.value;acknowledged=false;updateReview();}
  });
  byId('tree-stories').innerHTML=stories.map(story=>`<div class="tree-story"><span>${story.id}</span>${story.title}${control(`open-${story.id}`,'派发')}</div>`).join('');
  for(const [id,target] of [['open-epic','epic'],['open-feature','feature'],['open-reader','feature'],...stories.map(story=>[`open-${story.id}`,story.id])]){
    byId(id).addEventListener('click', event=>open(target,event.currentTarget));
  }
  byId('fixture').addEventListener('change', event=>{
    scenario=event.target.value;state='closed';sourceVersion=0;acknowledged=false;retriedRead=false;
    draft={};draftKey='';request=null;receipt=null;requestOrdinal=0;
  });
  const setTheme = name => {document.documentElement.dataset.theme=name;byId('theme').textContent=name==='dark'?'切换浅色':'切换深色';};
  byId('theme').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
  setTheme(new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light');
})();
