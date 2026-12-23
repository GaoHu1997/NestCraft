/* UI-CR141-v4 / v4.1-cancel，合成场景；不连接真实模型、CLI、审批或文件系统。 */
const el=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const brand={codex:'Codex',claude:'Claude Code',grok:'Grok'};
const arrow='<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const generic='<svg viewBox="0 0 24 24" aria-label="执行器未知"><path d="M9 3h6v6H9ZM2 16h6v6H2ZM16 16h6v6h-6ZM12 9v4M5 16v-3h14v3"/></svg>';
const serverCancelCauses={'cli-request-cancelled':'CLI 已取消本次服务器请求','cli-connection-lost':'CLI 工具连接已断开','cli-run-ended':'CLI 原轮已结束','cli-child-stopped':'CLI 子运行已停止','parent-stopped':'父会话已停止'};
const serverCancelCase=params.get('cancel')||params.get('case');
let serverCancelReason=Object.hasOwn(serverCancelCauses,serverCancelCase)?serverCancelCase:'cli-request-cancelled';
let scenario='pending';let manualTitle=false;let manualTitleText='';let current='a';let currentProvider=0;let remembered={'provider-0:model-a':'High','provider-0:model-b':'Low','provider-1:model-a':'Medium','provider-0:route-r':'Low'};let popupOpen=false;let approval='pending';let modelCase=params.get('case')||'valid';let modelFeedback='';let routeProtocol='OpenAI';
let savedDraft=null;
let decisionTimer=null;
let failNextDecision=false;
let concurrentDecisions={claude:'pending',grok:'pending'};let backgroundAway=false;
let firstTitleState='new';
let sidecarTitleState='fallback';
const firstTitlePrompt='项目切换后，为什么历史会话加载这么慢？';
const levels=['Off','Low','Medium','High'];
const models=Array.from({length:22},(_,i)=>({id:i===0?'a':i===1?'b':`m${i}`,name:i===0?'模型 A':i===1?'模型 B':i===13?'路由组 R':i===14?'模型 A':`示例模型 ${String(i+1).padStart(2,'0')}`,provider:i<14?0:1,key:i===0?'provider-0:model-a':i===1?'provider-0:model-b':i===13?'provider-0:route-r':i===14?'provider-1:model-a':`provider-${i<14?0:1}:model-${i}`,defaultEffort:'Medium'}));
const providers=Array.from({length:18},(_,i)=>({name:i===0?'示例供应商':`供应商 ${i+1}`,count:i===0?14:i===1?8:0}));
const title=()=>manualTitle?el('title-input')?.value||'项目图片交付':scenario==='title'&&el('title-mode')?.value==='pending'?'待生成任务标题':'三个 CLI 分别生成图片';
function setTitle(text){el('chat-title').textContent=text;el('history-title').textContent=text;}
function agent(cli,task,state='派发中',result='',actual=null){const visual=actual||cli;const logo=brand[visual]?`<img src="../workbench-v4/brand-icons/${visual}.svg" alt="${brand[visual]}" width="16" height="16">`:generic;return `<details class="agent-card dispatch-card" data-cli="${visual||''}"><summary><span class="cli-mark" title="${actual?'实际执行':'请求目标'} · ${brand[visual]||'未知'}">${logo}</span><span class="kind">子智能体调用</span><span class="task-name">${task}</span><span class="state ${/失败/.test(state)?'bad':state==='已完成'?'good':'running'}">${state}</span>${arrow}</summary><div class="call-details"><span class="muted">${actual?'实际执行':'请求目标'} · ${brand[visual]||'未记录'}${actual?'':' · 尚未确认启动'}</span>${actual&&actual!==cli?`<p class="logo-difference">实际执行器与请求目标 ${brand[cli]} 不符，需由主会话处理。</p>`:''}${result?`<p>${result}</p>`:''}<details class="raw"><summary>原始调用与结果 ${arrow}</summary><pre tabindex="0" aria-label="原始调用与结果">${Array.from({length:20},(_,i)=>`合成过程 ${i+1} · ${task}\n状态：${state}`).join('\n')}</pre></details></div></details>`;}
function process(cards,label='工作中 18 秒'){return `<details class="process dispatch-process" open><summary><span>${label}</span>${arrow}</summary><div class="process-body">${cards}</div></details>`;}
function user(text){return `<div class="message user-message"><div class="user-bubble">${text}</div></div>`;}
function approvalCard(){return `<section class="approval-inline" aria-label="工具审批"><header><span class="state-dot"></span><h3>${approval==='pending'?'等待你的审批':'审批已结算'}</h3></header><span class="muted">Grok · 生成随机数 · 仅本次操作</span><pre tabindex="0" aria-label="审批参数">Get-Random -Minimum 1 -Maximum 101\n\n${Array.from({length:9},(_,i)=>`合成审阅上下文 ${i+1}：不会修改文件，仅返回一个随机数。`).join('\n')}</pre><p>主会话保留原调用，收到审批结果后继续。</p><footer><button id="deny" class="secondary">拒绝</button><button id="allow" class="primary">允许一次</button></footer></section>`;}
function concurrentCards(){return ['claude','grok'].map(cli=>{const status=concurrentDecisions[cli];return `<section class="approval-inline" data-approval-cli="${cli}" aria-label="${brand[cli]} 工具审批"><header><span class="state-dot"></span><h3>${status==='pending'?'等待你的审批':status==='allowed'?'已允许一次':'已拒绝本次操作'}</h3></header><span class="muted">${brand[cli]} · 生成随机数 · 本次父会话</span>${status==='pending'?`<pre tabindex="0">Get-Random -Minimum 1 -Maximum 101</pre><p>本请求独立等待，另一子任务的决定不会应用到它。</p><footer><button data-approval-answer="deny" data-cli="${cli}">拒绝</button><button class="primary" data-approval-answer="allowOnce" data-cli="${cli}">允许一次</button></footer>`:'<p>决定已送回原子任务。</p>'}</section>`;}).join('');}
function serverApprovalCard(){return `<section class="approval-inline" aria-label="服务器操作审批"><header><span class="state-dot"></span><h3>等待服务器操作审批</h3></header><span class="muted">演示主机 · 192.0.2.10 · 本次连接 · 仅本条命令</span><pre tabindex="0" aria-label="服务器审批参数">docker ps --format '{{.Names}} {{.Status}}'\n\n${Array.from({length:9},(_,i)=>`审阅上下文 ${i+1}：只读查询，不改动服务器。`).join('\n')}</pre><p>提案已提交，命令尚未执行。主会话继续等待本次审批结果。</p><footer><button id="server-deny" class="secondary">拒绝</button><button id="server-allow" class="primary">允许一次</button></footer></section>`;}
function serverCancellation(dispatched){
 const detail=serverCancelCauses[serverCancelReason]+(dispatched?'，已停止等待。原命令已派发，请核对其执行结果。请勿重放该请求。':'，原服务器命令未执行。');
 const parameters=JSON.stringify({target:{name:'演示主机',host:'192.0.2.10',port:22},command:"docker ps --format '{{.Names}} {{.Status}}'",reviewContext:Array.from({length:16},(_,i)=>`合成审阅记录 ${i+1}：仅用于核对原命令与取消来源，不触发真实执行。`)},null,2);
 const state=dispatched?'原命令已派发，执行结果待核对':'请求已取消，原命令未执行';
 return `<details class="raw server-cancellation-receipt" data-server-receipt data-cancel-reason="${serverCancelReason}" data-dispatched="${dispatched}" style="margin:10px 0;color:var(--muted);font-size:12px"><summary>服务器命令审批 · ${state}</summary><p>${detail}</p><pre tabindex="0" aria-label="原审批参数" style="max-height:min(145px,22vh);padding:10px 12px;border-radius:6px;background:var(--surface-2);line-height:1.75">${parameters}</pre></details>`;
}
function result(text){return `<article class="reply dispatch-answer" aria-label="最终答复">${text}</article>`;}
const landscape='<svg viewBox="0 0 160 90" role="img" aria-label="合成湖景预览"><rect width="160" height="90" fill="#dbe9f2"/><path d="M0 42 37 20 68 45 112 17 160 43V68H0Z" fill="#a4bac4"/><path d="M0 53Q32 45 69 56T160 53V90H0Z" fill="#8cbac7"/><path d="M0 73Q37 60 75 75T160 73" fill="none" stroke="#d7eaf0" stroke-width="2"/><path d="m94 62 12-4 10 4-3 6H99Z" fill="#5c757b"/></svg>';
function artifact(){return `<div class="artifact"><div class="artifact-preview">${landscape}</div><div class="artifact-info"><b>玄武湖风景图.png</b><p>平台生图 · PNG · 1672 × 941</p><p>已核验文件可读，尺寸来自实际图片</p><button id="preview-artifact">查看图片</button><button id="export-artifact">导出到项目</button></div></div><div id="artifact-state" class="artifact-state">合成产物引用 · 仅此项目与本次运行可访问</div>`;}
function submitDecision(settle){
 const slot=el('approval-slot');
 if(slot.dataset.submitting==='true')return;
 const buttons=slot.querySelectorAll('footer button:not(#stop-approval)');
 slot.querySelector('[role="alert"]')?.remove();
 slot.dataset.submitting='true';
 buttons.forEach(button=>button.disabled=true);
 const status=document.createElement('p');
 status.setAttribute('role','status');
 status.textContent='提交中，原调用继续等待。';
 slot.querySelector('footer').before(status);
 decisionTimer=setTimeout(()=>{
  decisionTimer=null;
  if(!failNextDecision){settle();return;}
  failNextDecision=false;
  slot.dataset.submitting='false';
  buttons.forEach(button=>button.disabled=false);
  status.setAttribute('role','alert');
  status.className='approval-submit-error';
  status.textContent='提交审批失败：连接暂时不可用。请重试。';
 },800);
}
function render(){if(decisionTimer!==null){clearTimeout(decisionTimer);decisionTimer=null;}el('approval-slot').dataset.submitting='false';scenario=el('scenario').value;approval='pending';setTitle('三个 CLI 分别生成图片');el('server-cancel-case').hidden=!['server-cancelled','server-dispatched-stop'].includes(scenario);el('server-cancel-reason').value=serverCancelReason;let html='';
 if(['pending','approval-send-failed','complete','partial','denied','expired','stopped'].includes(scenario)){setTitle('三个 CLI 分别生成随机数');html=user('调用 Codex、Claude Code 和 Grok 各生成一个随机数，只返回结果。');
  if(scenario==='pending'||scenario==='approval-send-failed'){failNextDecision=scenario==='approval-send-failed';html+=process(agent('codex','生成随机数','已完成','RESULT=12','codex')+agent('claude','生成随机数','已完成','RESULT=47','claude')+agent('grok','生成随机数','等待审批','', 'grok'))+approvalCard();}
  else if(scenario==='complete'){html+=process(agent('codex','生成随机数','已完成','RESULT=12','codex')+agent('claude','生成随机数','已完成','RESULT=47','claude')+agent('grok','生成随机数','已完成','RESULT=68','grok'),'已工作 32 秒')+result('<p>Codex：12<br>Claude Code：47<br>Grok：68</p>');}
  else{const reasons={partial:'Grok 的供应商请求失败，未生成随机数。',denied:'你拒绝了 Grok 的本次操作，该操作未执行。',expired:'Grok 的审批等待已过期，未执行；没有记录为用户拒绝。',stopped:'本次任务已停止，尚未执行的操作已取消。'};html+=process(agent('codex','生成随机数','已完成','RESULT=12','codex')+agent('grok','生成随机数',scenario==='partial'?'执行失败':scenario==='stopped'?'已停止':'未执行',reasons[scenario],'grok'),'已工作 32 秒')+result(`<p>已取得 Codex 的结果：12。</p><p>${reasons[scenario]}</p>`);}
 }else if(scenario==='concurrent'){
  setTitle('两个 CLI 分别生成随机数');
  html=user('让 Claude Code 和 Grok 分别生成随机数。')+concurrentCards();
  if(Object.values(concurrentDecisions).every(value=>value!=='pending')){
   const claude=concurrentDecisions.claude==='allowed'?'47':'你拒绝了本次操作，未执行。';
   const grok=concurrentDecisions.grok==='allowed'?'68':'你拒绝了本次操作，未执行。';
   html+=result(`<p>Claude Code：${claude}<br>Grok：${grok}</p>`);
  }
 }
 else if(scenario==='background'){setTitle(backgroundAway?'整理项目发布说明':'三个 CLI 分别生成随机数');html=backgroundAway?user('整理项目的发布说明。')+'<p class="feedback-status" role="status">另一会话有 1 项待审批。<button id="locate-approval" class="secondary">查看待审批会话</button></p>':user('调用三个 CLI 分别生成随机数。')+approvalCard()+'<button id="switch-background" class="secondary">切到另一会话（演示）</button>';}
 else if(scenario==='save-failed'){setTitle('核对服务器 Docker 状态');html=user('检查服务器 Docker 状态并返回结果。')+process(agent('codex','检查 Docker 容器','已完成','web Up 2 hours','codex'),'已工作 24 秒')+result('<p>回复保存失败：本地数据库暂时不可写。</p><p>原问题和已记录的工具回执已保留，未自动重新执行。服务器查询结果为 web 运行约 2 小时。</p>');}
 else if(scenario==='title'){html=user('请你帮我调用三个 CLI 分别生成图片，完成后把图片交付给我。')+'<label class="title-editor">会话标题<input id="title-input" value="三个 CLI 分别生成图片" maxlength="200" aria-label="会话标题"><button id="save-title" class="secondary">保存名称</button></label><div class="title-editor"><label>自动摘要状态 <select id="title-mode"><option value="ready">已生成</option><option value="pending">生成未完成</option><option value="failed">摘要保存失败</option></select></label><button id="late-title">模拟迟到摘要</button></div><p id="title-state" class="title-notice">手动保存的名称优先；此处保留原审批与标题场景的设计记录。</p>';}
 else if(scenario==='title-sidecar'){
  const titles={fallback:'项目切换后的历史会话加载',generated:'优化跨项目历史会话加载',failed:'项目切换后的历史会话加载',manual:'我的历史记录',edited:'检查新输入的加载问题',restarted:'优化跨项目历史会话加载'};
  setTitle(titles[sidecarTitleState]);
  html=user(firstTitlePrompt)+`<div class="title-editor"><label>后台标题演示 <select id="sidecar-title-mode"><option value="fallback">即时本地回退</option><option value="generated">模型成功替换</option><option value="failed">失败保留回退</option><option value="manual">人工改名保护</option><option value="edited">首条编辑保护</option><option value="restarted">重启读取持久标题</option></select></label><button id="sidecar-late-title">模拟迟到成功</button></div>`;
 }
 else if(scenario==='title-first'){
  const afterSend=['accepted','stopped'].includes(firstTitleState);
  setTitle(afterSend?'项目切换后的历史会话加载':'新会话');
  const history=el('history-title');
  if(['pending','backfilled','manual'].includes(firstTitleState)){
   const historical={pending:'待生成任务标题',backfilled:'检查历史会话加载',manual:'我的历史记录'};
   setTitle(historical[firstTitleState]);
  }
  history.hidden=['new','rejected'].includes(firstTitleState);
  html=(afterSend?user(firstTitlePrompt):'')+(firstTitleState==='stopped'?'<p role="status">已停止</p>':firstTitleState==='rejected'?'<p role="alert">发送失败，草稿已保留。</p>':'')+
   `<div class="title-editor"><label>演示状态 <select id="first-title-mode"><option value="new">发送前</option><option value="accepted">已接收，未回复</option><option value="rejected">发送被拒</option><option value="stopped">回复前停止</option><option value="pending">历史待补齐</option><option value="backfilled">历史已补齐</option><option value="manual">保留手动标题</option></select></label></div>`;
 }
 else if(scenario==='approval-channel'){setTitle('三个 CLI 分别生成随机数');html=user('调用三个 CLI 分别生成随机数。')+process(agent('codex','生成随机数','已完成','RESULT=12','codex')+agent('grok','生成随机数','执行失败','审批通知通道未建立，操作未执行。','grok'),'已工作 18 秒')+result('<p>Codex 返回 12。</p><p>Grok 需要人工审批，但审批通知未送达，操作未执行。请检查审批通道后重新发起；这次没有记录为你拒绝。</p>');}
 else if(scenario==='server-denied'){setTitle('核对服务器 Docker 状态');html=user('检查演示主机的 Docker 容器状态。')+result('<p>你拒绝了这条服务器操作，命令未执行。</p>');}
 else if(scenario==='server-cancelled'||scenario==='server-dispatched-stop'){setTitle('核对服务器 Docker 状态');const dispatched=scenario==='server-dispatched-stop';html=user('检查演示主机的 Docker 容器状态。')+serverCancellation(dispatched)+result(dispatched?'<p>本次调用已结束等待；原命令已派发，尚未取得最终执行结果。请核对原审批记录，勿重放该请求。</p>':'<p>本次服务器请求已取消，原命令未执行。</p>');}
 else if(scenario.startsWith('server-')){setTitle('核对服务器 Docker 状态');html=user('检查演示主机的 Docker 容器状态。');if(scenario==='server-pending'){html+=serverApprovalCard();}else{const output=scenario==='server-result'?'web Up 2 hours\nworker Up 2 hours':scenario==='server-error'?'permission denied while trying to connect to the Docker daemon socket':'授权已撤销；本条命令未执行。';html+=process(agent('codex','检查 Docker 容器',scenario==='server-result'?'已完成':scenario==='server-error'?'执行失败':'未执行',output,'codex'),'已工作 24 秒')+result(scenario==='server-result'?'<p>查询完成：web 和 worker 均在运行，已持续约 2 小时。</p><p>原审批请求的命令退出码为 0，结果已回到当前会话。</p>':scenario==='server-error'?'<p>Docker 查询失败，退出码 1：当前用户无权访问 Docker 守护进程。没有取得容器状态。</p>':'<p>服务器授权在执行前已撤销，本条命令未执行。恢复授权后需要重新发起请求。</p>')+`<details class="raw"><summary>本次审批执行结果 ${arrow}</summary><pre tabindex="0" aria-label="服务器执行结果">${output}\n退出码：${scenario==='server-result'?'0':scenario==='server-error'?'1':'未执行'}</pre></details>`;}}
 else if(scenario==='fallback'){html=user('请三个 CLI 各生成一张图片并交付。')+process(agent('claude','生成玄武湖图片','已完成','已调用平台 generate_image，图片已核验。','claude')+agent('grok','生成玄武湖图片','执行失败','供应商返回连接错误。','grok'),'已工作 42 秒')+result('<p>已取得并核验 Claude Code 生成的 1 张图片；Grok 因供应商连接错误未生成图片。</p><p>主会话最终整理失败：模型服务暂时不可用。可查看下方已确认的图片；其余交付尚未完成。</p>')+artifact();}
 else if(scenario==='models'){setTitle('切换模型与思考等级');html=user('切换模型后，保留每个模型上次选择的思考等级。')+result('<p>模型 A 记住 High，模型 B 记住 Low。切回各模型时恢复自己的档位。</p><p>在下方打开模型菜单，可以连续切换并调整。点击外部关闭；菜单内选择不关闭。</p>');}
 else if(scenario==='logos'){setTitle('核对并行子任务');html=user('调用三个 CLI 子智能体，并显示各自身份。')+process(agent('codex','核对需求','派发中')+agent('claude','检查代码','启动失败','CLI 配置不可用，尚未启动。')+agent('grok','复核结果','运行中','', 'grok')+agent(null,'旧运行记录','身份未知')+agent('grok','身份差异示例','执行失败','请求目标与实际执行器不符。','codex'))+result('<p>派发目标已明确时即使用对应标志；执行状态单独显示，不把 Logo 当作启动成功证明。</p>');}
  else if(scenario.startsWith('artifact')){
   const states={artifact:'ready','artifact-history':'history','artifact-stopped':'stopped','artifact-loading':'loading','artifact-unavailable':'unavailable','artifact-denied':'unavailable'};
   const state=states[scenario]||'ready';
   html=user('用平台生图工具生成一张玄武湖风景图，并在当前会话中预览。')+process(agent('claude','生成玄武湖图片','已完成','已调用平台 generate_image，图片已核验。','claude'),'已工作 42 秒');
   if(state==='stopped') html+=result('<p>图片已生成并保留在本轮；后续辅助流程已停止，不影响已确认产物。</p>');
   else if(state==='history') html+=result('<p>重新打开历史会话后，按 artifactRef 恢复同一张图片，不重新生成。</p>');
   else if(state==='loading') html+=result('<p>图片正在读取，先显示占位，不把路径当作图片。</p>');
   else if(state==='unavailable') html+=result('<p>图片不可用：受管文件已过期或读取被拒绝。不会暴露内部路径，也不会自动重生。</p>');
   else html+=result('<p>已生成玄武湖风景图。图片直接显示在当前会话中。</p>');
   html+=artifact();
  }
 else{html=user('查看完整执行结果和原始输出。')+process(agent('codex','核对项目资料','已完成','检查完成。','codex'),'已工作 25 秒')+result('<p>已核对项目资料；以下为合成长文和原始输出，保持独立滚动。</p>')+`<pre class="long-evidence" tabindex="0" aria-label="嵌套证据输出">${Array.from({length:45},(_,i)=>`证据 ${i+1}：项目文件校验通过；该段为合成测试正文。`).join('\n')}</pre>`+Array.from({length:24},(_,i)=>`<p>合成正文 ${i+1}：主会话负责收集结果与核验交付，滚动不会重建正文或清空输入草稿。</p>`).join('');}
 el('messages').innerHTML=html;el('messages').scrollTop=0;
 if(!['title-first','title-sidecar'].includes(scenario)){
  el('history-title').hidden=false;
  el('title-many-rows').replaceChildren();
  el('title-drawer').setAttribute('aria-expanded','false');
 }
 el('title-drawer').hidden=!['title-first','title-sidecar'].includes(scenario);
 el('title-many').hidden=!['title-first','title-sidecar'].includes(scenario);
 document.querySelector('.workspace').dataset.titleReview=String(['title-first','title-sidecar'].includes(scenario));
 const sidecarMode=el('sidecar-title-mode');
 if(sidecarMode){
  sidecarMode.value=sidecarTitleState;
  sidecarMode.addEventListener('change',()=>{sidecarTitleState=sidecarMode.value;render();});
  el('sidecar-late-title').addEventListener('click',()=>{if(sidecarTitleState==='fallback'){sidecarTitleState='generated';setTitle('优化跨项目历史会话加载');sidecarMode.value='generated';}});
 }
 const titleMode=el('first-title-mode');
 if(titleMode){
  titleMode.value=firstTitleState;
  titleMode.addEventListener('change',()=>{firstTitleState=titleMode.value;render();});
 }
 const slot=el('approval-slot');slot.replaceChildren();
 const cards=[...el('messages').querySelectorAll('.approval-inline')];
 const pendingCards=cards.filter(n=>!n.dataset.approvalCli||concurrentDecisions[n.dataset.approvalCli]==='pending');
 cards.forEach(n=>n.remove());
 if(pendingCards.length){
  const card=pendingCards[0];
  if(pendingCards.length>1){const count=document.createElement('span');count.className='approval-count';count.textContent=`共 ${pendingCards.length} 项待审 · 逐项决定`;card.querySelector('header').append(count);}
  const stop=document.createElement('button');stop.id='stop-approval';stop.className='secondary';stop.textContent='停止任务';card.querySelector('footer').prepend(stop);slot.append(card);
 }
 const wasWaiting=!el('conversation-input').hidden;
 if(pendingCards.length&&wasWaiting){const draft=el('draft');savedDraft={start:draft.selectionStart,end:draft.selectionEnd,direction:draft.selectionDirection,focused:document.activeElement===draft};}
 slot.hidden=!pendingCards.length;el('conversation-input').hidden=Boolean(pendingCards.length);
 if(!pendingCards.length&&savedDraft){el('draft').setSelectionRange(savedDraft.start,savedDraft.end,savedDraft.direction);if(savedDraft.focused)el('draft').focus({preventScroll:true});savedDraft=null;}
 el('stop-approval')?.addEventListener('click',()=>{el('scenario').value='stopped';render();});
 el('allow')?.addEventListener('click',()=>submitDecision(()=>{el('scenario').value='complete';render();}));el('deny')?.addEventListener('click',()=>submitDecision(()=>{el('scenario').value='denied';render();}));
 el('approval-slot').querySelectorAll('[data-approval-answer]').forEach(b=>b.addEventListener('click',()=>submitDecision(()=>{concurrentDecisions[b.dataset.cli]=b.dataset.approvalAnswer==='allowOnce'?'allowed':'denied';render();})));
 el('switch-background')?.addEventListener('click',()=>{backgroundAway=true;render();});el('locate-approval')?.addEventListener('click',()=>{backgroundAway=false;render();});
 el('server-allow')?.addEventListener('click',()=>submitDecision(()=>{el('scenario').value='server-result';render();}));el('server-deny')?.addEventListener('click',()=>submitDecision(()=>{el('scenario').value='server-denied';render();}));
 if(scenario==='title'&&manualTitle){el('title-input').value=manualTitleText;setTitle(manualTitleText);}
 el('save-title')?.addEventListener('click',()=>{const t=el('title-input').value.trim();if(t){manualTitle=true;manualTitleText=t;setTitle(t);}});el('late-title')?.addEventListener('click',()=>{if(!manualTitle){setTitle('三个 CLI 分别生成图片');el('title-state').textContent='摘要已生成；用户原消息全文保持。';}});el('title-mode')?.addEventListener('change',()=>{if(!manualTitle){const pending=el('title-mode').value!=='ready';setTitle(pending?'待生成任务标题':'三个 CLI 分别生成图片');el('title-state').textContent=el('title-mode').value==='failed'?'自动标题保存失败，保留“待生成任务标题”；不阻塞答复，也不截取错误正文。':'手动保存的名称优先；首轮失败且没有可靠摘要时保留“待生成任务标题”，不截取错误正文。';}});
 el('preview-artifact')?.addEventListener('click',()=>{el('artifact-large').innerHTML=landscape;el('artifact-modal').showModal();});el('export-artifact')?.addEventListener('click',()=>{el('artifact-state').textContent=scenario==='artifact-denied'?'未导出：目标不属于当前项目；原图片仍可查看。':'已导出到本项目 images/玄武湖风景图.png；没有覆盖既有文件。';});
 if(scenario==='models')openPopup();else closePopup(false);
}
function effectiveEffort(model){if(modelCase==='empty'&&model.id==='a')return null;const value=remembered[model.key];return levels.includes(value)?value:model.defaultEffort;}
function saveEffort(value){if(modelCase==='save-failed'){modelFeedback='思考等级保存失败，仍使用上次保存的档位；请重试。';renderModels();return;}const model=models.find(m=>m.id===current);remembered[model.key]=value;modelFeedback='';renderModels();}
function renderModels(){
 const query=el('model-search').value.trim().toLowerCase();
 el('providers').innerHTML=providers.map((p,i)=>`<button class="provider-row ${i===currentProvider?'selected':''}" data-provider="${i}"><span>${p.name}</span><span class="count">${p.count}</span></button>`).join('');
 el('models').innerHTML=models.filter(m=>m.provider===currentProvider&&m.name.toLowerCase().includes(query)).map(m=>`<button class="model-row ${m.id===current?'selected':''}" data-model="${m.id}" ${modelCase==='disabled'&&m.id==='a'?'disabled':''}><span class="model-name">${m.name}${modelCase==='disabled'&&m.id==='a'?'（已停用）':''}</span><span class="model-caps"><span>128k</span><span aria-label="支持视觉">◉</span><span aria-label="支持思考">✦</span></span></button>`).join('')||'<p class="muted">没有匹配模型</p>';
 const selected=models.find(m=>m.id===current),effort=effectiveEffort(selected),disabled=modelCase==='disabled'&&current==='a',unavailable=disabled||!effort;
 el('model-label').textContent=`${providers[selected.provider].name} · ${selected.name}`;el('effort-label').textContent=effort||'需重选';el('popup-choice').textContent=`${selected.name} · ${effort||'需重选'}`;el('level-value').textContent=effort||'无合法档位';el('effort-range').value=Math.max(0,levels.indexOf(effort));el('effort-range').disabled=unavailable;el('levels').innerHTML=levels.map(k=>`<button class="${k===effort?'selected':''}" data-effort="${k}" aria-pressed="${k===effort}" ${unavailable?'disabled':''}>${k}</button>`).join('');
 el('model-feedback').textContent=modelFeedback||(disabled?'当前选定模型已停用，请重新选择；不会静默切换模型。':!effort?'当前模型没有有效思考档位，请重新选择模型。':modelCase==='invalid'&&current==='a'&&!levels.includes(remembered[selected.key])?'上次档位已失效，已使用目标模型配置的默认等级。':'');el('model-feedback').hidden=!el('model-feedback').textContent;el('model-feedback').classList.toggle('error',unavailable||Boolean(modelFeedback));el('model-popup').querySelector('.model-level').dataset.unavailable=String(unavailable);document.querySelector('.send').disabled=unavailable;
 el('providers').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{currentProvider=Number(b.dataset.provider);renderModels();}));el('models').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{current=b.dataset.model;modelFeedback='';renderModels();}));el('levels').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>saveEffort(b.dataset.effort)));
}
function openPopup(){popupOpen=true;el('model-popup').hidden=false;el('model-trigger').setAttribute('aria-expanded','true');renderModels();}
function closePopup(focus=false){popupOpen=false;el('model-popup').hidden=true;el('model-trigger').setAttribute('aria-expanded','false');if(focus)el('model-trigger').focus({preventScroll:true});}
function visibleModal(){return [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(n=>(!(n instanceof HTMLDialogElement)||n.open)&&n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');}
el('model-trigger').addEventListener('click',()=>popupOpen?closePopup(true):openPopup());el('model-close').addEventListener('click',()=>closePopup(true));el('model-search').addEventListener('input',renderModels);el('effort-range').addEventListener('input',e=>saveEffort(levels[Number(e.target.value)]));
function setModelCase(value){modelCase=value;current='a';currentProvider=0;modelFeedback='';el('model-search').value='';if(value==='fresh')delete remembered['provider-0:model-a'];else remembered['provider-0:model-a']=value==='invalid'?'Max':'High';renderModels();}
document.addEventListener('pointerdown',e=>{if(popupOpen&&!visibleModal()&&!el('model-popup').contains(e.target)&&!el('model-trigger').contains(e.target))closePopup(false);},true);document.addEventListener('keydown',e=>{if(e.key==='Escape'&&popupOpen&&!visibleModal()){e.preventDefault();closePopup(true);}});
el('artifact-close').addEventListener('click',()=>el('artifact-modal').close());
el('scenario').addEventListener('change',()=>{concurrentDecisions={claude:'pending',grok:'pending'};backgroundAway=false;render();});el('theme').addEventListener('click',()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';el('theme').textContent=dark?'浅色':'深色';});
el('title-drawer').addEventListener('click',()=>{
 const drawer=el('title-drawer');
 drawer.setAttribute('aria-expanded',String(drawer.getAttribute('aria-expanded')!=='true'));
});
el('title-many').addEventListener('click',()=>{
 const list=el('title-many-rows');
 if(list.childElementCount){list.replaceChildren();return;}
 for(let at=1;at<=35;at++){
  const button=document.createElement('button');
  button.className='history-row';button.type='button';button.textContent=`历史会话 ${at}`;
  list.append(button);
 }
});
el('server-cancel-reason').addEventListener('change',()=>{serverCancelReason=el('server-cancel-reason').value;render();});
if(['light','dark'].includes(params.get('theme'))){document.documentElement.dataset.theme=params.get('theme');el('theme').textContent=params.get('theme')==='dark'?'浅色':'深色';}if([...el('scenario').options].some(o=>o.value===params.get('scene')))el('scenario').value=params.get('scene');if(params.has('case'))setModelCase(modelCase);render();
window.cr141Design={version:'UI-CR141-v4',revision:'UI-CR141-v4.1-cancel',setModelCase,toggleRouteProtocol:()=>{routeProtocol=routeProtocol==='OpenAI'?'Anthropic':'OpenAI';renderModels();},getState:()=>({scenario,current,remembered:{...remembered},popupOpen,manualTitle,modelCase,routeProtocol,concurrentDecisions:{...concurrentDecisions},backgroundAway,serverCancelReason})};
