/* UI-CR126-v1：导航组合演示；不读取真实文件、任务、CLI或网络。 */
(() => {
  "use strict";
  const {store, esc, icon, D} = UI;
  const states = new Map();
  const scenario = new URLSearchParams(location.search).get("task-state") || "normal";
  const stateFor = id => {
    if (!states.has(id)) states.set(id, {section:new URLSearchParams(location.search).get("task-section") === "orchestration" ? "orchestration" : "dispatch", syncOpen:false, scroll:{}, host:null, demo:null});
    return states.get(id);
  };

  function syncRecords(s) {
    return `<details class="task-sync-records" ${s.syncOpen ? "open" : ""}><summary>同步记录</summary>
      <div class="sync-record-body">
        <div class="sync-record-title"><b>B-2402 · 文档 → 代码</b><span class="tag amber">1 个冲突 · 合成样例</span></div>
        <div class="sync-target"><b>STORY-018 设计一致调整</b><span class="tag red">冲突</span><span class="caption">第三方修改，保留人工稿</span></div>
        <div class="sync-target"><b>LLD-CR032 同步契约</b><span class="tag green">已应用</span><span class="caption">已对账</span></div>
        <div class="sync-target"><b>TEST-CR032 验证设计</b><span class="tag amber">待应用</span><span class="caption">base 未变</span></div>
        <div class="sync-diff"><div><b>当前内容（人工稿）</b><pre>## 范围\n文档与代码共用基线。\n<span class="removed">冲突时自动合并，不提示。</span>\n保留历史验收。</pre></div>
          <div><b>提案内容</b><pre>## 范围\n文档与代码共用基线。\n<span class="added">冲突时保留人工稿，等待核对。</span>\n保留历史验收。</pre></div></div>
        <p class="sync-record-notice">冲突目标未被覆盖；核对完成前不能发布基线。此处沿用既有同步合成样例，不写入真实文件。</p>
        <div class="row"><button class="btn sm" data-act="toast" data-msg="仿真：重新核对后冲突仍在，人工稿保留">重新对账</button><button class="btn sm" disabled>完成并发布基线</button></div>
      </div></details>`;
  }

  function emptyState() {
    const messages = {
      empty:["该项目还没有运行", "在需求页派发后，运行会出现在这里。"],
      loading:["正在读取派发记录…", "请稍候。"],
      error:["无法读取派发记录", "读取失败，已保留当前项目与编排草稿。"],
      readonly:["当前派发记录只读", "缺少执行授权；仍可查看已有记录，不扩大执行权限。"]
    };
    const [title, text] = messages[scenario] || messages.empty;
    return `<div class="task-empty"><b>${title}</b><p>${text}</p>${scenario === "error" ? '<button class="btn" data-act="task-navigation-retry">重试</button>' : scenario === "empty" ? '<button class="btn" data-act="project-tab" data-tab="requirements">查看需求</button>' : ""}</div>`;
  }

  const originalWorkspace = Screens.taskWorkspace;
  Screens.taskWorkspace = (p, content) => {
    if (content.includes('data-ui-version="UI-CR126-v1"')) return content;
    const s = stateFor(p.id);
    // 原资源是树／详情一层；用统一两菜单包裹其完整内容，保留数据与行操作。
    if (content.includes('class="task-workspace"')) return originalWorkspace(p, content);
    const dispatch = ["empty","loading","error","readonly"].includes(scenario) && !s.retried ? emptyState() : content;
    return `<div class="task-navigation" data-project="${esc(p.id)}" data-section="${s.section}" data-ui-version="UI-CR126-v1">
      <nav class="task-navigation-menu" aria-label="任务菜单"><button class="${s.section === "dispatch" ? "on" : ""}" data-act="task-navigation-section" data-section="dispatch" aria-current="${s.section === "dispatch" ? "page" : "false"}">${icon("workflow","ico-16")}<span>派发</span></button>
      <button class="${s.section === "orchestration" ? "on" : ""}" data-act="task-navigation-section" data-section="orchestration" aria-current="${s.section === "orchestration" ? "page" : "false"}">${icon("git","ico-16")}<span>编排</span></button></nav>
      <section class="task-navigation-page" data-section-page="dispatch" aria-label="派发" ${s.section !== "dispatch" ? "hidden" : ""}>${dispatch}${syncRecords(s)}</section>
      <section class="task-navigation-page" data-section-page="orchestration" aria-label="编排" ${s.section !== "orchestration" ? "hidden" : ""}><div data-orchestration-slot></div></section>
    </div>`;
  };

  function capture() {
    const root = document.querySelector(".task-navigation");
    if (!root) return;
    const s = stateFor(root.dataset.project);
    s.syncOpen = !!root.querySelector(".task-sync-records")?.open;
    for (const selector of [".task-table-wrap", ".task-detail-b", ".sync-record-body", '[data-section-page="dispatch"]']) {
      const node = root.querySelector(selector);
      if (node) s.scroll[selector] = [node.scrollTop,node.scrollLeft];
    }
  }

  function createOrchestration(s) {
    const host = document.createElement("div");
    host.className = "orchestration-demo-host";
    host.dataset.theme = store.theme;
    const root = host.attachShadow({mode:"open"});
    root.innerHTML = `<link rel="stylesheet" href="../task-navigation-cr126/orchestration-demo.css">
      <div class="orch-root"><div class="shell"><header class="topbar"><div class="brand">栖造</div><span class="proj" id="projName"></span><nav class="tabs" id="tabs"></nav><span class="spacer"></span>
      <div class="viewswitch" role="group" aria-label="编排内容"><button data-view="edit">编排</button><button data-view="run">运行</button><button data-view="review">评审</button></div>
      <div class="auth-control" id="authControl" role="group" aria-label="项目编排授权"></div><span class="simflag">仿真样例</span><button class="chip" id="themeBtn"><span></span>浅色</button></header><div class="body" id="body"></div></div></div>`;
    // shadow 内的滚动不冒泡至 document，独立采用相同700ms计时，不重绘编辑器。
    const timers = new Map();
    root.addEventListener("scroll", e => {
      const node = e.target;
      if (!(node instanceof Element) || node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth) return;
      clearTimeout(timers.get(node)); node.classList.add("scrollbar-active");
      timers.set(node,setTimeout(() => {node.classList.remove("scrollbar-active");timers.delete(node);},700));
    }, {capture:true,passive:true});
    s.host = host;
    return root;
  }

  function afterRender() {
    const root = document.querySelector(".task-navigation");
    if (!root) return;
    const s = stateFor(root.dataset.project);
    const slot = root.querySelector("[data-orchestration-slot]");
    if (s.section === "orchestration") {
      if (!s.host) {
        const shadow = createOrchestration(s); slot.append(s.host); s.demo = TaskNavigationOrchestration(shadow);
        const sheet = shadow.querySelector('link[rel="stylesheet"]');
        if (sheet.sheet) requestAnimationFrame(() => s.demo.layout());
        else sheet.addEventListener("load", () => requestAnimationFrame(() => s.demo.layout()), {once:true});
      }
      else if (s.host.parentNode !== slot) slot.append(s.host);
      s.demo.setTheme(store.theme);
      requestAnimationFrame(() => s.demo.layout());
    }
    if (!root.dataset.restored) {
      root.dataset.restored = "true";
      for (const [selector,pos] of Object.entries(s.scroll)) {
        const node = root.querySelector(selector);
        if (node) [node.scrollTop,node.scrollLeft] = pos;
      }
      const details = root.querySelector(".task-detail-h");
      if (details && !details.querySelector(".task-detail-back")) details.insertAdjacentHTML("afterbegin", '<button class="btn sm task-detail-back" data-act="task-navigation-back">返回派发列表</button>');
      root.querySelectorAll('tr[data-act="open-task"]').forEach(row => {
        row.tabIndex = 0;
        row.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.click(); } };
      });
    }
  }

  window.__actions["task-navigation-section"] = el => {
    capture(); const root = el.closest(".task-navigation"), s = stateFor(root.dataset.project);
    s.section = el.dataset.section;
    UI.render(); afterRender();
    document.querySelector(`.task-navigation-menu [data-section="${s.section}"]`)?.focus({preventScroll:true});
  };
  window.__actions["task-navigation-back"] = () => {
    const row = document.querySelector(`.task-navigation [data-act="open-task"][data-id="${CSS.escape(store.taskId)}"]`);
    row?.scrollIntoView({block:"nearest"}); row?.focus({preventScroll:true});
  };
  window.__actions["task-navigation-retry"] = () => {
    stateFor(document.querySelector(".task-navigation").dataset.project).retried = true;
    UI.render();
  };
  document.addEventListener("click", capture, true);
  const observer = new MutationObserver(afterRender);
  observer.observe(document.getElementById("app"), {childList:true,subtree:true});
  window.TaskNavigationDesign = Object.freeze({version:"UI-CR126-v1",stateFor,afterRender});
  if (new URLSearchParams(location.search).has("task-navigation")) {
    const p = D.projects.find(p => p.id === "PRJ-1042");
    UI.openWindow("project",p.id,p.name,{projectTab:"tasks",aiOpen:false});
  } else UI.render();
  afterRender();
})();
