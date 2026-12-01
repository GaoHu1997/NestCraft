/* UI-CR124-v1：仅合成数据与内存交互，不接真实接口，不读取用户会话。 */
(() => {
  const $ = s => document.querySelector(s), esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const failure = '<div class="message user-message"><div class="user-bubble">读取演示技能并说明结果</div></div><div class="message reply">我先读取技能说明。</div><details class="process" open><summary><span class="glyph">⌘</span>读取技能 <span class="muted">已完成</span></summary><div class="call-details"><pre>workbench.read_skill\n{"name":"demo"}\n已读取演示技能。</pre></div></details><div class="message reply">已取得技能说明，正在整理结果。</div><div class="chat-error" role="alert">模型服务拒绝了本次请求，请检查模型配置后重试。</div>';
  let rows=[],current,serial=0,unavailable=false;
  function stash(){if(current){current.draft=$('.chat-ta').value;current.runtime=$('.runtime-select').value;}}
  function render(){
    $('.history-list').innerHTML=rows.map(r=>`<button class="history-row ${r===current?'active':''}" data-id="${r.id}">${esc(r.title)}</button>`).join('');
    $('#title').textContent=current.title;$('.messages').innerHTML=unavailable?'<div class="empty">暂时无法加载会话，请重试。</div>':current.html||'<div class="empty">开始新的对话</div>';
    $('.chat-ta').value=current.draft;$('.runtime-select').value=current.runtime;$('.reference').hidden=!current.ref;
    $('#evidence').textContent=`${rows.length} 个会话 · 当前 ${current.id}`;
  }
  function fresh(){stash();const draft=rows.find(r=>!r.sent);if(draft===current)return;current=draft||{id:`demo-${++serial}`,title:'新会话',sent:false,draft:'',runtime:'platform',ref:false,html:''};if(!draft)rows.unshift(current);unavailable=false;render();}
  function scene(name){serial=1;unavailable=name==='unavailable';current={id:'demo-1',title:name==='draft'?'新会话':'读取演示技能',sent:name!=='draft',draft:name==='draft'?'保留这段未发送草稿':'',runtime:'codex',ref:name==='draft',html:name==='draft'?'':failure};rows=[current];if(name==='long'){current.html+=Array.from({length:45},(_,i)=>`<p>历史消息 ${i+1}：失败后仍保留已经完成的工具记录。</p>`).join('');current.html+=`<details class="process" open><summary>长工具输出</summary><div class="call-details"><pre>${Array.from({length:50},(_,i)=>`结果 ${i+1}：已保存。`).join('\n')}</pre></div></details>`;rows.push(...Array.from({length:35},(_,i)=>({id:`old-${i}`,title:`已保存的会话 ${i+1}`,sent:true,draft:'',runtime:'codex',ref:false,html:failure})));}render();}
  document.querySelectorAll('[data-new]').forEach(b=>b.onclick=fresh);document.querySelectorAll('[data-scene]').forEach(b=>b.onclick=()=>scene(b.dataset.scene));
  $('.history-list').onclick=e=>{const id=e.target.closest('[data-id]')?.dataset.id;if(id){stash();current=rows.find(r=>r.id===id);unavailable=false;render();}};
  $('.send').onclick=()=>{stash();if(!current.draft.trim())return;current.sent=true;current.title=current.draft.slice(0,24);current.html=`<div class="message user-message"><div class="user-bubble">${esc(current.draft)}</div></div><p>已收到消息。</p>`;current.draft='';render();};
  $('#reference').onclick=()=>{current.ref=true;$('.reference').hidden=false;};$('#theme').onclick=()=>document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';$('#reopen').onclick=()=>{stash();unavailable=false;render();};scene('draft');
})();
