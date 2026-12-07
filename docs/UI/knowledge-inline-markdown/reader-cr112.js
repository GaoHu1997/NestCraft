/* UI-CR112-v2: reader-only, synthetic design states. No IPC, network or file access. */
(() => {
  const $ = id => document.getElementById(id);
  const controls = document.createElement('label');
  controls.innerHTML = 'CR-112 <select id="cr112-scene"><option value="baseline">现行基线</option><option value="markdown">Markdown 图片与双链</option><option value="markdown-large">Markdown 长表格连续阅读</option><option value="image-failed">图片不可读取</option><option value="extensions">扩展块与普通正文</option><option value="office-large">Office 大文件内嵌阅读</option><option value="office-warming">Office 启动准备中</option><option value="office-start-failed">Office 启动失败与重试</option><option value="office-error">旧 Office 打开失败</option><option value="pdf-queued">PDF 短暂读取等待</option><option value="pdf-error">PDF 读取失败</option></select>';
  document.querySelector('.review').append(controls);
  const sample = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="160"><rect width="640" height="160" fill="#edf3ff"/><text x="34" y="85" fill="#456bad" font-size="24">合成知识图片 · CR-112</text></svg>');
  function documentScene(format) {
    $('format').value = format; $('scene').value = 'normal';
    $('format').dispatchEvent(new Event('change', {bubbles:true}));
    window.knowledgeDesign.openDocument();
    document.querySelector('.shell').dataset.readerDesign = 'UI-CR112-v2';
  }
  function show(value) {
    if (value === 'baseline') { documentScene('markdown'); return; }
    if (value === 'office-scroll') {
      window.officeDesign.open('word');
      const host = document.querySelector('.oo-reading-body');
      host.innerHTML = '<div class="oo-engine-caption">UI-CR112-v3 · 内核滚动条：实际位移才显示，停止700ms隐藏，悬停不唤醒</div><div class="cr112-sdk-demo"><div class="cr112-sdk-viewport" tabindex="0"><article class="oo-paper"><h1>内核滚动交互</h1>' + Array.from({length:50},(_,i)=>`<p>记录 ${i+1}：滚动保持正文宽度、焦点、选区与编辑状态。</p>`).join('') + '</article></div><canvas class="cr112-sdk-bar" width="14" height="420" aria-hidden="true"></canvas></div>';
      const viewport=host.querySelector('.cr112-sdk-viewport'),bar=host.querySelector('canvas'),ctx=bar.getContext('2d');
      const draw=()=>{ctx.clearRect(0,0,14,420);ctx.fillStyle='#a4abb5';ctx.beginPath();ctx.roundRect(3,Math.round(viewport.scrollTop/(viewport.scrollHeight-viewport.clientHeight)*340),8,80,4);ctx.fill();};
      let timer,last=viewport.scrollTop;draw();
      viewport.addEventListener('scroll',()=>{if(last===viewport.scrollTop)return;last=viewport.scrollTop;draw();bar.style.opacity='1';clearTimeout(timer);timer=setTimeout(()=>bar.style.opacity='0',700);});
      return;
    }
    if (value === 'markdown-large') {
      documentScene('markdown');
      const rows = Array.from({length:180}, (_, i) => `<tr><td><code>Field${i+1}</code></td><td>C/100</td><td>中文字段 ${i+1}：完整保留业务说明、示例与引用。</td></tr>`).join('');
      const html = '<h1>协议字段说明</h1><p>长表格与正文保持连续排版；自动分批处理不切成源码页。</p><h2>控制人资料</h2><div class="cr112-table-scroll"><table><thead><tr><th>字段</th><th>类型／长度</th><th>意义、条件与例值</th></tr></thead><tbody>' + rows + '</tbody></table></div><h2>末尾说明</h2><p>全文结束：此处可由目录直接定位。</p>';
      editor.innerHTML = html; active().html = html; active().baseline = html; mode(false); toc();
      const tools = document.createElement('div'); tools.className = 'cr112-reading-tools';
      tools.innerHTML = '<button type="button" aria-pressed="true">阅读</button><button type="button" aria-pressed="false">原文</button><span>全文连续阅读</span>';
      editor.before(tools);
      const buttons = [...tools.querySelectorAll('button')];
      buttons.forEach((button, index) => button.onclick = () => {
        buttons.forEach((item, n) => item.setAttribute('aria-pressed', String(n === index)));
        if (index === 0) editor.innerHTML = html;
        else { editor.innerHTML = '<pre class="cr112-full-source"></pre>'; editor.querySelector('pre').textContent = '# 协议字段说明\n\n| 字段 | 类型／长度 | 意义、条件与例值 |\n|---|---|---|\n' + Array.from({length:180},(_,i)=>`| Field${i+1} | C/100 | 中文字段 ${i+1}：完整保留业务说明、示例与引用。 |`).join('\n') + '\n\n## 末尾说明\n全文结束'; }
      });
      return;
    }
    if (['markdown','image-failed','extensions'].includes(value)) {
      documentScene('markdown');
      const image = value === 'image-failed' ? '<span class="cr112-image-failure" contenteditable="false" role="status">图片暂不可读取 · sample.png</span>' : `<img class="cr112-inline-image" src="${sample}" alt="合成知识图片" contenteditable="false">`;
      editor.innerHTML = '<h1>Markdown 文档</h1><p>这段文字可以在排版中编辑，图片和链接保留在原来的位置。</p><p>图前文字 ' + image + ' 图后文字</p><p>参见 <a class="cr112-link" tabindex="0" title="相关说明.md">相关说明</a>；解析结果到达后同步为可打开的链接。</p>' + (value === 'extensions' ? '<div class="protected-block" contenteditable="false"><div class="protected-label">扩展语法 · 原样保留</div><pre>---\ntitle: 合成样例\n---</pre></div><p>受保护块前后的普通正文仍能编辑，原始扩展语法不因自动保存被改写。</p>' : '') + '<h2>继续阅读</h2>' + Array.from({length:24},(_,i)=>`<p>阅读记录 ${i+1}：滚动与阅读／编辑切换保持正文、光标和草稿。</p>`).join('');
      active().html = editor.innerHTML; active().baseline = editor.innerHTML; mode(false); toc();
      return;
    }
    if (value.startsWith('office')) {
      window.officeDesign.open(value === 'office-error' ? 'legacy' : 'word');
      const host = document.querySelector('.oo-reading-body');
      if (value === 'office-restricted') {
        $('filename').textContent = '含活动对象.docx';
        host.innerHTML = '<section class="oo-state" role="alert"><h2>无法打开文档</h2><p>UNSUPPORTED_RESTRICTED: 文档包含嵌入对象，当前不支持打开（部件：word/embeddings/oleObject1.bin）</p><button class="cr112-retry">重新打开文档</button> <button class="cr112-download">下载原件</button></section>';
        $('mode-edit').disabled = true;
        host.querySelector('.cr112-retry').onclick = () => show(value);
        host.querySelector('.cr112-download').onclick = () => { $('status').textContent = '设计演示 · 原件下载不实际执行'; };
        document.querySelector('.shell').dataset.readerDesign = 'UI-BUG022-v1';
        return;
      }
      if (value === 'office-large') {
        $('filename').textContent = '完整协议.docx';
        host.querySelector('.oo-engine-caption').textContent = 'ONLYOFFICE · 本机文档服务 · 大文件连续阅读示意，不设置应用文件大小门槛';
        return;
      }
      const warming = value === 'office-warming', failed = value === 'office-start-failed';
      host.innerHTML = `<section class="oo-state" role="${warming ? 'status' : 'alert'}"><h2>${warming ? '本机文档服务正在准备' : failed ? '本机文档服务启动失败' : 'ONLYOFFICE 无法打开此文件'}</h2><p>${warming ? '软件启动时已在后台准备，服务就绪后自动打开当前文档。' : failed ? '服务未能在启动期限内就绪。原件保留，请重新启动文档服务。' : '此旧格式未能由本机文档服务解析。原件保留，可重试或下载后查看。'}</p><p class="small muted">${warming ? '启动阶段：检查服务健康状态' : failed ? 'OFFICE_START_FAILED · 本机服务未就绪' : 'OFFICE_OPEN_FAILED'}</p><button class="cr112-retry">${warming ? '演示准备就绪' : failed ? '重新启动服务' : '重试'}</button><button class="cr112-download">下载原件</button></section>`;
      $('mode-edit').disabled = true; host.querySelector('.cr112-retry').onclick = () => show(value);
      if (warming || failed) host.querySelector('.cr112-retry').onclick = () => show('office-large');
      host.querySelector('.cr112-download').onclick = () => { $('status').textContent = '设计演示 · 原件下载不实际执行'; };
      return;
    }
    documentScene('pdf');
    if (value === 'pdf-queued') {
      $('alt-preview').innerHTML = '<section class="oo-state" role="status"><h2>正在读取 PDF…</h2><p>按需读取原件页面，阅读请求不会因其它知识任务占用而立即失败。</p><button id="cr112-pdf-resume">演示读取完成</button></section>';
      $('cr112-pdf-resume').onclick = () => documentScene('pdf'); return;
    }
    $('alt-preview').innerHTML = '<section class="oo-state" role="alert"><h2>PDF 读取失败</h2><p>原件保留。可重新读取或下载后使用本机应用查看。</p><p class="small muted">PDF_READ_FAILED · 读取原件</p><button id="cr112-pdf-retry">重试</button><button id="cr112-pdf-download">下载原件</button></section>';
    $('cr112-pdf-retry').onclick = () => { documentScene('pdf'); $('cr112-scene').value='baseline'; };
    $('cr112-pdf-download').onclick = () => { $('status').textContent='设计演示 · 原件下载不实际执行'; };
  }
  const render = value => { document.querySelectorAll('.cr112-reading-tools').forEach(node=>node.remove()); show(value); };
  $('cr112-scene').add(new Option('Office 内核滚动显隐','office-scroll'));
  $('cr112-scene').add(new Option('Office 具体受限部件（BUG-022）','office-restricted'));
  $('cr112-scene').onchange = e => render(e.target.value);
  window.cr112Design = {show:render};
})();
