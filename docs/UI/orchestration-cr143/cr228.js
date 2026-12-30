window.TemplateFlowDesign = (() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const storageLabels = {session:'会话结果',file:'项目文件',managed:'运行受管产物',database:'平台数据库'};
  function seed(flow) {
    if (flow.nodes.some(n => Object.hasOwn(n, 'deliverables'))) return;
    flow.nodes.forEach(n => n.deliverables = []);
    const producer = flow.nodes.find(n => n.id === 'report') || flow.nodes.find(n => n.id === 'summary') || flow.nodes.find(n => n.id === 'verify');
    if (!producer) return;
    const name = producer.id === 'report' ? '重构设计输入报告' : producer.id === 'summary' ? '逆向结果汇总' : '验证报告';
    producer.deliverables.push({name,type:'报告',storage:'session',location:`本次运行 → ${producer.title} → 输出结果`,required:true});
  }
  function settings(editor) {
    const flow = editor.flow;
    return `<details class="tpl-flow-settings"><summary>模板设置 · 名称、说明与范围</summary><div class="tpl-flow-settings-body"><div class="field"><label for="flowTemplateName">模板名称</label><input id="flowTemplateName" data-template-field="name" maxlength="100" value="${esc(flow.name)}"></div><div class="field"><label for="flowTemplateDesc">模板说明</label><textarea id="flowTemplateDesc" data-template-field="description" maxlength="2000">${esc(flow.description)}</textarea></div><div class="field"><label for="flowTemplateScope">模板范围</label><select id="flowTemplateScope" data-template-field="scope" ${editor.mode==='edit'?'disabled':''}><option value="project" ${editor.scope==='project'?'selected':''}>项目模板</option><option value="global" ${editor.scope==='global'?'selected':''}>全局模板</option></select><small>编辑时范围锁定；复制默认当前项目。全局模板保存后影响所有项目的后续选择。</small></div></div></details>`;
  }
  function header(editor) {
    return `<header class="tpl-flow-head"><div class="tpl-flow-top"><button type="button" data-action="leave-template-flow">← 返回模板管理</button><span class="tpl-scope-tag ${editor.scope}" id="templateFlowScopeBadge">${editor.scope==='global'?'全局':'项目'}</span><span class="spacer"></span><button type="button" data-action="leave-template-flow">取消</button><button type="button" class="primary" data-action="commit-template-flow">${editor.mode==='copy'?'保存副本':'保存模板'}</button></div><h1>${editor.mode==='copy'?'复制模板 · 调整流程':'编辑模板流程'}</h1><p class="tpl-flow-name">${esc(editor.flow.name)}</p><p class="note">${editor.mode==='copy'?'副本尚未保存，原模板保持不变。':'仅编辑独立工作副本，点击保存后才更新模板。'} 不创建任务、不运行流程、不启用定时。<span id="templateFlowGlobalWarning" ${editor.scope==='global'?'':'hidden'}> 此模板由所有项目共享；保存影响后续选择，不回写已创建任务与历史运行。</span></p>${settings(editor)}<p id="templateFlowStatus" class="tpl-flow-status" role="status">${esc(editor.error || (editor.dirty?'流程有未保存修改':'可直接点击节点和连线调整流程'))}</p></header>`;
  }
  function outputFields(node) {
    const rows = node.deliverables || [];
    return `<section class="deliverable-editor" aria-label="最终交付物配置"><h3>最终交付物与位置</h3><p class="muted">只登记最终交付；上方输出仍可供下游内部交接。这里是预期位置，不代表已经生成。</p>${rows.map((d,i)=>`<div class="deliverable-config" data-deliverable-row="${i}"><div class="field"><label>产物名称</label><input data-deliverable-index="${i}" data-deliverable-field="name" aria-label="产物名称 ${i+1}" value="${esc(d.name)}"></div><div class="field-row"><div class="field"><label>产物类型</label><input data-deliverable-index="${i}" data-deliverable-field="type" aria-label="产物类型 ${i+1}" value="${esc(d.type)}"></div><div class="field"><label>存放方式</label><select data-deliverable-index="${i}" data-deliverable-field="storage" aria-label="存放方式 ${i+1}">${Object.entries(storageLabels).map(([v,l])=>`<option value="${v}" ${d.storage===v?'selected':''}>${l}</option>`).join('')}</select></div></div><div class="field"><label>目标位置</label><input data-deliverable-index="${i}" data-deliverable-field="location" aria-label="目标位置 ${i+1}" placeholder="相对文件路径、会话入口或库内实体定位" value="${esc(d.location)}"><small>项目文件以项目根目录为基准；不填本机私有绝对路径。会话结果不会因此自动写入文件。</small></div><div class="field"><label>交付属性</label><select data-deliverable-index="${i}" data-deliverable-field="purpose" aria-label="交付属性 ${i+1}"><option value="final" ${d.purpose!=='internal'?'selected':''}>最终交付</option><option value="internal" ${d.purpose==='internal'?'selected':''}>内部中间产物</option></select></div><label class="deliverable-required"><input type="checkbox" data-deliverable-index="${i}" data-deliverable-field="required" ${d.required?'checked':''}> 必需交付</label><button type="button" class="text-button danger" data-remove-deliverable="${i}">移除此项</button></div>`).join('')}<button type="button" data-action="add-deliverable">＋ 添加交付物</button>${rows.length?'':'<p class="muted">本节点未声明最终交付物。</p>'}</section>`;
  }
  function entries(flow) {
    return flow.nodes.flatMap(n => (n.deliverables||[]).map((d,i)=>({...d,producer:n.id,source:n.title,key:`${n.id}:${i}`})));
  }
  function validate(flow) {
    for (const d of entries(flow)) {
      if (!d.name?.trim() || !d.type?.trim() || !d.location?.trim()) return '请为每项最终交付物填写名称、类型和目标位置。';
      const location = d.location.trim();
      if (['file','managed'].includes(d.storage) && (/^(?:[a-z]:|[\\/]|[a-z][a-z\d+.-]*:)/i.test(location) || location.split(/[\\/]/).includes('..'))) return '产物位置须为允许范围内的相对路径，不得使用绝对路径或向上越界。';
    }
    return '';
  }
  function manifest(flow, run = null) {
    const all = entries(flow), rows = all.filter(d => d.purpose!=='internal'), internal = all.filter(d => d.purpose==='internal');
    const renderInternal = internal.length ? `<details class="intermediate-manifest"><summary>内部中间产物 · ${internal.length} 项</summary>${internal.map(d=>`<article class="manifest-item"><b>${esc(d.name)}</b><p>来源：${esc(d.source)}</p><p>预期位置：${esc(d.location||'位置未提供')}</p><p>仅用于流程交接，不计入最终交付。</p></article>`).join('')}</details>` : '';
    return `<section class="result-manifest" aria-label="${run?'本次运行产物':'预期产物清单'}"><h3>${run?'本次运行产物':'预期产物清单'} <small>${rows.length} 项</small></h3><p class="muted">${run?'仅按本次尝试回执展示；缺少回执或位置不能当作已生成。以下为合成运行演示。':'来自各产出节点的最终交付物；保存模板不会生成文件或报告。'}</p>${rows.length?rows.map(d=>{
      const receipt = run?.manifestReadState ? null : run?.deliverableReceipts?.[d.key];
      const status = run?.manifestReadState==='loading'?'正在读取产物回执…':run?.manifestReadState==='error'?'读取失败，生成状态未知':!run?'预期交付 · 尚未运行':!receipt?'待核实／无回执':receipt.status==='generated'?'已生成（演示）':receipt.status==='failed'?'生成失败':receipt.status==='not-applicable'&&receipt.reason?'不适用':receipt.status==='missing'?'未生成':'待核实';
      return `<article class="manifest-item" data-manifest-item="${esc(d.key)}"><header><b>${esc(d.name)}</b><span class="badge ${run&&receipt?.status==='failed'?'failed':''}">${status}</span></header><p>${esc(d.type)} · ${esc(storageLabels[d.storage]||d.storage)} · ${d.required?'必需':'可选'}</p><dl><dt>来源节点</dt><dd>${esc(d.source)}${run?` · 第 ${run.attempt||1} 次尝试`:''} <button type="button" class="text-button" data-deliverable-source="${esc(d.producer)}">定位</button></dd><dt>预期位置</dt><dd>${esc(d.location||'位置未提供')}</dd>${run?`<dt>实际位置</dt><dd>${esc(receipt?.location||'未提供')}</dd>${receipt?.reason?`<dt>说明</dt><dd>${esc(receipt.reason)}</dd>`:''}`:''}</dl></article>`;
    }).join(''):'<p class="note">暂无最终交付物；流程结束不代表已生成报告。</p>'}${renderInternal}${run?.manifestReadState==='error'?'<p role="alert" class="inline-error">产物回执读取失败（合成演示）。<button type="button" class="text-button" data-action="retry-result-manifest">重试读取</button></p>':''}</section>`;
  }
  return Object.freeze({seed,header,outputFields,manifest,validate,entries});
})();
