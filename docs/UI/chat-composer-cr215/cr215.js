/* UI-CR215-v2 可操作设计演示脚本（仅设计演示，不接入真实业务）
   交互：@ / / 触发与关闭、关键词过滤、空态只提示不显示标题、递归匹配文件名与相对路径、可选目录收窄；
         ! 在输入框为任务清单中的每条任务指定已配置 CLI（两步：任务 → CLI）；输入区 chip；任务 dock `! <cli>` 标记；
         发送后按仍待处理任务的指定附加 `[任务执行 CLI 指定]` 指令块，并演示平台主代理按任务派发独立子智能体。 */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(String(id).replace(/^#/, ""));
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- 设计夹具数据（与设计文档 §3 对应） ---------- */
  const FILES = [
    "src/modules/chat/Composer.tsx", "src/modules/chat/ChatPanel.tsx", "src/modules/chat/ModelPicker.tsx",
    "src/modules/chat/chat.css", "src/modules/chat/stats-bar.css", "src/modules/chat/workspace-changes.css",
    "src/modules/chat/WorkspaceChangesBar.tsx", "src/modules/chat/overlay.tsx", "src/modules/chat/ChatDock.tsx",
    "src/modules/workspace/WorkspaceHome.tsx", "src/modules/workspace/workspace.css",
    "src/booking/idempotency.ts", "src/booking/service.ts", "src/booking/routes/booking.ts",
    "src/inventory/snapshot.ts", "src/inventory/reserve.ts", "src/payments/callback.ts", "src/lib/retry.ts",
    "src-tauri/src/commands/fs.rs", "src-tauri/src/commands/fs_tree.rs", "src-tauri/src/commands/chat.rs",
    "src-tauri/src/commands/platform_agent.rs",
    "docs/PRD/CR-212-AI会话框四项体验调整.md", "docs/PRD/CR-215-AI会话引用空态递归与感叹号CLI指定.md",
    "docs/UI/chat-composer-cr215/index.html", "README.md", "package.json",
  ];
  const SESSIONS = [
    { id: "s2", title: "支付回调重试排查" }, { id: "s3", title: "库存快照一致性核对" }, { id: "s4", title: "预约槽位并发压测" },
  ];
  const KNOWLEDGE = [
    { id: "k1", title: "预约服务技术方案", sub: "工程知识库 · tech/booking.md" },
    { id: "k2", title: "幂等设计规范", sub: "工程知识库 · spec/idempotency.md" },
    { id: "k3", title: "回滚与补偿约定", sub: "工程知识库 · spec/rollback.md" },
  ];
  const SLASH_ITEMS = {
    goal: { name: "/goal", desc: "设置或查看长期任务目标" },
    skill: [
      { name: "frontend-design", desc: "已启用 · 随消息选择，不代表已执行" },
      { name: "docs-writer", desc: "已启用 · 随消息选择，不代表已执行" },
      { name: "test-planner", desc: "已启用 · 随消息选择，不代表已执行" },
    ],
    mcp: [
      { name: "playwright", desc: "6 个已发现工具 · 按消息请求", tools: [
        { name: "navigate", desc: "按消息请求，执行结果以真实事件为准" },
        { name: "screenshot", desc: "按消息请求，执行结果以真实事件为准" },
        { name: "click", desc: "按消息请求，执行结果以真实事件为准" },
      ] },
      { name: "codebase-memory", desc: "8 个已发现工具 · 按消息请求", tools: [
        { name: "search_graph", desc: "按消息请求，执行结果以真实事件为准" },
        { name: "trace_path", desc: "按消息请求，执行结果以真实事件为准" },
      ] },
    ],
    tool: [
      { name: "read_file", desc: "低风险 · 请求不代表审批或已调用" },
      { name: "run_command", desc: "中风险 · 请求不代表审批或已调用" },
      { name: "write_file", desc: "中风险 · 请求不代表审批或已调用" },
      { name: "web_fetch", desc: "低风险 · 请求不代表审批或已调用" },
    ],
  };
  const CLIS_ALL = [
    { id: "codex", name: "codex", version: "v0.1.0", desc: "Codex CLI · 已配置", logo: "◆" },
    { id: "claude", name: "claude", version: "v1.2.3", desc: "Claude CLI · 已配置", logo: "✳" },
    { id: "grok", name: "grok", version: "v0.3.1", desc: "Grok CLI · 已配置", logo: "⌁" },
    { id: "mimo", name: "mimo", version: "v0.9.0", desc: "MiMo CLI · 已配置", logo: "◈" },
  ];
  const TASKS_BASE = [
    { id: "t1", text: "检查预约创建幂等键校验" },
    { id: "t2", text: "补充退款回调幂等测试" },
    { id: "t3", text: "核对超时回滚后的库存快照一致性" },
  ];
  const TASK_STATE_LABEL = { pending: "待处理", running: "进行中", completed: "已完成", failed: "失败", cancelled: "已取消", awaiting_user: "待用户处理" };
  const TASK_GLYPH = { pending: "○", running: "◐", completed: "✓", failed: "✕", cancelled: "–", awaiting_user: "!" };

  const state = {
    theme: "light",
    scene: "at-empty",
    popover: null,
    trigger: null,
    query: { at: "", slash: "" },
    dirScope: "",
    dataState: "some",
    // 第 3 项：任务级 CLI 指定（仅平台主代理会话）
    sessionRunner: "platform",
    tasks: TASKS_BASE.map((t) => ({ ...t })),
    taskStates: { t1: "pending", t2: "pending", t3: "pending" },
    assignments: {},          // taskId -> cliId
    configuredClis: CLIS_ALL.map((c) => ({ ...c })),
    exclStep: "tasks",        // tasks | clis
    exclTaskId: null,
    exclMode: "normal",       // normal | empty | none | cli-main
    sent: null,               // { userText, directive, subagents: [{taskId, cli, name, state}] }
    toastCalls: 0,
  };
  const toastCalls = [];
  let toastTimer = 0;
  const toast = (msg, kind) => {
    toastCalls.push({ msg, kind: kind || "info", at: Date.now() });
    state.toastCalls = toastCalls.length;
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
    updateReadouts();
  };

  const match = (text, q) => String(text).toLowerCase().includes(String(q).toLowerCase());
  const cliById = (id) => state.configuredClis.find((c) => c.id === id) || null;
  const taskById = (id) => state.tasks.find((t) => t.id === id) || null;
  const taskIndex = (id) => state.tasks.findIndex((t) => t.id === id);
  const taskLabel = (id) => `任务${taskIndex(id) + 1}`;

  /* ---------- @ 递归文件检索 ---------- */
  const rankFile = (path, q) => {
    const name = path.split("/").pop().toLowerCase();
    const ql = q.toLowerCase();
    if (name === ql) return 0;
    if (name.startsWith(ql)) return 1;
    if (name.includes(ql)) return 2;
    const dir = path.toLowerCase().slice(0, path.length - path.split("/").pop().length);
    if (dir.includes(ql)) return 3;
    return 4;
  };
  function fileCandidates() {
    const q = state.query.at.trim();
    const scope = state.dirScope;
    let list = FILES.filter((p) => !scope || p.startsWith(`${scope}/`));
    if (q) list = list.filter((p) => match(p, q));
    if (q) list = list.slice().sort((a, b) => rankFile(a, q) - rankFile(b, q) || a.length - b.length || a.localeCompare(b));
    return list;
  }
  function dirCandidates() {
    if (state.query.at.trim()) return [];
    const prefix = state.dirScope ? `${state.dirScope}/` : "";
    const dirs = new Set();
    for (const p of FILES) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const idx = rest.indexOf("/");
      if (idx > 0) dirs.add(prefix + rest.slice(0, idx));
    }
    return Array.from(dirs).sort();
  }
  function atCollections() {
    const q = state.query.at.trim();
    const files = fileCandidates();
    const dirs = dirCandidates();
    const sessions = SESSIONS.filter((s) => !q || match(s.title, q));
    const knowledge = KNOWLEDGE.filter((n) => !q || match(`${n.title} ${n.sub}`, q));
    return { q, files, dirs, sessions, knowledge, total: files.length + sessions.length + knowledge.length };
  }
  function slashCollections() {
    const q = state.query.slash.trim();
    const has = (t) => !q || match(t, q);
    const goal = has(`${SLASH_ITEMS.goal.name} ${SLASH_ITEMS.goal.desc}`) ? SLASH_ITEMS.goal : null;
    const skills = SLASH_ITEMS.skill.filter((s) => has(`${s.name} ${s.desc}`));
    const mcps = SLASH_ITEMS.mcp
      .map((m) => (has(m.name) ? m : { ...m, tools: m.tools.filter((t) => has(`${t.name} ${t.desc}`)) }))
      .filter((m) => has(m.name) || m.tools.some((t) => has(`${t.name} ${t.desc}`)));
    const tools = SLASH_ITEMS.tool.filter((t) => has(`${t.name} ${t.desc}`));
    const total = (goal ? 1 : 0) + skills.length + mcps.reduce((n, m) => n + 1 + (has(m.name) ? m.tools.length : m.tools.filter((t) => has(`${t.name} ${t.desc}`)).length), 0) + tools.length;
    return { q, goal, skills, mcps, tools, total };
  }

  const EMPTY_TEXT = "没有匹配项";
  const hint = (text, role) => `<div class="chat-menu-hint"${role ? ` role="${role}"` : ""}>${esc(text)}</div>`;
  const emptyEl = (text) => `<div class="chat-ref-empty" role="status" aria-live="polite">${esc(text || EMPTY_TEXT)}</div>`;

  /* ---------- @ 渲染 ---------- */
  function renderAtBody() {
    const body = $("body-at");
    if (state.dataState === "loading") { body.innerHTML = hint("加载中…"); return; }
    if (state.dataState === "error") { body.innerHTML = hint("加载失败：目录不可访问（合成错误）", "alert"); return; }
    if (state.dataState === "empty") { body.innerHTML = emptyEl(); return; }
    const c = atCollections();
    if (c.total === 0) { body.innerHTML = emptyEl(); return; }
    let html = "";
    if (c.files.length) {
      html += `<div class="chat-ref-group-title">项目文件${state.dirScope ? ` · ${esc(state.dirScope)}` : ""}</div>`;
      if (c.dirs.length) {
        html += c.dirs.map((d) => `<button type="button" class="chat-ref-row dir" data-dir="${esc(d)}"><span class="name">${esc(d.split("/").pop())}/</span><span class="sub">进入目录</span></button>`).join("");
      }
      html += c.files.map((p) => {
        const name = p.split("/").pop();
        const dir = p.slice(0, p.length - name.length);
        return `<button type="button" class="chat-ref-row" data-pick="file" data-value="${esc(p)}"><span class="name">${esc(name)}</span><span class="sub">${esc(dir)}</span></button>`;
      }).join("");
    }
    if (c.sessions.length) {
      html += `<div class="chat-ref-group-title">当前项目会话</div>` + c.sessions.map((s) => `<button type="button" class="chat-ref-row" data-pick="session" data-value="${esc(s.id)}"><span class="name">${esc(s.title)}</span><span class="sub sub--desc">引用仅本项目会话正文</span></button>`).join("");
    }
    if (c.knowledge.length) {
      html += `<div class="chat-ref-group-title">已授权知识</div>` + c.knowledge.map((n) => `<button type="button" class="chat-ref-row" data-pick="knowledge" data-value="${esc(n.id)}"><span class="name">${esc(n.title)}</span><span class="sub sub--desc">${esc(n.sub)}</span></button>`).join("");
    }
    body.innerHTML = html;
  }

  /* ---------- / 渲染 ---------- */
  function renderSlashBody() {
    const body = $("body-slash");
    if (state.dataState === "loading") { body.innerHTML = hint("加载中…"); return; }
    if (state.dataState === "error") { body.innerHTML = hint("加载失败：能力列表读取失败（合成错误）", "alert"); return; }
    if (state.dataState === "empty") { body.innerHTML = emptyEl(); return; }
    const c = slashCollections();
    if (c.total === 0) { body.innerHTML = emptyEl(); return; }
    let html = "";
    if (c.goal) html += `<button type="button" class="chat-ref-row" data-pick="command" data-value="/goal"><span class="name">/goal</span><span class="sub sub--desc">${esc(c.goal.desc)}</span></button>`;
    if (c.skills.length) {
      html += `<div class="chat-ref-group-title">Skill</div>` + c.skills.map((s) => `<button type="button" class="chat-ref-row" data-pick="skill" data-value="/${esc(s.name)}"><span class="name">${esc(s.name)}</span><span class="sub sub--desc">${esc(s.desc)}</span></button>`).join("");
    }
    if (c.mcps.length) {
      html += `<div class="chat-ref-group-title">MCP</div>` + c.mcps.map((m) => {
        const tools = c.q && !match(m.name, c.q) ? m.tools : m.tools;
        return `<div class="chat-ref-group"><details open><summary>${esc(m.name)} · ${m.tools.length} 个已发现工具</summary>${tools.map((t) => `<button type="button" class="chat-ref-row" data-pick="command" data-value="/${esc(m.name)}/${esc(t.name)}"><span class="name">${esc(t.name)}</span><span class="sub sub--desc">${esc(t.desc)}</span></button>`).join("")}</details></div>`;
      }).join("");
    }
    if (c.tools.length) {
      html += `<div class="chat-ref-group-title">Tool</div>` + c.tools.map((t) => `<button type="button" class="chat-ref-row" data-pick="command" data-value="/${esc(t.name)}"><span class="name">${esc(t.name)}</span><span class="sub sub--desc">${esc(t.desc)}</span></button>`).join("");
    }
    body.innerHTML = html;
  }

  /* ---------- 任务 dock 与输入区 chip ---------- */
  function renderTasks() {
    const panel = $("todo-panel");
    if (!state.tasks.length) { panel.hidden = true; return; }
    panel.hidden = false;
    const counts = {};
    for (const t of state.tasks) { const s = state.taskStates[t.id] || "pending"; counts[s] = (counts[s] || 0) + 1; }
    const order = ["completed", "running", "pending", "failed", "cancelled", "awaiting_user"];
    $("todo-progress").textContent = order.filter((s) => counts[s]).map((s) => `${counts[s]} ${TASK_STATE_LABEL[s]}`).join(" · ");
    const expanded = $("todo-toggle").getAttribute("aria-expanded") !== "false";
    $("todo-list").hidden = !expanded;
    $("todo-list").innerHTML = state.tasks.map((t) => {
      const st = state.taskStates[t.id] || "pending";
      const cli = state.assignments[t.id] ? cliById(state.assignments[t.id]) : null;
      return `<li data-task-id="${esc(t.id)}" data-status="${esc(st)}" data-assigned="${cli ? esc(cli.id) : ""}">` +
        `<span class="chat-todo-glyph" role="img" aria-label="${esc(TASK_STATE_LABEL[st] || st)}" aria-hidden="true">${TASK_GLYPH[st] || "○"}</span>` +
        `<span class="chat-todo-text" title="${esc(t.text)}">${esc(t.text)}</span>` +
        (cli ? `<span class="chat-todo-cli" title="任务已指定由 ${esc(cli.name)} 执行" aria-label="任务已指定由 ${esc(cli.name)} 执行"><b>!</b>${esc(cli.name)}</span>` : "") +
        `<span class="chat-todo-state">${esc(TASK_STATE_LABEL[st] || st)}</span></li>`;
    }).join("");
  }
  function renderChips() {
    const box = $("task-chips");
    const ids = state.tasks.map((t) => t.id).filter((id) => state.assignments[id]);
    box.hidden = ids.length === 0;
    box.innerHTML = ids.map((id) => {
      const cli = cliById(state.assignments[id]);
      const t = taskById(id);
      return `<span class="chat-task-chip" data-chip-task="${esc(id)}" data-chip-cli="${esc(cli.id)}" title="任务已指定由 ${esc(cli.name)} 执行">` +
        `<b>!</b><span class="chip-task">${esc(taskLabel(id))} · ${esc(t.text)}</span><span aria-hidden="true">→</span><span class="chip-cli">${esc(cli.name)}</span>` +
        `<button type="button" class="chat-task-chip-x" data-chip-remove="${esc(id)}" aria-label="清除${esc(taskLabel(id))}的 CLI 指定">×</button></span>`;
    }).join("");
  }

  /* ---------- ! 浮层：任务 → CLI 两步 ---------- */
  function renderExclBody() {
    const body = $("body-excl");
    const sub = $("excl-sub");
    const title = $("excl-title");
    if (state.sessionRunner !== "platform") {
      title.textContent = "为任务指定 CLI";
      sub.textContent = "CLI 主会话";
      body.innerHTML = `<div class="excl-lock" role="status">当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话。</div>`;
      return;
    }
    if (!state.tasks.length) {
      title.textContent = "为任务指定 CLI";
      sub.textContent = "";
      body.innerHTML = emptyEl("当前会话还没有任务；先让 AI 列出任务后再用 ! 指定");
      return;
    }
    if (state.exclStep === "tasks") {
      title.textContent = "为任务指定 CLI";
      sub.textContent = "选择要指定 CLI 的任务";
      body.innerHTML = state.tasks.map((t, i) => {
        const st = state.taskStates[t.id] || "pending";
        const cli = state.assignments[t.id] ? cliById(state.assignments[t.id]) : null;
        const label = "任务" + (i + 1) + "：" + t.text + "，" + (TASK_STATE_LABEL[st] || st) + (cli ? "，已指定 " + cli.name : "，未指定 CLI");
        return '<button type="button" class="chat-ref-row task-row" data-task-choose="' + esc(t.id) + '" aria-label="' + esc(label) + '">' +
          `<span class="task-num">任务${i + 1}</span>` +
          `<span class="task-main"><b>${esc(t.text)}</b><span>${esc(TASK_STATE_LABEL[st] || st)}${st === "completed" || st === "cancelled" ? " · 不再派发" : ""}</span></span>` +
          (cli ? `<span class="task-assigned"><b>!</b>${esc(cli.name)}</span>` : "") +
          `<span class="task-arrow" aria-hidden="true">›</span></button>`;
      }).join("");
      return;
    }
    // step: clis
    const task = taskById(state.exclTaskId) || state.tasks[0];
    state.exclTaskId = task.id;
    title.textContent = `${taskLabel(task.id)} · 选择 CLI`;
    sub.textContent = `为「${task.text}」选择执行 CLI`;
    let html = `<button type="button" class="excl-back" data-excl-action="back">‹ 返回任务列表</button>`;
    if (!state.configuredClis.length) {
      html += emptyEl("未配置可用 CLI") +
        `<button type="button" class="chat-ref-row" data-excl-action="settings"><span class="name">前往 CLI 配置管理</span><span class="sub sub--desc">设置 → SDK 与 CLI</span></button>`;
      body.innerHTML = html;
      return;
    }
    const cur = state.assignments[task.id] || null;
    html += state.configuredClis.map((c) => {
      const sel = cur === c.id;
      return `<button type="button" class="chat-ref-row excl-row" data-cli-choose="${esc(c.id)}" aria-pressed="${sel}">` +
        `<span class="cli-logo" aria-hidden="true">${esc(c.logo)}</span>` +
        `<span class="excl-main"><b>${esc(c.name)}${sel ? ' <small>当前指定</small>' : ""}</b><span>${esc(c.desc)} · ${esc(c.version)}</span></span>` +
        `<span class="excl-state">${sel ? '<span class="excl-check" aria-label="当前选中">✓</span>' : ""}</span></button>`;
    }).join("");
    html += `<div class="excl-cancel"><button type="button" class="chat-ref-row excl-row" data-cli-clear="1" aria-pressed="${cur === null}">` +
      `<span class="cli-logo" aria-hidden="true">↺</span><span class="excl-main"><b>不指定${cur === null ? ' <small>当前</small>' : ""}</b><span>不绑定 CLI，由平台主代理按实际情况决定是否派发子智能体</span></span>` +
      `<span class="excl-state">${cur === null ? '<span class="excl-check" aria-label="当前选中">✓</span>' : ""}</span></button></div>`;
    body.innerHTML = html;
  }

  /* ---------- 浮层开关 ---------- */
  const popEls = { at: "pop-at", slash: "pop-slash", excl: "pop-excl" };
  const popBtns = { at: "btn-at", slash: "btn-slash", excl: "btn-excl" };
  function renderOpenPopover() {
    if (state.popover === "at") {
      renderAtBody();
      const scope = $("at-scope");
      scope.hidden = !state.dirScope;
      if (state.dirScope) $("at-scope-path").textContent = state.dirScope;
      $("search-at").value = state.query.at;
      $("pop-at").setAttribute("aria-busy", state.dataState === "loading" ? "true" : "false");
    } else if (state.popover === "slash") {
      renderSlashBody();
      $("search-slash").value = state.query.slash;
      $("pop-slash").setAttribute("aria-busy", state.dataState === "loading" ? "true" : "false");
    } else if (state.popover === "excl") {
      renderExclBody();
      $("pop-excl").setAttribute("aria-busy", "false");
    }
    updateReadouts();
  }
  function closePopover(restoreFocus) {
    if (!state.popover) return;
    const trigger = state.trigger;
    const was = state.popover;
    state.popover = null;
    state.trigger = null;
    Object.values(popEls).forEach((id) => { $(id).hidden = true; });
    Object.values(popBtns).forEach((id) => $(id).setAttribute("aria-expanded", "false"));
    if (restoreFocus) {
      const target = trigger === $("chat-ta") ? $("chat-ta") : $(popBtns[was]);
      try { target.focus({ preventScroll: true }); } catch { /* noop */ }
    }
    updateReadouts();
  }
  function openPopover(name, trigger) {
    if (!popEls[name]) return;
    if (state.popover === name) { closePopover(true); return; }
    Object.values(popEls).forEach((id) => { $(id).hidden = true; });
    $(popEls[name]).hidden = false;
    state.popover = name;
    state.trigger = trigger || $(popBtns[name]) || null;
    Object.entries(popBtns).forEach(([k, id]) => $(id).setAttribute("aria-expanded", String(k === name)));
    renderOpenPopover();
  }

  /* ---------- 选择行为 ---------- */
  function applyTaskCli(taskId, cliId) {
    if (state.sessionRunner !== "platform") return;
    if (cliId === null) delete state.assignments[taskId];
    else if (cliById(cliId)) state.assignments[taskId] = cliId;
    renderTasks();
    renderChips();
    closePopover(false);
    $("chat-ta").focus({ preventScroll: true });
  }
  function pickReference(kind, value) {
    const ta = $("chat-ta");
    const token = kind === "file" ? `@${value} ` : kind === "session" ? `@会话:${value} ` : kind === "knowledge" ? `@知识:${value} ` : value;
    ta.value = `${ta.value}${token}`.trimStart();
    closePopover(true);
    $("chat-ta").focus({ preventScroll: true });
  }

  /* ---------- 发送：附加 [任务执行 CLI 指定] 指令块并演示派发结果 ---------- */
  function buildDirective() {
    const lines = [];
    for (const t of state.tasks) {
      const st = state.taskStates[t.id] || "pending";
      if (st !== "pending") continue;
      const cli = state.assignments[t.id] ? cliById(state.assignments[t.id]) : null;
      if (!cli) continue;
      lines.push(`- ${taskLabel(t.id)}「${t.text}」：由 ${cli.name} 执行`);
    }
    if (!lines.length) return "";
    return `[任务执行 CLI 指定]\n${lines.join("\n")}`;
  }
  function renderSent() {
    const box = $("sent-stream");
    if (!state.sent) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    const { userText, directive, subagents } = state.sent;
    const cards = subagents.map((sa) => {
      const stLabel = sa.state === "running" ? "运行中" : sa.state === "done" ? "已完成" : "未派发";
      return `<div class="subagent-card${sa.state === "pending" ? " is-pending" : ""}" data-subagent-cli="${esc(sa.cli)}" data-subagent-task="${esc(sa.taskId)}" data-subagent-state="${esc(sa.state)}">` +
        `<span class="sa-ico" aria-hidden="true">${esc((cliById(sa.cli) || {}).logo || "·")}</span>` +
        `<span class="sa-main"><b>${esc(sa.name)}</b><span>${esc(taskLabel(sa.taskId))} · ${esc((taskById(sa.taskId) || {}).text || "")}</span></span>` +
        `<span class="sa-cli" title="请求目标 CLI">${esc(sa.cli)}</span>` +
        `<span class="sa-state ${esc(sa.state)}">${stLabel}</span></div>`;
    }).join("");
    box.innerHTML = `<article class="turn"><div class="msg-user"><div class="user-bubble">${esc(userText)}${directive ? `<div class="sent-directive" data-sent-directive="true">${esc(directive)}</div>` : ""}</div></div></article>` +
      `<article class="turn">${cards ? `<div class="subagent-list" data-subagent-list="true" style="display:flex;flex-direction:column;gap:6px">${cards}</div>` : ""}` +
      `<div class="msg-assistant sent-reply"><p data-sent-reply="true">${esc(state.sent.reply || "")}</p></div></article>`;
    $("chat-body").scrollTop = $("chat-body").scrollHeight;
  }
  function sendMessage(textArg) {
    const ta = $("chat-ta");
    const text = (typeof textArg === "string" ? textArg : ta.value).trim();
    if (!text) return false;
    if (state.sessionRunner !== "platform") return false;
    const directive = buildDirective();
    const subagents = [];
    let dispatched = 0;
    for (const t of state.tasks) {
      const st = state.taskStates[t.id] || "pending";
      const cli = state.assignments[t.id] ? cliById(state.assignments[t.id]) : null;
      if (st === "pending" && cli) {
        subagents.push({ taskId: t.id, cli: cli.id, name: `${taskLabel(t.id)} · ${t.text}`, state: "running" });
        state.taskStates[t.id] = "running";
        dispatched += 1;
      }
    }
    const unassigned = state.tasks.filter((t) => (state.taskStates[t.id] || "pending") === "pending" && !state.assignments[t.id]);
    const parts = [];
    if (dispatched) parts.push(`已按任务指定派发 ${dispatched} 个独立子智能体：${subagents.map((s) => `${taskLabel(s.taskId)} 由 ${s.cli} 执行`).join("，")}。`);
    if (unassigned.length) parts.push(`${unassigned.map((t) => taskLabel(t.id)).join("、")} 未指定 CLI，由我按实际情况直接处理。`);
    parts.push("各子智能体完成后我会汇总结果与改动。");
    state.sent = { userText: text, directive, subagents, reply: parts.join("") };
    if (typeof textArg !== "string") ta.value = "";
    renderTasks();
    renderSent();
    updateReadouts();
    return true;
  }

  /* ---------- 事件绑定 ---------- */
  $("theme").addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = state.theme;
    $("theme").textContent = state.theme === "dark" ? "切换浅色" : "切换深色";
    requestAnimationFrame(updateReadouts);
  });
  $("scene-select").addEventListener("change", (e) => applyScene(e.target.value));
  $("todo-toggle").addEventListener("click", () => {
    const expanded = $("todo-toggle").getAttribute("aria-expanded") !== "false";
    $("todo-toggle").setAttribute("aria-expanded", String(!expanded));
    renderTasks();
  });

  $("search-at").addEventListener("input", (e) => { state.query.at = e.target.value; state.dataState = "some"; renderOpenPopover(); });
  $("search-slash").addEventListener("input", (e) => { state.query.slash = e.target.value; state.dataState = "some"; renderOpenPopover(); });
  $("at-scope-back").addEventListener("click", () => { state.dirScope = ""; state.dataState = "some"; renderOpenPopover(); });

  $("body-at").addEventListener("click", (e) => {
    const dir = e.target.closest("[data-dir]");
    if (dir) { state.dirScope = dir.getAttribute("data-dir"); state.dataState = "some"; renderOpenPopover(); return; }
    const row = e.target.closest("[data-pick]");
    if (row) pickReference(row.getAttribute("data-pick"), row.getAttribute("data-value"));
  });
  $("body-slash").addEventListener("click", (e) => {
    const row = e.target.closest("[data-pick]");
    if (row) pickReference(row.getAttribute("data-pick"), row.getAttribute("data-value"));
  });
  $("body-excl").addEventListener("click", (e) => {
    const taskRow = e.target.closest("[data-task-choose]");
    if (taskRow) {
      state.exclTaskId = taskRow.getAttribute("data-task-choose");
      state.exclStep = "clis";
      renderOpenPopover();
      return;
    }
    const cliRow = e.target.closest("[data-cli-choose]");
    if (cliRow) { applyTaskCli(state.exclTaskId || state.tasks[0].id, cliRow.getAttribute("data-cli-choose")); return; }
    if (e.target.closest("[data-cli-clear]")) { applyTaskCli(state.exclTaskId || state.tasks[0].id, null); return; }
    const act = e.target.closest("[data-excl-action]");
    if (!act) return;
    const action = act.getAttribute("data-excl-action");
    if (action === "back") { state.exclStep = "tasks"; renderOpenPopover(); return; }
    if (action === "settings") {
      $("excl-note").hidden = false;
      $("excl-note").removeAttribute("role");
      $("excl-note").textContent = "设计演示：前往 设置 → SDK 与 CLI 配置并启用 CLI 后，再回到此处选择。";
    }
  });
  $("task-chips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-chip-remove]");
    if (btn) applyTaskCli(btn.getAttribute("data-chip-remove"), null);
  });
  $("btn-send").addEventListener("click", () => { sendMessage(); });

  $("btn-at").addEventListener("click", (e) => { if (state.popover === "at") return closePopover(true); state.dataState = "some"; openPopover("at", e.currentTarget); });
  $("btn-slash").addEventListener("click", (e) => { if (state.popover === "slash") return closePopover(true); state.dataState = "some"; openPopover("slash", e.currentTarget); });
  $("btn-excl").addEventListener("click", (e) => { if (state.popover === "excl") return closePopover(true); state.exclStep = "tasks"; state.exclTaskId = null; openPopover("excl", e.currentTarget); });
  qsa("[data-close]").forEach((b) => b.addEventListener("click", () => { closePopover(true); }));

  const ta = $("chat-ta");
  ta.addEventListener("input", () => {
    const caret = ta.selectionStart;
    const before = ta.value.slice(0, caret);
    const at = /(?:^|\s)@([^\s@"]*)$/u.exec(before);
    const slash = /(?:^|\s)\/([^\s/@]*)$/u.exec(before);
    const excl = /(?:^|\s)!([^\s!]*)$/u.exec(before);
    if (at) {
      state.query.at = at[1] || ""; state.dirScope = ""; state.dataState = "some";
      if (state.popover !== "at") openPopover("at", ta); else renderOpenPopover();
    } else if (slash) {
      state.query.slash = slash[1] || ""; state.dataState = "some";
      if (state.popover !== "slash") openPopover("slash", ta); else renderOpenPopover();
    } else if (excl) {
      if (state.popover !== "excl") { state.exclStep = "tasks"; state.exclTaskId = null; openPopover("excl", ta); } else renderOpenPopover();
    } else if (state.popover && state.trigger === ta) {
      closePopover(false);
    }
  });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closePopover(true); return; }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && state.popover) {
      const rows = qsa(".chat-refpop:not([hidden]) .chat-refpop-body button.chat-ref-row");
      if (!rows.length) return;
      e.preventDefault();
      const idx = rows.indexOf(document.activeElement);
      const next = rows[(idx + (e.key === "ArrowDown" ? 1 : (idx < 0 ? rows.length - 1 : -1)) + rows.length) % rows.length];
      next.focus({ preventScroll: true });
    }
    if (e.key === "Enter" && state.popover && document.activeElement && document.activeElement.closest && document.activeElement.closest(".chat-refpop")) {
      e.preventDefault();
      document.activeElement.click();
    }
  });

  document.addEventListener("pointerdown", (e) => {
    if (!state.popover) return;
    const pop = $(popEls[state.popover]);
    const triggers = [$("btn-at"), $("btn-slash"), $("btn-excl"), ta, $("task-chips")];
    if (!pop.contains(e.target) && !triggers.some((t) => t && t.contains(e.target))) closePopover(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.popover) { e.preventDefault(); closePopover(true); }
  });

  /* ---------- 读数与测量 ---------- */
  const round = (n, d = 1) => { const p = 10 ** d; return Math.round(n * p) / p; };
  function measure() {
    const card = $("composer-card");
    const panel = $("chat-panel");
    const cr = card.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const pop = state.popover ? $(popEls[state.popover]) : null;
    let popInfo = null;
    if (pop) {
      const r = pop.getBoundingClientRect();
      const emptyEls = qsa(".chat-ref-empty", pop);
      const hints = qsa(".chat-menu-hint", pop);
      popInfo = {
        name: pop.id,
        left: round(r.left, 2), right: round(r.right, 2), width: round(r.width, 2), top: round(r.top, 2), bottom: round(r.bottom, 2),
        cardLeft: round(cr.left, 2), cardRight: round(cr.right, 2), cardWidth: round(cr.width, 2),
        deltaLeft: round(r.left - cr.left, 2), deltaRight: round(cr.right - r.right, 2), deltaWidth: round(r.width - cr.width, 2),
        groupTitles: qsa(".chat-ref-group-title", pop).length,
        rows: qsa(".chat-ref-row", pop).length,
        emptyText: emptyEls.length ? emptyEls[0].textContent.trim() : null,
        hints: hints.map((h) => h.textContent.trim()),
        alertText: qsa('[role="alert"]', pop).map((e) => e.textContent.trim()),
        role: pop.getAttribute("role"),
        ariaLabel: pop.getAttribute("aria-label"),
        ariaBusy: pop.getAttribute("aria-busy"),
        scrollable: (() => { const body = qs(".chat-refpop-body", pop); return Boolean(body && body.scrollHeight > body.clientHeight); })(),
        step: pop.id === "pop-excl" ? state.exclStep : null,
      };
    }
    const chips = qsa(".chat-task-chip", $("task-chips")).map((c) => ({ taskId: c.getAttribute("data-chip-task"), cli: c.getAttribute("data-chip-cli"), text: c.innerText.replace(/\n+/g, " ").trim() }));
    const taskRows = qsa("#todo-list li").map((li) => ({ id: li.getAttribute("data-task-id"), state: li.getAttribute("data-status"), assigned: li.getAttribute("data-assigned") || null, text: li.querySelector(".chat-todo-text")?.textContent || "", badge: li.querySelector(".chat-todo-cli")?.textContent.trim() || null }));
    const sentDirective = qs("#sent-stream [data-sent-directive]")?.textContent || null;
    const subagents = qsa("#sent-stream .subagent-card").map((c) => ({ cli: c.getAttribute("data-subagent-cli"), task: c.getAttribute("data-subagent-task"), state: c.getAttribute("data-subagent-state"), text: c.innerText.replace(/\n+/g, " ").trim() }));
    return {
      scene: state.scene,
      theme: state.theme,
      panelWidth: round(pr.width, 1),
      cardWidth: round(cr.width, 1),
      cardTop: round(cr.top, 2),
      popover: popInfo,
      sessionRunner: state.sessionRunner,
      tasks: { count: state.tasks.length, progress: $("todo-progress").textContent, rows: taskRows },
      assignments: { ...state.assignments },
      chips,
      sent: state.sent ? { userText: state.sent.userText, directive: state.sent.directive, reply: state.sent.reply, subagents } : null,
      sentDirective,
      configuredClis: state.configuredClis.length,
      toastCalls: toastCalls.length,
      toastHidden: $("toast").hidden,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 0.5,
      popBodyOverflowX: pop ? (() => { const body = qs(".chat-refpop-body", pop); return Boolean(body && body.scrollWidth > body.clientWidth + 1); })() : false,
    };
  }
  function updateReadouts() {
    const m = measure();
    $("rd-pop").textContent = m.popover ? m.popover.name.replace("pop-", "") : "未打开";
    $("rd-titles").textContent = m.popover ? String(m.popover.groupTitles) : "0";
    $("rd-rows").textContent = m.popover ? String(m.popover.rows) : "0";
    $("rd-empty").textContent = m.popover ? (m.popover.emptyText || (m.popover.alertText[0] ? "错误" : "—")) : "—";
    const ids = state.tasks.map((t) => t.id).filter((id) => state.assignments[id]);
    $("rd-cli").textContent = ids.length ? ids.map((id) => `${taskLabel(id)}→${state.assignments[id]}`).join(" · ") : "未指定";
    $("rd-toast").textContent = String(m.toastCalls);
  }

  /* ---------- 场景 ---------- */
  function resetBase() {
    closePopover(false);
    state.query = { at: "", slash: "" };
    state.dirScope = "";
    state.dataState = "some";
    state.sessionRunner = "platform";
    state.tasks = TASKS_BASE.map((t) => ({ ...t }));
    state.taskStates = { t1: "pending", t2: "pending", t3: "pending" };
    state.assignments = {};
    state.configuredClis = CLIS_ALL.map((c) => ({ ...c }));
    state.exclStep = "tasks";
    state.exclTaskId = null;
    state.exclMode = "normal";
    state.sent = null;
    $("excl-note").hidden = true;
    $("toast").hidden = true;
    renderTasks();
    renderChips();
    renderSent();
  }
  function applyScene(scene) {
    resetBase();
    state.scene = scene;
    $("scene-select").value = scene;
    const openExcl = (step, taskId) => { state.exclStep = step || "tasks"; state.exclTaskId = taskId || null; openPopover("excl", $("btn-excl")); };
    switch (scene) {
      case "at-empty": state.query.at = "zzz-不存在"; openPopover("at", $("btn-at")); break;
      case "at-all": state.query.at = ""; openPopover("at", $("btn-at")); break;
      case "at-deep": state.query.at = "Composer"; openPopover("at", $("btn-at")); break;
      case "at-some": state.query.at = "booking"; openPopover("at", $("btn-at")); break;
      case "at-loading": state.query.at = ""; state.dataState = "loading"; openPopover("at", $("btn-at")); break;
      case "at-error": state.query.at = ""; state.dataState = "error"; openPopover("at", $("btn-at")); break;
      case "slash-empty": state.query.slash = "zzz-不存在"; openPopover("slash", $("btn-slash")); break;
      case "slash-some": state.query.slash = "play"; openPopover("slash", $("btn-slash")); break;
      case "slash-loading": state.query.slash = ""; state.dataState = "loading"; openPopover("slash", $("btn-slash")); break;
      case "slash-error": state.query.slash = ""; state.dataState = "error"; openPopover("slash", $("btn-slash")); break;
      case "task-excl-tasks": openExcl("tasks"); break;
      case "task-excl-clis": openExcl("clis", "t1"); break;
      case "task-excl-assigned":
        state.assignments = { t1: "codex", t2: "claude" }; renderTasks(); renderChips(); break;
      case "task-excl-empty": state.tasks = []; renderTasks(); renderChips(); openExcl("tasks"); break;
      case "task-excl-none": state.configuredClis = []; openExcl("clis", "t1"); break;
      case "task-excl-cli-main": state.sessionRunner = "cli"; openExcl("tasks"); break;
      case "task-excl-sent":
        state.assignments = { t1: "codex", t2: "claude" };
        renderTasks(); renderChips();
        sendMessage("按任务清单推进，遇到问题随时汇报");
        break;
      case "closed":
        state.assignments = { t1: "codex", t2: "claude" }; renderTasks(); renderChips(); break;
      default: state.query.at = "zzz-不存在"; openPopover("at", $("btn-at"));
    }
    renderTasks();
    renderChips();
    updateReadouts();
  }

  window.__cr215 = {
    toastCalls,
    measure,
    setScene: (s) => applyScene(s),
    setTheme: (t) => {
      state.theme = t === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = state.theme;
      $("theme").textContent = state.theme === "dark" ? "切换浅色" : "切换深色";
      requestAnimationFrame(updateReadouts);
    },
    openPopover: (name) => { state.dataState = "some"; if (name === "excl") { state.exclStep = "tasks"; state.exclTaskId = null; } openPopover(name, $(popBtns[name])); },
    closePopover: (restore) => closePopover(Boolean(restore)),
    setQuery: (name, q) => { state.query[name] = q; state.dataState = "some"; if (state.popover === name) renderOpenPopover(); },
    setDataState: (s) => { state.dataState = s; if (state.popover === "at" || state.popover === "slash") renderOpenPopover(); },
    chooseTask: (taskId) => { state.exclTaskId = taskId; state.exclStep = "clis"; if (state.popover === "excl") renderOpenPopover(); },
    chooseCli: (cliId) => applyTaskCli(state.exclTaskId || state.tasks[0]?.id, cliId),
    clearTaskCli: (taskId) => applyTaskCli(taskId, null),
    backToTasks: () => { state.exclStep = "tasks"; if (state.popover === "excl") renderOpenPopover(); },
    send: (text) => sendMessage(text),
    setTaskState: (taskId, st) => { state.taskStates[taskId] = st; renderTasks(); updateReadouts(); },
    state: () => ({ ...state, tasks: state.tasks.map((t) => ({ ...t })), assignments: { ...state.assignments }, configuredClis: state.configuredClis.map((c) => ({ ...c })) }),
    resetToast: () => { toastCalls.length = 0; state.toastCalls = 0; clearTimeout(toastTimer); $("toast").hidden = true; updateReadouts(); },
    demoToast: (msg, kind) => toast(msg || "示例提示", kind || "info"),
    updateReadouts,
  };

  /* ---------- 初始化 ---------- */
  const query = new URLSearchParams(location.search);
  if (query.get("theme") === "dark") { state.theme = "dark"; document.documentElement.dataset.theme = "dark"; $("theme").textContent = "切换浅色"; }
  else { state.theme = "light"; document.documentElement.dataset.theme = "light"; }
  const qScene = query.get("scene");
  applyScene(qScene && $("scene-select").querySelector(`option[value="${qScene}"]`) ? qScene : "at-empty");
  updateReadouts();
})();