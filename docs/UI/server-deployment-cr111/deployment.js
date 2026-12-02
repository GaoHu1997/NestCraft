/* Synthetic design fixture only. No network, Tauri, shell or software execution. */
(() => {
  'use strict';
  const scenes = [
    ['draft','编辑部署配方'],['invalid','字段校验失败'],['save-error','计划保存失败'],['prepared','计划已冻结'],['pending','等待可信审批'],['rejected','申请已拒绝'],['expired','申请已过期'],['invalidated','申请目标已变化'],
    ['starting','已派发·尚未健康'],['waiting-lock','等待同目录部署锁'],['preflight','检测目标环境'],['staging','校验并传输制品'],['installing','安装软件与依赖'],['configuring','写入已审批配置'],['activating','启动本版本服务'],['checking','检查服务健康'],['succeeded','部署健康成功'],
    ['install-failed','安装步骤非零退出'],['install-timeout','安装超时·等待确证退出'],['staging-failed','制品摘要不匹配'],['health-old-port','旧进程占端口·身份失败'],['health-wrong-run','健康 run 不符'],['health-wrong-manifest','健康清单不符'],['compensating','健康失败·恢复中'],['failed-restored','失败·旧服务已恢复'],['failed-partial','失败·有残留变更'],['recovery-failed','失败·恢复未成功'],['cancelling','等待当前安装步骤后取消'],['cancelled','已确证取消'],['unknown','断线·结果未知'],['reconciling','只读核查原任务'],['missing-receipt','原任务回执缺失'],['target-changed','主机身份变化·阻断'],
    ['unsupported','环境或权限不满足'],['loading','部署记录加载中'],['empty','尚无部署记录'],['error','部署记录读取失败'],['no-project','未绑定当前项目'],['readonly','只有查看权限'],['untrusted','主机未受信任'],['offline','主机离线'],['offline-local-freeze','离线主机 · 本地冻结计划'],['offline-local-frozen','离线主机 · 计划已本地冻结'],['history-empty','已绑定 · 暂无部署记录'],
  ];
  const lookup = Object.fromEntries(scenes), params = new URLSearchParams(location.search);
  let scene = lookup[params.get('scene')] ? params.get('scene') : 'draft';
  const offlineScenes = new Set(['offline','offline-local-freeze','offline-local-frozen']);
  let offlineContext = offlineScenes.has(scene);
  const scenarioByScene = {'offline-local-freeze':'SC-F016-DEP-09','offline-local-frozen':'SC-F016-DEP-09','history-empty':'SC-F016-DEP-10'};
  const esc = x => String(x).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const $ = id => document.getElementById(id);
  const deploymentId = 'dep-demo-20261129-001', planId = 'plan-demo-127-001';
  const artifactHash = '6f3c2d7e4b9a18c50a63df24de918bf417bb0905607b6b838a76a494cddf15a1';
  const targetFingerprint = 'SHA256:DemoOnly7cDLjyP5EXAMPLE9tUaG1sEQWmX5pL9Host';
  const draft = { name:'项目文档服务',release:'2026.11.29-rc1',root:'/srv/nestcraft/docs-service',privilege:'current-user',script:[
    'set -eu', '# 此段为合成配方，不会在设计稿中执行。', 'test -x ./bin/docs-service', 'test -f ./config/service.toml', 'mkdir -p ./data', 'chmod 0700 ./bin/docs-service', './bin/docs-service --check-config ./config/service.toml', '', '# 系统依赖若需要安装，必须作为明确步骤另列审批。', '# 不在本配方中隐式使用 sudo 或下载未校验脚本。', '# 执行用户：deploy；服务目录限定在冻结 remoteRoot。', '# 创建的新文件和目录由该用户拥有。', '# 不修改其他项目的服务或端口。', '# 不读取或上传 SSH 私钥。', '# 结束本步骤后记录真实退出码。', 'printf "%s\\n" "install verified"',
  ].join('\n') };
  let toastTimer;
  Object.assign(draft,{architecture:'x86_64',tools:'sh, setsid, sha256sum, systemctl',diskMiB:'64',budgetSeconds:'1800',installSeconds:'120',serviceKind:'systemd-user',unit:'docs-service-demo.service',healthUrl:'http://127.0.0.1:8087/health',healthCode:'200',healthSuccesses:'2',cancelPolicy:'after-current-step',requireRollback:'yes',preflightScript:'uname -s\nuname -m\nid -u\ncommand -v sh\ncommand -v setsid\ncommand -v sha256sum\nsystemctl --user show-environment',configureScript:'test -f ./config/service.toml\n./bin/docs-service --check-config ./config/service.toml',activateScript:'systemctl --user daemon-reload\nsystemctl --user start docs-service-demo.service\nsystemctl --user is-active docs-service-demo.service',rollbackScript:'恢复此前已记录的 current → 2026.11.28-stable\n恢复旧 unit 配置并重启 docs-service-demo.service\nGET /health 必须确认旧 release\n仅清理本次未激活的 staging；保留失败日志',artifactSource:'dist/bin/docs-service',artifactDestination:'bin/docs-service'});
  Object.assign(draft,{serviceDefinition:'[Service]\nWorkingDirectory=/srv/nestcraft/docs-service/current\nExecStart=/srv/nestcraft/docs-service/current/bin/docs-service --config config/service.toml\nEnvironment=DEPLOYMENT_RELEASE=2026.11.29-rc1',statusScript:'systemctl --user show docs-service-demo.service --property=MainPID\n核验 /proc/PID/stat 启动时间和本次 manifest 标记',stopScript:'systemctl --user stop docs-service-demo.service',stepChanges:'preflight: 只读环境检测\ninstall: 新版本目录内安装，不变更系统包\nconfigure: 仅新版本配置\nactivate: 切换本服务 current 和 unit',stepEnvironment:'APP_MODE=production\n不允许秘密值；远端已有配置引用须单列',stepReversibility:'preflight=reversible; install=reversible; configure=reversible; activate=compensating',residualChanges:'本配方无已知不可逆变更；若改为包安装或迁移必须明确列残留',healthAttemptSeconds:'3',healthTotalSeconds:'30',rollbackSeconds:'60',retentionDays:'14'});
  let selectedHistory=0,readonlyAccess=false;
  $('scene').innerHTML = scenes.map(([id,name])=>`<option value="${id}">${name}</option>`).join('');
  const terminal = ['succeeded','install-failed','staging-failed','failed-restored','failed-partial','recovery-failed','cancelled','health-old-port','health-wrong-run','health-wrong-manifest'];
  const phases = ['preflight','staging','installing','configuring','activating','checking','succeeded'];
  const phaseNames = ['环境','制品','安装','配置','启动','健康','完成'];
  const drafting = () => ['draft','invalid','save-error','offline-local-freeze'].includes(scene);
  const active = () => ['starting','waiting-lock',...phases.slice(0,6),'compensating','cancelling','install-timeout'].includes(scene);
  const notice = (title,body,tone='')=>`<div class="notice ${tone}"><strong>${title}</strong>${body}</div>`;
  const btn = (label,action,kind='',disabled=false)=>`<button type="button" class="deploy-button ${kind}" data-action="${action}" ${disabled?'disabled':''}>${label}</button>`;
  const heading = (title,note='')=>`<div class="section-heading"><h2>${title}</h2><span>${note}</span></div>`;
  function feedback(message) { $('toast').textContent=message; $('toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('toast').hidden=true,2800); }
  function setScene(value, options={}) {
    scene=value; selectedHistory=0; readonlyAccess=value==='readonly';
    if(offlineScenes.has(value)) offlineContext=true;
    else if(!options.keepOfflineContext) offlineContext=false;
    $('scene').value=value;
    if(['offline-local-freeze','offline-local-frozen','history-empty'].includes(value))window.ScopeBindingDesign?.set('bound');
    render();
  }
  const releaseValue=()=>selectedHistory?`2026.11.${String(29-selectedHistory).padStart(2,'0')}-stable`:draft.release;
  const currentRun=()=>selectedHistory?`dep-demo-history-${selectedHistory}`:deploymentId;
  const currentPlan=()=>selectedHistory?`plan-demo-history-${selectedHistory}`:planId;
  function manifestFacts(){const value=scene==='failed-partial'?'9'.repeat(64):artifactHash;return `<div class="fact-panel"><dl class="facts"><dt>计划 / revision</dt><dd>${currentPlan()} / 1</dd><dt>清单摘要</dt><dd><code>SHA256 ${value}</code></dd><dt>runner 摘要</dt><dd><code>SHA256 ${'4'.repeat(64)}</code></dd><dt>目标版本绑定</dt><dd>trust revision 1 · credential revision 1 · operation epoch 3</dd><dt>来源说明</dt><dd>全部为合成标识；不含真实凭据或外部主机记录。</dd></dl></div>`;}
  function facts() { return `<div class="fact-panel"><dl class="facts"><dt>冻结主机</dt><dd>deploy@192.0.2.17:22 · 研发验证主机</dd><dt>主机指纹</dt><dd><code>${targetFingerprint}</code></dd><dt>项目 / 特性</dt><dd>文档服务演示 / FEAT-DEMO</dd><dt>执行身份</dt><dd>${draft.privilege==='current-user'?'当前用户 deploy · 不自动提权':'显式 sudo -n · 需可信审批 · 不交互输入密码'}</dd><dt>工作根目录</dt><dd><code>${esc(draft.root)}</code></dd><dt>运行条件</dt><dd>Linux ${esc(draft.architecture)} / ${esc(draft.tools)} / ${esc(draft.serviceKind)}</dd><dt>磁盘 / 时限</dt><dd>至少 ${esc(draft.diskMiB)} MiB · 总计 ${esc(draft.budgetSeconds)} 秒</dd><dt>冻结版本</dt><dd><code>${esc(releaseValue())}</code> · plan revision 1</dd></dl></div>`; }
  function artifacts() { return `<div class="artifact-list">${[[draft.artifactSource,draft.artifactDestination,'2.4 MiB · 0700'],['deploy/service.toml','config/service.toml','492 B · 0600']].map(([from,to,size])=>`<div class="artifact-row"><span class="artifact-icon" aria-hidden="true">▱</span><div class="artifact-copy"><b>${esc(from)} → ${esc(to)}</b><span>${size} · 项目内普通文件 · 不覆盖既存版本</span><code>SHA256 ${artifactHash}</code></div></div>`).join('')}</div>`; }
  const stageScripts = [
    ['环境检测','只读检测，条件不满足则在写入前停止','当前用户 · 10 秒','uname -s\nuname -m\nid -u\ncommand -v sh\ncommand -v setsid\ncommand -v sha256sum\nsystemctl --user show-environment'],
    ['安装','仅本版本目录；步骤结束后可取消','当前用户 · 120 秒',()=>draft.script],
    ['配置','新建本版本配置；不覆盖远端既存用户文件','当前用户 · 30 秒','test -f ./config/service.toml\n./bin/docs-service --check-config ./config/service.toml'],
    ['启动','固定 docs-service-demo.service；核对本次 release 身份','用户服务 · 30 秒','systemctl --user daemon-reload\nsystemctl --user start docs-service-demo.service\nsystemctl --user is-active docs-service-demo.service'],
    ['健康检查','仅远端 loopback；不得以端口已开代替本版本身份','最多 5 次 · 每次 3 秒','GET http://127.0.0.1:8087/health\n期望 HTTP 200\n期望 release = 2026.11.29-rc1\n连续成功 2 次；不跟随重定向或代理'],
    ['失败恢复','恢复旧 current 与用户服务配置，再检查旧版本健康','当前用户 · 60 秒','恢复此前已记录的 current → 2026.11.28-stable\n恢复旧 unit 配置并重启 docs-service-demo.service\nGET /health 必须确认旧 release\n仅清理本次未激活的 staging；保留失败日志'],
  ];
  function steps() { const scripts=[draft.preflightScript,draft.script,draft.configureScript,draft.activateScript,`GET ${draft.healthUrl}\n期望 HTTP ${draft.healthCode}\n期望 service-identity-json-v1 完整 JSON\nreleaseId = ${releaseValue()}\nremoteRunId = ${currentRun()}\nmanifestHash = ${artifactHash}\nPID / startTicks / instanceNonce 必须等本次服务实测身份\n连续成功 ${draft.healthSuccesses} 次；不跟随重定向或代理`,draft.rollbackScript]; if(scene==='failed-partial')scripts[1]='显式获批安装系统依赖（合成失败配方）\n包事务已完成，服务安装退出 17\n保留已安装依赖，不能保证完整卸载'; return `<div class="step-list">${stageScripts.map(([title,rule,budget],i)=>`<details class="deploy-step" ${i===1?'open':''}><summary>${i+1}. ${title}<span>${i===1?`当前用户 · ${esc(draft.installSeconds)} 秒`:budget}</span></summary><div class="step-body"><p class="step-rule">${scene==='failed-partial'&&i===1?'本情景采用另一份明确获批的系统依赖安装配方；残留已单列。':rule}</p><pre class="script-block" tabindex="0" aria-label="${title}冻结脚本">${esc(scripts[i])}</pre></div></details>`).join('')}</div>`; }
  function recipeEditor() {
    const input=(key,label,type='text')=>`<label class="field"><span>${label}</span><input data-recipe="${key}" type="${type}" value="${esc(draft[key])}"></label>`;
    const select=(key,label,choices)=>`<label class="field"><span>${label}</span><select data-recipe="${key}">${choices.map(([value,name])=>`<option value="${value}" ${draft[key]===value?'selected':''}>${name}</option>`).join('')}</select></label>`;
    return `<div class="recipe-editor">${input('architecture','允许架构')}${input('tools','所需工具')}${input('diskMiB','至少可用磁盘（MiB）','number')}${input('budgetSeconds','总执行时限（秒）','number')}${input('installSeconds','安装步骤时限（秒）','number')}${select('serviceKind','服务管理方式',[['systemd-user','systemd 用户服务'],['systemd-system','systemd 系统服务（需提权）'],['custom','自定义启动 / 状态 / 停止脚本']])}${input('unit','服务单元 / 固定实例名称')}${input('healthUrl','远端 loopback 健康地址')}${input('healthCode','期望 HTTP 状态','number')}${input('healthSuccesses','连续成功次数','number')}${input('healthAttemptSeconds','健康单次时限（秒）','number')}${input('healthTotalSeconds','健康总时限（秒）','number')}${input('rollbackSeconds','恢复时限（秒）','number')}${input('retentionDays','结果保留（天）','number')}${input('artifactSource','项目内制品源路径')}${input('artifactDestination','制品相对目标路径')}${select('cancelPolicy','取消策略',[['after-current-step','当前步骤结束后停止'],['process-group','仅明确归属的进程组（需批准）']])}${select('requireRollback','要求可验证恢复',[['yes','要求，否则准备失败'],['no','允许明确残留并单列']])}${[['preflightScript','环境检测完整脚本'],['configureScript','配置完整脚本'],['activateScript','服务启动完整脚本'],['serviceDefinition','服务定义原文'],['statusScript','服务归属检查脚本'],['stopScript','服务停止脚本'],['stepChanges','各步骤变更 / 权限 / 工作目录说明'],['stepEnvironment','非秘密环境变量'],['stepReversibility','各步骤可逆性'],['residualChanges','不可逆变更及残留说明'],['rollbackScript','失败恢复完整策略']].map(([key,label])=>`<details><summary>${label}</summary><label class="field"><textarea data-recipe="${key}" spellcheck="false" aria-label="${label}">${esc(draft[key])}</textarea></label></details>`).join('')}<p class="readonly-note field full">每步工作目录限定本次 release，环境变量只允许非秘密值；制品真实摘要由宿主冻结。本稿编辑与下一阶段均为仿真。</p></div>`;
  }
  function frozenContract(){return `<div class="step-list">${[['服务定义',draft.serviceDefinition],['服务状态 / 归属',draft.statusScript],['服务停止',draft.stopScript],['步骤变更与可逆性',draft.stepChanges+'\n'+draft.stepReversibility],['环境与残留',draft.stepEnvironment+'\n'+(scene==='failed-partial'?'已安装系统依赖仍保留；本情景允许明确残留。':draft.residualChanges)]].map(([label,value])=>`<details class="deploy-step"><summary>${label}</summary><div class="step-body"><pre class="script-block" tabindex="0" aria-label="${label}">${esc(value)}</pre></div></details>`).join('')}</div><p class="readonly-note">健康单次 ${esc(draft.healthAttemptSeconds)} 秒 / 总 ${esc(draft.healthTotalSeconds)} 秒；恢复 ${esc(draft.rollbackSeconds)} 秒；结果保留 ${esc(draft.retentionDays)} 天。</p>`;}
  function health() { return `<div class="fact-panel"><dl class="facts"><dt>服务归属</dt><dd>${esc(draft.unit)} · ${esc(draft.serviceKind)} · 本次服务 PID / 启动时间必须一致</dd><dt>健康地址</dt><dd><code>${esc(draft.healthUrl)}</code></dd><dt>健康标准</dt><dd>HTTP ${esc(draft.healthCode)}，固定 JSON：release / run / manifest / instanceNonce / PID / startTicks 全部匹配，连续成功 ${esc(draft.healthSuccesses)} 次</dd><dt>身份提取协议</dt><dd><code>service-identity-json-v1</code>；HTTP body 或 script stdout 为唯一 JSON 对象。运行字段由宿主绑定，配方不能自报。旧进程占端口或仅返回 200 均不通过。</dd><dt>失败恢复</dt><dd>${draft.requireRollback==='yes'?'要求恢复旧服务并核旧健康，否则准备失败':'允许明确残留，失败后按冻结策略处理'}</dd><dt>不可逆变更</dt><dd>${scene==='failed-partial'?'本情景另一份获批配方已安装系统依赖；旧服务恢复，但依赖仍保留，不能标完整回滚。':'本配方不安装系统包、不修改数据库；自定义安装可能有残留，必须在审批前明确。'}</dd><dt>取消策略</dt><dd>${draft.cancelPolicy==='after-current-step'?'安装步骤结束后停止后续步骤':'只停止已明确归属本 run 的进程组'}；激活后按已审批补偿执行，不把关闭连接视为取消完成。</dd></dl></div>`; }
  function plan() {
    const intro = scene==='offline-local-frozen'
      ? notice('计划已在本地冻结 · 主机仍未连接','冻结仅保存在本机；尚未执行远程命令。可提交审批申请；提交本身不执行远程命令，真正派发需恢复原连接与权限。核查或取消仍受原连接与权限限制。','warning')
      : scene==='offline-local-freeze'
        ? notice('离线准备部署配方 · 仅本地','主机离线时不自动连接、不执行远程命令；保存只在本机冻结。冻结后可提交审批申请；提交本身不执行远程命令，真正派发需恢复原连接与权限。核查、取消或恢复主机也需回到原连接与权限。','warning')
        : drafting()?notice('准备部署配方','保存将冻结制品、目标、脚本、健康与恢复策略；尚未申请审批，也不会执行远程命令。'):notice('计划内容已冻结','修改任一目标、制品或步骤都必须创建新版本并重新审批。旧申请不会被替换。');
    return intro+
      heading('基本信息','单主机 · 明确步骤')+`<div class="fields-grid"><label class="field"><span>部署名称</span><input id="draft-name" value="${esc(draft.name)}" ${drafting()?'':'readonly'}></label><label class="field"><span>发布版本</span><input id="draft-release" value="${esc(scene==='invalid'?'../latest':draft.release)}" ${drafting()?'':'readonly'}>${scene==='invalid'?'<small class="validation" role="alert">版本只允许字母、数字、点、横线或下划线，不得包含连续点或路径片段。</small>':''}</label><label class="field"><span>远端工作根目录</span><input id="draft-root" value="${esc(draft.root)}" ${drafting()?'':'readonly'}></label><label class="field"><span>权限范围</span><select id="draft-privilege" ${drafting()?'':'disabled'}><option value="current-user">当前用户，不提权</option><option value="sudo-noninteractive">显式 sudo -n（需重新审批）</option></select></label>${drafting()?`<label class="field full"><span>安装步骤脚本</span><textarea id="draft-script" spellcheck="false" aria-label="安装脚本编辑区">${esc(draft.script)}</textarea><small>脚本原文、退出条件与权限随计划冻结；此处仅演示编辑。</small></label>`:''}</div>`+
      (scene==='save-error'?notice('保存失败，草稿保留','本地计划存储暂不可用；尚未提交审批、未执行。修复后重新保存同一草稿。','danger'):'')+(drafting()?recipeEditor():'')+heading('目标身份与环境')+facts()+manifestFacts()+heading('冻结制品','2 个文件 · SHA256')+artifacts()+heading('执行步骤','可展开查看完整原文')+steps()+heading('服务、健康与失败恢复')+health()+frozenContract();
  }
  function statusNotice() {
    const n = {
      'health-old-port':['健康身份失败：旧进程仍占端口','HTTP 200 不等健康。响应 PID / startTicks 属于旧进程，未计本次成功；停止自动推进，按冻结策略恢复。','danger'],
      'health-wrong-run':['健康身份失败：运行记录不符','JSON remoteRunId 不等本次冻结运行。保留失败回执，不以版本字符串相同放行。','danger'],
      'health-wrong-manifest':['健康身份失败：清单摘要不符','JSON manifestHash 与本次冻结清单不同。即使 HTTP 200、release 相同也不通过。','danger'],
      pending:['等待运维审批','此计划尚未执行。AI 不能自行批准；请在已有运维审批队列核对完整计划。','warning'],
      rejected:['此申请已被拒绝','没有派发安装任务。可从原计划新建草稿；原申请不可重复决定。','danger'],
      expired:['此申请已过期','未执行。旧审批不恢复为待审批；核对当前环境后创建新申请。','warning'],
      invalidated:['冻结目标已变化','主机、凭据或制品与申请时不一致，执行已阻断；需重新冻结并审批。','danger'],
      unsupported:['环境检测未通过','目标缺少可用的 systemd 用户会话；在写入前停止。不会自动提权或替换启动方案。','danger'],
      'install-failed':['安装失败，未启动新服务','安装步骤真实退出码 17；停止后续配置和启动，旧服务健康保持，失败事件保留。','danger'],
      'install-timeout':['安装达到时限，停止结果尚待确认','runner 已发出此步骤的停止请求；尚未取得进程组退出回执，不显示失败已停止或已取消。','warning'],
      'staging-failed':['制品校验失败，安装未执行','回读 SHA256 与冻结制品不符；停止安装，仅清理本任务未激活 staging。','danger'],
      starting:['已批准并派发，尚未部署成功','审批只确认此冻结计划的执行许可。等待远端运行回执，不能将“已启动”当作健康。',''],
      'waiting-lock':['等待同一目录的部署任务','另一任务仍持有原子部署锁。不会抢占活动锁；获锁后重新核对环境和版本。',''],
      compensating:['新版本健康失败，正在恢复','将恢复此前记录的版本与服务配置，再验证旧版本健康；恢复结果尚未确认。','warning'],
      'failed-restored':['部署失败，旧版本已恢复','新版本健康未达标；已核验旧版本 2026.11.28-stable 的服务身份与健康。原失败记录保留。','warning'],
      'failed-partial':['部署失败，仍有残留变更','自定义安装步骤已安装系统依赖，无法自动卸载。旧服务已恢复；需按记录处理残留，不能标记完整回滚。','danger'],
      'recovery-failed':['部署失败，恢复也未完成','旧服务健康检查失败。停止自动重试并保留现场；需核查后创建明确恢复计划。','danger'],
      cancelling:['正在取消，等待当前安装步骤结束','此步骤按冻结策略不可中途强杀。确认退出并完成适用补偿后才记为已取消。','warning'],
      cancelled:['取消已确认','当前步骤已结束，后续启动未执行；仅清理本次未激活制品。已核验原服务仍健康。',''],
      unknown:['连接已中断，部署结果未知','远端任务可能继续。只允许核查同一个运行记录；禁止重新执行原申请。','warning'],
      reconciling:['正在只读核查原任务','核对原主机身份、runId、清单 hash 和远端回执；不会再次安装或启动服务。',''],
      'missing-receipt':['找不到可核验的原任务回执','不能据此认定任务未执行，保持结果未知。请核查远端现场，旧申请不能重放。','warning'],
      'target-changed':['主机身份已变化，核查已阻断','不会将原任务指令发送给新主机或新公钥。远端原任务可能继续；须经可信用户核验身份。','danger'],
      succeeded:['部署健康已确认',`安装、服务归属和健康检查分别通过，当前 release = ${releaseValue()}。此为合成执行情景。`,'success'],
    };
    return n[scene]?notice(...n[scene]):notice(lookup[scene],'部署仅按冻结步骤执行。阶段回执与真实退出码分别记录；当前尚未达到最终健康条件。');
  }
  function logRows() {
    const initial=[['12:00:01','system',`已绑定原运行 ${currentRun()}；清单 hash 匹配`],['12:00:02','stdout','环境 Linux x64；当前用户 deploy；所需工具可用'],['12:00:03','stdout','制品 1/2 SHA256 回读匹配；exclusive create'],['12:00:03','stdout','制品 2/2 SHA256 回读匹配；exclusive create'],['12:00:04','system','进入安装步骤；当前步骤结束后可取消']];
    let lines = [...initial,...Array.from({length:48},(_,i)=>['12:00:'+String(5+Math.floor(i/2)).padStart(2,'0'),i===27?'stderr':'stdout',i===27?'样例警告：未使用可选系统插件，继续执行既定步骤':`安装校验 ${String(i+1).padStart(2,'0')}/48：本次版本目录文件及配置检查完成`])];
    if(scene==='starting')lines=[['12:00:01','system',`已派发 ${currentRun()}；等待远端启动回执，尚无安装结果`]];
    if(scene==='waiting-lock')lines=[['12:00:01','system',`原任务 ${currentRun()} 已确认启动`],['12:00:02','system','等待同一目录原 owner 锁；尚未探测或安装']];
    if(scene==='preflight')lines=[initial[0],['12:00:02','system','正在检测 Linux / 架构 / 所需工具；尚无通过结果']];
    if(scene==='staging')lines=[initial[0],initial[1],initial[2],['12:00:03','system','制品 1/2 已核验；第2个仍在传输，安装尚未开始']];
    if(['configuring','activating','checking'].includes(scene))lines.push(['12:00:32','system','安装步骤已核验退出 0']);
    if(['activating','checking'].includes(scene))lines.push(['12:00:35','system','配置步骤已核验退出 0；准备启动本版本']);
    if(scene==='checking')lines.push(['12:00:40','system','服务进程归属已核验；HTTP健康尚未达连续成功条件']);
    if(scene==='succeeded')lines.push(['12:01:12','system','用户服务启动；PID 与本次 release 身份一致'],['12:01:15','stdout',`健康 ${draft.healthSuccesses}/${draft.healthSuccesses}：HTTP ${draft.healthCode}；release ${releaseValue()}`],['12:01:15','system','结果 succeeded；无补偿；remote receipt revision 19']);
    if(scene==='install-failed')lines.push(['12:00:32','stderr','安装步骤退出 17；未配置或启动新服务']);
    if(scene==='install-timeout')lines.push(['12:02:04','system','达到安装时限；已请求停止，进程组退出尚未确证']);
    if(scene==='staging-failed')lines.splice(2,lines.length-2,['12:00:03','stderr','制品 1 SHA256 回读不匹配；安装未执行']);
    if(['compensating','failed-restored','failed-partial','recovery-failed'].includes(scene))lines.push(['12:01:15','stderr','新版本健康失败：期望 release 与实际不符'],['12:01:16','system','执行已冻结的旧版本恢复步骤'],['12:01:22',scene==='recovery-failed'?'stderr':'stdout',scene==='recovery-failed'?'旧服务健康仍失败，停止自动重试':'旧版本 2026.11.28-stable 健康已确认']);
    if(['unknown','missing-receipt','target-changed'].includes(scene))lines.push(['12:00:32','system','观察连接丢失；最后已核验阶段 installing；不重放']);
    return lines.map(([time,stream,message],i)=>`<div class="log-line ${stream}" data-sequence="${i+1}"><time>${time}</time><span class="stream">${stream}</span><span class="message">${esc(message)}</span></div>`).join('');
  }
  function run() {
    const phase = phases.indexOf(scene), complete=scene==='succeeded';
    return statusNotice()+`<div class="run-meta"><span>任务 <code>${currentRun()}</code></span><span>清单 revision 1 · 原任务，不重放</span></div><div class="phase-track" aria-label="执行阶段">${phaseNames.map((name,i)=>`<div class="phase-cell ${complete||i<phase?'done':i===phase?'current':''}">${name}</div>`).join('')}</div>`+
      `<div class="outcomes"><div class="outcome"><span>安装结果</span><strong>${complete?'已核验':terminal.includes(scene)?'见阶段记录':'执行中 / 尚未确认'}</strong><small>安装退出码与副作用单独记录</small></div><div class="outcome"><span>服务归属与健康</span><strong>${complete?'本版本健康':'尚未达到新版本健康'}</strong><small>${complete?'release 身份一致 · 连续 2 次':'启动回执不等健康通过'}</small></div><div class="outcome"><span>失败恢复</span><strong>${scene==='failed-restored'?'旧版本健康已核验':scene==='failed-partial'?'有残留变更':scene==='recovery-failed'?'恢复失败':scene==='compensating'?'补偿执行中':'未触发 / 详见事件'}</strong><small>不承诺任意安装步骤可逆</small></div></div>`+
      heading('阶段日志','按序读取 · stdout / stderr 分开')+`<div class="logs"><div class="log-toolbar"><b>本次运行</b><span class="text-muted">第 1～${(logRows().match(/data-sequence=/g)||[]).length} 条</span><label><input type="checkbox" id="follow-log">跟随最新</label></div><div class="log-scroll" id="log-scroll" tabindex="0" aria-label="阶段日志正文">${logRows()}</div></div>`+
      heading('冻结目标与计划',currentPlan())+facts()+manifestFacts()+heading('服务、健康与恢复策略')+health()+frozenContract()+heading('执行步骤（只读）')+steps();
  }
  function emptyState() {
    const map={loading:['读取部署记录…','只展示已经保存的记录，不伪造进度。'],empty:['尚无部署记录','从当前项目创建部署计划，或让 AI 准备可审阅配方。'],error:['无法读取部署记录','本地存储暂不可用。保留已有草稿；重试只读取，不创建执行任务。'],'no-project':['先选择当前项目','部署制品与操作记录必须绑定可信项目，不能使用客户端自报路径绕过。'],readonly:['当前仅有查看权限','可以查看已授权项目记录；创建、提交审批或取消任务需要相应权限。'],untrusted:['尚未确认主机身份','请通过可信渠道核对 SSH 指纹。身份确认前不发送登录凭据。'],offline:['主机当前未连接','历史记录可读。连接后核查同一个任务，不重新部署旧申请。']};
    const [title,body]=map[scene];return `<div class="empty-panel"><div><div class="empty-symbol" aria-hidden="true">▤</div><h2>${title}</h2><p>${body}</p>${scene==='empty'?btn('新建部署计划','new','primary'):scene==='error'?btn('重新读取','retry'):scene==='offline'?btn('连接并核查原任务','reconcile'):scene==='untrusted'?btn('查看主机身份','trust'):''}</div></div>`;
  }
  function historyEmptyState() {
    return `<div class="empty-panel"><div><div class="empty-symbol" aria-hidden="true">▤</div><h2>尚无部署记录</h2><p>当前已绑定的项目、主机与会话范围内没有部署记录。可以新建计划；选择范围不会建立连接，保存只冻结，提交仍需可信审批。</p><p class="text-muted">当前范围：文档服务 / 发布准备 · 仅本机项目与会话</p>${btn('新建部署计划','new','primary')}</div></div>`;
  }
  function render() {
    $('scene').value=scene;
    const isolated=['loading','empty','error','no-project','readonly','untrusted','offline','history-empty'].includes(scene);
    $('connection').textContent=offlineContext?'未连接':scene==='untrusted'?'未信任':'已连接';
    $('history-scroll').innerHTML=scene==='empty'?'<p class="text-muted" style="padding:12px">无记录</p>':Array.from({length:12},(_,i)=>`<button type="button" class="history-item ${i===selectedHistory?'active':''}" data-history="${i}"><strong>${i===0?esc(draft.name):'文档服务历史版本'}</strong><span class="history-line"><span>${i===0?esc(draft.release):`2026.11.${String(29-i).padStart(2,'0')}-stable`}</span><span>${i===0?selectedHistory?'已冻结':esc(lookup[scene].split('·')[0]):'健康'}</span></span></button>`).join('');
    if(scene==='no-project')$('history-scroll').innerHTML='<p class="text-muted" style="padding:12px">先选择当前项目</p>';
    if(scene==='loading')$('history-scroll').innerHTML='<p class="text-muted" style="padding:12px">正在读取当前范围记录…</p>';
    if(scene==='history-empty')$('history-scroll').innerHTML='<p class="text-muted" style="padding:12px">此范围暂无部署记录</p>';
    $('page-title').textContent=isolated?'软件部署':selectedHistory?'文档服务历史版本':draft.name;
    $('state-badge').textContent=lookup[scene].split('·').join(' · ');
    $('state-badge').className='deploy-badge '+(scene==='succeeded'?'success':['unknown','missing-receipt','pending','cancelling','compensating','failed-restored','offline-local-freeze','offline-local-frozen'].includes(scene)?'warning':['invalid','invalidated','unsupported','recovery-failed','failed-partial','target-changed'].includes(scene)?'danger':active()||scene==='reconciling'?'running':'');
    const planStates=['draft','invalid','save-error','prepared','pending','rejected','expired','invalidated','unsupported'];
    $('detail-scroll').innerHTML=scene==='history-empty'?historyEmptyState():scene==='offline-local-freeze'?notice('主机离线 · 仅可本地编辑与冻结','已绑定的项目与会话保持；不会自动连接或执行远程命令。保存只在本机冻结，之后可提交审批申请；真正派发需恢复原连接与权限。','warning')+plan():scene==='offline-local-frozen'?plan():isolated?emptyState():planStates.includes(scene)?(['draft','invalid','save-error','prepared'].includes(scene)?'':statusNotice())+plan():run();
    let actions='';
    if(drafting())actions=`<span class="action-hint">尚未冻结 · 保存不执行</span>${btn('取消编辑','discard')}${btn('保存并冻结计划','freeze','primary')}`;
    else if(scene==='offline-local-frozen')actions=`<span class="action-hint">仅本机冻结 · 提交只进入审批队列</span>${btn('从此新建草稿','new')}${btn('提交审批','submit','primary')}`;
    else if(scene==='prepared')actions=`<span class="action-hint">内容固定 · 修改需新版本</span>${btn('从此新建草稿','new')}${btn('提交审批','submit','primary')}`;
    else if(scene==='pending')actions=`<span class="action-hint">待可信用户决定 · 10 分钟内有效</span>${btn('查看冻结申请','review')}`;
    else if(active())actions=`<span class="action-hint">已派发不等健康 · 可关闭后继续核查</span>${btn(scene==='cancelling'?'取消请求处理中…':'取消此任务','cancel','danger',scene==='cancelling')}`;
    else if(['unknown','missing-receipt','reconciling'].includes(scene))actions=`<span class="action-hint">原申请禁止重放</span>${btn(scene==='reconciling'?'只读核查中…':'只读核查原任务','reconcile','primary',scene==='reconciling')}`;
    else if(scene==='target-changed')actions=`<span class="action-hint">身份变化，禁止连接新目标</span>${btn('查看冻结身份','identity')}`;
    else if(!isolated)actions=`<span class="action-hint">保留原记录 · 原申请不可再次执行</span>${btn('从此新建计划','new')}`;
    else actions=`<span class="action-hint">项目与主机范围不自动扩大</span>${btn('新建部署计划','new','primary',!['empty','history-empty'].includes(scene))}`;
    $('deployment-actions').innerHTML=actions;
    $('new-plan').disabled=isolated&&scene!=='empty'&&scene!=='history-empty';
    if(readonlyAccess){$('new-plan').disabled=true;document.querySelectorAll('[data-action="new"],[data-action="cancel"],[data-action="submit"]').forEach(element=>element.disabled=true);}
    if(['no-project','loading','error'].includes(scene))document.querySelectorAll('[data-history]').forEach(element=>element.disabled=true);
    $('append-log').disabled=!$('log-scroll');
    for(const id of ['name','release','root','script'])$('draft-'+id)?.addEventListener('input',e=>draft[id]=e.target.value);
    document.querySelectorAll('textarea').forEach(element=>element.wrap='off');
    document.querySelectorAll('[data-recipe]').forEach(el=>el.addEventListener('input',e=>draft[e.target.dataset.recipe]=e.target.value));
    if($('draft-privilege'))$('draft-privilege').value=draft.privilege;
    $('draft-privilege')?.addEventListener('change',e=>{draft.privilege=e.target.value;feedback('权限变化必须随新计划完整展示并重新审批（设计演示）。');});
    $('follow-log')?.addEventListener('change',e=>{if(e.target.checked)$('log-scroll').scrollTop=$('log-scroll').scrollHeight;});
    $('detail-scroll').scrollTop=0;
    document.body.dataset.scenario=scenarioByScene[scene]||'';
    document.body.dataset.offlineContext=offlineContext?'true':'false';
    window.DeploymentDesignState={scene,version:'UI-CR111-FEAT016-v5-candidate-r2',synthetic:true,softwareExecuted:false,selectedHistory};
  }
  function closeDialog(){ $('deployment-dialog').close(); }
  function dialog(title,body,actions){$('dialog-title').textContent=title;$('dialog-body').innerHTML=body;$('dialog-actions').innerHTML=actions;$('deployment-dialog').showModal();}
  document.addEventListener('click',event=>{
    const history=event.target.closest('[data-history]');if(history){if(['no-project','loading','error'].includes(scene)){feedback('当前范围尚未可读，不能打开历史记录。');return;}selectedHistory=Number(history.dataset.history);scene=selectedHistory?'succeeded':'prepared';if($('deployment-dialog').open)closeDialog();render();return;}
    const el=event.target.closest('[data-action]');if(!el||el.disabled)return;
    switch(el.dataset.action){
      case 'new':setScene(offlineContext?'offline-local-freeze':'draft',{keepOfflineContext:offlineContext});break;
      case 'discard':setScene(scene==='offline-local-freeze'?'history-empty':'empty',{keepOfflineContext:scene==='offline-local-freeze'});break;
      case 'freeze':
        if(scene==='offline-local-freeze'){
          if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(draft.release)||draft.release.includes('..')){feedback('版本格式不符合冻结规则；计划仍保留在本机，未提交审批。');break;}
          setScene('offline-local-frozen');feedback('计划已仅在本机冻结；未连接、未提交审批、未执行远程命令。');break;
        }
        if(scene==='save-error'){feedback('模拟存储错误，当前草稿仍保留，未提交审批。');}else if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(draft.release)||draft.release.includes('..')){setScene('invalid');}else{setScene('prepared');feedback('已冻结合成计划，未执行任何远程命令。');}break;
      case 'history':dialog(scene==='history-empty'?'此范围部署记录（合成）':'此主机部署记录（合成）',$('history-scroll').innerHTML,btn('关闭','dialog-close'));break;
      case 'submit':setScene('pending',{keepOfflineContext:offlineContext});break;
      case 'review':dialog('冻结部署申请（只读）',notice('等待运维审批队列决定','本视图只能查看。批准或拒绝由已有运维审批界面处理；AI不能自批。','warning')+facts()+manifestFacts()+heading('冻结制品')+artifacts()+heading('完整步骤')+steps()+heading('恢复与副作用')+health()+frozenContract(),btn('关闭','dialog-close'));break;
      case 'cancel':dialog('取消此部署任务',`<p>仅取消 <code>${deploymentId}</code>。当前安装步骤按已审批策略等待结束，不强杀系统包事务。</p><p>随后停止后续步骤；若已激活，按冻结补偿策略恢复旧服务并验证健康。</p><p>关闭窗口或断开SSH不等于远端已停止。只有读取到明确的停止与补偿回执后才记“已取消”。</p><p>无法确认时保持“结果未知”，不会自动重放原申请或删除其他版本。</p>`,btn('继续观察','dialog-close')+btn('确认请求取消','confirm-cancel','danger'));break;
      case 'confirm-cancel':closeDialog();setScene('cancelling');break;
      case 'dialog-close':closeDialog();break;
      case 'reconcile':setScene('reconciling');break;
      case 'retry':setScene('prepared');feedback('演示重新读取本地计划；未创建或执行远程任务。');break;
      case 'trust':case 'identity':dialog('冻结主机身份',facts()+notice('通过可信渠道核对','本部署稿不会确认公钥或读取SSH凭据；使用既有主机身份确认入口。','warning'),btn('关闭','dialog-close'));break;
    }
  });
  $('scene').addEventListener('change',e=>setScene(e.target.value));
  $('theme').addEventListener('click',()=>document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark');
  $('advance').addEventListener('click',()=>{const flow=['draft','prepared','pending','starting',...phases];const i=flow.indexOf(scene);let next=flow[(i+1)%flow.length]||'draft';if(offlineContext&&next==='draft')next='offline-local-freeze';setScene(next,{keepOfflineContext:offlineContext});feedback('仅切换合成情景，未发生可信审批或软件执行。');});
  $('new-plan').addEventListener('click',()=>setScene(offlineContext?'offline-local-freeze':'draft',{keepOfflineContext:offlineContext}));
  $('append-log').addEventListener('click',()=>{const log=$('log-scroll');if(!log)return;const line=document.createElement('div');line.className='log-line system';line.innerHTML='<time>12:02:00</time><span class="stream">system</span><span class="message">仿真追加事件：只扩展现有日志节点，不重挂编辑或滚动容器。</span>';line.dataset.sequence=String(log.children.length+1);log.append(line);if($('follow-log')?.checked)log.scrollTop=log.scrollHeight;});
  $('dialog-x').addEventListener('click',closeDialog);
  document.documentElement.dataset.theme=params.get('theme')==='dark'?'dark':'light';
  window.DeploymentDesign={scenes:scenes.map(([id,label])=>({id,label})),setScene,getDraft:()=>({...draft}),isOfflineContext:()=>offlineContext,synthetic:true};
  render();
})();
