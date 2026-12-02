(() => {
  'use strict';
  const version = 'UI-CR111-FEAT017-v1';
  const $ = selector => document.querySelector(selector);
  const escape = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const query = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = query.get('theme') === 'dark' ? 'dark' : 'light';
  const sha = ch => ch.repeat(64);
  const fixture = {
    requestId: 'appr_demo_deployment_111', projectId: 'project-demo-appointments', sessionId: 'session-demo-review',
    hostId: 'host-demo-docs', host: '本地测试机', target: 'release@192.0.2.25:2222',
    fingerprint: 'SHA256:demo-only-not-a-real-host-key-fingerprint', planId: 'deploy-plan-demo-111',
    jobId: 'deployment-job-demo-111', remoteRunId: 'remote-run-demo-111', manifestHash: sha('a'), runnerHash: sha('b'),
    submitted: '14:10:00', releaseId: 'release-20261129.1',
  };
  const spec = {
    schemaVersion:2,kind:'software-deployment',name:'预约服务测试版',remoteRoot:'/srv/appointments-demo',releaseId:fixture.releaseId,
    targetRequirements:{os:'linux',architectures:['x86_64'],requiredTools:['sh','sha256sum','curl','setsid'],privilege:'current-user',minimumFreeBytes:67108864,supervisor:'setsid'},
    artifacts:[{sourcePath:'dist/appointments-demo.tar',relativePath:'packages/appointments-demo.tar',mode:'0600'}],
    steps:[
      {stepId:'check-runtime',phase:'preflight',script:'command -v sh && command -v tar && command -v curl',cwd:'release',env:{},timeoutMs:30000,expectedExitCodes:[0],changes:'只检查已存在工具，不自动安装',reversibility:'reversible',cancelPolicy:'after-current-step'},
      {stepId:'install-package',phase:'install',script:'sha256sum -c packages/checksums.txt\ntar -xf packages/appointments-demo.tar -C app',cwd:'release',env:{APP_ENV:'demo'},timeoutMs:180000,expectedExitCodes:[0],changes:'写入本次release的app目录，不覆盖旧release',reversibility:'reversible',cancelPolicy:'after-current-step'},
      {stepId:'write-config',phase:'configure',script:'install -m 0600 config/demo.conf app/config.conf',cwd:'release',env:{},timeoutMs:30000,expectedExitCodes:[0],changes:'写入本release演示配置，不含秘密',reversibility:'reversible',cancelPolicy:'after-current-step'},
      {stepId:'activate-release',phase:'activate',script:'./activate-demo-release.sh',cwd:'release',env:{},timeoutMs:30000,expectedExitCodes:[0],changes:'切换current并启动本release服务；失败执行既定恢复',reversibility:'compensating',cancelPolicy:'process-group'},
    ],
    service:{kind:'custom',identity:'appointments-demo',definition:'本次release下app/appointments-demo，以独立进程组运行',startScript:'./app/start-demo.sh',statusScript:'./app/status-demo.sh --json',stopScript:'./app/stop-demo.sh --owned-only',ownership:{marker:'release-manifest',expectedReleaseId:fixture.releaseId}},
    healthChecks:[{checkId:'owned-health',kind:'loopback-http',url:'http://127.0.0.1:18111/health',expectedStatus:200,expectedRelease:fixture.releaseId,attemptTimeoutMs:3000,totalTimeoutMs:30000,consecutiveSuccesses:2,identityProof:'service-identity-json-v1'}],
    rollback:{requireRollback:true,script:'./restore-previous-demo.sh --verify-owned-service',timeoutMs:60000,residualChanges:['本次release目录与受管日志保留供对账'],verifyPreviousHealth:true},
    executionBudgetMs:600000,retentionDays:14,
  };
  let mode = query.get('scenario') || 'pending';
  const validModes = [...$('#scenario').options].map(option => option.value);
  if (!validModes.includes(mode)) mode = 'pending';
  let timer = null;
  let priorFocus = null;
  const states = {
    pending:['需审批',''],multi:['需审批',''],busy:['正在派发','state'],dispatched:['已派发','state'],
    'job-running':['已派发','state'],'job-succeeded':['已派发','state'],'job-failed':['已派发','state'],'job-partial':['已派发','state'],'job-recovery-failed':['已派发','state'],'job-unknown':['已派发','state'],
    'dispatch-unknown-unbound':['派发结果未知','state'],
    'dispatch-unknown':['派发结果未知','state'],'dispatch-failed':['派发失败','terminal'],invalidated:['申请已失效','terminal'],missing:['需审批',''],
    noPermission:['无操作权限','terminal'],rejected:['已拒绝','terminal'],expired:['已过期','terminal'],
    'command-succeeded':['执行成功','terminal'],
  };
  const jobStates = {
    dispatched:['starting','已登记，等待安装与健康结果'],'job-running':['installing','安装中 · 尚未完成'],
    'job-succeeded':['succeeded','部署成功 · 本release/run/manifest及服务健康身份均已核查'],
    'job-failed':['failed-restored','部署失败 · 旧版本及其健康已恢复'],'job-partial':['failed-partial','部署失败 · 旧服务已恢复，仍有已声明残留'],
    'job-recovery-failed':['recovery-failed','部署失败 · 恢复未成功，当前服务健康未确认'],
    'job-unknown':['unknown','原任务结果未知 · 远端可能继续，禁止重新派发'],
    'dispatch-unknown':['unknown','远端是否开始尚未确认 · 只查询原任务，禁止重发安装'],
  };
  function meta(name, value) { return `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`; }
  function resultFor(state) {
    if (state === 'busy') return '<p class="result unknown" role="status">批准决定已记录 · 正在进行有界派发，尚未确认远端安装或健康。</p>';
    if (jobStates[state]) return `<p class="result unknown" role="status">${state === 'dispatch-unknown' ? '派发回执未确认' : '一次派发已记录'} · 审批不代表部署完成，原申请不能重放。</p>`;
    const messages = {
      'dispatch-failed':'派发前检查明确失败 · 未执行安装 · 原申请不能重试，修正后须新申请。',
      'dispatch-unknown-unbound':'未获得可核查的任务绑定 · 不能确定是否已开始；禁止重放，不生成虚构任务链接。',
      invalidated:'冻结目标、信任或凭据已变化 · 当前申请不能批准。',
      noPermission:'当前会话已无服务器写权限 · 禁止派发；保留原申请记录。',
      rejected:'已拒绝此项申请 · 未派发、未执行。',expired:'申请已超过10分钟有效期 · 未派发。',
      missing:'主机指纹缺失 · 当前申请不可执行。',
      'command-succeeded':'普通命令结果已记录 · 退出码0；不代表软件部署成功。',
    };
    return messages[state] ? `<p class="result failed" role="status">${escape(messages[state])}</p>` : '';
  }
  function card(state, ordinary = false, globallyBusy = false) {
    const item = ordinary ? {...fixture,requestId:'appr_demo_command_112'} : fixture;
    const [status,tone] = states[state] || states.pending;
    const actionable = ['pending','multi','missing','busy'].includes(state);
    const plan = ordinary
      ? '<div class="field"><label>申请命令</label><pre>systemctl --user status appointments-demo</pre></div>'
      : `<dl class="deployment-meta">${meta('部署计划',item.planId)}${meta('计划修订','1')}${meta('版本',item.releaseId)}${meta('清单SHA256',item.manifestHash)}${meta('执行器SHA256',item.runnerHash)}${meta('权限','当前用户 · 无sudo、无交互凭据')}${meta('阶段','环境检查 → 安装 → 配置 → 启动 → 身份健康检查')}${meta('制品','dist/appointments-demo.tar → packages/appointments-demo.tar · 0600')}${meta('预算','派发≤20秒，原认领≤60秒；任务总10分钟；健康连续2次；恢复≤60秒')}${meta('健康身份','service-identity-json-v1：本次release/run/manifest/nonce及独立PID/ticks/boot逐项匹配；仅HTTP200不能通过')}${meta('恢复边界','恢复旧current及旧服务健康；保留release目录/日志，不承诺任意安装可逆')}</dl>
        <details class="deployment-recipe"><summary>查看完整冻结配方（只读）</summary><pre tabindex="0">${escape(JSON.stringify({spec,artifacts:[{sourcePath:'dist/appointments-demo.tar',relativePath:'packages/appointments-demo.tar',sizeBytes:18432,sha256:sha('c'),mode:'0600'}]},null,2))}</pre></details>`;
    const job = !ordinary && jobStates[state] ? `<section class="deployment-job" aria-label="此审批的唯一部署任务"><div class="job-state">${escape(jobStates[state][1])}</div><dl class="deployment-meta">${meta('任务',item.jobId)}${meta('远端run',item.remoteRunId)}</dl><button type="button" class="btn" data-job-state="${escape(state)}" data-open-job="${escape(item.jobId)}">查看部署任务</button></section>` : '';
    return `<article class="approval" data-approval="${escape(item.requestId)}"><div class="approval-title"><div><b>${escape(item.host)} · ${ordinary ? '远程命令' : '软件部署'}</b><span>${ordinary ? 'AI侧栏' : '受管计划'} · 申请 ${escape(item.requestId)}</span></div><i class="${tone}">${status}</i></div><div class="field"><label>冻结目标</label><code>${escape(item.target)}</code></div><div class="field"><label>SSH 主机指纹 · SHA256</label><code>${escape(state === 'missing' ? '指纹缺失，当前申请不可执行' : item.fingerprint)}</code></div>${plan}<p class="risk">${ordinary ? '批准只授权这一次命令；退出码和实际结果另行记录。' : '批准只授权此冻结配方的一次派发。安装、启动与健康由部署任务分别核查；断线或未知结果不能重新批准原申请。'}</p>${resultFor(state)}${job}<div class="card-actions"><span class="timing">提交于 ${escape(item.submitted)} · 10 分钟内有效</span>${actionable ? `<button type="button" class="btn decision" data-decision="reject" ${globallyBusy || state === 'busy' ? 'disabled' : ''}>拒绝此项</button><button type="button" class="btn primary danger decision" data-decision="approve" ${globallyBusy || state === 'busy' || state === 'missing' ? 'disabled' : ''}>${state === 'busy' ? '正在派发…' : '批准此项'}</button>` : ''}</div></article>`;
  }
  function render(next = mode) {
    clearTimeout(timer); timer = null; mode = next; $('#scenario').value = mode;
    const simple = {loading:'正在读取审批记录…',error:'审批记录读取失败；未推断远端状态。',empty:'当前没有待审批或已载入的结果记录。'};
    $('#approval-list').innerHTML = simple[mode]
      ? `<div class="queue-message" role="status">${simple[mode]}${mode === 'error' ? '<br><button class="btn" data-retry>重新读取记录</button>' : ''}</div>`
      : mode === 'multi' ? card('pending') + card('pending',true) : mode === 'busy' ? card('busy',false,true) + card('pending',true,true) : card(mode);
    $('#queue-caption').textContent = simple[mode] ? '审批与部署状态分别记录' : mode === 'pending' || mode === 'multi' || mode === 'missing' ? `AI 提交了 ${mode === 'multi' ? 2 : 1} 条请求，请逐项决定` : mode === 'busy' ? '正在处理一次派发，其余申请暂不可决定' : jobStates[mode] ? '当前显示审批派发结果，部署结果单独核查' : '当前显示申请终态';
  }
  function close() { $('#approval-shade').hidden = true; if (priorFocus?.isConnected) priorFocus.focus({preventScroll:true}); }
  function open() { priorFocus = document.activeElement; $('#approval-shade').hidden = false; $('#approval-list').focus({preventScroll:true}); }
  $('#approval-list').addEventListener('click', event => {
    const action = event.target.closest('[data-decision]');
    if (action && !action.disabled) {
      const article = action.closest('[data-approval]'), id = article.dataset.approval, ordinary = id === 'appr_demo_command_112';
      if (action.dataset.decision === 'reject') { article.outerHTML = card('rejected',ordinary); if (!ordinary) mode = 'rejected'; return; }
      article.outerHTML = card('busy',ordinary,true);
      $('#approval-list').querySelectorAll('[data-decision]').forEach(button => { button.disabled = true; });
      mode = 'busy'; $('#queue-caption').textContent = '正在处理一次派发，其余申请暂不可决定';
      timer = setTimeout(() => {
        const current = $('#approval-list').querySelector(`[data-approval="${id}"]`);
        if (!current) return;
        current.outerHTML = card(ordinary ? 'command-succeeded' : 'dispatched',ordinary);
        $('#approval-list').querySelectorAll('[data-decision]').forEach(button => { button.disabled = false; });
        mode = ordinary ? 'command-succeeded' : 'dispatched';
        $('#queue-caption').textContent = $('#approval-list').querySelector('[data-decision]') ? '其余申请仍待逐项决定' : '当前显示审批派发结果，部署结果单独核查';
      },450); return;
    }
    if (event.target.closest('[data-retry]')) { render('pending'); return; }
    if (event.target.closest('[data-open-job]')) {
      const [state,message] = jobStates[event.target.closest('[data-open-job]').dataset.jobState];
      $('#job-record').textContent = JSON.stringify({planId:fixture.planId,jobId:fixture.jobId,remoteRunId:fixture.remoteRunId,manifestHash:fixture.manifestHash,state,observation:'local-design-fixture',message,remoteProbeExecuted:false},null,2);
      $('#job-details').hidden = false; close(); $('#back-to-queue').focus({preventScroll:true});
    }
  });
  $('#scenario').addEventListener('change',() => render($('#scenario').value));
  $('#theme').addEventListener('click',() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; });
  $('.close').addEventListener('click',close); $('#close-queue').addEventListener('click',close); $('#open-queue').addEventListener('click',open); $('#back-to-queue').addEventListener('click',open);
  document.addEventListener('keydown',event => { if (event.key === 'Escape' && !$('#approval-shade').hidden) { event.preventDefault(); close(); } });
  window.deploymentApprovalDesign = Object.freeze({version,getState:() => ({mode,open:!$('#approval-shade').hidden,fixture:{...fixture},spec:structuredClone(spec)}),setScenario:next => { if (!validModes.includes(next)) throw Error('Unknown design scenario'); render(next); },open,close});
  render(); open();
})();
