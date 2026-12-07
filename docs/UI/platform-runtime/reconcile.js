// UI-CR107-025-v3.3: deterministic demonstration with no application calls.
const reconcileStyle = document.createElement('style');
reconcileStyle.textContent = `
  main > .card > .row { min-width: 0; flex-wrap: wrap; }
  main > .card > .row > label { min-width: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  main > .card > .row select { max-width: 100%; }
  #reconcile-dialog { --reconcile-focus: #2b6cf6; }
  body.dark #reconcile-dialog { --reconcile-focus: #5b8dff; }
  #reconcile-dialog button { font-family: inherit; }
  #reconcile-close { font-weight: 400; border-radius: 6px; }
  #reconcile-dialog :focus-visible { outline: 2px solid var(--reconcile-focus); outline-offset: 1px; }
  #reconcile-dialog textarea { color: #20242c; background: #fff; }
  #reconcile-dialog .btn.primary:hover { background: #2b6cf6; border-color: #2b6cf6; color: #fff; }
  #reconcile-dialog .body, #reconcile-list { overscroll-behavior: contain; }
  body.dark #reconcile-dialog.is-scrolling, body.dark #reconcile-dialog .is-scrolling { scrollbar-color: #7d8794 transparent; }
  body.dark #reconcile-dialog.is-scrolling::-webkit-scrollbar-thumb, body.dark #reconcile-dialog .is-scrolling::-webkit-scrollbar-thumb { background-color: #7d8794; }
`;
document.head.append(reconcileStyle);
const section = document.createElement('section');
section.className = 'card';
section.innerHTML = `<h2>未知操作</h2><div class="row"><button class="btn" id="reconcile-open">操作对账</button><label>演示场景 <select id="reconcile-fixture"><option value="unknown">多条未知操作</option><option value="started">尚未停止</option><option value="empty">没有未知操作</option><option value="error">读取失败</option><option value="loading">查询中</option></select></label></div><dialog id="reconcile-dialog"><div class="head">操作对账<button aria-label="关闭" style="border:0;background:none;color:#86909c" id="reconcile-close">×</button></div><div class="body"><p>核对外部实际结果后记录依据。原未知事实保留，不自动重跑工具。</p><div id="reconcile-state" role="status"></div><div id="reconcile-list" style="max-height:50vh;overflow:auto;overflow-wrap:anywhere"></div></div></dialog>`;
document.querySelector('main').append(section);
const reconcileDialog = section.querySelector('#reconcile-dialog');
const reconcileList = section.querySelector('#reconcile-list');
const reconcileState = section.querySelector('#reconcile-state');
const fixtures = Array.from({length:5}, (_, n) => ({tool:'knowledge_create',turnId:`turn-demo-${n+1}`,operationHash:String(n+1).repeat(64),startedAt:Date.UTC(2026,10,27,2,0,n)}));
section.querySelector('#reconcile-close').onclick = () => reconcileDialog.close();
section.querySelector('#reconcile-open').onclick = () => {
  const state = section.querySelector('#reconcile-fixture').value;
  reconcileList.replaceChildren();
  reconcileState.textContent = {empty:'本会话没有未知操作。',error:'查询失败，请重新打开。',loading:'正在查询…'}[state] || '';
  if (state === 'unknown' || state === 'started') for (const row of fixtures) {
    const item = document.createElement('div');
    item.style.marginBottom = '16px';
    item.innerHTML = `<strong>${row.tool}</strong><p>${row.turnId}<br>${row.operationHash}<br>${new Date(row.startedAt).toLocaleString()}</p>`;
    if (state === 'started') item.insertAdjacentHTML('beforeend','<p>操作仍在收敛，暂不能记录对账。</p>');
    else {
      const form = document.createElement('div');
      form.innerHTML = '<label>核实依据<textarea rows="4" style="width:100%;box-sizing:border-box"></textarea></label><p><label><input type="checkbox"> 已核对外部结果，确认没有仍运行的操作</label></p><button class="btn primary" disabled>记录对账</button>';
      const note = form.querySelector('textarea'), checked = form.querySelector('input'), save = form.querySelector('button');
      const validate = () => { save.disabled = !checked.checked || note.value.trim().length < 8; };
      note.addEventListener('input', validate); checked.addEventListener('change', validate);
      save.onclick = () => {
        if (save.disabled) return;
        const evidence = document.createElement('p'); evidence.textContent = `已记录对账：${note.value.trim()}`;
        form.replaceWith(evidence);
      };
      item.append(form);
    }
    reconcileList.append(item);
  }
  reconcileDialog.showModal();
};
