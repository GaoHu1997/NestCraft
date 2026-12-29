/* BUG-071 隔离夹具：合成草稿、提升、发送和停止；不连接真实模型、数据库或业务数据。 */
(() => {
  const qs = new URLSearchParams(location.search);
  const longScroll = qs.get("long") === "1";
  const now = Date.now();
  const hour = 3600 * 1000;
  let seq = 0;
  const controls = window.__bug071 = {
    mode: "normal", // normal | reject | model-error | write-then-throw
    delay: { draftSave: 0, promote: 0, status: 0, stats: 0, getSession: 0, send: 0, afterFirst: 10, abort: 20 },
    fail: {}, // draftSave | promote | messages | delete | status
    calls: [], aborts: [], runs: [], pending: new Set(),
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms || 0)));
  const emit = (channel, ev) => channel?.onmessage?.(ev);

  const mkProject = (id, name, rootUri, kind = "code") => ({
    id, name, kind, rootUri, icon: null, iconColor: null,
    createdAt: now - 10 * hour, updatedAt: now - hour,
    owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0,
  });

  const projects = [
    mkProject("p1", "预约服务", "/demo/booking", "code"),
    mkProject("p2", "品牌发布方案", "/demo/brand", "work"),
    mkProject("p-nongit", "脚本工具集", "/demo/scripts", "code"),
    mkProject("p-long", "跨区域企业级多租户资金结算与对账平台核心服务", "/demo/enterprise-settlement-core", "code"),
  ];
  const defaultProject = mkProject("default", "默认项目", "data/default-project", "work");

  const mkSession = (id, projectId, title, order, extra = {}) => ({
    id, projectId, serverId: null, title, cliId: null, providerId: "p", modelId: "fixture-model", effort: "low",
    draft: "", unread: null, createdAt: now - order * hour, updatedAt: now - order * hour, messageCount: 2,
    featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
    pinnedAt: 0, runner: "platform", permissionMode: "platform:limited", archivedAt: 0, running: false, ...extra,
  });

  const sessions = [
    mkSession("def-1", "default", "整理 Q4 工具选型对比表", 8),
    mkSession("s-pin", "p1", "置顶：修复登录会话超时", 1, { pinnedAt: now - 5000 }),
    mkSession("s1", "p1", "梳理预约表单校验规则", 2, { unread: "success" }),
    mkSession("s2", "p1", "排查库存扣减并发锁等待", 3, { running: true, updatedAt: now }),
    mkSession("s3", "p1", "补充退款回调幂等测试", 4),
    mkSession("w-pin", "p2", "首轮发布会物料清单核对", 5, { pinnedAt: now - 4000 }),
    mkSession("w1", "p2", "整理评审会纪要与结论", 6),
    mkSession("l1", "p-long", "核对跨币种汇率精度舍入", 7),
  ];

  if (longScroll) {
    for (let i = 1; i <= 26; i++) {
      sessions.push(mkSession(`long-${i}`, "p1", `长历史会话 #${String(i).padStart(2, "0")} · 边界检查`, 10 + i));
    }
  }

  const messages = new Map();
  for (const s of sessions) {
    const count = longScroll && s.id === "s1" ? 16 : 2;
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push({
        id: `m-${s.id}-${i}`,
        sessionId: s.id,
        role: i % 2 === 0 ? "user" : "assistant",
        content: i % 2 === 0
          ? `第 ${i + 1} 段用户输入：用于验证会话渲染与滚动行为。`
          : `第 ${i + 1} 段助手回复：当前处于合成隔离验证环境。`,
        metaJson: null, refsJson: null, gitContextJson: null,
        createdAt: s.createdAt + i * 1000,
      });
    }
    messages.set(s.id, rows);
  }

  const settings = {
    "workspace.projects.v1": JSON.stringify(["p1", "p2", "p-nongit", "p-long"]),
    "chat.defaultPlatformPermission": "limited",
    "chat.sendMode": "queue",
    "chat.lastModel": JSON.stringify({ providerId: "p", modelId: "fixture-model", effort: "low" }),
  };

  const db = { projects, defaultProject, sessions, messages, settings, projectDrafts: {}, calls: [], promoteCalls: [], draftSaves: [] };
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
  const cli = { id: "codex", enabled: true, installState: "installed", version: "0.1.0" };

  const runtime = new Map();
  const gate = async (kind) => {
    const ms = controls.delay[kind] || 0;
    if (ms) await wait(ms);
    if (controls.fail[kind]) throw new Error(`合成 ${kind} 故障`);
  };
  window.__ipc = async (cmd, args = {}) => {
    args = args || {};
    db.calls.push(cmd);
    controls.calls.push({ cmd, at: Date.now() });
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
      case "server_list":
      case "schedule_event_list":
      case "schedule_todo_list":
      case "server_pending_approvals":
      case "chat_running_sessions":
      case "chat_checkpoints_list": return [];
      case "chat_session_stats": await gate("stats"); return null;
      case "chat_action_status": return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
      case "chat_workspace_changes": return { isWorktree: false, workspaceRoot: "/demo/booking", sourceRoot: "/demo/booking", baseCommit: null, files: [], totalAdditions: 0, totalDeletions: 0 };
      case "chat_worktree_status": {
        // p1 与 p-long 为编码 Git 项目；p-nongit 为非 Git 编码项目
        if (args.projectId === "p1" || args.projectId === "p-long") {
          return { state: "local", canChange: true, path: null, baseCommit: null, reason: null };
        }
        return { state: "unsupported", canChange: false, path: null, baseCommit: null, reason: null };
      }
      case "git_status": {
        const repoPath = String(args.repoPath || args.rootUri || "");
        if (repoPath.includes("booking")) return { state: "normal", branch: "main", headOid: "abc1234", dirty: false, ahead: 0, behind: 0, changes: [] };
        if (repoPath.includes("settlement")) return { state: "normal", branch: "feature/settlement-reconcile-v3", headOid: "def5678", dirty: false, ahead: 0, behind: 0, changes: [] };
        return { state: "none", branch: "", headOid: "", dirty: false, ahead: 0, behind: 0, changes: [] };
      }
      case "git_branches": {
        const repoPath = String(args.repoPath || args.rootUri || "");
        if (repoPath.includes("booking")) return [{ name: "main", current: true }];
        if (repoPath.includes("settlement")) return [{ name: "feature/settlement-reconcile-v3", current: true }];
        return [];
      }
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
      case "chat_status": {
        await gate("status");
        const s = findSession(args.id); return Boolean(s && s.running);
      }
      case "chat_session_get": {
        await gate("getSession");
        const s = findSession(args.id); if (!s) throw new Error("会话不存在"); return meta(s);
      }
      case "chat_messages": {
        await gate("messages");
        return copy(db.messages.get(args.sessionId) || []);
      }
      case "chat_messages_page": {
        const list = copy(db.messages.get(args.sessionId) || []);
        return { items: list, hasMore: false, nextBeforeCreatedAt: null, nextBeforeRowId: null };
      }
      case "chat_session_update": {
        const s = findSession(args.id);
        if (!s) throw new Error("会话不存在");
        for (const key of ["title", "draft", "unread", "runner", "cliId", "providerId", "modelId", "effort"]) {
          if (args[key] !== undefined) s[key] = args[key];
        }
        return null;
      }
      case "chat_session_generate_title": { const s = findSession(args.id); return meta(s); }
      case "chat_session_delete": {
        await wait(controls.delay.delete || 0); const idx = db.sessions.findIndex((s) => s.id === args.id); if (idx >= 0) db.sessions.splice(idx, 1); return null; }
      case "chat_new_draft_get": return db.projectDrafts[args.projectId] ? copy(db.projectDrafts[args.projectId]) : null;
      case "chat_new_draft_save": {
        await gate("draftSave");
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
        await gate("promote");
        db.promoteCalls.push(copy(args));
        const draft = db.projectDrafts[args.projectId];
        if (!draft) throw new Error("new_draft_missing");
        if (args.expectedRevision != null && args.expectedRevision !== draft.revision) throw new Error("new_draft_revision_conflict");
        const runner = args.runner || draft.runner || "platform";
        const id = "user-promoted-" + (++seq);
        const created = mkSession(id, args.projectId, "新会话", 0, {
          createdAt: Date.now(),
          updatedAt: Math.max(...db.sessions.map((s) => s.updatedAt || 0), 0) + 10,
          messageCount: 0,
          runner,
          cliId: runner === "cli" ? (args.cliId || draft.cliId || "codex") : null,
          providerId: args.providerId ?? draft.providerId ?? "p",
          modelId: args.modelId ?? draft.modelId ?? "fixture-model",
          effort: args.effort ?? draft.effort ?? "low",
          permissionMode: runner === "platform" ? "platform:limited" : "default",
          pinnedAt: 0,
        });
        db.sessions.push(created);
        db.messages.set(id, []);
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
        const mode = controls.mode;
        const channel = args.channel;
        if (mode === "reject") {
          await wait(controls.delay.send);
          throw new Error("合成：写入前拒绝发送");
        }
        const list = db.messages.get(s.id) || [];
        const userId = "user-" + (++seq);
        const run = { sid: s.id, aborted: false };
        if (mode !== "write-then-throw") {
          list.push({ id: userId, sessionId: s.id, role: "user", content: p.content, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
          db.messages.set(s.id, list);
          s.messageCount = list.length;
          s.updatedAt = Date.now();
        }
        if (mode === "write-then-throw") {
          list.push({ id: userId, sessionId: s.id, role: "user", content: p.content, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
          db.messages.set(s.id, list);
          s.messageCount = list.length;
          await wait(controls.delay.send);
          throw new Error("合成：写入回执丢失");
        }
        s.running = true;
        runtime.set(s.id, run);
        controls.runs.push(run);
        controls.pending.add(run);
        const startedAt = Date.now();
        emit(channel, { type: "turnAccepted", userMessageId: userId });
        emit(channel, { type: "turnStarted", turnId: "turn-" + seq, startedAt });
        const until = performance.now() + controls.delay.send;
        while (!run.aborted && performance.now() < until) await wait(Math.min(25, until - performance.now()));
        try {
          if (run.aborted) {
            s.running = false;
            emit(channel, { type: "error", message: "发送已停止", persisted: true, turnId: "turn-" + seq, workDurationMs: Date.now() - startedAt });
          } else if (mode === "model-error") {
            s.running = false;
            emit(channel, { type: "error", message: "合成：模型连接中断", persisted: true, turnId: "turn-" + seq, workDurationMs: Date.now() - startedAt });
          } else {
            emit(channel, { type: "delta", delta: "合成回复第一段。" });
            const restUntil = performance.now() + controls.delay.afterFirst;
            while (!run.aborted && performance.now() < restUntil) await wait(Math.min(25, restUntil - performance.now()));
            if (run.aborted) {
              s.running = false;
              emit(channel, { type: "error", message: "发送已停止", persisted: true, turnId: "turn-" + seq, workDurationMs: Date.now() - startedAt });
            } else {
              const assistantId = "assistant-" + seq;
              list.push({ id: assistantId, sessionId: s.id, role: "assistant", content: "合成回复第一段。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
              s.messageCount = list.length;
              s.updatedAt = Date.now();
              s.running = false;
              emit(channel, { type: "done", turnId: "turn-" + seq, workDurationMs: Date.now() - startedAt, finalMessageId: assistantId });
            }
          }
          return null;
        } finally {
          runtime.delete(s.id);
          controls.pending.delete(run);
        }
      }
      case "chat_abort": {
        controls.aborts.push({ id: args.sessionId, at: Date.now() });
        await wait(controls.delay.abort);
        const run = runtime.get(args.sessionId);
        if (run) run.aborted = true;
        return null;
      }
      default: return null;
    }
  };
})();
