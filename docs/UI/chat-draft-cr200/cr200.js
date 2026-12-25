/* UI-CR200-v1：仅合成数据与内存交互，不接真实接口，不读取用户数据。
   演示：未发送新会话为项目草稿态（不写历史/不计数）；空白离开丢弃；
   有内容草稿按项目保存并在再次新建时恢复；首条消息发送后提升为正式会话（置顶仍在前，新会话非置顶第一）。 */
(() => {
  "use strict";
  const $ = (sel) => document.querySelector(sel);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const EMPTY_DRAFT = () => ({ text: "", refs: [], atts: [], runtime: "platform", model: "mimo-v2.5-pro" });
  const sampleDraft = () => ({
    text: "请帮我梳理预约表单的校验规则，并补充异常路径测试。",
    refs: [{ display: "README.md" }],
    atts: [{ name: "表单截图.png" }],
    runtime: "cli",
    model: "claude-sonnet",
  });
  const hasContent = (draft) => Boolean(draft && ((draft.text || "").trim() || (draft.refs && draft.refs.length) || (draft.atts && draft.atts.length)));
  const params = new URLSearchParams(location.search);
  const WORKSPACE_SCENES = new Set(["workspace-draft", "workspace-restored", "workspace-promoted", "migrated"]);

  const SCENES = ["draft-empty", "session", "restored", "promoted", "pinned", "workspace-draft", "workspace-restored", "workspace-promoted", "migrated", "long"];

  function baseProjects() {
    return {
      p1: {
        id: "p1",
        name: "预约服务",
        sessions: [
          {
            id: "p1-s0", projectId: "p1", title: "修复登录会话超时问题", pinned: true, pinnedAt: 100, updatedAt: 100, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
            messages: [
              { role: "user", text: "登录会话总是很快失效，帮我排查原因。" },
              { role: "assistant", text: "已定位到刷新令牌的过期判断使用了错误时区，修复后补充了回归用例。" },
            ],
          },
          {
            id: "p1-s1", projectId: "p1", title: "梳理预约表单校验规则", pinned: false, pinnedAt: 0, updatedAt: 90, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
            messages: [
              { role: "user", text: "梳理预约表单的校验规则。" },
              { role: "assistant", text: "已整理手机号、时间段与取消规则，待确认后生成校验清单。" },
            ],
          },
          {
            id: "p1-s2", projectId: "p1", title: "补充订单取消接口测试", pinned: false, pinnedAt: 0, updatedAt: 80, state: "done", runtime: "cli", model: "claude-sonnet",
            messages: [
              { role: "user", text: "补充订单取消接口的异常路径测试。" },
              { role: "assistant", text: "已覆盖重复取消、超时取消与已核销订单取消三个场景。" },
            ],
          },
          {
            id: "p1-s3", projectId: "p1", title: "排查生产环境慢查询", pinned: false, pinnedAt: 0, updatedAt: 70, state: "failed", runtime: "platform", model: "mimo-v2.5-pro",
            messages: [
              { role: "user", text: "排查生产环境慢查询。" },
              { role: "assistant", text: "查询执行计划已定位到缺少联合索引，修复方案待确认。" },
            ],
          },
        ],
      },
      p2: {
        id: "p2",
        name: "运维控制台",
        sessions: [
          {
            id: "p2-s0", projectId: "p2", title: "排查网关 502 批量失败与回滚", pinned: false, pinnedAt: 0, updatedAt: 95, state: "running", runtime: "platform", model: "mimo-v2.5-pro",
            messages: [
              { role: "user", text: "网关 502 批量失败，先不要回滚，收集日志。" },
              { role: "assistant", text: "已开始收集网关访问日志与上游健康检查结果。" },
            ],
          },
          {
            id: "p2-s1", projectId: "p2", title: "整理监控告警阈值", pinned: true, pinnedAt: 90, updatedAt: 85, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
            messages: [
              { role: "user", text: "整理监控告警阈值。" },
              { role: "assistant", text: "已按服务列出 CPU、内存、错误率阈值建议。" },
            ],
          },
        ],
      },
    };
  }

  const sortSessions = (list) => [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) return (b.pinnedAt || 0) - (a.pinnedAt || 0) || b.updatedAt - a.updatedAt || b.id.localeCompare(a.id);
    return b.updatedAt - a.updatedAt || b.id.localeCompare(a.id);
  });

  let projects = baseProjects();
  let currentProjectId = "p1";
  let view = "project";
  let scene = "draft-empty";
  let selectedSessionId = null;
  let draftActive = false;
  let draftLive = null;
  let storedDrafts = {};
  let collapsed = new Set();
  let historyKeyword = "";
  let wsKeyword = "";
  let serial = 0;
  let refSerial = 0;
  let attSerial = 0;
  let sceneNote = "";

  const projectName = (pid) => projects[pid]?.name || "项目";
  const allSessions = () => Object.values(projects).flatMap((p) => p.sessions);
  const findSession = (sid) => {
    for (const p of Object.values(projects)) {
      const found = p.sessions.find((s) => s.id === sid);
      if (found) return found;
    }
    return null;
  };
  const sortedProjectSessions = (pid) => sortSessions(projects[pid]?.sessions || []);
  const insertAfterPinned = (pid, session) => {
    const list = projects[pid].sessions;
    let index = 0;
    while (index < list.length && list[index].pinned) index += 1;
    list.splice(index, 0, session);
  };

  function saveOrDiscardCurrentDraft() {
    if (!draftActive || !draftLive) return;
    if (hasContent(draftLive)) storedDrafts[currentProjectId] = clone(draftLive);
    else delete storedDrafts[currentProjectId];
  }

  function enterDraft(pid) {
    if (draftActive && currentProjectId === pid) {
      render();
      return;
    }
    if (draftActive) saveOrDiscardCurrentDraft();
    currentProjectId = pid;
    selectedSessionId = null;
    draftActive = true;
    draftLive = clone(storedDrafts[pid] || EMPTY_DRAFT());
    document.body.classList.remove("mobile-list-open");
    render();
  }

  function selectSession(pid, sid) {
    if (draftActive) {
      saveOrDiscardCurrentDraft();
      draftActive = false;
      draftLive = null;
    }
    currentProjectId = pid;
    selectedSessionId = sid;
    document.body.classList.remove("mobile-list-open");
    render();
  }

  function leaveDraftToSession() {
    if (!draftActive) return;
    saveOrDiscardCurrentDraft();
    draftActive = false;
    draftLive = null;
    const first = sortedProjectSessions(currentProjectId)[0];
    selectedSessionId = first ? first.id : null;
    render();
  }

  function sendCurrent() {
    if (draftActive && draftLive) {
      if (!draftLive.text.trim() && !draftLive.atts.length) {
        $("#draftNote").textContent = "请输入消息内容或至少添加一个附件后再发送。";
        return;
      }
      const list = projects[currentProjectId].sessions;
      const maxUpdated = Math.max(...list.map((s) => s.updatedAt || 0), 0);
      const session = {
        id: `draft-${++serial}`,
        projectId: currentProjectId,
        title: "新会话",
        pinned: false,
        pinnedAt: 0,
        updatedAt: maxUpdated + 10,
        state: "done",
        runtime: draftLive.runtime,
        model: draftLive.model,
        draftText: "",
        messages: [
          { role: "user", text: draftLive.text.trim() || "（仅发送附件）" },
          { role: "assistant", text: "已收到首条消息。合成演示：正式实现沿用既有发送、执行与标题生成链路。" },
        ],
      };
      projects[currentProjectId].sessions.push(session);
      delete storedDrafts[currentProjectId];
      draftActive = false;
      draftLive = null;
      selectedSessionId = session.id;
      render();
      return;
    }
    const session = findSession(selectedSessionId);
    if (!session) return;
    const text = $("#chatInput").value.trim();
    if (!text) return;
    session.messages.push({ role: "user", text });
    session.updatedAt = Math.max(...projects[currentProjectId].sessions.map((s) => s.updatedAt || 0), session.updatedAt || 0) + 1;
    session.draftText = "";
    render();
  }

  function renderHistoryList() {
    const list = sortedProjectSessions(currentProjectId);
    const keyword = historyKeyword.trim().toLowerCase();
    const shown = keyword ? list.filter((s) => (s.title || "").toLowerCase().includes(keyword)) : list;
    $("#historyCount").textContent = `${list.length} / ${list.length}`;
    $("#historyCount").title = `未归档会话数（草稿不计入）：${list.length} 个会话`;
    $("#historyList").innerHTML = shown.length ? shown.map((s) => {
      const state = s.state === "running" ? "running" : s.state === "failed" ? "failed" : "done";
      const meta = s.pinned ? "置顶 · 14:31 · 128 tok" : `${s.isNew || s.id.startsWith("draft-") ? "刚刚" : "14:31"} · 128 tok`;
      // CR-202：已读会话不显示灰点；仅未读会话显示状态点（运行中优先旋转标记）。
      const unread = String(s.unread || "").toLowerCase();
      const unreadCls = state === "running" || !unread || unread === "none" ? ""
        : ["success", "green", "done"].includes(unread) ? "good"
        : ["failed", "failure", "error", "red"].includes(unread) ? "bad"
        : "warn";
      const unreadLabel = unreadCls === "good" ? "未读 · 成功" : unreadCls === "bad" ? "未读 · 失败" : unreadCls === "warn" ? "待处理" : "";
      return `<button type="button" role="listitem" class="hist-row${selectedSessionId === s.id && !draftActive ? " active" : ""}" data-session="${esc(s.id)}" data-pinned="${s.pinned ? "true" : "false"}" data-state="${state}" data-unread="${unreadCls}">
        ${state === "running" ? '<span class="hist-mark" role="status" aria-label="运行中" title="运行中"></span>' : unreadCls ? `<span class="hist-mark dot-${unreadCls}" role="img" aria-label="${unreadLabel}" title="${unreadLabel}"></span>` : ""}
        <span class="hist-main"><span class="hist-title">${s.pinned ? '<span class="pin-ic" aria-hidden="true">↑</span>' : ""}${esc(s.title)}</span><span class="hist-meta">${esc(meta)}</span></span>
      </button>`;
    }).join("") : `<div class="ws-empty">${keyword ? "没有匹配的会话" : "暂无会话，点击 + 新建会话"}</div>`;
  }

  function renderWorkspaceTree() {
    const keyword = wsKeyword.trim().toLowerCase();
    const pids = Object.keys(projects);
    let total = 0;
    pids.forEach((pid) => { total += projects[pid].sessions.length; });
    $("#projectCount").textContent = `${pids.length} 个项目`;
    $("#projectCount").title = `${pids.length} 个项目 · ${total} 个会话（未发送草稿不计入）`;
    const html = pids.map((pid) => {
      const p = projects[pid];
      const list = sortedProjectSessions(pid);
      total += 0;
      const projMatch = keyword && p.name.toLowerCase().includes(keyword);
      const shown = keyword ? (projMatch ? list : list.filter((s) => (s.title || "").toLowerCase().includes(keyword))) : list;
      if (keyword && !projMatch && !shown.length) return "";
      const open = !collapsed.has(pid);
      const rows = open ? (shown.length ? shown.map((s) => {
        const active = selectedSessionId === s.id && currentProjectId === pid && !draftActive;
        const unread = String(s.unread || "").toLowerCase();
        const unreadCls = s.state === "running" || !unread || unread === "none" ? ""
          : ["success", "green", "done"].includes(unread) ? "good"
          : ["failed", "failure", "error", "red"].includes(unread) ? "bad"
          : "warn";
        const unreadLabel = unreadCls === "good" ? "未读 · 成功" : unreadCls === "bad" ? "未读 · 失败" : unreadCls === "warn" ? "待处理" : "";
        return `<button type="button" role="treeitem" class="ws-sess${active ? " active" : ""}" data-session="${esc(s.id)}" data-project="${pid}" data-pinned="${s.pinned ? "true" : "false"}" data-unread="${unreadCls}" aria-current="${active ? "true" : "false"}">
          ${s.state === "running" ? '<span class="ws-mk run" role="status" aria-label="运行中" title="运行中"></span>' : unreadCls ? `<span class="ws-mk dot-${unreadCls}" role="img" aria-label="${unreadLabel}" title="${unreadLabel}"></span>` : ""}
          <span class="ws-sess-main"><span class="ws-sess-title">${s.pinned ? '<span class="pin-ic" aria-hidden="true">↑</span>' : ""}${esc(s.title)}</span><span class="ws-sess-meta">${s.pinned ? "置顶 · 14:31 · 128 tok" : "14:31 · 128 tok"}</span></span>
        </button>`;
      }).join("") : `<div class="ws-empty">暂无会话，点击项目右侧 + 新建会话</div>`) : "";
      return `<div class="ws-proj" data-project="${pid}">
        <div class="ws-proj-head" role="treeitem" aria-expanded="${open}" tabindex="0" data-project-toggle="${pid}">
          <button type="button" class="ws-proj-toggle" aria-label="${open ? "折叠" : "展开"}${esc(p.name)}" data-project-toggle="${pid}">${open ? "▾" : "▸"}</button>
          <span class="ws-folder" aria-hidden="true">▰</span>
          <span class="ws-proj-name">${esc(p.name)}</span>
          <button type="button" class="ws-proj-plus" data-new-project="${pid}" title="${esc(p.name)} · 新会话" aria-label="在${esc(p.name)}新建会话">＋</button>
        </div>
        ${open ? `<div class="ws-sessions" role="group">${rows}</div>` : ""}
      </div>`;
    }).join("");
    $("#wsTree").innerHTML = html || `<div class="ws-empty">没有匹配的项目或会话</div>`;
  }

  function renderChips() {
    const chips = $("#draftChips");
    if (!draftActive || !draftLive || (!draftLive.refs.length && !draftLive.atts.length)) {
      chips.innerHTML = "";
      return;
    }
    chips.innerHTML = [
      ...draftLive.refs.map((r) => `<span class="chip ref">@ ${esc(r.display)}</span>`),
      ...draftLive.atts.map((a) => `<span class="chip">📎 ${esc(a.name)}</span>`),
    ].join("");
  }

  function renderMessages(session) {
    const messages = session.messages || [];
    $("#messages").innerHTML = messages.map((m) => {
      const body = esc(m.text);
      if (m.role === "user") return `<div class="msg user"><div><div class="bubble">${body}</div><span class="msg-time">14:31</span></div></div>`;
      return `<div class="msg assistant">${body}</div>`;
    }).join("");
  }

  function syncConfig(selected) {
    const source = draftActive ? draftLive : selected;
    $("#runtimeSel").value = source?.runtime === "cli" ? "cli" : "platform";
    const model = source?.model || "mimo-v2.5-pro";
    const sel = $("#modelSel");
    if ([...sel.options].some((o) => o.value === model)) sel.value = model;
    else sel.value = "mimo-v2.5-pro";
  }

  function updateNote() {
    const note = $("#draftNote");
    if (draftActive) {
      note.textContent = hasContent(draftLive)
        ? "草稿按项目保存：未发送不会出现在历史；离开后再次新建会恢复到输入框。"
        : "空白草稿：离开后自动丢弃；未发送新会话不进入会话历史。";
    } else if (selectedSessionId) {
      note.textContent = "当前为正式会话（历史行）。";
    } else {
      note.textContent = "未选择会话；点击 + 新建会话。";
    }
  }

  function updateEvidence() {
    const selected = findSession(selectedSessionId);
    const count = projects[currentProjectId]?.sessions.length || 0;
    document.body.dataset.view = view;
    document.body.dataset.scene = scene;
    document.body.dataset.draft = draftActive ? "active" : "idle";
    document.body.dataset.selected = selectedSessionId || "";
    document.body.dataset.project = currentProjectId;
    document.body.dataset.sessionCount = String(count);
    document.body.dataset.storedDraft = storedDrafts[currentProjectId] ? "yes" : "no";
    document.body.dataset.historyRows = String(document.querySelectorAll("#historyList .hist-row").length);
    document.body.dataset.treeRows = String(document.querySelectorAll("#wsTree .ws-sess").length);
    const evidence = $("#evidence");
    evidence.textContent = `view=${view} scene=${scene} draft=${document.body.dataset.draft} selected=${selectedSessionId || "-"} sessions=${count} stored=${document.body.dataset.storedDraft} textLen=${draftActive ? (draftLive?.text || "").length : (selected?.draftText || "").length}`;
  }

  function render() {
    document.body.dataset.view = view;
    document.body.dataset.scene = scene;
    $("#projectSidebar").hidden = view !== "project";
    $("#workspaceSidebar").hidden = view !== "workspace";
    $("#projectTab").textContent = view === "workspace" ? "工作区" : projectName(currentProjectId);
    document.querySelectorAll("[data-view-btn]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.viewBtn === view)));
    $("#sceneNote").textContent = sceneNote || "未发送新会话不写入历史；置顶仍在前，新会话排非置顶第一。";
    if (view === "project") renderHistoryList(); else renderWorkspaceTree();

    const selected = findSession(selectedSessionId);
    const welcome = $("#draftWelcome");
    const messages = $("#messages");
    const selectEmpty = $("#selectEmpty");
    const badge = $("#convBadge");
    const input = $("#chatInput");
    if (draftActive) {
      $("#convTitle").textContent = "新会话";
      badge.hidden = false;
      badge.className = "badge draft";
      badge.textContent = "草稿";
      $("#convSub").textContent = `${projectName(currentProjectId)} · 草稿（未进入历史）`;
      welcome.hidden = false;
      messages.hidden = true;
      selectEmpty.hidden = true;
      input.value = draftLive?.text || "";
      renderChips();
      syncConfig(null);
    } else if (selected) {
      $("#convTitle").textContent = selected.title || "未命名会话";
      badge.hidden = false;
      badge.className = selected.state === "running" ? "badge running" : "badge";
      badge.textContent = selected.state === "running" ? "执行中" : "正式会话";
      $("#convSub").textContent = `${projectName(selected.projectId || currentProjectId)} · 历史会话`;
      welcome.hidden = true;
      messages.hidden = false;
      selectEmpty.hidden = true;
      renderMessages(selected);
      input.value = selected.draftText || "";
      $("#draftChips").innerHTML = "";
      syncConfig(selected);
    } else {
      $("#convTitle").textContent = "未选择会话";
      badge.hidden = true;
      $("#convSub").textContent = `${projectName(currentProjectId)} · 未选择会话`;
      welcome.hidden = true;
      messages.hidden = true;
      selectEmpty.hidden = false;
      input.value = "";
      $("#draftChips").innerHTML = "";
      syncConfig(null);
    }
    updateNote();
    updateEvidence();
  }

  function initScene(name) {
    scene = SCENES.includes(name) ? name : "draft-empty";
    projects = baseProjects();
    currentProjectId = "p1";
    selectedSessionId = null;
    draftActive = false;
    draftLive = null;
    storedDrafts = {};
    collapsed = new Set();
    historyKeyword = "";
    wsKeyword = "";
    serial = 0;
    refSerial = 0;
    attSerial = 0;
    sceneNote = "";

    const derivedView = WORKSPACE_SCENES.has(scene) ? "workspace" : "project";
    view = params.get("view") === "workspace" ? "workspace" : params.get("view") === "project" ? "project" : derivedView;

    if (scene === "draft-empty") {
      draftActive = true;
      draftLive = EMPTY_DRAFT();
    } else if (scene === "session") {
      selectedSessionId = "p1-s1";
    } else if (scene === "restored") {
      const saved = sampleDraft();
      storedDrafts.p1 = clone(saved);
      draftActive = true;
      draftLive = clone(saved);
    } else if (scene === "promoted") {
      const session = {
        id: "new-promoted", projectId: "p1", title: "新会话", pinned: false, pinnedAt: 0, updatedAt: 200, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
        messages: [
          { role: "user", text: "请帮我梳理预约表单的校验规则，并补充异常路径测试。" },
          { role: "assistant", text: "已收到首条消息。合成演示：正式实现沿用既有发送、执行与标题生成链路。" },
        ],
      };
      insertAfterPinned("p1", session);
      selectedSessionId = session.id;
    } else if (scene === "pinned") {
      const pinned2 = {
        id: "p1-sp", projectId: "p1", title: "置顶：发布前回归清单", pinned: true, pinnedAt: 90, updatedAt: 95, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
        messages: [{ role: "user", text: "整理发布前回归清单。" }, { role: "assistant", text: "已列出核心回归项。" }],
      };
      projects.p1.sessions.push(pinned2);
      const session = {
        id: "new-pinned-demo", projectId: "p1", title: "新会话", pinned: false, pinnedAt: 0, updatedAt: 210, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
        messages: [
          { role: "user", text: "请帮我梳理预约表单的校验规则，并补充异常路径测试。" },
          { role: "assistant", text: "已收到首条消息。合成演示：置顶会话仍排在最前，新会话位于非置顶第一。" },
        ],
      };
      projects.p1.sessions.push(session);
      selectedSessionId = session.id;
    } else if (scene === "workspace-draft") {
      draftActive = true;
      draftLive = EMPTY_DRAFT();
    } else if (scene === "workspace-restored") {
      const saved = sampleDraft();
      storedDrafts.p1 = clone(saved);
      draftActive = true;
      draftLive = clone(saved);
    } else if (scene === "workspace-promoted") {
      const session = {
        id: "new-ws-promoted", projectId: "p1", title: "新会话", pinned: false, pinnedAt: 0, updatedAt: 220, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
        messages: [
          { role: "user", text: "请帮我梳理预约表单的校验规则，并补充异常路径测试。" },
          { role: "assistant", text: "已收到首条消息。合成演示：工作区树同步出现新会话行，置顶仍在前。" },
        ],
      };
      insertAfterPinned("p1", session);
      selectedSessionId = session.id;
    } else if (scene === "migrated") {
      selectedSessionId = "p1-s1";
      sceneNote = "迁移后：旧空白「新会话」行已清理（备份保留，不在历史显示）。";
    } else if (scene === "long") {
      for (let i = 0; i < 30; i += 1) {
        projects.p1.sessions.push({
          id: `p1-long-${i}`, projectId: "p1", title: `历史会话 ${i + 1} · 合成样例用于滚动验证`, pinned: i === 0, pinnedAt: i === 0 ? 10 : 0, updatedAt: 60 - i, state: "done", runtime: "platform", model: "mimo-v2.5-pro",
          messages: [{ role: "user", text: "长会话示例" }, { role: "assistant", text: "用于验证列表与消息区的滚动条按需显示。" }],
        });
      }
      const target = findSession("p1-s1");
      target.messages = [
        { role: "user", text: "请给我一份很长的排查记录。" },
        ...Array.from({ length: 28 }, (_, i) => ({ role: "assistant", text: `第 ${i + 1} 段合成记录：用于验证消息区滚动时滚动条仅实际滚动时显示，停止 700ms 后隐藏；悬停不唤醒，宽度与输入草稿保持不变。` })),
      ];
      selectedSessionId = "p1-s1";
    }
    document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";
    render();
  }

  function restart() {
    if (draftActive) saveOrDiscardCurrentDraft();
    draftActive = false;
    draftLive = null;
    const first = sortedProjectSessions(currentProjectId)[0];
    selectedSessionId = first ? first.id : null;
    render();
  }

  /* 事件绑定 */
  document.querySelectorAll("[data-scene-btn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.sceneBtn;
      const url = new URL(location.href);
      url.searchParams.set("scene", next);
      if (next === "migrated") url.searchParams.set("view", "workspace");
      else url.searchParams.delete("view");
      history.replaceState(null, "", url);
      initScene(next);
    });
  });
  document.querySelectorAll("[data-view-btn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.viewBtn === "workspace" ? "workspace-draft" : "draft-empty";
      const url = new URL(location.href);
      url.searchParams.set("view", btn.dataset.viewBtn);
      url.searchParams.set("scene", next);
      history.replaceState(null, "", url);
      initScene(next);
    });
  });
  $("#themeBtn").addEventListener("click", () => {
    document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  });
  $("#restartBtn").addEventListener("click", restart);
  $("#mobileListBtn").addEventListener("click", () => document.body.classList.toggle("mobile-list-open"));

  $("#newSessionBtn").addEventListener("click", () => enterDraft(currentProjectId));
  $("#convNewBtn").addEventListener("click", () => enterDraft(currentProjectId));
  $("#historyList").addEventListener("click", (event) => {
    const row = event.target.closest("[data-session]");
    if (row) selectSession(currentProjectId, row.dataset.session);
  });
  $("#wsTree").addEventListener("click", (event) => {
    const plus = event.target.closest("[data-new-project]");
    if (plus) { event.stopPropagation(); enterDraft(plus.dataset.newProject); return; }
    const toggle = event.target.closest("[data-project-toggle]");
    if (toggle) {
      const pid = toggle.dataset.projectToggle;
      if (collapsed.has(pid)) collapsed.delete(pid); else collapsed.add(pid);
      renderWorkspaceTree();
      updateEvidence();
      return;
    }
    const row = event.target.closest(".ws-sess[data-session]");
    if (row) selectSession(row.dataset.project, row.dataset.session);
  });
  $("#wsTree").addEventListener("keydown", (event) => {
    const head = event.target.closest(".ws-proj-head");
    if (!head || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    const pid = head.dataset.projectToggle;
    if (collapsed.has(pid)) collapsed.delete(pid); else collapsed.add(pid);
    renderWorkspaceTree();
    updateEvidence();
  });
  $("#searchInput").addEventListener("input", (event) => {
    historyKeyword = event.target.value;
    renderHistoryList();
    updateEvidence();
  });
  $("#wsSearchInput").addEventListener("input", (event) => {
    wsKeyword = event.target.value;
    renderWorkspaceTree();
    updateEvidence();
  });
  $("#chatInput").addEventListener("input", () => {
    if (draftActive && draftLive) draftLive.text = $("#chatInput").value;
    else if (findSession(selectedSessionId)) findSession(selectedSessionId).draftText = $("#chatInput").value;
    updateNote();
    updateEvidence();
  });
  $("#addRef").addEventListener("click", () => {
    if (!draftActive || !draftLive) return;
    const names = ["README.md", "需求文档 · CR-200", "设计稿 · 会话表单"];
    draftLive.refs.push({ display: names[refSerial++ % names.length] });
    renderChips();
    updateNote();
    updateEvidence();
  });
  $("#addAtt").addEventListener("click", () => {
    if (!draftActive || !draftLive) return;
    attSerial += 1;
    draftLive.atts.push({ name: `截图${attSerial}.png` });
    renderChips();
    updateNote();
    updateEvidence();
  });
  $("#runtimeSel").addEventListener("change", (event) => {
    if (draftActive && draftLive) draftLive.runtime = event.target.value;
    updateEvidence();
  });
  $("#modelSel").addEventListener("change", (event) => {
    if (draftActive && draftLive) draftLive.model = event.target.value;
    updateEvidence();
  });
  $("#sendBtn").addEventListener("click", sendCurrent);

  initScene(params.get("scene") || "draft-empty");
})();
