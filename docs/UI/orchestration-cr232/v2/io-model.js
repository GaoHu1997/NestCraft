/* UI-CR232-v2：纯设计数据合同，不接正式存储／模型／记忆服务。 */
(function (root) {
  const layers = [
    { id:'00-scan', title:'扫描与资料', detail:'入口、范围与来源索引' },
    { id:'10-requirements', title:'需求与规则', detail:'目标、约束与待确认项' },
    { id:'20-review', title:'评审与反馈', detail:'结论、异议与补证要求' },
    { id:'30-designs', title:'设计与方案', detail:'设计决定与版本引用' },
    { id:'40-acceptance', title:'验收与证据', detail:'验收结果及证据位置' },
    { id:'90-handoffs', title:'节点交接', detail:'进度、未决事项与后续入口' }
  ];
  const field = (id,type='string') => ({id,name:id,type,required:true});
  const json = (id,name,alias,fields) => ({id,name,alias,kind:'json',purpose:'intermediate',required:true,fields});
  const doc = (id,name,alias,purpose='intermediate') => ({id,name,alias,kind:'document',purpose,required:true,format:'Markdown',location:purpose==='final'?'project':'run',path:purpose==='final'?'docs/output/'+name:'中间文档/'+name});
  const memory = (id,layers) => ({id,name:'运行分层记忆',alias:'working_memory',kind:'memory',purpose:'handoff',required:true,layers});
  const ref = (nodeId,portId,fieldId) => ({nodeId,portId,...(fieldId?{fieldId}:{})});
  const input = (id,alias,kind,source,options={}) => ({id,alias,kind,sources:[source],required:true,read:kind==='json'?'value':'on_demand',aggregation:'single',...options});
  function fixture(){const graph={nodes:[
    {id:'start',kind:'start',title:'开始',x:396,y:20,inputs:[],ports:[{id:'request',name:'本次任务',alias:'request',kind:'json',purpose:'intermediate',required:true,fields:[field('text')]}]},
    {id:'collect',kind:'task',title:'整理资料与记忆',x:301,y:108,prompt:'整理 {{request}}，生成资料摘要、工作文档与本次运行的记忆索引。',inputs:[input('req','request','json',ref('start','request','text'))],ports:[json('requirements','需求资料','requirements',[field('text')]),doc('discovery','资料整理.md','discovery_note'),memory('context',['00-scan','10-requirements','90-handoffs'])]},
    {id:'analyze',kind:'task',title:'需求分析',x:301,y:254,prompt:'基于 {{requirements}} 分析业务目标与规则。\n按需读取 {{reference_doc}}，通过 {{working_context}} 的索引读取指定层级的来源。\n生成决策数据、内部分析文档与本次运行的分层记忆；未核实信息保留为待确认项。',inputs:[input('req','requirements','json',ref('collect','requirements','text')),input('reference','reference_doc','document',ref('collect','discovery'),{required:false}),input('context','working_context','memory',ref('collect','context'),{layers:['00-scan','90-handoffs']})],ports:[json('decision','分流决策','decision',[field('summary'),field('needs_review','boolean'),field('confidence','number')]),doc('analysis','需求分析过程.md','analysis_note'),memory('context',['10-requirements','90-handoffs'])]},
    {id:'gate',kind:'gateway',title:'是否需要复核',x:393,y:400,inputs:[],ports:[]},
    {id:'deliver',kind:'output',title:'生成交付文档',x:109,y:512,prompt:'根据 {{decision}}、{{analysis_doc}} 与 {{context}} 整理最终交付文档。',inputs:[input('decision','decision','json',ref('analyze','decision')),input('analysis','analysis_doc','document',ref('analyze','analysis')),input('context','context','memory',ref('analyze','context'),{layers:['10-requirements','90-handoffs']})],ports:[doc('report','需求分析报告.md','report','final')]},
    {id:'review',kind:'review',title:'独立复核与补充',x:493,y:512,prompt:'复核 {{analysis_doc}}；按 {{context}} 的索引回读来源并补充待确认内容。',inputs:[input('analysis','analysis_doc','document',ref('analyze','analysis')),input('context','context','memory',ref('analyze','context'),{layers:['10-requirements','90-handoffs']})],ports:[doc('reviewed','复核后需求分析.md','reviewed_report','final'),memory('context',['20-review','90-handoffs'])]},
    {id:'join',kind:'join',title:'合并已激活分支',x:393,y:658,inputs:[input('reports','branch_reports','document',ref('deliver','report'),{aggregation:'collect',sources:[ref('deliver','report'),ref('review','reviewed')],activeOnly:true})],ports:[]},
    {id:'end',kind:'end',title:'结束',x:396,y:742,inputs:[],ports:[]}
  ],edges:[{id:'e1',from:'start',to:'collect'},{id:'e2',from:'collect',to:'analyze'},{id:'e3',from:'analyze',to:'gate'},{id:'e4',from:'gate',to:'deliver',source:ref('analyze','decision','needs_review'),expectedType:'boolean',op:'eq',value:'false'},{id:'e5',from:'gate',to:'review',fallback:true},{id:'e6',from:'deliver',to:'join'},{id:'e7',from:'review',to:'join'},{id:'e8',from:'join',to:'end'}]};
    for(const n of graph.nodes)for(const i of n.inputs)if(i.aggregation==='single')i.expectedType=resolve(graph,i.sources[0])?.type;
    return graph;
  }
  function upstream(graph,id,seen=new Set()){for(const e of graph.edges.filter(e=>e.to===id)){if(!seen.has(e.from)){seen.add(e.from);upstream(graph,e.from,seen);}}return seen;}
  function resolve(graph,source){if(!source)return null;const node=graph.nodes.find(n=>n.id===source.nodeId);const port=node?.ports.find(p=>p.id===source.portId);if(!port)return null;const field=source.fieldId?port.fields?.find(f=>f.id===source.fieldId):null;if(source.fieldId&&!field)return null;return {node,port,field,type:field?.type||port.kind,path:[node.id,port.alias,field?.name].filter(Boolean).join('.')};}
  function sources(graph,id){return [...upstream(graph,id)].flatMap(nodeId=>{const node=graph.nodes.find(n=>n.id===nodeId);return(node?.ports||[]).flatMap(port=>[{ref:ref(nodeId,port.id),...resolve(graph,ref(nodeId,port.id))},...(port.kind==='json'?(port.fields||[]).map(f=>({ref:ref(nodeId,port.id,f.id),...resolve(graph,ref(nodeId,port.id,f.id))})):[])]);});}
  function validate(graph){const issues=[];const issue=(nodeId,message)=>issues.push({nodeId,message});const nodes=graph.nodes;
    if(nodes.filter(n=>n.kind==='start').length!==1)issue('start','流程需要且只能有一个开始节点');
    if(nodes.filter(n=>n.kind==='end').length!==1)issue('end','流程需要且只能有一个结束节点');
    for(const n of nodes){const reachable=upstream(graph,n.id),aliases=new Set();
      if(n.kind!=='start'&&!graph.edges.some(e=>e.to===n.id))issue(n.id,'缺少上游连线');
      if(n.kind!=='end'&&!graph.edges.some(e=>e.from===n.id))issue(n.id,'缺少下游连线');
      for(const i of n.inputs||[]){if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(i.alias)||aliases.has(i.alias))issue(n.id,'输入变量名无效或重复');aliases.add(i.alias);
        if(!i.sources?.length)issue(n.id,'输入未绑定来源：'+i.alias);
        if(i.aggregation==='single'&&i.sources.length!==1)issue(n.id,'单来源输入只能绑定一个来源');
        for(const s of i.sources||[]){const r=resolve(graph,s);if(!r||!reachable.has(s.nodeId)){issue(n.id,'输入来源失效或不属于可达上游：'+i.alias);continue;}if(i.kind!==r.port.kind)issue(n.id,'输入类型与上游输出不匹配：'+i.alias);if(i.expectedType&&i.expectedType!==r.type)issue(n.id,'字段类型已变化：'+i.alias);if(i.kind==='memory'&&(!i.layers?.length||i.layers.some(l=>!r.port.layers.includes(l))))issue(n.id,'记忆层选择为空或不在上游声明范围：'+i.alias);}
      }
      const portAliases=new Set();for(const p of n.ports||[]){if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p.alias)||portAliases.has(p.alias))issue(n.id,'输出引用名无效或重复');portAliases.add(p.alias);
        if(p.kind==='memory'&&(p.purpose!=='handoff'||!p.layers.length||p.layers.some(l=>!layers.some(x=>x.id===l))))issue(n.id,'运行记忆必须保留为本次运行交接，并至少选择一个已定义层');
        if(p.kind==='document'){const normalized=String(p.path||'').split(String.fromCharCode(92)).join('/');if(!normalized.trim()||normalized.startsWith('/')||normalized.includes(':')||normalized.split('/').includes('..'))issue(n.id,'文档位置必须是所选范围内的相对路径');}
        const seen=new Set();for(const f of p.fields||[]){if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(f.name)||seen.has(f.name))issue(n.id,'JSON字段名称无效或重复');seen.add(f.name);}
      }
      if(n.kind==='gateway'&&graph.edges.filter(e=>e.from===n.id&&e.fallback).length!==1)issue(n.id,'条件网关必须有且仅有一条默认分支');
    }
    for(const e of graph.edges){if(!nodes.some(n=>n.id===e.from)||!nodes.some(n=>n.id===e.to)){issue(e.to,'存在悬空连线');continue;}if(nodes.find(n=>n.id===e.from).kind==='gateway'&&!e.fallback){const r=resolve(graph,e.source);if(!r||!upstream(graph,e.from).has(e.source.nodeId)||!r.field||!['boolean','number','string'].includes(r.type)){issue(e.from,'条件必须引用可达上游的JSON标量字段');continue;}if(e.expectedType!==r.type)issue(e.from,'条件字段类型已变化，请重新确认比较值');if((r.type==='boolean'&&!['true','false'].includes(e.value))||(r.type==='number'&&(e.value.trim()===''||!Number.isFinite(Number(e.value)))))issue(e.from,'条件值与字段类型不匹配');if((e.op==='gte'&&r.type!=='number')||(e.op==='contains'&&r.type!=='string'))issue(e.from,'比较方式不支持当前字段类型');}}
    const visiting=new Set(),visited=new Set();function walk(id){if(visiting.has(id)){issue(id,'普通依赖不允许形成环');return;}if(visited.has(id))return;visiting.add(id);graph.edges.filter(e=>e.from===id).forEach(e=>walk(e.to));visiting.delete(id);visited.add(id);}nodes.forEach(n=>walk(n.id));
    const start=nodes.find(n=>n.kind==='start'),end=nodes.find(n=>n.kind==='end');if(start&&end){const ancestors=upstream(graph,end.id);for(const n of nodes){if(n.id!==start.id&&!upstream(graph,n.id).has(start.id))issue(n.id,'无法从开始到达');if(n.id!==end.id&&!ancestors.has(n.id))issue(n.id,'无法到达结束');}}
    return issues;
  }
  function consumers(graph,nodeId,portId){return graph.nodes.flatMap(n=>(n.inputs||[]).filter(i=>i.sources.some(s=>s.nodeId===nodeId&&s.portId===portId)).map(i=>({node:n,input:i})));}
  root.FlowIO={layers,fixture,upstream,resolve,sources,validate,consumers,ref};
})(globalThis);
