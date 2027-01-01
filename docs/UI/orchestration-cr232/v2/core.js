/* UI-CR232-v2：仅设计资源，不连接业务、CLI、网络或正式数据库。 */
const $ = (s, root = document) => root.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clone = value => JSON.parse(JSON.stringify(value));
const icon = name => `<svg><use href="#i-${name}"/></svg>`;
const base=FlowIO.fixture();
let draft=clone(base),saved=clone(base),selected={type:'node',id:'analyze'},past=[],future=[],rev=12,scale=1,tab='inputs',expandedPort='analysis';
let toastTimer,pendingOptimization='',editingInput=null;
saved.nodes.find(n=>n.id==='analyze').prompt='分析业务需求。';
const names={task:'AI 执行',review:'评审',output:'产出',gateway:'条件网关',parallel:'并行网关',join:'汇聚网关',start:'开始',end:'结束'};
const kindLabels={json:'JSON 数据',document:'文档',memory:'分层记忆',text:'纯文本'};
const purposeLabels={intermediate:'中间产物',final:'最终交付',handoff:'节点交接'};
const dirty=()=>JSON.stringify(saved)!==JSON.stringify(draft);
const node=id=>draft.nodes.find(n=>n.id===id);
const dimensions=n=>['start','end'].includes(n.kind)?{w:48,h:48}:['gateway','parallel','join'].includes(n.kind)?{w:55,h:55}:{w:238,h:102};
const upstream=id=>FlowIO.upstream(draft,id);
const resolve=source=>FlowIO.resolve(draft,source);
const available=id=>FlowIO.sources(draft,id);
const currentPort=()=>node(selected.id)?.ports.find(p=>p.id===expandedPort);
function nodeSummary(n){return `<span>输入 ${(n.inputs||[]).length} · 输出 ${(n.ports||[]).length}</span><span class="tiny-badge">${[...new Set((n.ports||[]).map(p=>({json:'JSON',document:'文档',memory:'记忆',text:'文本'}[p.kind])))].join(' · ')}</span>`;}
function notify(message) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 3200); }
function remember() { past.push(clone(draft)); if (past.length > 60) past.shift(); future = []; }
function mutate(fn, repaint = true) { remember(); fn(); if (repaint) renderGraph(); sync(); }
function sync() { $('#saveState').textContent = dirty() ? '● 有未保存的修改' : '✓ 所有修改已生效'; $('#saveState').classList.toggle('saved',!dirty()); $('#save').disabled = !dirty(); $('#discard').disabled = !dirty(); $('#undo').disabled = !past.length; $('#redo').disabled = !future.length; $('#version').textContent = `生效版本 v${rev}`; $('#counts').textContent = `${draft.nodes.length} 个节点 · ${draft.edges.length} 条连线`; }
function undo() { if (!past.length) return; future.push(clone(draft)); draft = past.pop(); render(); }
function redo() { if (!future.length) return; past.push(clone(draft)); draft = future.pop(); render(); }
function center(n) { const d = dimensions(n); return {x:n.x+d.w/2,y:n.y+d.h/2}; }
function edgePath(e) {
 const a = node(e.from), b = node(e.to); if (!a || !b) return '';
 const da = dimensions(a), db = dimensions(b); const x1=a.x+da.w/2,y1=a.y+da.h,x2=b.x+db.w/2,y2=b.y;
 if (Math.abs(x1-x2) < 3) return `M${x1} ${y1} L${x2} ${y2}`;
 const mid = (y1+y2)/2; return `M${x1} ${y1} L${x1} ${mid-10} Q${x1} ${mid} ${x1+(x2>x1?10:-10)} ${mid} L${x2+(x2>x1?-10:10)} ${mid} Q${x2} ${mid} ${x2} ${mid+10} L${x2} ${y2}`;
}
function conditionLabel(e){if(e.fallback)return '其余情况 · 默认分支';const r=resolve(e.source);if(!r)return '条件引用失效';return `${r.port.alias}.${r.field?.name||''} ${e.op==='eq'?'=':e.op==='gte'?'≥':'包含'} ${e.value}`;}
function renderGraph() {
 $('#nodes').innerHTML = draft.nodes.map(n => { const event = ['start','end'].includes(n.kind), gateway = ['gateway','parallel','join'].includes(n.kind); return `<div tabindex="0" role="button" aria-label="${esc(n.title)}" data-node="${n.id}" class="flow-node ${event?'event-node':''} ${n.kind==='end'?'end-node':''} ${gateway?'gateway-node':''} ${n.kind==='join'?'join-node':''} ${!event&&!gateway?'node-card':''} ${selected.type==='node'&&selected.id===n.id?'selected':''}" style="left:${n.x}px;top:${n.y}px">${event?`${n.kind==='start'?'▷':'■'}<span class="node-label">${esc(n.title)}</span>`:gateway?`<span class="gateway-symbol">${n.kind==='gateway'?'×':'＋'}</span><span class="node-label">${esc(n.title)}</span>`:`<header><span class="node-icon ${n.kind==='review'?'blue':n.kind==='output'?'indigo':'teal'}">${n.kind==='output'?icon('file'):n.kind==='review'?'✓':'✦'}</span><div><h4>${esc(n.title)}</h4><div class="node-subtitle">${n.kind==='output'?'按输出约定生成文档':n.kind==='review'?'复核关键规则与信息缺口':'Codex · 项目默认模型'}</div></div></header><div class="node-foot">${nodeSummary(n)}</div>`}${['top','right','bottom','left'].map(p=>`<span class="port" data-port="${p}" title="拖动连接到其他节点"></span>`).join('')}</div>`; }).join('');
 const maxX=Math.max(840,...draft.nodes.map(n=>n.x+dimensions(n).w+60)),maxY=Math.max(820,...draft.nodes.map(n=>n.y+dimensions(n).h+45)); $('#world').style.width=maxX+'px'; $('#world').style.height=maxY+'px';
 $('#edges').innerHTML = `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M1 1L8 5L1 9" fill="none" stroke="#a8bac2" stroke-width="1.5"/></marker></defs>` + draft.edges.map(e=>{ const a=node(e.from),b=node(e.to);if(!a||!b)return ''; const isSelected=selected.type==='edge'&&selected.id===e.id; let tag=''; if(a.kind==='gateway') { const ca=center(a), cb=center(b),x=cb.x,y=(a.y+dimensions(a).h+b.y)/2;const label=conditionLabel(e),w=Math.max(116,label.length*6+25);tag=`<g data-edge="${e.id}" class="edge-tag ${isSelected?'selected':''}" transform="translate(${x-w/2},${y-11})"><rect width="${w}" height="23" rx="5"/><text x="${w/2}" y="15" text-anchor="middle">${esc(label)}</text></g>`;} return `<path class="edge-line ${isSelected?'selected':''}" d="${edgePath(e)}" marker-end="url(#arrow)"/><path data-edge="${e.id}" class="edge-hit" d="${edgePath(e)}"/>${tag}`; }).join('');
}
function section(num,title,content,extra='') { return `<section class="section"><div class="section-title"><span class="number">${num}</span><h3>${title}</h3>${extra}</div>${content}</section>`; }
