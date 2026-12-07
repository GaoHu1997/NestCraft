/* 合成设计：推进按钮模拟 runtime 自动动作，不连接 IPC 或模型。 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fixtures=['recovery_loop','recovery_exhausted','recovery_limit','recovery_restore','recovery_source_changed'];
  const names=['报告修正 → 返工 → 第二轮复验','报告修正额度耗尽','第三轮仍有问题','重启后从检查点恢复','源码代已变化'];
  const phases={
    auditing:['核对源码','正在收齐本轮报告','已封存 2／3 个分区；剩余分区仍在核对。'],
    repair:['修正报告','第 1／2 次报告修正','宿主将精确错误和原件交给当前 CLI，在同一工作目录修正。'],
    repaired:['收齐报告','报告已修正，继续本轮','当前分区通过格式与证据校验；最后一个分区尚未封存，暂不派发返工。'],
    roundsealed:['本轮汇总','第 1 轮全部问题已封存','3／3 分区及跨区核对完成，汇总两项业务问题。'],
    rework:['上游返工','正在处理本轮全部问题','运行时已一次派发 R04 与 R07，复用未受影响的产物。'],
    candidate:['新候选','新修订已入库，等待复验','两项上游回执已收齐。原问题暂未关闭，由下一轮独立核对。'],
    rechecking:['再次验收','第 2／3 轮 · 核对旧问题与新遗漏','绑定候选修订 2；完整复验当前源码范围，未沿用旧通过结论。'],
    passed:['源码验收完成','第 2 轮源码验收通过','旧问题均有处理回执并经独立核对，全轮未再发现问题。下一步是独立语义评审。'],
    exhausted:['停止','报告修正额度耗尽','2／2 次产物修正仍未通过，本轮已立即结算为不完整。候选及原件保留。'],
    limit:['停止','第 3 轮仍有问题 · 未通过','业务验收三轮已用完，保留最后候选及未解决问题，不再自动增加轮次。'],
    restored:['恢复核对','重启后恢复同一轮','检查点保存第 1 轮、修正 1／2、已封存分区与候选身份。先核对原写者退出。'],
    drift:['停止','冻结源码代已失效','本轮停止写入。查看旧候选与证据；使用新源码需重新准备计划并确认发送范围。'],
    cancelled:['已取消','取消请求已结算','当前写者已退出；不再修正或返工。原候选、报告和运行记录保留。'],
  };
  const issues=[
    {id:'ISS-DEMO-01',title:'取消后保留当前编辑草稿',producer:'R04 → R07',story:'STORY-DEMO-002',evidence:'src/demo/workspace.ts:21–36'},
    {id:'ISS-DEMO-02',title:'补全符号跳转的多目标选择',producer:'R07',story:'STORY-DEMO-003',evidence:'src/demo/navigation.ts:12–28'},
  ];
  let state;
  function reset(fixture){state={fixture,phase:fixture==='recovery_exhausted'?'exhausted':fixture==='recovery_limit'?'limit':fixture==='recovery_restore'?'restored':fixture==='recovery_source_changed'?'drift':'auditing',history:['冻结源码 DEMO-SNAPSHOT-01，候选修订 1 已入库。'],note:'',showHistory:false};}
  const round=()=>state.phase==='limit'?3:['rechecking','passed'].includes(state.phase)?2:1;
  const repairNo=()=>state.phase==='auditing'?0:state.phase==='exhausted'?2:1;
  const hasIssues=()=>['roundsealed','rework','candidate','rechecking','passed','limit'].includes(state.phase);
  const hasNewCandidate=()=>['candidate','rechecking','passed','limit'].includes(state.phase);
  function setPhase(phase,event){state.phase=phase;state.history.push(event);render();}
  function next(){
    const transitions={
      auditing:['repair','分区 B 原件已封存。发现 JSON 引号及行号错误，启动第 1 次产物修正。'],
      repair:['repaired','当前 CLI 修正报告；宿主校验成功，原件与修正版均可查。'],
      repaired:['roundsealed','剩余分区与跨区核对完成，一次封存两项业务问题。'],
      roundsealed:['rework','幂等创建一份返工计划 PLAN-DEMO-01，包含全部两个 issueId。'],
      rework:['candidate','责任节点回执收齐，结构与证据重验通过，候选修订 2 已入库。'],
      candidate:['rechecking','开始第 2 轮；原 issueId 和逐项回执传入，问题尚未关闭。'],
      rechecking:['passed','第二轮核对全部范围与旧问题，通过后关闭两项问题。'],
      restored:['repair','原写者已退出，恢复原轮及剩余预算；两个成功分区不重复派发。'],
    };
    if(transitions[state.phase])setPhase(...transitions[state.phase]);
  }
  function markFlow(){
    const node=$('[data-node="R11-ACCEPT"]');if(!node)return;
    node.querySelector('.tag').textContent=phases[state.phase][0];
    node.querySelector('.tag').className=`tag ${state.phase==='passed'?'success':['exhausted','limit','drift'].includes(state.phase)?'danger':'warning'}`;
    for(const id of ['R11','R12']){const tag=$(`[data-node="${id}"] .tag`);if(tag){tag.textContent=state.phase==='passed'?'等待后续核对':'源码验收未放行';tag.className='tag warning';}}
    $('#planStatus').textContent='运行详情 · 合成流程交互';$('#planMeta').textContent='DEMO-RUN-01 · DEMO-SNAPSHOT-01 · 不连接业务接口';$('#startNote').textContent='下方为流程自动推进的设计演示';
  }
  function render(){
    const pane=$('#resultScroll'),scroll=pane.scrollTop;
    const [,title,description]=phases[state.phase];
    const stopped=['passed','exhausted','limit','drift','cancelled'].includes(state.phase);
    const visibleIssues=hasIssues(),newCandidate=hasNewCandidate();
    const phaseIndex=['auditing','repair','repaired','roundsealed','rework','candidate','rechecking','passed'].indexOf(state.phase);
    $('#result').innerHTML=`
      <div class="recovery-demo"><span class="tag">可操作设计 · 合成数据</span><p>“推进演示”模拟运行时自动动作；正式运行无需用户逐步点击。</p><div class="actions"><button class="primary" data-recovery="next" ${stopped?'disabled':''}>${state.phase==='passed'?'本段演示已结束':'推进演示'}</button><button data-recovery="reset">重置演示</button><button data-recovery="cancel" ${stopped?'disabled':''}>取消运行 · 演示</button></div></div>
      <section class="notice ${state.phase==='passed'?'success':['exhausted','limit','drift'].includes(state.phase)?'danger':'warning'}" aria-live="polite"><b>${title}</b><p>${description}</p></section>
      <div class="recovery-counters"><div><span>业务验收</span><b>第 ${round()}／3 轮</b></div><div><span>当前报告修正</span><b>${repairNo()}／2 次</b></div><div><span>当前候选</span><b>修订 ${newCandidate?state.phase==='limit'?3:2:1}</b></div></div>
      <p class="muted">网络失败重试单独记账；修正报告不增加验收轮次，所有调用共用原截止时间和总预算。</p>
      <ol class="recovery-track" aria-label="循环阶段">${['核对源码','修正报告','收齐全轮','汇总问题','上游返工','新候选入库','第二轮复验'].map((v,i)=>`<li class="${i===phaseIndex?'current':i<phaseIndex?'done':''}">${v}</li>`).join('')}</ol>
      <details class="recovery-detail" ${state.phase==='repair'||state.phase==='exhausted'?'open':''}><summary>报告诊断与原件 ${repairNo()?'· 有历史版本':'· 暂无错误'}</summary>${repairNo()?`<p><b>FILE-DEMO-B.json</b> · 当前节点自己的报告，源码与候选保持不变。</p><ul><li>JSON_SYNTAX：第 18 行第 41 列，数值后多余引号。</li><li>EVIDENCE_RANGE：DEMO-E-01 引用 1～64，宿主确认共 63 行。</li></ul><p>修正只纠正输出；不会自动截行或关闭业务问题。</p><button data-recovery="original">查看原件与修正版</button>`:'<p>格式和证据由宿主校验，错误不会作为业务返工问题发送。</p>'}</details>
      <section class="recovery-section"><h3>整轮范围</h3><div class="metric"><span>冻结源码处置</span><b>${['auditing','repair','restored'].includes(state.phase)?'8／12':'12／12'}</b></div><div class="metric"><span>报告及跨区回执</span><b>${['auditing','repair','restored','repaired'].includes(state.phase)?'2／3':'3／3'}</b></div><p>${visibleIssues?'全轮问题已经封存。':'分区未齐或报告无效时，完整返工计划尚未发布。'}</p></section>
      <section class="recovery-section"><h3>本轮问题${visibleIssues?' · 2 项':' · 尚未封存'}</h3>${visibleIssues?issues.map(issue=>`<article class="recovery-issue"><b>${issue.id} · ${issue.title}</b><p>${issue.producer} · ${issue.story}</p><p>证据 ${issue.evidence}</p><span class="tag ${state.phase==='passed'?'success':'warning'}">${state.phase==='passed'?'验收者复核关闭':newCandidate?'上游已回执 · 待验收复核':state.phase==='rework'?'已派发 · 处理中':'待统一派发'}</span></article>`).join(''):'<p>候选可查看。未能解析的原件不计为正式问题清单。</p>'}</section>
      ${visibleIssues?`<details class="recovery-detail" ${state.phase==='rework'?'open':''}><summary>本轮返工计划与逐项回执</summary><p>PLAN-DEMO-01 · 一份计划含本轮全部两个问题，重复响应不会创建第二份。</p><p>${newCandidate?'R04／R07 已返回依据和新产物引用，原问题等待独立复核。':state.phase==='rework'?'R04 正在补证；R07 按依赖等待后改写故事与 AC。':'下一步由运行时一次派发。'}</p></details>`:''}
      <details class="recovery-detail"><summary>候选和历史修订始终可查</summary><div class="candidate-row"><b>修订 1</b><span>1 史诗／3 特性／6 故事</span><button data-recovery="candidate1">查看候选</button></div>${newCandidate?`<div class="candidate-row"><b>修订 ${state.phase==='limit'?3:2}</b><span>1 史诗／3 特性／6 故事</span><button data-recovery="candidate2">查看候选及处理回执</button></div><p>此次补全行为与 AC，条目数量不变；不据此计算相似度。</p>`:''}</details>
      ${state.phase==='limit'?'<div class="notice danger">ISS-DEMO-02 尚未关闭，不自动增加第四轮。</div>':''}
      <details class="recovery-detail" ${state.showHistory?'open':''} id="recoveryHistory"><summary>运行记录 · ${state.history.length} 条</summary><ol>${state.history.map(x=>`<li>${esc(x)}</li>`).join('')}</ol></details>
      <label class="recovery-note" for="recoveryNote">设计评审备注（仅本页草稿）<textarea id="recoveryNote" rows="3">${esc(state.note)}</textarea></label><p class="muted">正式软件尚待同条件对照。此页不会调用模型或修改数据库。</p>`;
    pane.scrollTop=scroll;markFlow();
  }
  globalThis.ReverseRecoveryDesign={matches:fixture=>fixtures.includes(fixture),mount(fixture){if(state?.fixture!==fixture)reset(fixture);render();}};
  document.addEventListener('DOMContentLoaded',()=>{const select=$('#fixture');fixtures.forEach((v,i)=>{if(!select.querySelector(`option[value="${v}"]`))select.add(new Option(names[i],v),i);});select.value=new URLSearchParams(location.search).get('fixture')||'recovery_loop';select.dispatchEvent(new Event('change',{bubbles:true}));});
  document.addEventListener('input',e=>{if(e.target.id==='recoveryNote')state.note=e.target.value;});
  document.addEventListener('toggle',e=>{if(e.target.id==='recoveryHistory')state.showHistory=e.target.open;},true);
  document.addEventListener('click',e=>{
    const button=e.target.closest('[data-recovery]');if(!button||button.disabled)return;
    switch(button.dataset.recovery){
      case 'next':next();break;
      case 'reset':reset(state.fixture);render();break;
      case 'cancel':setPhase('cancelled','用户取消，写者退出后结算，不继续调用。');break;
      default:{let dialog=$('#recoveryRecordDialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='recoveryRecordDialog';document.body.append(dialog);}const original=button.dataset.recovery==='original';dialog.innerHTML=`<header><h2>${original?'报告版本记录':'候选与问题回执'}</h2><button id="recoveryClose" aria-label="关闭记录">×</button></header><div class="dialog-body"><p>合成资料 · 只读</p><p>${original?'原件 v0 保留错误；修正版 v1 通过宿主校验。两版独立封存。':'查看历史不会改变当前候选，上游回执不等于验收者关闭结论。'}</p><pre class="recovery-code">${original?'DEMO-SNAPSHOT-01\nFILE-DEMO-B.json\n原件 v0 → 修正版 v1\nJSON_SYNTAX / EVIDENCE_RANGE':'EPIC-DEMO-001\nFEAT-DEMO-001\nSTORY-DEMO-002 → ISS-DEMO-01\nSTORY-DEMO-003 → ISS-DEMO-02'}</pre></div>`;dialog.querySelector('#recoveryClose').onclick=()=>dialog.close();dialog.showModal();break;}
    }
  });
})();
