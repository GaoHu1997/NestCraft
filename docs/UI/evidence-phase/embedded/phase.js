/* Offline design fixture. No fetch, IPC, localStorage, process, Task or Story writes. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const escape = v => String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const titles = {
    '042':['成功必须有完整产物与证据','证据记录方法、环境与修订','输入变更使旧证据失效','修复有预算与轮次上限','本地集成串行且受权','集成失败不得推进基线','消费者绑定验证修订','最终差异、安全与人工判断','结构化结果合法且绑定当前','只读阶段审查与真实受检对象','封存候选与真实消费关系','定向返工与原执行者'],
    '043':['批次如实聚合','报告追溯逐 Story 与 AC','技术交付仅到待验收','客观自动验收须预先授权','失败与遗留历史保留','用量未知、估算与仿真分开','报告幂等与修订失效','设计验证与正式验收分开','日志完整性与受权读取','报告封存、对账与文件权威'],
    '055':['逐场景设计与授权覆盖','存量缺口保留有效设计','同条件设计与软件成对证据','视觉失败或未执行不放行','版本变更使旧证据失效','完整义务分母不得缩减','正确验证方法与能力门槛','独立台账结论与未知副作用']
  };
  const obligations = Object.entries(titles).flatMap(([story,rows])=>rows.map((title,i)=>({id:`AC-STORY-${story}-${String(i+1).padStart(2,'0')}`,title,story,method:story==='055'&&i>=2&&i<=4?`visual:DEMO-${i+1}`:story==='042'&&i<3?`command:DEMO-${i+1}`:`manual:DEMO-${story}-${i+1}`})));
  const taskObligations = () => obligations.filter(o => o.story === state.story);
  const packageObligations = () => obligations.filter(o => o.story !== state.story);
  const taskLabel = () => `STORY-${state.story}`;
  const stages = {designGate:['设计就绪审查','审查每项规格是否完整可验证，原行为 AC 另行验证。'],artifactDelivery:['产物验证','引用原执行者已封存候选，独立证据交给原交付门禁重新评估。'],integratedReview:['集成审查','需要真实集成记录、候选验证基线与消费快照。本阶段不执行合并。']};
  const fixtures = {
    ready:'可准备设计快照',missingSource:'来源缺失',sourceDrift:'来源版本漂移',missingSpec:'缺少阶段方法',unauthorized:'独立计划未确认',confirmed:'已确认，待审查',pending:'逐项审查待决定',stagePassed:'阶段通过，原 AC 未运行',failed:'阻断 Finding / 审查失败',blocked:'验证能力不可用',unknown:'结果未知，禁止重放',running:'受信命令执行中',revoking:'撤回后等待停树',revoked:'授权已撤回',expired:'授权已过期',history:'历史证据已失效',artifact:'真实候选绑定演示',commandPassed:'命令证据只读',visual:'动态视觉成对资源',visualIncomplete:'视觉资源缺项',noBaseline:'集成基线不可用',noPermission:'非可信主窗口',loading:'正在读取状态',empty:'尚无受检工作包',error:'状态读取失败'
  };
  const sourceNames=['PRD · 已确认范围','UI · 场景与状态覆盖','Story · 整包原 AC','LLD · 方法与强约束','工作包 · 完整 Feature 处置'];
  const demoHash = n => `sha256:${Number(n).toString(16).padStart(64,'0')}`;
  let state;
  const query = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = query.get('theme') === 'dark' ? 'dark' : 'light';
  const badge=(text,tone='')=>`<span class="badge ${tone}">${escape(text)}</span>`;
  const facts=rows=>rows.map(([key,value])=>`<div><dt>${escape(key)}</dt><dd>${escape(value)}</dd></div>`).join('');
  const button=(id,label,disabled=false,cls='')=>`<button id="${id}" class="${cls}" ${disabled?'disabled':''}>${label}</button>`;
  const isBlocked=()=>['missingSource','sourceDrift','missingSpec','failed','blocked','unknown','revoking','revoked','expired','history','noBaseline','noPermission','loading','empty','error','visualIncomplete'].includes(state.fixture)||state.stage==='integratedReview';
  const status=()=>({ready:['未准备',''],unauthorized:['待确认','warn'],confirmed:['待审查','run'],pending:['待决定','run'],stagePassed:['本阶段通过','ok'],commandPassed:['命令通过 · 待评审','run'],visual:['成对视觉待审','run'],artifact:['待准备验证',''],running:['命令执行中','run'],failed:['审查失败','fail'],unknown:['结果未知','warn'],revoking:['等待停止证明','warn'],revoked:['已撤回','warn'],history:['当前失效','warn'],noPermission:['无操作权限','warn'],loading:['加载中',''],empty:['未选择工作包',''],error:['读取失败','fail'],noBaseline:['集成基线缺失','warn']}[state.fixture]||['阻塞','warn']);
  function load(fixture, stage) {
    if ($('dialog').open) $('dialog').close();
    const picked=stage||(['artifact','commandPassed','visual','visualIncomplete','running','revoking'].includes(fixture)?'artifactDelivery':fixture==='noBaseline'?'integratedReview':'designGate');
    state={story:['visual','visualIncomplete'].includes(fixture)?'055':'042',expires:'2026-11-28T23:59',fixture,stage:picked,plan:['unauthorized','confirmed','pending','stagePassed','commandPassed','visual','visualIncomplete','running','revoking','revoked','expired','history','failed','unknown'].includes(fixture),authorized:['confirmed','pending','stagePassed','commandPassed','visual','visualIncomplete','running'].includes(fixture),started:['pending','stagePassed','commandPassed','visual','visualIncomplete','running','unknown','revoking'].includes(fixture),decisions:{},history:[],selection:null};
    if(fixture==='stagePassed') obligations.filter(o=>o.story===state.story).forEach(o=>state.decisions[o.id]='passed');
    if(fixture==='failed') state.decisions[obligations[0].id]='failed';
    if(fixture==='commandPassed') obligations.filter(o=>o.story===state.story&&o.method.startsWith('command:')).forEach(o=>state.decisions[o.id]='passed');
    if(fixture==='history') state.history.push('RUN-DEMO-OLD · 原阶段 passed；当前设计源已变化，旧证明失效，不可用于当前结论。');
    $('fixture').value=fixture;
    render();
    $('detail').scrollTop=0;
  }
  function render() {
    const [label,tone]=status();
    $('stage-title').textContent=stages[state.stage][0];$('stage-description').textContent=stages[state.stage][1];$('stage-status').innerHTML=badge(label,tone);
    document.querySelectorAll('[data-stage]').forEach(b=>b.toggleAttribute('aria-current',b.dataset.stage===state.stage));
    const notes={missingSource:'缺少 UI 场景源。原 30 项义务仍保留；补齐来源后重新准备，不创建审查。',sourceDrift:'设计源修订由 3 变为 4。旧计划与证据不适用于当前来源，请重新编译确认。',missingSpec:'AC-STORY-055-07 缺少本阶段方法和明确预期。不能确认计划。',failed:'存在未解决的阻断 Finding：规格缺少错误状态。保留失败证据，回到设计细化。',blocked:'当前验证器不能判读必需视觉资源。该项保持阻塞，由合格验证者审查。',unknown:'RUN-DEMO-E20 的结果与副作用未知。等待原运行身份对账，不提供重新运行或新请求重放。',revoking:'独立授权已经持久撤回，正在等待监督器确认原运行树停止。没有停止证明前结果仍不确定。',revoked:'授权已撤回，旧计划不能继续提交或启动。历史证明保留；如需另行审查，重新准备并确认新的计划。',expired:'计划授权已过期。旧授权不会自动转为新计划授权。',history:'来源、方法或任务 guard 变化使历史记录失效。旧 passed 不放行当前计划。',noBaseline:'缺少受信集成记录、真实验证基线和消费快照。INTEGRATED_BASELINE_UNAVAILABLE；不能用任意 HEAD 或占位修订替代。',noPermission:'当前窗口不是受信主窗口。可查看当前受权摘要，确认、提交与撤回均不可用。',loading:'正在读取本阶段的来源、授权与证据，期间不开放写入。',empty:'尚无完整受检工作包。先选择真实来源和工作包，再准备计划。',error:'状态未读取成功。重试只读查询不会重放命令。',visualIncomplete:'动态成对资源缺少软件侧停止图，视觉证明不可通过。完整分母保持 30 项。',running:'受信验证器只执行被冻结的精确命令。人工界面不能替命令签 passed。'};
    $('notice').innerHTML=`<p class="notice ${tone==='fail'?'fail':tone==='warn'?'warn':''}">${escape(notes[state.fixture]||'本页面所有运行、授权、决定和证据为合成情景演示。真实阶段评审、业务验收和发布分别记录。')}</p>`;
    const design=state.stage==='designGate';
    $('subject-badge').textContent=design?'需求 / 设计快照':'原候选产物';
    $('subject').innerHTML=facts(design?[['快照身份','SNAPSHOT-DEMO-03 · 精确来源字节'],['业务产物修订','无 · artifactRevision = null'],['执行者回执','无 · parentWorkerReceipt = null'],['消费基线','无 · consumedBaseline = null']]:[['原产出任务','TASK-DEMO-PRODUCER · Attempt 1 / fence 1'],['封存候选修订','ARTIFACT-DEMO-03 · 已结束 worker 回执'],['原实施计划','PLAN-DEMO-IMPLEMENT-03 · 不替换'],['消费 / 集成基线',state.stage==='integratedReview'?'缺失 · 无真实集成提供者':'原回执：BASELINE-DEMO-02']]);
    $('source-list').innerHTML=sourceNames.map((name,i)=>`<div class="source-item"><strong>${name}${state.fixture==='missingSource'&&i===1?' · 缺失':''}</strong>修订 3 · ${demoHash(i+1)}<p>合成来源指纹；真实服务从完整清单重读精确字节。</p><div class="source-actions"><button data-source="${i}" ${!state.authorized||isBlocked()?'disabled':''}>查看冻结正文</button></div></div>`).join('');
    document.querySelectorAll('[data-source]').forEach(b=>b.onclick=()=>sourceDialog(Number(b.dataset.source)));
    $('package-choice').disabled=state.plan||isBlocked();$('plan-expires').disabled=state.plan||isBlocked();$('plan-expires').value=state.expires;
    $('plan-expires').min='2026-11-28T00:01';$('plan-expires').oninput=()=>{state.expires=$('plan-expires').value;$('prepare').disabled=isBlocked()||state.plan||!$('plan-expires').checkValidity()};
    $('source-count').textContent=state.fixture==='missingSource'?'预期 5 个来源 · 缺失 1 个':state.fixture==='sourceDrift'?'5 个来源 · 1 个版本已变化':'5 个来源 · 情景清单完整';
    $('auth-status').textContent=state.authorized?'独立授权有效':state.fixture==='revoked'||state.fixture==='revoking'?'独立授权已撤回':state.plan?'未获有效确认':'尚未生成计划';
    $('task-identity').textContent=`FEAT-020 · TASK-DEMO-E20 · ${taskLabel()}`;
    $('package-count').textContent=`3 个执行 Story · 整包 ${obligations.length} 项`;
    $('task-count').textContent=`本任务 ${taskLabel()} · ${taskObligations().length} 项可签，其余仅查看`;
    $('plan-facts').innerHTML=facts([['阶段计划',state.plan?'EVIDENCE-PLAN-DEMO-03 · evidenceOnly':'尚未准备'],['确认范围',`${state.stage} · 本任务 ${taskObligations().length} 项 · 整包 ${obligations.length} 项保留`],['权限边界',`仅阶段证据命名空间 · 只授权 ${taskLabel()} · 不写业务源码`],['期限 / 用量',state.authorized?`${state.expires.replace('T',' ')} · 无模型调用，用量未知`:'待单独确认 · 不继承开发授权']]);
    const canStart=state.plan&&state.authorized&&!state.started&&!isBlocked();
    const knownOld=['stagePassed','failed','revoked','expired','history'].includes(state.fixture);
    $('actions').innerHTML=button('prepare','准备阶段计划',isBlocked()||state.started||state.plan,'')+button('confirm','核对并确认计划',!state.plan||state.authorized||isBlocked(),'primary')+button('start',design?'开始逐项审查':'开始复核原证明',!canStart,'primary')+button('revoke','撤回独立授权',!state.plan||['ready','loading','empty','error','noPermission','revoked'].includes(state.fixture),'danger')+(knownOld?button('new-plan','准备新的独立计划'): '')+(state.fixture==='error'?button('retry-query','重试读取'): '');
    $('new-plan')?.addEventListener('click',()=>{const prior=state.fixture;state.history.push(`原计划 DEMO-03 · ${prior}；原授权、运行和证明只读保留，不复用或重置。`);state.plan=false;state.authorized=false;state.started=false;state.decisions={};state.expires='2026-11-29T23:59';state.fixture='ready';render();$('notice').innerHTML='<p class="notice">正在准备新的独立计划。选择当前有效工作包和新的截止时间，重新编译、核对并确认；原计划保留在历史中。未知请求或活动运行不得进入此流程。</p>';});
    $('prepare').onclick=()=>{if(!$('plan-expires').checkValidity())return;state.expires=$('plan-expires').value;state.plan=true;state.fixture='unauthorized';state.history.push('已准备独立阶段计划，尚未执行；没有 Task / 业务产物变化。');render();};
    $('confirm').onclick=confirmDialog;$('start').onclick=()=>{state.started=true;state.fixture='pending';render();};$('revoke').onclick=revokeDialog;
    $('retry-query')?.addEventListener('click',()=>load('ready'));
    const current=taskObligations(), other=packageObligations(), passed=current.filter(o=>state.decisions[o.id]==='passed').length;
    $('coverage').textContent=`工作包 ${obligations.length} 项 · 本任务 ${current.length} 项 · 已决定 ${passed}`;
    $('method-note').textContent=design?'当前任务逐项审查规格、方法和预期；工作包其他 Story 保留完整清单但仅查看，原行为方法独立保留。':'仅导入当前任务的原受信证明；其他 Story 只读，命令、人工、视觉和最终差异不在本窗口重新签署。';
    const row=o=>{const outcome=state.decisions[o.id]||'not-run';const isVisual=!design&&o.method.startsWith('visual:');const action=design?'审查本项':'查看并导入原证明';const viewMissing=state.fixture==='visualIncomplete'&&isVisual;const disabled=!viewMissing&&(!state.started||isBlocked()||state.fixture==='stagePassed'||state.fixture==='running');return `<div class="obligation" data-obligation="${o.id}" data-scope="task"><div><strong>${o.id} · ${o.title}</strong><p>原方法 ${o.method} · 必需${design?' · 阶段方法 human:readiness-'+o.id:''}</p></div><button data-review="${o.id}" ${disabled?'disabled':''}>${action}</button><p class="source-outcome">阶段：${outcome==='passed'?'通过':outcome==='failed'?'失败':outcome==='blocked'?'阻塞':'未决定'} · 原 AC：${design?'行为未运行':outcome==='passed'?'当前情景证据通过':'未验证'}</p></div>`;};
    $('obligations').innerHTML=`<h3 class="ep-scope-title">本任务 · ${taskLabel()} · ${current.length} 项可签</h3>${current.map(row).join('')}<h3 class="ep-scope-title">工作包其他 Story · ${other.length} 项 · 仅查看</h3>${other.map(o=>`<div class="obligation" data-obligation="${o.id}" data-scope="package"><div><strong>${o.id} · ${o.title}</strong><p>原方法 ${o.method} · 必需</p></div><span class="badge">仅查看</span><p class="source-outcome">不在 ${taskLabel()} 本次阶段决定范围，原行为状态未读取。</p></div>`).join('')}`;
    document.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>reviewDialog(current.find(o=>o.id===b.dataset.review)));
    document.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>reviewDialog(obligations.find(o=>o.id===b.dataset.review)));
    $('settle').disabled=!state.started||isBlocked()||state.fixture==='stagePassed'||state.fixture==='running';
    $('settle').onclick=()=>{if(passed!==current.length){state.history.push(`阶段汇总未放行：${passed}/${current.length} 有证明，缺项保持未决定。`);}else{state.fixture='stagePassed';state.history.push(`RUN-DEMO-E20 · 阶段 passed，仅对应 ${taskLabel()}；没有 Story 验收或业务状态写回。`);}render();};
    $('outcome').innerHTML=facts([['本阶段结论',`${label} · ${passed} / ${current.length} 项`],['原行为 AC',design?`0 / ${current.length} 项 · 未运行`:`${passed} / ${current.length} 项 · 仅当前情景证据`],['工作包全集',`${obligations.length} 项 · 其他 ${other.length} 项只读，未纳入本次决定`],['技术交付',design?'未发生':'原交付门禁待独立评估'],['Story 验收 / 发布','未验收 / 未发布'],['用量','未知 · 本阶段未发起模型调用']]);
    $('outcome-note').textContent=design?'设计就绪审查通过只证明规格已审查；原 AC 未运行、Task 未技术结算、Story 未验收。':'阶段证据供原交付门禁独立评估。候选不必先 succeeded 才能验证；当前阶段 passed 不代表用户验收。';
    const history=state.history.length?state.history:['尚无本次阶段决定。历史会保留原 plan、来源、方法、授权和 proof 绑定。',...Array.from({length:5},(_,i)=>`HISTORY-DEMO-${i+1} · 旧情景记录 · 仅追溯，不计当前通过分母`)];
    $('history').innerHTML=history.map(text=>`<li>${escape(text)}</li>`).join('');
  }
  function openDialog(title,caption,content,footer) {$('dialog-title').textContent=title;$('dialog-caption').textContent=caption;$('dialog-main').innerHTML=content;$('dialog-footer').innerHTML=footer;$('dialog').showModal();$('dialog-main').scrollTop=0;}
  function sourceDialog(index){openDialog('查看冻结来源正文',sourceNames[index]+' · 当前授权与精确字节',`<p class="notice">此处演示安全文本预览。正式界面按独立授权重核来源、任务与摘要，失效后拒绝读取。</p><pre class="mono">${escape('# '+sourceNames[index]+'\n\n仅合成设计样例。\n来源版本、完整义务与方法须由真实服务读取。\n<script>不可执行文本</script>')}</pre>`,button('source-close','关闭'));$('source-close').onclick=()=>$('dialog').close();}
  function confirmDialog(){
    const current=taskObligations(), other=packageObligations(), method=o=>state.stage==='designGate'?'human:readiness-'+o.id:o.method;
    openDialog('确认独立阶段计划','合成确认演示 · 只针对当前任务精确范围，不继承实施授权',`<p class="notice">确认当前任务阶段、来源版本、完整工作包义务、当前任务可签方法与期限。其他 Story 仅查看；确认本身不会开始运行。</p><dl class="facts">${facts([['阶段 / 主体',`${state.stage} / ${state.stage==='designGate'?'真实需求设计快照':'原封存候选'}`],['scope / plan',`${demoHash(11)} / ${demoHash(12)}`],['权限','证据命名空间写入；业务写入 false'],['原任务 guard',`TASK-DEMO-E20 · ${taskLabel()} · fence 0 · 当前无活动 writer`]])}</dl><h3>完整来源 · 5 个</h3>${$('source-list').innerHTML.replace(/<div class="source-actions">[\s\S]*?<\/div>/g,'')}<h3>工作包全集 · ${obligations.length} 项</h3><div class="review-subject" id="confirm-obligations"><h4>本任务 · ${taskLabel()} · ${current.length} 项可签</h4>${current.map(o=>`<p data-confirm-scope="task">${o.id} · ${method(o)} · 必需 · 本次授权</p>`).join('')}<h4>其他 Story · ${other.length} 项 · 仅查看</h4>${other.map(o=>`<p data-confirm-scope="package">${o.id} · 原方法 ${o.method} · 必需 · 本次不授权</p>`).join('')}</div><label class="field">独立授权截止时间<input id="expires" type="datetime-local" value="${state.expires}" readonly></label><label class="field">本次独立确认依据<textarea id="confirm-decision" placeholder="记录本次确认的受检范围与决定"></textarea></label><label class="check-label"><input id="consent" type="checkbox"><span>我已核对当前阶段、5 个来源版本、整包 ${obligations.length} 项义务，并仅授权 ${taskLabel()} 的 ${current.length} 项精确阶段检查。</span></label><p class="muted">用量未知；没有模型审查配置，不隐式发起付费调用。所有值均为情景演示。</p>`,button('confirm-submit','确认此独立计划',true,'primary'));
    $('expires').min='2026-11-28T00:01';
    $('confirm-obligations').tabIndex=0;
    $('expires').insertAdjacentHTML('afterend','<small>情景时钟：2026-11-28 00:00（UTC+8）。截止时间已随准备计划冻结，修改须重新准备。</small>');
    const enable=()=>{$('confirm-submit').disabled=!$('consent').checked||!$('confirm-decision').value.trim()||!$('expires').value||!$('expires').checkValidity();};$('consent').onchange=enable;$('expires').oninput=enable;$('confirm-decision').oninput=enable;$('confirm-submit').onclick=()=>{state.authorized=true;state.fixture='confirmed';state.history.push(`AUTH-DEMO-03 · 主窗口情景确认 · 精确 scope / 来源 / ${taskLabel()} ${current.length} 项方法 / 期限已冻结。`);$('dialog').close();render();};
  }
  function revokeDialog(){openDialog('撤回独立授权','撤回先持久化，再等待真实停止证明',`<p class="notice warn">撤回后不再提交新决定。正在执行的命令需监督器确认停树；UI 超时不会产生可重放状态。</p><p>AUTH-DEMO-03 · EVIDENCE-PLAN-DEMO-03</p><label class="field">撤回原因<textarea id="revoke-reason" placeholder="填写本次撤回的原因"></textarea></label>`,button('revoke-submit','确认撤回',true,'danger'));$('revoke-reason').oninput=()=>{$('revoke-submit').disabled=!$('revoke-reason').value.trim();};$('revoke-submit').onclick=()=>{state.authorized=false;state.fixture=state.stage==='artifactDelivery'&&state.started?'revoking':'revoked';state.history.push('AUTH-DEMO-03 · 已撤回；原 plan / proof 保留，不重置旧运行。');$('dialog').close();render();};}
  function reviewDialog(o){
    state.selection=o.id;
    const design=state.stage==='designGate';
    if(!design){
      const proofOutcome=state.fixture==='failed'?'failed':state.fixture==='unknown'?'unknown':state.fixture==='visualIncomplete'?'not-run':'passed';
      const visual=o.method.startsWith('visual:');
      const pairs=visual?['initial','scrolling','stopped'].map((step,i)=>`<h3>${['初始隐藏','实际滚动','停止隐藏'][i]}</h3><div class="resource-pair"><figure><img src="preview-${step}.svg" alt="${step} 设计仿真"><figcaption>设计仿真 · ${demoHash(20+i)}</figcaption></figure><figure>${state.fixture==='visualIncomplete'&&i===2?'<p class="error">软件停止资源缺失</p>':`<img src="preview-${step}.svg" alt="${step} 软件仿真">`}<figcaption>软件仿真 · ${demoHash(30+i)}</figcaption></figure></div>`).join(''):'';
      openDialog('原受信证明 · 只读',o.id+' · '+o.method,`<p class="notice">原证明来自已结束验证器或主窗口受信评审。本窗口只能导入其原ID与结果，不能签署新的命令或视觉通过。</p><dl class="facts">${facts([['精确方法',o.method],['当前绑定',demoHash(12)],['原证明ID','PROOF-DEMO-'+o.id],['原结果',proofOutcome]])}</dl>${pairs}<p class="muted">上述证明与图片均为合成设计样例，不计真实软件验收。原证据损坏、过期或条件不一致时拒绝导入；失败与未知结果保留。</p>`,button('import-proof','导入当前受信证明',state.fixture==='visualIncomplete','primary'));
      $('import-proof').onclick=()=>{state.decisions[o.id]=proofOutcome;state.history.push(o.id+' · 导入原PROOF-DEMO结果 '+proofOutcome);$('dialog').close();render();};return;
    }
    const visual=!design&&o.method.startsWith('visual:');
    const pairHtml=visual?`<p class="notice warn">下方是合成设计 / 软件情景图，展示资源登记结构；不作为真实软件视觉证据。</p><dl class="facts">${facts([['同条件','1280 × 720 / 100% / 浅色 / FIXTURE-DEMO-03'],['源 / 实现版本','UI-DEMO-v3 / SOFTWARE-DEMO-v3']])}</dl>${['initial','scrolling','stopped'].map((step,i)=>`<h3>${['初始隐藏','实际滚动显示','最后滚动 700ms 后隐藏'][i]}</h3><div class="resource-pair"><figure><img src="preview-${step}.svg" alt="${step} 设计情景"><figcaption>设计 · ${step} · ${demoHash(20+i)}</figcaption></figure><figure>${state.fixture==='visualIncomplete'&&i===2?'<p class="error">缺少软件侧停止资源</p>':`<img src="preview-${step}.svg" alt="${step} 软件仿真情景">`}<figcaption>软件情景仿真 · ${step} · ${demoHash(30+i)}</figcaption></figure></div>`).join('')}<label class="check-label"><input id="pair-checked" type="checkbox"><span>已经以同视口、主题、缩放、夹具、环境和版本检查成对资源；动态序列齐全，开放差异为空。（本设计仅演示决定）</span></label>`:'';
    openDialog(visual?'审查成对视觉资源':'逐项规格审查',`${o.id} · ${design?'human:readiness-'+o.id:o.method}`,`<div class="review-subject"><strong>${o.title}</strong><p>原方法：${o.method} · 原义务必需</p><p>本阶段预期：${design?'规格可观察、边界明确、方法和预期足够具体，适用设计场景完整。':'当前冻结方法有对应真实、完整、同绑定证明。'}</p><p>来源与方法：修订 3 · ${demoHash(4)} · 此处情景摘要不替代真实受检正文。</p></div>${pairHtml}<label class="field">实际观察 / 对应证据<textarea id="observation" placeholder="记录核对到的具体来源、状态和差异"></textarea></label><label class="field">本项决定依据<textarea id="decision-reference" placeholder="记录对应范围与决定依据"></textarea></label><label class="field">本项决定<select id="decision"><option value="">待决定</option><option value="passed">通过</option><option value="failed">失败 / 阻断 Finding</option><option value="blocked">验证能力或来源不足，阻塞</option></select></label><p class="muted">受信主体：MAIN-ACTOR-DEMO · 提交后保留 decisionRef / 来源 / 方法 / run 修订。本页仅演示，不写真实证明。</p><p id="review-error" class="error"></p>`,button('review-submit','提交本项决定',true,'primary'));
    const enable=()=>{$('review-submit').disabled=!$('observation').value.trim()||!$('decision-reference').value.trim()||!$('decision').value||(visual&&(!$('pair-checked').checked||state.fixture==='visualIncomplete'));};$('observation').oninput=enable;$('decision-reference').oninput=enable;$('decision').onchange=enable;if(visual)$('pair-checked').onchange=enable;
    $('review-submit').onclick=()=>{const decision=$('decision').value;state.decisions[o.id]=decision;state.history.push(`${o.id} · ${decision} · human 主窗口情景决定 · 原精确方法 ${o.method}`);if(decision==='failed')state.fixture='failed';if(decision==='blocked')state.fixture='blocked';$('dialog').close();render();};
  }
  $('dialog-close').onclick=()=>$('dialog').close();
  $('theme').onclick=()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';$('theme').textContent=dark?'切换浅色':'切换深色';};
  $('fixture').innerHTML=Object.entries(fixtures).map(([key,label])=>`<option value="${key}">${label}</option>`).join('');$('fixture').onchange=()=>load($('fixture').value);
  document.querySelectorAll('[data-stage]').forEach(b=>b.onclick=()=>load(b.dataset.stage==='artifactDelivery'?'artifact':b.dataset.stage==='integratedReview'?'noBaseline':'ready',b.dataset.stage));
  load(query.get('fixture') && fixtures[query.get('fixture')] ? query.get('fixture') : 'ready');
  window.evidenceEmbeddedDesign={load,get:()=>structuredClone(state),obligations:structuredClone(obligations)};
})();
