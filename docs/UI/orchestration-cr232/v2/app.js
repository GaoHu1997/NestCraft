/* UI-CR232-v2：仅设计交互，全部产物与读取回执均为合成样例。 */
function check(){return FlowIO.validate(draft);}
function save(){const issues=check();if(issues.length){modal('还不能保存',`<div class="save-error" role="alert">${issues.map(x=>esc((node(x.nodeId)?.title||x.nodeId)+'：'+x.message)).join('<br>')}</div><p class="hint">草稿已保留。先修正引用、类型或流程结构，当前生效版本不变。</p>`,'<button data-close>继续修改</button>');return;}if(new URLSearchParams(location.search).get('state')==='save-error'){modal('保存失败','<div class="save-error" role="alert">合成故障：存储暂不可用。草稿、选中节点和生效版本均保持。</div>','<button data-close>返回编辑</button>');return;}saved=clone(draft);rev++;sync();notify('已保存并生效 · v'+rev+'；仅用于后续新运行，既有运行保持冻结版本。');}
$('#save').onclick=save;$('#undo').onclick=undo;$('#redo').onclick=redo;
$('#discard').onclick=()=>modal('放弃未保存的修改？',`<p>将恢复到生效版本 v${rev}。当前图、输入绑定、输出声明与提示词修改将被放弃。</p><p class="hint">不会删除任何实际文件、历史产物或记忆。</p>`,'<button data-close autofocus>继续编辑</button><button class="primary" id="confirmDiscard">放弃修改</button>');
$('#validate').onclick=()=>{const issues=check();notify(issues.length?issues.map(x=>(node(x.nodeId)?.title||x.nodeId)+'：'+x.message).join('；'):'检查通过：流程结构、输入引用、输出结构与记忆层范围有效');};
$('#theme').onclick=()=>document.body.classList.toggle('dark');
$('#search').oninput=event=>document.querySelectorAll('.palette-node').forEach(el=>el.hidden=!el.textContent.includes(event.target.value));
$('#settings').onclick=()=>modal('节点交接规则','<p>本稿采用本次运行内的类型化产物交接：结构化数据、中间／最终文档、运行分层记忆可以同时产出。</p><p class="hint">保持原流程触发、权限、历史版本与重试规则。项目／个人长期记忆由已有独立开关和授权管理，不由本页自动扩展。</p>','<button data-close>关闭</button>');
function optimizedFor(n){return [n.prompt||'完成本节点任务。','【输入】'+n.inputs.map(i=>'{{'+i.alias+'}}：'+kindLabels[i.kind]+(i.kind==='memory'?'，仅选定层级索引＋原件引用':'')).join('；'),'【输出】'+n.ports.map(p=>p.name+'：'+kindLabels[p.kind]+'，'+purposeLabels[p.purpose]+(p.kind==='json'?'；字段 '+p.fields.map(f=>f.name+'('+f.type+')').join('、'):'')).join('；'),'【交接规则】必需输出均通过校验后发布。保留来源与未决事项，不将摘要当成证据；本次工作记忆不写入项目／全局个人层。'].join(String.fromCharCode(10,10));}
function previewHandoff(state='ready'){const n=node(selected.id),mem=n.inputs?.find(i=>i.kind==='memory'),src=mem&&resolve(mem.sources[0]);const statuses={ready:['可供消费','必需输入已校验，消费时冻结版本；正文按需读取。'],missing:['必需输入未产出','阻塞此节点，等待上游产生有效输出；不使用上一轮结果。'],stale:['来源版本失效','保留旧消费记录，提示重新校验；不会自动切到新的尝试。'],denied:['无读取权限','阻塞并说明授权不足；摘要、文件路径和历史缓存均不能绕过。'],skipped:['来源分支未激活','来源记为不适用；仅在已激活分支集合内收集，不把跳过当作已生成。']};const status=statuses[state]||statuses.ready;modal('运行前输入检查 · 合成样例',`<div class="state-tabs">${Object.entries(statuses).map(([v,s])=>`<button data-handoff-state="${v}" class="${v===state?'active':''}">${s[0]}</button>`).join('')}</div><div class="${state==='ready'?'modal-banner':'save-error'}"><b>${status[0]}</b><p>${status[1]}</p></div><div class="receipt-grid"><span>消费节点</span><b>${esc(n.title)}</b><span>来源节点</span><b>${esc(src?.node.title||'上游节点')}</b><span>来源尝试</span><b>尝试 1 · 已验证版本（合成）</b><span>运行范围</span><b>同一次运行</b><span>记忆层</span><b>${esc(layerNames(mem?.layers))||'按绑定声明'}</b><span>读取策略</span><b>先索引，按需回读原件</b></div><p class="hint">仅用于评审状态设计，没有真实运行、文件回读、权限请求或记忆访问。</p>`,'<button data-close>关闭</button>','binding-dialog');}
$('#inspector').addEventListener('click',event=>{const el=event.target;const t=el.closest('[data-tab]');if(t){tab=t.dataset.tab;renderInspector();return;}const input=el.closest('[data-edit-input]');if(input)openInput(input.dataset.editInput);if(el.closest('#addInput'))openInput('');if(el.closest('#addFile'))$('#filePicker').click();if(el.closest('#previewHandoff'))previewHandoff();
 const ep=el.closest('[data-expand-port]');if(ep){expandedPort=expandedPort===ep.dataset.expandPort?'':ep.dataset.expandPort;renderInspector();}
 if(el.closest('#addOutput'))modal('添加节点输出',`<div class="output-type-grid">${Object.entries(kindLabels).map(([kind,label])=>`<button data-new-kind="${kind}"><span class="io-kind ${kind}">${portIcon({kind})}</span><b>${label}</b><small>${kind==='json'?'字段供下游与条件引用':kind==='document'?'可选中间产物或最终交付':kind==='memory'?'本次运行的分层工作记忆':'可引用的完整文本产物'}</small></button>`).join('')}</div>`,'<button data-close>取消</button>');
 if(el.closest('#optimize')){const n=node(selected.id);pendingOptimization=optimizedFor(n);modal('优化提示词',`<p class="opt-description">结合已声明的全部输入与输出生成建议；当前为合成结果，不调用真实模型。</p><div class="compare"><div><h3>当前提示词</h3><pre>${esc(n.prompt)}</pre></div><div class="optimized"><h3>优化建议</h3><pre>${esc(pendingOptimization)}</pre></div></div><div class="modal-banner">采纳只写入草稿，保存流程后才生效。</div>`,'<button data-close>保留原文</button><button class="primary" id="acceptOptimize">采纳到草稿</button>','opt-dialog');}
 const variable=el.closest('[data-insert-variable]');if(variable){const area=$('#prompt'),start=area.selectionStart,end=area.selectionEnd;mutate(()=>{const n=node(selected.id);n.prompt=area.value.slice(0,start)+'{{'+variable.dataset.insertVariable+'}}'+area.value.slice(end);},false);area.value=node(selected.id).prompt;area.focus();}
 if(el.closest('#addField')){mutate(()=>{const p=currentPort();p.fields.push({id:'field_'+Date.now().toString(36),name:'field_'+(p.fields.length+1),type:'string',required:false});});renderInspector();}
 const df=el.closest('[data-delete-field]');if(df){mutate(()=>currentPort().fields=currentPort().fields.filter(f=>f.id!==df.dataset.deleteField));renderInspector();}
 if(el.closest('#deletePort')){const n=node(selected.id),p=currentPort(),uses=FlowIO.consumers(draft,n.id,p.id).length+draft.edges.filter(e=>e.source?.nodeId===n.id&&e.source.portId===p.id).length;modal('删除输出声明？',`<p>${esc(p.name)}${uses?'仍被 '+uses+' 处输入或条件引用，删除后必须修复引用才能保存。':'将从当前草稿移除。'}</p><p class="hint">不会删除实际文件或历史运行记录，可撤销此操作。</p>`,'<button data-close>取消</button><button class="primary" id="confirmDeletePort">删除到草稿</button>');}
 const rf=el.closest('[data-remove-file]');if(rf){mutate(()=>node(selected.id).files.splice(Number(rf.dataset.removeFile),1));renderInspector();}
 const se=el.closest('[data-select-edge]');if(se)select('edge',se.dataset.selectEdge);
 const locate=el.closest('[data-locate-port]');if(locate){const [id,pid]=locate.dataset.locatePort.split('|');tab='outputs';select('node',id);expandedPort=pid;renderInspector();}
 if(el.closest('#deleteNode')){const id=selected.id;mutate(()=>{draft.nodes=draft.nodes.filter(n=>n.id!==id);draft.edges=draft.edges.filter(e=>e.from!==id&&e.to!==id);});selected={type:'node',id:'start'};render();}
 if(el.closest('#deleteEdge')){mutate(()=>draft.edges=draft.edges.filter(e=>e.id!==selected.id));selected={type:'node',id:'gate'};render();}
});
$('#inspector').addEventListener('change',event=>{const el=event.target,n=node(selected.id);if(el.dataset.nodeField){mutate(()=>n[el.dataset.nodeField]=el.value);renderInspector();}
 if(el.dataset.portField){mutate(()=>currentPort()[el.dataset.portField]=el.dataset.portField==='required'?el.value==='true':el.value);renderInspector();}
 if(el.dataset.outputLayer){mutate(()=>{const p=currentPort();p.layers=el.checked?[...p.layers,el.dataset.outputLayer]:p.layers.filter(l=>l!==el.dataset.outputLayer);});renderInspector();}
 if(el.dataset.fieldId){mutate(()=>{const f=currentPort().fields.find(f=>f.id===el.dataset.fieldId);f[el.dataset.fieldKey]=el.type==='checkbox'?el.checked:el.value;});renderInspector();}
 if(el.dataset.edgeField){const edge=draft.edges.find(e=>e.id===selected.id),key=el.dataset.edgeField;mutate(()=>{if(key==='source'){const r=available(edge.from).find(x=>refKey(x.ref)===el.value);edge.source=r?.ref;edge.expectedType=r?.type;edge.op='eq';edge.value=r?.type==='boolean'?'false':r?.type==='number'?'0':'';}else edge[key]=key==='fallback'?el.checked:el.value;});renderInspector();}
});
$('#inspector').addEventListener('input',event=>{const el=event.target;if(el.id==='prompt'){if(!el.dataset.editing){remember();el.dataset.editing='true';}node(selected.id).prompt=el.value;sync();}});
$('#modal').addEventListener('input',event=>{if(event.target.id==='bindingAlias')editingInput.alias=event.target.value;});
$('#modal').addEventListener('change',event=>{const el=event.target;if(el.id==='bindingKind'){editingInput.kind=el.value;editingInput.sources=[];editingInput.layers=el.value==='memory'?[]:undefined;editingInput.read=el.value==='json'?'value':'on_demand';renderBinding();}
 if(el.id==='bindingAggregate'){editingInput.aggregation=el.value;editingInput.activeOnly=el.value!=='single';if(el.value==='single')editingInput.sources=editingInput.sources.slice(0,1);renderBinding();}
 if(el.id==='bindingRequired'){editingInput.required=el.checked;renderBinding();}
 if(el.id==='bindingRead')editingInput.read=el.value;
 if(el.dataset.inputLayer){editingInput.layers=el.checked?[...(editingInput.layers||[]),el.dataset.inputLayer]:(editingInput.layers||[]).filter(l=>l!==el.dataset.inputLayer);}
});
$('#modal').addEventListener('click',event=>{const el=event.target;if(el.closest('[data-close]'))$('#modal').close();
 if(el.closest('#confirmDiscard')){draft=clone(saved);past=[];future=[];$('#modal').close();render();notify('已恢复到生效版本');}
 if(el.closest('#acceptOptimize')){mutate(()=>node(selected.id).prompt=pendingOptimization);renderInspector();$('#modal').close();notify('已采纳到草稿，保存流程后生效');}
 const picked=el.closest('[data-pick-source]');if(picked){const list=available(selected.id).filter(x=>x.port.kind===editingInput.kind),r=list[Number(picked.dataset.pickSource)];if(editingInput.aggregation==='single')editingInput.sources=[r.ref];else{const key=refKey(r.ref);editingInput.sources=editingInput.sources.some(s=>refKey(s)===key)?editingInput.sources.filter(s=>refKey(s)!==key):[...editingInput.sources,r.ref];}if(editingInput.kind==='memory')editingInput.layers=(editingInput.layers||[]).filter(l=>editingInput.sources.every(s=>resolve(s)?.port.layers.includes(l)));renderBinding();}
 if(el.closest('#acceptBinding')){const i=editingInput,n=node(selected.id);const error=!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(i.alias)?'请输入有效的变量名':n.inputs.some(x=>x.id!==i.id&&x.alias===i.alias)?'变量名重复':!i.sources.length?'请选择至少一个来源':i.kind==='memory'&&!i.layers?.length?'请选择至少一个记忆层':null;if(error){$('#bindingError')?.remove();$('#modal .modal-body').insertAdjacentHTML('beforeend','<div id="bindingError" class="save-error" role="alert">'+esc(error)+'</div>');return;}i.expectedType=i.aggregation==='single'?resolve(i.sources[0])?.type:undefined;mutate(()=>{const idx=n.inputs.findIndex(x=>x.id===i.id);if(idx<0)n.inputs.push(clone(i));else n.inputs[idx]=clone(i);});renderInspector();$('#modal').close();}
 if(el.closest('#removeInput')){mutate(()=>node(selected.id).inputs=node(selected.id).inputs.filter(i=>i.id!==editingInput.id));renderInspector();$('#modal').close();}
 const kind=el.closest('[data-new-kind]')?.dataset.newKind;if(kind){const id='output_'+Date.now().toString(36),n=node(selected.id);mutate(()=>n.ports.push({id,name:kindLabels[kind],alias:'output_'+(n.ports.length+1),kind,purpose:kind==='memory'?'handoff':'intermediate',required:true,...(kind==='json'?{fields:[]}:{ }),...(kind==='document'?{format:'Markdown',path:'中间文档/新文档.md',location:'run'}:{}),...(kind==='memory'?{layers:['90-handoffs']}: {})}));expandedPort=id;renderInspector();$('#modal').close();}
 if(el.closest('#confirmDeletePort')){mutate(()=>node(selected.id).ports=node(selected.id).ports.filter(p=>p.id!==expandedPort));expandedPort='';renderInspector();$('#modal').close();}
 const state=el.closest('[data-handoff-state]');if(state)previewHandoff(state.dataset.handoffState);
});
$('#filePicker').onchange=event=>{const files=[...event.target.files].map(f=>({name:f.name,size:f.size,type:f.type}));mutate(()=>{const n=node(selected.id);n.files??=[];n.files.push(...files);});renderInspector();notify('文件引用已加入草稿，未上传或读取正文');event.target.value='';};

