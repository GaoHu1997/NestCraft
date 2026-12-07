const view = document.getElementById('view');
const key = 'cr133-demo';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* 独立演示仍可操作 */ }
let page = 'plan', direction = saved.direction || 'forward', ready = false, consent = false;
let selected = false, state = saved.state || '';
const reverse = () => direction === 'reverse';
const steps = () => reverse() ? ['列出允许的产品源码', '按需取证与分析', '生成和核查需求候选', '返回人工审核与接纳'] : ['预检范围、源与验收义务', '选择 Story，核对依赖和验证方法', '确认工作包并冻结执行计划', '完成授权后启动'];
const list = entries => `<ol>${entries.map(item => `<li>${item}</li>`).join('')}</ol>`;
const save = () => { try { localStorage.setItem(key, JSON.stringify({direction,state})); } catch { /* 演示 */ } };
const kind = (value, label) => `<button data-direction="${value}" aria-pressed="${direction === value}">${label}</button>`;
function draw() {
  document.querySelectorAll('[data-page]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.page === page)));
  if (page === 'chat') { view.innerHTML = '<h2>会话历史</h2><input aria-label="搜索普通会话" placeholder="搜索普通会话"><div class="card" id="history">周报草稿讨论 · user-example</div>'; return; }
  const tabs = `<div class="row">${kind('forward',page === 'plan' ? '从需求编排' : '正向开发')}${kind('reverse',page === 'plan' ? '逆向编排' : '源码逆向')}${page === 'records' ? kind('flow','流程运行') : ''}</div>`;
  if (page === 'records') {
    view.innerHTML = `${tabs}<h2>派发记录</h2>${state ? `<button data-action="select">${reverse() ? 'system-demo' : 'agent-demo'} · ${state}</button>` : '<p class="dim">暂无运行</p>'}${selected && state ? `<article class="card"><h3>AI 执行过程</h3><p>尝试 1 · ${state}</p><div class="viewport" tabindex="0">${list([...steps(),'读取状态：已受理','模型输出：未采集','候选：等待人工审核'])}</div>${reverse() ? '<details><summary>源码读取记录</summary><div class="viewport" tabindex="0"><ol><li>src/example.ts · 第 4–20 行 · 读取 512 字节 · 已收到模型响应</li><li>源码清单 · 读取 192 字节 · 未发送</li></ol></div></details>' : ''}${reverse() ? '' : '<label>执行尝试 <select id="attempt"><option>尝试 2</option><option>尝试 1</option></select></label><p id="archive-state">本次尝试尚无已采集的会话内容。</p>'}<p class="row"><button data-action="plan">查看原计划</button><button data-action="fail">模拟失败</button><button data-action="unknown">模拟结果未知</button><button data-action="stop">模拟停止</button></p></article>` : ''}`;
    return;
  }
  view.innerHTML = `${tabs}<h2>${reverse() ? '逆向编排' : '正向编排'}</h2><div class="card"><h3>${reverse() ? '源码范围与模型' : '需求范围与工作包'}</h3><p>${reverse() ? '编码项目 · 仅产品源码 · 排除测试、文档与历史 · 预算按模型配置' : 'FEAT-DEMO · STORY-DEMO · 设计版本与验收义务由预检读取'}</p>${reverse() ? '<label>模型 <select aria-label="模型"><option>已登记模型 A</option><option>已登记模型 B</option></select></label>' : ''}<div class="viewport" tabindex="0">${list(steps())}</div></div><div class="row"><button data-action="preview">${reverse() ? '核对目标并预览计划' : '查看工作包'}</button><button data-action="save">保存草稿</button>${ready ? `<label><input type="checkbox" id="consent" ${consent ? 'checked' : ''}>${reverse() ? '我确认向所示目标发送本次允许的源码' : '我已核对计划并完成独立授权'}</label>` : ''}<button class="primary" data-action="start" ${!consent ? 'disabled' : ''}>${reverse() ? '启动逆向' : '启动执行'}</button></div><p id="hint" class="dim">${ready ? '计划可确认' : '待核对计划'}</p>`;
}
document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.id === 'theme') {
    document.documentElement.dataset.theme = document.body.toggleAttribute('data-dark') ? 'dark' : 'light';
    return;
  }
  if (target.dataset.page) page = target.dataset.page;
  if (target.dataset.direction) { direction = target.dataset.direction; ready = consent = selected = false; }
  switch (target.dataset.action) {
    case 'preview': ready = true; break;
    case 'save': save(); document.getElementById('hint').textContent = '草稿已保存'; return;
    case 'start': if (!consent) return; state = '已受理'; save(); page = 'records'; selected = true; break;
    case 'select': selected = true; break;
    case 'plan': page = 'plan'; break;
    case 'fail': state = '执行失败'; break;
    case 'unknown': state = '结果未知'; break;
    case 'stop': state = '已停止'; break;
  }
  draw();
});
document.addEventListener('change', event => {
  if (event.target.id === 'consent') { consent = event.target.checked; document.querySelector('[data-action=start]').disabled = !consent; }
  else if (event.target.id === 'attempt') { document.getElementById('archive-state').textContent = event.target.selectedIndex ? '本次过程归档缺失或校验未通过。' : '本次尝试尚无已采集的会话内容。'; }
  else if (event.target.matches('select')) { ready = consent = false; document.getElementById('consent')?.closest('label').remove(); document.querySelector('[data-action=start]').disabled = true; document.getElementById('hint').textContent = '模型已变更，请重新预览'; }
});
document.addEventListener('input', event => { if (event.target.getAttribute('aria-label') === '搜索普通会话') document.getElementById('history').hidden = !'周报草稿讨论 user-example'.includes(event.target.value); });
draw();
