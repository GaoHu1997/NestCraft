/* CR-122：合成设计数据，不调用业务接口、CLI、模型或网络，不读取用户快照。 */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const paths = {
    plus:'M12 5v14M5 12h14',close:'m6 6 12 12M6 18 18 6',down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',back:'m12 5-7 7 7 7M5 12h14',up:'m6 12 6-6 6 6M12 6v13',
    sidebar:'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM15 3v18',
    browser:'M3 5h18v14H3ZM3 9h18M6 7h.1M9 7h.1',copy:'M9 9h12v12H9ZM5 15H3V3h12v2',edit:'m4 15 11-11 5 5L9 20H4ZM13 6l5 5',
    agents:'M9 3h6v6H9ZM2 16h6v6H2ZM16 16h6v6h-6ZM12 9v4M5 16v-3h14v3',history:'M3 11a9 9 0 1 1 3 8M3 4v7h7M12 7v6l4 2',
    shield:'m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6ZM8 12l3 3 5-6',branch:'M6 5v14M6 12c8 0 12-2 12-7M4 3h4v4H4ZM4 17h4v4H4ZM16 3h4v4h-4Z',
    gauge:'M3 18a10 10 0 1 1 18 0M12 12l5-5',tokens:'M5 6c0-4 14-4 14 0s-14 4-14 0ZM5 6v12c0 4 14 4 14 0V6M5 12c0 4 14 4 14 0',
    context:'M12 3a9 9 0 1 0 9 9M12 3v9h9',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
    think:'M4 4h16v12H9l-5 4ZM8 9h.1M12 9h.1M16 9h.1',tool:'M15 3a6 6 0 0 0-7 8l-5 5 5 5 5-5a6 6 0 0 0 8-7l-4 4-4-4Z',check:'m4 12 5 5L20 6'
  };
  const icon = (name, cls='') => `<svg viewBox="0 0 24 24" class="${cls}" aria-hidden="true"><path d="${paths[name] || paths.tool}"/></svg>`;
  const esc = text => String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML=icon(el.dataset.icon); });
  const state={layout:'workbench',child:null,scenario:'normal',tools:false};
  const baseAgents=[
    {id:'demo-codex',cli:'codex',title:'核验随机数范围',status:'已完成',tone:'good',tokens:'14.3K',duration:'24s',output:'RANDOM_NUMBER=7'},
    {id:'demo-claude',cli:'claude',title:'检查输出格式',status:'失败',tone:'bad',tokens:'未上报',duration:'8s',output:'输出格式检查未通过，子任务已结束。'},
    {id:'demo-grok',cli:'grok',title:'汇总随机数结果',status:'运行中',tone:'running',tokens:'未上报',duration:'12s',output:'正在核对每个子任务的返回值。'}
  ];
  let agents=baseAgents;
  const userText='检查随机数任务的范围、输出格式和汇总结果。';
  const glyph = name => `<span class="glyph">${icon(name)}</span>`;
  const code = text => `<div class="code-box"><div class="code-head"><span>text</span><button data-action="copy-code" title="复制代码" aria-label="复制代码">${icon('copy')}</button></div><pre>${esc(text)}</pre></div>`;
  function user(text, editable=true){return `<div class="message user-message"><div class="user-block"><div class="user-bubble">${esc(text)}</div><div class="user-actions"><button class="icon-btn" data-action="copy-user" title="复制消息" aria-label="复制消息">${icon('copy')}</button>${editable?`<button class="icon-btn" data-action="edit" title="编辑消息" aria-label="编辑消息">${icon('edit')}</button>`:''}</div></div></div>`;}
  function call(agent){return `<details class="agent-card" data-call="${esc(agent.id)}"${agent.turnId?` data-turn="${esc(agent.turnId)}" data-tool-id="${esc(agent.toolId)}" data-generation="${agent.generation}"`:''}><summary>${glyph('agents')}<span>子智能体调用</span><span class="task-name">${esc(agent.title)}</span><span class="state ${agent.tone}">${agent.status}</span>${icon('right','chevron')}</summary><div class="call-details"><span class="muted">${agent.cli} · ${agent.duration} · ${agent.tokens} tokens</span>${agent.duration==='未启动'?'':`<button class="view" data-agent="${esc(agent.id)}">查看对话</button>`}<p${agent.tone==='bad'?' class="error-detail"':''}>${esc(agent.output)}</p><details class="raw"><summary>原始调用与结果 ${icon('right','chevron')}</summary><pre>${esc(JSON.stringify({tool:agent.nativeTool||'subagent',taskName:agent.title,cli:agent.cli,...(agent.duration==='未启动'?{}:{agentId:agent.id}),...(agent.turnId?{turnId:agent.turnId,toolId:agent.toolId,generation:agent.generation,sequence:agent.sequence,source:agent.source}:{}),result:agent.output},null,2))}</pre></details></div></details>`;}
  function messageContent(agent){
    const task=agent ? agent.title : userText;
    const long=state.scenario==='long';
    const process=agent ? agent.duration==='未启动' ? '<p class="error-detail">派发检查未通过，CLI 尚未启动。</p>' : `<details><summary>${glyph('think')}思考 ${icon('right','chevron')}</summary><div class="call-details">先检查输入约束，再核对实际输出；保留原始结果。</div></details><details><summary>${glyph('tool')}执行命令 <span class="muted">核验输出范围</span>${icon('right','chevron')}</summary><div class="call-details"><p class="error-detail">第一次命令退出码 1；已调整参数后重试成功。</p>${code(long?Array.from({length:45},(_,i)=>`合成验证记录 ${i+1}：已核对范围与输出格式。`).join('\n'):'校验：1 ≤ 7 ≤ 10\n结果：通过')}</div></details>` : agents.map(call).join('');
    const answer=agent ? agent.tone==='bad' ? `<div class="error-card"><b>${agent.duration==='未启动'?'未能启动子智能体':'子智能体执行失败'}</b><p>${esc(agent.output)}</p></div>` : `${code(agent.output)}<p>${agent.status==='已完成'?'已按任务要求保留输出格式。':'仅展示当前已上报内容。'}</p>` : `<p>范围核验已完成，格式检查失败，汇总任务仍在运行。</p><table><thead><tr><th>任务</th><th>状态</th></tr></thead><tbody>${agents.slice(0,3).map(a=>`<tr><td>${a.title}</td><td>${a.status}</td></tr>`).join('')}</tbody></table>`;
    const progress=agent?.duration==='未启动'?'派发检查':agent?.status==='运行中'?'工作中 12s':agent?`已工作 ${agent.duration}`:'工作中 36s';
    return user(task,!agent)+`<div class="message"><details class="process" ${agent?'open':''}><summary>${glyph('think')}<span>${progress}</span>${icon('right','chevron')}</summary><div class="process-body">${process}</div></details><article class="reply">${answer}</article>${long?`<details class="process"><summary>${glyph('tool')}长输出 ${icon('right','chevron')}</summary>${code(Array.from({length:65},(_,i)=>`合成记录 ${i+1}：保留滚动与文本选区。`).join('\n'))}</details>`:''}</div>`;
  }
  // UI-BUG052-v1: fixed synthetic events; no CLI, backend, storage, or user data.
  const bug052={step:0,cli:'codex',order:'grok-codex',outcome:'final',reopened:0};
  const bugScenarios=['bug052-receipts','bug052-claude','bug052-grok','bug052-codex','bug052-tool-id'];
  const isBug=()=>bugScenarios.includes(state.scenario);
  const stages={
    'bug052-receipts':['模型 final 已到达，子卡在原调用处','结束补写回执，更新原卡而不移尾','重复回执已去重'],
    'bug052-claude':['Task / parent_tool_use_id 实时绑定','done 持久快照保留原调用锚点','切换重开后原位恢复'],
    'bug052-grok':['正文 → 工具调用 → 工具结果','工具后正文独立为最终块','终态快照确认原块，不跨边界合并'],
    'bug052-codex':['第 1 代已完成，输出 A','send_input 开始第 2 代，清除当前旧输出','第 1 代迟到完成已忽略','第 2 代完成，输出 B','下一主轮 wait 恢复第 2 代'],
    'bug052-tool-id':['两轮同 toolId，各配本轮结果','重复及逆序回执仍按轮隔离','快照回放保持本轮身份']
  };
  function fixtureAgent(id,cli,turnId,toolId,sequence,extra={}){
    return {id,cli,turnId,toolId,sequence,generation:1,source:'合成事件',title:`核对 ${cli} 子任务`,status:'已完成',tone:'good',tokens:'未上报',duration:'未上报',output:`${cli} 原始回报`,...extra};
  }
  function bugModel(){
    const s=bug052.step;
    if(state.scenario==='bug052-receipts'){
      const list=bug052.order.split('-').map((cli,i)=>fixtureAgent(`receipt-${cli}`,cli,'turn-1',`dispatch-${cli}`,i+2,{source:s?'原调用回执归档（合成）':'实时调用（合成）'}));
      if(bug052.outcome==='unknown')Object.assign(list[1],{status:'未知',tone:'muted',output:'未收到终态；不能推断成功。'});
      if(bug052.outcome==='failed')Object.assign(list[1],{status:'失败',tone:'bad',output:'子任务失败；保留原始失败事实。'});
      if(bug052.outcome==='stopped')Object.assign(list[1],{status:'已停止',tone:'muted',output:'已停止；仅保留此前上报内容。'});
      return {agents:list,turns:[{id:'turn-1',prompt:`${bug052.cli}：按指定顺序派发并核对结果。`,blocks:[{kind:'text',text:'先核对两个子任务的原始输出。'},...list.map(a=>({kind:'agent',id:a.id}))],final:bug052.outcome==='final'?`${bug052.cli} 模型最终正文：两个子任务已返回，结论仅依据已收到的回报。`:null,host:bug052.outcome==='final'?null:`子智能体执行回报（平台记录）：${list.map(a=>`${a.cli}：${a.status}`).join('；')}。仅列执行事实，不代表模型最终答复或产物验收。`,terminal:({unknown:'未知：子任务未收齐，未生成模型最终正文。',failed:'失败：父模型收尾失败，未生成最终正文。',stopped:'已停止：未生成模型最终正文。',host:'仅宿主回报：模型最终正文未提供。'})[bug052.outcome]}],note:s?'回执归档不产生新的派发；原调用序号 2 / 3 保持。':'final 后可继续补写回执；不得以数组尾项决定 final。'};
    }
    if(state.scenario==='bug052-claude'){
      const a=fixtureAgent('claude-native','claude','turn-1','Task-P',2,{nativeTool:'Task',source:'Claude native / parent_tool_use_id=Task-P',title:'核验原生子任务',output:'Task-P 子输出，绑定原调用。'});
      return {agents:[a],turns:[{id:'turn-1',prompt:'核验 Claude 原生子任务快照顺序。',blocks:[{kind:'text',text:'先检查原生任务。'},{kind:'agent',id:a.id},{kind:'text',text:'Task 结果已返回，再形成主答复。'}],final:'Claude 模型最终正文：原生子任务结果已核对。'}],note:'Task-P 锚点及原序号持久保留；快照重开为合成回放，不读取真实会话。'};
    }
    if(state.scenario==='bug052-grok'){
      const a=fixtureAgent('grok-boundary','grok','turn-1','dispatch-grok',2,{title:'核验正文与工具边界',status:s?'已完成':'运行中',tone:s?'good':'running',output:s?'工具后最终正文已单独记录。':'只有工具前正文，尚无最终结果。'});
      return {agents:[a],turns:[{id:'turn-1',prompt:'打开子对话核对正文 → 工具 → 正文。',blocks:[{kind:'agent',id:a.id}],final:s?'主模型最终正文：Grok 子任务回报已核对。':null}],note:'点击「查看对话」查看 before-text / tool-1 / after-text 三个独立块。'};
    }
    if(state.scenario==='bug052-codex'){
      const running=s===1||s===2;
      const a=fixtureAgent('codex-thread','codex',s===4?'turn-2':'turn-1','native-thread-1',2,{generation:s?2:1,nativeTool:s?'send_input / wait':'spawn / wait',title:'续接同一原生线程',status:running?'运行中':'已完成',tone:running?'running':'good',output:running?'第 2 代运行中；当前输出尚未上报。':s?'第 2 代输出 B':'第 1 代输出 A'});
      return {agents:[a],turns:[{id:a.turnId,prompt:s===4?'下一主轮等待同一线程。':'续接 Codex 原生子线程。',blocks:[{kind:'agent',id:a.id},{kind:'text',text:s===2?'旧代迟到事件（第 1 代 completed / 输出 A）未写入第 2 代。':s?'第 1 代输出 A 已归档为历史，不是当前代输出。':'spawn → wait completed'}],final:running?null:s?'Codex 模型最终正文：第 2 代输出 B 已收到。':'Codex 模型最终正文：第 1 代输出 A 已收到。'}],note:'线程身份稳定；每次执行使用新 generation。未知运行结果不呈现旧成功。'};
    }
    const list=[1,2].map(n=>fixtureAgent(`reuse-turn-${n}`,'codex',`turn-${n}`,'same-tool-id',2,{title:`第 ${n} 轮独立任务`,output:`第 ${n} 轮结果 ${n===1?'A':'B'}`}));
    return {agents:list,turns:list.map((a,i)=>({id:a.turnId,prompt:`第 ${i+1} 轮：复用同一 toolId。`,blocks:[{kind:'agent',id:a.id}],final:`第 ${i+1} 轮模型最终正文：只引用结果 ${i===0?'A':'B'}。`})),note:'工具配对键 = turnId + toolId + generation；重复及逆序回执不能覆盖另一轮。'};
  }
  const bugText=b=>`<p data-block="${esc(b.id||'process-text')}">${esc(b.text)}</p>`;
  function bugTurn(t){
    return `<section data-bug-turn="${t.id}">${user(t.prompt,false)}<div class="message"><details class="process" data-process="${t.id}"><summary>${glyph('think')}<span>${t.final?'已工作':'工作过程'} · 耗时未上报</span>${icon('right','chevron')}</summary><div class="process-body">${t.blocks.map(b=>b.kind==='agent'?call(agents.find(a=>a.id===b.id)):b.kind==='tool'?`<details data-block="${b.id}"><summary>${glyph('tool')}${esc(b.text)}${icon('right','chevron')}</summary><div class="call-details">${code(b.output)}</div></details>`:bugText(b)).join('')}</div></details>${t.final?`<article class="reply" data-final="${t.id}" data-source="model"><p>${esc(t.final)}</p></article>`:''}${t.host?`<article class="reply" data-source="host-summary"><p>${esc(t.host)}</p></article>`:''}${t.terminal?`<p class="${bug052.outcome==='failed'?'error-detail':'muted'}" role="status" data-terminal="${bug052.outcome}">${esc(t.terminal)}</p>`:''}</div></section>`;
  }
  function bugChild(agent){
    if(state.scenario!=='bug052-grok')return user(agent.title,false)+`<div class="message"><p class="muted">${esc(agent.source)} · ${esc(agent.turnId)} · 第 ${agent.generation} 代</p><article class="reply"><p>${esc(agent.output)}</p></article></div>`;
    return bugTurn({id:'grok-child-turn',prompt:'核验正文工具正文边界。',blocks:[{kind:'text',id:'before-text',text:'工具前正文：先读取合成记录。'},{kind:'tool',id:'tool-1',text:'读取记录 · 已返回',output:'tool_call=read-fixture\ntool_result=合成记录 7\nexit=0'}],final:bug052.step?'工具后最终正文：记录为 7，边界与顺序已保留。':null});
  }
  function renderBug(model=bugModel()){
    const opened=[...$('#parent-messages').querySelectorAll('details[open]')].map(el=>el.dataset.call||el.dataset.process).filter(Boolean);
    const scroll=$('#parent-messages').scrollTop;
    agents=model.agents;
    $('#agent-count').textContent=`${agents.length} 子智能体`;
    $('.agent-list').innerHTML=agents.map(a=>`<button class="agent-row" data-agent="${a.id}"><span class="cli-badge">${a.cli==='codex'?'C':a.cli==='claude'?'✳':'G'}</span><span class="agent-main"><b>${esc(a.title)}</b><small>${a.cli} · 第 ${a.generation} 代 · ${a.status}</small></span>${icon('right')}</button>`).join('');
    $('#parent-messages').innerHTML=model.turns.map(bugTurn).join('');
    $('#parent-messages').querySelectorAll('details').forEach(el=>{if(opened.includes(el.dataset.call||el.dataset.process))el.open=true;});
    $('#parent-messages').scrollTop=scroll;
    const labels=stages[state.scenario];
    $('#bug052-step').textContent=`${bug052.step+1}/${labels.length} · ${state.scenario==='bug052-receipts'&&bug052.outcome!=='final'&&bug052.step===0?'本轮无模型最终正文，保留真实终态':labels[bug052.step]}${bug052.reopened?' · 已模拟重开':''} · ${model.note}`;
    document.querySelector('[data-action="bug052-next"]').disabled=bug052.step>=labels.length-1;
    if(state.child){const a=agents.find(a=>a.id===state.child);if(a){$('#child-messages').innerHTML=bugChild(a);$('#child-status').textContent=a.status;$('#child-status').className=`state ${a.tone}`;$('#child-meta').textContent=`${a.cli} · 第 ${a.generation} 代 · ${a.turnId} · 合成设计`;}}
  }
  function resetBug(){bug052.step=0;bug052.reopened=0;}
  function nextBug(){if(isBug()){bug052.step=Math.min(bug052.step+1,stages[state.scenario].length-1);renderBug();}}
  function reopenBug(){if(isBug()){const snapshot=JSON.parse(JSON.stringify(bugModel()));bug052.reopened++;renderBug(snapshot);}}
  window.BUG052Design=Object.freeze({
    version:'UI-BUG052-v1',scenarios:[...bugScenarios],
    select(name){if(!bugScenarios.includes(name))throw new Error('Unknown BUG-052 scenario');state.scenario=name;$('#scenario').value=name;resetBug();render();},
    configure(options={}){for(const [k,allowed] of Object.entries({cli:['codex','claude','grok'],order:['grok-codex','codex-grok'],outcome:['final','unknown','failed','stopped','host']})){if(options[k]!==undefined){if(!allowed.includes(options[k]))throw new Error(`Invalid ${k}`);bug052[k]=options[k];$(`#bug052-${k}`).value=options[k];}}resetBug();if(isBug())renderBug();},
    next:nextBug,reopen:reopenBug,inspect(){return JSON.parse(JSON.stringify({version:'UI-BUG052-v1',scenario:state.scenario,...bug052,...(isBug()?bugModel():{})}));}
  });
  function closePopups(){document.querySelectorAll('#agent-menu,#config-popup,#stat-popup').forEach(el=>el.hidden=true);$('#agent-trigger').setAttribute('aria-expanded','false');}
  function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,1600);}
  async function copy(text){try{await navigator.clipboard.writeText(text);toast('已复制');}catch{toast('当前预览环境无法访问剪贴板');}}
  function render(){
    $('#bug052-controls').hidden=!isBug();
    ['cli','order','outcome'].forEach(key=>$(`#bug052-${key}`).disabled=state.scenario!=='bug052-receipts');
    if(isBug()){closePopups();back();renderBug();$('.turn-ticks').hidden=false;$('.stats').hidden=true;$('#draft').disabled=false;$('.send').disabled=false;return;}
    closePopups();state.child=null;agents=state.scenario==='long'?[...baseAgents,...Array.from({length:13},(_,i)=>({...baseAgents[0],id:`demo-extra-${i}`,title:`检查第 ${i+4} 组长任务名称与输出内容`,...(i===0?{status:'已停止',tone:'muted',output:'已停止；仅保留此前输出。'}:i===1?{status:'待确认',tone:'running',tokens:'未上报',output:'未收到最终结果，状态待确认。'}:{})}))]:baseAgents;
    $('#agent-count').textContent=`${agents.length} 子智能体`;
    $('.agent-list').innerHTML=agents.map(a=>`<button class="agent-row" data-agent="${a.id}" title="${a.title}"><span class="cli-badge">${a.cli==='codex'?'C':a.cli==='claude'?'✳':'G'}</span><span class="agent-main"><b>${a.title}</b><small>${a.cli} · <span class="${a.tone}">${a.status}</span></small></span><span class="agent-usage">${a.tokens}<br><span class="muted">${a.duration}</span></span>${icon('right')}</button>`).join('');
    $('#parent-messages').innerHTML=state.scenario==='empty'?'<div class="empty">开始新的对话</div>':state.scenario==='loading'?'<div class="empty" role="status">正在加载会话…</div>':state.scenario==='config'?`<div class="error-card"><b>Claude 模型配置不可用</b><p>Anthropic 端点已启用。</p><p>当前密钥显式限定为 Chat／Responses，只适用于 OpenAI；没有覆盖当前模型的通用或 Anthropic 密钥。</p><p>请在设置 → 模型管理 → 供应商 → 密钥中检查协议限制与模型范围；未指定协议即为通用。</p></div>${call({id:'demo-rejected',cli:'claude',title:'生成1–10随机数',status:'启动失败',tone:'bad',tokens:'未上报',duration:'未启动',output:'端点已启用，但未找到匹配的 Anthropic 密钥；未启动子进程。'})}`:messageContent(null);
    $('.agent-anchor').hidden=['empty','loading','config'].includes(state.scenario);$('.turn-ticks').hidden=['empty','loading','config'].includes(state.scenario);$('.stats').hidden=['empty','loading'].includes(state.scenario);
    $('#draft').disabled=state.scenario==='loading';$('.send').disabled=state.scenario==='loading';
    back();if(state.scenario==='missing')openAgent('missing');
  }
  function back(){
    state.child=null;$('#parent-messages').hidden=false;$('#child-messages').hidden=true;$('.child-crumb').hidden=true;$('#child-meta').hidden=true;$('#child-status').hidden=true;$('#readonly').hidden=true;$('#composer-wrap').hidden=false;$('.head-left').hidden=false;$('.tool-toggle').hidden=false;$('.sidebar-new').hidden=false;
    $('.agent-anchor').hidden=['empty','loading','config'].includes(state.scenario);
  }
  function openAgent(id){
    closePopups();state.child=id;const agent=agents.find(a=>a.id===id);$('#parent-messages').hidden=true;$('#child-messages').hidden=false;$('.agent-anchor').hidden=true;$('.head-left').hidden=true;$('.tool-toggle').hidden=true;$('.sidebar-new').hidden=true;$('.child-crumb').hidden=false;$('#readonly').hidden=false;$('#composer-wrap').hidden=true;$('#child-title').textContent=agent?.title||'记录不可用';$('#child-title').title=agent?.title||'记录不可用';$('#child-meta').hidden=!agent;$('#child-status').hidden=!agent;
    if(agent){$('#child-meta').textContent=`${agent.cli} · 路由组 auto · ${agent.duration} · ${agent.tokens} tokens`;$('#child-status').textContent=agent.status;$('#child-status').className=`state ${agent.tone}`;$('#child-messages').innerHTML=isBug()?bugChild(agent):messageContent(agent);}else $('#child-messages').innerHTML='<div class="empty"><b>该子智能体记录已不可用</b><span>本次运行记录已清理。</span><button data-action="back">返回主会话</button></div>';
    $('.child-crumb button').focus({preventScroll:true});
  }
  let popupAnchor=null;
  function place(popup,anchor){
    popupAnchor={popup,anchor};const r=anchor.getBoundingClientRect(),b=popup.getBoundingClientRect();popup.style.left=Math.max(8,Math.min(r.right-b.width,innerWidth-b.width-8))+'px';popup.style.top=Math.max(8,r.top-6-b.height)+'px';
  }
  const stats={context:['上下文',[['已用 tokens','~23K tok'],['窗口上限','128K tok'],['剩余','105K tok'],['系统提示词','未上报'],['工具定义','未上报'],['对话消息','未上报']]],session:['会话统计',[['会话轮次','2 轮'],['执行步数','6 步'],['模型用时','36s'],['工具调用用时','2s（估算）'],['本轮首 token','1.2s'],['输出速度','58 tok/s']]],tokens:['Token 用量',[['缓存命中','42%'],['未缓存输入','14K tok'],['缓存读取','10.1K tok'],['输出','4.5K tok']]]};
  document.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(b?.dataset.agent){openAgent(b.dataset.agent);return;}
    if(b?.dataset.stat){const [title,rows]=stats[b.dataset.stat];const was=$('#stat-popup').dataset.kind===b.dataset.stat&&!$('#stat-popup').hidden;closePopups();if(!was){const p=$('#stat-popup');p.dataset.kind=b.dataset.stat;p.setAttribute('aria-label',title+'详情');p.innerHTML=`<header><b>${title}</b></header><div class="stat-rows">${rows.map(([k,v])=>`<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>`;p.hidden=false;place(p,b);}return;}
    const action=b?.dataset.action;
    if(action==='bug052-next'){nextBug();return;}
    if(action==='bug052-reopen'){reopenBug();return;}
    if(action==='bug052-reset'){resetBug();renderBug();return;}
    if(action==='agents'){const was=$('#agent-menu').hidden;closePopups();$('#agent-menu').hidden=!was;$('#agent-trigger').setAttribute('aria-expanded',String(was));return;}
    if(action==='layout'){closePopups();state.layout=state.layout==='workbench'?'sidebar':'workbench';$('.workspace').dataset.layout=state.layout;$('.history').hidden=state.layout==='sidebar';$('.project-content').hidden=state.layout!=='sidebar';b.textContent=state.layout==='sidebar'?'切换工作台':'切换侧栏';$('.aux').hidden=true;state.tools=false;return;}
    if(action==='theme'){const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';b.textContent=dark?'浅色':'深色';return;}
    if(action==='back'){back();$('#draft').focus({preventScroll:true});return;}
    if(action==='tools'){state.tools=!state.tools;$('.aux').hidden=!state.tools;$('.tool-toggle').setAttribute('aria-expanded',String(state.tools));$('.tool-toggle').title=state.tools?'关闭侧边栏':'打开侧边栏';$('.tool-toggle').setAttribute('aria-label',$('.tool-toggle').title);return;}
    if(action==='new'){$('#scenario').value='empty';state.scenario='empty';render();return;}
    if(action==='copy-user'){copy(b.closest('.user-block').querySelector('.user-bubble').textContent);return;}
    if(action==='copy-code'){copy(b.closest('.code-box').querySelector('pre').textContent);return;}
    if(action==='edit'){$('#draft').value=b.closest('.user-block').querySelector('.user-bubble').textContent;$('#draft').focus();return;}
    if(action==='send'){toast('合成设计：不发送模型请求');return;}
    if(action==='model'||action==='runtime'||action==='permission'||action==='add'||action==='history'){
      const was=$('#config-popup').dataset.kind===action&&!$('#config-popup').hidden;closePopups();if(was)return;const p=$('#config-popup');p.dataset.kind=action;p.hidden=false;
      if(action==='model')p.innerHTML='<header><b>选择模型</b><span class="muted">路由组 · auto</span></header><input class="model-search" aria-label="搜索模型" placeholder="搜索模型"><div class="model-columns"><div><button class="selected">路由组 · 1</button><button>演示供应商 · 1</button></div><div><button class="selected" data-select-model="路由组 · auto">auto</button><button data-select-model="演示供应商 · 很长的模型名称用于检查侧栏布局">很长的模型名称用于检查侧栏布局</button></div></div><div class="effort-row">思考 <input type="range" min="0" max="3" value="3" aria-label="思考等级"><span>High</span></div>';
      else p.innerHTML=`<header><b>${({runtime:'选择运行时',permission:'权限模式',add:'添加引用',history:'会话历史'})[action]}</b></header><div class="config-options">${({runtime:['栖造 NestCraft','Claude Code','Codex','Grok'],permission:['默认','代理模式','完全访问'],add:['文件','知识资料','能力'],history:['核验随机数汇总与展示','检查 API 返回格式']})[action].map((x,i)=>`<button data-option="${esc(x)}" class="${i===0?'selected':''}">${x}</button>`).join('')}</div>`;
      place(p,b);return;
    }
    if(b?.dataset.selectModel){$('#model-label').textContent=b.dataset.selectModel;$('.model').title=b.dataset.selectModel+' · High';return;}
    if(b?.dataset.option){toast('已选择演示项：'+b.dataset.option);closePopups();return;}
    if(!event.target.closest('.popover,.agent-anchor'))closePopups();
  });
  document.addEventListener('keydown',event=>{if(event.key!=='Escape'||event.isComposing)return;const popup=[...document.querySelectorAll('.popover')].find(p=>!p.hidden);if(popup){closePopups();$('#agent-trigger').focus({preventScroll:true});}else if(state.child){back();$('#draft').focus({preventScroll:true});}});
  $('#width').addEventListener('input',e=>{const v=e.target.value;$('.workspace').style.setProperty('--sidebar-width',v+'px');$('#width-value').textContent=v+'px';closePopups();});
  $('#scenario').addEventListener('change',e=>{state.scenario=e.target.value;resetBug();render();});
  ['cli','order','outcome'].forEach(key=>$(`#bug052-${key}`).addEventListener('change',event=>{bug052[key]=event.target.value;resetBug();renderBug();}));
  const requestedScenario=new URLSearchParams(location.search).get('scenario');
  if(bugScenarios.includes(requestedScenario)){state.scenario=requestedScenario;$('#scenario').value=requestedScenario;}
  window.addEventListener('resize',()=>{if(popupAnchor&&!popupAnchor.popup.hidden)place(popupAnchor.popup,popupAnchor.anchor);});
  render();
})();
