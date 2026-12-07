(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = x => String(x).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels = {frontend_only:'纯前端',backend_only:'纯后端',fullstack:'前后端',desktop_app:'桌面应用',cli_or_service:'命令／服务',unknown:'待识别'};
  const typeLabels = {system:'系统核验',exec:'模型执行',review:'独立评审',human:'人工核对'};
  const nodes = [
    ['R01','system','源码预检与基线冻结','锁定本次允许源码、排除项和读取基线。','codebase_context:v1'],
    ['R02','system','项目画像识别','根据源码确认交互、服务、存储和集成表面；不确定项保留。','project_profile:v1'],
    ['R03','exec','源码表面清单与分片规划','建立入口、动作、接口、权限、状态和写入的取证账本。','surface_inventory:v1'],
    ['R04','exec','交互能力取证','取证页面、操作、状态、权限、错误与恢复。','capability_shard:v1'],
    ['R05','exec','服务与命令能力取证','取证 API、IPC、任务、状态机、权限及副作用。','capability_shard:v1'],
    ['R06','exec','数据与外部集成取证','区分本地实现和外部调用，保留数据约束与未知项。','capability_shard:v1'],
    ['R07','exec','业务归并与需求树生成','读取全部激活分片，形成唯一 E/F/S/AC 树并去重。','requirements_candidate:v1'],
    ['R08','system','需求结构与证据校验','父链、非空故事、验收标准、引用及同代证据必须有效。','requirements_validation:v1'],
    ['R09','exec','需求与设计资料整理','生成 PRD、现状方案和适用 UI／DB 草稿，标记未知。','design_candidate:v1'],
    ['R10','system','整包与覆盖校验','检查完整受管正文、分类资料、全部已知表面的处置。','candidate_bundle:v1'],
    ['R11','review','独立语义评审','只审核已冻结候选和证据；不生成或合并需求。','semantic_review:v1'],
    ['R12','human','人工核对与接纳','逐项查看证据和缺口，通过既有接纳流程保护人工资料。','人工决定']
  ];
  const params = new URLSearchParams(location.search);
  const state = {profile:labels[params.get('profile')] ? params.get('profile') : 'fullstack',integration:params.get('integration') !== '0',fixture:params.get('fixture') || 'draft',confirmed:false,consent:false,editing:null,custom:{},draftNumber:1};
  document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  const applicability = id => {
    if (state.profile === 'unknown' && ['R04','R05','R06'].includes(id)) return 'unknown';
    if (id === 'R04' && ['backend_only','cli_or_service'].includes(state.profile)) return 'na';
    if (id === 'R05' && state.profile === 'frontend_only') return 'na';
    if (id === 'R06' && !state.integration) return 'na';
    return 'active';
  };
  const invalidate = () => {state.confirmed=false;state.consent=false;$('#consent').checked=false;$('#consentBtn').disabled=true;};
  const tell = text => {$('#toast').textContent=text;};
  const reason = id => id === 'R04' ? '已确认无 UI 实现，交互分析不适用；不补造网页。' : id === 'R05' ? '纯前端没有服务实现；远端 API 调用仍在集成分片分析。' : '扫描允许源码未发现存储或外部集成表面，保留扫描范围与不适用依据。';
  const renderFlow = () => {
    $('#flow').innerHTML=nodes.map(n => {
      const [id,type,title,desc,output]=n, app=applicability(id);
      const fail=state.fixture==='failed' && id==='R08';
      const badge=fail ? '校验失败' : app==='na' ? '不适用' : app==='unknown' ? '需探查' : ['R04','R05','R06'].includes(id) ? '条件分片' : '必需';
      return `${id==='R04'?'<div class="branch-label">R04～R06 按表面条件取证，可并行；全部活跃分片完成后归并</div>':''}<button class="node ${type} ${app==='na'?'na':''} ${fail?'failed':''}" data-node="${id}"><span class="node-top"><span>${id} · ${typeLabels[type]}</span><span class="tag ${fail?'danger':app==='unknown'?'warning':''}">${badge}</span></span><strong>${esc(state.custom[id]?.title || title)}</strong><p>${esc(app==='na'?reason(id):desc)}</p></button>${id!=='R12'?'<div class="connector"></div>':''}`;
    }).join('');
    document.querySelectorAll('[data-node]').forEach(b=>b.addEventListener('click',()=>openNode(b.dataset.node)));
    const active=nodes.filter(n=>applicability(n[0])==='active').length;
    $('#flowSummary').textContent=`12 个职责节点 · ${active} 个适用 · ${12-active} 个不适用／待判定`;
  };
  const tree = () => `<div class="tree"><b>候选需求树 · 固定合成样例</b><details open><summary>EPIC-DEMO-001 · 可靠接管已有项目</summary><details open><summary>FEAT-DEMO-001 · 审核逆向候选</summary><div class="story"><strong>STORY-DEMO-001 · 查看证据后选择接纳</strong><p>作为项目使用者，我希望逐项核对源码依据，以便确认实际业务能力。</p><ul><li>AC-DEMO-01：打开故事时，展示父特性、源码引用和未验证状态。</li><li>AC-DEMO-02：候选有缺口时，明确未知，不标记已验收。</li></ul><p>证据：src/demo/review.ts:20–36（合成路径）</p><p>分组：推断 · 候选状态：未验证</p></div></details></details><details><summary>另外 2 个特性／5 个故事</summary><p>合成夹具另含运行观察和失败恢复，计数同源；此处压缩展示，用于测试长候选。</p></details></div>`;
  const renderResult = () => {
    const f=state.fixture;
    const failedProducer=state.profile==='frontend_only'?'R04':'R05';
    if (['draft','empty','no_config','no_permission'].includes(f)) {
      const msg={draft:['等待开始','确认计划和源码发送后，再按本模板执行。'],empty:['未发现产品源码','空目录不启动逆向。可继续绑定目录。'],no_config:['尚未配置执行模型','绑定可用 CLI／模型后才能启动；草稿仍可保存。'],no_permission:['目录不可读取','检查已绑定目录权限；本次不读取正文、不启动模型。']}[f];
      $('#result').innerHTML=`<div class="notice"><b>${msg[0]}</b><p>${msg[1]}</p></div><h3>预期出口</h3><p>Epic → Feature → Story → AC</p><p>PRD／现状技术方案／适用 UI 与 DB 草稿</p><p>源码证据／覆盖账本／冲突与未知</p><h3>质量门</h3><p>结构 → 证据 → 覆盖 → 语义评审 → 人工接纳</p><div class="notice warning">相似度：未做基线对照。生成数量或自评不能证明 90%／95%／98%。</div>`;
      return;
    }
    if(f==='running') {$('#result').innerHTML='<div class="notice"><b>正在取证 · 合成状态</b><p>R04 已封存；R05 正在读取接口及状态变化；R06 等待证据核对。</p></div><h3>中间成果</h3><p>2 个分片已出现能力线索。尚未归并 E/F/S，不展示最终计数。</p><div class="notice warning">后台进度不满足业务出口完成；所有激活分片完成后才进入归并。</div>';return;}
    const failed=f==='failed',partial=f==='partial';
    $('#result').innerHTML=`<div class="notice ${failed?'danger':partial?'warning':''}"><b>${failed?'R08 业务产物校验失败':partial?'整包 partial · 覆盖仍有缺口':'评审通过 · 待人工核对'}</b><p>${failed?`${failedProducer} 只返回 plans 文件路径，没有发布完整受管正文。R07～R11 不能继续放行。`:partial?'SURF-DEMO-011／012 权限与恢复分支未取证，不能标完整成功。':'结构、证据、覆盖和语义评审完成，尚未接纳；所有业务断言仍为候选。'}</p></div><div class="stats"><div class="stat"><b>${failed?'—':'1'}</b><span>史诗</span></div><div class="stat"><b>${failed?'—':'3'}</b><span>特性</span></div><div class="stat"><b>${failed?'—':'6'}</b><span>故事</span></div></div><div class="metric"><span>已知表面取证</span><b>${failed?'待核验':partial?'10 / 12':'12 / 12'}</b></div><div class="metric"><span>已知表面处置</span><b>${failed?'待核验':partial?'10 / 12':'12 / 12'}</b></div><div class="metric"><span>证据与父链</span><b>${failed?'未通过':'当前已核项有效'}</b></div><div class="metric"><span>与 A 相似度</span><b>未做基线对照</b></div>${failed?`<h3>定位与返工</h3><p>责任生产者 ${failedProducer} · ISSUE-DEMO-01 · 必需出口 capability_shard:v1 缺失。</p><button id="reworkBtn">查看定向返工</button>`:tree()}<h3>设计资料</h3><div class="doc-row"><span>PRD／现状技术方案</span><span>${failed?'未生成':'源码可证草稿'}</span></div><div class="doc-row"><span>UI 页面与状态</span><span>${['backend_only','cli_or_service'].includes(state.profile)?'不适用':failed?'未生成':'草稿 · 原意图未知'}</span></div><div class="doc-row"><span>数据／接口</span><span>${failed?'未生成':state.integration?'部分约束可证':'不适用 · 有扫描依据'}</span></div><div class="notice warning"><b>冲突与未知</b><p>无证据的历史需求、原编号、原设计意图和验收记录保留未知。接纳前保护已有人工资料。</p></div>${!failed?`<label class="check"><input id="selectStory" type="checkbox" ${partial?'disabled':''}> 选择合成候选子树</label><button id="acceptBtn" disabled>接纳所选 · 演示</button>`:''}`;
    $('#reworkBtn')?.addEventListener('click',()=>tell(`定位 ${failedProducer} 补交完整受管产物；未配置返工预算时等待处理，不自动追加模型调用。`));
    $('#selectStory')?.addEventListener('change',e=>{$('#acceptBtn').disabled=!e.target.checked;});
    $('#acceptBtn')?.addEventListener('click',()=>tell('演示：进入既有接纳复核；没有写入任何正式文件。'));
  };
  const render = () => {
    $('#profile').value=state.profile;$('#integration').checked=state.integration;$('#fixture').value=state.fixture;
    $('#profileReason').textContent=state.profile==='unknown' ? '画像依据不足，分片保留待探查；不能把没找到当成不适用。' : `初步画像：${labels[state.profile]}。依据为固定合成目录与入口线索；运行冻结源码后再核实。`;
    $('#adaptation').innerHTML=['R04','R05','R06'].map(id=>`<div class="adapt-row"><b>${id} ${nodes.find(n=>n[0]===id)[2]}</b><p>${applicability(id)==='na'?reason(id):applicability(id)==='unknown'?'需从允许源码补证；当前无法确认是否适用。':'检测到相应表面，已启用。仅在已确认槽位中适配。'}</p></div>`).join('')+'<p>范围：只读产品源码；docs、测试、历史、缓存和敏感区域排除。具体字节清单及画像绑定运行快照。</p>';
    const runFixture=['running','failed','partial','ready'].includes(state.fixture);
    $('#planStatus').textContent=runFixture?'运行快照 · 合成状态':state.confirmed?'计划已确认':'模板草稿 · 未确认';
    $('#planMeta').textContent=runFixture?`${labels[state.profile]} · 演示已冻结计划与发送范围`:`草稿 ${state.draftNumber} · ${labels[state.profile]} · ${state.consent?'源码发送已同意（演示）':'尚未同意源码发送'}`;
    const blocked=['empty','no_config','no_permission'].includes(state.fixture)||state.profile==='unknown';
    $('#confirmBtn').disabled=blocked||state.fixture!=='draft';
    $('#startBtn').disabled=blocked||state.fixture!=='draft'||!state.confirmed||!state.consent;
    $('#startNote').textContent=state.fixture==='draft' ? (blocked?'先处理配置、范围或画像缺项':state.confirmed&&state.consent?'可开始演示':'草稿不会执行'):'当前仅为状态回放';
    renderFlow();renderResult();
  };
  const openNode = id => {
    const n=nodes.find(n=>n[0]===id);state.editing=id;
    $('#nodeHeading').textContent=`${id} · ${typeLabels[n[1]]}`;
    $('#nodeBody').innerHTML=`<label>节点名称<input id="nodeTitle" type="text" value="${esc(state.custom[id]?.title||n[2])}"></label><label>任务说明<textarea id="nodePrompt">${esc(state.custom[id]?.prompt||n[3])}</textarea></label><h3>必需出口</h3><code>${n[4]}</code><h3>输入与完成条件</h3><p>读取已确认范围内、同一快照的完整受管上游正文。系统核验产物、来源和业务约束后才发布出口。</p><div class="gate">默认模板质量门不可删除。进度、路径或进程退出不能代替业务产物。</div><h3>项目适配</h3><p>${applicability(id)==='na'?reason(id):'按画像激活，未知保留。修改发送范围、模型或预算需要重新确认。'}</p><h3>责任与恢复</h3><p>校验失败定位到生产者的新尝试。新产物版本使受影响下游失效，旧引用可审计；未配置返工预算不追加调用。</p>`;
    $('#nodeSave').disabled=state.fixture!=='draft';$('#nodeDialog').showModal();
  };
  $('#profile').addEventListener('change',e=>{state.profile=e.target.value;invalidate();render();tell('画像已调整；旧计划与源码发送同意失效。');});
  $('#integration').addEventListener('change',e=>{state.integration=e.target.checked;invalidate();render();});
  $('#fixture').addEventListener('change',e=>{state.fixture=e.target.value;invalidate();render();tell('已载入合成状态，不启动真实任务。');});
  $('#themeBtn').addEventListener('click',()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';});
  $('#saveBtn').addEventListener('click',()=>tell('演示草稿已保留在当前页面内存；未保存或发布到真实平台。'));
  $('#reverseBtn').addEventListener('click',()=>$('#existingDialog').showModal());
  $('#keepExisting').addEventListener('click',()=>$('#existingDialog').close());
  $('#createNew').addEventListener('click',()=>{state.draftNumber++;state.custom={};state.fixture='draft';invalidate();$('#existingDialog').close();render();tell('演示另建草稿；真实平台须保留原稿，本页面仅展示新草稿。');});
  $('#confirmBtn').addEventListener('click',()=>{state.confirmed=true;render();$('#consentDialog').showModal();});
  $('#consent').addEventListener('change',e=>{$('#consentBtn').disabled=!e.target.checked;});
  $('#consentBtn').addEventListener('click',()=>{state.consent=$('#consent').checked;$('#consentDialog').close();render();});
  $('#startBtn').addEventListener('click',()=>{state.fixture='running';render();tell('已进入运行演示；没有读取源码、调用模型或创建真实 Run。');});
  $('#nodeSave').addEventListener('click',()=>{state.custom[state.editing]={title:$('#nodeTitle').value.trim()||nodes.find(n=>n[0]===state.editing)[2],prompt:$('#nodePrompt').value};invalidate();$('#nodeDialog').close();render();tell('节点修改仅影响草稿，旧确认失效。');});
  document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>document.getElementById(b.dataset.close).close()));
  render();
})();
