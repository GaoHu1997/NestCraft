/* CR-201 软件隔离验证：浏览器内合成后端（内存数据替身 + window.__ipc）。
   只服务组件级验证，不代表真实数据库、真实目录创建或权限行为。
   在 CR-196 工作区夹具语义基础上新增：workspace_default_project 返回系统默认项目（id='default'）、
   list_projects 仅返回普通项目（与后端 `WHERE id <> 'default'` 一致）、默认项目会话 t1/t2 与归档 t_arch1。 */
(() => {
  const qs = new URLSearchParams(location.search);
  const mode = qs.get("mode") || "workspace";
  const now = Date.now();
  const hour = 3600 * 1000;
  const mkProject = (id, name, rootUri) => ({
    id, name, kind: "code", rootUri, icon: null, iconColor: null,
    createdAt: now - 10 * hour, updatedAt: now - hour, owner: "", description: "", tags: [],
    storyTotal: 0, storyDone: 0, runningCount: 0,
  });
  const projects = [
    mkProject("p1", "预约服务", "/demo/booking"),
    mkProject("p2", "运维控制台", "/demo/ops"),
    mkProject("p3", "团队知识库", "/demo/kb"),
    mkProject("p4", "增长实验", "/demo/growth"),
    mkProject("p5", "数据看板", "/demo/dashboard"),
    mkProject("p6", "移动端 App", "/demo/mobile"),
  ];
  // CR-201：系统默认项目（不在 projects / list_projects 中；仅 workspace_default_project 返回）。
  const defaultProject = {
    id: "default", name: "默认项目", kind: "work", rootUri: "D:/NestCraft/data/default-project",
    icon: "sparkles", iconColor: "blue", createdAt: now - 12 * hour, updatedAt: now - 12 * hour,
    owner: "", description: "系统默认项目，用于临时任务；文件保存在数据目录 default-project/", tags: [],
    storyTotal: 0, storyDone: 0, runningCount: 0,
  };
  let seq = 0;
  let projSeq = 0;
  const mkSession = (id, projectId, title, order, extra = {}) => ({
    id, projectId, serverId: null, title, cliId: "codex", providerId: null, modelId: null, effort: null,
    draft: "", unread: "none", createdAt: now - order * hour, updatedAt: now - order * hour, messageCount: 4,
    featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
    pinnedAt: 0, runner: "cli", permissionMode: "default", archivedAt: 0, running: false, ...extra,
  });
  const sessions = [
    // CR-201：默认项目夹具（与 UI-CR196-v1.5 设计稿同名会话）
    mkSession("t1", "default", "整理临时任务清单", 1),
    mkSession("t2", "default", "把会议速记整理成待办", 2),
    mkSession("t_arch1", "default", "归档的临时任务草稿", 3, { archivedAt: now - 5 * hour, messageCount: 2 }),
    // 预约服务：9 条有效（按 updatedAt 倒序 s1..s9）+ 23 条归档（a1,a2 + 历史批次 x1..x21）
    mkSession("s1", "p1", "容量校验通过 AC-02 / AC-03", 1),
    mkSession("s2", "p1", "统一预约确认邮件的模板变量", 2),
    mkSession("s3", "p1", "修复候补队列并发写入重复记录", 3),
    mkSession("s4", "p1", "补全时段管理接口的边界测试", 4),
    mkSession("s5", "p1", "梳理预订改期流程的状态机", 6),
    mkSession("s6", "p1", "重构座位图组件的错位问题", 7),
    mkSession("s7", "p1", "生成接口文档与调用示例", 8),
    mkSession("s8", "p1", "接入短信通道的失败重试", 9),
    mkSession("s9", "p1", "初始化项目的目录与权限约定", 10),
    mkSession("a1", "p1", "讨论会员积分与预约抵扣方案", 5, { archivedAt: now - 20 * hour, messageCount: 4 }),
    mkSession("a2", "p1", "尝试把日历同步到团队共享表", 30, { archivedAt: now - 30 * hour, messageCount: 2 }),
    // 运维控制台：7 条有效，第 6 条 o6 正在执行；1 条归档
    mkSession("o1", "p2", "整理网关告警的降噪规则", 1),
    mkSession("o2", "p2", "修复部署脚本的路径拼接", 2),
    mkSession("o3", "p2", "检查备份任务的失败重试策略", 3),
    mkSession("o4", "p2", "把慢查询看板迁到新指标口径", 4),
    mkSession("o5", "p2", "梳理主机凭据轮换的审批流", 5),
    mkSession("o6", "p2", "排查网关 502 批量失败与回滚", 5.5, { running: true }),
    mkSession("o7", "p2", "初始化监控探针的健康检查", 11),
    mkSession("oa1", "p2", "排查旧版日志轮转占满磁盘", 12, { archivedAt: now - 22 * hour, messageCount: 3 }),
    // 团队知识库：2 条
    mkSession("k1", "p3", "整理新员工入职知识清单", 1),
    mkSession("k2", "p3", "合并重复的术语条目并补反链", 2),
    // 数据看板（未加入工作区）：4 条有效 + 1 条归档
    mkSession("d1", "p5", "统一周报的新增用户口径", 1),
    mkSession("d2", "p5", "修复漏斗图在窄屏下的图例换行", 2),
    mkSession("d3", "p5", "接入新版埋点字段说明", 3),
    mkSession("d4", "p5", "统一图表色板与深色对比度", 4),
    mkSession("da1", "p5", "梳理旧版报表的取数逻辑", 15, { archivedAt: now - 25 * hour, messageCount: 2 }),
    // 移动端 App（未加入工作区）：3 条
    mkSession("m1", "p6", "修复离线草稿在切换账号后丢失", 1),
    mkSession("m2", "p6", "调整首页卡片的骨架屏高度", 2),
    mkSession("m3", "p6", "接入推送权限的引导流程", 3),
  ];
  // 预约服务额外 21 条历史归档：用于默认收起 / 首批 20 条 / 加载更多 / 标题关键字搜索。
  for (let i = 1; i <= 21; i += 1) {
    const n = String(i).padStart(2, "0");
    sessions.push(mkSession("x" + i, "p1", "历史归档会话 · 批次 " + n, 40 + i, {
      archivedAt: now - (40 + i) * hour,
      updatedAt: now - (45 + i) * hour,
      messageCount: 4,
    }));
  }
  if (qs.get("noarchive")) for (const s of sessions) s.archivedAt = 0;
  const settings = {};
  if ((mode === "workspace" || mode === "settings" || (mode === "app" && qs.get("seed") === "workspace")) && !qs.get("empty")) {
    settings["workspace.projects.v1"] = JSON.stringify(["p1", "p2", "p3", "p4"]);
  }
  const db = { settings, projects, defaultProject, sessions, calls: [] };
  window.__db = db;
  window.__TAURI_INTERNALS__ = {};
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const meta = (s) => ({ ...s });
  const byPinnedThenTime = (a, b) => ((b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0)) || (b.updatedAt - a.updatedAt);
  const archivedList = () => db.sessions.filter((s) => s.archivedAt > 0);

  window.__ipc = async (cmd, args = {}) => {
    db.calls.push(cmd);
    switch (cmd) {
      case "get_setting": return Object.prototype.hasOwnProperty.call(db.settings, args.key) ? db.settings[args.key] : null;
      case "set_setting": db.settings[args.key] = args.value; return null;
      // CR-201：普通项目列表与后端一致排除默认项目；默认项目仅由 workspace_default_project 返回。
      case "list_projects": return db.projects.filter((p) => p.id !== "default");
      case "workspace_default_project": return { ...db.defaultProject };
      case "kb_list": return Array.from({ length: 4 }, (_, i) => ({ id: `kb${i}`, name: `知识库${i}` }));
      case "server_list": return Array.from({ length: 3 }, (_, i) => ({ id: `server${i}`, name: `服务器${i}` }));
      case "schedule_event_list":
      case "schedule_todo_list": return [];
      case "usage_stats": {
        if (db.usageError) throw new Error("模拟读取失败");
        const totals = { inputTokens: 1200, outputTokens: 300, cacheTokens: 200, requests: 3, cacheHitRate: 16.67 };
        const date = new Date(now).toISOString().slice(0, 10);
        return { range: args.range, from: args.from || date, to: args.to || date, asOf: now, totals,
          days: [{ date, ...totals }], hours: Array.from({ length: 24 }, (_, hour) => ({ hour, inputTokens: 0, outputTokens: 0, cacheTokens: 0, requests: 0, models: [], ...(hour === 9 ? { ...totals, models: [{ name: 'Demo', ...totals }] } : {}) })),
          models: [{ name: 'Demo', source: 'platform', ...totals }], providers: [{ name: '演示', ...totals }], unknownSources: 0 };
      }
      case "server_pending_approvals": return [];
      case "get_theme": return qs.get("theme") === "dark" ? "dark" : "light";
      case "set_theme": return null;
      case "get_avatar_style": return "b";
      case "get_avatar_image": return null;
      case "chat_sessions": {
        return db.sessions
          .filter((s) => !s.archivedAt && (!args.projectId || s.projectId === args.projectId))
          .sort(byPinnedThenTime)
          .map(meta);
      }
      case "chat_sessions_page": {
        const kw = String(args.keyword || "").trim().toLowerCase();
        let list = db.sessions.filter((s) => !s.archivedAt && (!args.projectId || s.projectId === args.projectId));
        if (kw) list = list.filter((s) => s.title.toLowerCase().includes(kw));
        list = list.sort(byPinnedThenTime);
        const limit = Number(args.limit || 20);
        const items = list.slice(0, limit).map(meta);
        return { items, total: list.length, hasMore: list.length > items.length, nextCursor: null };
      }
      case "chat_status": { const s = db.sessions.find((x) => x.id === args.id); return Boolean(s && s.running); }
      case "chat_session_get": { const s = db.sessions.find((x) => x.id === args.id); if (!s) throw "会话不存在"; return meta(s); }
      case "chat_session_archive": {
        const s = db.sessions.find((x) => x.id === args.id);
        if (!s) throw "会话不存在";
        if (s.running) throw "会话运行中，停止后再归档";
        s.archivedAt = Date.now();
        return null;
      }
      case "chat_session_restore": {
        const s = db.sessions.find((x) => x.id === args.id);
        if (!s) throw "会话不存在";
        s.archivedAt = 0;
        return null;
      }
      case "chat_session_pin": {
        const s = db.sessions.find((x) => x.id === args.id);
        if (!s) throw "会话不存在";
        s.pinnedAt = args.pinned ? Date.now() : 0;
        return meta(s);
      }
      case "chat_session_fork": {
        const s = db.sessions.find((x) => x.id === args.id);
        if (!s) throw "会话不存在";
        if (s.running) throw "会话运行中，停止后再分叉";
        const id = "fork-" + (++seq);
        const clone = mkSession(id, s.projectId, "分叉 · " + (s.title || "未命名会话"), 0, {
          createdAt: Date.now(), updatedAt: Date.now(), messageCount: s.messageCount || 0, pinnedAt: 0, archivedAt: 0,
        });
        db.sessions.unshift(clone);
        return meta(clone);
      }
      case "chat_session_update": {
        const s = db.sessions.find((x) => x.id === args.id);
        if (!s) throw "会话不存在";
        if (typeof args.title === "string") s.title = args.title;
        return null;
      }
      case "chat_archived_projects": {
        const kw = String(args.keyword || "").trim().toLowerCase();
        const counts = new Map();
        for (const s of archivedList()) {
          if (kw && !s.title.toLowerCase().includes(kw)) continue;
          const key = s.projectId ?? "__none__";
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return [...counts.entries()].map(([key, count]) => ({ projectId: key === "__none__" ? null : key, count }));
      }
      case "chat_archived_sessions": {
        await sleep(80);
        const kw = String(args.keyword || "").trim().toLowerCase();
        let list = archivedList().slice();
        if (args.projectId) list = list.filter((s) => s.projectId === args.projectId);
        else if (args.unassignedOnly) list = list.filter((s) => !s.projectId);
        if (kw) list = list.filter((s) => s.title.toLowerCase().includes(kw));
        list.sort((a, b) => (b.archivedAt - a.archivedAt) || (b.updatedAt - a.updatedAt) || (a.id < b.id ? 1 : -1));
        const total = list.length;
        const offset = Math.max(0, Number(args.offset || 0));
        const limit = Math.max(1, Number(args.limit || 20));
        const items = list.slice(offset, offset + limit).map(meta);
        return { items, total, hasMore: offset + items.length < total };
      }
      case "chat_session_delete": {
        const idx = db.sessions.findIndex((x) => x.id === args.id);
        if (idx >= 0) db.sessions.splice(idx, 1);
        return null;
      }
      case "create_project": {
        const name = String(args.name || "").trim();
        const kind = String(args.kind || "code");
        if (!name) throw "项目名称不能为空";
        if (!["code", "work"].includes(kind)) throw "项目类型不合法";
        const rootUri = String(args.rootUri || "").trim();
        if (!rootUri) throw "必须选择项目目录";
        if (db.projects.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw "项目名称已存在";
        const id = String(args.id || "").trim() || ("proj-" + (++projSeq) + "abcdef0123456789");
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw "项目标识格式不正确";
        if (id === "default") throw "项目标识 default 为系统默认项目保留，不能创建";
        if (db.projects.some((p) => p.id === id)) throw "项目标识已存在";
        const created = { ...mkProject(id, name, rootUri), kind, owner: args.owner || "", description: args.description || "", tags: Array.isArray(args.tags) ? args.tags : [] };
        db.projects.push(created);
        return { ...created };
      }
      case "pick_project_directory": return "D:/work/new-project";
      case "chat_session_create": {
        const id = "new-" + (++seq);
        const s = mkSession(id, args.projectId, "新会话", 0, { createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0 });
        db.sessions.unshift(s);
        return meta(s);
      }
      case "chat_messages": {
        const count = args.sessionId === "a1" || args.sessionId === "t_arch1" ? 2 : 2;
        return Array.from({ length: count }, (_, i) => ({
          id: "msg-" + args.sessionId + "-" + i, sessionId: args.sessionId, role: i % 2 === 0 ? "user" : "assistant",
          content: i % 2 === 0 ? "合成归档会话消息 " + (i + 1) : "合成只读回复 " + (i + 1), metaJson: null, refsJson: null, gitContextJson: null, createdAt: Date.now() - (count - i) * 60000,
        }));
      }
      default: return null;
    }
  };
})();
