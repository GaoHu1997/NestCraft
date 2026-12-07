/* CR-130 设计夹具。页面只读取仓库内图标和样式。 */
const byId = id => document.getElementById(id);
const brand = {codex: 'Codex', claude: 'Claude Code', grok: 'Grok'};
const paths = {
  arrow: 'm9 6 6 6-6 6',
  agent: 'M9 3h6v6H9ZM2 16h6v6H2ZM16 16h6v6h-6ZM12 9v4M5 16v-3h14v3',
};
const icon = (name, css = '') => `<svg viewBox="0 0 24 24" class="${css}" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const arrow = icon('arrow', 'chevron');
const complete = [
  {cli: 'codex', task: '抽取第一组随机数', state: '已完成', tone: 'good', result: '4'},
  {cli: 'claude', task: '抽取第二组随机数', state: '已完成', tone: 'good', result: '9'},
  {cli: 'grok', task: '抽取第三组随机数', state: '已完成', tone: 'good', result: '2'},
];
const legacy = complete.map(agent => ({...agent, cli: 'codex'}));
const request = '请派发 Codex、Claude Code 和 Grok 各选一个随机数，只汇报结果。';

const fixtures = {
  complete: {request, label: '已工作 1 分 54 秒', agents: complete, answer: '三个子智能体均已返回结果。'},
  running: {request, label: '工作中 18 秒', agents: complete.map((agent, index) => index === 0 ? agent : {...agent, state: '运行中', tone: 'running', result: ''})},
  partial: {
    request, label: '已工作 42 秒', agents: [complete[0],
      {...complete[1], cli: null, requested: 'claude', state: '启动失败', tone: 'bad', result: '未找到匹配的模型配置。'},
      {...complete[2], state: '已停止', tone: '', result: '按用户操作停止，未返回结果。'}],
    answer: 'Codex 已返回 4；Claude Code 启动失败；Grok 已停止。',
  },
  failed: {
    request, label: '已工作 35 秒', agents: [complete[0],
      {...complete[1], state: '执行失败', tone: 'bad', result: 'CLI 已经启动，但供应商请求失败。'}, complete[2]],
    answer: 'Codex 已返回 4。Claude Code 执行失败。Grok 已返回 2。',
  },
  history: {request, label: '已工作 1 分 54 秒', agents: legacy, answer: '执行记录确认这轮运行了三个 Codex 原生子智能体。', history: true},
  unknown: {request: '查看旧轮的子智能体调用。', label: '已工作 · 耗时未记录', agents: [{task: '执行核对', state: '历史记录', result: '实际执行器未记录'}], answer: '本轮保留了调用记录。'},
  short: {request: '继续上一项检查。', label: '已工作不到 1 秒', agents: [], answer: '已核对。'},
  inventory: {request: '当前有哪些工具？', label: '已工作 7 秒', agents: [], answer: '本轮可用工具包括工作台工具、外部 MCP 工具和 Codex 原生工具。', inventory: true},
};

function renderAgent(agent) {
  const name = brand[agent.cli];
  const mark = name ? `<img src="../workbench-v4/brand-icons/${agent.cli}.svg" alt="${name}" width="16" height="16">` : icon('agent');
  const source = name ? `实际执行 · ${name}` : agent.requested ? `请求目标 · ${brand[agent.requested]} · 未启动` : 'CLI 未知';
  const raw = Array.from({length: 15}, (_, index) => `合成过程 ${index + 1} · ${agent.task}`).join('\n');
  return `<details class="agent-card dispatch-card" data-cli="${agent.cli ?? ''}">
    <summary><span class="cli-mark" title="${source}">${mark}</span><span class="kind">子智能体调用</span><span class="task-name">${agent.task}</span><span class="state ${agent.tone ?? ''}">${agent.state}</span>${arrow}</summary>
    <div class="call-details"><span class="muted">${source}</span>${agent.result ? `<p>${agent.result}</p>` : ''}
      <details class="raw"><summary>原始调用与结果 ${arrow}</summary><pre tabindex="0" aria-label="原始调用与结果">${raw}</pre></details>
    </div>
  </details>`;
}

function render() {
  const fixture = fixtures[byId('scenario').value];
  const cards = fixture.agents.map(renderAgent).join('');
  const resultList = fixture === fixtures.complete ? '<ul><li>Codex：4</li><li>Claude Code：9</li><li>Grok：2</li></ul>' : '';
  const history = fixture.history ? '<details><summary>查看当时的答复</summary><p>当时的答复将三个结果分别标为 Codex、Claude Code 和 Grok。</p></details>' : '';
  const inventory = fixture.inventory ? '<ul><li>工作台：读取项目上下文</li><li>外部 MCP：查询笔记</li><li>Codex 原生：命令执行</li></ul>' : '';
  const elapsedSource = fixture.history ? 'title="来自原生轮次完成记录"' : '';
  byId('messages').innerHTML = `<div class="message user-message"><div class="user-bubble">${fixture.request}</div></div>
    <details class="process dispatch-process"><summary ${elapsedSource}><span>${fixture.label}</span>${arrow}</summary><div class="process-body">${cards || '<span class="muted">无子智能体调用</span>'}</div></details>
    ${fixture.answer ? `<article class="reply dispatch-answer"><p>${fixture.answer}</p>${resultList}${inventory}${history}</article>` : ''}`;
}

byId('scenario').addEventListener('change', render);
byId('theme').addEventListener('click', event => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  event.currentTarget.textContent = dark ? '浅色' : '深色';
});
render();
