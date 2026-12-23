/* UI-CR048-KB-v15.2. Design fixture only: no Office engine, network, IPC or files. */
(() => {
  const byId = id => document.getElementById(id);
  const regularBody = document.querySelector('.reading-body');
  const body = document.createElement('div'); body.className = 'oo-reading-body'; body.hidden = true;
  regularBody.after(body);
  let opened = false, edit = false, dirty = false, state = 'normal', type = 'word';
  const names = {word:'产品说明.docx', sheet:'能力地图.xlsx', slide:'产品演示.pptx', legacy:'历史方案.doc'};
  let name = names.word;
  const controls = document.createElement('label'); controls.innerHTML = 'Office 状态 <select id="oo-scene"><option value="normal">就绪</option><option value="missing">未安装</option><option value="loading">读取中</option><option value="empty">空文档</option><option value="readonly">无写权限</option><option value="saving">保存中</option><option value="failed">保存失败</option><option value="conflict">原件冲突</option><option value="stopped">服务中断</option></select>';
  document.querySelector('.review').append(controls);
  const isBlocked = () => ['missing', 'loading', 'stopped'].includes(state);
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  let buffer = '';
  function remember() { if (opened && body.querySelector('.oo-canvas-content')) buffer = body.querySelector('.oo-canvas-content').innerHTML; }
  function render() {
    if (!opened) return;
    byId('toc-toggle').hidden = true;
    byId('filename').textContent = name;
    byId('status').textContent = ({saving:'正在保存…', failed:'保存失败 · 草稿已保留', conflict:'保存冲突 · 草稿已保留', missing:'未安装', loading:'读取中', stopped:'服务中断'})[state] || (dirty ? '有未保存修改' : edit ? '已保存' : '阅读');
    byId('mode-edit').disabled = isBlocked() || state === 'readonly';
    byId('mode-edit').title = state === 'readonly' ? '原件无写权限' : isBlocked() ? '请先准备本机文档服务' : '编辑当前文件';
    byId('mode-read').setAttribute('aria-selected', String(!edit)); byId('mode-edit').setAttribute('aria-selected', String(edit));
    byId('mode-read').tabIndex = edit ? -1 : 0; byId('mode-edit').tabIndex = edit ? 0 : -1;
    if (isBlocked()) {
      body.innerHTML = `<div class="oo-state" role="status"><h2>${({missing:'需要安装 ONLYOFFICE', loading:'正在读取文档…', stopped:'本机文档服务已中断'})[state]}</h2><p>${state === 'missing' ? '安装后可在这里阅读和编辑 Office 文件。' : state === 'stopped' ? '已保存原件保留；未提交的编辑恢复副本可在服务恢复后继续。' : '正在准备本机工作副本。'}</p><button id="oo-recover">${state === 'missing' ? '前往插件' : state === 'loading' ? '取消读取' : '重新连接'}</button></div>`;
      byId('oo-recover').onclick = () => { if (state === 'missing') byId('side-plugins').click(); else { state = 'normal'; render(); } }; return;
    }
    const headings = type === 'sheet' ? ['能力清单', '迭代计划'] : type === 'slide' ? ['产品愿景', '交付节奏'] : ['产品说明', '本周目标', '排期与分工'];
    const alert = state === 'conflict' ? '原件已被外部修改，停止覆盖；保留当前草稿。' : state === 'failed' ? '保存未成功，草稿已保留；请重试。' : state === 'readonly' ? '原件无写权限，只能阅读。' : '';
    const table = '<div class="oo-table-wrap"><table><thead><tr><th></th><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th><th>F</th><th>G</th><th>H</th></tr></thead><tbody>' + Array.from({length:36}, (_, i) => `<tr><th>${i + 1}</th>${Array.from({length:8}, (_, j) => `<td>${i === 0 ? ['能力','状态','责任人','优先级','迭代','分类','备注','进度'][j] : j === 0 ? '功能 ' + i : j === 1 ? '已规划' : ''}</td>`).join('')}</tr>`).join('') + '</tbody></table></div>';
    const pages = type === 'sheet' ? `<h1 id="oo-section-0">能力清单</h1>${table}<h2 id="oo-section-1">迭代计划</h2><p>工作表作为真实名称导航。</p>` : Array.from({length:3}, (_, i) => `<article class="oo-paper ${type === 'slide' ? 'oo-slide' : ''}">${state === 'empty' ? '<p><br></p>' : `<h${i ? '2' : '1'} id="oo-section-${i}">${headings[i % headings.length]}</h${i ? '2' : '1'}><p>将知识整理成可持续更新的本地文档。</p>${Array.from({length:type === 'slide' ? 3 : 7}, (_, n) => `<p>记录 ${i * 7 + n + 1}：阅读和编辑使用同一个文档区域。保存失败或原件冲突时保留草稿。</p>`).join('')}`}</article>`).join('');
    const navigation = `<aside class="oo-outline"><b>${type === 'slide' ? '幻灯片缩略图' : '标题导航'}</b>${state === 'empty' ? '<p>此文件没有可用目录。</p>' : headings.map((h,i) => `<button data-oo-target="oo-section-${i}">${esc(h)}</button>`).join('')}</aside>`;
    body.innerHTML = `<div class="oo-engine-caption">UI-CR048-KB-v15.2 · Office 阅读视口延伸至正文底边；页面／幻灯片不拉伸，未加载真实内核</div>${alert ? `<div class="oo-alert" role="alert">${alert}${['failed','conflict'].includes(state) ? `<button id="oo-retry">${state === 'conflict' ? '保留草稿并另存' : '重试保存'}</button>` : ''}</div>` : ''}<div class="oo-ribbon" role="toolbar" aria-label="Office 工具栏">${type !== 'sheet' ? '<button id="oo-native-toggle" aria-label="原生导航" aria-expanded="true">导航</button>' : ''}<span>${edit ? '开始　插入　布局　引用　审阅' : '查找　缩放'}</span><span class="spacer"></span>${edit ? '<button id="oo-save">保存</button><button id="oo-save-as">另存为</button>' : '<span>只读</span>'}</div><div class="oo-document-row">${type !== 'sheet' ? navigation : ''}<div class="oo-scroll"><div class="oo-canvas-content">${state === 'empty' ? pages : buffer || pages}</div></div></div>${type === 'sheet' ? `<nav class="oo-sheet-tabs" aria-label="原生工作表">${headings.map((h,i) => `<button data-oo-target="oo-section-${i}" aria-selected="${i === 0}">${esc(h)}</button>`).join('')}</nav>` : ''}`;
    body.querySelectorAll('.oo-paper, .oo-table-wrap td').forEach(node => { node.contentEditable = String(edit && state !== 'readonly' && state !== 'saving'); node.setAttribute('aria-readonly', String(!edit || state === 'readonly' || state === 'saving')); });
    if (state === 'saving') { body.querySelector('.oo-canvas-content').inert = true; body.tabIndex = -1; body.focus({preventScroll:true}); }
    body.querySelector('.oo-canvas-content').oninput = () => { dirty = true; byId('status').textContent = '有未保存修改'; };
    body.querySelectorAll('[data-oo-target]').forEach(button => button.onclick = () => { body.querySelector('#' + button.dataset.ooTarget)?.scrollIntoView({block:'start'}); body.querySelectorAll('[data-oo-target]').forEach(item => item.setAttribute('aria-selected',String(item === button))); });
    byId('oo-native-toggle')?.addEventListener('click', () => { const nav = body.querySelector('.oo-outline'); nav.hidden = !nav.hidden; byId('oo-native-toggle').setAttribute('aria-expanded',String(!nav.hidden)); });
    byId('oo-save')?.addEventListener('click', save);
    byId('oo-save-as')?.addEventListener('click', () => { byId('status').textContent = '另存副本 · 原件保留（设计演示）'; });
    byId('oo-retry')?.addEventListener('click', () => { remember(); if (state === 'conflict') { name = name.replace(/(\.[^.]+)$/, '-草稿$1'); state = 'normal'; render(); } else save(); });
  }
  function save() {
    if (!opened || !edit || state === 'readonly' || state === 'conflict' || isBlocked()) return;
    remember(); state = 'saving'; byId('status').textContent = '正在保存…';
    setTimeout(() => { if (!opened) return; state = 'normal'; dirty = false; byId('status').textContent = '已保存'; }, 500);
  }
  function open(kind = 'word') {
    window.knowledgeDesign.openDocument(); opened = true; type = kind; name = names[kind]; buffer = ''; edit = false; dirty = false; state = 'normal'; regularBody.hidden = true; body.hidden = false; render();
  }
  function close() {
    opened = false; body.hidden = true; regularBody.hidden = false; byId('toc-toggle').hidden = false;
    byId('mode-read').onclick = () => mode(false); byId('mode-edit').onclick = () => mode(true);
  }
  function setMode(next) {
    if (!opened) return;
    if (next && (isBlocked() || state === 'readonly')) return;
    if (next && type === 'legacy') {
      const dialog = document.createElement('div'); dialog.className = 'dialog-backdrop'; dialog.id = 'oo-convert-dialog';
      dialog.innerHTML = '<section role="dialog" aria-modal="true" aria-labelledby="oo-convert-title"><h2 id="oo-convert-title">转换副本后编辑</h2><p>历史方案.doc 将转为 历史方案.docx，转换可能改变排版。旧 DOC 原件保留。</p><footer><button id="oo-convert-cancel">继续阅读</button><button id="oo-convert-confirm">转换并编辑副本</button></footer></section>';
      document.body.append(dialog); byId('oo-convert-cancel').onclick = () => dialog.remove(); byId('oo-convert-confirm').onclick = () => { dialog.remove(); type = 'word'; name = '历史方案.docx'; edit = true; render(); }; return;
    }
    if (!next && dirty) {
      if (['failed','conflict'].includes(state)) return;
      remember(); state = 'saving'; render();
      setTimeout(() => { if (!opened) return; dirty = false; edit = false; state = 'normal'; render(); }, 500);
      return;
    }
    remember(); edit = next; render();
  }
  const reviewButton = document.createElement('button'); reviewButton.textContent = 'ONLYOFFICE 内嵌交互'; reviewButton.onclick = () => open(); document.querySelector('.review').append(reviewButton);
  const legacyButton = document.createElement('button'); legacyButton.textContent = '旧 DOC 转换流程'; legacyButton.onclick = () => open('legacy'); document.querySelector('.review').append(legacyButton);
  document.querySelectorAll('[data-format]').forEach(button => button.addEventListener('click', () => {
    if (['office','slides','sheets'].includes(button.dataset.format)) open(({office:'word',slides:'slide',sheets:'sheet'})[button.dataset.format]); else close();
  }));
  ['mode-read','mode-edit'].forEach((id, index) => byId(id).addEventListener('click', event => { if (opened) { event.stopImmediatePropagation(); setMode(index === 1); } }, true));
  byId('oo-scene').onchange = () => { remember(); state = byId('oo-scene').value; if (state === 'readonly') edit = false; render(); };
  byId('format').addEventListener('change', close, true);
  document.addEventListener('keydown', event => { if (opened && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopImmediatePropagation(); save(); } }, true);
  window.officeDesign = {open, state(value) { remember(); state = value; if (state === 'readonly') edit = false; render(); }, inspect() { return {opened,edit,dirty,state,type,name}; }};
})();
