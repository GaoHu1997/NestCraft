(() => {
  const legacy = window.RefactorAssessment;
  const escapeHtml = value => String(value ?? '').replace(/[&<>]/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[character]));
  const titles={baseline:'业务范围与流程基线',design:'流程设计分析',defects:'业务结果与异常闭环分析',merge:'业务根因汇总与定向补充',report:'完整报告组装与受管保存',decision:'是否结束定向补充'};
  const headings=['执行摘要','范围、依据与方法','核心业务流程地图','重大业务流程与规则问题','优化方向、备选与风险','推进顺序与业务验收','未核范围、待核实与争议','证据索引与技术附录','版本、补充记录与报告评分'];
  function create(task, makeNode) {
    const flow=legacy.create(task,makeNode);
    flow.templateVersion=2;
    flow.nodes=flow.nodes.filter(spec=>spec.id!=='review');
    const common='只读同一冻结基线。以业务流程、规则、职责和交接闭环为主，代码仅为证据。某方法死锁、索引或类大小不得独立列主问题。写清业务目标、场景、预期依据、影响、根因、反证、备选风险与业务验收；未知规则明确待确认。';
    for(const spec of flow.nodes){spec.assessmentVersion=2;spec.title=titles[spec.id]||spec.title;spec.prompt=common;}
    const report=flow.nodes.find(spec=>spec.id==='report');
    report.output='业务流程重大问题评估报告.md';
    report.deliverables=[{name:report.output,type:'Markdown报告',storage:'managed',location:'reports/refactor-assessment/{runId}/{reportVersion}/业务流程重大问题评估报告.md',purpose:'final',required:true}];
    report.prompt='宿主组装九章报告，保存到应用数据目录的运行受管产物根并回读。先报告后评分，文件失败保留正文和原因；不写源码或需求。';
    flow.nodes.splice(flow.nodes.indexOf(report)+1,0,{...report,id:'score',title:'报告评分（非阻断）',deliverables:[],output:'报告评分或未评分原因',prompt:'对已交付报告按30/25/20/15/10分项评分，无及格门槛；失败不撤回报告。'});
    const decision=flow.nodes.find(spec=>spec.id==='decision');decision.reviewNode='score';decision.maxReturns=2;
    flow.edges=[['start','baseline'],['baseline','design'],['baseline','defects'],['design','merge'],['defects','merge'],['merge','report'],['report','score'],['score','decision'],['decision','end']].map(([from,to])=>({from,to,label:from==='decision'?'继续交付':'',type:'normal'}));
    flow.edges.push({from:'decision',to:'merge',label:'有新材料可补 · 最多两轮',type:'return'});
    return flow;
  }
  function config(spec){
    if(spec.assessmentVersion!==2)return legacy.config(spec);
    if(spec.kind==='start')return '<p class="note">refactor-assessment@2 · 手动运行，源码只读。先交完整受管报告再非阻断评分。旧模板和历史不自动覆盖。</p>';
    if(spec.kind==='end')return '<p class="note">报告、版本、实际位置、覆盖与评分在结果清单可见。失败或停止结算现得结果，文件失败保留正文，不伪造回执。</p><a href="../仿真原型UI.html?design=refactor-report-cr230" target="_blank">查看报告与完整交付状态设计</a>';
    if(spec.kind==='decision')return '<div class="field"><label>判断依据</label><input readonly value="宿主定向补充决策（非分数门槛）"></div><p class="note">无可补材料、无新进展或已达三版则结束；仅授权冻结路径内的具体缺口最多补充两次。低分与未评分均不阻断报告。</p>';
    return '<p class="note">UI-CR230-v2 · 先报告后评分，源码只读。'+(spec.kind==='decision'?'仅明确可补缺口且有新进展时退回，最多两轮；低分不触发。':'')+'</p>'+['prompt','input','reference','output'].map(key=>'<div class="field"><label>'+({prompt:'提示词',input:'输入资料',reference:'参考信息',output:'输出结果'}[key])+'</label><textarea data-field="'+key+'">'+escapeHtml(spec[key]||'')+'</textarea></div>').join('');
  }
  function result(spec,run){return spec.id==='score'?'报告评分：48/100（合成），分项18/30、10/25、8/20、7/15、5/10。无通过门槛，低分仍交付。':'业务流程重大问题评估报告（仅合成演示，不是真实发现）\n\n'+headings.map((heading,index)=>(index+1)+'. '+heading+'\n'+(run?.fixture==='blocked'?'无可读材料，未能分析；请补充授权业务规则与源码。不据空清单报无问题。':index===3?'合成情景：份额登记流程缺少统一的确认与更正闭环。先澄清业务完成定义、唯一裁决职责与更正交接，再判断是否需改造，不以代码死锁替代业务结论。':'部分覆盖，规则、反证与证据待确认；不虚构运行或验收。')).join('\n\n');}
  window.RefactorAssessment=Object.freeze({...legacy,create,config,result});
})();