document.querySelectorAll('.palette-node').forEach(el=>{el.addEventListener('dragstart',event=>{event.dataTransfer.setData('text/plain',el.dataset.kind);event.dataTransfer.effectAllowed='copy';});});
const worldPoint=(x,y)=>{const r=$('#world').getBoundingClientRect();return{x:(x-r.left)/scale,y:(y-r.top)/scale};};
$('#canvasScroll').addEventListener('dragover',e=>e.preventDefault());
$('#canvasScroll').addEventListener('drop',event=>{event.preventDefault();const kind=event.dataTransfer.getData('text/plain');if(!names[kind])return;const p=worldPoint(event.clientX,event.clientY),id=kind+'_'+Date.now().toString(36);mutate(()=>draft.nodes.push({id,kind,title:'新建'+names[kind],x:Math.max(20,p.x-119),y:Math.max(20,p.y-35),prompt:'',files:[],inputs:[],ports:[]}));select('node',id);notify('节点已加入草稿，从连接点拖线完成编排');});
let drag=null,connect=null;
$('#world').addEventListener('pointerdown',event=>{if(event.button!==0)return;const port=event.target.closest('[data-port]'),el=event.target.closest('[data-node]');if(!el)return;const id=el.dataset.node,p=worldPoint(event.clientX,event.clientY);
 if(port){connect={id,p};document.body.classList.add('connecting');event.preventDefault();return;}
 selected={type:'node',id};renderInspector();const n=node(id);drag={id,start:p,x:n.x,y:n.y,moved:false};event.preventDefault();});
