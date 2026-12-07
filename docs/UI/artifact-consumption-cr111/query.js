(() => {
  const fixture = window.CONSFixture;
  const $ = s => document.querySelector(s);
  const esc = value => String(value).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const section = (title, body) => `<section class="cons-row"><h3>${title}</h3>${body}</section>`;
  const full = v => `<details class="cons-full"><summary>展开完整身份与文件字段</summary><pre class="cons-read cons-identities" tabindex="0">${esc(JSON.stringify(v,null,2))}</pre></details>`;
  const busy = () => '<p class="cons-query-busy" role="status">正在只读核对准备、冻结与副本安装…</p>';
  const alert = code => `<p class="notice fail" role="alert">${esc(code)}</p>`;
  const labels = {notInstalled:'尚未安装',installed:'安装核验通过',unknown:'停止或副作用未知',invalid:'安装核验失败'};
  const task = $('#frozen-dialog'), main = $('#frozen-main'), retry = $('#query-retry'), newPlan = $('#new-plan');
  let run=0, currentMode, readFault, confirmedMode;
  const canStartNewPlan = () => task.open && !retry.hidden && confirmedMode==='ended' && !window.CONSDesign.hasPendingInput();
  function updateNewPlan(mode) {
    confirmedMode=mode;
    newPlan.disabled=!canStartNewPlan();
    const reasons={
      ended:'原任务已结束。可为新计划重新选择输入，原冻结记录保持只读。',
      installed:'原任务可能仍在运行，须确认结束后才能更换输入。',
      unknown:'原任务副作用未知，须先核对原任务。',
      statusError:'未能核对原任务，当前不能更换输入。',
    };
    const reason=document.createElement('p'); reason.className='cons-status'; reason.id='query-new-plan-reason';
    reason.textContent=window.CONSDesign.hasPendingInput()?'原准备结果未知；先核对原请求，不能另建计划。':reasons[mode]||'当前没有已结束且可核验的任务，不能更换输入。';
    main.prepend(reason);
  }
  function states(mode) {
    const s = structuredClone(fixture.status);
    if (mode==='notInstalled'||mode==='prepared'){
      s.installation={state:'notInstalled',receiptId:null,installation:null,readOnly:null,errors:[]};
      if(mode==='prepared')s.frozen={planHash:null,inputs:[],errors:[]};
    } else if(['unknown','invalid','readFault'].includes(mode)) {
      s.installation.state=mode==='readFault'?'invalid':mode;
      if(mode!=='readFault')s.installation.readOnly=null;
      s.installation.errors=[mode==='unknown'?'DEPENDENCY_SIDE_EFFECT_UNKNOWN':fixture.readError];
    }
    return s;
  }
  function render(mode) {
    if(mode==='statusError'){main.innerHTML=alert(fixture.statusError);updateNewPlan(mode);return;}
    const s=states(mode), inst=s.installation, manifest=inst.installation;
    main.innerHTML=(mode==='readFault'?alert(fixture.readError):'')+section('准备选择',`<p>精确选择与历史确认已保存；准备不代表冻结或授权。</p><code>${s.prepared.selectionHash}</code>${s.prepared.selections.map(x=>`<div><b>${x.predecessorStoryId} / ${x.artifactKey} → ${x.successorStoryId}</b><p>${x.publicationId} · ${x.expectedPublicationHash} · ${x.expectedRevision} · 历史确认 ${x.historicalAcknowledged?'已确认':'否'}</p></div>`).join('')}${full(s.prepared)}`)+section('计划冻结',`<p>${s.frozen.inputs.length?'原计划与发布绑定保持只读':'尚无当前计划发布冻结事实'}</p><code>${s.frozen.planHash||'尚无计划 hash'}</code>${full(s.frozen)}`)+section('副本安装',`<strong>${labels[inst.state]}</strong><p>${inst.state==='notInstalled'?'没有安装 receipt，候选和冻结输入不构成安装事实。':inst.state==='installed'?'宿主核验当前 receipt、attempt、fence、计划、完整清单及副本；每次读取仍重新核验。':'原持久清单仅供核对；当前核验未通过，禁止读取，不自动更换或重装。'}</p><dl><dt>receipt</dt><dd>${inst.receiptId||'无'}</dd><dt>attempt / fence</dt><dd>${manifest?manifest.binding.attemptId+' / '+manifest.binding.taskFence:'无当前安装绑定'}</dd><dt>plan / manifest</dt><dd>${manifest?.binding.planHash||''}<br>${manifest?.manifestHash||''}</dd><dt>只读</dt><dd>${inst.readOnly===null?'未核验':inst.readOnly?'已核验只读':'否'}</dd></dl>${full(inst)}${manifest?`<div class="cons-file-list" id="query-files" tabindex="0">${manifest.files.map(x=>`<div class="cons-file"><b>${x.relativeUri}</b><span>${x.frozen.publication.producerStoryId} / ${x.frozen.publication.producerFeatureId} / ${x.frozen.publication.producerBatchId} / ${x.frozen.publication.producerTaskId} · ${x.entry.sha256} · ${x.entry.bytes} B</span>${full(x)}<button type="button" class="control" id="query-read" ${inst.state!=='installed'?'disabled':''}>读取已核验副本（32KiB 分块）</button></div>`).join('')}</div>`:''}`)+section('当前发布核验',s.publications.map(p=>`<div><p>${p.selection.publicationId} · ${p.current.status} / 源 ${p.current.sourceCurrency} / 封存 ${p.current.archiveIntegrity}</p><p>${p.current.historicalReason||''}</p>${full(p)}</div>`).join(''))+(inst.errors.length?`<div class="notice warn" role="alert">${inst.errors.join(' ')}</div>`:'')+'<p class="cons-status">只读导出数据，不加载生产者完整源码、知识或历史。当前核验结论不代替启动／运行／结束三阶段验证或用户验收。</p><div id="query-copy" hidden></div>';
    updateNewPlan(mode);
    const start=$('#query-read');
    if(start&&!start.disabled)start.onclick=()=>{
      if(readFault){readFault=false;render('readFault');main.scrollTop=0;return;}
      const copy=$('#query-copy'), f=manifest.files[0];
      copy.hidden=false;
      copy.className='cons-row';
      copy.innerHTML=`<h3>已核验副本 · 有界读取</h3><p>${f.entry.fileId} · ${f.relativeUri}</p><pre class="cons-read" id="query-copy-body" tabindex="0"></pre><button type="button" class="control" id="query-more"></button><p class="cons-status" id="query-copy-status"></p>`;
      let offset=0;
      const decoder=new TextDecoder();
      const more=$('#query-more');
      const append=()=>{
        const c=fixture.chunks.find(v=>v.offset===offset);
        $('#query-copy-body').append(document.createTextNode(decoder.decode(Uint8Array.from(atob(c.content),x=>x.charCodeAt(0)),{stream:c.nextOffset!==null})));
        offset=c.nextOffset;
        more.hidden=offset===null;
        more.textContent=`继续读取下一块（偏移 ${offset}）`;
        $('#query-copy-status').textContent=offset===null?'本文件已读至结尾':'后续内容未读取';
      };
      more.onclick=append;append();
    };
  }
  function request(mode){
    const id=++run;
    confirmedMode=null;newPlan.disabled=true;retry.disabled=true;main.innerHTML=busy();
    setTimeout(()=>{if(id!==run||!task.open||retry.hidden)return;render(mode);retry.disabled=false;},350);
  }
  function open(mode='installed') {
    currentMode=mode;
    readFault=mode==='readError';
    newPlan.hidden=false;newPlan.disabled=true;retry.hidden=false;
    task.showModal();$('#frozen-title').focus({preventScroll:true});
    request(mode==='readError'?'installed':mode);
  }
  retry.onclick=()=>{readFault=false;request(currentMode==='statusError'||currentMode==='readError'?'installed':currentMode)};
  task.addEventListener('close',()=>{run++; if(!retry.hidden)$('#show-frozen').focus({preventScroll:true});});
  window.QueryDesign={open,canStartNewPlan};

  const active=()=>$('#directory-mode').value;
  function directory(c, button){
    const result=$('#cons-directory-result'), mode=active();
    button.disabled=true;button.dataset.busy='1';
    result.innerHTML='<p role="status">正在读取发布文件目录…</p>';
    setTimeout(()=>{
      if(!button.isConnected||button.hidden||!button.disabled||!result.querySelector('[role=status]')){button.dataset.busy='';return;}
      button.dataset.busy='';button.disabled=false;
      if(mode==='error'){result.innerHTML=alert(fixture.directoryError);return;}
      const files=mode==='empty'?[]:fixture.directory.filter(x=>x.role==='artifact');
      result.innerHTML=files.length?`<div class="cons-file-list" id="matched-files" tabindex="0">${files.map(e=>`<div class="cons-file" data-file-id="${esc(e.fileId)}"><code>${esc(e.relativeUri)}</code><span class="muted">${e.bytes.toLocaleString('en-US')} B · SHA-256 ${esc(e.sha256.slice(7))} · ${esc(e.mediaType)}</span><button type="button" class="control" data-original="${esc(e.fileId)}">只读查看（最多32KiB）</button></div>`).join('')}</div>`:'<p>宿主未返回导出文件。</p>';
      result.querySelectorAll('[data-original]').forEach(node=>node.onclick=()=>{
        if(node.nextElementSibling)return;
        const pre=document.createElement('pre');pre.className='cons-read cons-identities';pre.tabIndex=0;
        const part=fixture.chunks[0];pre.textContent=new TextDecoder().decode(Uint8Array.from(atob(part.content),x=>x.charCodeAt(0)))+'\n…后续内容未读取';node.after(pre);
      });
    },350);
  }
  window.ConsDirectory={read:directory};
})();
