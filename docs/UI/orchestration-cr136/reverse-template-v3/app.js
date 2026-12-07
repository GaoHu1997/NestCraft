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
    ['R11-ACCEPT','exec','整轮双向源码验收','读取冻结源码全轮范围与完整候选树，双向核对；整轮分区完成前不返工，结束后一次汇总全部问题。','acceptance_report:v1'],
    ['R11','review','独立语义评审','只审核已冻结候选和证据；不生成或合并需求。验收未通过时不放行。','semantic_review:v1'],
    ['R12','human','人工核对与接纳','逐项查看证据和缺口，通过既有接纳流程保护人工资料。','人工决定']
  ];
  const params = new URLSearchParams(location.search);
  const state = {profile:labels[params.get('profile')] ? params.get('profile') : 'fullstack',integration:params.get('integration') !== '0',fixture:params.get('fixture') || 'recovery_loop',confirmed:false,consent:false,editing:null,custom:{},draftNumber:1};
  document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  const acceptanceFixtures = new Set(['accept_round1','accept_round2','accept_limit','accept_passed']);
  const legacy = () => state.fixture === 'legacy_v2';
  const visibleNodes = () => legacy() ? nodes.filter(n => n[0] !== 'R11-ACCEPT') : nodes;
  const roundLabels = {checking:'验收中',collecting:'收集中',passed:'通过',rework_ready:'全轮问题已汇总 · 待返工',incomplete:'验收不完整',limit_reached:'达到上限 · 未通过'};
  const roundClass = status => status === 'passed' ? 'success' : status === 'incomplete' || status === 'checking' || status === 'collecting' ? 'warning' : 'danger';
  const issue = (issueId,kind,producerNodeId,expectedChange,entityIds=[]) => ({issueId,kind,producerNodeId,expectedChange,entityIds});
  const acceptanceFixture = () => {
    const base = {maxAcceptanceRounds:3,limitReached:false};
    if (state.fixture === 'accept_round1') return {...base,nextRoundNo:2,rounds:[
      {roundNo:1,candidateRevision:1,candidateHash:'sha256:9f2c11a0c4d1',status:'rework_ready',checked:'12 / 12',issues:[
        issue('ISS-101','入口漏扫','r03','补齐设置页快捷键入口及原入口清单证据。'),
        issue('ISS-102','证据不足','r05','补齐任务取消的状态迁移与错误恢复证据。',['STORY-DEMO-002'])
      ],closed:0}
    ],candidates:[{revision:1,hash:'sha256:9f2c11a0c4d1',roundNo:1,report:'rework_ready · 2 个问题'}]};
    if (state.fixture === 'accept_round2') return {...base,nextRoundNo:3,rounds:[
      {roundNo:1,candidateRevision:1,candidateHash:'sha256:9f2c11a0c4d1',status:'rework_ready',checked:'12 / 12',issues:[
        issue('ISS-101','入口漏扫','r03','补齐设置页快捷键入口及原入口清单证据。'),
        issue('ISS-102','证据不足','r05','补齐任务取消的状态迁移与错误恢复证据。',['STORY-DEMO-002'])
      ],closed:0},
      {roundNo:2,candidateRevision:2,candidateHash:'sha256:41ab70e8d2f9',status:'rework_ready',checked:'12 / 12',issues:[
        issue('ISS-201','行为遗漏或含糊','r07','把会话取消后的恢复行为写入对应故事与验收标准。',['STORY-DEMO-003']),
        issue('ISS-202','与源码矛盾','r06','修正外部请求失败边界，删除与源码不一致的自动重试描述。',['STORY-DEMO-004'])
      ],closed:2}
    ],candidates:[
      {revision:1,hash:'sha256:9f2c11a0c4d1',roundNo:1,report:'rework_ready · 历史可查'},
      {revision:2,hash:'sha256:41ab70e8d2f9',roundNo:2,report:'rework_ready · 2 个新问题'}
    ]};
    if (state.fixture === 'accept_limit') return {...base,nextRoundNo:4,limitReached:true,rounds:[
      {roundNo:1,candidateRevision:1,candidateHash:'sha256:9f2c11a0c4d1',status:'rework_ready',checked:'12 / 12',issues:[issue('ISS-101','入口漏扫','r03','补齐设置页快捷键入口及原入口清单证据。')],closed:0},
      {roundNo:2,candidateRevision:2,candidateHash:'sha256:41ab70e8d2f9',status:'rework_ready',checked:'12 / 12',issues:[issue('ISS-201','行为遗漏或含糊','r07','把会话取消后的恢复行为写入对应故事与验收标准。',['STORY-DEMO-003'])],closed:1},
      {roundNo:3,candidateRevision:3,candidateHash:'sha256:be7304c1a8e2',status:'limit_reached',checked:'12 / 12',issues:[issue('ISS-301','跨域冲突','r09','解决界面描述与后端执行分支对同一状态的冲突。',['STORY-DEMO-005'])],closed:1}
    ],candidates:[
      {revision:1,hash:'sha256:9f2c11a0c4d1',roundNo:1,report:'rework_ready · 历史可查'},
      {revision:2,hash:'sha256:41ab70e8d2f9',roundNo:2,report:'rework_ready · 历史可查'},
      {revision:3,hash:'sha256:be7304c1a8e2',roundNo:3,report:'limit_reached · 最后一轮仍可查'}
    ]};
    if (state.fixture === 'accept_passed') return {...base,nextRoundNo:3,rounds:[
      {roundNo:1,candidateRevision:1,candidateHash:'sha256:9f2c11a0c4d1',status:'rework_ready',checked:'12 / 12',issues:[issue('ISS-101','入口漏扫','r03','补齐设置页快捷键入口及原入口清单证据。')],closed:0},
      {roundNo:2,candidateRevision:2,candidateHash:'sha256:41ab70e8d2f9',status:'passed',checked:'12 / 12',issues:[],closed:1}
    ],candidates:[
      {revision:1,hash:'sha256:9f2c11a0c4d1',roundNo:1,report:'rework_ready · 历史可查'},
      {revision:2,hash:'sha256:41ab70e8d2f9',roundNo:2,report:'passed · 已核对'}
    ]};
    return null;
  };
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
    const shown=visibleNodes(), acceptance=acceptanceFixture();
    const latest=acceptance?.rounds[acceptance.rounds.length-1];
    $('#flow').innerHTML=shown.map(n => {
      const [id,type,title,desc,output]=n, app=applicability(id);
      const fail=(state.fixture==='failed' && id==='R08') || (id==='R11-ACCEPT' && latest?.status==='limit_reached');
      const gated=id==='R11' && acceptance && latest?.status!=='passed';
      const gate=id==='R11-ACCEPT' && latest ? {text:roundLabels[latest.status],cls:roundClass(latest.status)} : gated ? {text:'验收未放行',cls:'warning'} : null;
      const badge=fail ? '上限未通过' : gate ? gate.text : app==='na' ? '不适用' : app==='unknown' ? '需探查' : ['R04','R05','R06'].includes(id) ? '条件分片' : '必需';
      const tagClass=fail||gate?.cls==='danger' ? 'danger' : gate?.cls==='warning'||app==='unknown' ? 'warning' : gate?.cls==='success' ? 'success' : '';
      return `${id==='R04'?'<div class="branch-label">R04～R06 按表面条件取证，可并行；全部活跃分片完成后归并</div>':''}<button class="node ${type} ${app==='na'?'na':''} ${fail?'failed':''}" data-node="${id}"><span class="node-top"><span>${id} · ${typeLabels[type]}</span><span class="tag ${tagClass}">${badge}</span></span><strong>${esc(state.custom[id]?.title || title)}</strong><p>${esc(app==='na'?reason(id):desc)}</p></button>${id!=='R12'?'<div class="connector"></div>':''}`;
    }).join('');
    document.querySelectorAll('[data-node]').forEach(b=>b.addEventListener('click',()=>openNode(b.dataset.node)));
    const active=shown.filter(n=>applicability(n[0])==='active').length;
    $('#flowSummary').textContent=`${shown.length} 个职责节点 · ${active} 个适用 · ${shown.length-active} 个不适用／待判定`;
  };
  const tree = () => `<div class="tree"><b>候选需求树 · 固定合成样例</b><details open><summary>EPIC-DEMO-001 · 可靠接管已有项目</summary><details open><summary>FEAT-DEMO-001 · 审核逆向候选</summary><div class="story"><strong>STORY-DEMO-001 · 查看证据后选择接纳</strong><p>作为项目使用者，我希望逐项核对源码依据，以便确认实际业务能力。</p><ul><li>AC-DEMO-01：打开故事时，展示父特性、源码引用和未验证状态。</li><li>AC-DEMO-02：候选有缺口时，明确未知，不标记已验收。</li></ul><p>证据：src/demo/review.ts:20–36（合成路径）</p><p>分组：推断 · 候选状态：未验证</p></div></details></details><details><summary>另外 2 个特性／5 个故事</summary><p>合成夹具另含运行观察和失败恢复，计数同源；此处压缩展示，用于测试长候选。</p></details></div>`;
  const renderAcceptance = a => {
    const latest=a.rounds[a.rounds.length-1], pass=latest.status==='passed', limit=latest.status==='limit_reached';
    const heading=limit?'已达到验收轮次上限，未通过':pass?`第 ${latest.roundNo} 轮整轮源码验收通过`:`第 ${latest.roundNo} 轮验收 · ${roundLabels[latest.status]}`;
    return `<div class="notice ${pass?'success':'danger'}"><b>${heading}</b><p>验收节点 <code>r11_accept</code> 读取冻结源码全轮范围与完整候选树；全部必需分区和跨区核对完成前不返工，完成后一次汇总本轮全部问题。${pass?'只有 complete 且 passed 才放行独立评审与人工接纳。':'未通过不标绿、不放行 r11 与 r12。'}</p><p>默认 ${a.maxAcceptanceRounds} 轮包含首次，最多两批自动返工；nextRoundNo=${a.nextRoundNo}${a.limitReached?' · limitReached=true · 不再自动开轮':' · limitReached=false'}。</p></div>
      <div class="metric"><span>整轮范围</span><b>冻结清单全部路径 · 双向核对 ${latest.checked}</b></div>
      <div class="metric"><span>本轮问题 / 已关闭上轮</span><b>${latest.issues.length} / ${latest.closed}</b></div>
      <h3>验收轮次</h3><div class="round-list">${a.rounds.map(r=>`<details class="round ${roundClass(r.status)}" ${r.roundNo===latest.roundNo?'open':''}><summary><b>第 ${r.roundNo} 轮</b><span class="tag ${roundClass(r.status)==='danger'?'danger':roundClass(r.status)==='warning'?'warning':'success'}">${roundLabels[r.status]}</span><code>${r.candidateHash}</code></summary><p>候选修订 ${r.candidateRevision} · 冻结清单已处置 ${r.checked} · 上轮关闭 ${r.closed} 项</p>${r.issues.length?`<ul>${r.issues.map(i=>`<li><b>${esc(i.issueId)}</b> · ${esc(i.kind)} · 责任 ${esc(i.producerNodeId)}：${esc(i.expectedChange)}${Array.isArray(i.entityIds)&&i.entityIds.length?`（实体 ${i.entityIds.map(esc).join('、')}）`:''}</li>`).join('')}</ul>`:'<p class="hint">本轮无未关闭问题；双向核对完成。</p>'}</details>`).join('')}</div>
      <div class="notice ${limit?'danger':'warning'}"><b>${limit?'上限停止结果':'全轮问题汇总'}</b><p>${limit?'第三轮仍有问题，保留最新及历史候选、全部未解决清单和各轮覆盖结果；人工不能把未通过整包改记为自动通过。':'issues 按稳定编号汇总后一次派发；入口漏扫回 R03，证据不足回 R04～R06，已取证未表达回 R07，受影响设计回 R09。旧问题需上游回执复核后关闭。'}</p></div>
      <details open><summary>候选与验收回执（可查）</summary><p class="hint">原生候选查询附 acceptanceReport；旧版 v2 无该字段按空轮次处理，不伪造通过。</p><div class="candidate-list">${a.candidates.map(c=>`<div class="candidate-row"><b>候选修订 ${c.revision}</b><code>${c.hash}</code><span>第 ${c.roundNo} 轮 · ${c.report}</span></div>`).join('')}</div><button id="candidateQuery" type="button">查询候选 · acceptanceReport</button></details>
      <details><summary>候选需求树与证据（可查）</summary>${tree()}</details>`;
  };
  const renderResult = () => {
    const f=state.fixture;
    if (globalThis.ReverseRecoveryDesign?.matches(f)) {
      globalThis.ReverseRecoveryDesign.mount(f);
      return;
    }
    const failedProducer=state.profile==='frontend_only'?'R04':'R05';
    if (acceptanceFixtures.has(f)) {
      $('#result').innerHTML=renderAcceptance(acceptanceFixture());
      $('#candidateQuery')?.addEventListener('click',()=>tell(`演示：原生候选查询返回 ${acceptanceFixture().candidates.length} 个候选修订，均附对应轮次 acceptanceReport；未连接 IPC。`));
      return;
    }
    if (legacy()) {
      $('#result').innerHTML='<div class="notice"><b>旧版 v2 运行 · 无 acceptance 字段</b><p>该运行没有 r11_accept 节点，r10 后直接放行 r11；页面按空验收状态只读兼容，不渲染轮次，也不补造通过。</p></div><div class="metric"><span>RunDetail.acceptance</span><b>null／字段缺失 · 兼容</b></div><div class="metric"><span>验收轮次</span><b>不适用（旧版模板）</b></div><h3>候选需求树（旧版可查）</h3>'+tree();
      return;
    }
    if (['draft','empty','no_config','no_permission'].includes(f)) {
      const msg={draft:['等待开始','确认计划和源码发送后，再按本模板执行。'],empty:['未发现产品源码','空目录不启动逆向。可继续绑定目录。'],no_config:['尚未配置执行模型','绑定可用 CLI／模型后才能启动；草稿仍可保存。'],no_permission:['目录不可读取','检查已绑定目录权限；本次不读取正文、不启动模型。']}[f];
      $('#result').innerHTML=`<div class="notice"><b>${msg[0]}</b><p>${msg[1]}</p></div><h3>预期出口</h3><p>Epic → Feature → Story → AC</p><p>PRD／现状技术方案／适用 UI 与 DB 草稿</p><p>源码证据／覆盖账本／冲突与未知</p><h3>质量门</h3><p>结构 → 证据 → 覆盖 → <b>整轮双向源码验收（默认 3 轮含首次，最多两批返工）</b> → 语义评审 → 人工接纳</p><div class="notice warning">相似度：未做基线对照。生成数量或自评不能证明 90%／95%／98%。</div>`;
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
    const runFixture=['running','failed','partial','ready',...acceptanceFixtures,'legacy_v2'].includes(state.fixture);
    $('#planStatus').textContent=legacy()?'运行快照 · 旧版 v2 只读兼容':runFixture?'运行快照 · 合成状态':state.confirmed?'计划已确认':'模板草稿 · 未确认';
    $('#planMeta').textContent=legacy()?`${labels[state.profile]} · 旧版模板无 r11_accept 与 acceptance 字段`:runFixture?`${labels[state.profile]} · 演示已冻结计划与发送范围`:`草稿 ${state.draftNumber} · ${labels[state.profile]} · ${state.consent?'源码发送已同意（演示）':'尚未同意源码发送'}`;
    $('#templateVersion').textContent=legacy()?'reverse-default@2':'reverse-default@3';
    const blocked=['empty','no_config','no_permission'].includes(state.fixture)||state.profile==='unknown';
    $('#confirmBtn').disabled=blocked||state.fixture!=='draft';
    $('#startBtn').disabled=blocked||state.fixture!=='draft'||!state.confirmed||!state.consent;
    $('#startNote').textContent=state.fixture==='draft' ? (blocked?'先处理配置、范围或画像缺项':state.confirmed&&state.consent?'可开始演示':'草稿不会执行'):'当前仅为状态回放';
    renderFlow();renderResult();
  };
  const openNode = id => {
    const n=nodes.find(n=>n[0]===id);state.editing=id;
    $('#nodeHeading').textContent=`${id} · ${typeLabels[n[1]]}`;
    $('#nodeBody').innerHTML=`<label>节点名称<input id="nodeTitle" type="text" value="${esc(state.custom[id]?.title||n[2])}"></label><label>任务说明<textarea id="nodePrompt">${esc(state.custom[id]?.prompt||n[3])}</textarea></label><h3>必需出口</h3><code>${n[4]}</code>${id==='R11-ACCEPT'?'<h3>整轮范围与轮次</h3><p>读取冻结清单全部路径、完整候选树与设计正文；全部必需分区和跨区核对完成后，一次汇总本轮全部问题再返工。默认 3 轮包含首次，最多两批自动返工；达到上限仍保留候选、全部轮次报告与未解决问题可查。</p>':''}<h3>输入与完成条件</h3><p>读取已确认范围内、同一快照的完整受管上游正文。系统核验产物、来源和业务约束后才发布出口。</p><div class="gate">默认模板质量门不可删除。进度、路径或进程退出不能代替业务产物。</div><h3>项目适配</h3><p>${applicability(id)==='na'?reason(id):'按画像激活，未知保留。修改发送范围、模型或预算需要重新确认。'}</p><h3>责任与恢复</h3><p>校验失败定位到生产者的新尝试。新产物版本使受影响下游失效，旧引用可审计；未配置返工预算不追加调用。</p>`;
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
