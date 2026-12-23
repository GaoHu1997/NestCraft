/* UI-CR177-v1：思考过程子智能体点击直跳与行距统一（合成设计演示，不接入真实业务或网络） */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const CLI_META = {
    claude: { label: 'Claude Code', icon: '../workbench-v4/brand-icons/claude.svg' },
    codex:  { label: 'Codex',       icon: '../workbench-v4/brand-icons/codex.svg' },
    grok:   { label: 'Grok',        icon: '../workbench-v4/brand-icons/grok.svg' },
    kimi:   { label: 'Kimi',        icon: '../workbench-v4/brand-icons/kimi.svg' },
    dsh:    { label: 'DSH',         icon: '../workbench-v4/brand-icons/dsh.svg' },
  };

  const ICONS = {
    thinking: '<svg viewBox="0 0 16 16"><path d="M3 4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2v-2a2 2 0 0 1-1-2Z"/><path d="M5.5 6.5h.01M8 6.5h.01M10.5 6.5h.01" stroke-width="1.9"/></svg>',
    tool:     '<svg viewBox="0 0 16 16"><path d="M9.5 2.5a3.4 3.4 0 0 0-4 4.5L2.7 10a1.6 1.6 0 0 0 2.3 2.3L8 9.5a3.4 3.4 0 0 0 4.5-4l-2 2-2-.5-.5-2Z"/></svg>',
    group:    '<svg viewBox="0 0 16 16"><path d="m8 2 5.5 3L8 8 2.5 5Z"/><path d="M2.5 8 8 11l5.5-3M2.5 11 8 14l5.5-3"/></svg>',
    generic:  '<svg viewBox="0 0 24 24"><path d="M9 3h6v6H9ZM2 16h6v6H2ZM16 16h6v6h-6ZM12 9v4M5 16v-3h14v3"/></svg>',
    chevron:  '<svg class="chat-chevron" viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg>',
  };

  const LONG_THINKING = Array.from({ length: 18 }, (_, i) =>
    `步骤 ${i + 1}：核对三个副业赛道的冷启动周期、内容/代码资产沉淀、时间投入与复利空间，拆解各自调研提纲并分配给独立 CLI 子智能体并行检索。`
  ).join('\n');

  const LONG_TOOL_OUT = Array.from({ length: 24 }, (_, i) =>
    `[row ${String(i + 1).padStart(2, '0')}] source=synthetic_dispatch  status=ok  duration=${120 + i * 15}ms  note="校验子任务回执完整性"`
  ).join('\n');

  const SUBAGENTS_MAP = {
    'sa-claude': {
      id: 'sa-claude',
      cli: 'claude',
      title: '调研内容创作与知识变现副业',
      status: '成功',
      tone: 'good',
      model: 'claude-sonnet-4.6',
      duration: '4 分 12 秒',
      tokens: '18.4K',
      hasRuntime: true,
      task: '调研 2026 年内容创作与知识变现副业赛道（垂直专栏、Newsletter、实战课程、模板包），给出启动门槛、现金流周期与核心风险。',
      steps: [
        { type: 'thinking', duration: '12 秒', text: '先按获客渠道与交付形态划分 4 类知识变现路径，重点排除一次性流量陷阱。' },
        { type: 'tool', label: '已查阅 3 项', toolName: 'web_search', output: '整理公开创作者变现调研样本 14 条（合成演示数据），对比复购率与客单价区间。' },
        { type: 'text', text: '已完成内容创作与知识变现赛道梳理，正在整理结论回传主会话。' },
      ],
      final: '核心结论：垂直行业模板包与小额付费专栏启动成本最低（首月可验证），但依赖持续公域获客与明确细分痛点；高客单训练营交付重，不适合单人兼职首期切入。'
    },
    'sa-codex': {
      id: 'sa-codex',
      cli: 'codex',
      title: '调研技术与数字产品副业',
      status: '成功',
      tone: 'good',
      model: 'gpt-5.4-codex',
      duration: '5 分 08 秒',
      tokens: '22.1K',
      hasRuntime: true,
      task: '调研面向开发者与小团队的技术数字产品副业（CLI 工具、浏览器插件、垂直微 SaaS、自动化工作流），分析技术护城河与定价策略。',
      steps: [
        { type: 'thinking', duration: '9 秒', text: '对照独立开发者常见 micro-SaaS 与插件形态，重点评估维护成本与支付合规。' },
        { type: 'tool', label: '工具记录 2 项', toolName: 'fs_grep', output: '汇总 8 个常见技术数字产品分类与开源商业化边界（合成演示数据）。' },
      ],
      final: '核心结论：聚焦高频痛点的桌面/浏览器效率插件与一次性买断工具最适合业余时间维护；订阅制微 SaaS 需要稳定客服与获客漏斗。'
    },
    'sa-grok': {
      id: 'sa-grok',
      cli: 'grok',
      title: '调研副业趋势风险与投入产出',
      status: '成功',
      tone: 'good',
      model: 'grok-4',
      duration: '3 分 49 秒',
      tokens: '15.2K',
      hasRuntime: true,
      task: '从宏观趋势、合规边界、平台封号风险与单位时间 ROI 维度评估主流副业，输出避坑清单与阶段投入建议。',
      steps: [
        { type: 'thinking', duration: '15 秒', text: '梳理平台依赖度、时间换钱上限与税务合规要点，按风险等级分层。' },
        { type: 'tool', label: '工具记录 1 项', toolName: 'web_search', output: '聚合近 12 个月副业踩坑与投入产出比样本（合成演示数据）。' },
      ],
      final: '核心结论：避免纯平台搬运与高杠杆囤货，优先选择「技能可复用 + 资产可沉淀」的方向，前 90 天以最小可行验证（≤10 小时/周）为硬上限。'
    },
    'sa-running': {
      id: 'sa-running',
      cli: 'codex',
      title: '核对工作区受影响样式与单测边界',
      status: '运行中',
      tone: 'warn',
      model: 'gpt-5.4-codex',
      duration: '42 秒',
      tokens: '6.8K',
      hasRuntime: true,
      task: '核对 MessageList 与聊天样式文件受影响选择器，汇总潜在回归项。',
      steps: [
        { type: 'thinking', duration: '6 秒', text: '正在逐一比对 message-zcode.css 与 chat-reading-column.css 的选择器优先级。' },
        { type: 'tool', label: '工具记录 1 项', toolName: 'fs_grep', output: '命中 .chat-turn-process-body:has(.chat-agent-event) 与 .chat-thinking-block margin 规则。' },
      ],
      final: ''
    },
    'sa-approval': {
      id: 'sa-approval',
      cli: 'grok',
      title: '执行远程环境健康检查',
      status: '等待审批',
      tone: 'warn',
      model: 'grok-4',
      duration: '18 秒',
      tokens: '2.4K',
      hasRuntime: true,
      task: '检查目标主机端口监听与日志摘要，需用户确认后继续。',
      steps: [
        { type: 'thinking', duration: '4 秒', text: '已生成只读排查命令，等待主会话审批确认。' },
      ],
      final: ''
    },
    'sa-exec-fail': {
      id: 'sa-exec-fail',
      cli: 'claude',
      title: '验证旧历史回放兼容性',
      status: '执行失败',
      tone: 'bad',
      model: 'claude-sonnet-4.6',
      duration: '1 分 05 秒',
      tokens: '9.1K',
      hasRuntime: true,
      task: '验证历史会话中缺失 turnId 时的归并边界。',
      steps: [
        { type: 'tool', label: '工具记录 1 项', toolName: 'local_exec', output: 'AssertionError: fixture mismatch on legacy turn boundary (合成演示错误)' },
      ],
      final: '子任务已运行但校验未通过，完整执行记录可在此只读详情页排查。'
    },
    'sa-launch-fail': {
      id: 'sa-launch-fail',
      cli: 'kimi',
      title: '补充 Kimi 渠道交叉核验',
      status: '启动失败',
      tone: 'bad',
      model: null,
      duration: null,
      tokens: null,
      hasRuntime: false,
      isLaunchFail: true,
      failReason: '启动前检查失败：未检测到已启用的 Kimi CLI 可执行文件，子进程未启动（脱敏示例原因）。',
    },
    'sa-dispatching': {
      id: 'sa-dispatching',
      cli: 'dsh',
      title: '准备派发 DSH 辅助检查',
      status: '派发中',
      tone: 'warn',
      model: null,
      duration: null,
      tokens: null,
      hasRuntime: false,
    },
    'sa-history-static': {
      id: 'sa-history-static',
      cli: null,
      title: '昨日遗留调研子任务（重启后无运行时记录）',
      status: '已完成',
      tone: 'good',
      model: null,
      duration: '2 分 10 秒',
      tokens: null,
      hasRuntime: false,
    },
  };

  function makeLongAgents() {
    const base = [SUBAGENTS_MAP['sa-claude'], SUBAGENTS_MAP['sa-codex'], SUBAGENTS_MAP['sa-grok']];
    const extras = Array.from({ length: 13 }, (_, i) => ({
      id: `sa-extra-${i + 1}`,
      cli: ['claude', 'codex', 'grok'][i % 3],
      title: `批量调研子任务 #${i + 4} · 细分渠道与转化样本复核`,
      status: i === 0 ? '运行中' : '成功',
      tone: i === 0 ? 'warn' : 'good',
      model: 'synthetic-model',
      duration: `${1 + (i % 4)} 分 ${10 + i} 秒`,
      tokens: `${5 + i}.2K`,
      hasRuntime: true,
      task: `批量演示子任务 #${i + 4}，用于验证顶部子智能体长列表的 UI-SCROLL-001 按需滚动与点击跳转。`,
      steps: [
        { type: 'thinking', duration: '5 秒', text: LONG_THINKING },
        { type: 'tool', label: '工具记录 1 项', toolName: 'web_search', output: LONG_TOOL_OUT },
      ],
      final: `批量子任务 #${i + 4} 合成演示输出完成。`
    }));
    extras.forEach((a) => { SUBAGENTS_MAP[a.id] = a; });
    return [...base, ...extras];
  }

  const state = {
    scene: 'screenshot-match',
    layout: 'workbench',
    theme: 'light',
    activeAgentId: null,
    lastOpenSource: null,
    topMenuOpen: false,
  };

  function renderCliMark(cli) {
    const meta = cli && CLI_META[cli];
    if (meta) {
      return `<span class="chat-agent-cli-mark" data-cli="${esc(cli)}" title="${esc(meta.label)}"><img src="${meta.icon}" alt="${esc(meta.label)}"></span>`;
    }
    return `<span class="chat-agent-cli-mark" title="执行器未知">${ICONS.generic}</span>`;
  }

  function renderSubagentStep(agentId) {
    const a = SUBAGENTS_MAP[agentId];
    if (!a) return '';
    const cliMark = renderCliMark(a.cli);
    if (a.hasRuntime) {
      return `
        <div class="chat-msg subagent" data-process-item="subagent">
          <button type="button" class="chat-agent-event-row is-clickable" data-open-agent="${esc(a.id)}" data-open-source="process" aria-label="查看子会话 ${esc(a.title)}" title="点击跳转到子智能体会话页面">
            ${cliMark}
            <span class="chat-agent-kind">子智能体调用</span>
            <span class="chat-agent-task" title="${esc(a.title)}">${esc(a.title)}</span>
            <span class="chat-agent-state" data-tone="${esc(a.tone)}">${esc(a.status)}</span>
            ${ICONS.chevron}
          </button>
        </div>
      `;
    }
    if (a.isLaunchFail && a.failReason) {
      return `
        <div class="chat-msg subagent" data-process-item="subagent-launch-fail">
          <details class="chat-agent-event is-launch-fail" data-agent-id="${esc(a.id)}">
            <summary class="chat-agent-event-head" title="启动前失败：点击查看脱敏原因">
              ${cliMark}
              <span class="chat-agent-kind">子智能体调用</span>
              <span class="chat-agent-task" title="${esc(a.title)}">${esc(a.title)}</span>
              <span class="chat-agent-state" data-tone="bad">${esc(a.status)}</span>
              ${ICONS.chevron}
            </summary>
            <div class="chat-agent-fail-detail">${esc(a.failReason)}</div>
          </details>
        </div>
      `;
    }
    return `
      <div class="chat-msg subagent" data-process-item="subagent-static">
        <div class="chat-agent-event-row is-static" data-agent-id="${esc(a.id)}" title="${a.status === '派发中' ? '正在派发中，尚无子会话详情' : '当前会话无可用子会话记录'}">
          ${cliMark}
          <span class="chat-agent-kind">子智能体调用</span>
          <span class="chat-agent-task" title="${esc(a.title)}">${esc(a.title)}</span>
          <span class="chat-agent-state" data-tone="${esc(a.tone)}">${esc(a.status)}</span>
        </div>
      </div>
    `;
  }

  function renderThinkingBlock(step, forceOpen = false) {
    const dur = step.duration ? `<span>持续了 ${esc(step.duration)}</span>` : '';
    return `
      <details class="chat-thinking-block" ${forceOpen ? 'open' : ''}>
        <summary>
          <span class="chat-ico chat-ico-think" aria-hidden="true">${ICONS.thinking}</span>
          <span>思考</span>
          ${dur}
          ${ICONS.chevron}
        </summary>
        <div class="chat-thinking-content">${esc(step.text)}</div>
      </details>
    `;
  }

  function renderToolBlock(step, forceOpen = false) {
    return `
      <div class="chat-msg" data-process-item="tool">
        <div class="chat-toolblock">
          <details class="chat-tool-detail" ${forceOpen ? 'open' : ''}>
            <summary class="chat-tool-summary">
              <span class="chat-ico" aria-hidden="true">${ICONS.tool}</span>
              <span>${esc(step.label)}</span>
              ${ICONS.chevron}
            </summary>
            <div class="chat-toolblock-body">
              <div class="chat-tool-meta">${esc(step.toolName || 'workbench_tool')} · 完成</div>
              <pre class="chat-tool-pre">${esc(step.output || '（无输出）')}</pre>
            </div>
          </details>
        </div>
      </div>
    `;
  }

  function renderToolGroup(step) {
    return `
      <details class="chat-tool-group" data-process-item="tool-group">
        <summary>
          <span class="chat-ico chat-ico-group" aria-hidden="true">${ICONS.group}</span>
          <span>${esc(step.label)}</span>
          ${ICONS.chevron}
        </summary>
        <div class="chat-tool-group-body">
          ${step.items.map((it) => renderToolBlock(it, false)).join('')}
        </div>
      </details>
    `;
  }

  function renderProcessStep(step, expandAll = false) {
    if (step.kind === 'subagent') return renderSubagentStep(step.agentId);
    if (step.kind === 'tool') return renderToolBlock(step, expandAll && !!step.expandInScene);
    if (step.kind === 'tool-group') return renderToolGroup(step);
    if (step.kind === 'assistant') {
      // UI-CR177-v1：纯思考时不渲染空 .chat-md；同时含思考与正文时由 .chat-card flex gap 统一为 10px
      const thinkingHtml = step.thinking ? renderThinkingBlock(step.thinking, expandAll && !!step.thinking.expandInScene) : '';
      const textHtml = step.text ? `<div class="chat-md"><p>${esc(step.text)}</p></div>` : '';
      return `
        <div class="chat-msg assistant" data-process-item="${step.thinking && step.text ? 'thinking-and-text' : step.thinking ? 'thinking' : 'process-text'}">
          <div class="chat-bubble">
            <div class="chat-card">${thinkingHtml}${textHtml}</div>
          </div>
        </div>
      `;
    }
    return '';
  }

  function getSceneData() {
    if (state.scene === 'no-subagent') {
      return {
        title: '普通思考与工具调用过程（无子智能体）',
        topAgents: [],
        turns: [{
          id: 'turn-1',
          user: '检查为什么过程里没有子智能体和有子智能体时行距不一样。',
          workLabel: '已工作 42 秒',
          processOpen: true,
          steps: [
            { kind: 'assistant', thinking: { duration: '8 秒', text: '先分别读取 message-zcode.css 与 chat-reading-column.css，确认 :has(.chat-agent-event) 的优先级覆写。' } },
            { kind: 'tool-group', label: '已查阅 2 项', items: [
              { label: '已查阅 1 项', toolName: 'fs_read', output: 'src/modules/chat/message-zcode.css:134 → gap: 16px' },
              { label: '已查阅 1 项', toolName: 'fs_read', output: 'src/modules/chat/chat-reading-column.css:147 → gap: 8px' },
            ] },
            { kind: 'assistant', thinking: { text: '确认不含子智能体时行距同样使用统一令牌 10px，不再与含子智能体场景产生跳变。' }, text: '已定位全部 5 处造成间距参差的样式叠加点，正在整理统一方案。' },
            { kind: 'tool', label: '工具记录 1 项', toolName: 'fs_grep', output: '共检索到 3 处过程行距冲突选择器。' },
            { kind: 'assistant', text: '全部规则梳理完毕，准备输出最终总结。' },
          ],
          final: '无子智能体场景与含子智能体场景现在共用同一 10px 过程行距，且每行摘要高均为 26px。'
        }]
      };
    }

    if (state.scene === 'edge-states') {
      const agents = [
        SUBAGENTS_MAP['sa-running'],
        SUBAGENTS_MAP['sa-approval'],
        SUBAGENTS_MAP['sa-exec-fail'],
        SUBAGENTS_MAP['sa-launch-fail'],
        SUBAGENTS_MAP['sa-dispatching'],
        SUBAGENTS_MAP['sa-history-static'],
      ];
      return {
        title: '子智能体边界全态核验',
        topAgents: agents,
        turns: [{
          id: 'turn-1',
          user: '核验运行中、等待审批、执行失败、启动失败、派发中及重启后历史子智能体的点击行为与行距。',
          workLabel: '工作中 1 分 14 秒',
          processOpen: true,
          steps: [
            { kind: 'subagent', agentId: 'sa-running' },
            { kind: 'subagent', agentId: 'sa-approval' },
            { kind: 'subagent', agentId: 'sa-exec-fail' },
            { kind: 'subagent', agentId: 'sa-launch-fail' },
            { kind: 'subagent', agentId: 'sa-dispatching' },
            { kind: 'subagent', agentId: 'sa-history-static' },
            { kind: 'assistant', thinking: { duration: '5 秒', text: '前 3 项具备运行态，点击直接跳转子智能体会话页面；启动失败仅原地展开脱敏原因；派发中与历史占位呈不可点击静态行。' } },
            { kind: 'tool', label: '工具记录 1 项', toolName: 'subagent_list', output: 'active=2, failed=1, launch_failed=1, dispatching=1, archived=1' },
          ],
          final: ''
        }]
      };
    }

    if (state.scene === 'expanded') {
      const agents = [SUBAGENTS_MAP['sa-claude'], SUBAGENTS_MAP['sa-codex'], SUBAGENTS_MAP['sa-grok']];
      return {
        title: '思考正文与工具输出展开对齐核验',
        topAgents: agents,
        turns: [{
          id: 'turn-1',
          user: '展开思考正文与工具输出，检查左缩进、内部滚动与后续行距是否仍保持统一。',
          workLabel: '已工作 13 分 26 秒',
          processOpen: true,
          steps: [
            { kind: 'subagent', agentId: 'sa-claude' },
            { kind: 'subagent', agentId: 'sa-codex' },
            { kind: 'assistant', thinking: { duration: '19 秒', text: LONG_THINKING, expandInScene: true } },
            { kind: 'tool', label: '工具记录 1 项', toolName: 'subagent_wait', output: LONG_TOOL_OUT, expandInScene: true },
            { kind: 'assistant', text: '展开思考正文与工具详情后，展开区左缩进统一 27px、底边距为 0，与下方行仍严格保持 10px 间距。' },
          ],
          final: '展开与收起两种状态下，过程行节奏均保持整洁统一。'
        }]
      };
    }

    if (state.scene === 'scroll-long') {
      const agents = makeLongAgents();
      return {
        title: '长对话与多容器按需滚动验证（UI-SCROLL-001）',
        topAgents: agents,
        turns: [
          {
            id: 'turn-1',
            user: '第一轮：帮我先并行调研三个主流副业赛道，并汇总风险与投入产出。',
            workLabel: '已工作 13 分 26 秒',
            processOpen: true,
            steps: [
              { kind: 'subagent', agentId: 'sa-claude' },
              { kind: 'subagent', agentId: 'sa-codex' },
              { kind: 'subagent', agentId: 'sa-grok' },
              { kind: 'assistant', thinking: { duration: '19 秒', text: LONG_THINKING, expandInScene: true } },
              { kind: 'tool', label: '工具记录 1 项', toolName: 'subagent_wait', output: LONG_TOOL_OUT, expandInScene: true },
              { kind: 'assistant', text: '三个子代理已并行启动（claude 负责内容/知识变现，codex 负责技术与数字产品，grok 负责宏观趋势与风险识别）。我等它们跑完再汇总。' },
            ],
            final: '第一轮汇总已完成：已整理三大赛道的启动周期、单位时间产出与合规边界。'
          },
          {
            id: 'turn-2',
            user: '第二轮：继续补充 13 个细分渠道的抽样复核，确保长页面滚动流畅且滚动条仅在实际滚动时显现。',
            workLabel: '已工作 6 分 12 秒',
            processOpen: true,
            steps: [
              ...agents.slice(3, 9).map((a) => ({ kind: 'subagent', agentId: a.id })),
              { kind: 'assistant', thinking: { duration: '11 秒', text: LONG_THINKING } },
              { kind: 'tool', label: '工具记录 1 项', toolName: 'fs_read', output: LONG_TOOL_OUT },
              { kind: 'assistant', text: '前 6 组细分渠道子任务已回报，正在整理对比表。' },
            ],
            final: '全部细分样本均已归档，主消息流、展开思考区、展开工具输出与顶部 16 条子智能体下拉列表均接入 UI-SCROLL-001（700ms）。'
          }
        ]
      };
    }

    // 默认场景：screenshot-match（精准复现用户截图结构与文案）
    const agents = [SUBAGENTS_MAP['sa-claude'], SUBAGENTS_MAP['sa-codex'], SUBAGENTS_MAP['sa-grok']];
    return {
      title: '副业赛道并行调研与分析',
      topAgents: agents,
      turns: [{
        id: 'turn-1',
        user: '帮我并行调研内容创作与知识变现、技术与数字产品、以及宏观趋势风险与投入产出三个副业方向。',
        workLabel: '已工作 13 分 26 秒',
        processOpen: true,
        steps: [
          { kind: 'subagent', agentId: 'sa-claude' },
          { kind: 'subagent', agentId: 'sa-codex' },
          { kind: 'subagent', agentId: 'sa-grok' },
          { kind: 'assistant', thinking: { duration: '19 秒', text: LONG_THINKING } },
          { kind: 'tool', label: '工具记录 1 项', toolName: 'subagent', output: LONG_TOOL_OUT },
          // 同一 assistant 消息内：思考 + 过程正文（验证内部 gap = 10px）
          { kind: 'assistant', thinking: { text: '按三个互补方向分工派发，避免调研维度重叠。' }, text: '我来派发三个 CLI 子代理并行调研，分工覆盖不同副业赛道。' },
          // 拆分为相邻两条 assistant 消息：纯思考 + 独立多行过程正文（验证跨消息 gap = 10px）
          { kind: 'assistant', thinking: { text: '确认三个子代理均已成功启动，等待各自执行完成。' } },
          { kind: 'assistant', text: '三个子代理已并行启动（claude 负责内容/知识变现，codex 负责技术与数字产品，grok 负责宏观趋势与风险识别）。我等它们跑完再汇总。' },
          { kind: 'tool', label: '工具记录 1 项', toolName: 'subagent_wait', output: 'claude 子任务完成，codex / grok 仍在运行中。' },
          { kind: 'assistant', thinking: { text: '收到 claude 方向的完整回报，继续等待其余两个子代理收尾。' }, text: '第一个（claude · 内容创作方向）已完成。继续等待另外两个。' },
        ],
        final: '三个副业方向已全部调研完毕：点击上方任意子智能体行（或顶部「3 个子智能体」下拉菜单）均可直接跳转到对应子智能体会话页面查看完整过程与回报。'
      }]
    };
  }

  function renderTopAgents(list) {
    const anchor = $('#agents-anchor');
    const startedCount = list.filter((a) => a.hasRuntime).length;
    if (startedCount === 0) {
      anchor.hidden = true;
      closeTopMenu();
      return;
    }
    anchor.hidden = false;
    $('#top-agents-label').textContent = `${startedCount} 个子智能体`;
    const pending = list.filter((a) => a.status === '派发中').length;
    const failed = list.filter((a) => a.status === '启动失败').length;
    const extra = [pending ? `${pending} 派发中` : '', failed ? `${failed} 启动失败` : ''].filter(Boolean).join(' · ');
    $('#top-agents-cap').textContent = extra || '仅本会话';

    $('#top-agents-list').innerHTML = list.map((a) => {
      const cliLabel = (a.cli && CLI_META[a.cli]?.label) || 'CLI 未知';
      const inner = `
          ${renderCliMark(a.cli)}
        <span class="chat-agent-row-main">
          <b title="${esc(a.title)}">${esc(a.title)}</b>
          <span>${esc(cliLabel)} · <em style="font-style:normal" class="chat-agent-state" data-tone="${esc(a.tone)}">${esc(a.status)}</em></span>
        </span>
        <span class="chat-agent-row-usage">
          <span>${a.tokens ? `${esc(a.tokens)} tok` : '未上报'}</span>
          <span>${esc(a.duration || (a.hasRuntime ? '耗时未知' : '未启动'))}</span>
        </span>
      `;
      if (a.hasRuntime) {
        return `<button type="button" class="chat-agent-row" data-open-agent="${esc(a.id)}" data-open-source="top-menu" aria-label="查看子会话 ${esc(a.title)}">${inner}${ICONS.chevron}</button>`;
      }
      return `<div class="chat-agent-row">${inner}</div>`;
    }).join('');
  }

  function renderMain() {
    const data = getSceneData();
    $('#chat-title').textContent = data.title;
    renderTopAgents(data.topAgents);

    const expandAll = state.scene === 'expanded' || state.scene === 'scroll-long';
    $('#turn-nav').innerHTML = data.turns.map((t, i) => `
      <button type="button" class="chat-turn-tick ${i === 0 ? 'active' : ''}" data-jump-turn="${esc(t.id)}" title="第 ${i + 1} 轮" aria-label="第 ${i + 1} 轮"><i></i></button>
    `).join('');

    $('#main-msgs').innerHTML = data.turns.map((t) => `
      <section class="chat-turn" data-turn-id="${esc(t.id)}">
        <div class="chat-msg user">
          <div class="chat-bubble-user">${esc(t.user)}</div>
        </div>
        <details class="chat-turn-process" ${t.processOpen ? 'open' : ''}>
          <summary>
            <span class="chat-process-label">${esc(t.workLabel)}</span>
            ${ICONS.chevron}
          </summary>
          <div class="chat-turn-process-body">
            ${t.steps.map((s) => renderProcessStep(s, expandAll)).join('')}
          </div>
        </details>
        ${t.final ? `
          <div class="chat-msg assistant">
            <div class="chat-bubble">
              <div class="chat-card">
                <div class="chat-md"><p>${esc(t.final)}</p></div>
              </div>
            </div>
          </div>
        ` : ''}
      </section>
    `).join('');
  }

  function renderSubagentPanel(agent) {
    $('#sa-title').textContent = agent.title;
    $('#sa-title').title = agent.title;
    const pill = $('#sa-status');
    pill.dataset.tone = agent.tone;
    pill.innerHTML = `<i aria-hidden="true"></i>${esc(agent.status)}`;

    const cliLabel = (agent.cli && CLI_META[agent.cli]?.label) || 'CLI 未知';
    $('#sa-meta').innerHTML = `
      ${renderCliMark(agent.cli)}
      <span style="color:var(--ink-2)">${esc(cliLabel)}</span>
      <span>·</span>
      <span>${esc(agent.model || '模型未知')}</span>
      <span>·</span>
      <span>${esc(agent.duration || '耗时未知')}</span>
      <span>·</span>
      <span>${agent.tokens ? `${esc(agent.tokens)} tokens` : 'tokens 未知'}</span>
    `;

    const stepsHtml = (agent.steps || []).map((st) => {
      if (st.type === 'thinking') return renderProcessStep({ kind: 'assistant', thinking: { duration: st.duration, text: st.text } });
      if (st.type === 'tool') return renderProcessStep({ kind: 'tool', label: st.label, toolName: st.toolName, output: st.output });
      return renderProcessStep({ kind: 'assistant', text: st.text });
    }).join('');

    $('#subagent-msgs').innerHTML = `
      <section class="chat-turn">
        <div class="chat-msg user">
          <div class="chat-bubble-user">${esc(agent.task || agent.title)}</div>
        </div>
        <details class="chat-turn-process" open>
          <summary>
            <span class="chat-process-label">${agent.status === '运行中' ? `工作中 ${esc(agent.duration || '')}` : `已工作 ${esc(agent.duration || '耗时未知')}`}</span>
            ${ICONS.chevron}
          </summary>
          <div class="chat-turn-process-body">${stepsHtml}</div>
        </details>
        ${state.scene === 'scroll-long' ? Array.from({ length: 14 }, (_, i) => `<div class="chat-msg assistant"><div class="chat-card"><div class="chat-md"><p>合成长流记录 ${i + 1}：核对细分渠道、投入周期及交付边界，仅用于子详情滚动压力验证，不是实际 CLI 回报。</p></div></div></div>`).join('') : ''}
        ${agent.final ? `
          <div class="chat-msg assistant">
            <div class="chat-bubble">
              <div class="chat-card"><div class="chat-md"><p>${esc(agent.final)}</p></div></div>
            </div>
          </div>
        ` : ''}
      </section>
    `;
  }

  function closeTopMenu() {
    state.topMenuOpen = false;
    $('#top-agents-drop').hidden = true;
    $('#btn-top-agents').setAttribute('aria-expanded', 'false');
  }

  function openSubagent(agentId, source = 'process') {
    const agent = SUBAGENTS_MAP[agentId];
    if (!agent || !agent.hasRuntime) return;
    closeTopMenu();
    state.activeAgentId = agentId;
    state.lastOpenSource = source;
    renderSubagentPanel(agent);
    // 主面板仅 hidden 保活：输入草稿、光标、选区与滚动位完全保留
    $('#main-panel').hidden = true;
    $('#subagent-panel').hidden = false;
    $('#subagent-panel').dataset.agentId = agentId;
    $('#btn-sa-back-icon').focus({ preventScroll: true });
  }

  function backToMain() {
    if (!state.activeAgentId) return;
    state.activeAgentId = null;
    $('#subagent-panel').hidden = true;
    $('#main-panel').hidden = false;
  }

  function applyLayout(layout) {
    state.layout = layout;
    const stage = $('#stage');
    stage.dataset.layout = layout;
    $('#workspace-mock').hidden = layout === 'workbench';
    $('#layout-select').value = layout;
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    $('#theme-toggle').textContent = theme === 'dark' ? '浅色主题' : '深色主题';
  }

  function showToast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => { t.hidden = true; }, 1600);
  }

  // 事件绑定
  document.addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-open-agent]');
    if (openBtn) {
      openSubagent(openBtn.dataset.openAgent, openBtn.dataset.openSource || 'process');
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-turn]');
    if (jumpBtn) {
      const target = $(`.chat-turn[data-turn-id="${jumpBtn.dataset.jumpTurn}"]`, $('#main-msgs'));
      target?.scrollIntoView({ block: 'start', behavior: 'auto' });
      return;
    }
    if (e.target.closest('#btn-top-agents')) {
      const next = !state.topMenuOpen;
      state.topMenuOpen = next;
      $('#top-agents-drop').hidden = !next;
      $('#btn-top-agents').setAttribute('aria-expanded', String(next));
      return;
    }
    if (state.topMenuOpen && !e.target.closest('#agents-anchor')) {
      closeTopMenu();
    }
    if (e.target.closest('#btn-sa-back-icon, #btn-sa-back-crumb, #btn-sa-back-foot')) {
      backToMain();
      return;
    }
    if (e.target.closest('#btn-demo-send')) {
      showToast('设计演示：不会发送真实请求');
      return;
    }
    if (e.target.closest('#btn-demo-new')) {
      showToast('设计演示：当前为合成样例会话');
      return;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (state.topMenuOpen) {
      closeTopMenu();
      $('#btn-top-agents').focus({ preventScroll: true });
      return;
    }
    if (state.activeAgentId) {
      e.preventDefault();
      backToMain();
    }
  });

  $('#scene-select').addEventListener('change', (e) => {
    state.scene = e.target.value;
    backToMain();
    closeTopMenu();
    renderMain();
  });
  $('#layout-select').addEventListener('change', (e) => applyLayout(e.target.value));
  $('#theme-toggle').addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));

  // URL 参数初始化
  const params = new URLSearchParams(location.search);
  const validScenes = ['screenshot-match', 'no-subagent', 'edge-states', 'expanded', 'scroll-long'];
  if (validScenes.includes(params.get('scene'))) {
    state.scene = params.get('scene');
    $('#scene-select').value = state.scene;
  }
  if (['workbench', 'sidebar', 'narrow'].includes(params.get('layout'))) {
    applyLayout(params.get('layout'));
  }
  if (['light', 'dark'].includes(params.get('theme'))) {
    applyTheme(params.get('theme'));
  }

  renderMain();

  // 供设计验证脚本只读检查的接口
  window.CR177Design = Object.freeze({
    version: 'UI-CR177-v1',
    getState: () => ({ ...state }),
    setScene: (s) => {
      if (!validScenes.includes(s)) throw new Error('Invalid scene: ' + s);
      state.scene = s;
      $('#scene-select').value = s;
      backToMain();
      closeTopMenu();
      renderMain();
    },
    setLayout: (l) => applyLayout(l),
    setTheme: (t) => applyTheme(t),
    openSubagent,
    backToMain,
  });
})();
