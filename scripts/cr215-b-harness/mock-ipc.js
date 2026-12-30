/* CR-219（FEAT-025／STORY-129）软件隔离验证：浏览器内合成后端（复用并扩展 CR-215 夹具）。
   真实 ChatPanel / Composer（CliMarkerPopover + ReferencePopover）/ TodoPanel / ModelPicker + 真实 CSS + 合成 __ipc。
   查询参数：plan=pending|with-completed|empty；session=platform|cli；cli=full|empty；theme=light|dark；draft=1（普通项目首发草稿，无既有会话）。 */
(() => {
  const qs = new URLSearchParams(location.search);
  const planMode = qs.get("plan") || "pending";
  const sessionMode = qs.get("session") || "platform";
  const cliMode = qs.get("cli") || "full";
  const draftMode = qs.get("draft") === "1";
  const now = Date.now();
  const hour = 3600 * 1000;
  let seq = 0;

  const mkProject = (id, name, rootUri, kind = "code") => ({
    id, name, kind, rootUri, icon: null, iconColor: null,
    createdAt: now - 10 * hour, updatedAt: now - hour,
    owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0,
  });

  const projects = [mkProject("p1", "预约服务", "/demo/booking", "code")];
  const defaultProject = mkProject("default", "默认项目", "data/default-project", "work");

  const mkSession = (id, projectId, title, order, extra = {}) => ({
    id, projectId, serverId: null, title, cliId: null, providerId: "p", modelId: "fixture-model", effort: "low",
    draft: "", unread: null, createdAt: now - order * hour, updatedAt: now - order * hour, messageCount: 2,
    featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
    pinnedAt: 0, runner: "platform", permissionMode: "platform:limited", archivedAt: 0, running: false, ...extra,
  });

  // 列表按 pinnedAt 优先、再按 updatedAt 倒序：s-pin 始终首个自动打开；draft=1 模拟普通项目尚无会话的首发草稿。
  const sessions = draftMode ? [] : [
    sessionMode === "cli"
      ? mkSession("s-pin", "p1", "置顶：修复登录会话超时", 1, { pinnedAt: now - 5000, runner: "cli", cliId: "codex", permissionMode: "default" })
      : mkSession("s-pin", "p1", "置顶：修复登录会话超时", 1, { pinnedAt: now - 5000 }),
    mkSession("s1", "p1", "梳理预约表单校验规则", 2, { unread: "success" }),
    mkSession("s2", "p1", "排查库存扣减并发锁等待", 3),
    mkSession("s3", "p1", "补充退款回调幂等测试", 4),
  ];

  const PLAN_ITEMS = {
    pending: [
      { text: "检查预约创建幂等键校验", status: "pending" },
      { text: "补充退款回调幂等测试", status: "pending" },
      { text: "核对超时回滚后的库存快照一致性", status: "pending" },
    ],
    "with-completed": [
      { text: "检查预约创建幂等键校验", status: "pending" },
      { text: "补充退款回调幂等测试", status: "pending" },
      { text: "核对超时回滚后的库存快照一致性", status: "completed" },
    ],
    empty: [],
  };

  const messages = new Map();
  for (const s of sessions) {
    const rows = [];
    if (s.id === "s-pin") {
      if (planMode !== "empty") {
        rows.push({
          id: "m-s-pin-plan",
          sessionId: s.id,
          role: "system",
          content: "",
          metaJson: JSON.stringify({ kind: "planUpdate", items: PLAN_ITEMS[planMode] || PLAN_ITEMS.pending }),
          refsJson: null,
          gitContextJson: null,
          createdAt: now - 5000,
        });
      }
      rows.push({ id: "m-s-pin-u0", sessionId: s.id, role: "user", content: "先帮我梳理这个会话的任务清单。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 4000 });
      rows.push({ id: "m-s-pin-a0", sessionId: s.id, role: "assistant", content: "已列出三项任务，可在任务 dock 查看。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 3000 });
    } else {
      rows.push({ id: `m-${s.id}-0`, sessionId: s.id, role: "user", content: "合成会话输入：用于隔离渲染。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: s.createdAt });
      rows.push({ id: `m-${s.id}-1`, sessionId: s.id, role: "assistant", content: "合成会话回复：当前处于合成隔离验证环境。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: s.createdAt + 1000 });
    }
    messages.set(s.id, rows);
  }

  const settings = {
    "workspace.projects.v1": JSON.stringify(["p1"]),
    "chat.defaultPlatformPermission": "limited",
    "chat.sendMode": "queue",
    "chat.lastModel": JSON.stringify({ providerId: "p", modelId: "fixture-model", effort: "low" }),
  };

  const CLI_FULL = [
    { id: "codex", package: "@openai/codex", enabled: true, installState: "installed", version: "0.1.0", path: "/synth/bin/codex" },
    { id: "claude", package: "@anthropic-ai/claude-code", enabled: true, installState: "installed", version: "2.3.1", path: "/synth/bin/claude" },
    { id: "grok", package: "@xai/grok-cli", enabled: true, installState: "installed", version: "0.3.1", path: "/synth/bin/grok" },
    { id: "mimo", package: "@xiaomi/mimo-cli", enabled: true, installState: "installed", version: "0.9.0", path: "/synth/bin/mimo" },
    // 以下两项不可选：未安装（启用）与已禁用（已安装），用于断言不出现在第二步列表。
    { id: "gemini", package: "@google/gemini-cli", enabled: true, installState: "not-installed", version: null, path: null },
    { id: "dsh", package: "@deepseek/harness", enabled: false, installState: "installed", version: "1.0.0", path: "/synth/bin/dsh" },
  ];

  const db = { projects, defaultProject, sessions, messages, settings, projectDrafts: {}, calls: [], sent: [], sessionUpdates: [] };
  window.__db = db;
  window.__TAURI_INTERNALS__ = {};
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const meta = (s) => { const { archivedAt, running, ...rest } = s; return copy(rest); };
  const byPinnedThenTime = (a, b) => ((b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0)) || (b.updatedAt - a.updatedAt) || (a.id < b.id ? 1 : -1);
  const findSession = (id) => db.sessions.find((s) => s.id === id);
  const listFor = (projectId) => db.sessions.filter((s) => !s.archivedAt && (projectId ? s.projectId === projectId : true)).sort(byPinnedThenTime);

  const model = {
    providerId: "p", providerName: "示例供应商", modelId: "fixture-model", displayName: "示例模型",
    protocol: "openai", modelRowId: "p-fixture-model", vision: true, contextWindow: 128000, maxTokens: 8192,
    efforts: { low: "low", medium: "medium", high: "high" }, defaultEffort: "low",
  };

  const changesSummary = () => ({ isWorktree: false, workspaceRoot: "/demo/booking", sourceRoot: null, baseCommit: null, files: [], totalAdditions: 0, totalDeletions: 0 });

  window.__ipc = async (cmd, args = {}) => {
    args = args || {};
    db.calls.push(cmd);
    switch (cmd) {
      case "get_theme": return qs.get("theme") === "dark" ? "dark" : "light";
      case "set_theme": return null;
      case "get_setting": return Object.prototype.hasOwnProperty.call(db.settings, args.key) ? db.settings[args.key] : null;
      case "set_setting": db.settings[args.key] = args.value; return null;
      case "get_avatar_style": return "b";
      case "get_avatar_image": return null;
      case "project_ui_preference_get":
      case "pane_preferences_get":
      case "window_ui_get": return null;
      case "list_projects": return copy(db.projects);
      case "workspace_default_project": return copy(db.defaultProject);
      case "kb_list":
      case "kb_grants":
      case "kb_tree":
      case "skill_list":
      case "mcp_list":
      case "tool_list":
      case "fs_list_tree":
      case "fs_list_dir": return [];
      case "server_list":
      case "schedule_event_list":
      case "schedule_todo_list":
      case "server_pending_approvals":
      case "chat_running_sessions":
      case "chat_checkpoints_list": return [];
      case "chat_session_stats": return null;
      case "chat_action_status": return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
      case "chat_workspace_changes": return copy(changesSummary());
      case "chat_worktree_status": return { state: "local", canChange: true, path: null, baseCommit: null, reason: null };
      case "git_status": return { state: "normal", branch: "main", headOid: "abc1234", dirty: false, ahead: 0, behind: 0, changes: [] };
      case "git_branches": return [{ name: "main", current: true }];
      case "sdk_cli_candidates": return cliMode === "empty" ? [] : copy(CLI_FULL);
      case "model_candidates": return copy([model]);
      case "chat_sessions": return listFor(args.projectId).map(meta);
      case "chat_sessions_page": {
        let list = listFor(args.projectId);
        const kw = String(args.keyword || "").trim().toLowerCase();
        if (kw) list = list.filter((s) => s.title.toLowerCase().includes(kw));
        const limit = Number(args.limit || 20);
        const items = list.slice(0, limit).map(meta);
        return { items, total: list.length, hasMore: list.length > items.length, nextCursor: null };
      }
      case "chat_status": { const s = findSession(args.id); return Boolean(s && s.running); }
      case "chat_session_get": { const s = findSession(args.id); if (!s) throw new Error("会话不存在"); return meta(s); }
      case "chat_messages": return copy(db.messages.get(args.sessionId) || []);
      case "chat_messages_page": {
        const list = copy(db.messages.get(args.sessionId) || []);
        return { items: list, hasMore: false, nextBeforeCreatedAt: null, nextBeforeRowId: null };
      }
      case "chat_session_update": {
        db.sessionUpdates.push(copy(args));
        const s = findSession(args.id);
        if (!s) throw new Error("会话不存在");
        for (const key of ["title", "draft", "unread", "runner", "cliId", "providerId", "modelId", "effort"]) {
          if (args[key] !== undefined) s[key] = args[key];
        }
        return null;
      }
      case "chat_session_generate_title": { const s = findSession(args.id); return meta(s); }
      case "chat_session_delete": { const idx = db.sessions.findIndex((s) => s.id === args.id); if (idx >= 0) db.sessions.splice(idx, 1); return null; }
      case "chat_new_draft_get": return db.projectDrafts[args.projectId] ? copy(db.projectDrafts[args.projectId]) : null;
      case "chat_new_draft_save": {
        const current = db.projectDrafts[args.projectId] || null;
        const draft = args.draft || {};
        const empty = !String(draft.text || "").trim() && !(draft.refs || []).length && !(draft.atts || []).length;
        if (empty) { delete db.projectDrafts[args.projectId]; return null; }
        const saved = { ...copy(draft), revision: Math.max(Date.now(), (current ? current.revision : 0) + 1) };
        db.projectDrafts[args.projectId] = saved;
        return copy(saved);
      }
      case "chat_new_draft_clear": delete db.projectDrafts[args.projectId]; return null;
      case "chat_session_promote_draft": {
        const draft = db.projectDrafts[args.projectId];
        if (!draft) throw new Error("new_draft_missing");
        if (args.expectedRevision != null && args.expectedRevision !== draft.revision) throw new Error("new_draft_revision_conflict");
        const runner = args.runner || "platform";
        const created = mkSession("promoted-" + (++seq), args.projectId, "新会话", 0, {
          createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0, runner,
          cliId: runner === "cli" ? (args.cliId || "codex") : null,
          providerId: args.providerId || "p", modelId: args.modelId || "fixture-model", effort: args.effort || "low",
          permissionMode: "platform:limited", pinnedAt: 0,
        });
        db.sessions.push(created);
        db.messages.set(created.id, []);
        delete db.projectDrafts[args.projectId];
        return meta(created);
      }
      case "chat_noop": return null;
      case "chat_session_set_permission": {
        const s = findSession(args.id);
        if (s) s.permissionMode = `platform:${args.permissionId}`;
        return meta(findSession(args.id));
      }
      case "chat_send": {
        const p = args.payload || {};
        const s = findSession(p.sessionId);
        if (!s) throw new Error("会话不存在");
        const n = ++seq;
        db.sent.push({ sessionId: p.sessionId, content: p.content, permissionId: p.permissionId ?? null });
        const list = db.messages.get(s.id) || [];
        list.push({ id: "user-" + n, sessionId: s.id, role: "user", content: p.content, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
        db.messages.set(s.id, list);
        s.messageCount = list.length;
        s.updatedAt = Date.now();
        const channel = args.channel;
        const reply = "已收到消息，将按消息内容与内联标识处理。";
        setTimeout(() => {
          try {
            channel?.onmessage?.({ type: "turnAccepted", userMessageId: "acc-" + n });
            channel?.onmessage?.({ type: "delta", delta: reply, messageId: "asst-" + n, messageSequence: 1, turnId: "turn-" + n });
          } catch {}
        }, 16);
        setTimeout(() => {
          const rows = db.messages.get(s.id) || [];
          if (!rows.some((row) => row.id === "asst-" + n)) {
            rows.push({ id: "asst-" + n, sessionId: s.id, role: "assistant", content: reply, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
            db.messages.set(s.id, rows);
            s.messageCount = rows.length;
          }
        }, 36);
        setTimeout(() => {
          try { channel?.onmessage?.({ type: "done", turnId: "turn-" + n }); } catch {}
        }, 70);
        return null;
      }
      default: return null;
    }
  };
})();
