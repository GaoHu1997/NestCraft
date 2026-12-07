/* UI-CR048-KB-v13: unified reader/editor shell; synthetic memory-only design. No
 * synthetic, memory-only. No business API, persistent storage or file writes.
 * Native contenteditable is a design aid, not the production Markdown engine. */
const $ = id => document.getElementById(id), editor = $('editor');
const initial = `<h1 id="title">产品计划</h1><p>把知识整理成可持续更新的文档，让计划、讨论和执行保持同步。</p><blockquote><p>点击右上角「编辑」，就在这张文档里修改，停笔后自动保存。</p></blockquote><h2 id="goals">本周目标</h2><ul><li>整理现有资料，补全产品说明。</li><li>对齐里程碑和负责人，明确交付时间。</li><li>将常见问题沉淀为团队知识。</li></ul><ul class="task"><li><input type="checkbox" aria-label="完成需求评审"><span>完成需求评审</span></li><li><input type="checkbox" checked aria-label="收集使用反馈"><span>收集使用反馈</span></li></ul><h2 id="schedule">排期与分工</h2><div class="table-wrap"><table><thead><tr><th>事项</th><th>负责人</th><th>状态</th></tr></thead><tbody><tr><td>资料整理</td><td>产品团队</td><td>进行中</td></tr><tr><td>交互验证</td><td>设计团队</td><td>待评审</td></tr><tr><td>回归检查</td><td>研发团队</td><td>待安排</td></tr></tbody></table></div><h2 id="details">补充说明</h2><p>选中文字可以调整格式，也可以使用上方工具栏。表格单元格和列表都能就地编辑。</p><pre><code>const knowledge = { title: '产品计划', local: true };\nconsole.log(knowledge);</code></pre><p>文档保存在知识库的 <code>.md</code> 文件中。</p>`;
const scene = () => $('scene').value;
const formatNames = {markdown:'产品计划.md',html:'产品介绍.html',mind:'技术方案.mind.json',flow:'发布流程.flow.json',csv:'清单.csv',office:'产品说明.docx',slides:'产品演示.pptx',sheets:'能力地图.xlsx',pdf:'操作手册.pdf',image:'流程截图.png',text:'配置.yaml',zip:'参考资料.zip',drawio:'审批.drawio',binary:'资料.bin'};
const pagedFormats = ['office','slides','sheets','pdf'];
const outlineKind = {office:'章节目录',slides:'幻灯片目录',sheets:'工作表',pdf:'PDF书签'};
const outlineState = () => ['loading','outline-empty','outline-error'].includes(scene());
const editableFormats = new Set(['markdown','html','mind','flow']);
let current = 'markdown', currentFormat = 'markdown', editing = false, range = null, composing = false, slashRange = null;
const models = new Map();
function model(id, name, html) { return {id, name, html, baseline: html, generation: 0, dirty: false, timer: null, saving: false, failure: false, conflict: false, named: true, state: '已自动保存'}; }
const active = () => models.get(current);
function allowed() { return document.querySelector('.shell').dataset.workspace === 'document' && editing && editableFormats.has(currentFormat) && !['readonly', 'loading'].includes(scene()); }
function remember() { const s = getSelection(); if(s.rangeCount && editor.contains(s.anchorNode)) { range = s.getRangeAt(0).cloneRange(); return true; } return false; }
function restore() { editor.focus(); if(range && editor.contains(range.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(range); } }
function notice(text, buttons = []) { $('notice').replaceChildren(document.createTextNode(text)); for(const [label, action] of buttons) { const b = document.createElement('button'); b.textContent = label; b.onclick = action; $('notice').append(b); } $('notice').hidden = false; }
function status(m = active()) { if(m.id === current && models.get(m.id) === m) $('status').textContent = scene() === 'loading' ? '读取中' : !editableFormats.has(currentFormat) ? '只读查看' : scene() === 'readonly' ? '只读查看' : m.state; }
function tocTree(headings) {
  const roots = [], stack = [];
  headings.forEach((heading, index) => {
    const level = Number(heading.tagName.slice(1)) || 1;
    const node = { heading, level, id: heading.id || ('heading-' + index), children: [] };
    heading.id = node.id;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    (stack.length ? stack[stack.length - 1].children : roots).push(node);
    stack.push(node);
  });
  return roots;
}
function renderTocTree(box, roots) {
  const nav = document.createElement('nav');
  nav.className = 'toc-tree'; nav.setAttribute('role', 'tree'); nav.setAttribute('aria-label', '正文标题目录');
  const jump = (node, link) => {
    node.heading.scrollIntoView({ block: 'start' });
    nav.querySelectorAll('.toc-link').forEach(item => item.removeAttribute('aria-current'));
    link.setAttribute('aria-current', 'location');
    if (innerWidth <= 640) document.querySelector('.shell').classList.remove('show-toc');
  };
  const build = (nodes, depth) => nodes.map(node => {
    const li = document.createElement('li');
    li.className = 'toc-node'; li.setAttribute('role', 'treeitem'); li.setAttribute('aria-level', String(depth + 1));
    const row = document.createElement('div'); row.className = 'toc-row'; row.style.setProperty('--toc-depth', String(depth));
    let toggle;
    if (node.children.length) {
      li.setAttribute('aria-expanded', 'true');
      toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'toc-toggle'; toggle.textContent = '▾';
      toggle.setAttribute('aria-label', '折叠 ' + node.heading.textContent); toggle.setAttribute('aria-expanded', 'true');
    } else {
      toggle = document.createElement('span');
      toggle.className = 'toc-toggle toc-toggle-empty'; toggle.setAttribute('aria-hidden', 'true');
    }
    const link = document.createElement('a');
    link.className = 'toc-link'; link.href = '#' + node.id;
    link.textContent = node.heading.textContent; link.title = node.heading.textContent;
    link.onclick = event => { event.preventDefault(); jump(node, link); };
    row.append(toggle, link); li.append(row);
    if (node.children.length) {
      const children = document.createElement('ul');
      children.className = 'toc-children'; children.setAttribute('role', 'group');
      children.append(...build(node.children, depth + 1));
      toggle.onclick = () => {
        const expanded = li.getAttribute('aria-expanded') === 'true';
        li.setAttribute('aria-expanded', String(!expanded));
        toggle.setAttribute('aria-expanded', String(!expanded));
        toggle.textContent = expanded ? '▸' : '▾';
        toggle.setAttribute('aria-label', (expanded ? '展开 ' : '折叠 ') + node.heading.textContent);
        children.hidden = expanded;
      };
      li.append(children);
    }
    return li;
  });
  nav.append(...build(roots, 0));
  box.append(nav);
}
function toc() {
  const box = $('design-outline-panel'), documentFormat = ['markdown','html'].includes(currentFormat), paged = pagedFormats.includes(currentFormat);
  $('info-filename').textContent = active().name;
  $('info-format').textContent = currentFormat;
  const summary = box.querySelector('p');
  box.querySelectorAll('a,nav').forEach(e => e.remove());
  summary.hidden = false;
  if (paged) {
    box.classList.add('toc-paged');
    if (outlineState()) {
      summary.setAttribute('role', 'status');
      summary.textContent = scene() === 'loading' ? '正在读取目录…' : scene() === 'outline-error' ? '目录暂时无法读取；正文仍可继续查看。' : currentFormat === 'pdf' ? '此 PDF 没有书签。' : '此文件没有可用目录。';
      return;
    }
    summary.hidden = true;
    const nav = document.createElement('nav');
    nav.className = 'kp-outline'; nav.setAttribute('aria-label', outlineKind[currentFormat]);
    document.querySelectorAll('[data-outline-target]').forEach((heading, i) => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = heading.textContent; button.title = heading.textContent;
      button.dataset.outlineId = String(i); button.style.setProperty('--outline-depth', heading.tagName === 'H2' ? 1 : 0);
      button.onclick = () => { const scroller = $('scroll'); scroller.scrollTop += heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12; document.querySelectorAll('.kp-outline button').forEach(item => item.removeAttribute('aria-current')); button.setAttribute('aria-current','location'); if(innerWidth <= 640) document.querySelector('.shell').classList.remove('show-toc'); };
      nav.append(button);
    });
    box.insertBefore(nav, summary);
    syncPagedOutline();
    return;
  }
  box.classList.remove('toc-paged');
  summary.removeAttribute('role'); summary.textContent = '目录随正文标题更新。';
  if (!documentFormat || scene() === 'loading') { summary.textContent=scene()==='loading'?'正在读取目录…':'此文件没有可用目录。';return; }
  if (scene() === 'outline-empty' || scene() === 'outline-error') {
    summary.setAttribute('role', 'status');
    summary.textContent = scene() === 'outline-error' ? '目录暂时无法读取；正文仍可继续查看。' : '此文件没有可用目录。';
    return;
  }
  const headings = [...editor.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  if (!headings.length) { summary.setAttribute('role', 'status'); summary.textContent = '此文件没有可用目录。'; return; }
  summary.hidden = true;
  renderTocTree(box, tocTree(headings));
}
function syncPagedOutline() {
  if(!pagedFormats.includes(currentFormat)) return;
  const scroller = $('scroll'), rect = scroller.getBoundingClientRect(), targets = [...document.querySelectorAll('[data-outline-target]')];
  let active = -1;
  const readingLine = rect.top + Math.min(120, scroller.clientHeight * .4);
  targets.forEach((h,i) => { if (h.getBoundingClientRect().top <= readingLine) active = i; });
  document.querySelectorAll('.kp-outline button').forEach((b, i) => i === active ? b.setAttribute('aria-current','location') : b.removeAttribute('aria-current'));
  const sheets = [...document.querySelectorAll('.paper-sheet')];
  const page = sheets.findIndex(e => e.getBoundingClientRect().bottom >= rect.top + $('scroll').clientHeight * .4);
  const counter = $('view-toolbar').querySelector('[data-paged-count]');
  if (sheets.length && counter) counter.textContent = `第 ${page < 0 ? sheets.length : page + 1} / ${sheets.length} 页 · 连续阅读`;
}
$('scroll').addEventListener('scroll', syncPagedOutline, {passive:true});
function mode(value) {
  if(!value) flush();
  editing = value && editableFormats.has(currentFormat) && !['readonly','loading'].includes(scene());
  editor.contentEditable = String(allowed()); editor.setAttribute('aria-readonly', String(!allowed()));
  editor.querySelectorAll('input[type=checkbox]').forEach(c => c.disabled = !allowed());
  const documentEditor = ['markdown','html'].includes(currentFormat);
  document.querySelector('.toolbar').hidden = !editing || !documentEditor;
  $('view-toolbar').hidden = !['csv',...pagedFormats,'image','text','zip','drawio','binary'].includes(currentFormat) || (scene() !== 'normal' && !(pagedFormats.includes(currentFormat) && scene() !== 'loading'));
  if(currentFormat === 'csv') $('view-toolbar').innerHTML = '<button type="button">上一页</button><span>100 行 / 页 · 5 列</span><label>分隔符 <select><option>自动</option><option>逗号</option><option>制表符</option></select></label><button type="button">下载原件</button>';
  else if(pagedFormats.includes(currentFormat)) $('view-toolbar').innerHTML = '<span data-paged-count>第 1 / 2 页 · 连续阅读</span><select aria-label="缩放"><option>适合宽度</option><option>100%</option><option>125%</option></select>';
  else if(currentFormat === 'image') $('view-toolbar').innerHTML = '<button type="button">适合窗口</button><button type="button">−</button><span>100%</span><button type="button">＋</button><button type="button">向左旋转</button>';
  else if(currentFormat === 'zip') $('view-toolbar').innerHTML = '<span>4 个项目 · 只读浏览</span><button type="button">返回压缩包目录</button>';
  else if(currentFormat === 'binary') $('view-toolbar').innerHTML = '<button type="button">上一段</button><span>源字节 0–1023</span><button type="button">下一段</button>';
  else if(currentFormat === 'text') $('view-toolbar').innerHTML = '<span>UTF-8 · 只读原文</span><button type="button">复制</button>';
  else if(currentFormat === 'drawio') $('view-toolbar').innerHTML = '<button type="button">−</button><span>100%</span><button type="button">＋</button><button type="button">适合窗口</button>';
  const alt = $('alt-preview');
  alt.querySelectorAll('[contenteditable]').forEach(node => { node.contentEditable = String(allowed()); });
  alt.querySelectorAll('.diagram-read-tools').forEach(toolbar => { toolbar.hidden = editing; });
  alt.querySelectorAll('.diagram-edit-tools').forEach(toolbar => { toolbar.hidden = !editing; toolbar.querySelectorAll('button').forEach(button => { button.disabled = !allowed() || (button.hasAttribute('data-diagram-save') && !active().dirty); }); });
  $('mode-edit').title = editableFormats.has(currentFormat) ? (['readonly','loading'].includes(scene()) ? '当前无写权限' : '编辑当前文件') : '此格式当前仅支持查看';
  $('mode-edit').disabled = !editableFormats.has(currentFormat) || ['readonly','loading'].includes(scene());
  $('mode-notice').hidden = true;
  for(const [id, selected] of [['mode-read', !editing], ['mode-edit', editing]]) {
    $(id).setAttribute('aria-selected', String(selected)); $(id).tabIndex = selected ? 0 : -1;
  }
  $('scroll').setAttribute('aria-labelledby', editing ? 'mode-edit' : 'mode-read');
  $('selection-toolbar').hidden = true;
  $('insert-menu').hidden = true;
}
function setDirty() {
  if(!allowed()) return;
  const m = active(); m.html = ['markdown','html'].includes(currentFormat) ? editor.innerHTML : $('alt-preview').innerHTML; m.generation++; m.dirty = true;
  if(['mind','flow'].includes(currentFormat)) { m.state = '有未保存的修改'; $('alt-preview').querySelector('[data-diagram-save]').disabled = false; status(m); return; }
  m.state = !m.named ? '待确认文件名' : m.conflict ? '保存冲突 · 内容已保留' : m.failure ? '保存失败 · 内容已保留' : '自动保存待处理'; status(m);
  clearTimeout(m.timer); if(!composing && !m.failure && !m.conflict) m.timer = setTimeout(() => save(m),900);
}
function save(m) {
  clearTimeout(m.timer); if(!m.dirty || m.saving || composing || !m.named || m.conflict || m.failure) return;
  const snapshot = m.html, generation = m.generation;
  m.saving = true; m.state = '正在自动保存…'; status(m);
  setTimeout(() => {
    m.saving = false; m.baseline = snapshot;
    if(m.generation === generation) { m.dirty = false; m.state = '已自动保存'; }
    else { m.state = '自动保存待处理'; m.timer = setTimeout(() => save(m),900); }
    status(m); // Never replace editable DOM, focus, selection or undo on completion.
  },250);
}
function flush() { if(models.has(current) && !['mind','flow'].includes(currentFormat)) save(active()); }
function show() {
  const m = active(); range = null; slashRange = null;
  const documentEditor = ['markdown','html'].includes(currentFormat);
  editor.innerHTML = m.html; editor.hidden = !documentEditor || scene() === 'loading'; $('loading').hidden = scene() !== 'loading';
  $('alt-preview').hidden = documentEditor || scene() === 'loading';
  $('filename').textContent = m.name; $('filename').hidden = !m.named; $('name-input').hidden = m.named;
  $('name-input').value = ''; $('notice').hidden = true; $('compare-dialog').hidden = true;
  $('format').value = currentFormat;
  if(!documentEditor) renderAlternate();
  if(m.failure) notice('自动保存失败，当前内容已保留。', [['重试', () => { m.failure = false; $('notice').hidden = true; save(m); }]]);
  if(m.conflict) notice('原件已被其他应用修改，自动保存已暂停，当前草稿已保留。', [['比较版本', () => { $('compare-dialog').hidden = false; $('close-compare').focus(); }]]);
  if(scene() === 'readonly' && editableFormats.has(currentFormat)) notice('原件无写权限，可以阅读正文。');
  mode(editing); toc(); status(m); $('scroll').scrollTop = 0;
}
function render() {
  models.forEach(m => clearTimeout(m.timer)); models.clear(); currentFormat = $('format').value; current = currentFormat; editing = ['new','failed','conflict'].includes(scene()) && editableFormats.has(currentFormat);
  let html = ['empty','new'].includes(scene()) ? '' : initial;
  if(scene() === 'protected') html += '<div class="protected-block" contenteditable="false"><div class="protected-label">扩展语法 · 原样保留</div><code>自定义指令与复杂 HTML 块</code></div>';
  if(scene() === 'outline-long') html += Array.from({length:32},(_,i)=>`<h2>能力说明 ${i + 1}</h2><p>这是用于检查目录与正文各自滚动的合成段落。</p>${i % 4 === 0 ? `<h3>能力说明 ${i + 1} · 子项</h3><p>三级标题用于检查目录层级缩进与折叠。</p>` : ''}`).join('');
  models.set('markdown',model('markdown',formatNames.markdown,html));
  models.set('html',model('html',formatNames.html,html.replace('产品计划','产品介绍').replace('.md','')));
  const mindModel=model('mind',formatNames.mind,''); mindModel.state='已保存'; models.set('mind',mindModel);
  const flowModel=model('flow',formatNames.flow,''); flowModel.state='已保存'; models.set('flow',flowModel);
  for(const format of ['csv',...pagedFormats,'image','text','zip','drawio','binary']) models.set(format,model(format,formatNames[format],''));
  const m = active();
  if(scene() === 'new') { m.named = false; m.name = '未命名'; m.state = '待确认文件名'; }
  if(scene() === 'failed') { m.failure = true; m.dirty = true; m.state = '保存失败 · 内容已保留'; }
  if(scene() === 'conflict') { m.conflict = true; m.dirty = true; m.state = '保存冲突 · 内容已保留'; m.html = m.html.replace('待安排','今天开始'); }
  if(scene() === 'readonly') m.state = '只读'; if(scene() === 'loading') m.state = '读取中';
  show(); document.querySelectorAll('[data-format]').forEach(b => b.classList.toggle('selected',b.dataset.format === currentFormat));
  if(scene() === 'new') $('name-input').focus();
}
function renderAlternate() {
  const alt = $('alt-preview');
  if(['mind','flow'].includes(currentFormat) && active().html) {
    alt.innerHTML = active().html;
    alt.querySelectorAll('[contenteditable]').forEach(node => { node.contentEditable = String(allowed()); node.oninput = () => setDirty(); });
    alt.querySelectorAll('.diagram-edit-tools button').forEach(button => { button.disabled = !allowed(); });
    const saveButton = alt.querySelector('[data-diagram-save]');
    if(saveButton) { saveButton.disabled = !allowed() || !active().dirty; saveButton.onclick = () => saveDiagram(); }
    return;
  }
  const readonly = !editableFormats.has(currentFormat) || !allowed();
  const canvasNames = currentFormat === 'mind' ? [['中心主题','根主题'],['目标','用户价值'],['设计','内容结构'],['交付','验证方式']] : [['读取变更','步骤'],['执行检查','步骤'],['全部通过？','判断'],['准备发布','结束']];
  if(['mind','flow'].includes(currentFormat)) {
    alt.innerHTML = `<section class="diagram-preview ${currentFormat}" aria-label="${currentFormat === 'mind' ? '脑图画布' : '流程图画布'}"><div class="diagram-tools diagram-read-tools"><button type="button">−</button><button type="button">适合窗口</button><button type="button">＋</button></div><div class="diagram-tools diagram-edit-tools"><button type="button">${currentFormat === 'mind' ? '＋ 添加主题' : '＋ 添加节点'}</button>${currentFormat === 'flow' ? '<button type="button">＋ 连线</button>' : '<button type="button">布局</button>'}<button type="button">撤销</button><button type="button">重做</button><button type="button">属性</button><button type="button" data-diagram-save>保存</button></div><div class="diagram-canvas">${canvasNames.map((item,i)=>`<div class="diagram-node ${i===0?'root':''}" contenteditable="true" role="textbox" aria-label="节点文字">${item[0]}<small>${item[1]}</small></div>`).join('')}</div><div class="format-caption">${currentFormat === 'mind' ? '分支层级与文字可直接调整 · 源文件：.mind.json' : '节点、判断与连线可直接调整 · 源文件：.flow.json'}</div></section>`;
    alt.querySelectorAll('.diagram-edit-tools button').forEach(button => { button.disabled = !allowed(); });
    alt.querySelectorAll('[contenteditable="true"]').forEach(node => { node.contentEditable = String(allowed()); node.oninput = () => setDirty(); });
    alt.querySelector('[data-diagram-save]').onclick = () => saveDiagram();
  } else if(currentFormat === 'csv') {
    const headers=['项目','状态','负责人','备注'];
    alt.innerHTML=`<section class="format-preview csv-preview" aria-label="CSV表格只读预览"><div class="read-only-chip">只读表格 · 原件不变</div><table><thead><tr><th>#</th>${headers.map(v=>`<th>${v}</th>`).join('')}</tr></thead><tbody>${Array.from({length:12},(_,i)=>`<tr><th>${i+1}</th><td>事项 ${i+1}</td><td>${i%2?'待检查':'已完成'}</td><td>团队 ${i%3+1}</td><td>原始单元格文本 · ${i+1}</td></tr>`).join('')}</tbody></table><p class="format-caption">CSV／TSV保持字符串读取；分页和分隔符操作留在查看工具条。</p></section>`;
  } else if(pagedFormats.includes(currentFormat)) {
    const titles = {office:['一、产品定位','二、核心能力','三、技术架构'],slides:['栖造 NestCraft',null,'为什么需要它'],sheets:['能力地图',null,'统计'],pdf:['开始使用','导入本地文件','管理知识库']}[currentFormat];
    const extra = scene() === 'outline-long' ? Array.from({length:32},(_,i)=>`<h2 data-outline-target>能力说明 ${i + 1}</h2><p>这是用于检查目录与正文各自滚动的合成段落。</p>${i % 4 === 0 ? `<h3 data-outline-target>能力说明 ${i + 1} · 子项</h3><p>三级标题用于检查目录层级缩进与折叠。</p>` : ''}`).join('') : '';
    alt.innerHTML=`<section class="format-preview paper-preview"><article class="paper-sheet"><h1 data-outline-target>${titles[0]}</h1><p>多页内容沿纵向连续排列。点击右侧目录，可直接定位到对应内容。</p>${titles[1]?`<h2 data-outline-target>${titles[1]}</h2>`:''}<p>正文按原件页序连续排列，页面之间保留清晰间隔。</p><table><tr><th>项目</th><th>说明</th></tr><tr><td>查看方式</td><td>连续阅读</td></tr></table></article><div class="continuous-page-number">第 1 页</div><article class="paper-sheet"><h1 data-outline-target>${titles[2]}</h1><p>继续向下滚动即可阅读后续内容。</p>${extra}</article><div class="continuous-page-number">第 2 页</div></section>`;
  } else if(currentFormat === 'image') {
    alt.innerHTML='<section class="format-preview image-preview"><div class="image-art"><svg viewBox="0 0 720 420" role="img" aria-label="合成流程截图"><rect width="720" height="420" rx="8" fill="#edf3ff"/><circle cx="360" cy="200" r="74" fill="#fff" stroke="#5680e8" stroke-width="3"/><path d="M150 200H280M440 200H570" stroke="#5680e8" stroke-width="4"/><rect x="60" y="170" width="90" height="60" rx="8" fill="#fff" stroke="#9baacb"/><rect x="570" y="170" width="90" height="60" rx="8" fill="#fff" stroke="#9baacb"/><text x="325" y="206">流程截图</text><text x="74" y="205">开始</text><text x="583" y="205">完成</text></svg></div><p class="format-caption">图片放大、缩小、平移；编辑原图不在此预览器内。</p></section>';
  } else if(currentFormat === 'text') {
    alt.innerHTML='<section class="format-preview source-preview"><div class="read-only-chip">原文 · 只读</div><pre><code>name: NestCraft\nlocal: true\nknowledge:\n  formats:\n    - markdown\n    - csv\n    - office</code></pre><p class="format-caption">代码与配置保留等宽文本阅读；当前 Reader 未接入源码编辑模式。</p></section>';
  } else if(currentFormat === 'zip') {
    alt.innerHTML='<section class="format-preview archive-preview"><div class="archive-list"><b>压缩包目录 · 只读</b><button>📄　说明.txt <small>3.1 KB</small></button><button>▦　数据.csv <small>12 KB</small></button><button>▧　示意图.png <small>85 KB</small></button><button>≡　配置.yaml <small>1.4 KB</small></button><p class="format-caption">选中条目在右侧查看，不解压写回压缩包。</p></div><div class="archive-content">从目录中选择文件查看</div></section>';
    alt.querySelectorAll('.archive-list button').forEach(button=>button.onclick=()=>{alt.querySelector('.archive-content').textContent=button.textContent.trim()+'\n\n这是压缩包内的只读合成样例。';});
  } else if(currentFormat === 'drawio') {
    alt.innerHTML='<section class="format-preview drawio-preview"><svg viewBox="0 0 800 460" role="img" aria-label="Draw.io只读画布"><path d="M250 220H540" stroke="#7794ca" stroke-width="3"/><path d="m530 212 12 8-12 8" fill="none" stroke="#7794ca" stroke-width="3"/><rect x="100" y="185" width="150" height="70" rx="8" fill="#eef4ff" stroke="#6887c7"/><rect x="540" y="185" width="160" height="70" rx="8" fill="#eef4ff" stroke="#6887c7"/><text x="125" y="226">提交申请</text><text x="575" y="226">审批通过</text></svg><p class="format-caption">原生文件只读查看。可编辑绘图使用知识库原生脑图／流程图文件。</p></section>';
  } else if(currentFormat === 'binary') {
    alt.innerHTML='<section class="format-preview source-preview"><div class="read-only-chip">未知格式 · 源字节</div><pre><code>00000000  4e 65 73 74 43 72 61 66 74 00 01 02 03 04 05 06  NestCraft.......\n00000010  2a 6b 62 2d 73 61 6d 70 6c 65 00 7f 80 9a a0 ff  *kb-sample......</code></pre><p class="format-caption">偏移、HEX 与 ASCII 为只读源字节，不代表专用格式解析。</p></section>';
  }
  alt.querySelectorAll('[contenteditable="true"]').forEach(node=>{node.contentEditable=String(allowed());node.oninput=()=>setDirty();});
}
function saveDiagram() { const m = active(); if(!allowed() || !m.dirty) return; m.baseline = m.html; m.dirty = false; m.state = '已保存到知识库'; renderAlternate(); mode(editing); status(m); }
function command(cmd,value) { if(!allowed()) return; restore(); document.execCommand(cmd,false,value); remember(); setDirty(); toc(); }
document.querySelectorAll('[data-command]').forEach(b => { b.onpointerdown = e => e.preventDefault(); b.onclick = () => command(b.dataset.command); });
$('block').onchange = e => command('formatBlock',e.target.value); $('block').onpointerdown = remember;
$('quote').onpointerdown = e => e.preventDefault(); $('quote').onclick = () => command('formatBlock','blockquote');
const inserts = {heading:'<h2>新标题</h2><p><br></p>',list:'<ul><li>列表内容</li></ul>',task:'<ul class="task"><li><input type="checkbox" aria-label="待办事项"><span>待办事项</span></li></ul>',quote:'<blockquote><p>引用内容</p></blockquote>',table:'<div class="table-wrap"><table><tbody><tr><th>列 1</th><th>列 2</th></tr><tr><td>内容</td><td>内容</td></tr></tbody></table></div><p><br></p>',code:'<pre><code>代码内容</code></pre><p><br></p>',divider:'<hr><p><br></p>'};
$('insert').onpointerdown = e => { e.preventDefault(); remember(); };
$('insert').onclick = () => { if(!allowed()) return; $('insert-menu').hidden = !$('insert-menu').hidden; $('insert').setAttribute('aria-expanded', String(!$('insert-menu').hidden)); };
document.querySelectorAll('[data-insert]').forEach(b => { b.onpointerdown = e => e.preventDefault(); b.onclick = () => { if(slashRange && editor.contains(slashRange.startContainer)) range = slashRange; command('insertHTML',inserts[b.dataset.insert]); slashRange = null; $('insert-menu').hidden = true; }; });
editor.oninput = () => { setDirty(); toc(); };
editor.onchange = e => { if(e.target.type === 'checkbox') { e.target.toggleAttribute('checked',e.target.checked); setDirty(); } };
editor.addEventListener('compositionstart', () => { composing = true; clearTimeout(active().timer); });
editor.addEventListener('compositionend', () => { composing = false; setDirty(); });
editor.addEventListener('focusout', () => { if(!composing) flush(); });
editor.onkeyup = e => { remember(); if(e.key === '/' && allowed() && range && range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) { slashRange = range.cloneRange(); slashRange.setStart(range.startContainer,range.startOffset - 1); $('insert-menu').hidden = false; } else if(e.key === 'Escape') { $('insert-menu').hidden = true; $('selection-toolbar').hidden = true; slashRange = null; } };
editor.onpointerup = () => { if(!remember() || getSelection().isCollapsed || !allowed()) { $('selection-toolbar').hidden = true; return; } const rect = range.getBoundingClientRect(), bar = $('selection-toolbar'); bar.style.top = Math.max(8,rect.top - 44) + 'px'; bar.style.left = Math.min(innerWidth - 130,Math.max(8,rect.left)) + 'px'; bar.hidden = false; };
document.addEventListener('selectionchange', () => { remember(); });
editor.onpaste = e => { if(!allowed()) return; e.preventDefault(); document.execCommand('insertText',false,e.clipboardData.getData('text/plain')); setDirty(); };
$('mode-read').onclick = () => mode(false);
$('mode-edit').onclick = () => mode(true);
document.querySelector('.mode-tabs').onkeydown = e => {
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
  e.preventDefault();
  const tabs = [$('mode-read'), $('mode-edit')].filter(tab => !tab.disabled);
  const index = tabs.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
  tabs[next].focus(); tabs[next].click();
};
document.addEventListener('keydown',e => { if((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); flush(); } if(e.key === 'Escape') { $('insert-menu').hidden = true; $('selection-toolbar').hidden = true; $('compare-dialog').hidden = true; } });
$('close-compare').onclick = () => { $('compare-dialog').hidden = true; editor.focus(); };
function switchFormat(format) {
  flush(); currentFormat = format; current = format; editing = false;
  $('scene').value = 'normal'; range = null; show();
  document.querySelectorAll('[data-format]').forEach(file => file.classList.toggle('selected',file.dataset.format === format));
}
document.querySelectorAll('[data-format]').forEach(b => b.onclick = () => switchFormat(b.dataset.format));
$('format').onchange = () => { window.knowledgeDesign?.openDocument(); switchFormat($('format').value); };
function confirmName() {
  const m = active(); if(m.named) return;
  let name = $('name-input').value.trim();
  if(!name || /[\\/:*?"<>|]/.test(name) || /[. ]$/.test(name)) { notice('请输入完整、合法的文件名。正文草稿已保留。'); return; }
  if(!/\.md$/i.test(name)) name += '.md';
  if([...models.values()].some(v => v.id !== m.id && v.name.toLowerCase() === name.toLowerCase())) { notice('同名文件已存在，请换一个文件名。正文草稿已保留。'); return; }
  m.name = name; m.named = true; $('filename').textContent = name; $('filename').hidden = false; $('name-input').hidden = true; $('notice').hidden = true;
  // Synthetic create-only confirmation; no file is created by this design.
  m.dirty = true; m.state = '自动保存待处理'; status(m); save(m);
}
$('name-input').onkeydown = e => { if(e.key === 'Enter') { e.preventDefault(); confirmName(); } }; $('name-input').onblur = () => { if($('name-input').value.trim()) confirmName(); };
$('new-file').onclick = () => { flush(); currentFormat = 'markdown'; current = 'new-' + models.size; const m = model(current,'未命名',''); m.named = false; m.state = '待确认文件名'; models.set(current,m); $('scene').value = 'new'; editing = true; show(); $('name-input').focus(); };
$('scene').onchange = render; $('theme').onclick = () => document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
$('tree-toggle').onclick = () => document.querySelector('.shell').classList.toggle('show-files');
$('toc-toggle').onclick = () => document.querySelector('.shell').classList.toggle('show-toc');
// Existing document actions, demonstrated in memory to validate the shared header.
const more = document.createElement('div'); more.className = 'more-wrap';
more.innerHTML = '<button id="document-more" class="icon" aria-label="文档更多" aria-expanded="false">⋯</button><div id="document-menu" class="menu" role="menu" aria-label="文档操作" hidden><button role="menuitem" id="design-download">下载原件</button><button role="menuitem" id="design-reference">引用</button></div>';
$('toc-toggle').before(more);
$('document-more').onclick = () => { $('document-menu').hidden = !$('document-menu').hidden; $('document-more').setAttribute('aria-expanded',String(!$('document-menu').hidden)); };
const closeDocumentMenu = () => { $('document-menu').hidden = true; $('document-more').setAttribute('aria-expanded','false'); };
$('design-download').onclick = closeDocumentMenu;
$('design-reference').onclick = closeDocumentMenu;
document.addEventListener('pointerdown', e=>{if(!more.contains(e.target))closeDocumentMenu();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDocumentMenu();});
window.inlineDesign = {appendLong() { editor.innerHTML += '<h2>长文滚动样例</h2>' + Array.from({length:70},(_,i) => '<p>记录 ' + (i+1) + '：在同一张文档里持续编辑，滚动时保留草稿、光标与选区。</p>').join(''); active().html = editor.innerHTML; toc(); }, reset:render, inspect() { const m = active(); return {id:m.id,format:currentFormat,dirty:m.dirty,editing,html:m.html,baseline:m.baseline,state:m.state,composing,editEnabled:!$('mode-edit').disabled}; }};
render();
