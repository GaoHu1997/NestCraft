/* CR-143：仅连接当前可操作设计；旧任务资源和数据保留。 */
(() => {
  'use strict';
  const {store,D}=UI;
  function open(source){
    const project=D.projects.find(p=>p.id===(source?.project||store.projectId));
    const target=new URL('../仿真原型UI.html',location.href);
    target.searchParams.set('design','orchestration');
    target.searchParams.set('project',project?.id||store.projectId);
    target.searchParams.set('projectName',project?.name||'当前项目');
    target.searchParams.set('theme',store.theme);
    if(source){target.searchParams.set('source',source.id);target.searchParams.set('sourceKind',source.kind);target.searchParams.set('sourceName',source.title);target.searchParams.set('sourceDescription',source.summary||'');}
    location.href=target.href;
  }
  const oldTab=window.__actions['project-tab'];
  window.__actions['project-tab']=el=>el.dataset.tab==='tasks'?open():oldTab(el);
  const dispatch=el=>{const source=D.requirements.find(r=>r.id===el.dataset.id);if(source)open(source);else UI.toast('请选择要派发的需求');};
  window.__actions['req-dispatch']=dispatch;
  window.__actions.dispatch=dispatch;
})();
