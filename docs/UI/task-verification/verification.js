/* Offline design state only. No IPC, network, executable launch or authority writes. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const badge = (label, kind = '') => `<span class="tv-badge ${kind}">${escape(label)}</span>`;
  const button = (id, label, kind = '', disabled = false) => `<button type="button" class="tv-button ${kind}" id="${id}"${disabled ? ' disabled' : ''}>${escape(label)}</button>`;
  const note = (text, kind = '') => `<p class="tv-notice ${kind}">${escape(text)}</p>`;
  const sha = char => `sha256:${char.repeat(64)}`;
  const files = ['deliverables/report.md', '.nestcraft-evidence/changes.patch'];
  const binding = {projectId:'PROJECT-DEMO-预约',taskId:'TASK-DEMO-042',attemptId:'ATTEMPT-DEMO-01',taskFence:1,packageId:'PACKAGE-DEMO-03',packageRevision:3,implementationPlanHash:sha('1'),verificationPlanHash:sha('e'),sourceManifestHash:sha('2'),requirementHash:sha('3'),acHash:sha('4'),designHash:sha('5'),artifactManifestHash:sha('6'),consumedBaseline:'0123456789abcdef0123456789abcdef01234567',environmentFingerprint:sha('7'),installationId:sha('8'),programHash:sha('9'),configurationHash:sha('a'),expiresAt:'2026-11-27 23:00（Asia/Shanghai，合成）'};
  const expected = {program:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',args:['-NoProfile','-NonInteractive','-File','scripts/verify.ps1'],cwdRelative:'',timeoutMs:30000,expectedExitCode:0};
  const expectedSecond = {...expected,args:["-NoProfile","-NonInteractive","-Command","Write-Output 'second'",""]};
  let commandSelection = "AC-STORY-042-02";
  const baseObligations = [
    {id:'AC-STORY-042-01',label:'缺产物或必需证据时阻断交付',method:'manual:delivery-gate',kind:'manual'},
    {id:'AC-STORY-042-02',label:'记录精确验证命令、环境和真实结果',method:`command:${sha('b')}`,kind:'command'},
    {id:'AC-STORY-042-03',label:'源或产物变化使旧证据失效',method:'review:current-binding',kind:'review'},
    {id:'UI-SCROLL-001',label:'滚动显隐、嵌套隔离与编辑保持',method:'dynamicVisual:scrollbar-v1',kind:'dynamicVisual'},

  ];
  const finalReview = {id:"final-diff-review",label:"当前候选的最终差异审查",method:"review:final-diff",kind:"review"};
  let obligations = [...baseObligations], reviewResults = {}, selectedReview = "";
  const states = {
    uninstalled:['未配置','', '先登记验证环境，再准备本任务的独立验证计划。',''],
    invalidInstall:['环境不可用','fail','验证组件身份或版本不符合受管要求。重新核验之前不能准备或运行计划。','fail'],
    missingMethod:['缺少方法','warn','当前义务缺少可执行的精确命令方法。补齐需求中的验证方法并形成新工作包后再准备。','warn'],
    reviewOnly:['待评审','violet','当前实现候选已封存真实产物，无命令义务。逐条登记人工、视觉和最终差异评审，不需要虚构验证命令。',''],
    ready:['待准备','', '本次验证读取候选的隔离副本，网络关闭。先准备并核对精确计划。',''],
    unauthorized:['未授权','warn','计划已冻结。实施授权不包含独立验证，仍需单独确认本次计划。','warn'],
    authorized:['已授权','run','本次验证授权有效。运行前会再次核对组件、计划、源和产物版本。',''],
    expired:['授权已过期','warn','本次独立授权已过期。原计划不能运行，请复检计划并重新授权。','warn'],
    running:['运行中','run','正在执行本次验证。撤回授权后会请求停止，并等待宿主确认整棵进程树退出。',''],
    stopping:['停止中','warn','授权已撤回，停止请求已提交。尚未确认整棵进程树退出，不能发起另一次验证。','warn'],
    stopped:['已停止','', '宿主已确认整棵进程树退出。原记录保留，本次未通过。','warn'],
    passed:['命令通过','ok','精确命令验证通过。完整义务和最终差异仍需评审，任务尚未完成。',''],
    failed:['验证失败','fail','实际退出码与预期不符。失败日志和本次计划已保留。','fail'],
    timeout:['验证超时','fail','验证已超时；宿主已确认进程树停止并封存输出。本次未通过。','fail'],
    truncated:['输出不完整','fail','日志仅保存了截断样本，不能用作完整原日志或通过证据。原次执行记录保留，本次未通过。','fail'],
    captureFailed:['捕获失败','fail','无法可靠封存输出。当前证据无效，保留原次记录，不自动重放命令。','fail'],
    unknown:['结果未知','fail','尚不能证明本次负载执行结果或进程树已停止。保留原次记录，禁止重放。','fail'],
    stale:['证据已失效','warn','当前源或产物与证据绑定版本不同。旧记录仅供追溯，不能用于当前交付。','warn'],
    finalMissing:['验证项通过','ok','必需验证项已通过，仍缺当前完整差异的可信审查。',''],
    visual:['视觉待评审','violet','动态视觉记录需要同条件设计与软件序列及可信评审。构建、DOM 或模型自评不能代替。',''],
    evidenceOnly:['当前不可用','warn','此任务需要独立的纯证据计划，当前受管执行仅支持实现候选的验证。缺少适用契约，保持阻断。','warn'],
    noPermission:['无操作权限','warn','当前窗口无法作出可信授权或签署评审。已有记录可只读查看。','warn'],
    loading:['加载中','', '正在读取当前计划、授权与交付证据。确认状态前暂不能操作。',''],
    error:['读取失败','fail','当前状态读取失败。原计划和记录保留，重新读取成功后再操作。','fail'],
    technicalReady:['待验收','violet','当前必需证据与差异审查通过，技术结果已就绪。业务验收仍由用户或既定验收规则决定。',''],
  };
  let state = 'uninstalled', taskUnknown = false, epoch = 0, dialogKind = '', previousFocus, authorized = false, visualPassed = false, finalPassed = false;
  let commandDraft = {...expected,args:[...expected.args]}, reviewDraft = {summary:'',differences:'',outcome:'not-run',confirmed:false};
  let histories = [], activeTimer;
  const setTheme = theme => {document.documentElement.dataset.theme = theme; $('theme').textContent = theme === 'dark' ? '切换浅色' : '切换深色';};
  function addHistory(text, outcome = 'not-run', detail = '') { histories.unshift({time:'09:24',text,outcome,detail}); }
  function configured() {return !['uninstalled','invalidInstall'].includes(state);}
  function hasPlan() {return !taskUnknown && !['uninstalled','invalidInstall','missingMethod','ready','reviewOnly','evidenceOnly','loading','error'].includes(state);}
  function readonly() {return ['noPermission','loading','error','evidenceOnly'].includes(state);}
  function outcome(obligation) {
    if (reviewResults[obligation.id]) return [({passed:"通过",failed:"失败",unknown:"未知","not-run":"未执行"})[reviewResults[obligation.id]],reviewResults[obligation.id]==="passed"?"ok":""];
    if (obligation.id === "AC-SECOND-COMMAND" || obligation.id === "VISUAL-SECOND") return ["未执行", ""];
    if (['stale'].includes(state)) return ['已失效','warn'];
    if (obligation.id === 'final-diff-review') return finalPassed ? ['通过','ok'] : ['待审查',''];
    if (obligation.kind === 'dynamicVisual') return visualPassed ? ['通过','ok'] : ['待评审','violet'];
    if (obligation.kind === 'command') {
      if (['passed','finalMissing','technicalReady'].includes(state)) return ['通过','ok'];
      if (state === 'running') return ['运行中','run'];
      if (['failed','timeout','truncated','captureFailed'].includes(state)) return ['失败','fail'];
      if (state === 'unknown') return ['未知','fail'];
    }
    if (['finalMissing','technicalReady'].includes(state)) return ['通过','ok'];
    return ['未执行',''];
  }
  function render() {
    const [title,kind,message,noteKind] = states[state];
    $('verification-status').innerHTML = escape(title); $('verification-status').className = `tv-badge ${kind}`;
    $('state-notice').innerHTML = note(message,noteKind);
    $('task-status').textContent = state === 'technicalReady' ? '待验收' : '待验证';
    $('installation-status').textContent = configured() ? '受管验证环境' : state === 'invalidInstall' ? '验证环境身份不合格' : '验证环境未登记';
    $('installation-description').textContent = configured() ? 'Codex CLI / MXC · 0.166.0 · 身份核验通过（合成演示）' : '先核验本机受管验证组件的身份，再准备验证计划。';
    $('installation').textContent = configured() ? '查看环境' : '登记验证环境'; $('installation').disabled = ['loading','error'].includes(state);
    const passedCount = obligations.filter(o => outcome(o)[0] === '通过').length;
    $('coverage').textContent = `${passedCount} / ${obligations.length} 项通过`;
    $('obligations').innerHTML = obligations.map(o => `<div class="tv-obligation"><strong>${escape(o.label)}</strong>${badge(...outcome(o))}<p>${escape(o.id)} · ${state === 'missingMethod' && o.kind === 'command' ? '缺少精确命令方法' : escape(o.kind === 'command' ? '精确命令验证' : o.method)}</p></div>`).join('');
    $('plan-summary').hidden = !hasPlan();
    $('plan-summary').innerHTML = `<div class="tv-section-head"><h3>本次验证计划</h3>${badge(authorized ? '独立授权有效' : state === 'expired' ? '授权过期' : '未获得有效授权',authorized?'run':'warn')}</div><p class="tv-small">系统 PowerShell · 参数 ${commandDraft.args.length} 项 · 工作目录：${escape(commandDraft.cwdRelative || '候选根目录')} · 超时 ${commandDraft.timeoutMs/1000} 秒 · 预期退出码 ${commandDraft.expectedExitCode}</p><p class="tv-small">${escape(binding.verificationPlanHash.slice(0,19))}… · 源与产物版本已冻结</p>`;
    let actions = [];
    if (['uninstalled','invalidInstall','missingMethod','evidenceOnly','loading'].includes(state)) actions = [button('prepare-plan','准备验证计划','primary',true)];
    else if (state === 'error') actions = [button('refresh-status','重新读取状态')];
    else if (state === 'noPermission') actions = [button('view-plan','查看计划'),button('view-original','查看原次记录'),button('prepare-plan','准备验证计划','primary',true)];
    else if (state === 'reviewOnly') actions = [];
    else if (state === 'ready') actions = [button('prepare-plan','准备验证计划','primary')];
    else if (['unauthorized','expired'].includes(state)) actions = [button('view-plan','查看计划'),button('authorize','复检并授权本次验证','primary')];
    else if (state === 'authorized') actions = [button('view-plan','查看计划'),button('run','运行本次验证','primary')];
    else if (['running','stopping'].includes(state)) actions = [button('view-plan','查看计划'),button('stop','撤回授权并停止','danger',state === 'stopping')];
    else if (state === 'unknown') actions = [button('view-original','查看原次记录')];
    else if (state === 'captureFailed') actions = [button('view-plan','查看计划'),button('view-result','查看本次结果')];
    else if (state === 'stale') actions = [button('view-original','查看失效记录'),button('prepare-new','复检并准备新计划','primary')];
    else actions = [button('view-plan','查看计划'),button('view-result','查看本次结果'),button('prepare-new','准备下一验证计划','primary')];
    $('main-actions').innerHTML = actions.join('');
    $('review-status').textContent = finalPassed && visualPassed ? '当前评审通过' : '仍需评审'; $('review-status').className = `tv-badge ${finalPassed && visualPassed?'ok':''}`;
    $('review-items').innerHTML = [...obligations.filter(o=>o.kind!=='command'),finalReview].map(o=>`<div class="tv-review-item"><div><strong>${escape(o.label)}</strong><p class="tv-small">${escape(o.id)} · ${escape(o.method)}</p></div>${badge(...outcome(o))}</div>`).join('');
    for (const id of ['visual-review','manual-review','final-review']) $(id).disabled = readonly() || ['uninstalled','invalidInstall','missingMethod','stale','unknown','running','stopping','captureFailed'].includes(state);
    $('history').innerHTML = histories.map(h => `<li><time class="tv-small">${h.time}</time><span>${escape(h.text)}</span>${badge(({passed:'通过',failed:'失败',unknown:'未知','not-run':'未执行'})[h.outcome] ?? '历史',h.outcome==='failed'?'fail':h.outcome==='passed'?'ok':'')}<p>${escape(h.detail)}</p></li>`).join('') || '<li><span></span><span class="tv-muted">尚无独立验证记录。</span></li>';
  }
  function fixture(next) {
    epoch++; clearTimeout(activeTimer); taskUnknown = next === 'taskUnknown'; obligations = [...baseObligations]; reviewResults = {}; selectedReview = ''; if(next==='multiReview') obligations.push({id:'AC-SECOND-COMMAND',label:'第二条独立命令义务',method:`command:${sha('f')}`,kind:'command'},{id:'VISUAL-SECOND',label:'第二组成对视觉',method:'visual:secondary',kind:'visual'}); if(next==='reviewOnly') obligations=obligations.filter(o=>o.kind!=='command'); state = taskUnknown?'unknown':next==='multiReview'?'passed':next; authorized = ['running','passed','failed','timeout','finalMissing','visual'].includes(next);
    visualPassed = next === 'finalMissing'; finalPassed = false;
    commandSelection="AC-STORY-042-02";commandDraft = {...expected,args:[...expected.args]}; reviewDraft = {summary:'',differences:'',outcome:'not-run',confirmed:false};
    histories = hasPlan() ? Array.from({length:8},(_,i) => ({time:`09:${String(23-i).padStart(2,'0')}`,text:i===0?'本次验证记录':'前次候选验证记录',outcome:i===0 && next==='passed'?'passed':i===0 && ['failed','timeout'].includes(next)?'failed':i===0 && next==='unknown'?'unknown':'not-run',detail:i===0?'与当前源、工作包、尝试和产物版本绑定（合成）。':'旧版本仅供追溯，不作为当前通过依据（合成）。'})) : [];
    if ($('dialog').open) $('dialog').close(); render(); $('detail').scrollTop = 0;
  }
  function fullBinding() {const labels={projectId:'项目',taskId:'任务',attemptId:'尝试',taskFence:'执行版本',packageId:'工作包',packageRevision:'包修订',implementationPlanHash:'实施计划',verificationPlanHash:'验证计划',sourceManifestHash:'完整源',requirementHash:'需求',acHash:'验收标准',designHash:'设计',artifactManifestHash:'产物清单',consumedBaseline:'消费基线',environmentFingerprint:'验证环境',installationId:'组件身份',programHash:'程序身份',configurationHash:'隔离配置',expiresAt:'有效期'};return `<details class="tv-binding"><summary>完整冻结范围与版本</summary><dl>${Object.entries(binding).map(([k,v])=>`<dt>${escape(labels[k])}</dt><dd>${escape(v)}</dd>`).join('')}</dl></details>`;}
  function shell(title,subtitle,body,actions) {
    $('dialog-shell').innerHTML = `<header class="tv-dialog-head"><div><h2 id="dialog-title" tabindex="-1">${escape(title)}</h2><p>${escape(subtitle)}</p></div>${button('close-dialog','关闭')}</header><div class="tv-dialog-main" id="dialog-main">${body}<p id="dialog-error" class="tv-inline-error" role="alert"></p></div><footer class="tv-dialog-foot"><div class="tv-actions">${actions}</div></footer>`;
    previousFocus = document.activeElement; if (!$('dialog').open) $('dialog').showModal(); $('dialog-title').focus({preventScroll:true});
  }
  const check = (id,text) => `<label class="tv-check"><input type="checkbox" id="${id}"><span>${escape(text)}</span></label>`;
  function showInstallation() {
    dialogKind = 'installation';
    shell('验证环境','登记由本机组件身份核验完成，AI 不能自行登记。',`<label>受管组件安装目录<input id="installation-root" value="C:\\Program Files\\NestCraft\\verification-tools" ${configured()?'readonly':''}></label><p class="tv-field-note">演示路径。正式软件只接受宿主核验过的绝对安装目录；不用 PATH 解析组件。</p><div class="tv-facts"><div><span>隔离后端</span><strong>Windows MXC</strong></div><div><span>组件版本</span><strong>Codex CLI 0.166.0</strong></div></div>${note('核对签名、版本及组件与私有启动器的文件摘要；变化后旧计划失效。')}${configured()?fullBinding():check('installation-approved','我确认登记本机核验通过的受管验证环境。')}`, configured()?button('close-dialog-bottom','关闭'):button('confirm-installation','核验并登记','primary',true));
  }
  function showPlan(edit = false) {
    dialogKind = edit ? 'prepare' : 'plan';
    const controls = `<label>验证义务<select id="command-obligation" ${edit?'':'disabled'}>${obligations.filter(o=>o.kind==="command").map(o=>`<option value="${escape(o.id)}" ${o.id===commandSelection?'selected':''}>${escape(o.id)} · ${escape(o.label)}</option>`).join('')}</select></label><label>受信程序<select id="program" ${edit?'':'disabled'}><option value="system">系统 PowerShell</option><option value="managed">应用受管验证工具</option></select><span class="tv-field-note">${escape(commandDraft.program)}</span></label><label>参数数组<span class="tv-field-note">每项对应一个 argv；空值保留，参数不会拼成 shell 字符串。</span></label><div class="tv-command-args" id="command-args" aria-label="精确参数列表">${commandDraft.args.map((arg,i)=>`<label class="tv-arg ${edit?'has-remove':''}"><span>${i}</span><input aria-label="参数 ${i}" data-arg="${i}" value="${escape(arg)}" ${edit?'':'readonly'}>${edit?button('remove-arg-'+i,'移除'):''}</label>`).join('')}</div><div class="tv-fields"><label class="full">相对工作目录<input id="cwd" value="${escape(commandDraft.cwdRelative)}" placeholder="空值表示候选根目录" ${edit?'':'readonly'}></label><label>超时（毫秒）<input id="timeout" type="number" value="${commandDraft.timeoutMs}" min="1" max="600000" ${edit?'':'readonly'}></label><label>预期退出码<input id="exit" type="number" value="${commandDraft.expectedExitCode}" ${edit?'':'readonly'}></label></div>`;
    shell(edit?'准备独立验证计划':'本次独立验证计划','STORY-042 · 当前工作包修订 3 · 合成候选',`${controls}${edit?`<div class="tv-actions">${button('add-arg','添加参数')}</div>`:''}${note('验证仅能读取候选的隔离副本，临时写入限独立 scratch；网络关闭。程序与 argv 必须精确匹配当前义务的方法。')}<ul class="tv-file-list"><li>只读候选：deliverables/report.md</li><li>只读验证脚本：scripts/verify.ps1</li><li>独立输出：stdout、stderr 与验证日志</li></ul>${fullBinding()}`,edit?button('freeze-plan','复检并冻结计划','primary'):button('close-dialog-bottom','关闭'));
  }
  function showAuthorization() {
    dialogKind = 'authorize';
    shell('授权本次独立验证','此授权独立于实现计划；只覆盖当前验证计划。',`<div class="tv-facts"><div><span>任务／尝试</span><strong>TASK-DEMO-042 / ATTEMPT-DEMO-01</strong></div><div><span>程序与参数</span><strong>系统 PowerShell · ${commandDraft.args.length} 项</strong></div><div><span>文件范围</span><strong>候选副本只读，scratch 可写</strong></div><div><span>网络</span><strong>关闭</strong></div></div>${fullBinding()}<label>授权有效期<select id="authorization-expiry"><option>30 分钟，不超过计划有效期</option><option>10 分钟，不超过计划有效期</option></select></label>${note('授权或组件、源、产物失效后，原计划不能继续运行。运行期间撤回会先请求停止，确认退出前保持活动锁。')}${check('authorization-approved','我确认只授权本任务、当前尝试和此精确计划的独立验证。')}`,button('confirm-authorization','授予本次验证授权','primary',true));
  }
  function showResult(original = false) {
    dialogKind = 'result';
    const unknown = state === 'unknown';
    const incomplete=['truncated','captureFailed','unknown'].includes(state);
    shell(original?'原次验证记录':'本次验证结果','记录不会因读取或关闭而重放命令。',`${note(states[state][2],states[state][3])}<div class="tv-facts"><div><span>实际退出码</span><strong>${unknown?'未知':state==='failed'?'1':state==='timeout'?'无正常退出':'0'}</strong></div><div><span>输出完整性</span><strong>${unknown?'未知':state==='truncated'?'截断样本':state==='captureFailed'?'捕获失败':'已封存完整输出'}</strong></div><div><span>进程树停止</span><strong>${unknown?'尚未证明':'已确认'}</strong></div><div><span>预期退出码</span><strong>${commandDraft.expectedExitCode}</strong></div></div><ul class="tv-file-list"><li>stdout：${incomplete?'仅有不完整记录，范围不作为原日志':' .nestcraft-verification/DEMO.stdout.log · 原始字节封存'}</li><li>stderr：${incomplete?'完整性无法保证':' .nestcraft-verification/DEMO.stderr.log · 原始字节封存'}</li><li>${incomplete?'没有有效的完整日志证据':'日志和证据摘要：'+sha('c')}</li></ul>${fullBinding()}`,button('close-dialog-bottom','关闭'));
  }
  function showStop() {
    dialogKind = 'stop';
    shell('撤回授权并停止验证','TASK-DEMO-042 · ATTEMPT-DEMO-01',`${note('撤回会请求终止本次验证进程树。提交成功只代表停止意图已记录；确认整树退出前不能重新运行。','warn')}${fullBinding()}`,button('confirm-stop','撤回授权并请求停止','danger'));
  }
  function showReview(kind) {
    dialogKind = kind; reviewDraft.confirmed = false;
    const dynamic = kind === 'visual';
    const choices = kind==='final'?[finalReview]:obligations.filter(o=>kind==='visual'?['visual','dynamicVisual'].includes(o.kind):o.kind!=='command'&&!['visual','dynamicVisual'].includes(o.kind));
    if (!choices.some(o=>o.id===selectedReview)) selectedReview=choices[0]?.id??'';
    const selected=choices.find(o=>o.id===selectedReview);
    const choice=`<label>评审义务<select id="review-obligation">${choices.map(o=>`<option value="${escape(o.id)}" ${o.id===selectedReview?'selected':''}>${escape(o.id)} · ${escape(o.method)}</option>`).join('')}</select></label>`;
    const evidence = dynamic ? `<label>视觉方法<select id="visual-method"><option value="dynamicVisual" ${selected?.kind==='dynamicVisual'?'selected':''}>动态视觉 · UI-SCROLL-001</option><option value="visual" ${selected?.kind==='visual'?'selected':''}>静态成对视觉（不能覆盖 UI-SCROLL-001）</option></select></label><div class="tv-pair-grid"><div><label>设计证据（每行一个候选内相对路径）<textarea id="design-files">design/scroll-initial.png\ndesign/scroll-active.png\ndesign/scroll-idle.png</textarea></label></div><div><label>软件证据（顺序与设计逐项配对）<textarea id="software-files">software/scroll-initial.png\nsoftware/scroll-active.png\nsoftware/scroll-idle.png</textarea></label></div></div><p class="tv-field-note">须引用当前候选根内的真实普通文件，宿主会重新核对摘要和配对。</p><div class="tv-fields"><label>设计／软件视口宽<input id="width" type="number" value="1280"></label><label>设计／软件视口高<input id="height" type="number" value="720"></label><label>缩放（千分比）<input id="scale" type="number" value="1000"></label><label>主题<select id="review-theme"><option value="light">浅色</option><option value="dark">深色</option></select></label><label class="full">场景编号<input id="scenario" value="SC-107-E20-07"></label><label class="full">同源夹具摘要<input id="fixture-hash" value="${sha('d')}"></label></div>${note('动态视觉至少三组同条件成对序列，覆盖初始、滚动和停止；静态视觉按所选精确方法。连续滚动、嵌套隔离及草稿／焦点／选区保持仍须在评审摘要中逐项核对。')}` : kind==='manual' ? note('逐条审阅当前义务规定的实际证据，保留精确方法和完整分母。人工评审不能签署命令或替代成对视觉。') : `<p class="tv-muted">当前变更和封存产物必须全部纳入审查。</p><ul class="tv-file-list" aria-label="最终审查文件">${files.map(file=>`<li>${escape(file)}</li>`).join('')}</ul>${note('补丁覆盖跟踪文件的修改和删除；新增文件逐个引用。缺项、越界或敏感内容仍会阻断交付。')}`;
    shell(dynamic?'登记成对视觉评审':kind==='manual'?'登记人工与方法评审':'审查最终差异','可信主窗口记录本次评审，AI 不能代签或自签命令通过。',`${choice}${evidence}${fullBinding()}<label>评审结果<select id="review-outcome"><option value="not-run">未执行</option><option value="passed">通过</option><option value="failed">失败</option><option value="unknown">未知</option></select></label><label>实际观察与结论<textarea id="review-summary" placeholder="记录逐项观察、环境及证据；未执行项保持未执行。">${escape(reviewDraft.summary)}</textarea></label><label>未解决差异（每行一项）<textarea id="review-differences" placeholder="有未解决差异时不能登记通过。">${escape(reviewDraft.differences)}</textarea></label>${check('review-approved','我已实际审阅这些当前证据，确认以上结论和未解决差异。')}`,button('record-review','保存本次可信评审','primary',true));
    $('review-outcome').value = reviewDraft.outcome;
  }
  function closeDialog() { $('dialog').close(); previousFocus?.focus?.({preventScroll:true}); }
  document.addEventListener('click', event => {
    const id = event.target.closest('button')?.id; if (!id) return;
    if (id === 'theme') return setTheme(document.documentElement.dataset.theme === 'dark'?'light':'dark');
    if (id === 'installation') return showInstallation();
    if (id === 'add-arg') {commandDraft.args.push('');return showPlan(true);}
    if(id?.startsWith('remove-arg-')) {commandDraft.args.splice(Number(id.slice(11)),1);return showPlan(true);}
    if (id === 'prepare-plan') return showPlan(true);
    if (id === 'view-plan') return showPlan(false);
    if (id === 'authorize') return showAuthorization();
    if (['view-original','view-result'].includes(id)) return showResult(id === 'view-original');
    if (id === 'stop') return showStop();
    if (id === 'visual-review') return showReview('visual');
    if (id === 'final-review') return showReview('final');
    if (id === 'manual-review') return showReview('manual');
    if (id === 'close-dialog' || id === 'close-dialog-bottom') return closeDialog();
    if (id === 'prepare-new') {state='ready';authorized=false;render();return showPlan(true);}
    if (id === 'refresh-status') {state='ready';authorized=false;render();return;}
    if (id === 'confirm-installation') {
      if (state === 'invalidInstall') { $('dialog-error').textContent = '组件签名或版本核验失败。没有登记，也没有发出验证。'; return; }
      state='ready'; addHistory('受管组件身份已登记','not-run','合成演示，无实际安装或写入。');closeDialog();render();return;
    }
    if (id === 'freeze-plan') {
      const spec = {program:$('program').value==='system'?expected.program:'C:\\Program Files\\NestCraft\\verification-tools\\verifier.exe',args:[...$('command-args').querySelectorAll('input')].map(input=>input.value),cwdRelative:$('cwd').value,timeoutMs:Number($('timeout').value),expectedExitCode:Number($('exit').value)};
      if (JSON.stringify(spec)!==JSON.stringify(commandSelection==='AC-SECOND-COMMAND'?expectedSecond:expected)) { $('dialog-error').textContent='当前参数与该义务冻结的精确方法不一致。请恢复指定参数，或先调整需求方法和工作包；没有冻结新计划。';return; }
      commandDraft=spec;state='unauthorized';authorized=false;addHistory('独立验证计划已冻结','not-run','参数与当前义务精确匹配；尚未授权。');closeDialog();render();return;
    }
    if (id === 'confirm-authorization') {authorized=true;state='authorized';addHistory('本次验证已独立授权','not-run','只覆盖当前计划、任务与尝试。');closeDialog();render();return;}
    if (id === 'run') {
      if (!authorized || state!=='authorized') return;
      state='running';addHistory('本次独立验证启动','not-run','合成演示，不启动本机进程。');render();const runEpoch=epoch;
      activeTimer=setTimeout(()=>{if(runEpoch!==epoch||state!=='running')return;state='passed';addHistory('精确命令验证通过','passed','合成结果：退出 0、输出完整、进程树已停止；其余评审未通过。');render();},1200); return;
    }
    if (id === 'confirm-stop') {clearTimeout(activeTimer);state='stopping';authorized=false;addHistory('已撤回授权并记录停止意图','not-run','等待整树退出证明。');closeDialog();render();const stopEpoch=epoch;activeTimer=setTimeout(()=>{if(stopEpoch!==epoch||state!=='stopping')return;state='stopped';addHistory('宿主确认进程树已停止','not-run','合成退出证明，不自动重新运行。');render();},1200);return;}
    if (id === 'record-review') {
      const obligation=[...obligations,finalReview].find(o=>o.id===selectedReview);
      if(!obligation || obligation.kind==='command') { $('dialog-error').textContent='当前评审义务不可用。'; return; }
      if (!reviewDraft.summary.trim() || !reviewDraft.confirmed) {$('dialog-error').textContent='请记录实际观察并确认本次评审。';return;}
      if (reviewDraft.outcome==='passed' && reviewDraft.differences.trim()) {$('dialog-error').textContent='存在未解决差异，不能登记通过。请记录失败或未执行，并保留差异。';return;}
      if (dialogKind==='visual' && obligation.kind==='dynamicVisual' && reviewDraft.outcome==='passed' && $('visual-method').value!=='dynamicVisual') {$('dialog-error').textContent='UI-SCROLL-001 需要动态成对证据，静态方法不能代验。';return;}
      if (dialogKind==='visual' && reviewDraft.outcome==='passed') {const design=$('design-files').value.split('\n').filter(s=>s.trim()),software=$('software-files').value.split('\n').filter(s=>s.trim());if(design.length<(obligation.kind==='dynamicVisual'?3:1) || design.length!==software.length || [...design,...software].some(p=>p.startsWith('/') || p.includes('..') || p.includes('\\') || p.includes(':')) || new Set([...design,...software]).size!==design.length+software.length){$('dialog-error').textContent='动态证据至少三组成对候选内普通文件，路径不能越界或重复。';return;}}
      if (dialogKind==='visual' && reviewDraft.outcome==='passed' && (!($('width').value>0) || !($('height').value>0) || $('scale').value!=='1000' || !/^sha256:[0-9a-f]{64}$/.test($('fixture-hash').value))) {$('dialog-error').textContent='同条件视口、缩放或夹具摘要无效。';return;}
      reviewResults[selectedReview]=reviewDraft.outcome;
      if (dialogKind==='visual') visualPassed=obligations.filter(o=>['visual','dynamicVisual'].includes(o.kind)).every(o=>reviewResults[o.id]==='passed'); else if(dialogKind==='final') finalPassed=reviewDraft.outcome==='passed';
      addHistory(dialogKind==='visual'?'成对视觉评审已登记':'最终差异评审已登记',reviewDraft.outcome,'合成字段演示，不代表软件或用户已通过验收。');
      if (visualPassed && finalPassed && ['finalMissing','technicalReady'].includes(state)) state='technicalReady';
      closeDialog();render();$('announcement').textContent='本次评审记录已保存（离线演示）。';return;
    }
  });
  document.addEventListener('change', event => {
    if(event.target.id==='command-obligation') {commandSelection=event.target.value;return;}
    if(event.target.id==='review-obligation') {selectedReview=event.target.value;reviewDraft={summary:'',differences:'',outcome:'not-run',confirmed:false};showReview(dialogKind);return;}
    if (event.target.id==='fixture') return fixture(event.target.value);
    if (event.target.id==='installation-approved') $('confirm-installation').disabled=!event.target.checked;
    if (event.target.id==='authorization-approved') $('confirm-authorization').disabled=!event.target.checked;
    if (event.target.id==='review-approved') {reviewDraft.confirmed=event.target.checked;$('record-review').disabled=!event.target.checked;}
    if (event.target.id==='review-outcome') reviewDraft.outcome=event.target.value;
  });
  document.addEventListener('input', event => {
    if (dialogKind==='prepare') {
      if (event.target.dataset.arg!==undefined) commandDraft.args[Number(event.target.dataset.arg)]=event.target.value;
      if (event.target.id==='cwd') commandDraft.cwdRelative=event.target.value;
      if (event.target.id==='timeout') commandDraft.timeoutMs=Number(event.target.value);
      if (event.target.id==='exit') commandDraft.expectedExitCode=Number(event.target.value);
    }
    if (event.target.id==='review-summary') reviewDraft.summary=event.target.value;
    if (event.target.id==='review-differences') reviewDraft.differences=event.target.value;
  });
  $('dialog').addEventListener('cancel',()=>{previousFocus?.focus?.({preventScroll:true});});
  const params=new URLSearchParams(location.search);setTheme(params.get('theme')==='dark'?'dark':'light');
  if ([...$('fixture').options].some(option=>option.value===params.get('fixture'))) $('fixture').value=params.get('fixture');
  fixture($('fixture').value);
  window.verificationDesign = Object.freeze({getState:()=>({state,authorized,visualPassed,finalPassed,dialogKind,commandDraft:structuredClone(commandDraft)}),useFixture:fixture,version:'UI-CR107-FEAT020-v2'});
})();
