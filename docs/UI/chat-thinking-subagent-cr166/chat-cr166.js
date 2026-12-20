  /* UI-CR166-v1.2.1 交互逻辑（纯合成设计夹具，不调用真实后端或模型） */
(() => {
  "use strict";

  const CLI_META = {
    codex: { label: "Codex", badge: "CX", model: "gpt-5.3-codex" },
    claude: { label: "Claude", badge: "CL", model: "claude-sonnet-4-6" },
    grok: { label: "Grok", badge: "GK", model: "grok-4-code" },
  };

  const SESSION_CAPABILITIES = {
    skills: [
      { name: "rust-ipc-audit", enabled: true, summary: "核查 Tauri IPC 契约与权限边界" },
      { name: "ui-craft-review", enabled: true, summary: "检查宽度、对齐与主题对比度" },
      { name: "sql-index-check", enabled: true, summary: "分析 SQLite 查询计划与索引" },
      { name: "legacy-deploy-v1", enabled: false, summary: "已停用（绝不传递给子智能体）" },
    ],
    mcps: [
      { name: "workbench", transport: "stdio", status: "enabled", tools: 24, note: "能力管理中已启用 · 不是子 CLI 连接状态" },
      { name: "github-mcp", transport: "stdio", status: "enabled", tools: 8, note: "能力管理中已启用 · 是否被本轮注入及连接需查看子智能体快照" },
      { name: "linear-http", transport: "http", status: "pending_auth", tools: 0, note: "当前待授权 · 默认派发时不注入" },
    ],
    tools: { enabled: 24, total: 28, readonlyPruned: true },
    search: {
      worktree: "D:/worktrees/cr166-subagent",
      extraDirs: ["D:/shared-specs/api-contracts"],
      webEnabled: true,
      networkTested: false,
      engines: ["Tavily", "Bing"],
    },
  };

  // 设计夹具的唯一合成状态源；统计步骤不从工具数或可见卡片数推算。
  // 该对象只服务可操作设计稿，不调用真实后端，也不代表用户真实会话记录。
  const DEMO_RUNTIME = {
    permission: { label: "受限", title: "当前权限上限：受限（写操作按策略审批）" },
    model: { label: "Sonnet 4.6 · Medium", title: "模型：Claude Sonnet 4.6 · Medium" },
    process: { thinking: 1, tools: 2, agents: 1 },
    stats: {
      partialKnown: { rounds: 2, steps: 6, tps: null, tokens: null, context: null },
      // 完整合成态的主 bar 只展示 CR-101 三个可信组；模型/工具时长进入同源详情浮层。
      completeSynthetic: {
        rounds: 2,
        steps: 6,
        tokensIn: 7200,
        cacheRead: 33000,
        tokensOut: 1000,
        contextUsed: 41000,
        contextLimit: 200000,
        modelMs: 18400,
        toolMs: 9200,
      },
    },
  };
  Object.defineProperty(window, "CR166_DESIGN_FIXTURE", { value: DEMO_RUNTIME });

  const SUBAGENTS = {
    "sa-codex-1": {
      id: "sa-codex-1",
      cli: "codex",
      title: "核查 dispatch.rs 与搜索范围快照传递",
      status: "running",
      statusLabel: "运行中",
      activity: "正在调用 workbench.fs_grep 检索 merge_built_in_workbench · 已执行 3 次工具",
      duration: "12s",
      tokens: "4.8K",
      capShort: ["2 Skill", "2 MCP", "搜索 Worktree+1"],
      capabilitiesSnapshot: {
        skills: "已内联 rust-ipc-audit；已注入索引 3 项（已过滤 1 项停用技能）",
        mcps: "已注入 workbench、github-mcp 配置；本轮观察到 workbench 工具调用，github-mcp 等待连接确认；已安全跳过 linear-http（缺少授权）",
        tools: "24 项内置工作台工具（权限上限：auto，未裁剪写工具）",
        search: "本地：Worktree + 1 个会话授权目录；联网搜索：Tavily / Bing 按设置启用（网络未测）",
      },
      taskPrompt: "核查 src-tauri/src/commands/dispatch.rs 与 search_tools.rs 中子智能体 workbench 启动参数，确认 Worktree 与会话额外搜索目录传递边界，不泄露父会话浏览器桥。",
      thinking: "先定位 resolve_cli_subagent_provider_config 调用链，确认子智能体的 Worktree 搜索范围；再核对搜索根是否绑定 ChildScope lease，并在每次调用重验当前授权。",
      thinkingDur: "3.2s",
      tools: [
        { name: "workbench.fs_grep", summary: "检索 merge_built_in_workbench（命中 4 处）", state: "ok", input: '{"pattern":"merge_built_in_workbench","path":"src-tauri/src/commands"}', output: "dispatch.rs:633: merge_built_in_workbench(servers, &dir, project, feature, None)\ndispatch.rs:1029: merge_built_in_workbench(mcp_servers, &dir, pid, feature, Some(session_id))" },
        { name: "workbench.fs_read", summary: "读取 search_tools.rs:156-187", state: "ok", input: '{"path":"src-tauri/src/commands/search_tools.rs","offset":156,"limit":32}', output: "let workspace = super::chat_worktree::active(conn, project_id, ctx.session_id.as_deref())?;\n// session_id 为 None 时跳过了 Worktree 与 session_extra_dirs！" },
        { name: "workbench.fs_grep", summary: "核查 bug031_three_cli_capability_injection 测试断言", state: "ok", input: '{"pattern":"bug031_three_cli","path":"src-tauri/src/commands/dispatch.rs"}', output: "dispatch.rs:1757: assert!(!servers[0].args.iter().any(|arg| arg == \"--session-id\"));" },
      ],
      finalText: "已定位范围缺口：子智能体不携带普通 `--session-id`，搜索需要从可信 ChildScope lease 获取父 Worktree 映射与额外目录授权。每次工具调用重新检查 lease、代次和当前授权；快照文件只承载数据，不独立授予权限。",
    },
    "sa-claude-2": {
      id: "sa-claude-2",
      cli: "claude",
      title: "梳理思考过程与侧栏 CSS 冲突点",
      status: "done",
      statusLabel: "已完成",
      activity: "已完成 · 共调用 4 次工具，产出 3 处样式对齐建议",
      duration: "9s",
      tokens: "3.1K",
      capShort: ["1 Skill", "1 MCP", "只读裁剪 14 工具"],
      capabilitiesSnapshot: {
        skills: "已内联 ui-craft-review；已挂载过滤后的启用技能视图目录（3 项）",
        mcps: "已按 mcpServers 注入 workbench 配置；本轮观察到 workbench 工具调用（不推断其他 MCP 连接）",
        tools: "只读权限（plan）已于 tools/list 裁剪写工具，仅暴露 14 项只读工具",
        search: "本地：仅 Worktree 根（plan 档位不扩额外目录）；联网搜索：Tavily 按设置启用（网络未测）",
      },
      taskPrompt: "审查 src/modules/chat/ 下 4 份 CSS 文件在思考过程、工具块与子智能体展开时的宽度、缩进与间距冲突。",
      thinking: "对比 message-zcode.css、chat-reading-column.css、chat.css 与 chat-narrow.css 的选择器优先级，逐项核对缩进像素、圆角与窄栏留白。",
      thinkingDur: "2.1s",
      tools: [
        { name: "workbench.fs_read", summary: "读取 message-zcode.css 与 chat-reading-column.css", state: "ok", input: '{"paths":["src/modules/chat/message-zcode.css","src/modules/chat/chat-reading-column.css"]}', output: "冲突 1：思考正文 margin-left:27px vs 工具块 24px；\n冲突 2：思考块 margin-bottom:12px 与父级 gap:8px 叠加为 20px；\n冲突 3：窄栏 <=480px 左留白 34px + 嵌套 24px 挤占正文。" },
      ],
      finalText: "已完成 4 份样式文件核对：建议收敛为统一 CSS 变量（`--proc-indent`、`--proc-gap: 6px`、`--proc-radius: 8px`），取消折叠态过程头底线，并将主会话思考内的子智能体由 `<details>` 内联倾倒改为紧凑点击跳转卡。",
    },
    "sa-grok-approval": {
      id: "sa-grok-approval",
      cli: "grok",
      title: "验证远程测试机部署脚本",
      status: "approval",
      statusLabel: "等待审批",
      activity: "等待主会话审批：workbench.ssh_exec（只读查看服务状态）",
      duration: "16s",
      tokens: "2.2K",
      capShort: ["3 Skill 索引", "1 MCP (跳过 1 HTTP)"],
      capabilitiesSnapshot: {
        skills: "已注入 3 项启用技能索引（Grok 无需 --add-dir，由清单直达）",
        mcps: "workbench 已注入配置（本轮工具使用可见）；linear-http 因 Grok 不支持 HTTP 传输而跳过",
        tools: "24 项内置工作台工具（敏感写/远程命令走主会话审批桥）",
        search: "本地：Worktree 根；联网搜索：Tavily / Bing 按设置启用（网络未测）",
      },
      taskPrompt: "检查 staging 节点的健康端口状态，确认不需要改动配置。",
      thinking: "需要先通过工作台 ssh_exec 检查端口监听，因目标为远程主机，等待用户在主会话批准本次调用。",
      thinkingDur: "1.6s",
      tools: [
        { name: "workbench.ssh_exec", summary: "等待主会话用户审批…", state: "ok", input: '{"host":"staging-01","command":"ss -tlnp | grep 8080"}', output: "（等待主会话批准中）" },
      ],
      finalText: "（子智能体正挂起等待审批，批准后继续执行）",
    },
    "sa-fail-launch": {
      id: "sa-fail-launch",
      cli: "grok",
      title: "调用指定未授权 MCP 同步看板",
      status: "failed",
      statusLabel: "启动失败",
      activity: "启动失败 · 显式指定的 HTTP MCP「linear-http」尚未完成 OAuth 授权",
      duration: "0s",
      tokens: null,
      noRuntime: true,
      failReason: "LAUNCH_BLOCKED: 显式指定 mcpServers=[\"linear-http\"]，但该 HTTP MCP 当前认证状态为 unauthenticated。请前往「设置 → 能力管理 → MCP」完成授权，或省略 mcpServers 改由宿主跳过未授权服务。",
      capShort: ["启动前校验拒绝"],
    },
    "sa-history-missing": {
      id: "sa-history-missing",
      cli: "codex",
      title: "上一会话归档的基线性能采样",
      status: "stopped",
      statusLabel: "已停止",
      activity: "历史运行态已清理 · 本次重开会话后不再保留旧子会话进程记录",
      duration: "44s",
      tokens: "11.2K",
      noRuntime: true,
      unavailable: true,
      capShort: ["历史摘要"],
    },
  };

  const state = {
    scene: "sidebar-running",
    theme: "light",
    activeView: "main", // 'main' | 'subagent'
    activeAgentId: "sa-codex-1",
    capOpen: false,
    agentsMenuOpen: false,
    siblingMenuOpen: false,
    runStatus: "running",
    savedScrollTop: 0,
    memoryTier: "session",
    memoryItems: {
      session: [
        { kind: "事件", text: "保留当前 Worktree 排查假设", action: "→ 项目" },
        { kind: "偏好", text: "本轮先用只读核查", action: "→ 个人" },
        { kind: "任务", text: "确认子智能体搜索范围不含父会话浏览器授权", action: "→ 项目" },
        { kind: "线索", text: "复核 MCP 连接状态以本轮遥测为准", action: "→ 个人" },
        { kind: "待办", text: "检查思考区摘要与工具过程间距", action: "→ 项目" },
        { kind: "假设", text: "历史事件缺少能力快照时显示未上报", action: "→ 个人" },
      ],
      project: [
        { kind: "规范", text: "项目默认使用 pnpm 与离线定向测试", action: "→ 个人" },
        { kind: "架构", text: "前端和 Rust 命令按模块边界维护", action: "→ 个人" },
        { kind: "决策", text: "需求事实以 PRD 和 Story 为准", action: "→ 个人" },
        { kind: "环境", text: "桌面 UI 证据记录视口和主题", action: "→ 个人" },
        { kind: "约定", text: "UI-SCROLL-001 使用真实滚轮验证", action: "→ 个人" },
      ],
      personal: [
        { kind: "偏好", text: "技术协作说明使用简体中文", action: "降级" },
        { kind: "偏好", text: "先验证依据再更新任务状态", action: "降级" },
        { kind: "风格", text: "偏好简洁而可复核的交付说明", action: "降级" },
        { kind: "习惯", text: "变更前先核对当前未提交改动", action: "降级" },
        { kind: "偏好", text: "避免把未验证事项写成通过", action: "降级" },
      ],
    },
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function formatInlineCode(s) {
    return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  function toast(msg) {
    const host = $("toast-host");
    const el = document.createElement("div");
    el.className = "toast-msg";
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  function cliMarkHtml(cli) {
    const info = CLI_META[cli] || { badge: "AI", label: cli };
    return `<span class="cli-mark ${esc(cli)}" title="${esc(info.label)}">${esc(info.badge)}</span>`;
  }

  function svgChev(size = 13) {
    return `<svg class="chev" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 4 4 4-4 4"/></svg>`;
  }

  function svgIcon(kind) {
    if (kind === "think") return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2v-2a2 2 0 0 1-1-2Z"/><path d="M5.5 6.5h.01M8 6.5h.01M10.5 6.5h.01" stroke-width="1.9"/></svg>`;
    if (kind === "group") return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m8 2 5.5 3L8 8 2.5 5Z"/><path d="M2.5 8 8 11l5.5-3M2.5 11 8 14l5.5-3"/></svg>`;
    return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="3.6"/><path d="m10 10 3.5 3.5"/></svg>`;
  }

  function renderSubagentCard(agentId) {
    const a = SUBAGENTS[agentId];
    if (!a) return "";
    const statusCls = a.status;
    const isClickable = !a.noRuntime;
    const capTags = (a.capShort || []).map((t) => `<span class="sa-cap-chip">${esc(t)}</span>`).join("");
    const metrics = [a.duration, a.tokens ? `${a.tokens} tok` : null].filter(Boolean).join(" · ");

    if (isClickable) {
      return `
        <div class="sa-row-wrap" data-sa-card-wrap="${esc(a.id)}">
          <span class="sa-rail-node" aria-hidden="true">${cliMarkHtml(a.cli)}</span>
          <button type="button" class="sa-card is-${esc(statusCls)}" data-open-agent="${esc(a.id)}" aria-label="进入子智能体 ${esc(a.title)} 详情页">
            <div class="sa-card-top">
              <span class="sa-cli-name">${esc(CLI_META[a.cli]?.label || a.cli)}</span>
              <span class="sa-task-title ellipsis" title="${esc(a.title)}">${esc(a.title)}</span>
              <span class="status-pill ${esc(statusCls)}">${esc(a.statusLabel)}</span>
              <span class="sa-jump-hint">详情 ${svgChev(12)}</span>
            </div>
            <div class="sa-card-activity">
              <span class="sa-act-dot ${esc(statusCls)}" aria-hidden="true"></span>
              <span class="sa-act-text ellipsis" title="${esc(a.activity)}">${esc(a.activity)}</span>
            </div>
            <div class="sa-card-foot">
              <span class="sa-cap-tags">${capTags}</span>
              <span class="sa-metrics">${esc(metrics)}</span>
            </div>
          </button>
        </div>`;
    }

    return `
      <div class="sa-row-wrap" data-sa-card-wrap="${esc(a.id)}">
        <span class="sa-rail-node" aria-hidden="true">${cliMarkHtml(a.cli)}</span>
        <div class="sa-card is-${esc(statusCls)} is-static" data-static-agent="${esc(a.id)}">
          <div class="sa-card-top">
            <span class="sa-cli-name">${esc(CLI_META[a.cli]?.label || a.cli)}</span>
            <span class="sa-task-title ellipsis" title="${esc(a.title)}">${esc(a.title)}</span>
            <span class="status-pill ${esc(statusCls)}">${esc(a.statusLabel)}</span>
            ${a.unavailable ? `<span class="sa-metrics">记录不可用</span>` : ""}
          </div>
          <div class="sa-card-activity">
            <span class="sa-act-dot ${esc(statusCls)}" aria-hidden="true"></span>
            <span class="sa-act-text ellipsis" title="${esc(a.activity)}">${esc(a.activity)}</span>
          </div>
          <div class="sa-card-foot">
            <span class="sa-cap-tags">${capTags}</span>
            <span class="sa-metrics">${esc(metrics)}</span>
          </div>
          ${a.failReason ? `
            <details class="sa-fail-disclosure">
              <summary>查看失败原因 ${svgChev(11)}</summary>
              <pre class="sa-fail-reason">${esc(a.failReason)}</pre>
            </details>` : ""}
        </div>
      </div>`;
  }

  function currentSceneAgents() {
    if (state.scene === "subagent-edge") return ["sa-grok-approval", "sa-fail-launch", "sa-history-missing"];
    return ["sa-codex-1", "sa-claude-2"];
  }

  function renderMainMessages() {
    const msgs = $("main-msgs");
    const isCompleted = state.scene === "sidebar-completed";
    const isEdge = state.scene === "subagent-edge";
    const isRunning = !isCompleted && !isEdge && state.runStatus === "running";
    const procOpen = isCompleted ? "" : "open";
    const process = DEMO_RUNTIME.process;
    const processSummary = [`${process.thinking} 思考`, `${process.tools} 次工具`, `${process.agents} 个子智能体`].join(" · ");

    const turn1 = `
      <section class="chat-turn" data-turn-id="t1">
        <div class="msg-user-wrap">
          <div class="msg-user">先帮我排查一下：为什么开启 Worktree 之后，子智能体用本地搜索经常搜到主仓库？</div>
          <span class="msg-time">08:32</span>
        </div>
        <details class="proc-block" ${isCompleted ? "" : ""}>
          <summary class="proc-summary">
            <span class="proc-dot" aria-hidden="true"></span>
            <span class="proc-label">已工作 11s</span>
            <span class="proc-counts">1 思考 · 2 次工具</span>
            ${svgChev(14)}
          </summary>
          <div class="proc-body">
            <details class="think-block">
              <summary class="think-summary">
                <span class="p-ico think">${svgIcon("think")}</span>
                <span class="think-title">思考</span>
                <span class="think-dur">持续 1.8s</span>
                ${svgChev(13)}
              </summary>
              <div class="think-body">检查 dispatch.rs 向内置 workbench MCP 传入的命令行参数，重点核对 --session-id 与 search_tools.rs 读取 Worktree 的分支逻辑。</div>
            </details>
            <details class="tool-group">
              <summary class="tool-summary">
                <span class="p-ico group">${svgIcon("group")}</span>
                <span class="tool-summary-text">检索与读取 2 个文件（dispatch.rs、search_tools.rs）</span>
                <span class="tool-state ok">完成</span>
                ${svgChev(13)}
              </summary>
              <div class="tool-group-body">
                <details class="tool-item">
                  <summary class="tool-summary">
                    <span class="p-ico tool">${svgIcon("tool")}</span>
                    <span class="tool-summary-text">workbench.fs_grep · merge_built_in_workbench</span>
                    <span class="tool-state ok">完成</span>
                    ${svgChev(12)}
                  </summary>
                  <div class="tool-card-body">
                    <div class="tool-card-meta"><span>工作台·本地检索</span><span>·</span><span>命中 2 处</span></div>
                    <pre class="tool-pre">dispatch.rs:633  merge_built_in_workbench(servers, &amp;dir, project, feature, None)</pre>
                  </div>
                </details>
              </div>
            </details>
          </div>
        </details>
        <div class="msg-final">
          <p>已定位原因：<code>dispatch.rs:633</code> 为了防止子智能体继承父会话浏览器桥，把 <code>session_id</code> 传了 <code>None</code>，导致 <code>search_tools.rs:163</code> 读不到当前会话绑定的 Worktree 与额外授权目录。</p>
        </div>
      </section>`;

    let turn2 = "";
    if (isEdge) {
      turn2 = `
        <section class="chat-turn" data-turn-id="t2">
          <div class="msg-user-wrap">
            <div class="msg-user">派发 Grok 检查 staging 节点，并把结果同步到 Linear 看板。</div>
            <span class="msg-time">08:39</span>
          </div>
          <details class="proc-block" open>
            <summary class="proc-summary">
              <span class="proc-dot running" aria-hidden="true"></span>
              <span class="proc-label">工作中 16s</span>
              <span class="proc-counts">1 等待审批 · 1 启动失败 · 1 历史已停止</span>
              ${svgChev(14)}
            </summary>
            <div class="proc-body">
              ${renderSubagentCard("sa-grok-approval")}
              ${renderSubagentCard("sa-fail-launch")}
              ${renderSubagentCard("sa-history-missing")}
            </div>
          </details>
          <div class="msg-working-bar" role="status"><span class="spin" aria-hidden="true"></span><span>等待主会话审批或处理失败项…</span></div>
        </section>`;
    } else {
      turn2 = `
        <section class="chat-turn" data-turn-id="t2">
          <div class="msg-user-wrap">
            <div class="msg-user">把 Skill / MCP / Tool / Search 传递机制和思考区、侧栏 UI 一起梳理方案，并行派发 Codex 与 Claude 核查。</div>
            <span class="msg-time">08:40</span>
          </div>
          <details class="proc-block" id="active-proc" ${procOpen}>
            <summary class="proc-summary">
              <span class="proc-dot ${isRunning ? "running" : ""}" aria-hidden="true"></span>
              <span class="proc-label">${isRunning ? "工作中 18s" : "已工作 29s"}</span>
               <span class="proc-counts">${esc(processSummary)}</span>
              ${svgChev(14)}
            </summary>
            <div class="proc-body">
              <details class="think-block" ${isRunning ? "open" : ""}>
                <summary class="think-summary">
                  <span class="p-ico think">${svgIcon("think")}</span>
                  <span class="think-title">${isRunning ? "思考中" : "思考"}</span>
                  ${isRunning ? `<span class="think-live">并行拆分为后端能力传递核查（Codex）与前端思考过程样式核对（Claude），跳过未授权 HTTP MCP 避免阻断启动…</span>` : ""}
                  <span class="think-dur">持续 4.6s</span>
                  ${svgChev(13)}
                </summary>
                <div class="think-body" id="think-body-sample">1. 将任务拆为两个无重叠职责的子任务，并行派发：
   - Codex：核查 Skill 启用资源视图、MCP 资格分类、ChildScope 搜索授权与逐调用撤权复核；
   - Claude：以 plan 只读档（自动裁剪写工具至 14 项）核对 4 份 chat CSS 的缩进与圆角冲突。
2. 主会话思考区绝不内联倾倒子智能体对话长文，仅展示各子智能体当前在做什么（activity）与已传递能力数，点击卡片即可跳入 SubagentPanel 完整查看。
 3. 核对完成后汇总统一 PRD / LLD 与 UI-CR166-v1.2.1 可操作设计稿，保证浅/深色与 360px 窄栏零重叠、零横向溢出。</div>
              </details>

              <details class="tool-group">
                <summary class="tool-summary">
                  <span class="p-ico group">${svgIcon("group")}</span>
                  <span class="tool-summary-text">核对本轮能力快照（3 Skill · 2 MCP 已注入 · 1 跳过）</span>
                  <span class="tool-state ok">完成</span>
                  ${svgChev(13)}
                </summary>
                <div class="tool-group-body">
                  <details class="tool-item">
                    <summary class="tool-summary">
                      <span class="p-ico tool">${svgIcon("tool")}</span>
                      <span class="tool-summary-text">workbench.list_capabilities · 校验 Skill / MCP / Search</span>
                      <span class="tool-state ok">完成</span>
                      ${svgChev(12)}
                    </summary>
                    <div class="tool-card-body">
                      <div class="tool-card-meta"><span>能力快照</span><span>·</span><span>耗时 18ms</span></div>
                      <pre class="tool-pre">skills: [rust-ipc-audit, ui-craft-review, sql-index-check] (disabled: 1 filtered)
 mcps_injected: [workbench, github-mcp]
 mcps_connection: { workbench: "observed_tool_use", github-mcp: "pending" }
mcps_skipped: [{ name: "linear-http", reason: "HTTP OAuth 未授权" }]
search_scope: { worktree: "D:/worktrees/cr166-subagent", extraDirs: 1, web: ["Tavily","Bing"] }</pre>
                    </div>
                  </details>
                </div>
              </details>

              ${renderSubagentCard("sa-codex-1")}
              ${renderSubagentCard("sa-claude-2")}
            </div>
          </details>
          ${isCompleted ? `
            <div class="msg-final">
              <p>两路子智能体已完成核查，核心结论如下：</p>
              <ul>
                <li><strong>能力传递</strong>：过滤停用 Skill，并提供内联正文与受控相对资源访问；缺少授权的默认 MCP 分类跳过；工具目录与调用共用 ChildScope 权限；本地搜索在每次调用时重验 Worktree 和额外目录授权。</li>
                <li><strong>思考与子智能体 UI</strong>：思考区统一左侧时间轴与 <code>--proc-indent</code>，子智能体仅以紧凑跳转卡展示「他在干嘛」，点击卡片直达只读详情页核对完整对话与已传递能力快照。</li>
              </ul>
            </div>` : isRunning ? `
            <div class="msg-working-bar" role="status"><span class="spin" aria-hidden="true"></span><span>工作中 · 等待 Codex 子智能体返回最终核查…</span></div>` : `<div class="msg-working-bar" role="status">已停止本次生成</div>`}
        </section>`;
    }

    msgs.innerHTML = turn1 + turn2;

    // 绑定子智能体跳转卡点击
    msgs.querySelectorAll("[data-open-agent]").forEach((btn) => {
      btn.addEventListener("click", () => openSubagent(btn.getAttribute("data-open-agent")));
    });

    renderTurnNav();
    renderAgentsDropdown();
  }

  function formatStatsTokens(value) {
    if (value >= 1000000) return `${(value / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
    if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}K`;
    return String(value);
  }

  // CR-101：统计条只展示可信组/字段；完整态保留为明确标注的合成夹具，
  // 不把固定样例倒灌成真实用户 usage。软件对照 harness 必须消费同一 fixture 记录。
  function renderStatsBar() {
    const bar = $("stats-bar");
    if (!bar) return;
    const complete = state.scene === "stats-complete-synthetic";
    const stats = complete ? DEMO_RUNTIME.stats.completeSynthetic : DEMO_RUNTIME.stats.partialKnown;
    bar.dataset.statsFixture = complete ? "complete-synthetic" : "partial-known";
    bar.setAttribute("aria-label", complete ? "会话统计（合成夹具，非实际用户记录）" : "会话统计（仅展示可信字段）");
    const segments = [];
    const totalTokens = complete ? stats.tokensIn + stats.cacheRead + stats.tokensOut : null;
    if (Number.isFinite(stats.rounds) && Number.isFinite(stats.steps)) segments.push({ group: "session", text: `${stats.rounds} 轮 ${stats.steps} 步` });
    if (complete && Number.isFinite(stats.tokensIn) && Number.isFinite(stats.cacheRead) && Number.isFinite(stats.tokensOut)) {
      const cachePercent = Math.round((stats.cacheRead / (stats.tokensIn + stats.cacheRead)) * 100);
      segments.push({ group: "token", text: `${formatStatsTokens(totalTokens)} tok · 缓存 ${cachePercent}%` });
    }
    if (complete && Number.isFinite(stats.contextUsed) && Number.isFinite(stats.contextLimit) && stats.contextLimit > 0) {
      const contextPercent = Math.min(100, Math.max(0, Math.round((stats.contextUsed / stats.contextLimit) * 100)));
      segments.push({ group: "context", html: `<svg class="stats-context-ring" width="13" height="13" viewBox="0 0 12 12" aria-hidden="true"><circle class="stats-context-track" cx="6" cy="6" r="4.5" fill="none" stroke-width="1.5"/><circle data-context-fill cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5" pathLength="100" stroke-dasharray="${contextPercent} 100" transform="rotate(-90 6 6)"/></svg>${contextPercent}%` });
    }
    const detail = complete
      ? `<details class="stats-detail"><summary>统计详情</summary><div>窗口 ${formatStatsTokens(stats.contextUsed)} / ${formatStatsTokens(stats.contextLimit)} · 模型 ${stats.modelMs}ms · 工具 ${stats.toolMs}ms</div><small>tokensIn ${stats.tokensIn} · cacheRead ${stats.cacheRead} · tokensOut ${stats.tokensOut} · total ${totalTokens} · 合成夹具</small></details>`
      : "";
    bar.innerHTML = `${segments.map((segment) => `<span data-stats-group="${segment.group}">${segment.html || segment.text}</span>`).join("")}<em class="stats-provenance">${complete ? "合成夹具 · 三组可信统计" : "partial fixture · 仅已知字段 · 未上报组省略"}</em>${detail}`;
  }

  function renderRuntimeState() {
    const permissionChip = $("permission-chip");
    const permissionLabel = $("permission-label");
    const modelChip = $("model-chip");
    const sendButton = $("btn-send");
    if (permissionChip && permissionLabel) {
      permissionLabel.textContent = DEMO_RUNTIME.permission.label;
      permissionChip.title = DEMO_RUNTIME.permission.title;
    }
    if (modelChip) {
      modelChip.textContent = DEMO_RUNTIME.model.label;
      modelChip.title = DEMO_RUNTIME.model.title;
    }
    const hasDraft = Boolean($("composer-ta")?.value.trim());
    const running = state.runStatus === "running";
    const stop = running && !hasDraft;
    sendButton.dataset.action = stop ? "stop" : "send";
    sendButton.setAttribute("aria-label", stop ? "停止" : "发送");
    sendButton.title = stop ? "停止当前生成" : running ? "按设定立即发送或排队" : "发送消息";
    sendButton.disabled = !hasDraft && !running;
    sendButton.innerHTML = stop
      ? `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>`
      : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`;
  }

  function renderInheritedMemory(scene) {
    const wrap = $("memory-wrap");
    const pop = $("memory-popover");
    const btn = $("btn-memory-pop");
    if (!wrap || !pop || !btn) return;
    const visible = scene === "memory-inherited";
    wrap.hidden = !visible;
    pop.hidden = !visible;
    btn.setAttribute("aria-expanded", String(visible));
    if (visible) renderMemoryTier(state.memoryTier);
  }

  function renderMemoryTier(tier) {
    state.memoryTier = tier;
    const labels = { session: "本会话", project: "本项目", personal: "全局个人" };
    const rules = {
      session: "临时工作便签：仅本会话可见，会话删除自动清理；不进入个人知识库。",
      project: "项目长期记忆：仅本项目会话共享；不进入个人知识库。",
      personal: "全局个人记忆：跨项目通用；仅此层同步个人记忆知识库。",
    };
    document.querySelectorAll(".chat-mem-tab").forEach(tab => {
      const active = tab.dataset.tier === tier;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    const rows = state.memoryItems[tier];
    $("memory-tier-rule").textContent = rules[tier];
    $("memory-tier-list").innerHTML = rows.length ? rows.map((row, index) => `
      <div class="chat-mem-inherited-row" data-memory-row="${index}">
        <span class="chat-mem-kind">${esc(row.kind)}</span><span title="${esc(row.text)}">${esc(row.text)}</span>
        <span class="chat-mem-row-actions">${row.action ? `<button type="button" data-memory-flow="${index}">${esc(row.action)}</button>` : ""}<button type="button" data-memory-delete="${index}" aria-label="删除记忆">删除</button></span>
      </div>`).join("") : `<div class="chat-mem-empty">此范围暂无记忆</div>`;
    document.querySelector(`.chat-mem-tab[data-tier="${tier}"] b`).textContent = String(rows.length);
    $("memory-tier-list").querySelectorAll("[data-memory-flow]").forEach(button => button.addEventListener("click", () => {
      const row = rows.splice(Number(button.dataset.memoryFlow), 1)[0];
      const nextTier = tier === "session" ? (row.action.includes("个人") ? "personal" : "project") : tier === "project" ? "personal" : "project";
      state.memoryItems[nextTier].push({ ...row, action: nextTier === "personal" ? "降级" : "→ 个人" });
      renderMemoryTier(tier);
      toast(`合成演示：已将便签移至${labels[nextTier]}`);
    }));
    $("memory-tier-list").querySelectorAll("[data-memory-delete]").forEach(button => button.addEventListener("click", () => {
      rows.splice(Number(button.dataset.memoryDelete), 1);
      renderMemoryTier(tier);
      toast("合成演示：已从当前范围移除便签");
    }));
  }

  function renderTurnNav() {
    const nav = $("turn-nav");
    const items = [
      { id: "t1", title: "第 1 轮", summary: "排查开启 Worktree 后子智能体搜错主仓的原因" },
      { id: "t2", title: "第 2 轮", summary: state.scene === "subagent-edge" ? "派发 Grok 检查 staging 节点并同步 Linear" : "梳理 Skill/MCP/Tool/Search 传递与思考区 UI 方案" },
    ];
    nav.innerHTML = items.map((it, idx) => `
      <button type="button" class="turn-bar ${idx === items.length - 1 ? "active" : ""}" data-jump-turn="${it.id}" aria-label="跳转到${it.title}">
        <span class="turn-tip"><b>${it.title}</b><span>${esc(it.summary)}</span></span>
      </button>`).join("");
    nav.querySelectorAll("[data-jump-turn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        nav.querySelectorAll(".turn-bar").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const target = $("main-msgs").querySelector(`[data-turn-id="${btn.getAttribute("data-jump-turn")}"]`);
        target?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function renderAgentsDropdown() {
    const ids = currentSceneAgents();
    const started = ids.filter((id) => !SUBAGENTS[id].noRuntime).length;
    $("agents-count-label").textContent = `${started} 个子智能体`;
    const listHtml = ids.map((id) => {
      const a = SUBAGENTS[id];
      const tag = a.noRuntime ? "div" : "button";
      const attr = a.noRuntime ? "" : `type="button" data-drop-open="${esc(a.id)}"`;
      return `<${tag} class="drop-agent-row" ${attr}>
        ${cliMarkHtml(a.cli)}
        <span class="drop-agent-main">
          <b class="ellipsis">${esc(a.title)}</b>
          <span class="ellipsis">${esc(a.activity)}</span>
        </span>
        <span class="drop-agent-meta">
          <span class="status-pill ${esc(a.status)}">${esc(a.statusLabel)}</span>
          <span>${esc(a.duration)}</span>
        </span>
      </${tag}>`;
    }).join("");
    $("agents-dropdown").innerHTML = `
      <div class="chat-drop-h"><b>子智能体</b><span>点击进入只读详情</span></div>
      <div class="chat-drop-list">${listHtml}</div>`;
    $("agents-dropdown").querySelectorAll("[data-drop-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleAgentsMenu(false);
        openSubagent(btn.getAttribute("data-drop-open"));
      });
    });
  }

  function renderCapabilityPopover() {
    const c = SESSION_CAPABILITIES;
    const enabledSkills = c.skills.filter((s) => s.enabled);
    const disabledCount = c.skills.length - enabledSkills.length;
    $("cap-pop-body").innerHTML = `
      <div>
        <div class="cap-sec-title">Skill 技能<span>启用 ${enabledSkills.length} · 停用 ${disabledCount}（不传递）</span></div>
        <div class="cap-items">
          ${enabledSkills.map((s) => `<span class="cap-badge" title="${esc(s.summary)}"><span class="dot"></span>/${esc(s.name)}</span>`).join("")}
        </div>
      </div>
      <div>
        <div class="cap-sec-title">MCP 服务<span>已启用 2 · 待授权 1</span></div>
        <div class="cap-items">
          ${c.mcps.map((m) => `<span class="cap-badge ${m.status === "enabled" ? "muted" : "warn"}" title="${esc(m.note)}"><span class="dot"></span>${esc(m.name)} (${m.status === "enabled" ? "已启用配置" : "待授权·默认不注入"})</span>`).join("")}
          <span class="cap-badge muted">能力管理配置，非本轮注入快照；连接状态待 CLI 确认</span>
        </div>
      </div>
      <div>
        <div class="cap-sec-title">内置工具 Tools<span>已启用 ${c.tools.enabled}/${c.tools.total}</span></div>
        <div class="cap-items">
          <span class="cap-badge muted">只读子智能体（plan）的目录与调用均裁剪写工具</span>
        </div>
      </div>
      <div>
        <div class="cap-sec-title">搜索范围 Search<span>Worktree + ${c.search.extraDirs.length} 额外目录</span></div>
        <div class="cap-items">
          <span class="cap-badge"><span class="dot"></span>Worktree 根（自动继承）</span>
          <span class="cap-badge"><span class="dot"></span>${esc(c.search.extraDirs[0])}</span>
          <span class="cap-badge muted">联网搜索已启用：${esc(c.search.engines.join(" / "))}（网络未测）</span>
        </div>
      </div>`;
  }

  function renderSubagentDetail() {
    const a = SUBAGENTS[state.activeAgentId] || SUBAGENTS["sa-codex-1"];
    const siblings = currentSceneAgents().filter((id) => !SUBAGENTS[id].noRuntime);
    const idx = Math.max(0, siblings.indexOf(a.id));

    $("sa-crumb-title").textContent = a.title;
    $("sa-crumb-title").title = a.title;

    const pill = $("sa-status-pill");
    pill.className = `status-pill ${a.status}`;
    pill.textContent = a.statusLabel;

    if (siblings.length > 1) {
      $("sa-sibling-wrap").hidden = false;
      $("sa-sibling-label").textContent = `${idx + 1}/${siblings.length}`;
      $("sa-sibling-pop").innerHTML = siblings.map((id) => {
        const row = SUBAGENTS[id];
        return `<button type="button" class="sa-sib-item ${id === a.id ? "active" : ""}" data-switch-sib="${esc(id)}">
          ${cliMarkHtml(row.cli)}
          <span class="ellipsis">${esc(row.title)}</span>
        </button>`;
      }).join("");
      $("sa-sibling-pop").querySelectorAll("[data-switch-sib]").forEach((btn) => {
        btn.addEventListener("click", () => {
          toggleSiblingMenu(false);
          state.activeAgentId = btn.getAttribute("data-switch-sib");
          renderSubagentDetail();
        });
      });
    } else {
      $("sa-sibling-wrap").hidden = true;
    }

    const cliInfo = CLI_META[a.cli] || { label: a.cli, model: "模型未知" };
    $("sa-meta-bar").innerHTML = `
      ${cliMarkHtml(a.cli)}
      <b>${esc(cliInfo.label)}</b>
      <span>·</span><span>${esc(cliInfo.model)}</span>
      <span>·</span><span>${esc(a.duration)}</span>
      <span>·</span><span>${a.tokens ? `${esc(a.tokens)} tokens` : "tokens 未知"}</span>`;

    $("sa-cap-summary-text").textContent = `已传递能力：${(a.capShort || []).join(" · ")}`;
    const caps = a.capabilitiesSnapshot || {};
    $("sa-cap-detail").innerHTML = `
      <div class="sa-cap-row"><strong>Skill</strong><span>${esc(caps.skills || "未上报")}</span></div>
      <div class="sa-cap-row"><strong>MCP</strong><span>${esc(caps.mcps || "未上报")}</span></div>
      <div class="sa-cap-row"><strong>Tools</strong><span>${esc(caps.tools || "未上报")}</span></div>
      <div class="sa-cap-row"><strong>Search</strong><span>${esc(caps.search || "未上报")}</span></div>`;

    const toolsHtml = (a.tools || []).map((t) => `
      <details class="tool-item">
        <summary class="tool-summary">
          <span class="p-ico tool">${svgIcon("tool")}</span>
          <span class="tool-summary-text">${esc(t.name)} · ${esc(t.summary)}</span>
          <span class="tool-state ok">完成</span>
          ${svgChev(12)}
        </summary>
        <div class="tool-card-body">
          <pre class="tool-pre">${esc(t.input)}\n\n${esc(t.output)}</pre>
        </div>
      </details>`).join("");

    $("sa-msgs").innerHTML = `
      <section class="chat-turn">
        <div class="msg-user-wrap">
          <div class="msg-user">${esc(a.taskPrompt)}</div>
          <span class="msg-time">派发任务</span>
        </div>
        <details class="proc-block" open>
          <summary class="proc-summary">
            <span class="proc-dot ${a.status === "running" ? "running" : ""}" aria-hidden="true"></span>
            <span class="proc-label">${a.status === "running" ? "子智能体执行中" : "子智能体已工作"} ${esc(a.duration)}</span>
            <span class="proc-counts">1 思考 · ${(a.tools || []).length} 次工具</span>
            ${svgChev(14)}
          </summary>
          <div class="proc-body">
            <details class="think-block" open>
              <summary class="think-summary">
                <span class="p-ico think">${svgIcon("think")}</span>
                <span class="think-title">思考</span>
                <span class="think-dur">持续 ${esc(a.thinkingDur || "2.0s")}</span>
                ${svgChev(13)}
              </summary>
              <div class="think-body">${esc(a.thinking)}</div>
            </details>
            ${toolsHtml}
          </div>
        </details>
        <div class="msg-final"><p>${formatInlineCode(a.finalText)}</p></div>
      </section>`;
  }

  function openSubagent(agentId) {
    if (!SUBAGENTS[agentId] || SUBAGENTS[agentId].noRuntime) return;
    state.savedScrollTop = $("main-msgs").scrollTop;
    state.activeAgentId = agentId;
    state.activeView = "subagent";
    toggleCapPopover(false);
    toggleAgentsMenu(false);
    renderSubagentDetail();
    $("main-panel").hidden = true;
    $("subagent-panel").hidden = false;
    $("btn-sa-back").focus({ preventScroll: true });
  }

  function backToMain() {
    if (state.activeView === "main") return;
    state.activeView = "main";
    toggleSiblingMenu(false);
    $("subagent-panel").hidden = true;
    $("main-panel").hidden = false;
    $("main-msgs").scrollTop = state.savedScrollTop;
    $("composer-ta").focus({ preventScroll: true });
  }

  function toggleCapPopover(next) {
    state.capOpen = typeof next === "boolean" ? next : !state.capOpen;
    $("cap-popover").hidden = !state.capOpen;
    $("btn-cap-pop").setAttribute("aria-expanded", String(state.capOpen));
    if (state.capOpen) toggleAgentsMenu(false);
  }

  function toggleAgentsMenu(next) {
    state.agentsMenuOpen = typeof next === "boolean" ? next : !state.agentsMenuOpen;
    $("agents-dropdown").hidden = !state.agentsMenuOpen;
    $("btn-agents-menu").setAttribute("aria-expanded", String(state.agentsMenuOpen));
    if (state.agentsMenuOpen) toggleCapPopover(false);
  }

  function toggleSiblingMenu(next) {
    state.siblingMenuOpen = typeof next === "boolean" ? next : !state.siblingMenuOpen;
    $("sa-sibling-pop").hidden = !state.siblingMenuOpen;
    $("btn-sa-sibling").setAttribute("aria-expanded", String(state.siblingMenuOpen));
  }

  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
  }

  function applyScene(scene) {
    state.scene = scene || "sidebar-running";
    state.runStatus = state.scene === "sidebar-completed" ? "completed" : state.scene === "subagent-edge" ? "approval" : "running";
    $("scene-select").value = state.scene;
    const stage = $("stage");

    toggleCapPopover(false);
    toggleAgentsMenu(false);
    toggleSiblingMenu(false);

    if (state.scene === "dark") {
      applyTheme("dark");
      stage.dataset.mode = "sidebar";
    } else {
      if (state.scene !== "dark" && new URLSearchParams(location.search).get("theme") !== "dark") {
        applyTheme("light");
      }
      stage.dataset.mode = state.scene === "workbench-wide" ? "workbench" : state.scene === "narrow" ? "narrow" : "sidebar";
    }

    renderMainMessages();
    renderStatsBar();
    renderRuntimeState();
    renderInheritedMemory(state.scene);
    renderCapabilityPopover();
    syncScrollGutter();

    if (state.scene === "subagent-detail") {
      $("sa-cap-bar").open = true;
      openSubagent("sa-codex-1");
    } else {
      state.activeView = "main";
      $("subagent-panel").hidden = true;
      $("main-panel").hidden = false;
      if (state.scene === "capability-popover") {
        toggleCapPopover(true);
      }
      // 模拟真实会话贴底呈现，确保运行中/宽屏/深色/窄屏场景首屏同时看到思考过程与子智能体实时活动跳转卡
      const msgs = $("main-msgs");
      if (msgs && state.scene !== "sidebar-completed") {
        msgs.scrollTop = msgs.scrollHeight;
      }
    }
  }

  // 事件绑定
  $("scene-select").addEventListener("change", (e) => applyScene(e.target.value));
  $("theme-toggle").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
  $("btn-cap-pop").addEventListener("click", () => toggleCapPopover());
  $("btn-memory-pop").addEventListener("click", () => {
    const pop = $("memory-popover");
    const btn = $("btn-memory-pop");
    const next = pop.hidden;
    pop.hidden = !next;
    btn.setAttribute("aria-expanded", String(next));
  });
  document.querySelectorAll(".chat-mem-tab").forEach(tab => tab.addEventListener("click", () => renderMemoryTier(tab.dataset.tier)));
  $("memory-compose").addEventListener("submit", event => {
    event.preventDefault();
    const input = $("memory-note-input");
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    state.memoryItems[state.memoryTier].unshift({ kind: "便签", text, action: state.memoryTier === "personal" ? "降级" : "→ 个人" });
    input.value = "";
    renderMemoryTier(state.memoryTier);
    toast(`合成演示：已记录到${{ session: "本会话", project: "本项目", personal: "全局个人" }[state.memoryTier]}`);
  });
  $("memory-extract").addEventListener("click", () => toast("合成演示：已分流本会话便签；不会写入真实记忆"));
  $("memory-clear").addEventListener("click", () => {
    if (!window.confirm("清空此合成夹具中的本会话临时便签？")) return;
    state.memoryItems.session = [];
    renderMemoryTier(state.memoryTier);
    toast("合成演示：本会话临时便签已清空");
  });
  $("btn-cap-close").addEventListener("click", () => toggleCapPopover(false));
  $("btn-agents-menu").addEventListener("click", () => toggleAgentsMenu());
  $("btn-sa-back").addEventListener("click", backToMain);
  $("btn-sa-crumb-main").addEventListener("click", backToMain);
  $("btn-sa-footer-back").addEventListener("click", backToMain);
  $("btn-sa-sibling").addEventListener("click", () => toggleSiblingMenu());
  $("btn-open-search-grant").addEventListener("click", () => { toggleCapPopover(false); toast("示例：打开本会话「搜索授权」弹窗"); });
  $("btn-open-ability-settings").addEventListener("click", () => { toggleCapPopover(false); toast("示例：跳转「设置 → 能力管理」"); });
  $("btn-history").addEventListener("click", () => toast("示例：切换会话历史抽屉"));
  $("btn-new-session").addEventListener("click", () => toast("示例：新建 AI 会话"));
  $("wb-new-session").addEventListener("click", () => toast("合成演示：新会话会出现在工作台左侧历史中"));
  $("wb-history-search").addEventListener("input", event => {
    const query = event.target.value.trim().toLocaleLowerCase();
    document.querySelectorAll(".wb-session").forEach(row => { row.hidden = !row.textContent.toLocaleLowerCase().includes(query); });
  });
  document.querySelectorAll(".wb-session").forEach(row => row.addEventListener("click", () => {
    document.querySelectorAll(".wb-session").forEach(item => item.classList.toggle("active", item === row));
    toast(`合成演示：已选择会话「${row.textContent.trim()}」`);
  }));
  $("btn-send").addEventListener("click", () => {
    if ($("btn-send").dataset.action === "stop") {
      state.runStatus = "stopped";
      renderMainMessages();
      renderRuntimeState();
      return;
    }
    const val = $("composer-ta").value.trim();
    toast(val ? `示例已接收草稿（${val.length} 字），设计稿不调用真实模型` : "请输入演示内容");
  });
  $("composer-ta").addEventListener("input", () => renderRuntimeState());

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.capOpen) { e.preventDefault(); toggleCapPopover(false); return; }
    if (state.agentsMenuOpen) { e.preventDefault(); toggleAgentsMenu(false); return; }
    if (state.siblingMenuOpen) { e.preventDefault(); toggleSiblingMenu(false); return; }
    if (state.activeView === "subagent") { e.preventDefault(); backToMain(); }
  });

  function syncScrollGutter() {
    const msgs = $("main-msgs");
    const panel = $("main-panel");
    if (!msgs || !panel) return;
    const gutter = Math.max(0, msgs.offsetWidth - msgs.clientWidth);
    panel.style.setProperty("--scroll-gutter", `${gutter}px`);
  }
  window.addEventListener("resize", syncScrollGutter);

  // 初始化 URL 参数
  const q = new URLSearchParams(location.search);
  const initTheme = q.get("theme");
  if (initTheme === "dark" || initTheme === "light") applyTheme(initTheme);
  const initScene = q.get("scene");
  applyScene(initScene && $("scene-select").querySelector(`option[value="${initScene}"]`) ? initScene : "sidebar-running");
})();
