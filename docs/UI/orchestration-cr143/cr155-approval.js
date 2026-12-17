/* UI-CR155-v2.2 · 合成节点工具审批；只演示，不连接 IPC。 */
(() => {
  'use strict';
  const query = new URLSearchParams(location.search);
  if (!String(query.get('scene') || '').startsWith('cr155-approval')) return;
  const stateNames = {pending:'等待审批',submitting:'提交中',allowed:'已允许一次',consumed:'批准已使用',denied:'已拒绝',expired:'已过期',cancelled:'已取消',stale:'历史尝试',error:'读取失败'};
  const scene = String(query.get('scene') || '');
  const sceneParts = scene.slice('cr155-approval'.length).split('-').filter(Boolean);
  let state = query.get('approval') || sceneParts.find(part=>stateNames[part]) || 'pending';
  if (!stateNames[state]) state = 'pending';
  const content = ['# 预约服务交付说明','','本次调整预约取消后的名额回补。','仅修改当前节点明确列出的资料。','','## 修改内容',...Array.from({length:14},(_,i)=>`${i+1}. 保留用户已修改的正文，补充本次核验依据和边界。`)].join('\n');
  const args = {path:'docs/交付说明.md',content};
  const esc = text => String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const explanations = {
    pending:'此工具调用正在等待你的决定；其它独立节点继续运行。',
    submitting:'正在提交决定。请稍候，避免重复操作。',
    allowed:'已允许这一次调用。执行结果将记录在当前节点会话中。',
    consumed:'本次批准已用于调用；实际执行结果请查看工具结果。',
    denied:'本次工具调用已拒绝，未写入文件。',
    expired:'审批已过期，本次工具调用未执行。',
    cancelled:'运行已停止，本次工具调用已取消。',
    stale:'当前查看第 1 次尝试。此请求不属于当前活动尝试，不能操作。',
    error:'暂时无法读取完整工具参数。请重试；参数可完整核对前不能批准。'
  };
  function card() {
    const actionable = state === 'pending';
    return `<section class="cr155-approval-card" aria-label="节点工具审批" data-approval-state="${state}">
      <header><div><span class="cr155-approval-eyebrow">工具调用需要审批</span><h2>写入文件 <code>fs_write</code></h2></div><span class="badge">${stateNames[state]}</span></header>
      <p class="cr155-approval-identity">预约主流程交付 ／ 实现任务 ／ 第 ${state === 'stale' ? '1' : '2'} 次尝试</p>
      <dl><dt>目标文件</dt><dd><code>docs/交付说明.md</code></dd></dl>
      <p class="cr155-approval-status" role="status">${explanations[state]}</p>
      ${state === 'error' ? '<p class="inline-error">工具参数尚未加载完整。</p>' : `<details class="cr155-approval-params"><summary>完整工具参数与写入内容</summary><p class="muted">以下为本次调用的完整参数，可选择和复制。</p><pre tabindex="0" aria-label="完整工具参数">${esc(JSON.stringify(args,null,2))}</pre></details>`}
      <footer>${state === 'error' ? '<button data-cr155-approval="retry">重试读取</button>' : ''}${sceneParts.includes('run')?'<button data-cr155-approval="session">查看节点会话</button>':''}<span class="spacer"></span><button data-cr155-approval="deny" ${actionable?'':'disabled'}>拒绝</button><button class="primary" data-cr155-approval="allow" ${actionable?'':'disabled'}>${state==='submitting'?'提交中…':'允许一次'}</button></footer>
    </section>`;
  }
  function mount() {
    const host = document.querySelector('.session-body') || document.querySelector('.canvas-shell');
    if (!host || host.querySelector('.cr155-approval-card')) return;
    host.insertAdjacentHTML('afterbegin',card());
    if (document.querySelector('.session-head .badge')) document.querySelector('.session-head .badge').textContent = '历史消息只读';
    const sessionLabel=document.querySelector('.session-head small');
    if(sessionLabel)sessionLabel.textContent=sessionLabel.textContent.replace(/第 \d+ 次尝试/,`第 ${state==='stale'?'1':'2'} 次尝试`);
  }
  function rerender() { const prior=document.querySelector('.cr155-approval-card'); if(prior)prior.outerHTML=card(); else mount(); }
  document.addEventListener('click',event=>{
    const action=event.target.closest('[data-cr155-approval]')?.dataset.cr155Approval;
    if(!action)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(action==='session'){document.querySelector('[data-node="work"]')?.click();document.querySelector('[data-action="session"]')?.click();return;}
    if(action==='retry'){state='pending';rerender();return;}
    if(state!=='pending')return;
    state='submitting';rerender();
    setTimeout(()=>{state=action==='allow'?'allowed':'denied';rerender();},600);
  },true);
  new MutationObserver(mount).observe(document.querySelector('#app'),{childList:true,subtree:true});
  // 复用既有运行/节点会话，不创建新的产品页面或独立导航。
  const runButton = document.querySelector('[data-action="run"]');
  if(runButton)runButton.click();
  const target=document.querySelector('[data-node="work"]');
  if(target)target.click();
  if(query.get('approvalView')!=='run'&&!sceneParts.includes('run')) document.querySelector('[data-action="session"]')?.click();
  else {
    document.querySelector('[data-action="close-popover"]')?.click();
    const attemptLabel=document.querySelector('.task-description');
    if(attemptLabel)attemptLabel.innerHTML=attemptLabel.innerHTML.replace(/第 \d+ 次尝试/,`第 ${state==='stale'?'1':'2'} 次尝试`);
  }
  mount();
})();
