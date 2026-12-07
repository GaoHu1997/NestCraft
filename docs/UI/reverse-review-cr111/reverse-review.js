/* 纯设计资源；所有执行/写入/模型状态均为明确标注的合成仿真。 */
(() => {
  'use strict';
  const F = window.RRV_FIXTURE, $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const params = new URLSearchParams(location.search);
  const state = { fixture: params.get('fixture') || 'review', active: 's-create', selected: new Set(F.nodes.map(n => n.id)), mobile: 'tree', revision: 1, modified: false, plan: null, scenarioStep: 1, model: '平台模型 · 演示文本模型', sourceReads: 0, modelRequests: 0, writes: 0, events: [], decisions: [], readHashes: {}, project: { name: '预约服务平台', kind: 'code', directory: 'nonempty', model: 'demo', consent: false }, drafts: new Map(), acceptedIds: new Set(), managedFiles: new Map(), pendingPlan: null, simulation: 'normal', queryMode: 'found', queryMessage: '', startRequestId: 'DEMO-REQUEST-01', queryRunId: null, revisions: new Map(), evidenceMode: 'valid', evidencePages: [], evidenceComplete: false, evidenceError: '', evidenceRequest: 0 };
  F.nodes.forEach(n => state.drafts.set(n.id, { title: n.title, value: n.value, scope: [], excluded: [], scenarios: structuredClone(n.scenarios) }));
  document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  const allowedFixtures = [...$('#fixture').options].map(o => o.value);
  if (!allowedFixtures.includes(state.fixture)) state.fixture = 'review';
  const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x => x.toString(16).padStart(2,'0')).join('');
  const ready = Promise.all(F.source.map(async s => { s.hash = await sha(s.text); })).then(async () => { state.revisions.set(state.revision,structuredClone([...state.drafts]));state.manifestHash = await sha(F.source.map(s => s.path + ':' + s.hash).join('\n')); await Promise.all(F.claims.map(async c => { const f = F.source.find(s => s.id === c.evidence.fileId); c.evidence.excerptHash = await sha(f.text.split('\n').slice(c.evidence.startLine-1,c.evidence.endLine).join('\n')); })); });
  const shortHash = value => !value ? '未知' : value.length > 28 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
  function makeCoverageView(definition) {
    const snapshot = F.coverage.snapshots[definition.snapshotKey];
    return {
      draftId: definition.draftId,
      projectId: 'DEMO-PROJECT-RESERVATION',
      revision: definition.revision,
      proposalHash: definition.proposalHash || snapshot.manifestHash,
      analysisContext: 'source-only',
      proposal: { snapshotId: snapshot.snapshotId, manifestHash: snapshot.manifestHash },
      coverage: definition.coverageKey ? structuredClone(F.coverage.coverages[definition.coverageKey]) : null,
      selection: [],
      accepted: [],
      state: definition.state || 'awaiting_review',
      createdAt: 0
    };
  }
  function currentCoverageView() {
    const key = ({'analysis-partial':'partial','model-added':'modelAdded','coverage-unknown':'unknown','history-multi':F.coverage.current.multi})[state.fixture];
    return key ? makeCoverageView(F.coverage.views[key]) : null;
  }
  function coverageCounts(coverage) {
    if (!coverage || !Array.isArray(coverage.omitted) || typeof coverage.partial !== 'boolean') return null;
    const snapshot = coverage.omitted.filter(item => item.fileId === null).length;
    const model = coverage.omitted.filter(item => typeof item.fileId === 'string' && item.fileId.length > 0).length;
    return { snapshot, model, total: coverage.omitted.length, complete: coverage.partial === false && coverage.omitted.length === 0 };
  }
  function coverageSummary(coverage) {
    const counts = coverageCounts(coverage);
    if (!counts) return '覆盖未知 · 旧响应未提供宿主 coverage';
    if (counts.complete) return '覆盖完整 · 快照遗漏 0 · 模型追加 0 · 合计 0';
    return `快照遗漏 ${counts.snapshot} · 模型追加 ${counts.model} · 合计 ${counts.total}`;
  }
  const reviewStates = { awaiting_review: '待审核', accepted_candidate: '已接纳候选', rejected: '已拒绝' };
  function stateLabel(value) { return reviewStates[value] || '未知状态（宿主值未映射）'; }
  function stateTone(value) { return value === 'accepted_candidate' ? 'accepted' : value === 'rejected' ? 'rejected' : value === 'awaiting_review' ? 'pending' : 'unknown'; }
  function coverageNotice() {
    const view = currentCoverageView();
    if (!view) return null;
    if (!view.coverage) return ['分析覆盖未知','旧缓存响应未提供宿主 coverage；新分析会提供。当前不能被解释为零遗漏，也不宣称完整。是否可预览接纳计划仍由既有修订、选择、权限和保存状态判定。','warn'];
    if (state.fixture === 'history-multi') return ['多个候选修订 · 各自核验覆盖',`当前详情只显示草稿 ${view.draftId} 自己的冻结快照 ${shortHash(view.proposal.snapshotId)}；修订历史逐条显示各自的 RevisionView.coverage 与 proposal.snapshotId，不用当前视图覆盖其他草稿。`,''];
    const counts = coverageCounts(view.coverage);
    if (counts.complete) return ['分析覆盖完整','宿主 coverage 投影明确为完整：快照遗漏 0 项、模型追加 0 项。这不宣称语义正确或已恢复原始需求。',''];
    return [`分析不完整 · 遗漏 ${counts.total} 项`,`宿主只读投影：冻结快照遗漏 ${counts.snapshot} 项，模型合法追加遗漏 ${counts.model} 项，合计 ${counts.total} 项。候选只覆盖已读部分；模型自报数不能删除冻结快照遗漏。`,'warn'];
  }
  function event(type, data = {}) { state.events.push({type, ...data, synthetic: true}); }
  function toast(text) { const el = $('#toast'); el.textContent = text; el.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => el.hidden = true, 2400); }
  function descendants(id) { return F.nodes.filter(n => n.parent === id).flatMap(n => [n, ...descendants(n.id)]); }
  function ancestors(id) { const n = F.nodes.find(x => x.id === id); return n?.parent ? [n.parent, ...ancestors(n.parent)] : []; }
  function selection(id, checked) { if (checked) [id, ...ancestors(id)].forEach(x => state.selected.add(x)); else [id, ...descendants(id).map(x => x.id)].forEach(x => state.selected.delete(x)); invalidate(); renderTree(); renderDecision(); }
  function invalidate() { state.plan = null; }
  function setMobile(view) { state.mobile = view; $('#workspace').dataset.mobile = view; document.querySelectorAll('[data-mobile]').forEach(e => { if(e.tagName === 'BUTTON')e.setAttribute('aria-selected', String(e.dataset.mobile === view)); }); }
  function renderTree() {
    $('#tree').innerHTML = ['empty','loading','error'].includes(state.fixture) ? `<p class="rr-muted" style="padding:12px">${state.fixture === 'empty' ? '没有候选可显示' : state.fixture === 'loading' ? '读取候选…' : '无法读取候选'}</p>` : F.nodes.map(n => `<div class="rr-node ${state.active===n.id?'current':''}" data-depth="${n.kind==='Epic'?0:n.kind==='Feature'?1:2}"><input type="checkbox" aria-label="选择${esc(state.drafts.get(n.id).title)}" data-check="${n.id}" ${state.selected.has(n.id)?'checked':''} ${(['success','rejected','no-permission'].includes(state.fixture)||state.acceptedIds.has(n.id))?'disabled':''}><button type="button" data-node="${n.id}" aria-current="${state.active===n.id?'true':'false'}"><small>${n.kind.toUpperCase()} · 候选</small><strong>${esc(state.drafts.get(n.id).title)}</strong></button></div>`).join('');
    const stories = F.nodes.filter(n => n.kind==='Story' && state.selected.has(n.id)).length;
    $('#selection-count').textContent = `已选 ${stories} 个故事 · ${state.selected.size} 个节点`;
  }
  const notices = {
    unbound: ['项目尚未绑定源码目录','请先在项目位置绑定可读取的产品源码；当前不会读取正文或发出模型请求。','warn'],
    'analysis-partial': ['分析不完整','宿主 coverage 投影尚未读取。','warn'],
    'semantic-conflict': ['候选含互相矛盾的断言','本合成情景同时声称“任意成员可取消”和“仅本人或管理员可取消”。前者无源码支持，不能接纳为事实。','error'],
    review: ['待审核 · 修订 1','业务分组与需求均为推断候选。证据只表示当前合成源码行为，尚未确认需求。',''],
    loading: ['正在读取候选','读取完成前不展示旧版本为当前结果。',''],
    empty: ['没有可分析的产品源码','已排除文档、测试、独立 schema、历史与缓存；请检查源码范围，或仅绑定项目。','warn'],
    'no-permission': ['当前没有可信审核权限','可以阅读候选与证据；不能编辑、接纳、拒绝或启动分析。','warn'],
    'config-error': ['所选模型不可用','模型已停用或缺少有效配置。草稿保留，不静默改用其他模型。','error'],
    running: ['源码分析进行中 · 合成执行仿真','只读冻结产品源码，尚未生成可接纳结果。进度不会被当作业务成功。',''],
    cancelled: ['分析已取消','模拟源读取与请求已停止；已有候选保留，不接收过期回调。可明确开始新分析。','warn'],
    unknown: ['请求结果未知','连接中断，尚未确认模型或提交是否完成。先查询既有任务，不盲重发请求。','warn'],
    stale: ['源码快照已经变化','当前候选仍保留供对照；旧快照、修订和接纳计划不可继续使用。','warn'],
    conflict: ['接纳被阻断：目标已有人工文件','STORY-DEMO-901 与现有文件编号冲突。未覆盖人工内容；请修改候选或重新准备计划。','error'],
    partial: ['部分文件已写入，等待对账 · 仿真','示例已写2个目标、3个待写；不显示整包成功。先按 hash 核对，再继续未写目标。','warn'],
    success: ['候选资料已接纳 · 合成结果','本演示仅更新内存。正式实现应刷新真实需求源；接纳后的需求仍待澄清，未获得编码授权。','success'],
    rejected: ['本次候选已拒绝','源码与正式资料均未改变。历史候选保留，不再允许重复接纳。',''],
    error: ['候选读取失败','无法核对服务端修订；不会把旧缓存显示成当前成功结果。','error']
  };
  function renderNotice() {
    const [title, text, tone] = coverageNotice() || notices[state.fixture];
    let actions = '';
    if(state.fixture==='running')actions='<button class="rr-btn" data-action="step">下一阶段（仿真）</button><button class="rr-btn" data-action="stop">停止分析</button>';
    if(state.fixture==='success'&&F.nodes.some(n=>n.kind==='Story'&&!state.acceptedIds.has(n.id)))actions='<button class="rr-btn" data-action="review-remaining">继续审核未选候选</button>';
    if(state.fixture==='unknown')actions='<button class="rr-btn" data-action="query">查询原请求</button>'+(state.pendingPlan?'':'<label class="rr-field">查询情景（离线演示）<select class="rr-input" id="query-mode"><option value="found">找到原任务</option><option value="missing">暂未找到</option><option value="error">读取失败</option></select></label>');
    if(state.fixture==='partial')actions='<button class="rr-btn" data-action="reconcile">核对写入结果</button>';
    if(state.fixture==='stale'||state.fixture==='conflict')actions='<button class="rr-btn" data-action="refresh">重新准备</button>';
    if(state.fixture==='error'||state.fixture==='loading')actions='<button class="rr-btn" data-action="retry">重试读取</button>';
    $('#notice').className = `rr-notice ${tone}`;
    $('#notice').innerHTML = `<div><strong>${esc(state.fixture==='review'?`待审核 · 修订 ${state.revision}`:title)}</strong><p>${esc(state.fixture==='unknown'&&!state.pendingPlan?(state.queryMessage||'启动响应未收到；保留原请求编号，先查询结果，不重新发送。'):text)}</p>${state.fixture==='unknown'&&!state.pendingPlan?'<p class="rr-muted">原请求 '+esc(state.startRequestId)+'</p>':''}</div>${actions?`<div class="rr-actions">${actions}</div>`:''}`;
  }
  function coverageBlock(view = currentCoverageView(), options = {}) {
    if (!view) return '';
    const history = options.history === true;
    const snapshotId = view.proposal?.snapshotId || '';
    const manifestHash = view.proposal?.manifestHash || '';
    const identity = `快照 ${esc(shortHash(snapshotId))} · Manifest ${esc(shortHash(manifestHash))}`;
    const common = `data-history-source="${history ? 'revision' : 'current'}" data-draft-id="${esc(view.draftId)}" data-revision="${esc(view.revision)}" data-snapshot-id="${esc(snapshotId)}" data-manifest-hash="${esc(manifestHash)}"`;
    const counts = coverageCounts(view.coverage);
    if (!counts) {
      return `<div class="rr-plan-target" data-coverage-source="unknown" data-coverage-known="false" ${common}><div class="rr-kicker">${history ? '历史修订 · 该修订的冻结快照身份' : '宿主 coverage 投影'}</div><strong>分析覆盖未知</strong><p class="rr-prose">旧缓存响应未提供宿主 coverage；新分析会提供。当前不能被当作零遗漏或完整分析。</p><p class="rr-muted">${identity}<br>是否可预览接纳计划仍由既有修订、选择、权限和保存状态判定；覆盖未知不新增或取消业务权限。</p></div>`;
    }
    const c = view.coverage;
    const items = c.omitted.map(o => {
      const isSnapshot = o.fileId === null;
      return `<div class="rr-plan-target" data-omission data-omission-source="${isSnapshot ? 'snapshot' : 'model'}" data-file-id="${isSnapshot ? 'null' : esc(o.fileId)}" data-relative-path="${esc(o.relativePath)}" data-reason="${esc(o.reason)}"><span class="rr-tag ${isSnapshot ? 'amber' : 'blue'}">${isSnapshot ? '快照遗漏' : '模型追加遗漏'}</span> <strong>${esc(o.relativePath)}</strong><small>原因 ${esc(o.reason)} · ${esc(F.coverage.reasonLabels[o.reason] || '原因未分类')}<br>${isSnapshot ? 'fileId null（非源码证据）' : `fileId ${esc(o.fileId)}（非源码证据）`}</small></div>`;
    }).join('');
    const title = counts.complete ? '分析覆盖完整 · 快照遗漏 0 · 模型追加 0 · 合计 0' : `分析不完整 · 快照遗漏 ${counts.snapshot} · 模型追加 ${counts.model} · 合计 ${counts.total}`;
    return `<div class="rr-plan-target" data-coverage-source="host-projection" data-coverage-known="true" ${common}><div class="rr-kicker">${history ? '历史修订 · 该修订的 RevisionView 冻结快照' : '宿主 coverage 投影'}</div><strong>${title}</strong><p class="rr-prose">${counts.complete ? '宿主投影明确为完整；这里仍不宣称语义正确或已恢复原始需求。' : `计数按 ReviewCoverage.omitted 的 fileId 区分：fileId 为 null 的是冻结快照遗漏 ${counts.snapshot} 项；非空 fileId 的是模型合法追加遗漏 ${counts.model} 项；合计 ${counts.total} 项。`}</p><div class="rr-plan-list">${items}</div><p class="rr-muted">${identity}<br>安全相对路径与原因均来自宿主投影；两类遗漏都不是源码证据，页面不提供证据入口。</p></div>`;
  }
  function renderDetail() {
    if(['empty','loading','error','unbound'].includes(state.fixture)) { $('#detail').innerHTML=`<div class="rr-empty"><h2>${esc(notices[state.fixture][0])}</h2><p>${esc(notices[state.fixture][1])}</p></div>`; return; }
    if(state.fixture==='running') { $('#detail').innerHTML = `<div class="rr-detail-content"><div class="rr-kicker">分析任务 DEMO-ANALYSIS-01 · 仿真进度</div><h2>仅从当前产品源码生成候选</h2><p class="rr-prose">模型：${esc(state.model)}。不携带普通聊天、需求文档、知识库或历史基线。没有发出真实请求。</p><ol class="rr-progress">${['冻结允许源码与读取范围','分片归纳行为及源码证据','校验层级、场景、AC及未知项','封存新修订并进入审核'].map((s,i)=>`<li class="${i===state.scenarioStep-1?'active':''}"><span>${i<state.scenarioStep-1?'已完成':i===state.scenarioStep-1?'进行中':'未开始'}</span><strong>${s}</strong></li>`).join('')}</ol><div class="rr-callout">原作者意图、历史编号与验收不可由代码唯一恢复。缺依赖或无法证明的规则将保留未知，不补成事实。</div><p class="rr-muted">取消后保留现有候选；重试必须绑定新请求和同一明确范围。</p></div>`; return; }
    const baseNode=F.nodes.find(x=>x.id===state.active), d=state.drafts.get(baseNode.id), n={...baseNode,scenarios:d.scenarios}, locked=['success','rejected','no-permission','partial'].includes(state.fixture)||state.acceptedIds.has(baseNode.id);
    const coverageView=currentCoverageView(), coverage=coverageView?coverageCounts(coverageView.coverage):null, coverageState=coverageView?(coverage?coverage.total?'partial':'complete':'unknown'):'', coverageTag=coverageView?(coverage?coverage.total?`分析不完整 · 遗漏 ${coverage.total} 项`:'分析覆盖完整':'分析覆盖未知'):'';
    $('#detail').innerHTML=`<article class="rr-detail-content"><header class="rr-detail-head"><div><div class="rr-kicker">${n.kind.toUpperCase()} · ${esc(n.id)} · 本轮临时候选号</div><h2>${esc(d.title)}</h2><span class="rr-muted">修订 ${state.revision} · ${n.parent?'父候选 '+esc(n.parent):'业务成果候选，原愿景未知'}</span></div><span class="rr-tag amber">推断 · 待审核</span></header><div class="rr-callout">所示业务代码与分析结果均为合成夹具。来源引用可核对，但未证明真实项目能力、模型语义质量或用户验收。</div><div class="rr-fields"><div class="rr-field"><label for="node-title">候选名称</label><input class="rr-input" id="node-title" data-edit="title" value="${esc(d.title)}" ${locked?'readonly':''}></div><div class="rr-field"><label for="node-value">用户价值与范围 <span class="rr-muted">可修改；保存将使旧接纳计划失效</span></label><textarea class="rr-input" id="node-value" data-edit="value" rows="3" ${locked?'readonly':''}>${esc(d.value)}</textarea></div><details class="rr-field" id="node-boundaries"><summary>范围与排除项 · 每行一项</summary><label for="node-scope">包含范围</label><textarea class="rr-input" id="node-scope" data-edit="scope" rows="3" ${locked?'readonly':''}>${esc(d.scope.join('\n'))}</textarea><label for="node-excluded">明确不包含</label><textarea class="rr-input" id="node-excluded" data-edit="excluded" rows="3" ${locked?'readonly':''}>${esc(d.excluded.join('\n'))}</textarea><p class="rr-muted">未整理的条目留空，不把未知补成事实；保存新修订才进入计划。</p></details><div class="rr-actions"><button class="rr-btn" id="save-revision" type="button" ${locked||!state.modified?'disabled':''}>保存为新修订</button><span class="rr-muted" id="draft-status">${state.modified?'有未保存修改 · 草稿保留':'当前修订已保存'}</span></div></div><section class="rr-section"><header class="rr-section-head"><h3>源码行为与证据</h3><span class="rr-tag blue">引用已核对 · 语义仍待审</span></header>${n.claims.map(id=>{const c=F.claims.find(x=>x.id===id),file=F.source.find(s=>s.id===c.evidence.fileId);return `<div class="rr-claim"><span class="rr-tag">${esc(c.type)}</span><p>${esc(c.text)}</p><button class="rr-text" type="button" data-evidence="${id}">${esc(file.path)}:${c.evidence.startLine}–${c.evidence.endLine} · ${esc(c.evidence.symbol)} ↗</button></div>`;}).join('')}</section><section class="rr-section"><header class="rr-section-head"><h3>${n.kind==='Story'?'场景与验收候选':'子项与范围'}</h3><span class="rr-muted">候选 · 未验证</span></header>${n.scenarios.length?n.scenarios.map((s,i)=>`<section class="rr-scenario"><header><h4>${esc(s.title)}</h4><span class="rr-tag">${esc(s.branch)}</span></header><div class="rr-kicker">${esc(s.id)}</div><dl><dt>Given</dt><dd>${esc(s.given)}</dd><dt>When</dt><dd>${esc(s.when)}</dd><dt>Then</dt><dd>${esc(s.then)}</dd></dl><p class="rr-ac"><strong>AC-DEMO-${esc(n.id)}-${i+1}</strong> · ${esc(s.ac)}。<br>关联证据：${s.claimIds.map(esc).join('、')}；本条未执行验收。</p></section>`).join(''):`<div class="rr-plan-list">${F.nodes.filter(x=>x.parent===n.id).map(x=>`<button class="rr-plan-target" type="button" data-node="${x.id}">${esc(state.drafts.get(x.id).title)}<small>${x.kind} · ${x.id} · 推断</small></button>`).join('')}</div><p class="rr-prose">成果、范围、排除项与上下层关系须由用户核定；源码目录不会直接变成业务分组。</p>`}</section><section class="rr-section" ${coverageView?`data-coverage-state="${coverageState}"`:''}>${coverageView?`<header class="rr-section-head"><h3>未知与尚未恢复</h3><span class="rr-tag ${coverageState==='complete'?'blue':'amber'}">${coverageTag}</span></header>${coverageBlock(coverageView)}`:'<h3>未知与尚未恢复</h3>'}<ul class="rr-unknowns">${F.unknowns.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></section><section class="rr-section"><h3>资料输出与状态</h3><p class="rr-prose">接纳预览会分配新的稳定编号并生成需求、场景与AC资料，相关PRD、方案和可证数据约束保留候选标记。已有人工稿不覆盖，未选内容仍可继续审核。需求初始为待澄清；历史验收、编码授权和生产部署状态均不推造。</p></section></article>`;
  }
  function renderDecision() { const blocked=['running','loading','empty','no-permission','config-error','unknown','stale','conflict','semantic-conflict','partial','success','rejected','error'].includes(state.fixture); $('#prepare').disabled=blocked||state.modified||!state.selected.size; $('#reject').disabled=['running','loading','no-permission','partial','success','rejected','error'].includes(state.fixture); $('#analyze').disabled=['running','no-permission','partial','unknown'].includes(state.fixture); $('#new-project').disabled=state.fixture==='no-permission'; $('#decision-description').textContent=state.modified?'未保存编辑不会丢失；请先保存新修订，再预览接纳计划。':'接纳只创建待澄清资料，不产生编码授权。'; }
  function render() { $('#fixture').value=state.fixture; $('#model-label').textContent=state.model;$('#source-label').textContent=({unbound:'尚未绑定源码',empty:'0 个允许文件',loading:'正在读取当前来源',error:'当前来源尚未核对'})[state.fixture]||'2 个允许文件 · 仅产品源码';$('#scope').disabled=['unbound','empty','loading','error'].includes(state.fixture); renderNotice(); renderTree(); renderDetail(); renderDecision();const noCandidates=['unbound','empty','loading','error'].includes(state.fixture);$('#select-all').disabled=noCandidates||['no-permission','success','rejected'].includes(state.fixture);if(noCandidates)$('#selection-count').textContent='当前没有可选候选';if(state.fixture==='unbound'){$('#tree').innerHTML='<p class="rr-muted" style="padding:12px">尚未绑定源码，没有当前候选。</p>';$('#prepare').disabled=true;$('#analyze').disabled=true;$('#reject').disabled=true;}if(state.fixture==='semantic-conflict'){$('#prepare').disabled=true;const warning=document.createElement('div');warning.className='rr-callout';warning.textContent='矛盾 · 待核实：取消权限存在冲突。请定位claim-cancel核对本人/管理员条件；无证据说法不得当作已观察事实，需保存修订并重新校验。';$('#detail').prepend(warning);} }
  function modal(title, subtitle, content, foot) { $('#dialog-body').innerHTML=`<header class="rr-dialog-head"><div><h2 id="dialog-title">${title}</h2><p>${subtitle}</p></div><button class="rr-close" data-action="close" type="button" aria-label="关闭弹窗">×</button></header><div class="rr-dialog-scroll" tabindex="0">${content}</div><footer class="rr-dialog-foot">${foot}</footer>`; if(!$('#dialog').open)$('#dialog').showModal(); }
  const closeButton='<button class="rr-btn" data-action="close" type="button">取消</button>';
  const EVIDENCE_PAGE_LINES = 200;
  function scenarioEditor(index) { const s=state.drafts.get(state.active).scenarios[index];state.editingScenario=index;modal('审核并编辑场景与AC',`${s.id} · 修改后保存新修订，旧接纳计划失效`, `<div class="rr-fields">${['title','given','when','then','ac'].map(key=>`<div class="rr-field"><label for="scenario-${key}">${({title:'场景名称',given:'Given · 前置条件',when:'When · 用户动作',then:'Then · 可观察结果',ac:'验收候选'})[key]}</label><textarea class="rr-input" id="scenario-${key}" rows="3">${esc(s[key])}</textarea></div>`).join('')}</div><div class="rr-callout">修改文字不会自动取得源码证明；保存后仍为待审核推断。关键权限、禁止、写入与状态断言应重新核对证据。</div>`,`${closeButton}<button class="rr-btn primary" data-action="scenario-save" type="button">保存场景编辑到草稿</button>`); }
  function scopeDialog() { modal('本次只读源码范围','合成读取审计；未扫描本机或发送真实源码。',`<p class="rr-prose">允许实际产品源码；目录仅用于定位，不直接推导史诗。源内凭据、辅助payload和无法确定职责的内容应遮罩或排除，并列出未分析范围。</p><div class="rr-code">Manifest SHA256<br>${esc(state.manifestHash||'正在计算夹具指纹')}</div><div class="rr-plan-list">${F.source.map(s=>`<div class="rr-plan-target">${esc(s.path)} · ${s.text.split('\n').length}行<small>SHA256 ${esc(s.hash||'计算中')}</small></div>`).join('')}</div><p class="rr-prose">排除：docs/、tests/、独立schema、.git/、归档、缓存、知识库、旧会话与评价资料。跨项目、链接或换源读取拒绝。实际配置与外部依赖未知，不会联网补齐。</p><div class="rr-callout">样例审计：源码读取 ${state.sourceReads} 次；模拟模型请求 ${state.modelRequests} 次；内存写入模拟 ${state.writes} 次。此计数不冒充正式产品执行证据。</div>`,`<button class="rr-btn" data-action="history" type="button">修订历史</button><button class="rr-btn" data-action="close" type="button">关闭范围说明</button>`); }
  function evidenceModeSelect() {
    return `<label class="rr-field rr-evidence-demo">冻结正文读取情景（离线演示）<select class="rr-input" id="evidence-state">
      <option value="valid" ${state.evidenceMode==='valid'?'selected':''}>完整分页读取</option>
      <option value="page-failure" ${state.evidenceMode==='page-failure'?'selected':''}>后页读取失败</option>
      <option value="range-invalid" ${state.evidenceMode==='range-invalid'?'selected':''}>页范围越界</option>
      <option value="loading" ${state.evidenceMode==='loading'?'selected':''}>加载中</option>
      <option value="stale" ${state.evidenceMode==='stale'?'selected':''}>来源已变化</option>
      <option value="live" ${state.evidenceMode==='live'?'selected':''}>实时引用附近</option>
      <option value="live-stale" ${state.evidenceMode==='live-stale'?'selected':''}>实时来源已变化</option>
      <option value="denied" ${state.evidenceMode==='denied'?'selected':''}>范围拒绝</option>
    </select></label>`;
  }
  function evidenceNotice() {
    const messages = {
      'live-stale': ['实时证据未确认','当前源码与原引用不一致；保留候选，重新分析后再审核。'],
      'page-failure': ['冻结正文未完整 · 后页读取失败','已成功读取的冻结行仍可查看；后续页读取失败（source_changed）。当前只展示已读部分，不宣称完整文件或完整证据。'],
      'range-invalid': ['冻结正文未完整 · 页范围越界','宿主返回的下一页终点 480 超出冻结总行数 460，异常页已丢弃；已成功读取的 1–200 行仍可查看，但完整正文未确认。'],
      stale: ['当前引用已失效 · 未读取正文','冻结源码 hash 已变化；当前来源不能继续作为该引用的证据。保留候选，重新冻结后再审核。'],
      denied: ['读取被拒绝 · 未读取正文','范围、行界或项目绑定不匹配；没有回退到任意文件读取。'],
      loading: ['正在读取冻结正文','读取完成前不显示旧缓存为当前证据，也不宣称完整。']
    };
    const item = messages[state.evidenceMode];
    return item ? `<div class="rr-callout rr-evidence-alert ${state.evidenceMode==='loading'?'':'warn'}" role="${state.evidenceMode==='loading'?'status':'alert'}"><strong>${item[0]}</strong><p>${item[1]}</p></div>` : '';
  }
  function evidenceProgress(loadedEnd, lineCount) {
    if (state.evidenceMode.startsWith('live')) return loadedEnd ? `已读取引用附近 · 共 ${lineCount} 行` : '未显示实时源码';
    if (!loadedEnd) return state.evidenceMode==='loading' ? '尚未加载冻结行' : '没有可显示的已读行';
    if (state.evidenceComplete) return `完整冻结正文 1–${lineCount} · 分页读取完成`;
    return `已加载 1–${loadedEnd} / 共 ${lineCount} 行 · 完整正文未确认`;
  }
  async function requestEvidencePage(source, claim, startLine, mode) {
    await new Promise(resolve => setTimeout(resolve, mode==='loading' ? 450 : 70));
    if (mode==='loading') return null;
    if (mode==='page-failure' && startLine > 1) {
      const error = new Error('冻结正文后页读取失败');
      error.code = 'source_changed';
      throw error;
    }
    if (mode==='range-invalid' && startLine > 1) {
      return { startLine, endLine: 480, content: '', nextStartLine: null, excerptHash: 'invalid-range-page', invalid: true };
    }
    const lines = source.text.split('\n');
    const endLine = Math.min(lines.length, startLine + EVIDENCE_PAGE_LINES - 1);
    return {
      startLine,
      endLine,
      content: lines.slice(startLine - 1, endLine).join('\n'),
      nextStartLine: endLine < lines.length ? endLine + 1 : null,
      excerptHash: startLine <= claim.evidence.startLine && endLine >= claim.evidence.endLine ? claim.evidence.excerptHash : `page-${startLine}-${endLine}`
    };
  }
  function renderEvidence(claim, source) {
    const lineCount = source.text.split('\n').length;
    const snapshot = F.coverage.snapshots.reservation;
    const live = state.evidenceMode.startsWith('live');
    const loadedEnd = state.evidencePages.length ? state.evidencePages[state.evidencePages.length - 1].endLine : 0;
    const rendered = state.evidencePages.flatMap(page => page.content ? page.content.split('\n').map((line, index) => {
      const lineNo = page.startLine + index;
      const highlighted = lineNo >= claim.evidence.startLine && lineNo <= claim.evidence.endLine;
      return `<div class="rr-source-line ${highlighted?'highlight':''}" data-line="${lineNo}"><b>${lineNo}</b><mark>${esc(line)||' '}</mark></div>`;
    }) : []).join('');
    $('#evidence-body').innerHTML = `<header class="rr-dialog-head"><div><h2 id="evidence-title">源码证据 · ${esc(source.path)}</h2><p>${esc(source.language || 'typescript')} · ${live?'实时源码':'冻结正文'} · 分页 · 只读</p></div><button class="rr-close" data-action="evidence-close" type="button" aria-label="关闭证据">×</button></header>
      <div class="rr-evidence-meta">安全路径 ${esc(source.path)} · 共 ${lineCount} 行<br>Snapshot ${esc(shortHash(snapshot.snapshotId))} · Manifest ${esc(shortHash(snapshot.manifestHash))}<br>原字节 SHA256 ${esc(source.hash)}<br>安全视图 SHA256 ${esc(source.hash)}<br>引用片段 ${esc(claim.evidence.startLine)}–${esc(claim.evidence.endLine)} · 片段 SHA256 ${esc(claim.evidence.excerptHash)}<br><strong>${esc(evidenceProgress(loadedEnd, lineCount))}</strong> · 每段最多 200 行／24 KiB<br>${live?'仅读取引用附近；当前文件必须与原引用哈希一致。':'引用真实不等于语义已批准；分页只读同一冻结快照，不读取当前磁盘。'}</div>
      ${evidenceModeSelect()}
      ${evidenceNotice()}
      <div class="rr-source-scroll" id="source-scroll" tabindex="0" aria-label="${live?'实时源码片段':'冻结源码片段'}">${rendered || `<p class="rr-prose" style="padding:18px">${state.evidenceMode==='loading'?'读取完整冻结正文…':live?'当前没有可显示的实时行。':'当前没有已成功读取的冻结行。'}</p>`}</div>
      <footer class="rr-dialog-foot"><span class="rr-muted">${esc(evidenceProgress(loadedEnd, lineCount))} · 只读</span><button class="rr-btn" data-action="evidence-close" type="button">返回审核</button></footer>`;
    if (!$('#evidence-dialog').open) $('#evidence-dialog').showModal();
    if (!state.evidencePages.length) return;
    const scroll = $('#source-scroll'), target = scroll.querySelector(`[data-line="${Math.max(1, claim.evidence.startLine-3)}"]`);
    if (target) scroll.scrollTop = target.offsetTop - scroll.offsetTop;
  }
  async function loadEvidence(id, mode='valid') {
    await ready;
    const claim=F.claims.find(c=>c.id===id), source=F.source.find(x=>x.id===claim.evidence.fileId);
    const ticket=++state.evidenceRequest;
    state.activeEvidence=id; state.evidenceMode=mode; state.evidencePages=[]; state.evidenceComplete=false; state.evidenceError='';
    event('evidence.open',{claimId:id,mode});
    renderEvidence(claim,source);
    if (['loading','stale','denied','live-stale'].includes(mode)) return;
    if (mode === 'live') {
      const lines = source.text.split('\n'), startLine = Math.max(1, claim.evidence.startLine - 3), endLine = Math.min(lines.length, claim.evidence.endLine + 3);
      state.evidencePages = [{startLine,endLine,content:lines.slice(startLine-1,endLine).join('\n')}]; state.evidenceComplete = true;
      renderEvidence(claim,source); return;
    }
    let startLine=1, guard=0;
    while (startLine && startLine <= source.text.split('\n').length && guard < 8) {
      guard++;
      let page;
      try {
        page = await requestEvidencePage(source, claim, startLine, mode);
      } catch (error) {
        state.evidenceError = `${error.code || 'SOURCE_PAGE_ERROR'} · ${error.message || '后页读取失败'}`;
        break;
      }
      if (ticket !== state.evidenceRequest || !$('#evidence-dialog').open) return;
      if (!page) break;
      if (page.invalid || page.endLine > source.text.split('\n').length || page.startLine !== startLine) {
        state.evidenceError = `ANALYSIS_SOURCE_RANGE · 返回区间 ${page.startLine}–${page.endLine} 超出冻结总行数 ${source.text.split('\n').length}`;
        break;
      }
      state.evidencePages.push(page);
      if (page.nextStartLine === null) {
        if (page.endLine !== source.text.split('\n').length) state.evidenceError = `ANALYSIS_SOURCE_RANGE · 末页停在 ${page.endLine}，冻结正文共 ${source.text.split('\n').length} 行`;
        break;
      }
      if (page.nextStartLine <= page.startLine || page.nextStartLine > source.text.split('\n').length) {
        state.evidenceError = `ANALYSIS_SOURCE_RANGE · 下一段起点 ${page.nextStartLine} 超出冻结总行数 ${source.text.split('\n').length}`;
        break;
      }
      startLine = page.nextStartLine;
      renderEvidence(claim, source);
    }
    if (ticket !== state.evidenceRequest || !$('#evidence-dialog').open) return;
    state.evidenceComplete = !state.evidenceError && state.evidencePages.length > 0 && state.evidencePages[state.evidencePages.length - 1].endLine === source.text.split('\n').length;
    renderEvidence(claim, source);
  }
  async function evidence(id) { return loadEvidence(id, 'valid'); }
  function projectForm() { const p=state.project; modal('新建项目','保留现有项目表单；下方只演示本轮相关的目录检查与逆向分支。',`<div class="rr-fields"><div class="rr-field"><label for="project-name">项目名称</label><input class="rr-input" id="project-name" value="${esc(p.name)}"></div><div class="rr-form-two"><div class="rr-field"><label for="project-kind">项目类型</label><select class="rr-input" id="project-kind"><option value="code" ${p.kind==='code'?'selected':''}>编码项目</option><option value="work" ${p.kind==='work'?'selected':''}>办公项目</option></select></div><div class="rr-field"><label for="directory-state">目录检查情景</label><select class="rr-input" id="directory-state"><option value="nonempty" ${p.directory==='nonempty'?'selected':''}>非空源码目录</option><option value="empty" ${p.directory==='empty'?'selected':''}>空目录</option><option value="unreadable" ${p.directory==='unreadable'?'selected':''}>不可读取</option></select></div></div><div class="rr-field"><label>本地目录</label><input class="rr-input" value="D:/demo/reservation-service" readonly></div><p class="rr-muted">文档示例路径，不读取真实目录；当前阶段只检查模拟目录元数据，不读取正文或发模型。</p></div>`,`${closeButton}<button class="rr-btn primary" data-action="project-check" type="button">检查目录并继续</button>`); }
  function captureProject() { state.project.name=$('#project-name').value; state.project.kind=$('#project-kind').value; state.project.directory=$('#directory-state').value; }
  function analysisConfirm() { modal('从当前源码生成需求候选？','非空编码项目 · D:/demo/reservation-service · 合成演示',`<p class="rr-prose">只读取本项目允许产品源码，生成史诗、特性、故事、场景与AC待审候选。不会执行源码、修改正式资料、初始化Git或自动开始编码。</p><div class="rr-fields" style="margin-top:14px"><div class="rr-field"><label for="analysis-model">分析模型</label><select class="rr-input" id="analysis-model"><option value="">请选择已配置的文本模型</option><option value="demo" ${state.project.model==='demo'?'selected':''}>平台模型 · 演示文本模型（仿真）</option><option value="unavailable">已停用模型（故障情景）</option></select></div><div class="rr-code">输入：2个冻结产品源码文件<br>排除：测试、独立schema、文档、历史、缓存、知识库<br>输出：证据、推断、未知分开的候选；原始意图与ID不保证恢复</div><label class="rr-check"><input type="checkbox" id="analysis-consent" ${state.project.consent?'checked':''}><span>同意将上述允许源码发送给所选模型进行本次只读分析。此处是离线仿真，实际不发送。</span></label></div><p id="analysis-error" class="rr-muted" role="alert"></p>`,`<button class="rr-btn" data-action="project-back" type="button">返回修改</button><button class="rr-btn" data-action="bind-only" type="button">仅绑定项目</button><button class="rr-btn primary" data-action="analysis-start" type="button">开始只读分析</button>`); }
  function planError(text){const el=$('#plan-error');el.textContent=text;el.scrollIntoView({block:'nearest'});}
  function targetBody(n, idMap, selected) {
    const d=state.drafts.get(n.id), children=selected.filter(x=>x.parent===n.id);
    return ['# '+idMap[n.id]+'：'+d.title,'','- 类型：'+n.kind,'- 状态：待澄清 · 合成候选','- 来源：纯源码推断，尚未确认、验收或授权编码','- 父项：'+(n.parent?idMap[n.parent]:'原愿景未知'),'<!-- managed-child-links:start -->',...children.map(x=>'- 子项：'+idMap[x.id]),'<!-- managed-child-links:end -->','','## 用户价值与范围',d.value,...(d.scope.length?['','## 包含范围',...d.scope.map(x=>'- '+x)]:[]),...(d.excluded.length?['','## 明确不包含',...d.excluded.map(x=>'- '+x)]:[]),'','## 场景与验收候选',...d.scenarios.flatMap((sc,i)=>['','### '+sc.id+' · '+sc.title,'Given '+sc.given,'When '+sc.when,'Then '+sc.then,'AC-'+idMap[n.id]+'-'+(i+1)+'：'+sc.ac,'证据：'+sc.claimIds.join('、')+'；未执行验收']),'','## 未知',...F.unknowns.map(x=>'- '+x),''].join('\n');
  }
  async function planPreview() {
    if($('#prepare').disabled)return; await ready;
    const revision=state.revision, selected=F.nodes.filter(n=>state.selected.has(n.id));
    const idMap=Object.fromEntries(F.nodes.map((n,i)=>[n.id,(n.kind==='Epic'?'EPIC':n.kind==='Feature'?'FEAT':'STORY')+'-DEMO-'+(901+i)]));
    const targets=[], managedLinkUpdates=[], references=[];
    for(const n of selected){
      const relativePath='docs/Plan/'+n.kind+'/'+idMap[n.id]+'-候选.md', owned=state.managedFiles.get(relativePath);
      if(!state.acceptedIds.has(n.id)){
        const content=targetBody(n,idMap,selected);targets.push({localId:n.id,id:idMap[n.id],relativePath,content,contentHash:await sha(content),action:'create'});continue;
      }
      if(!owned||!['Epic','Feature'].includes(n.kind))continue;
      const childLinks=selected.filter(x=>x.parent===n.id).map(x=>'- 子项：'+idMap[x.id]);
      const added=childLinks.filter(line=>!owned.content.split('\n').includes(line));
      if(!added.length){references.push({localId:n.id,id:idMap[n.id],relativePath,contentHash:owned.contentHash});continue;}
      const content=owned.content.replace('<!-- managed-child-links:end -->',added.join('\n')+'\n<!-- managed-child-links:end -->');
      targets.push({localId:n.id,id:idMap[n.id],relativePath,content,contentHash:await sha(content),action:'maintain_managed_links'});
      managedLinkUpdates.push({localId:n.id,relativePath,creatorPlanHash:owned.creatorPlanHash,baseHash:owned.contentHash,baseContent:owned.content,addedChildLinks:added});
    }
    for(const n of selected.filter(x=>x.kind==='Feature'&&!state.acceptedIds.has(x.id)))for(const kind of ['PRD','LLD','DB']){
      const stories=selected.filter(x=>x.parent===n.id),claims=[...new Set(stories.flatMap(x=>x.claims))].map(id=>F.claims.find(c=>c.id===id));
      const content=['# '+kind+'-DEMO-'+n.id+'：'+state.drafts.get(n.id).title,'','- 状态：待审技术候选；不是有效设计或编码授权','- 关联：'+idMap[n.id],'','## 可核对行为',...claims.map(c=>'- '+c.text+'；证据 '+c.evidence.fileId+':'+c.evidence.startLine+'–'+c.evidence.endLine),'','## 未知与限制',kind==='DB'?'实体字段、类型和持久化实现尚未核实；不能据接口名推造表结构。':kind==='LLD'?'只记录合成源码已观察约束；性能、部署和外部依赖未知，须另行设计确认。':'业务分组为推断，故事/SC/AC保持待澄清；不恢复历史授权。',...F.unknowns.map(x=>'- '+x),''].join('\n');
      targets.push({localId:kind+'-'+n.id,id:kind+'-DEMO-'+n.id,title:kind+'候选 · '+state.drafts.get(n.id).title,relativePath:'docs/'+kind+'/'+kind+'-DEMO-'+n.id+'-候选.md',content,contentHash:await sha(content),action:'create'});
    }
    const plan={schemaVersion:2,revision,ids:selected.map(n=>n.id),manifestHash:state.manifestHash,idMap:Object.fromEntries(selected.map(n=>[n.id,idMap[n.id]])),targets,managedLinkUpdates,references};
    plan.planHash=await sha(JSON.stringify(plan));
    if(state.revision!==revision||state.modified||selected.map(n=>n.id).join('|')!==F.nodes.filter(n=>state.selected.has(n.id)).map(n=>n.id).join('|'))return;
    state.plan=plan;state.simulation='normal';
    modal('核对本次接纳计划', '候选修订 '+revision+' · '+selected.length+'个节点 · 合成计划 DEMO-PLAN-01',
      '<div class="rr-callout">新增待澄清资料；仅对本run已创建且hash匹配的受管父项维护子链接。编号、正文和状态不改；本操作不授予编码权限。</div>'+
      '<div class="rr-code" id="plan-identity">Plan SHA256 '+esc(plan.planHash)+'<br>源码 Manifest '+esc(plan.manifestHash)+'<br>新增 '+targets.filter(t=>t.action==='create').length+' 项；维护受管链接 '+managedLinkUpdates.length+' 项；无写入引用 '+references.length+' 项。<br>修订 '+revision+' · 选中闭包 '+esc(plan.ids.join('、'))+'</div>'+
      '<p class="rr-prose">逐项展开核对实际输出正文与SHA256。下方正文就是本演示接纳包的精确内容；正式编号由可信宿主分配。已有目标、编号冲突或源码/修订/选择变化时旧计划失效，不换号、不覆盖。本包包含Plan及关联PRD/方案/数据约束候选。技术资料始终为待审，不因接纳升级为有效设计；无法从源码证明的数据结构明确保留未知。</p>'+
      '<div class="rr-plan-list">'+targets.map((t,i)=>{const u=managedLinkUpdates.find(x=>x.relativePath===t.relativePath);return '<details class="rr-plan-target" '+(i===0?'open':'')+'><summary><span class="rr-tag '+(u?'amber':'blue')+'">'+(u?'维护受管子链接':'新增文件')+'</span> '+esc(t.title||state.drafts.get(t.localId).title)+'<small>'+esc(t.localId)+' → '+esc(t.id)+'<br>'+esc(t.relativePath)+'</small></summary>'+(u?'<div class="rr-code">旧 SHA256 '+esc(u.baseHash)+'<br>新 SHA256 '+esc(t.contentHash)+'<br>创建journal计划 '+esc(u.creatorPlanHash)+'</div><details data-diff="'+esc(t.localId)+'"><summary>只读差异 · 仅新增以下子链接</summary><pre class="rr-code rr-diff">'+esc(u.addedChildLinks.map(x=>'+ '+x).join('\n'))+'</pre><p class="rr-muted">除上述受管链接行，其余旧字节逐字保持。</p></details><details data-before="'+esc(t.localId)+'"><summary>维护前完整正文 · 只读</summary><pre class="rr-code">'+esc(u.baseContent)+'</pre></details>':'<small>旧 SHA256 missing · 必须 create_new</small>')+'<small>新正文 SHA256 '+esc(t.contentHash)+'</small><details '+(!u?'open':'')+' data-after="'+esc(t.localId)+'"><summary>目标完整正文 · 只读</summary><pre class="rr-code" data-target-body="'+esc(t.localId)+'">'+esc(t.content)+'</pre></details></details>';}).join('')+'</div>'+
      (references.length?'<p class="rr-prose">仅引用不写入：'+references.map(r=>esc(r.id)).join('、')+'；既有编号保持。</p>':'')+
      (managedLinkUpdates.length?'<label class="rr-field">受管父项故障情景（离线演示）<select class="rr-input" id="managed-simulation"><option value="normal">hash匹配 · 正常维护</option><option value="manual">父项已人工修改 · 拒绝</option><option value="concurrent">提交间并发变更 · 拒绝</option><option value="interrupt">部分写入后中断 · 先对账</option><option value="unknown">结果未知 · 只查询不重放</option></select></label><p class="rr-prose">无法证明journal所有权、版本或互斥时阻断；第三方内容不回滚。中断或unknown先核旧/新hash，显式确认后仅续待写，不自动重放。</p>':'')+
      '<label class="rr-check"><input type="checkbox" id="accept-ack"><span>已核对本计划hash、修订、选中闭包、父子映射及逐项路径/正文；以待澄清资料接纳。</span></label><p id="plan-error" class="rr-muted" role="alert"></p>',
      closeButton+'<button class="rr-btn primary" data-action="accept" type="button">接纳选中候选（仿真）</button>');
    event('review.prepare',{revision,selected:plan.ids,planHash:plan.planHash});
  }
  function applyTarget(t,plan){const old=state.managedFiles.get(t.relativePath);state.managedFiles.set(t.relativePath,{...t,creatorPlanHash:old?.creatorPlanHash||plan.planHash});state.writes++;}
  function reconcilePending(){const plan=state.pendingPlan;modal('核对受管链接写入结果','只读核对原计划 '+esc(plan.planHash)+' · 未重放写入', '<div class="rr-code" id="plan-identity">Plan '+esc(plan.planHash)+'</div><div class="rr-plan-list">'+plan.targets.map(t=>{const done=state.pendingWritten.has(t.relativePath),u=plan.managedLinkUpdates.find(x=>x.relativePath===t.relativePath);return '<div class="rr-plan-target">'+esc(t.id)+' · '+(done?'新hash匹配 · 已写，不重写':'旧hash匹配 / missing · 待显式续接')+'<small>'+esc(t.relativePath)+'<br>旧 '+esc(u?.baseHash||'missing')+'<br>新 '+esc(t.contentHash)+'</small></div>';}).join('')+'</div><p class="rr-prose">第三方不同hash必须保持冲突，不回滚；真实软件重新核对journal/句柄CAS。此处仅内存仿真。</p><label class="rr-check"><input type="checkbox" id="resume-ack">已核对本计划，显式继续尚未应用目标</label><p id="resume-error" role="alert"></p>',closeButton+'<button class="rr-btn primary" data-action="resume-managed">只继续未写目标（仿真）</button>');event('review.reconcile',{automaticReplay:false});}
  function changeFixture(value) { state.queryMessage='';state.fixture=value; state.plan=null; event('fixture.change',{value}); render(); }
  document.addEventListener('input', e=> { const el=e.target; if(el.matches('[data-edit]')) { state.drafts.get(state.active)[el.dataset.edit]=['scope','excluded'].includes(el.dataset.edit)?(el.value?el.value.split('\n'):[]):el.value; state.modified=true; invalidate(); $('#save-revision').disabled=false; $('#draft-status').textContent='有未保存修改 · 草稿保留'; renderDecision(); } });
  document.addEventListener('change', e=> { if(e.target.matches('[data-check]'))selection(e.target.dataset.check,e.target.checked); if(e.target.id==='fixture')changeFixture(e.target.value);if(e.target.id==='managed-simulation')state.simulation=e.target.value;if(e.target.id==='query-mode')state.queryMode=e.target.value; });
  document.addEventListener('change', e=> { if(e.target.id==='evidence-state')loadEvidence(state.activeEvidence,e.target.value); });
  document.addEventListener('click', async e=> { const target=e.target.closest('button'); if(!target)return; if(target.dataset.node) { state.active=target.dataset.node; renderTree(); renderDetail(); if(innerWidth<=720)setMobile('detail'); return; } if(target.dataset.mobile) {setMobile(target.dataset.mobile);return;} if(target.dataset.evidence){await evidence(target.dataset.evidence);return;}
    const a=target.dataset.action;
    if(a==='close')$('#dialog').close();
    if(a==='evidence-close'){state.evidenceRequest++;$('#evidence-dialog').close();}
    if(a==='project-check'){ captureProject(); if(!state.project.name.trim()){toast('请填写项目名称');return;} target.disabled=true;target.textContent='检查目录中（仿真）…';await new Promise(resolve=>setTimeout(resolve,250));if(!$('#dialog').open)return;if(state.project.directory==='unreadable'){target.disabled=false;target.textContent='检查目录并继续';toast('无法读取目录；没有创建项目、读正文或发模型');event('directory.denied');return;} if(state.project.kind==='work'||state.project.directory==='empty'){ $('#dialog').close(); toast(state.project.kind==='work'?'已绑定办公项目（仿真），不触发源码逆向':'已创建空编码项目（仿真），不触发分析'); event('project.bound',{kind:state.project.kind,sourceReads:0,modelRequests:0});return;} analysisConfirm(); }
    if(a==='scenario-save'){const scenario=state.drafts.get(state.active).scenarios[state.editingScenario];for(const key of ['title','given','when','then','ac'])scenario[key]=$(`#scenario-${key}`).value;state.modified=true;invalidate();$('#dialog').close();renderDetail();renderDecision();event('scenario.edited',{revision:state.revision,evidenceRecheckRequired:true});}
    if(target.dataset.scenario!==undefined){scenarioEditor(Number(target.dataset.scenario));return;}
    if(a==='history'){showHistory();return;}
    if(a==='project-back'){state.project.model=$('#analysis-model').value;state.project.consent=$('#analysis-consent').checked;projectForm();}
    if(a==='bind-only'){ $('#dialog').close();event('project.bound-only',{sourceReads:state.sourceReads,modelRequests:state.modelRequests});toast('仅绑定项目；未读源码正文、未发送模型（仿真）');}
    if(a==='analysis-start'){ const model=$('#analysis-model').value, consent=$('#analysis-consent').checked;state.project.model=model;state.project.consent=consent;if(!model||!consent){$('#analysis-error').textContent=!model?'请明确选择分析模型，不会自动回退。':'请先明确同意本次源码发送范围。';return;}if(model==='unavailable'){ $('#analysis-error').textContent='所选模型已停用；不读取源码或静默切换模型。';return;}$('#dialog').close();state.sourceReads+=2;state.modelRequests++;state.scenarioStep=1;changeFixture('running');event('analysis.start',{simulated:true}); }
    if(a==='step'){ if(state.scenarioStep<4){state.scenarioStep++;renderDetail();}else{state.revision++;state.modified=false;changeFixture('review');event('analysis.completed',{simulated:true});} }
    if(a==='stop'){changeFixture('cancelled');event('analysis.cancelled');}
    if(a==='query'&&!state.pendingPlan){const mode=state.queryMode;event('analysis.query-request',{requestId:state.startRequestId,status:mode,automaticReplay:false});if(mode==='found'){state.queryRunId='DEMO-ANALYSIS-01';changeFixture('review');toast('已接回原任务 DEMO-ANALYSIS-01；未重发分析（仿真）');}else{state.queryMessage=mode==='missing'?'暂未找到原请求；结果仍未确认，可以再次查询。不会重新发送分析。':'原请求读取失败；结果仍未确认，原请求编号保留。请再次查询。';renderNotice();$('#query-mode').value=mode;}}
    if(a==='retry'){changeFixture('review');event('draft.reread');}
    if(a==='refresh'){state.revision++;state.modified=false;changeFixture('review');toast('已核对新快照，旧计划失效；人工文件未变（仿真）');}
    if(a==='reconcile'&&state.pendingPlan){reconcilePending();return;}
    if(a==='query'&&state.pendingPlan){reconcilePending();return;}
    if(a==='resume-managed'){const plan=state.pendingPlan;if(!plan||!$('#resume-ack').checked){$('#resume-error').textContent='请先核对当前旧/新hash并确认显式续接。';return;}for(const t of plan.targets)if(!state.pendingWritten.has(t.relativePath)){applyTarget(t,plan);state.pendingWritten.add(t.relativePath);}plan.ids.forEach(id=>state.acceptedIds.add(id));state.pendingPlan=null;$('#dialog').close();changeFixture('success');event('review.explicit-resume',{automaticReplay:false});return;}
    if(a==='reconcile'){modal('核对部分写入结果','结果未知时先查实际hash，不重复执行已完成写入。',`<div class="rr-plan-list"><div class="rr-plan-target">2个目标与本批 newHash 一致<small>认定本批已写；不会重写。</small></div><div class="rr-plan-target">3个目标不存在<small>保持待写，可在原计划仍有效时继续。</small></div><div class="rr-plan-target">第三方hash不一致将保持冲突<small>不回滚覆盖人工文件。</small></div></div><p class="rr-prose">本页为合成故障和恢复仿真，没有真实文件写入。</p>`,`${closeButton}<button class="rr-btn primary" data-action="resume-write" type="button">只继续未写目标（仿真）</button>`);event('review.reconcile');}
    if(a==='resume-write'){state.writes+=3;$('#dialog').close();changeFixture('success');event('review.resume',{newWrites:3});}
    if(a==='accept'){
      if(!$('#accept-ack').checked){planError('请先核对并确认本计划。');return;}
      const plan=state.plan;
      if(!plan||plan.revision!==state.revision||state.modified||plan.manifestHash!==state.manifestHash||plan.ids.join('|')!==F.nodes.filter(n=>state.selected.has(n.id)).map(n=>n.id).join('|')){planError('候选、源码或选择已变化；请关闭并重新准备。');return;}
      target.disabled=true;
      const {planHash,...payload}=plan,hash=await sha(JSON.stringify(payload));
      if(hash!==planHash||state.plan!==plan||plan.revision!==state.revision||state.modified){planError('计划指纹或修订已变化；请重新准备。');target.disabled=false;return;}
      if(['manual','concurrent'].includes(state.simulation)){planError(state.simulation==='manual'?'受管父项当前hash与journal旧hash不符：保留人工内容，旧计划拒绝。':'提交间父项变化或互斥占用：旧计划拒绝；不得覆盖并发内容。');target.disabled=false;return;}
      for(const u of plan.managedLinkUpdates){const f=state.managedFiles.get(u.relativePath);if(!f||f.contentHash!==u.baseHash){planError('journal所有权或旧hash不匹配；请先核对。');target.disabled=false;return;}}
      state.decisions.push({type:'accept',revision:state.revision,ids:[...plan.ids],planHash,targets:structuredClone(plan.targets),synthetic:true});
      if(['interrupt','unknown'].includes(state.simulation)){state.pendingPlan=plan;state.pendingWritten=new Set();const first=plan.targets.find(t=>t.action==='create');if(first){applyTarget(first,plan);state.pendingWritten.add(first.relativePath);}$('#dialog').close();changeFixture(state.simulation==='unknown'?'unknown':'partial');event('review.interrupted',{writes:state.pendingWritten.size,automaticReplay:false});return;}
      plan.targets.forEach(t=>applyTarget(t,plan));plan.ids.forEach(id=>state.acceptedIds.add(id));$('#dialog').close();changeFixture('success');event('review.accepted',{codingAuthorized:false});
    }
    if(a==='review-remaining'){state.selected=new Set(F.nodes.filter(n=>!state.acceptedIds.has(n.id)).flatMap(n=>[n.id,...ancestors(n.id)]));const next=F.nodes.find(n=>n.kind==='Story'&&!state.acceptedIds.has(n.id));if(next)state.active=next.id;changeFixture('review');event('review.remaining',{accepted:[...state.acceptedIds]});}
    if(a==='reject-confirm'){state.decisions.push({type:'reject',revision:state.revision,synthetic:true});$('#dialog').close();changeFixture('rejected');event('review.rejected',{writes:0});}
  });
  function historyRows() {
    if (state.fixture === 'history-multi') return F.coverage.history.map(key => ({ key, definition: F.coverage.views[key], view: makeCoverageView(F.coverage.views[key]), entries: null }));
    const view = currentCoverageView();
    return [...state.revisions.keys()].sort((a,b)=>b-a).map(revision => ({ key: '', definition: null, view: view ? {...view, revision} : null, entries: state.revisions.get(revision) }));
  }
  function historyRowTitle(row) {
    const nodeId = row.definition?.titleNode || state.active;
    return state.drafts.get(nodeId)?.title || '候选修订';
  }
  function showHistory(){
    const rows = historyRows();
    const content = '<p class="rr-prose">每条草稿使用自己的 <code>RevisionView.coverage</code> 与 <code>proposal.snapshotId</code>；列表只显示该行摘要，进入修订后显示完整覆盖卡片。当前草稿、选择、活动节点与接纳计划不改变。</p><div class="rr-history-list">'+rows.map(row=>{
      const v = row.view;
      const draftId = v?.draftId || 'DEMO-CURRENT';
      const revision = v?.revision || 1;
      const status = v ? stateLabel(v.state) : '状态未知（视图未提供状态）';
      const tone = v ? stateTone(v.state) : 'unknown';
      const identity = v ? `<br>快照 ${esc(shortHash(v.proposal.snapshotId))} · Manifest ${esc(shortHash(v.proposal.manifestHash))}` : '';
      const summary = v ? `<br>${esc(coverageSummary(v.coverage))}` : '';
      return `<section class="rr-history-card" data-history-key="${esc(row.key)}" data-history-draft-row="${esc(draftId)}">
        <header class="rr-history-head"><div><strong>${esc(historyRowTitle(row))}</strong><p>草稿 ${esc(draftId)} · 当前修订 ${esc(revision)}</p></div><span class="rr-state rr-state-${tone}">${esc(status)}</span></header>
        <div class="rr-history-meta">${identity.replace(/^<br>/, '')}${summary}<br>覆盖与快照仅来自本行 RevisionView；列表不展开遗漏卡片。</div>
        <div class="rr-history-actions">
          <button class="rr-btn" type="button" data-history-current="true" data-history-draft="${esc(draftId)}" data-history-key="${esc(row.key)}" data-history-revision="${esc(revision)}">查看当前修订（只读）</button>
          ${v && v.revision > 1 ? `<label class="rr-history-revision"><span>指定历史修订（1–${v.revision-1}）</span><input class="rr-input" inputmode="numeric" data-history-input="true" value="${v.revision-1}" aria-label="为草稿 ${esc(draftId)} 指定历史修订"><button class="rr-btn" type="button" data-history-specified="true" data-history-draft="${esc(draftId)}" data-history-key="${esc(row.key)}" data-history-max="${v.revision-1}">打开只读</button></label><p class="rr-history-error" role="alert"></p>` : '<span class="rr-muted rr-history-first">当前为首个修订，暂无更早历史。</span>'}
        </div>
        <p class="rr-history-readonly">打开后只替换本次历史查看内容；当前草稿、选择、活动节点与接纳计划保持不变。</p>
      </section>`;
    }).join('')+'</div><p class="rr-prose">已接纳决定 '+state.decisions.filter(d=>d.type==='accept').length+' 条；拒绝决定 '+state.decisions.filter(d=>d.type==='reject').length+' 条。刷新不冒称持久恢复。</p>';
    modal('候选修订历史','内存合成记录 · 每行来自一个 RevisionView · 不代表软件已持久化', content, '<button class="rr-btn" data-action="close">返回当前审核</button>');
  }
  function openHistoryRevision(row, revision) {
    const revisionDefinition=row.definition?.historyRevisions?.[String(revision)];
    const rawEntries=revisionDefinition?.entries || row.entries || F.nodes.map(n=>[n.id,state.drafts.get(n.id)]);
    const entries=rawEntries.every(Array.isArray) ? rawEntries : rawEntries.map(entry=>[entry.id,entry]);
    const view=revisionDefinition
      ? {...makeCoverageView({...row.definition, ...revisionDefinition, revision}), state: row.view.state}
      : row.view ? {...row.view, revision} : null;
    const snapshotLine=view ? `<div class="rr-code">该修订快照 ${esc(view.proposal.snapshotId)}<br>Manifest ${esc(view.proposal.manifestHash)}<br>coverage 与 snapshot 来自修订 ${esc(revision)} 的同一个 RevisionView；状态来自当前草稿 head</div>` : '';
    const stateLine=view ? `<div class="rr-callout"><strong>该草稿当前状态：${esc(stateLabel(row.view?.state))}</strong><p>状态来自当前草稿 head，不解释为该历史时点的状态。历史正文只读；旧决定与覆盖不能继承为当前快照的新授权。</p></div>` : '';
    modal('候选修订 '+esc(revision)+' · 只读','草稿 '+esc(row.view?.draftId || 'DEMO-CURRENT')+' · 查看历史不替换当前草稿、选择、活动节点或接纳计划',
      stateLine+
      '<div class="rr-callout">当前审核草稿保持不变。这里只显示该修订的冻结快照、覆盖与正文；不写入文件，不产生决定。</div>'+
      (view?coverageBlock(view,{history:true}):'')+snapshotLine+
      '<div class="rr-plan-list">'+entries.map(([id,d])=>'<section class="rr-plan-target" data-history-body="'+esc(revision)+'"><strong>'+esc(d.title)+'</strong><small>'+esc(id)+' · 修订 '+esc(revision)+' · 只读</small><p class="rr-prose">'+esc(d.value)+'</p>'+(d.scenarios||[]).map(s=>'<p class="rr-prose">'+esc(s.id)+' · '+esc(s.title)+'<br>Given '+esc(s.given)+'<br>When '+esc(s.when)+'<br>Then '+esc(s.then)+'<br>AC '+esc(s.ac)+'</p>').join('')+'</section>').join('')+'</div>',
      '<button class="rr-btn" data-action="close">返回当前审核</button>');
  }
  document.addEventListener('click',e=>{
    const currentButton=e.target.closest('[data-history-current]');
    const specifiedButton=e.target.closest('[data-history-specified]');
    const button=currentButton||specifiedButton;
    if(!button)return;
    const key=button.dataset.historyKey, draftId=button.dataset.historyDraft;
    const row=historyRows().find(item => item.key === key && item.view?.draftId === draftId);
    if(!row)return;
    if(currentButton){openHistoryRevision(row,row.view?.revision||1);return;}
    const card=specifiedButton.closest('.rr-history-card');
    const input=card?.querySelector('[data-history-input]');
    const error=card?.querySelector('.rr-history-error');
    const revision=Number(input?.value);
    const max=Number(specifiedButton.dataset.historyMax);
    if(!Number.isInteger(revision)||revision<1||revision>max){
      if(error)error.textContent=`请输入 1–${max} 的整数修订号；当前修订 ${row.view?.revision} 请使用“查看当前修订（只读）”。`;
      input?.setAttribute('aria-invalid','true');
      return;
    }
    if(error)error.textContent='';
    input?.removeAttribute('aria-invalid');
    openHistoryRevision(row,revision);
  });
  $('#new-project').addEventListener('click',projectForm);
  $('#analyze').addEventListener('click',analysisConfirm);
  $('#scope').addEventListener('click',scopeDialog);
  $('#theme').addEventListener('click',()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';$('#theme').textContent=document.documentElement.dataset.theme==='dark'?'切换浅色':'切换深色';});
  $('#select-all').addEventListener('click',()=>{state.selected=state.selected.size===F.nodes.length?new Set():new Set(F.nodes.map(n=>n.id));invalidate();renderTree();renderDecision();});
  $('#prepare').addEventListener('click',planPreview);
  $('#reject').addEventListener('click',()=>modal('拒绝本次逆向候选？',`修订 ${state.revision} · 拒绝后保留历史供追溯`, '<p class="rr-prose">拒绝只改变本次候选的审阅状态。源码、已有需求和人工草稿不删除、不覆盖；不能通过拒绝取消原有业务需求。</p>',`${closeButton}<button class="rr-btn danger" data-action="reject-confirm" type="button">确认拒绝（仿真）</button>`));
  $('#detail').addEventListener('click',e=>{if(e.target.id==='save-revision'){for(const d of state.drafts.values())for(const k of ['scope','excluded'])d[k]=d[k].map(x=>x.trim()).filter(Boolean);state.revision++;state.revisions.set(state.revision,structuredClone([...state.drafts]));state.modified=false;invalidate();renderTree();renderNotice();renderDetail();renderDecision();event('proposal.revision',{revision:state.revision});toast('已保存新修订；旧接纳计划失效（仿真）');}});
  const observer=new MutationObserver(()=>{document.querySelectorAll('.rr-scenario').forEach((el,index)=>{if(el.querySelector('[data-scenario]'))return;const button=document.createElement('button');button.className='rr-text';button.type='button';button.dataset.scenario=String(index);button.textContent='编辑场景与AC';button.disabled=['success','rejected','no-permission','partial'].includes(state.fixture)||state.acceptedIds.has(state.active);el.append(button);});});observer.observe($('#detail'),{childList:true,subtree:true});
  $('#dialog').addEventListener('cancel',()=>event('dialog.dismissed'));
  window.RRV_DESIGN={state,fixture:F,ready,setFixture:changeFixture,select:selection,showEvidence:evidence,showHistory,version:'UI-CR111-FEAT005-v1.6-candidate.1',synthetic:true};
  render();$('#theme').textContent=document.documentElement.dataset.theme==='dark'?'切换浅色':'切换深色';
})();
