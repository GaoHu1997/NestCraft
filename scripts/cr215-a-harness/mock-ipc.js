/* CR-215 第 1、2 项（FEAT-010／STORY-020）软件隔离验证：浏览器内合成后端。
   真实 ChatPanel / StatsBar / WorkspaceChangesBar / Composer + 真实 CSS + 合成 __ipc。 */
(() => {
  const qs = new URLSearchParams(location.search);
  const longScroll = qs.get("long") === "1";
  const statsMode = qs.get("stats") || "full";
  const capMode = qs.get("cap") || "full";
  const treeMode = qs.get("tree") || "deep";
  const changesMode = qs.get("changes") || "on";
  const now = Date.now();
  const hour = 3600 * 1000;
  let seq = 0;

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
    mkSession("s-pin", "p1", "置顶：修复登录会话超时", 1, { pinnedAt: now - 5000 }),
    mkSession("s1", "p1", "梳理预约表单校验规则", 2, { unread: "success" }),
    mkSession("s2", "p1", "排查库存扣减并发锁等待", 3),
    mkSession("s3", "p1", "补充退款回调幂等测试", 4),
  ];

  const usageMeta = JSON.stringify({ usage: { inputTokens: 1140000, outputTokens: 2100 } });
  const messages = new Map();
  for (const s of sessions) {
    const count = longScroll && s.id === "s-pin" ? 24 : 2;
    const rows = [];
    for (let i = 0; i < count; i++) {
      const isLast = i === count - 1;
      rows.push({
        id: `m-${s.id}-${i}`,
        sessionId: s.id,
        role: i % 2 === 0 ? "user" : "assistant",
        content: i % 2 === 0
          ? `第 ${i + 1} 段用户输入：用于验证会话渲染与消息区滚动行为。`
          : `第 ${i + 1} 段助手回复：当前处于合成隔离验证环境，正文为合成长文本。`,
        metaJson: isLast && statsMode !== "empty" ? usageMeta : null,
        refsJson: null,
        gitContextJson: null,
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

  const db = { projects, defaultProject, sessions, messages, settings, calls: [], promoteCalls: [] };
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

  const changesSummary = () => {
    if (changesMode === "off") {
      return { isWorktree: false, workspaceRoot: "/demo/booking", sourceRoot: null, baseCommit: null, files: [], totalAdditions: 0, totalDeletions: 0 };
    }
    const files = [
      { path: "src/modules/chat/ChatPanel.tsx", status: "M", additions: 128, deletions: 34 },
      { path: "src/modules/chat/chat.css", status: "M", additions: 42, deletions: 11 },
      { path: "docs/PRD/CR-212-AI会话框四项体验调整.md", status: "A", additions: 86, deletions: 0 },
      ...Array.from({ length: 103 }, (_, index) => ({ path: `src/synthetic/file-${String(index).padStart(3, "0")}.ts`, status: "M", additions: 1, deletions: 0 })),
    ];
    return { isWorktree: false, workspaceRoot: "/demo/booking", sourceRoot: null, baseCommit: null, files, totalAdditions: 13100, totalDeletions: 23 };
  };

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
      case "kb_list": return [];
      case "kb_grants": return [];
      case "kb_tree": return [];
      case "skill_list": return capMode === "empty" ? [] : capMode === "partial" ? [{ id: "sk-w", name: "docs-writer", description: "文档写作", enabled: true, sourceRef: "synthetic", builtin: false }] : Array.from({ length: 26 }, (_, i) => ({ id: `sk-${i}`, name: `skill-${i}`, description: `合成技能 ${i}`, enabled: true, sourceRef: "synthetic", builtin: false }));
      case "mcp_list": return capMode === "full" ? [{ id: "mcp-1", name: "合成 MCP", transport: "stdio", command: "synthetic", args: [], env: {}, url: null, enabled: true, tools: [] }] : [];
      case "tool_list": return capMode === "full" ? Array.from({ length: 30 }, (_, i) => ({ id: `tool-${i}`, name: `tool_${i}`, description: `合成工具 ${i}`, risk: "low", enabled: true, builtin: false })) : [];
      case "fs_list_dir": return Array.from({ length: 40 }, (_, i) => ({ name: `file-${i}.ts`, path: `/demo/booking/file-${i}.ts`, isDir: false, size: 100 + i }));
      case "fs_list_tree": {
        if (treeMode === "error") throw new Error("TREE_NODE_LIMIT: 合成目录树超预算");
        if (treeMode === "slow") await new Promise((resolve) => setTimeout(resolve, 900));
        const root = "/demo/booking";
        const files = treeMode === "empty" ? [] : [
          "README.md",
          "src/modules/chat/Composer.tsx",
          "src/modules/chat/ChatPanel.tsx",
          "src/modules/chat/chat.css",
          "src/modules/chat/ModelPicker.tsx",
          "src/booking/idempotency.ts",
          "src/booking/service.ts",
          "src/booking/routes/booking.ts",
          "src-tauri/src/commands/fs_tree.rs",
          "docs/guide/setup.md",
        ];
        const dirs = new Set();
        for (const rel of files) {
          const parts = rel.split("/");
          for (let k = 1; k < parts.length; k++) dirs.add(parts.slice(0, k).join("/"));
        }
        const nodes = [];
        for (const d of dirs) nodes.push({ name: d.split("/").pop(), path: root + "/" + d, isDir: true, size: null });
        for (const rel of files) nodes.push({ name: rel.split("/").pop(), path: root + "/" + rel, isDir: false, size: 120 });
        db.calls.push("fs_list_tree_nodes:" + nodes.length);
        return copy(nodes);
      }
      case "server_list":
      case "schedule_event_list":
      case "schedule_todo_list":
      case "server_pending_approvals":
      case "chat_running_sessions":
      case "chat_checkpoints_list": return [];
      case "chat_session_stats": {
        if (statsMode === "empty" || !args.sessionId) return null;
        return {
          schema: "dsh.session-stats.snapshot.v1",
          rule: "dsh",
          sessionId: args.sessionId,
          scope: "session",
          source: "platform",
          complete: true,
          observedTurns: 123456,
          unobservedTurns: 0,
          acceptedRounds: 123456,
          rounds: 123456,
          steps: 7890123,
          modelMs: 12340,
          ttftMs: 800,
          tps: 123456,
        };
      }
      case "chat_action_status": return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
      case "chat_workspace_changes": return copy(changesSummary());
      case "chat_worktree_status": return { state: "local", canChange: true, path: null, baseCommit: null, reason: null };
      case "git_status": {
        const repoPath = String(args.repoPath || args.rootUri || "");
        if (repoPath.includes("booking")) return { state: "normal", branch: "main", headOid: "abc1234", dirty: false, ahead: 0, behind: 0, changes: [] };
        return { state: "none", branch: "", headOid: "", dirty: false, ahead: 0, behind: 0, changes: [] };
      }
      case "git_branches": {
        const repoPath = String(args.repoPath || args.rootUri || "");
        return repoPath.includes("booking") ? [{ name: "main", current: true }] : [];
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
      case "chat_status": { const s = findSession(args.id); return Boolean(s && s.running); }
      case "chat_session_get": { const s = findSession(args.id); if (!s) throw new Error("会话不存在"); return meta(s); }
      case "chat_messages": return copy(db.messages.get(args.sessionId) || []);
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
      case "chat_session_delete": { const idx = db.sessions.findIndex((s) => s.id === args.id); if (idx >= 0) db.sessions.splice(idx, 1); return null; }
      case "chat_new_draft_get": return null;
      case "chat_new_draft_save": return null;
      case "chat_new_draft_clear": return null;
      case "chat_session_promote_draft": return null;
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
        const list = db.messages.get(s.id) || [];
        list.push({ id: "user-" + (++seq), sessionId: s.id, role: "user", content: p.content, metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() });
        db.messages.set(s.id, list);
        s.messageCount = list.length;
        s.updatedAt = Date.now();
        const channel = args.channel;
        setTimeout(() => {
          try {
            channel?.onmessage?.({ type: "turnAccepted", userMessageId: "acc-" + seq });
            channel?.onmessage?.({ type: "done", turnId: "turn-" + seq });
          } catch {}
        }, 30);
        return null;
      }
      default: return null;
    }
  };
})();
