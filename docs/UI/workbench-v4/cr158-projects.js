/* CR-158 / UI-CR158-v1：项目管理页面重设计与卡片宽高统一（仅设计资源）。
   - 接管 Screens.home("projects")，保留所有既有交互选择器：
     article.proj-card[data-act="open-project"][data-id]、[data-c070-open]、
     [data-act="project-edit"]、[data-act="project-new"]、#proj-search、
     [data-act="project-filter"]，并保持 CR-144 空描述不渲染 .proj-card-desc 的规则。
   - 支持通过 URL 参数 ?page=projects、?fixture=cr158-mixed|cr144-projects、
     ?state=default|loading|error|empty、?theme=light|dark 直接切换设计场景。 */
window.CR158 = (() => {
  "use strict";
  const UI = window.UI;
  if (!UI) return null;
  const { D, esc, icon, store, projTile, render } = UI;
  const Screens = window.Screens = window.Screens || {};

  /* 保存默认 4 项目夹具副本，支持设计评审在「默认 4 项」与「18 项混排对照」间无损切换 */
  const BASE_PROJECTS = D.projects.map(p => ({ ...p, tags: [...(p.tags || [])] }));

  /* 18 项高低密度混排对照夹具（脱敏业务情景夹具：还原无描述无标签、两行描述+多标签、
     37 位长 proj-<hex> 编号、0/0 与 0/237 与 100% 进度、未分配与已分配负责人、编码与办公混合） */
  const MIXED_18_FIXTURE = [
    { id: "proj-dffbd22abc824e7fa39257abbab92a19", key: "CR151B1", name: "CR151 B 源码逆向人工补充结果 (partial)", kind: "code", owner: "", desc: "", tags: [], stories: 237, done: 0, running: 0, updated: "更新于 2026/12/15", iconColor: "blue" },
    { id: "proj-9c33763a30d94e138bb24790bb351e4e", key: "CR151B2", name: "CR151 B 净化纯代码 (41ff36b0)", kind: "code", owner: "", desc: "", tags: [], stories: 0, done: 0, running: 0, updated: "更新于 2026/12/15", iconColor: "indigo" },
    { id: "proj-c3bc6a27515c454b8e36dab9b32331ac", key: "CR151B3", name: "CR151 B 纯代码 (reverse@5 对照)", kind: "code", owner: "", desc: "", tags: [], stories: 0, done: 0, running: 0, updated: "更新于 2026/12/15", iconColor: "blue" },
    { id: "proj-f8a44771f8584310b000591eee45a940", key: "CR151A", name: "CR151 A 文档基线 (reverse@5 对照)", kind: "code", owner: "", desc: "", tags: [], stories: 228, done: 0, running: 0, updated: "更新于 2026/12/15", iconColor: "teal" },
    { id: "proj-fb4576fdee0b42369984b5d17a587386", key: "IPCV4B1", name: "IPC逆向-20261213-v4-B-纯源码", kind: "code", owner: "", desc: "当前仓库源码的纯代码副本；用于最新逆向编排内容对照与分域覆盖基线核验。", tags: ["IPC", "reverse-v4", "code-only"], stories: 0, done: 0, running: 1, updated: "更新于 2026/12/13", iconColor: "violet" },
    { id: "proj-88613e0cc83a49e7af7d121e74574cfd", key: "IPCV4B2", name: "IPC逆向-20261213-v4-B", kind: "code", owner: "林澈", ownerInitials: "林", desc: "当前仓库源码的纯代码副本；用于最新逆向编排内容对照。", tags: ["IPC", "reverse-v4", "code-only", "benchmark", "v4"], stories: 156, done: 64, running: 0, updated: "更新于 2026/12/13", iconColor: "blue" },
    { id: "proj-4db3205d69e946c099b996e2d2cfe241", key: "IPCV3B", name: "IPC逆向-20261210-v3-B", kind: "code", owner: "", desc: "", tags: [], stories: 134, done: 0, running: 0, updated: "更新于 2026/12/10", iconColor: "slate" },
    { id: "proj-092e3380f64348ba87c30f9da198799d", key: "IPCV3A", name: "IPC正向-20261210-v3-A", kind: "code", owner: "周野", ownerInitials: "周", desc: "补全 docs/Plan front matter 后的完整产品需求基线项目。", tags: [], stories: 228, done: 148, running: 0, updated: "更新于 2026/12/10", iconColor: "green" },
    { id: "proj-156697425e4245a2824786639c2d2636", key: "IPCV2B", name: "IPC逆向-20261210-v2-B", kind: "code", owner: "", desc: "", tags: [], stories: 0, done: 0, running: 0, updated: "更新于 2026/12/10", iconColor: "blue" },
    { id: "proj-1bafce8a47574a02a0a219305f5d9c85", key: "IPCV2A", name: "IPC正向基线-20261210-v2-A", kind: "code", owner: "", desc: "", tags: [], stories: 72, done: 0, running: 0, updated: "更新于 2026/12/10", iconColor: "teal" },
    { id: "proj-9e99e243a0a0430890481f01bda50f74", key: "IPCB", name: "IPC逆向-20261210-B", kind: "code", owner: "", desc: "", tags: [], stories: 0, done: 0, running: 0, updated: "更新于 2026/12/10", iconColor: "slate" },
    { id: "proj-0baec5c0e3c94cfa8b2a283675f0c459", key: "IPCA", name: "IPC正向基线-20261210-A", kind: "code", owner: "", desc: "", tags: [], stories: 48, done: 48, running: 0, updated: "更新于 2026/12/10", iconColor: "green" },
    { id: "proj-71a0e9b344d14a928f0e1c4b2390a112", key: "SETTLE", name: "清算核心服务", kind: "code", owner: "林澈", ownerInitials: "林", desc: "日终对账批次、差错挂账处理与多渠道流水核销。", tags: ["核心", "账务"], stories: 24, done: 18, running: 2, updated: "更新于 2026/12/09", iconColor: "indigo" },
    { id: "proj-52c8d1098e774c15b3a098f7120e44d8", key: "QA", name: "自动化回归测试集", kind: "code", owner: "周野", ownerInitials: "周", desc: "", tags: ["回归", "隔离沙箱"], stories: 19, done: 19, running: 0, updated: "更新于 2026/12/08", iconColor: "teal" },
    { id: "PRJ-1009", key: "BRAND", name: "品牌与官网", kind: "work", owner: "陈雨", ownerInitials: "陈", desc: "命名、图形标志、官网信息架构与发布物料归档。", tags: ["品牌", "发布物料"], stories: 6, done: 6, running: 0, updated: "更新于 2026/12/06", icon: "briefcase", iconColor: "amber" },
    { id: "PRJ-1018", key: "RESEARCH", name: "市场研究资料", kind: "work", owner: "陈雨", ownerInitials: "陈", desc: "活动预约场景的竞品调研、访谈纪要与结论沉淀。", tags: ["调研"], stories: 8, done: 5, running: 0, updated: "更新于 2026/12/05", icon: "bookOpen", iconColor: "orange" },
    { id: "PRJ-1042", key: "BOOKING", name: "预约服务", kind: "code", owner: "林澈", ownerInitials: "林", desc: "社区活动预约：时段容量、幂等下单、取消回补与交付追溯。", tags: ["核心", "幂等"], stories: 11, done: 4, running: 1, updated: "今天 14:32", iconColor: "blue" },
    { id: "PRJ-1031", key: "OPS", name: "运维控制台", kind: "code", owner: "周野", ownerInitials: "周", desc: "多主机连接、巡检任务与受限命令执行，含高风险审批。", tags: ["SSH", "审批"], stories: 16, done: 9, running: 0, updated: "今天 11:07", iconColor: "violet" }
  ].map(p => ({ ...BASE_PROJECTS[0], ...p, path: p.path || ("D:/work/" + p.key.toLowerCase()) }));

  const state = {
    viewState: "default", // default | loading | error | empty
    fixture: "base"       // base | cr158-mixed | cr144-projects
  };

  /* 缩写形如 proj-<16位以上hex> 的冗长自动编号为 proj-<前6位>，完整 ID 保留在 title 与搜索中 */
  function formatShortId(id) {
    const raw = String(id || "");
    const m = /^proj-([0-9a-f]{16,})$/i.exec(raw);
    if (m) return "proj-" + m[1].slice(0, 6).toLowerCase();
    return raw;
  }

  function ownerInitial(owner, fallbackInitials) {
    const clean = String(owner || "").trim();
    if (!clean) return "";
    if (fallbackInitials && String(fallbackInitials).trim() && String(fallbackInitials).trim() !== "—") {
      return String(fallbackInitials).trim().slice(0, 2).toUpperCase();
    }
    return clean.slice(0, 1).toUpperCase();
  }

  function storiesOf(pid) {
    return D.requirements.filter(r => r.kind === "story" && r.project === pid);
  }
  function tasksOf(pid) {
    return D.tasks.filter(t => t.project === pid);
  }
  function projStats(p) {
    const reqStories = storiesOf(p.id);
    if (reqStories.length > 0) {
      return {
        total: reqStories.length,
        done: reqStories.filter(x => x.status === "completed").length,
        running: tasksOf(p.id).filter(t => t.status === "running" || t.status === "verifying").length
      };
    }
    return {
      total: Number(p.stories) || 0,
      done: Number(p.done) || 0,
      running: Number(p.running) || 0
    };
  }

  function applyFixture(name) {
    if (name === "cr158-mixed") {
      state.fixture = "cr158-mixed";
      D.projects = MIXED_18_FIXTURE.map(p => ({ ...p, tags: [...(p.tags || [])] }));
    } else if (name === "base") {
      state.fixture = "base";
      D.projects = BASE_PROJECTS.map(p => ({ ...p, tags: [...(p.tags || [])] }));
    }
  }

  /* 解析初始 URL 参数（仅在显式请求时切换页面/主题/夹具，不影响默认启动） */
  const params = new URLSearchParams(location.search);
  if (params.get("theme") === "dark" || params.get("theme") === "light") {
    const t = params.get("theme");
    store.theme = t;
    document.documentElement.dataset.theme = t;
  }
  if (params.get("fixture") === "cr158-mixed") {
    applyFixture("cr158-mixed");
    store.active = "home";
    store.homePage = "projects";
  } else if (params.get("fixture") === "cr144-projects") {
    state.fixture = "cr144-projects";
  }
  if (params.get("page") === "projects") {
    store.active = "home";
    store.homePage = "projects";
  }
  if (["default", "loading", "error", "empty"].includes(params.get("state"))) {
    state.viewState = params.get("state");
  }

  function renderTagsStrip(tags, running) {
    const items = [];
    if (running > 0) {
      items.push({ html: `<span class="tag blue c158-tag-run"><i class="c158-pulse"></i>${running} 个运行</span>`, label: `${running} 个运行` });
    }
    const maxVisibleTags = running > 0 ? 2 : 3;
    const cleanTags = (tags || []).map(t => String(t || "").trim()).filter(Boolean);
    cleanTags.slice(0, maxVisibleTags).forEach(t => {
      items.push({ html: `<span class="tag gray" title="${esc(t)}">${esc(t)}</span>`, label: t });
    });
    const rest = cleanTags.slice(maxVisibleTags);
    if (rest.length > 0) {
      items.push({
        html: `<span class="tag c158-tag-more" title="${esc("其余标签：" + rest.join("、"))}">+${rest.length}</span>`,
        label: `+${rest.length}`
      });
    }
    if (!items.length) return "";
    return `<div class="proj-card-tags">${items.map(x => x.html).join("")}</div>`;
  }

  function renderCard(p) {
    const s = projStats(p);
    const pct = s.total > 0 ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
    const isDone = s.total > 0 && s.done >= s.total;
    const isZero = s.total === 0;
    const descText = String(p.desc ?? "").trim();
    const hasDesc = descText.length > 0;
    const tagsHtml = renderTagsStrip(p.tags, s.running);
    const hasTags = tagsHtml.length > 0;
    const bodyCls = hasDesc && hasTags ? "has-both" : (!hasDesc && !hasTags ? "is-bare" : "has-single");

    const ownerName = String(p.owner || "").trim();
    const hasOwner = ownerName.length > 0;
    const avHtml = hasOwner ? esc(ownerInitial(ownerName, p.ownerInitials)) : icon("user", "ico-12");
    const updatedRaw = String(p.updated || "").trim();
    const updatedText = updatedRaw || "刚刚";
    const shortId = formatShortId(p.id);

    return `<article class="card proj-card" tabindex="0" aria-label="${esc("打开项目 " + p.name)}" data-act="open-project" data-id="${esc(p.id)}">
      <div class="proj-card-h">
        <button type="button" class="icon-tile-btn" data-c070-open="${esc(p.id)}" data-c070-kind="project" title="选择图标与颜色" aria-label="选择项目图标与颜色">${projTile(p)}</button>
        <div class="proj-card-t">
          <b class="ellipsis" title="${esc(p.name)}">${esc(p.name)}</b>
          <div class="c158-submeta">
            <span class="c158-kind ${p.kind === "work" ? "work" : "code"}">${p.kind === "work" ? "办公" : "编码"}</span>
            <span class="c158-dot" aria-hidden="true">·</span>
            <span class="c158-id" title="${esc(p.id)}">${esc(shortId)}</span>
          </div>
        </div>
        <button type="button" class="c158-edit-btn" data-act="project-edit" data-id="${esc(p.id)}" aria-label="${esc("编辑项目 " + p.name)}" title="编辑项目">${icon("edit", "ico-14")}</button>
      </div>
      <div class="c158-card-body ${bodyCls}">
        ${hasDesc ? `<p class="proj-card-desc" title="${esc(descText)}">${esc(descText)}</p>` : ""}
        ${tagsHtml}
      </div>
      <div class="proj-card-progress c158-progress ${isDone ? "is-done" : ""} ${isZero ? "is-zero" : ""}">
        <span class="c158-progress-lbl">需求进度</span>
        <div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        <span class="num">${s.done}/${s.total}</span>
      </div>
      <div class="proj-card-f">
        <div class="c158-foot-meta">
          <span class="c158-owner ${hasOwner ? "" : "is-unassigned"}" title="${esc(hasOwner ? "负责人：" + ownerName : "未分配负责人")}">
            <span class="c158-owner-av" aria-hidden="true">${avHtml}</span>
            <span class="c158-owner-name">${esc(hasOwner ? ownerName : "未分配负责人")}</span>
          </span>
          <span class="c158-dot" aria-hidden="true">·</span>
          <span class="c158-updated" title="${esc(updatedText)}">${esc(updatedText)}</span>
        </div>
        <button type="button" class="c158-open-btn" data-act="open-project" data-id="${esc(p.id)}">打开</button>
      </div>
    </article>`;
  }

  function renderSkeletonGrid() {
    const cards = Array.from({ length: 6 }, () => `<div class="c158-skel-card" aria-hidden="true">
      <div style="display:flex;align-items:center;gap:11px">
        <span class="c158-skel-bar" style="width:40px;height:40px;border-radius:10px;flex:0 0 auto"></span>
        <div style="flex:1;display:grid;gap:6px">
          <span class="c158-skel-bar" style="width:68%;height:14px"></span>
          <span class="c158-skel-bar" style="width:42%;height:11px"></span>
        </div>
      </div>
      <div style="display:grid;gap:6px;align-content:center">
        <span class="c158-skel-bar" style="width:90%;height:12px"></span>
        <span class="c158-skel-bar" style="width:56%;height:12px"></span>
      </div>
      <span class="c158-skel-bar" style="width:100%;height:28px;border-radius:7px"></span>
      <div style="display:flex;align-items:center;justify-content:space-between;padding-top:8px;border-top:1px solid var(--line-soft)">
        <span class="c158-skel-bar" style="width:48%;height:14px"></span>
        <span class="c158-skel-bar" style="width:52px;height:24px;border-radius:6px"></span>
      </div>
    </div>`).join("");
    return `<div class="proj-grid" aria-busy="true" aria-label="正在加载项目列表">${cards}</div>`;
  }

  function projectsPage() {
    const allProjects = state.viewState === "empty" ? [] : (D.projects || []);
    const q = (store.projQuery || "").trim().toLowerCase();
    const filter = store.projectFilter || "all";

    const countAll = allProjects.length;
    const countCode = allProjects.filter(p => p.kind === "code").length;
    const countWork = allProjects.filter(p => p.kind === "work").length;

    const rows = allProjects.filter(p => {
      if (filter !== "all" && p.kind !== filter) return false;
      if (!q) return true;
      const hay = `${p.name || ""} ${p.id || ""} ${p.key || ""} ${p.owner || ""} ${p.desc || ""} ${(p.tags || []).join(" ")} ${p.path || ""}`.toLowerCase();
      return hay.includes(q);
    });

    const runningTotal = rows.reduce((sum, p) => sum + projStats(p).running, 0);
    const isFiltered = filter !== "all" || q.length > 0;

    let mainArea = "";
    if (state.viewState === "loading") {
      mainArea = renderSkeletonGrid();
    } else if (state.viewState === "error") {
      mainArea = `<div class="c158-state-card" role="alert">
        <span class="c158-state-ico err">${icon("alert", "ico-20")}</span>
        <b>读取项目列表失败</b>
        <p>本地项目索引暂时不可读（SQLITE_BUSY: database is locked）。项目目录内容未受影响。</p>
        <div class="c158-state-acts">
          <button type="button" class="btn primary" data-c158-act="retry">${icon("refresh", "ico-14")}重试加载</button>
        </div>
      </div>`;
    } else if (allProjects.length === 0) {
      mainArea = `<div class="c158-state-card">
        <span class="c158-state-ico">${icon("folder", "ico-20")}</span>
        <b>还没有项目</b>
        <p>选择本机目录创建编码或办公项目；卡片将统一展示需求进度、运行状态与负责人。</p>
        <div class="c158-state-acts">
          <button type="button" class="btn primary" data-act="project-new">${icon("plus", "ico-14")}新建项目</button>
        </div>
      </div>`;
    } else if (rows.length === 0) {
      mainArea = `<div class="c158-state-card">
        <span class="c158-state-ico">${icon("search", "ico-20")}</span>
        <b>没有匹配的项目</b>
        <p>当前筛选条件下未找到结果，可尝试更换关键词或重置分类筛选。</p>
        <div class="c158-state-acts">
          <button type="button" class="btn" data-c158-act="clear-filter">清空筛选条件</button>
        </div>
      </div>`;
    } else {
      mainArea = `<div class="proj-grid">${rows.map(renderCard).join("")}</div>`;
    }

    const summaryText = state.viewState === "loading"
      ? "正在读取…"
      : isFiltered
        ? `显示 ${rows.length} / ${countAll} 个项目`
        : `${countAll} 个项目`;

    return `<div class="page c158-projects-page" data-ui-version="UI-CR158-v1">
      <div class="page-h c158-head">
        <div class="titles">
          <h1 class="page-title">项目管理</h1>
          <p class="page-sub">单击卡片或「打开」进入项目工作台；点击左侧图标砖可更换配色与图标，点击右侧编辑修改项目信息。</p>
        </div>
        <div class="c158-head-actions">
          <button type="button" class="btn primary" data-act="project-new">${icon("plus", "ico-14")}新建项目</button>
        </div>
      </div>

      <div class="proj-toolbar c158-toolbar">
        <div class="c158-seg" role="tablist" aria-label="项目分类">
          <button type="button" role="tab" aria-selected="${filter === "all"}" data-act="project-filter" data-kind="all">全部<span class="c158-seg-n">${countAll}</span></button>
          <button type="button" role="tab" aria-selected="${filter === "code"}" data-act="project-filter" data-kind="code">编码<span class="c158-seg-n">${countCode}</span></button>
          <button type="button" role="tab" aria-selected="${filter === "work"}" data-act="project-filter" data-kind="work">办公<span class="c158-seg-n">${countWork}</span></button>
        </div>

        <label class="c158-search">
          ${icon("search", "ico-14")}
          <input id="proj-search" data-act="proj-search" aria-label="搜索项目" placeholder="搜索项目、负责人或标签" value="${esc(store.projQuery || "")}">
          ${q ? `<button type="button" class="c158-search-clear" data-c158-act="clear-query" aria-label="清除搜索" title="清除搜索">${icon("x", "ico-12")}</button>` : ""}
        </label>

        <div class="c158-summary">
          ${runningTotal > 0 && state.viewState === "default" ? `<span class="c158-run-pill"><i class="c158-pulse"></i>${runningTotal} 个运行中</span>` : ""}
          <span>${esc(summaryText)}</span>
        </div>
      </div>

      ${mainArea}

      <div class="page-foot c158-foot">
        <span>项目数据来自本机工作台索引，不自动扫描目录正文 · 共 ${D.projects.length} 个项目</span>
        <div class="c158-demo-bar" role="group" aria-label="设计评审状态预览">
          <span>状态预览：</span>
          <button type="button" class="c158-demo-chip ${state.viewState === "default" && state.fixture === "base" ? "on" : ""}" data-c158-act="scene" data-fixture="base" data-state="default">默认 4 项</button>
          <button type="button" class="c158-demo-chip ${state.viewState === "default" && state.fixture === "cr158-mixed" ? "on" : ""}" data-c158-act="scene" data-fixture="cr158-mixed" data-state="default">18 项混排对照</button>
          <button type="button" class="c158-demo-chip ${state.viewState === "loading" ? "on" : ""}" data-c158-act="scene" data-state="loading">骨架加载</button>
          <button type="button" class="c158-demo-chip ${state.viewState === "empty" ? "on" : ""}" data-c158-act="scene" data-state="empty">空项目</button>
          <button type="button" class="c158-demo-chip ${state.viewState === "error" ? "on" : ""}" data-c158-act="scene" data-state="error">读取失败</button>
        </div>
      </div>
    </div>`;
  }

  /* 交互委托：仅处理 CR-158 新增的清除搜索/重置筛选/评审场景切换与键盘回车打开项目 */
  document.addEventListener("click", e => {
    const btn = e.target.closest("[data-c158-act]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.dataset.c158Act;
    if (act === "clear-query") {
      store.projQuery = "";
      render();
      document.getElementById("proj-search")?.focus();
    } else if (act === "clear-filter") {
      store.projQuery = "";
      store.projectFilter = "all";
      render();
    } else if (act === "retry") {
      state.viewState = "default";
      render();
    } else if (act === "scene") {
      if (btn.dataset.fixture) applyFixture(btn.dataset.fixture);
      if (btn.dataset.state) state.viewState = btn.dataset.state;
      render();
    }
  });

  /* 修复搜索输入重绘后光标保持，以及卡片键盘 Enter / Space 打开项目 */
  document.addEventListener("input", e => {
    if (e.target && e.target.id === "proj-search") {
      const pos = e.target.selectionStart;
      setTimeout(() => {
        const input = document.getElementById("proj-search");
        if (input && document.activeElement !== input) {
          input.focus({ preventScroll: true });
          if (typeof pos === "number") input.setSelectionRange(pos, pos);
        }
      }, 0);
    }
  });

  document.addEventListener("keydown", e => {
    if ((e.key === "Enter" || e.key === " ") && e.target && e.target.matches && e.target.matches("article.proj-card")) {
      e.preventDefault();
      e.target.click();
    }
  });

  /* 接管 Screens.home("projects") */
  const prevHome = Screens.home;
  Screens.home = page => page === "projects" ? projectsPage() : (prevHome ? prevHome(page) : "");

  const repaint = () => {
    if (store.active === "home" && store.homePage === "projects") render();
  };
  repaint();
  if (document.readyState === "complete") setTimeout(repaint, 0);
  else window.addEventListener("load", () => setTimeout(repaint, 0), { once: true });

  return { version: "UI-CR158-v1", state, applyFixture, formatShortId };
})();
