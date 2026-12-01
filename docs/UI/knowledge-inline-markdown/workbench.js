/* UI-CR048-KB-v14: memory-only workbench shell for the design prototype. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const shell = document.querySelector('.activity-layout');
  if (!shell) return;
  const activities = ['outline', 'manage', 'plugins'];
  let activity = 'outline';
  let manageView = 'graph';
  let selectedPlugin = 'onlyoffice';
  const pluginState = {
    onlyoffice: { name: 'ONLYOFFICE', short: 'Office 内嵌阅读与编辑', detail: 'Word、Excel、PowerPoint 在知识库内阅读与编辑；安装后在本机运行', state: 'missing', progress: 0, size: 'Windows 官方主包约 874 MiB；依赖及安装空间另计', version: 'Docs Community 10.0.0.169 · 本机受管插件' },
    office: { name: 'Office 兼容组件', short: '旧格式保存与备用预览 · 可选', detail: '基于 LibreOffice，保留旧格式写回与备用预览；使用 ONLYOFFICE 阅读不要求安装此组件', state: 'missing', progress: 0, size: '约 356 MB 下载 / 约 1 GB 解包', version: 'LibreOffice 26.2.7 · 可选兼容' },
    model: { name: '本地语义模型', short: '本机语义检索', detail: '本地嵌入与全文语义索引', state: 'missing', progress: 0, size: '约 34 MB 下载 / 约 42 MB 落盘', version: '本地运行 · 不上传正文' }
  };

  const stateText = { missing: '未安装', checking: '检测中', downloading: '下载中', extracting: '解包中', starting: '启动中', stopped: '已停止', unsupported: '环境待适配', ready: '已就绪', error: '失败', uninstalling: '卸载中' };
  const iconFor = kind => kind !== 'model' ? `<span class="plugin-logo office-logo plugin-detail-logo">${kind === 'onlyoffice' ? 'O' : 'W'}</span>` : '<span class="plugin-logo model-logo plugin-detail-logo"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14v12H5zM9 4h6M12 4v4"/><circle cx="9" cy="13" r="1"/><circle cx="15" cy="13" r="1"/><path d="M9 17h6"/></svg></span>';
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function setActivity(next) {
    activity = next;
    activities.forEach(name => {
      const button = $('side-' + name), panel = $('left-' + name);
      const active = name === next;
      button?.setAttribute('aria-selected', String(active));
      button && (button.tabIndex = active ? 0 : -1);
      if (panel) panel.hidden = !active;
    });
    shell.classList.add('panel-open');
    if (next === 'outline') {
      shell.dataset.workspace = 'document';
      $('document-workspace').hidden = false;
      $('workspace-view').hidden = true;
      $('workspace-tool').hidden = true;
      return;
    }
    shell.dataset.workspace = 'tool';
    $('document-workspace').hidden = true;
    $('workspace-view').hidden = false;
    $('workspace-tool').hidden = false;
    if (next === 'manage') renderManage(manageView);
    if (next === 'plugins') renderPlugin(selectedPlugin);
  }

  function setManageView(view, options = {}) {
    manageView = view;
    setActivity('manage');
    document.querySelectorAll('[data-manage-view]').forEach(button => {
      button.setAttribute('aria-current', button.dataset.manageView === view ? 'page' : 'false');
    });
    renderManage(view);
    if (options.startIndex) startIndex();
  }

  function graphDetail() { return window.kbReview.graph(); }
  function indexDetail() { return window.kbReview.update(); }
  function compileDetail() { return `<div class="detail-wrap compile-detail"><div class="detail-kicker">管理 / 知识编纂</div><div class="compile-head"><div><h1>候选编纂</h1><p class="detail-lead">把已发布来源整理为可审阅的摘要、实体页和主题页；原件不被修改。</p></div><span class="status-pill" data-state="review">待审阅 3</span></div><div class="compile-toolbar"><button id="compile-start" class="primary" type="button">开始更新知识</button><label>筛选 <select id="compile-filter"><option value="all">全部候选</option><option value="conflict">有冲突</option><option value="source-summary">来源摘要</option></select></label><span class="muted small">最近来源代：r18 · 3页候选 · 2份来源</span></div><div class="compile-grid"><div class="compile-list" aria-label="编纂候选列表"><button class="compile-item selected" data-candidate="summary"><span><b>支付流程 · 来源摘要</b><small>2个来源 · 4分钟前生成</small></span><em class="status-pill" data-state="review">待审阅</em></button><button class="compile-item" data-candidate="entity"><span><b>支付服务 · 实体页</b><small>跨文档候选 · 1个冲突</small></span><em class="status-pill" data-state="conflict">冲突</em></button><button class="compile-item" data-candidate="topic"><span><b>退款与账期 · 主题页</b><small>3条关系候选 · 证据完整</small></span><em class="status-pill" data-state="ready">可发布</em></button></div><article class="compile-preview"><div class="preview-head"><div><span class="tag">source-summary · draft</span><h2 id="compile-title">支付流程 · 来源摘要</h2></div><button id="compile-evidence">查看来源证据</button></div><div class="diff-summary"><span>+ 12 行</span><span>~ 3 行</span><span>来源支持 2 / 2</span><span>模型候选 · 待核验</span></div><div class="diff-body" id="compile-diff"><p class="diff-add">+ 支付流程由订单创建、风险检查和账单确认三个阶段组成。</p><p class="diff-context">　原文：产品计划.md · 退款政策.md · §支付流程</p><p class="diff-change">~ “支付服务”保留两个来源的不同称呼，未自动合并为事实。</p><p class="diff-note">生成内容不能替代原文；发布后仍保留逐条来源与当前版本。</p></div><div class="compile-actions"><button id="compile-reject">拒绝候选</button><button id="compile-retry">重新生成</button><button id="compile-accept" class="primary">接受并发布</button></div><p id="compile-status" class="status-line" role="status">候选未修改；接受前会重新检查源版本和目标文件。</p></article></div><aside class="compile-evidence" id="compile-evidence-panel" hidden><div class="sidebar-head"><b>来源证据</b><button id="compile-evidence-close" class="icon" aria-label="关闭来源证据">×</button></div><div class="sidebar-scroll"><div class="evidence-card"><b>产品计划.md · §支付流程</b><p>支付流程由订单创建、风险检查和账单确认三个阶段组成。</p><small>sourceHash fnv…a9 · generation 18 · 已验证</small></div><div class="evidence-card"><b>退款政策.md · §账单确认</b><p>账单确认后可按退款政策进入人工审核。</p><small>sourceHash fnv…e1 · generation 18 · 已验证</small></div></div></aside></div>`; }

  function renderManage(view = manageView) {
    manageView = view;
    $('view-title').textContent = ({graph:'知识图谱', compile:'编纂审阅', index:'知识库更新', grant:'AI 授权', recycle:'回收站'})[view] || '管理';
    const detail = $('workspace-detail');
    if (view === 'graph') detail.innerHTML = graphDetail();
    else if (view === 'compile') detail.innerHTML = compileDetail();
    else if (view === 'index') detail.innerHTML = indexDetail();
    else if (view === 'grant') detail.innerHTML = window.kbReview.grant();
    else detail.innerHTML = `<div class="detail-wrap"><div class="detail-kicker">管理 / 回收站</div><h1>回收站</h1><div class="empty-detail">回收站为空。删除的知识库文件会在此保留，之后可以恢复。</div></div>`;
    wireDetail(view);
  }

  function wireDetail(view) { window.kbReview?.wire(view); if (view !== 'compile') return; const panel = $('compile-evidence-panel'); $('compile-evidence')?.addEventListener('click', () => { panel.hidden = false; }); $('compile-evidence-close')?.addEventListener('click', () => { panel.hidden = true; }); $('compile-start')?.addEventListener('click', () => { $('compile-status').textContent = '正在分析来源…候选生成不会覆盖原件。'; setTimeout(() => { $('compile-status').textContent = '已生成3个候选；源版本已锁定，等待审阅。'; }, 420); }); $('compile-accept')?.addEventListener('click', () => { $('compile-status').textContent = '已接受候选；正在复检sourceHash与目标文件版本…'; setTimeout(() => { $('compile-status').textContent = '已发布 · 原件未修改，来源证据仍可查看。'; }, 520); }); $('compile-reject')?.addEventListener('click', () => { $('compile-status').textContent = '已拒绝候选；候选保留在审阅记录中。'; }); $('compile-retry')?.addEventListener('click', () => { $('compile-status').textContent = '已加入重试队列；旧候选和原件保持不变。'; }); document.querySelectorAll('.compile-item').forEach(item => item.addEventListener('click', () => { document.querySelectorAll('.compile-item').forEach(v => v.classList.remove('selected')); item.classList.add('selected'); $('compile-title').textContent = item.querySelector('b').textContent; })); }
  function startIndex() { window.kbReview?.start(); }

  function pluginActionLabel(p) { return p.state === 'missing' ? '立即下载' : p.state === 'error' ? '重试' : p.state === 'ready' ? '卸载' : p.state === 'uninstalling' ? '卸载中…' : '进行中…'; }
  function renderPlugin(kind = selectedPlugin) {
    if (kind === 'onlyoffice') { renderOnlyOffice(); return; }
    syncPluginCards(); if(activity !== 'plugins' || selectedPlugin !== kind) return;
    $('view-title').textContent = pluginState[kind].name;
    const detail = $('workspace-detail'), p = pluginState[kind], running = ['downloading','extracting','uninstalling'].includes(p.state);
    detail.innerHTML = `<div class="detail-wrap plugin-detail"><div class="plugin-detail-head">${iconFor(kind)}<div><div class="detail-kicker">插件 / 本地管理</div><h1>${esc(p.name)}</h1><span class="status-pill" data-state="${p.state}" id="plugin-detail-status">${stateText[p.state]}</span></div></div><p class="detail-lead">${esc(p.detail)}，提供${esc(p.short)}。任务状态在左侧简介卡和此处同步。</p><div class="info-card"><h2>组件信息</h2><dl><dt>状态</dt><dd id="plugin-detail-state">${stateText[p.state]}</dd><dt>版本与来源</dt><dd>${esc(p.version)}</dd><dt>预计占用</dt><dd>${esc(p.size)}</dd><dt>安装位置</dt><dd>data/${kind==='office'?'office/LibreOffice':'semantic-model'}</dd></dl>${running ? `<div class="plugin-progress"><i id="plugin-detail-progress" style="width:${p.progress}%"></i></div><small class="muted" id="plugin-detail-progress-text">${p.state === 'extracting' ? '正在解包…' : '正在准备…'} ${p.progress}%</small>` : ''}<div class="detail-actions"><button id="plugin-primary" class="primary" type="button" ${running ? 'disabled' : ''}>${pluginActionLabel(p)}</button>${p.state === 'ready' ? '<button id="plugin-recheck" type="button">重新检测</button>' : ''}<button id="plugin-open-folder" type="button">查看安装位置</button></div><p class="detail-note">设计态操作只改变内存中的状态，不下载网络文件，也不卸载本机组件。</p></div></div>`;
    syncPluginCards();
    $('plugin-open-folder').onclick=()=>{document.querySelector('.detail-note').textContent='安装位置：data/'+(kind==='office'?'office/LibreOffice':'semantic-model');};
    $('plugin-primary')?.addEventListener('click', () => p.state === 'ready' ? uninstallPlugin(kind) : beginPlugin(kind));
    $('plugin-recheck')?.addEventListener('click', () => { p.state = 'checking'; p.progress = 0; renderPlugin(kind); setTimeout(() => { p.state = 'ready'; renderPlugin(kind); }, 450); });
  }
  function syncPluginCards() {
    Object.entries(pluginState).forEach(([kind,p]) => { const card = document.querySelector(`[data-plugin="${kind}"]`), status = document.querySelector(`[data-plugin-status="${kind}"]`); card?.setAttribute('aria-selected', String(kind === selectedPlugin)); if (card) { card.querySelector('b').textContent = p.name; card.querySelector('.plugin-list-copy > span').textContent = p.short; } if (status) { status.textContent = stateText[p.state]; status.dataset.state = p.state; } });
  }
  function renderOnlyOffice() {
    syncPluginCards(); if (activity !== 'plugins' || selectedPlugin !== 'onlyoffice') return;
    const p = pluginState.onlyoffice;
    const busy = ['checking', 'downloading', 'extracting', 'starting', 'uninstalling'].includes(p.state);
    $('view-title').textContent = p.name;
    const action = p.state === 'ready' ? '停止' : p.state === 'stopped' ? '启动' : p.state === 'error' ? '重试' : p.state === 'unsupported' ? '重新检测' : '立即下载';
    $('workspace-detail').innerHTML = `<div class="detail-wrap plugin-detail"><div class="plugin-detail-head">${iconFor('onlyoffice')}<div><div class="detail-kicker">插件 / 本地管理</div><h1>ONLYOFFICE</h1><span class="status-pill" data-state="${p.state}" id="plugin-detail-status">${stateText[p.state]}</span></div></div><p class="detail-lead">${esc(p.detail)}。沿用顶部「阅读 / 编辑」，阅读状态不能修改文件。</p><div class="info-card"><h2>组件信息</h2><dl><dt>状态</dt><dd id="plugin-detail-state">${stateText[p.state]}</dd><dt>版本与来源</dt><dd>${esc(p.version)}</dd><dt>下载大小</dt><dd>${esc(p.size)}</dd><dt>许可</dt><dd>Community · AGPL-3.0；保留原生品牌与法律通知。</dd><dt>运行方式</dt><dd>本机文档服务；文件保留在本机，不连接第三方文档云。</dd><dt>安装位置</dt><dd>data/office/onlyoffice</dd></dl>${busy ? `<div class="plugin-progress"><i id="plugin-detail-progress" style="width:${p.progress}%"></i></div><p role="status">${stateText[p.state]} · ${p.progress}%</p>` : ''}${p.state === 'unsupported' ? '<p role="alert">此环境无法打开 Office 文件。原件保留，可下载后使用本机应用查看。</p>' : ''}${p.state === 'error' ? '<p role="alert">本机服务启动失败，文件和编辑恢复副本保留。可重试并查看诊断。</p>' : ''}<div class="detail-actions"><button id="plugin-primary" class="primary" ${busy ? 'disabled' : ''}>${action}</button>${['ready','stopped'].includes(p.state) ? '<button id="oo-uninstall">卸载</button>' : ''}<button id="oo-diagnose">检查环境</button><button id="oo-open-document">查看内嵌交互</button></div><p class="detail-note">设计演示：下载、启动、卸载仅改变内存；安装兼容性和实际文档内核尚未实现。</p></div><div class="info-card"><h2>格式与保存</h2><dl><dt>DOCX / XLSX / PPTX</dt><dd>内嵌阅读和编辑，确认落盘后显示已保存。</dd><dt>DOC / DOT / PPT / PPS / POT</dt><dd>可以阅读；编辑先转为 DOCX / PPTX，新文件独立保存，旧原件保留。</dd><dt>XLS</dt><dd>支持阅读；编辑转为 XLSX 副本，转换可能改变格式，旧原件保留。</dd><dt>RTF</dt><dd>支持阅读；编辑转为 DOCX 副本，转换可能改变排版，旧原件保留。</dd><dt>CSV / TSV / Markdown / PDF</dt><dd>继续使用现有专用查看和编辑方式。</dd></dl></div><div class="info-card"><h2>旧组件如何处理</h2><p>ONLYOFFICE 为主要 Office 插件；Office 兼容组件变成可选项。若不需要旧格式写回及备用预览，可在完成格式回归后卸载。</p></div></div>`;
    $('plugin-primary').onclick = () => {
      clearInterval(p.timer);
      if (p.state === 'ready') { p.state = 'stopped'; renderOnlyOffice(); return; }
      if (p.state === 'unsupported') { p.state = 'checking'; renderOnlyOffice(); setTimeout(() => { p.state = 'unsupported'; renderOnlyOffice(); }, 400); return; }
      p.state = p.state === 'stopped' ? 'starting' : 'downloading'; p.progress = 0; renderOnlyOffice();
      p.timer = setInterval(() => { p.progress += 20; if (p.progress >= 60) p.state = 'starting'; if (p.progress >= 100) { clearInterval(p.timer); p.state = 'ready'; } renderOnlyOffice(); }, 220);
    };
    $('oo-uninstall')?.addEventListener('click', () => { p.state = 'uninstalling'; renderOnlyOffice(); setTimeout(() => { p.state = 'missing'; renderOnlyOffice(); }, 500); });
    $('oo-diagnose').onclick = () => { p.state = 'unsupported'; renderOnlyOffice(); };
    $('oo-open-document').onclick = () => { setActivity('outline'); window.officeDesign?.open(); };
  }
  function beginPlugin(kind) {
    const p = pluginState[kind]; clearTimeout(p.timer); p.state = 'downloading'; p.progress = 5; renderPlugin(kind);
    p.timer = window.setInterval(() => { p.progress += 14; if (p.progress >= 60 && kind === 'office') p.state = 'extracting'; if (p.progress >= 100) { p.progress = 100; p.state = 'ready'; clearInterval(p.timer); p.timer = 0; } renderPlugin(kind); }, 170);
  }
  function uninstallPlugin(kind) {
    const p = pluginState[kind]; p.state = 'uninstalling'; p.progress = 0; renderPlugin(kind); p.timer = setTimeout(() => { p.state = 'missing'; p.progress = 0; renderPlugin(kind); }, 650);
  }

  document.querySelectorAll('[data-activity]').forEach(button => button.addEventListener('click', () => setActivity(button.dataset.activity)));
  document.querySelectorAll('[data-manage-view]').forEach(button => button.addEventListener('click', () => setManageView(button.dataset.manageView)));
  const ooCard = document.createElement('button'); ooCard.className = 'plugin-list-card'; ooCard.dataset.plugin = 'onlyoffice'; ooCard.setAttribute('role', 'option'); ooCard.innerHTML = '<span class="plugin-logo office-logo">O</span><span class="plugin-list-copy"><b>ONLYOFFICE</b><span>Office 内嵌阅读与编辑</span><em data-plugin-status="onlyoffice">未安装</em></span>'; document.querySelector('.plugin-list').prepend(ooCard);
  document.querySelectorAll('[data-plugin]').forEach(card => card.addEventListener('click', () => { selectedPlugin = card.dataset.plugin; setActivity('plugins'); renderPlugin(selectedPlugin); }));
  $('index-quick')?.addEventListener('click', () => setManageView('index', { startIndex: true }));
  $('back-to-document')?.addEventListener('click', () => setActivity('outline'));
  $('detail-side-toggle')?.addEventListener('click', () => shell.classList.toggle('panel-open'));
  $('left-close')?.addEventListener('click', () => shell.classList.remove('panel-open'));
  $('sidebar-close')?.addEventListener('click', () => document.querySelector('.shell')?.classList.remove('show-toc'));
  document.querySelectorAll('[data-activity]').forEach(button => button.addEventListener('keydown', e => {
    if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
    e.preventDefault(); const index = activities.indexOf(button.dataset.activity); const next = e.key === 'Home' ? 0 : e.key === 'End' ? activities.length - 1 : (index + (e.key === 'ArrowUp' ? -1 : 1) + activities.length) % activities.length; const target = $('side-' + activities[next]); target.focus(); setActivity(activities[next]);
  }));
  $('tree-toggle').onclick=()=>shell.classList.toggle('panel-open');
  $('plugin-search')?.addEventListener('input', e => { const value = e.target.value.toLowerCase(); document.querySelectorAll('[data-plugin]').forEach(card => { card.hidden = !card.textContent.toLowerCase().includes(value); }); });
  $('file-search')?.addEventListener('input', e => { const value = e.target.value.toLowerCase(); document.querySelectorAll('#file-list [data-format]').forEach(card => { card.hidden = !card.textContent.toLowerCase().includes(value); }); });

  const editPreview=document.createElement('button');editPreview.textContent='CSV / Office 编辑状态';document.querySelector('.review').append(editPreview);editPreview.onclick=()=>{setActivity('manage');$('view-title').textContent='文件编辑';$('workspace-detail').innerHTML='<div class="detail-wrap"><h1>CSV 表格编辑</h1><p>在单元格中编辑；保存时核对原件版本，冲突保留草稿。</p><div class="detail-actions"><button id="csv-save-demo" class="primary">保存表格</button><button id="csv-conflict-demo">外部修改冲突</button></div><table class="design-table"><tr><th>项目</th><th>编号（文本）</th></tr><tr><td><input value="产品计划"></td><td><input value="00123"></td></tr></table><p id="csv-status-demo" role="status">有未保存修改</p><h2>Office 原格式编辑</h2><p>用本机 Office 组件编辑工作副本；请在本机编辑器保存并关闭文档，再提交。</p><div class="detail-actions"><button id="office-open-demo" class="primary">在本机应用编辑副本</button><button id="office-save-demo">保存回知识库</button><button id="office-discard-demo">结束编辑</button></div><p id="office-state-demo" role="status">尚未创建编辑副本</p></div>';$('csv-save-demo').onclick=()=>{$('csv-status-demo').textContent='已保存 · 原件版本已更新';};$('csv-conflict-demo').onclick=()=>{$('csv-status-demo').textContent='保存冲突 · 草稿保留，原件未覆盖';};$('office-open-demo').onclick=()=>{$('office-state-demo').textContent='编辑副本已打开；请先在本机应用保存并关闭文件，再提交。';};$('office-save-demo').onclick=()=>{$('office-state-demo').textContent='已提交原件；可返回连续阅读';};$('office-discard-demo').onclick=()=>{$('office-state-demo').textContent='编辑已结束；未提交的副本仍可找回';};};
  window.workspaceFixture={plugin(kind,state){clearInterval(pluginState[kind].timer);pluginState[kind].state=state;renderPlugin(kind);}, index(){return window.kbReview?.inspect();}};
  window.knowledgeDesign = { openManage(view = 'graph') { if (['graph','compile','index','grant','recycle'].includes(view)) setManageView(view); }, openDocument() { setActivity('outline'); } };
  syncPluginCards();
  setActivity('outline');
})();
