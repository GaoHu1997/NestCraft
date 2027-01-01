/* 仅设计：工作台内沿用 CR-143 的项目导航与专业配置，聚焦后显示完整编辑器。 */
Object.assign(names,{human:'人工门',system:'系统步骤'});
Object.assign(namesByKind,{human:'scope',system:'flow'});
const ordinaryTask = n => ['task','review','output'].includes(n.kind);
const basic = renderInspector;
renderInspector = function(keep){
  basic(keep);
  const footer = document.querySelector('.inspector-foot .grow');
  if(selected.type==='node')footer.insertAdjacentHTML('beforebegin','<button class="text-link" id="advanced">更多设置</button>');
  const file = $('#addFile');
  if(file)file.insertAdjacentHTML('afterend','<p class="hint">支持本地 UTF-8 文本，每份最多 512 KB。保存后随流程冻结，模板不带入附件。</p>');
};
const projectFiles = ['需求说明.md','业务规则.json','验收清单.csv'];
function filesPreview(){
  modal('添加本地文件',`<p class="hint">从本机选择文本附件，或引用项目内文件。运行时按本次快照读取。</p><button class="drop-zone" id="pickLocal">${icon('upload')}选择本机文件</button><h4>项目文件</h4>${projectFiles.map(f=>`<label class="choice-row"><input type="checkbox" value="${f}">${f}</label>`).join('')}`,'<button data-close>取消</button><button id="applyLocal" class="primary">应用到草稿</button>');
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 switch(b.id){
  case 'advanced':more();break;
  case 'addFile':e.stopImmediatePropagation();filesPreview();break;
  case 'pickLocal':$('#modal').close();$('#filePicker').click();break;
  case 'applyLocal':{const list=[...document.querySelectorAll('.choice-row :checked')].map(el=>({name:el.value,size:1024}));if(list.length)mutate(()=>node(selected.id).files.push(...list));$('#modal').close();render();break;}
  case 'pauseSave':$('#modal').close();save();break;
  case 'focusMode':b.textContent=b.textContent==='展开画布'?'退出全屏':'展开画布';break;
 }
},true);
renderInspector();
if(scene==='local')filesPreview();
if(scene==='schedule'){mutate(()=>node('analyze').title='需求分析与判断');scheduleWarning();}
if(scene==='busy'){$('#save').textContent='保存中…';$('#saveState').textContent='保存中';$('#save').disabled=true;}
if(scene==='denied')modal('当前流程只读','<p>当前项目未授权执行。已有配置保留，可在设置中核对授权。</p>','<button data-close>关闭</button>');
function scheduleWarning(){modal('保存后将暂停定时执行','<p class="warning">当前流程已启用定时。保存新版本将暂停定时并清除下次触发时间，重新启用后才会按新版本执行。正在运行的任务不受影响。</p>','<button data-close autofocus>继续编辑</button><button class="primary" id="pauseSave">保存并暂停定时</button>');}
function more(){
 const n=node(selected.id);
 const tag={start:'触发方式、时区和并发',review:'评审成员、轮次和通过规则',gateway:'退回条件、责任节点和次数',end:'结束状态和交付',parallel:'分支名称与执行范围',join:'汇聚方式与执行器'}[n.kind]||'执行权限、资料和失败重试';
 modal('更多设置 · '+n.title,'<h4>'+tag+'</h4><p>专业设置沿用现行节点配置抽屉。完成后回到本节点，保存流程后生效。</p>','<button data-close class="primary">完成</button>');
}
