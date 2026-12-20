/* UI-CR155-v2.3 · 固定合成审批/回执；无 IPC、安装、命令或软件配置写入。 */
(async () => {
  'use strict';
  // 只扩展既有内部入口；本域 partial/CSS 不要求改全局 app.js 或 index.html。
  const source = document.currentScript.src;
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('cr155-terminal-config.css', source).href;
  document.head.append(style);
  const partial = document.createElement('script');
  partial.src = new URL('cr155-terminal-config.js', source).href;
  document.head.append(partial);
  const query = new URLSearchParams(location.search);
  const scene = String(query.get('scene') || '');
  if (!scene.startsWith('cr155-approval')) return;
  const parts = scene.slice('cr155-approval'.length).split('-').filter(Boolean);
  const labels = {
    pending:'等待审批', submitting:'提交中', allowed:'已允许一次', consumed:'批准已使用',
    denied:'已拒绝', expired:'已过期', cancelled:'已取消', stale:'历史尝试', error:'读取失败',
    blocked:'受管底座不可用', unknown:'结果未知', completed:'已完成', failed:'真实失败',
    config_changed:'配置已改变', readonly:'只读查看', policy_allowed:'宿主策略无需人审',
    loading:'读取中', empty:'暂无请求'
  };
  const requested = query.get('approval') || parts.find(part => labels[part]) || 'pending';
  const initial = labels[requested] ? requested : 'pending';
  const viewRun = query.get('approvalView') === 'run' || parts.includes('run');
  // 公开入口原有白名单只转发 scene；所有新状态也可由 scene 后缀到达，不改入口。
  const permissionOptions = ['default','auto','agent','full','plan','readonly','readOnly'];
  const permission = permissionOptions.includes(query.get('permission')) ? query.get('permission') : parts.find(part => permissionOptions.includes(part)) || 'default';
  const readOnly = initial === 'readonly' || query.get('readOnly') === '1' || parts.includes('viewreadonly') || ['plan','readonly','readOnly'].includes(permission);
  const network = permission === 'full' ? 'Allowed' : 'Disabled';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))].map(byte => byte.toString(16).padStart(2,'0')).join('');
  const content = [
    '# 预约服务交付说明', '', '范围：取消预约后的名额回补，仅当前项目资料。',
    '保留运营已经修改的正文，不覆盖历史验收记录。', '', '## 本次核对',
    '1. 取消仅针对参与者本人的有效预约。', '2. 重复取消保持幂等，不重复释放名额。',
    '3. 满额与余量更新使用同一个容量边界。', '4. 失败时保留原记录并给出可恢复原因。',
    '5. 输出不包含账户凭据或项目外文件。', '6. 节点等待审批不暂停独立分支。',
    '7. 运行、节点、尝试与工具调用分别绑定。', '8. 参数改变必须创建新请求。',
    '9. 历史尝试不能恢复为当前批准。', '10. 只允许本次调用消费批准。',
    '11. 撤权或超时后不继续执行。', '12. 配置改变不能复用旧请求。',
    '13. 结果未知不得自动重放。', '14. 本文、身份与执行回执全部为固定合成设计，不是软件运行事实。'
  ].join('\n');
  const meta = {
    file:{title:'文件工具', name:'fs_write', label:'目标文件', target:'docs/交付说明.md', policy:'项目内文件 · 单次调用'},
    platform:{title:'平台工具', name:'platform:write_requirement_doc', label:'工具 / 项目作用域', target:'write_requirement_doc / proj-demo-031 · FEAT-031', policy:'项目绑定 · 仍核验业务权限'},
    mcp:{title:'用户 MCP 工具', name:'mcp:mcp-demo-01:update_record', label:'稳定别名 / 原始工具', target:'user_mcp_4f0a / update_record · mcp-demo-01', policy:'未知外部副作用按写处理 · 配置指纹绑定'},
    terminal:{title:'受控终端／构建', name:'terminal:managed_command', label:'宿主程序 / 固定工作目录', target:'Node.js · alias=node / node.root', policy:`网络 ${network} · 继承 ${permission} · 不接受工具参数升级`}
  };
  const explanations = {
    pending:'此调用等待你的决定；只影响这一次工具调用，其它独立节点继续运行。',
    submitting:'正在提交本次决定；重复操作已禁用，不发出第二次批准。',
    allowed:'只允许了这一次调用，尚不代表执行成功；请核对本次工具回执。',
    consumed:'本次批准已消费，不能再次使用；执行结果以工具回执为准。',
    denied:'已拒绝本次调用，宿主未启动该工具；不影响其它独立节点。',
    expired:'已超过本请求有效期，宿主未启动该调用；旧批准不能重放。',
    cancelled:'本请求已取消，不能恢复批准；是否已有副作用以回执为准，不自动重放。',
    stale:'这是第 1 次尝试的历史请求；当前活动尝试为第 2 次，禁止恢复或重放。',
    error:'无法完整核对本次参数，禁止批准。重试只重新读取同一请求，不执行工具。',
    blocked:'受管环境未满足安装信任、旁置 runner 或网络策略校验；未启动（executed=false），不是成功，也不是结果未知。请修正节点配置后开始新尝试。',
    unknown:'副作用可能已发出，但退出或清理结果无法确认。结果未知，禁止自动重放；保留本次回执供核查。',
    completed:'本次完整回执记录已完成。终端仅在 exitCode=0、输出完整、进程树停止且清理完成时使用此状态；本稿为合成回执。',
    failed:'本次工具回执为失败；非零退出、输出不完整或清理失败不能标为成功，不复用旧批准。',
    config_changed:'宿主配置指纹与本请求不一致，旧批准已失效。重新读取不能恢复此批准；修正配置后创建新请求。',
    readonly:'当前为只读查看；即使请求仍有效，也不能提交批准或拒绝。历史消息始终只读。',
    policy_allowed:'当前 agent/full 由宿主策略免人审，仍核验本次身份、参数、配置与期限；不是已执行或已成功。'
  };
  function safeProjection(value, key = '', result = {complete:true}) {
    if (/token|secret|password|authorization|credential/i.test(key)) { result.complete = false; return '[已脱敏：凭据]'; }
    if (typeof value === 'string' && /^(?:[a-z]:[\\/]|\\\\|\/|file:)/i.test(value)) { result.complete = false; return '[已隐藏：项目外绝对路径]'; }
    if (Array.isArray(value)) return value.map(item => safeProjection(item, key, result));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name,item]) => [name,safeProjection(item,name,result)]));
    return value;
  }
  function receiptFor(type, state) {
    if (!['completed','failed','blocked','unknown','cancelled'].includes(state)) return null;
    const status = {completed:'succeeded',failed:'failed',blocked:'blocked',unknown:'unknown',cancelled:'cancelled'}[state];
    const executed = !['blocked','cancelled'].includes(state);
    if (type !== 'terminal') return {
      status,executed,isError:state !== 'completed',automaticReplayAllowed:false,
      content:state === 'blocked' ? '合成回执：工具目录、权限或当前配置未满足调用前置条件。'
        : state === 'unknown' ? '合成回执：外部副作用可能已发出，结果无法确认。'
        : state === 'failed' ? '合成回执：业务工具返回错误，不能当成成功。'
        : state === 'cancelled' ? '合成回执：调用前取消，没有启动工具。'
        : '固定合成完整业务回执，不表示真实软件或业务验收通过。',
      source:'固定合成设计回执',toolType:type
    };
    return {
      status, phase: state === 'blocked' ? 'not_started' : state === 'unknown' ? 'workload_resumed' : 'complete',
      exitCode: executed && state !== 'unknown' ? (state === 'completed' ? 0 : 2) : null,
      stdout: executed ? ['合成输出 · 无真实工具或程序执行', ...Array.from({length:24},(_,i) => `设计回执 ${String(i+1).padStart(2,'0')}：核对本次调用身份、参数与资料范围，不表示真实验收通过。`)].join('\n') : '',
      stderr: state === 'failed' ? '合成失败：交付资料未满足检查合同。' : '',
      outputComplete: state !== 'unknown', outputTruncated:false, treeStopped:state !== 'unknown', executed,
      unknownReason: state === 'unknown' ? '合成故障：已启动后无法确认进程树收尾，禁止自动重放。' : null,
      cleanupComplete:state !== 'unknown', cleanupError: state === 'unknown' ? '合成清理状态未知' : null,
      source:'固定合成设计回执', toolType:type
    };
  }
  async function request(type, index) {
    const target = meta[type];
    const attempt = initial === 'stale' ? 1 : 2;
    const authority = {projectId:'proj-demo-031',runId:'flowrun-demo-031',nodeRunId:'node-run-work',nodeAttempt:attempt,executionAttemptId:`attempt-demo-work-${attempt}`};
    const args = type === 'file' ? {path:'docs/交付说明.md',content}
      : type === 'platform' ? {projectId:authority.projectId,kind:'story',parentEntityId:'FEAT-031',title:'交付说明',content}
      : type === 'mcp' ? {recordId:'demo-record-031',status:'prepared',notes:content}
      : {programAlias:'node',programHash:'1ec79855725eb0a9a8cfd983d2e0d3494dc3b8b910af6df6f6cbfd91d412eaf9',installationId:'verifier-demo-01',args:['--check','delivery-031.js'],cwdHash:await digest('node.root / 合成项目根')};
    // 仅此负例使用不可执行占位；秘密和绝对路径不会进入 DOM/剪贴板，且禁止批准。
    if ((query.get('paramsState') === 'sensitive' || parts.includes('sensitive')) && type === 'mcp') {
      args.authorization = '[不可执行的合成凭据占位]';
      args.exportPath = 'C:\\DesignDemo\\private\\export.json';
    }
    const projection = {complete:true};
    const displayArgs = safeProjection(args,'',projection);
    let state = initial;
    if (readOnly && state === 'pending') state = 'readonly';
    if (state === 'pending' && ['agent','full'].includes(permission)) state = 'policy_allowed';
    if (!projection.complete) state = 'error';
    const createdAt = Date.now();
    const row = {
      id:`approval-demo-${type}-${index}`, type, target, authority, state, toolCallId:`call-demo-${type}-${index}`,
      displayArgs, complete:projection.complete, createdAt,
      expiresAt:initial === 'expired' ? createdAt - 1 : createdAt + 300000,
      finalArgsHash:await digest({authority,toolName:target.name,arguments:args,configurationFingerprint:'configuration-demo-v1',network}),
      feedback:'', receipt:receiptFor(type,state)
    };
    if ((query.get('outputComplete') === '0' || parts.includes('incomplete')) && row.receipt) {
      row.receipt.outputComplete = false;
      if (row.state === 'completed') { row.state = 'failed'; row.receipt.status = 'failed'; }
    }
    return row;
  }
  const selectedType = meta[query.get('toolType')] ? query.get('toolType') : parts.find(part => meta[part]) || 'file';
  const types = query.get('requests') === '4' || parts.includes('requests4') ? Object.keys(meta) : [selectedType];
  const rows = await Promise.all(types.map((type,index) => request(type,index+1)));
  function ttl(row) {
    const seconds = Math.max(0,Math.ceil((row.expiresAt-Date.now())/1000));
    return `剩余 ${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')} · 有效期不超过 5 分钟及运行 deadline`;
  }
  function explanation(row) {
    if (row.type !== 'terminal' && row.state === 'blocked') return `${row.target.title}的目录、权限或配置校验未满足；宿主未启动（executed=false），不是成功，也不是结果未知。核对当前工具配置后创建新请求，不复用旧批准。`;
    if (row.type !== 'terminal' && row.state === 'completed') return '本次完整工具回执记录已完成（合成）；业务是否成功以该工具真实回执为准，不把本稿当作实际软件验收。';
    if (row.type !== 'terminal' && row.state === 'failed') return '本次工具返回错误／业务校验失败，不能显示成功；请核对该工具回执，不复用旧批准。';
    return explanations[row.state];
  }
  function card(row) {
    const actionable = row.state === 'pending' && row.complete && !readOnly && row.expiresAt > Date.now();
    const identity = row.authority;
    const paramsLabel = row.complete ? '完整工具参数与写入内容' : '脱敏参数（不可批准）';
    return `<section class="cr155-approval-card cr155-approval-v23" aria-label="节点工具审批" data-approval-id="${row.id}" data-tool-type="${row.type}" data-approval-state="${row.state}">
      <header><div><span class="cr155-approval-eyebrow">单次工具调用 · 合成设计</span><h2>${row.target.title} <code>${esc(row.target.name)}</code></h2></div><span class="badge">${labels[row.state]}</span></header>
      <p class="cr155-approval-identity">预约服务 / 预约主流程交付 ／ 实现任务 ／ 第 ${identity.nodeAttempt} 次尝试</p>
      <dl class="cr155-approval-authority"><dt>项目</dt><dd><code>${identity.projectId}</code></dd><dt>运行</dt><dd><code>${identity.runId}</code></dd><dt>节点运行</dt><dd><code>${identity.nodeRunId}</code></dd><dt>执行尝试</dt><dd><code>${identity.executionAttemptId}</code></dd><dt>本次调用</dt><dd><code>${row.toolCallId}</code></dd><dt>参数 SHA-256</dt><dd><code data-args-hash>${row.finalArgsHash}</code></dd><dt>审批有效期</dt><dd><span data-approval-ttl>${ttl(row)}</span></dd></dl>
      <dl class="cr155-approval-target"><dt>${row.target.label}</dt><dd><code>${esc(row.target.target)}</code></dd><dt>安全策略</dt><dd>${esc(row.target.policy)}</dd></dl>
      <p class="cr155-approval-status" role="status">${explanation(row)}</p>
      ${!row.complete ? '<p class="inline-error">宿主屏蔽了凭据／项目外路径，参数不可完整核对。本次禁止批准；修改调用后必须创建新请求。</p>' : ''}
      ${row.state === 'error' && row.complete ? '<p class="inline-error">完整参数尚未读取成功，不能批准。</p>' : `<details class="cr155-approval-params" data-params-complete="${row.complete}"><summary>${paramsLabel}${row.type === 'terminal' ? '（含宿主绑定字段）' : ''}</summary><div class="cr155-approval-param-tools"><span class="muted">${row.complete ? (row.type === 'terminal' ? '工具仅提交已选programAlias与args；以下完整审批参数含宿主绑定的programHash/installationId/cwdHash，无绝对路径，不能由工具改写。' : '本次完整安全参数，可选择和复制；无省略截断。') : '仅复制脱敏显示值，不提供原凭据或绝对路径。'}</span><button data-cr155-approval="copy">${row.complete ? '复制完整参数' : '复制脱敏参数'}</button></div><pre tabindex="0" aria-label="${row.complete ? '完整工具参数' : '脱敏工具参数'}">${esc(JSON.stringify(row.displayArgs,null,2))}</pre></details>`}
      ${row.receipt ? `<details class="cr155-approval-receipt"><summary>本次工具回执 · ${esc(row.receipt.status)}${row.type === 'terminal' ? ` / ${esc(row.receipt.phase)}` : ''}</summary><p class="muted">${row.type === 'terminal' ? `executed=${row.receipt.executed} · exitCode=${row.receipt.exitCode ?? 'null'} · 输出完整=${row.receipt.outputComplete} · 进程树停止=${row.receipt.treeStopped} · 清理完成=${row.receipt.cleanupComplete}` : `executed=${row.receipt.executed} · isError=${row.receipt.isError} · 本工具合成回执，不套用终端exit/进程树规则`}</p><pre tabindex="0" aria-label="完整工具回执">${esc(JSON.stringify(row.receipt,null,2))}</pre></details>` : ''}
      <p class="cr155-approval-feedback" role="status">${esc(row.feedback)}</p>
      <footer>${row.state === 'error' && row.complete ? '<button data-cr155-approval="retry">重试读取</button>' : ''}${viewRun ? '<button data-cr155-approval="session">查看节点会话</button>' : ''}<span class="spacer"></span><button data-cr155-approval="deny" ${actionable ? '' : 'disabled'}>拒绝</button><button class="primary" data-cr155-approval="allow" ${actionable ? '' : 'disabled'}>${row.state === 'submitting' ? '提交中…' : '允许一次'}</button></footer>
    </section>`;
  }
  function stack() {
    if (initial === 'loading') return '<div class="cr155-approval-stack"><p class="cr155-approval-query" role="status">正在读取当前项目／运行的审批请求…</p></div>';
    if (initial === 'empty') return '<div class="cr155-approval-stack"><p class="cr155-approval-query" role="status">当前运行没有有效的工具审批请求。历史记录仍只读，其它节点继续运行。</p></div>';
    return `<div class="cr155-approval-stack" aria-label="本次运行工具请求">${rows.map(card).join('')}</div>`;
  }
  function mount() {
    const host = document.querySelector('.session-body') || document.querySelector('.canvas-shell');
    if (!host || host.querySelector('.cr155-approval-stack')) return;
    host.insertAdjacentHTML('afterbegin',stack());
    const badge = document.querySelector('.session-head .badge');
    if (badge) badge.textContent = '历史消息只读';
    const session = document.querySelector('.session-head small');
    if (session) session.textContent = session.textContent.replace(/第 \d+ 次尝试/,`第 ${initial === 'stale' ? '1' : '2'} 次尝试`);
  }
  function rerender(row) {
    const prior = document.querySelector(`[data-approval-id="${row.id}"]`);
    if (prior) prior.outerHTML = card(row); else mount();
  }
  document.addEventListener('click',async event => {
    const button = event.target.closest('[data-cr155-approval]');
    if (!button) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const row = rows.find(item => item.id === button.closest('[data-approval-id]')?.dataset.approvalId);
    if (!row || button.disabled) return;
    const action = button.dataset.cr155Approval;
    if (action === 'session') { document.querySelector('[data-node="work"]')?.click(); document.querySelector('[data-action="session"]')?.click(); return; }
    if (action === 'copy') {
      const text = JSON.stringify(row.displayArgs,null,2);
      const feedback = value => { const element = document.querySelector(`[data-approval-id="${row.id}"] .cr155-approval-feedback`); if (element) element.textContent = value; };
      button.disabled = true;
      feedback('正在复制本次安全参数…');
      try { await navigator.clipboard.writeText(text); row.feedback = row.complete ? '已复制本次完整参数。' : '已复制脱敏显示值，未复制凭据或绝对路径。'; }
      catch { const pre = button.closest('.cr155-approval-params').querySelector('pre'); const range = document.createRange(); range.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(range); row.feedback = '浏览器未开放剪贴板；已选择参数，可按 Ctrl+C 复制。'; }
      feedback(row.feedback);
      button.disabled = false;
      return;
    }
    if (action === 'retry' && row.state === 'error' && row.complete) {
      row.state = row.expiresAt > Date.now() ? (readOnly ? 'readonly' : ['agent','full'].includes(permission) ? 'policy_allowed' : 'pending') : 'expired';
      row.feedback = '仅重新读取同一身份／hash的合成请求，未执行工具。'; rerender(row); return;
    }
    if (!['allow','deny'].includes(action) || row.state !== 'pending' || !row.complete || readOnly || row.expiresAt <= Date.now()) return;
    row.state = 'submitting'; rerender(row);
    setTimeout(() => { row.state = action === 'allow' ? 'allowed' : 'denied'; rerender(row); },600);
  },true);
  const observer = new MutationObserver(mount);
  observer.observe(document.querySelector('#app'),{childList:true,subtree:true});
  // 复用现有运行/节点会话，不创建第二页面、真实业务执行或审批 authority。
  document.querySelector('[data-action="run"]')?.click();
  document.querySelector('[data-node="work"]')?.click();
  if (!viewRun) document.querySelector('[data-action="session"]')?.click();
  else {
    document.querySelector('[data-action="close-popover"]')?.click();
    const attempt = document.querySelector('.task-description');
    if (attempt) attempt.innerHTML = attempt.innerHTML.replace(/第 \d+ 次尝试/,`第 ${initial === 'stale' ? '1' : '2'} 次尝试`);
  }
  mount();
  const timer = setInterval(() => rows.forEach(row => {
    const element = document.querySelector(`[data-approval-id="${row.id}"] [data-approval-ttl]`);
    if (element) element.textContent = ttl(row);
    if (row.state === 'pending' && row.expiresAt <= Date.now()) { row.state = 'expired'; rerender(row); }
  }),1000);
  window.addEventListener('pagehide',() => { clearInterval(timer); observer.disconnect(); },{once:true});
})();