window.addEventListener('pointermove',event=>{const p=worldPoint(event.clientX,event.clientY);if(connect){$('#wire').setAttribute('d',`M${connect.p.x} ${connect.p.y} L${p.x} ${p.y}`);}if(drag){const dx=p.x-drag.start.x,dy=p.y-drag.start.y;if(!drag.moved&&Math.abs(dx)+Math.abs(dy)>4){remember();drag.moved=true;}if(drag.moved){const n=node(drag.id);n.x=Math.round(Math.max(10,drag.x+dx));n.y=Math.round(Math.max(10,drag.y+dy));renderGraph();sync();}}});
window.addEventListener('pointerup',event=>{if(connect){const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-node]');if(target&&target.dataset.node!==connect.id){const from=connect.id,to=target.dataset.node;if(node(from).kind==='end'||node(to).kind==='start')notify('开始节点不能有入线，结束节点不能有出线');else if(draft.edges.some(e=>e.from===from&&e.to===to))notify('这两个节点已连接');else if(upstream(from).has(to))notify('不能连接：普通依赖不能形成环');else{const id='e_'+Date.now().toString(36);mutate(()=>draft.edges.push({id,from,to}));select('edge',id);notify('连线已加入草稿');}}$('#wire').setAttribute('d','');connect=null;document.body.classList.remove('connecting');}if(drag){drag=null;renderGraph();}});
$('#edges').addEventListener('click',event=>{const el=event.target.closest('[data-edge]');if(el)select('edge',el.dataset.edge);});
$('#nodes').addEventListener('click',event=>{const el=event.target.closest('[data-node]');if(el&&!event.target.closest('[data-port]'))select('node',el.dataset.node);});
$('#nodes').addEventListener('keydown',event=>{if(event.key==='Enter'){const el=event.target.closest('[data-node]');if(el)select('node',el.dataset.node);}});
function zoom(value){scale=Math.max(.5,Math.min(1.5,value));$('#world').style.zoom=scale;$('#zoom').textContent=Math.round(scale*100)+'%';}
$('#zoomOut').onclick=()=>zoom(scale-.1);$('#zoomIn').onclick=()=>zoom(scale+.1);$('#fit').onclick=()=>zoom(Math.min(1,($('#canvasScroll').clientWidth-30)/840,($('#canvasScroll').clientHeight-24)/820));
document.addEventListener('keydown',event=>{const edit=['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName);if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(dirty())save();}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'&&!edit){event.preventDefault();event.shiftKey?redo():undo();}});
// UI-SCROLL-001 / UI-CR049-v1：真实 scroll 事件、目标容器独立计时700ms，不因 hover/focus唤醒。
const scrollTimers=new WeakMap();document.addEventListener('scroll',event=>{const el=event.target;if(!(el instanceof HTMLElement))return;el.classList.add('is-scrolling');clearTimeout(scrollTimers.get(el));scrollTimers.set(el,setTimeout(()=>el.classList.remove('is-scrolling'),700));},true);
window.addEventListener('beforeunload',event=>{if(dirty()){event.preventDefault();event.returnValue='';}});
const params=new URLSearchParams(location.search);
if(params.get('theme')==='dark')document.body.classList.add('dark');
const scene=params.get('scene');
if(scene==='outputs'){tab='outputs';expandedPort='analysis';}
if(scene==='memory'){tab='outputs';expandedPort='context';}
if(scene==='json'){tab='outputs';expandedPort='decision';}
if(scene==='prompt')tab='prompt';
if(scene==='condition')selected={type:'edge',id:'e4'};
if(scene==='end')selected={type:'node',id:'end'};
if(scene==='join')selected={type:'node',id:'join'};
render();
if(scene==='binding')openInput('context');
if(scene==='states')previewHandoff(params.get('state')||'ready');
