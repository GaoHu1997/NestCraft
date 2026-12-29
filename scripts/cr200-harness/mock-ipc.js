/* CR-200/CR-202 软件隔离验证：浏览器内合成后端（仅服务组件级验证，非真实 SQLite/Tauri/供应商）。 */
(() => {
  const qs = new URLSearchParams(location.search);
  const mode = qs.get("mode") || "workspace";
  const now = Date.now();
  const hour = 3600 * 1000;
  let seq = 0;
  const mkProject = (id, name, rootUri, kind = "code") => ({ id, name, kind, rootUri, icon: null, iconColor: null, createdAt: now - 10 * hour, updatedAt: now - hour, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 });
  // CR-209：p2 为 work（办公）项目，默认项目与真实 CR-201 一致为 work；p1 为 code。
  const projects = [mkProject("p1", "预约服务", "/demo/booking"), mkProject("p2", "运维控制台", "/demo/ops", "work")];
  const defaultProject = mkProject("default", "默认项目", "data/default-project", "work");
  const mkSession = (id, projectId, title, order, extra = {}) => ({
    id, projectId, serverId: null, title, cliId: null, providerId: "p", modelId: "fixture-model", effort: "low",
    draft: "", unread: null, createdAt: now - order * hour, updatedAt: now - order * hour, messageCount: 2,
    featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
    pinnedAt: 0, runner: "platform", permissionMode: "platform:limited", archivedAt: 0, running: false, ...extra,
  });
  const sessions = [
    mkSession("s-pin", "p1", "置顶：修复登录会话超时", 1, { pinnedAt: now - 5000 }),
    mkSession("s1", "p1", "梳理预约表单校验规则", 2),
    mkSession("s2", "p1", "补充订单取消接口测试", 3, { unread: "failed" }),
    mkSession("s3", "p1", "排查生产环境慢查询", 4, { unread: "success" }),
    mkSession("s-run", "p1", "正在执行的预约回归", 5, { running: true, updatedAt: now }),
    mkSession("o1", "p2", "整理网关告警的降噪规则", 6, { unread: "pending" }),
    mkSession("o2", "p2", "检查备份任务的失败重试策略", 7),
  ];
  const messages = new Map();
  for (const s of sessions) messages.set(s.id, [
    { id: "m-" + s.id + "-1", sessionId: s.id, role: "user", content: "合成消息：请说明当前进度。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: s.createdAt },
    { id: "m-" + s.id + "-2", sessionId: s.id, role: "assistant", content: "合成回复：当前进度正常。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: s.createdAt + 1000 },
  ]);
  const settings = { "workspace.projects.v1": JSON.stringify(["p1", "p2"]), "chat.defaultPlatformPermission": "limited", "chat.sendMode": "queue", "chat.lastModel": JSON.stringify({ providerId: "p", modelId: "fixture-model", effort: "low" }) };
  const db = { projects, defaultProject, sessions, messages, settings, projectDrafts: {}, calls: [], promoteCalls: [], readFailures: {}, readCalls: {}, messageDelayMs: 0 };
  window.__db = db;
  window.__TAURI_INTERNALS__ = {};
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const meta = (s) => { const { archivedAt, running, ...rest } = s; return copy(rest); };
  const byPinnedThenTime = (a, b) => ((b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0)) || (b.updatedAt - a.updatedAt) || (a.id < b.id ? 1 : -1);
  const findSession = (id) => db.sessions.find((s) => s.id === id);
  const listFor = (projectId) => db.sessions.filter((s) => !s.archivedAt && (projectId ? s.projectId === projectId : true)).sort(byPinnedThenTime);
  const model = { providerId: "p", providerName: "示例供应商", modelId: "fixture-model", displayName: "示例模型", protocol: "openai", modelRowId: "p-fixture-model", vision: true, contextWindow: 128000, maxTokens: 8192, efforts: { low: "low", medium: "medium", high: "high" }, defaultEffort: "low" };
  const cli = { id: "codex", enabled: true, installState: "installed", version: "0.1.0" };

  window.__ipc = async (cmd, args = {}) => {
    args = args || {};
    db.calls.push(cmd);
    switch (cmd) {
      case "get_theme": return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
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
      case "kb_list": return [];
      case "server_list": return [];
      case "schedule_event_list":
      case "schedule_todo_list": return [];
      case "server_pending_approvals": return [];
      case "chat_session_stats": return null;
      case "chat_action_status": return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
      case "chat_running_sessions": return [];
      case "chat_checkpoints_list": return [];
      case "chat_workspace_changes": return { files: [], additions: 0, deletions: 0, truncated: false };
      case "chat_worktree_status": return { state: "unsupported", canChange: false, path: null, baseCommit: null, reason: null };
      case "sdk_cli_candidates": return copy([cli]);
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
      case "chat_messages": if (db.messageDelayMs > 0) await sleep(db.messageDelayMs); return copy(db.messages.get(args.sessionId) || []);
      case "chat_session_update": {
        const s = findSession(args.id); if (!s) throw new Error("会话不存在");
        for (const key of ["title", "draft", "runner", "cliId", "providerId", "modelId", "effort"]) if (args[key] !== undefined) s[key] = args[key];
        if (args.unread !== undefined) {
          if (db.readFailures[s.id] && args.unread === "") {
            throw new Error("unread_update_failed: 后端模拟已读写入失败");
          }
          db.readCalls[s.id] = (db.readCalls[s.id] || 0) + 1;
          s.unread = args.unread;
        }
        return null;
      }
      case "chat_session_stats": return null;
      case "chat_session_generate_title": { const s = findSession(args.id); return meta(s); }
      case "chat_session_delete": { const idx = db.sessions.findIndex((s) => s.id === args.id); if (idx >= 0) db.sessions.splice(idx, 1); return null; }
      case "chat_new_draft_get": return db.projectDrafts[args.projectId] ? copy(db.projectDrafts[args.projectId]) : null;
      case "chat_new_draft_save": {
        const current = db.projectDrafts[args.projectId] || null;
        const expected = args.expectedRevision ?? null;
        if (expected != null && expected !== (current ? current.revision : 0)) throw new Error("new_draft_conflict: 项目草稿已在其他窗口更新，请重试");
        const draft = args.draft || {};
        const empty = !String(draft.text || "").trim() && !(draft.refs || []).length && !(draft.atts || []).length;
        if (empty) { delete db.projectDrafts[args.projectId]; return null; }
        const saved = { ...copy(draft), revision: Math.max(Date.now(), (current ? current.revision : 0) + 1) };
        db.projectDrafts[args.projectId] = saved;
        return copy(saved);
      }
      case "chat_new_draft_clear": delete db.projectDrafts[args.projectId]; return null;
      case "chat_session_promote_draft": {
        db.promoteCalls.push(copy(args));
        const draft = db.projectDrafts[args.projectId];
        if (!draft) throw new Error("new_draft_missing: 未找到可发送的项目草稿，请重新输入");
        if (args.expectedRevision != null && args.expectedRevision !== draft.revision) throw new Error("new_draft_conflict: 项目草稿已在其他窗口更新，请重试");
        const runner = args.runner || draft.runner || "platform";
        const id = "user-promoted-" + (++seq);
        const permission = runner === "platform" ? `platform:${args.permissionId || draft.permissionId || "limited"}` : (args.permissionId || draft.permissionId || "default");
        const created = mkSession(id, args.projectId, "新会话", 0, {
          createdAt: Date.now(), updatedAt: Math.max(...db.sessions.map((s) => s.updatedAt || 0), 0) + 10,
          messageCount: 0, runner, cliId: runner === "cli" ? (args.cliId || draft.cliId || "codex") : null,
          providerId: args.providerId ?? draft.providerId ?? "p", modelId: args.modelId ?? draft.modelId ?? "fixture-model",
          effort: args.effort ?? draft.effort ?? "low", permissionMode: permission, pinnedAt: 0,
        });
        db.sessions.push(created);
        db.messages.set(id, []);
        delete db.projectDrafts[args.projectId];
        return meta(created);
      }
      case "chat_noop": return null;
      case "chat_session_set_permission": { const s = findSession(args.id); if (s) s.permissionMode = `platform:${args.permissionId}`; return meta(findSession(args.id)); }
      case "chat_send": {
        const p = args.payload || {};
        const s = findSession(p.sessionId);
        if (!s) throw new Error("会话不存在");
        const list = db.messages.get(s.id) || [];
        list.push({ id: "user-" + (++seq), sessionId: s.id, role: "user", content: p.content, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
        db.messages.set(s.id, list);
        s.messageCount = list.length;
        s.updatedAt = Date.now();
        const channel = args.channel;
        const accepted = () => { try { channel?.onmessage?.({ type: "turnAccepted", userMessageId: "acc-" + seq }); channel?.onmessage?.({ type: "done", turnId: "turn-" + seq }); } catch {} };
        setTimeout(accepted, 30);
        return null;
      }
      case "chat_abort": return null;
      default:
        if (cmd.endsWith("_save") || cmd.endsWith("_set")) return null;
        return null;
    }
  };
})();
