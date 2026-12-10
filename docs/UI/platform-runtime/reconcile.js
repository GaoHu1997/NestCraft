// UI-CR107-025-v4: deterministic recovery messages; no application calls.
// The former reconciliation entry and dialog are withdrawn by CR-144.
const fixtureLabel = document.createElement('label');
fixtureLabel.textContent = '演示恢复状态 ';
const fixture = document.createElement('select');
fixture.setAttribute('aria-label', '演示恢复状态');
for (const [value, label] of [['normal', '正常会话'], ['unknown', '工具结果尚未核实'], ['interrupted', '上一轮中断']]) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  fixture.append(option);
}
fixtureLabel.append(fixture);
document.querySelector('main > .card > .row').append(fixtureLabel);
const style = document.createElement('style');
style.textContent = 'main > .card > .row{min-width:0;flex-wrap:wrap}main > .card > .row > label{display:flex;align-items:center;gap:6px;flex-wrap:wrap}select{max-width:100%}body.dark .is-scrolling{scrollbar-color:#7d8794 transparent}body.dark .is-scrolling::-webkit-scrollbar-thumb{background-color:#7d8794}';
document.head.append(style);
fixture.onchange = () => {
  document.querySelector('#status').textContent = {
    normal: '等待请求',
    unknown: '上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；为避免重复操作，相关操作仍被阻止，核实前不能重试。',
    interrupted: '上一轮未能完成。原问题已保留，未自动重新发送。可输入新的消息继续。',
  }[fixture.value];
};
