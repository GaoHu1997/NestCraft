/* UI-CR155-v2.3 · 普通 exec 节点受控终端 partial；仅内存合成，零 IPC/目录读取/安装。 */
(() => {
  'use strict';
  const query = new URLSearchParams(location.search);
  const scene = query.get('scene') || '';
  const states = ['unconfigured','selected','loading','empty','error','invalid','readonly','plan','reverse','no-program','no-register'];
  const terminalVariant = scene.replace(/^cr155-terminal-?/,'');
  const terminalParts = terminalVariant.split('-');
  const requested = query.get('terminalState') || states.find(state => terminalVariant === state || terminalVariant.startsWith(state+'-'));
  const initial = states.includes(requested) ? requested : 'unconfigured';
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const models = new WeakMap();
  // 来源为本包固定合成目录，绝非真实安装/运行或仓库业务正文的“真实夹具”。
  const installations = [
    {id:'verifier-demo-01',version:'Codex 0.166.0',valid:true,label:'已登记环境 01',hash:'8d264a102d85dc665d84ac9205339e6da5cab916940c756c51cecebb9463b50a0',blockers:[]},
    {id:'verifier-demo-02',version:'Codex 0.165.0',valid:false,label:'已登记环境 02',hash:'c5efcae8d9283f61b70225d61f1490629b09863d7216b811f1909c439dd7d388',blockers:['固定版本／签名 hash 不匹配，旁置 runner 校验未通过']}
  ];
  const programs = [
    {id:'program-node-01',alias:'node',label:'Node.js',program:'C:\\DesignDemo\\approved-programs\\node.exe',file:'node.exe',valid:true,hash:'1ec79855725eb0a9a8cfd983d2e0d3494dc3b8b910af6df6f6cbfd91d412eaf9'},
    {id:'program-git-01',alias:'git',label:'Git',program:'C:\\DesignDemo\\approved-programs\\git.exe',file:'git.exe',valid:true,hash:'544a0e45e44a45449d273e1c3c10d77dab8f70f52489cfb66a3e455c1a8aa8ae'},
    {id:'program-dotnet-01',alias:'dotnet',label:'.NET / dotnet',program:'C:\\DesignDemo\\approved-programs\\dotnet.exe',file:'dotnet.exe',valid:true,hash:'70742d758e5a2bfba9a898022a5750ed7789f86ccfca70894005a62e0145ee41d4'},
    {id:'program-old-01',alias:'node_old',label:'Node.js 旧标识',program:'C:\\DesignDemo\\approved-programs\\old-node.exe',file:'old-node.exe',valid:false,hash:'578bf77dfd1d050485a2252d02fe1f8caa60893c138d41552ecb48f936c22e63b',blocker:'宿主批准标识已失效，不能选择'}
  ];
  function model(drawer) {
    if (!models.has(drawer)) {
      const permission = drawer.querySelector('select[data-field="permission"]');
      const permissionOptions = ['default','auto','agent','full','plan','readonly','readOnly'];
      const chosenPermission = permissionOptions.includes(query.get('permission')) ? query.get('permission') : terminalParts.find(part => permissionOptions.includes(part)) || (initial === 'plan' ? 'plan' : 'default');
      const option = [...(permission?.options || [])].find(item => item.value === chosenPermission || item.textContent === ({default:'默认模式',auto:'自动审核',agent:'代理模式',full:'完全访问',plan:'规划模式'}[chosenPermission]));
      if (option) { permission.value = option.value; permission.dataset.cr155PermissionId = chosenPermission; }
      models.set(drawer,{
        state:initial, permission:chosenPermission, canRegister:!['readonly','no-register'].includes(initial), selectedInstallationId:['selected','no-program','error','readonly','no-register'].includes(initial) ? 'verifier-demo-01' : initial === 'invalid' ? 'verifier-demo-02' : '',
        trustedPrograms:['selected','error','invalid','readonly','no-register'].includes(initial) ? [programs[0].program] : [], installations:initial === 'empty' ? [] : installations.map(item => ({...item})),
        registering:false, confirming:false, message:''
      });
    }
    return models.get(drawer);
  }
  function locked(value) { return ['readonly','plan','reverse'].includes(value.state) || ['plan','readOnly','readonly'].includes(value.permission); }
  function current(value) { return value.installations.find(item => item.id === value.selectedInstallationId); }
  function status(value) {
    if (value.state === 'loading') return '正在读取宿主已登记环境和已批准程序…';
    if (value.state === 'error') return '无法读取受控终端目录。原选择保留；重试读取不会安装或执行。';
    if (value.state === 'reverse') return '逆向／受限材料节点不开放受控终端，不扩大冻结材料权限。';
    if (value.state === 'readonly') return '当前受控终端配置只读，不能更改环境或程序，也不能登记。';
    if (value.state === 'plan' || ['plan','readonly','readOnly'].includes(value.permission)) return '规划／只读权限不开放受控终端，不展示为可运行能力。';
    if (!value.installations.length) return '没有已登记的可信环境。请由可信主窗口选择已安装 helper 目录完成登记；不自动信任。';
    if (!value.selectedInstallationId) return '请手动选择已登记环境；未选择不开放受控终端，不自动使用第一项。';
    if (!current(value)?.valid) return '所选环境已失效，原选择保留；请重新读取或登记合格环境，不静默替换。';
    if (!value.trustedPrograms.length) return '环境已选择；还需从宿主已批准程序中选择至少一项，模型不能自填路径。';
    return '已选择环境和程序；仍须在每次启动时重新校验身份、配置、网络策略与期限，不保证命令一定可用。';
  }
  function view(value) {
    const disabled = locked(value) || ['loading','error'].includes(value.state);
    const selected = current(value);
    const ready = !!selected?.valid && !disabled;
    const network = value.permission === 'full' ? 'Allowed' : 'Disabled';
    const badge = locked(value) ? '已禁用' : ready && value.trustedPrograms.length ? '已选择' : selected && !selected.valid ? '已失效' : '待配置';
    return `<header class="cr155-terminal-head"><h3>受控终端／构建</h3><span class="badge">${badge}</span></header>
      <p class="cr155-terminal-status ${['error','invalid'].includes(value.state) ? 'cr155-terminal-error' : ''}" role="status">${status(value)}</p>
      <div class="field"><label for="cr155-terminal-installation">已登记的可信环境</label><select id="cr155-terminal-installation" data-cr155-terminal="installation" ${disabled ? 'disabled' : ''}><option value="">请选择环境（不默认信任）</option>${value.installations.map(item => `<option value="${item.id}" ${item.id === value.selectedInstallationId ? 'selected' : ''} ${!item.valid && item.id !== value.selectedInstallationId ? 'disabled' : ''}>${item.label} · ${item.version} · ${item.valid ? '可用' : '已失效'}</option>`).join('')}</select>
        ${selected ? `<div class="cr155-terminal-installation"><code>${selected.id}</code><span>${selected.version} · ${selected.valid ? '固定签名／版本与旁置 runner 已核验（合成）' : esc(selected.blockers.join('；'))}</span><details><summary>核对环境标识</summary><code>SHA-256 ${selected.hash}</code><p>不展示安装根目录或凭据；登记来自可信 main 用户选择，不接受工具 JSON／模型提交。</p></details></div>` : ''}
        <div class="cr155-terminal-actions"><button data-cr155-terminal="retry" ${value.state === 'loading' || value.registering ? 'disabled' : ''}>重新读取</button><button data-cr155-terminal="register" ${disabled || value.registering || !value.canRegister ? 'disabled' : ''}>${value.registering ? '登记中…' : '登记环境…'}</button></div>
        ${!value.canRegister && value.state !== 'readonly' ? '<small>当前非主窗口只能选择已登记环境；登记必须回到可信主窗口。</small>' : ''}
      </div>
      ${value.confirming ? `<div class="cr155-terminal-register" role="group" aria-label="可信主窗口登记演示"><b>选择已安装 helper 目录</b><p>正式软件仅由可信主窗口打开系统目录选择器，再核验固定签名、版本 hash 与应用旁置 runner。此演示不打开目录、不读取文件、不安装。</p><p>合成目录候选：helper-demo-03</p><div class="cr155-terminal-actions"><button class="primary" data-cr155-terminal="confirm">确认登记（演示）</button><button data-cr155-terminal="cancel">取消</button></div></div>` : ''}
      <div class="field"><span class="field-label" id="cr155-terminal-program-label">宿主发现并校验的程序</span><div class="cr155-terminal-programs" role="group" aria-labelledby="cr155-terminal-program-label">${programs.map(item => `<label class="cr155-terminal-program"><input type="checkbox" data-cr155-terminal="program" data-program-id="${item.id}" data-program-alias="${item.alias}" ${value.trustedPrograms.includes(item.program) ? 'checked' : ''} ${!ready || !item.valid ? 'disabled' : ''}><span><b>${item.label}</b><small>${item.file} · ${item.valid ? '宿主已校验' : esc(item.blocker)}</small><code>${item.alias} / ${item.hash.slice(0,16)}…</code><details><summary>核对完整程序标识</summary><code>SHA-256 ${item.hash}</code><p>宿主发现并校验的绝对 program 仅在宿主内部；界面展示alias/label/identity.sha256，用户仅选择，不填写路径或凭据。</p></details></span></label>`).join('')}</div><small class="cr155-terminal-shell-policy">PowerShell / cmd：本轮不开放（shellAllowed=false），没有选择入口。常规构建／测试程序选择不放宽安装或网络信任。</small></div>
      <div class="field"><label for="cr155-terminal-cwd">工作目录（固定）</label><input id="cr155-terminal-cwd" readonly value="node.root · 当前项目根目录"><small>由宿主从项目 rootUri 解析；不能编辑，不暴露绝对路径。</small></div>
      <div class="field"><label for="cr155-terminal-network">网络策略（继承权限）</label><input id="cr155-terminal-network" readonly value="${network} · ${esc(value.permission)}"><small>只有 full 继承 Allowed，其它均为 Disabled。宿主不能证明策略生效时阻断；工具参数不能升级。</small></div>
      <p class="cr155-terminal-feedback" role="status">${value.registering ? '正在校验合成环境标识…' : esc(value.message)}</p>
      <p class="cr155-terminal-design-note">合成设计 · 选择只保存在本次内存草稿；Node 能力查询／可信登记 API 尚未接线，不写真实配置、不执行程序。</p>`;
  }
  function render(drawer, focus) {
    const section = drawer?.querySelector('.cr155-terminal-config');
    if (!section) return;
    section.innerHTML = view(model(drawer));
    if (focus) section.querySelector(focus)?.focus({preventScroll:true});
  }
  function mount() {
    const drawer = document.querySelector('.drawer');
    if (!drawer || drawer.querySelector('.cr155-terminal-config')) return;
    if (!(drawer.querySelector('.drawer-head small')?.textContent || '').includes('执行')) return;
    const body = drawer.querySelector('.drawer-body');
    if (!body) return;
    const section = document.createElement('section');
    section.className = 'cr155-terminal-config'; section.setAttribute('aria-label','受控终端配置');
    const field = body.querySelector('select[data-field="permission"]')?.closest('.field');
    if (field) field.after(section);
    else { const anchor = [...body.children].find(element => element.tagName === 'DETAILS' && element.querySelector('summary')?.textContent.includes('节点依赖')); if (anchor) anchor.before(section); else body.append(section); }
    render(drawer);
    if (scene.startsWith('cr155-terminal')) {
      const advanced = section.closest('details');
      if (advanced) advanced.open = true;
      section.scrollIntoView({block:'start'});
    }
  }
  document.addEventListener('change',event => {
    const control = event.target.closest('[data-cr155-terminal]');
    if (!control) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const drawer = control.closest('.drawer'); const value = model(drawer);
    if (locked(value)) return;
    if (control.dataset.cr155Terminal === 'installation') {
      value.selectedInstallationId = control.value; value.state = 'unconfigured';
      value.message = '已更新内存选择；旧运行／历史审批不会因此恢复。';
      render(drawer,'[data-cr155-terminal="installation"]');
    } else if (control.dataset.cr155Terminal === 'program') {
      const program = programs.find(item => item.id === control.dataset.programId);
      if (!current(value)?.valid || !program?.valid) return;
      value.trustedPrograms = control.checked ? [...new Set([...value.trustedPrograms,program.program])] : value.trustedPrograms.filter(item => item !== program.program);
      value.message = '已更新内存程序选择；仅影响新调用，旧批准不复活。';
      render(drawer,`[data-program-id="${program.id}"]`);
    }
  },true);
  document.addEventListener('click',event => {
    const button = event.target.closest('button[data-cr155-terminal]');
    if (!button) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (button.disabled) return;
    const drawer = button.closest('.drawer'); const value = model(drawer); const action = button.dataset.cr155Terminal;
    if (action === 'register' && value.canRegister && !locked(value)) value.confirming = true;
    if (action === 'cancel') value.confirming = false;
    if (action === 'confirm' && value.canRegister && value.confirming && !value.registering && !locked(value)) {
      value.confirming = false; value.registering = true; render(drawer);
      setTimeout(() => {
        if (!value.installations.some(item => item.id === 'verifier-demo-03')) value.installations.push({id:'verifier-demo-03',version:'Codex 0.166.0',valid:true,label:'已登记环境 03',hash:installations[0].hash,blockers:[]});
        value.state = 'unconfigured'; value.registering = false;
        value.message = '合成登记校验完成；请手动选择新环境，未自动信任或安装。'; render(drawer);
      },500); return;
    }
    if (action === 'retry') {
      value.state = 'loading'; value.message = ''; render(drawer);
      setTimeout(() => { value.state = initial === 'readonly' ? 'readonly' : initial === 'reverse' ? 'reverse' : initial === 'plan' ? 'plan' : 'unconfigured'; value.message = '已重新读取合成目录；原选择保留，无安装／程序执行。'; render(drawer); },400); return;
    }
    render(drawer);
  },true);
  // 既有 cr155.js 在 document capture 处理原权限字段；只在完成后读取，不修改它。
  window.addEventListener('change',event => {
    if (!event.target.matches?.('select[data-field="permission"]')) return;
    const drawer = event.target.closest('.drawer');
    setTimeout(() => {
      if (!drawer?.isConnected || !models.has(drawer)) return;
      const value = model(drawer); value.permission = drawer.querySelector('select[data-field="permission"]')?.dataset.cr155PermissionId || 'default';
      if (value.state === 'plan' && value.permission !== 'plan') value.state = 'unconfigured';
      value.message = '网络仅继承原权限选择；历史请求和旧配置不重放。'; render(drawer);
    },0);
  },true);
  const observer = new MutationObserver(mount);
  observer.observe(document.querySelector('#drawerHost'),{childList:true});
  mount();
  window.__cr155TerminalDesign = Object.freeze({version:'UI-CR155-v2.3',snapshot:() => {
    const drawer = document.querySelector('.drawer'); const value = drawer && models.get(drawer);
    return value ? {selectedInstallationId:value.selectedInstallationId,trustedPrograms:[...value.trustedPrograms],permission:value.permission,network:value.permission === 'full' ? 'Allowed' : 'Disabled',state:value.state,source:'固定合成内存设计'} : null;
  }});
  window.addEventListener('pagehide',() => observer.disconnect(),{once:true});
})();
