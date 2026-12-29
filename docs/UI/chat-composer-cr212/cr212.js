/* UI-CR212-v1 可操作设计演示脚本（仅设计演示，不接入真实业务）
   交互：视图切换、主题、变更/统计状态、输入框浮层 + / @ / /、新建会话不弹成功提醒、
        失败仍弹错误提示、变更清单浮层、几何与基线读数。 */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(String(id).replace(/^#/, ""));
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const state = {
    view: "workspace",
    theme: "light",
    changes: "changed",
    stats: "full",
    popover: null,
    trigger: null,
    failNextNewSession: false,
    activeSession: "s1",
    activeProject: "service",
    draftProject: null,
    changesOpen: false,
  };
  const toastCalls = [];
  let toastTimer = 0;

  const toast = (msg, kind) => {
    toastCalls.push({ msg, kind: kind || "info", at: Date.now() });
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
    updateReadouts();
  };

  const projectMeta = {
    default: { name: "默认项目", tag: "✦ 默认项目", draft: "ws-draft-default", list: "ws-sess-default" },
    service: { name: "预约服务", tag: "▣ 预约服务", draft: "ws-draft-service", list: "ws-sess-service" },
    brand: { name: "品牌发布方案", tag: "◈ 品牌发布方案", draft: "ws-draft-brand", list: "ws-sess-brand" },
    office: { name: "办公项目", tag: "▤ 办公项目", draft: "ws-draft-office", list: "ws-sess-office" },
  };
  const sessionTitles = {
    s1: "预订幂等与超时回滚排查", s2: "支付回调重试排查", s3: "库存快照一致性核对",
    s4: "预约槽位并发压测", s5: "退款链路超时联调", s6: "门店排班接口重构", s7: "短信模板灰度发布",
    t1: "整理临时任务清单", t2: "把会议速记整理成待办", b1: "发布会视觉基调", o1: "季度复盘纪要",
  };

  /* ---------- 阅读列：与会话框共用左右留白（宽档 780 居中，中窄档由容器查询给定） ---------- */
  function applyReadingColumn() {
    const panel = $("chat-panel");
    if (!panel || panel.hidden) return;
    const w = Math.round(panel.getBoundingClientRect().width);
    if (w >= 900) {
      const side = Math.max(44, Math.round((w - 780) / 2));
      panel.style.setProperty("--chat-col-l", `${side}px`);
      panel.style.setProperty("--chat-col-r", `${side}px`);
    } else {
      panel.style.removeProperty("--chat-col-l");
      panel.style.removeProperty("--chat-col-r");
    }
  }

  /* ---------- 视图 ---------- */
  const hostMap = { workspace: "host-workspace", workbench: "host-workbench", sidebar: "host-sidebar" };
  const shellMap = { workspace: "shell-workspace", workbench: "shell-workbench", sidebar: "shell-sidebar" };

  function setView(view) {
    if (!shellMap[view]) view = "workspace";
    state.view = view;
    Object.keys(shellMap).forEach((k) => { $(shellMap[k]).hidden = k !== view; });
    const panel = $("chat-panel");
    $(hostMap[view]).appendChild(panel);
    panel.hidden = false;
    $("view-select").value = view;
    requestAnimationFrame(() => { applyReadingColumn(); placeChangesPop(); updateReadouts(); });
  }

  /* ---------- 统计 ---------- */
  const statsData = {
    full: [
      "会话 12 轮 36 步 · 24 tok/s",
      "Token 22K tok · 缓存 60%",
      "上下文 30%",
    ],
  };
  function renderStats() {
    const line = $("stats-line");
    if (state.stats === "empty") { line.innerHTML = ""; return; }
    line.innerHTML = statsData.full
      .map((t) => `<button class="chat-stat-btn" type="button"><span class="chat-stat-dot" aria-hidden="true"></span>${t}</button>`)
      .join("");
  }

  /* ---------- 变更摘要 ---------- */
  function renderChanges() {
    const toggle = $("changes-toggle");
    const hidden = state.changes !== "changed";
    toggle.hidden = hidden;
    if (hidden) {
      toggle.setAttribute("aria-expanded", "false");
      state.changesOpen = false;
      $("changes-pop").hidden = true;
    }
    applyReadingColumn();
    updateReadouts();
  }

  function placeChangesPop() {
    if (state.changesOpen) {
      const pop = $("changes-pop");
      const r = $("changes-toggle").getBoundingClientRect();
      pop.style.left = `${Math.max(12, Math.min(innerWidth - pop.offsetWidth - 12, r.right - pop.offsetWidth))}px`;
      pop.style.top = `${Math.max(12, r.top - pop.offsetHeight - 8)}px`;
    }
    updateReadouts();
  }
  function closeChanges() {
    if (!state.changesOpen) return;
    state.changesOpen = false;
    $("changes-toggle").setAttribute("aria-expanded", "false");
    $("changes-pop").hidden = true;
    updateReadouts();
  }
  function toggleChanges() {
    if (state.changesOpen) { closeChanges(); return; }
    if (state.changes !== "changed") return;
    state.changesOpen = true;
    $("changes-toggle").setAttribute("aria-expanded", "true");
    $("changes-pop").hidden = false;
    placeChangesPop();
    qs(".changes-row", $("changes-pop"))?.focus?.({ preventScroll: true });
  }

  /* ---------- 输入框浮层：+ / @ / / ---------- */
  const popEls = { plus: "pop-plus", at: "pop-at", slash: "pop-slash" };
  const popBtns = { plus: "btn-plus", at: "btn-at", slash: "btn-slash" };
  function closePopover(restoreFocus) {
    if (!state.popover) return;
    const trigger = state.trigger;
    state.popover = null;
    state.trigger = null;
    Object.values(popEls).forEach((id) => { $(id).hidden = true; });
    Object.values(popBtns).forEach((id) => $(id).setAttribute("aria-expanded", "false"));
    if (restoreFocus && trigger && trigger.isConnected) {
      try { trigger.focus({ preventScroll: true }); } catch { /* noop */ }
    }
    updateReadouts();
  }
  function openPopover(name, trigger) {
    if (!popEls[name]) return;
    if (state.popover === name) { closePopover(true); return; }
    Object.values(popEls).forEach((id) => { $(id).hidden = id !== popEls[name]; });
    Object.entries(popBtns).forEach(([k, id]) => $(id).setAttribute("aria-expanded", String(k === name)));
    state.popover = name;
    state.trigger = trigger || $(popBtns[name]) || null;
    updateReadouts();
  }

  /* ---------- 新建会话：成功不弹任何提醒；失败仍弹错误提示 ---------- */
  function showDraft(projectId, opts) {
    const meta = projectMeta[projectId];
    if (!meta) return;
    if (opts && opts.workbench) {
      // AI 工作台历史列表：仅使用工作台自己的临时行
      qsa('[id^="ws-draft-"]').forEach((el) => { el.hidden = true; el.classList.remove("is-active"); });
      const d = $("ws-draft-workbench");
      d.hidden = false; d.classList.add("is-active");
      qsa("#ws-sess-workbench .ws-sess:not(.ws-sess--draft)").forEach((el) => el.classList.remove("is-active"));
    } else {
      qsa('[id^="ws-draft-"]').forEach((el) => { el.hidden = true; el.classList.remove("is-active"); });
      const d = $(meta.draft);
      if (d) { d.hidden = false; d.classList.add("is-active"); }
      const list = $(meta.list);
      if (list) list.hidden = false;
      qsa(".ws-sess:not(.ws-sess--draft)").forEach((el) => el.classList.remove("is-active"));
      const proj = qs(`.ws-proj[data-project="${projectId}"]`);
      if (proj) {
        const chev = qs(".ws-chev", proj);
        if (chev) chev.textContent = "⌄";
      }
      if (state.view === "workbench") {
        const wbDraft = $("ws-draft-workbench");
        wbDraft.hidden = false; wbDraft.classList.add("is-active");
      }
    }
    state.activeProject = projectId;
    state.draftProject = projectId;
    $("chat-new").setAttribute("data-new-session", projectId);
    // 会话区切到欢迎态
    $("chat-stream").hidden = true;
    $("chat-welcome").hidden = false;
    $("chat-body").classList.add("is-welcome");
    $("chat-title").textContent = "新会话";
    $("ws-projtag").textContent = meta.tag;
    $("ws-project-inline").textContent = meta.tag;
    $("ws-project-inline").hidden = projectId === "service";
    $("welcome-context").textContent = `正在「${meta.name}」中开始一个新会话`;
    $("welcome-badge").hidden = true;
    const hour = new Date().getHours();
    $("welcome-title").textContent = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";
    $("chat-body").scrollTop = 0;
    requestAnimationFrame(() => { applyReadingColumn(); updateReadouts(); });
  }

  function newSession(projectId, trigger) {
    if (state.failNextNewSession) {
      state.failNextNewSession = false;
      toast("创建会话失败：无法写入草稿存储（设计演示错误）", "err");
      return;
    }
    const isWorkbench = trigger && trigger.closest && trigger.closest("#shell-workbench");
    showDraft(projectId, isWorkbench ? { workbench: true } : null);
  }

  function openSession(id, row) {
    qsa('[id^="ws-draft-"]').forEach((el) => { el.hidden = true; el.classList.remove("is-active"); });
    qsa(".ws-sess").forEach((el) => el.classList.remove("is-active"));
    if (row) row.classList.add("is-active");
    state.activeSession = id;
    state.draftProject = null;
    const title = sessionTitles[id] || "会话";
    const proj = id.startsWith("t") ? "default" : id.startsWith("b") ? "brand" : id.startsWith("o") ? "office" : "service";
    const meta = projectMeta[proj];
    state.activeProject = proj;
    $("chat-new").setAttribute("data-new-session", proj);
    $("chat-welcome").hidden = true;
    $("chat-stream").hidden = false;
    $("chat-body").classList.remove("is-welcome");
    $("chat-title").textContent = title;
    $("ws-projtag").textContent = meta.tag;
    $("ws-project-inline").textContent = meta.tag;
    $("ws-project-inline").hidden = proj === "service";
    $("chat-body").scrollTop = 0;
    requestAnimationFrame(() => { applyReadingColumn(); updateReadouts(); });
  }

  /* ---------- 几何与基线读数 ---------- */
  const round = (n, d = 1) => { const p = 10 ** d; return Math.round(n * p) / p; };
  const rectOf = (el) => el.getBoundingClientRect();

  function baselineOf(el) {
    if (!el) return null;
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
    el.appendChild(probe);
    const top = probe.getBoundingClientRect().top;
    probe.remove();
    return top;
  }
  function baselineProbe() {
    const summary = $("changes-summary");
    if (!summary || $("changes-toggle").hidden) return null;
    const label = qs(".chat-ws-changes-label", summary);
    const add = qs(".chat-ws-stat-add", summary);
    const del = qs(".chat-ws-stat-del", summary);
    if (!label || !add || !del) return null;
    const a = baselineOf(label);
    const b = baselineOf(add);
    const c = baselineOf(del);
    return {
      label: round(a, 2), add: round(b, 2), del: round(c, 2),
      addMinusLabel: round(b - a, 2), delMinusLabel: round(c - a, 2),
      maxDelta: round(Math.max(Math.abs(b - a), Math.abs(c - a), Math.abs(b - c)), 2),
    };
  }

  function statsRows() {
    const line = $("stats-line");
    const slot = $("stats-slot");
    const kids = qsa(".chat-stat-btn", line);
    if (!kids.length) return { rows: 0, count: 0, contentHeight: 0, minTop: null, maxBottom: null, fits: true };
    const sr = rectOf(slot);
    const tops = new Map();
    let minTop = Infinity, maxBottom = -Infinity;
    for (const k of kids) {
      const r = rectOf(k);
      const key = Math.round(r.top);
      tops.set(key, (tops.get(key) || 0) + 1);
      minTop = Math.min(minTop, r.top);
      maxBottom = Math.max(maxBottom, r.bottom);
    }
    return {
      rows: tops.size,
      count: kids.length,
      contentHeight: round(maxBottom - minTop, 1),
      minTop: round(minTop - sr.top, 1),
      maxBottom: round(sr.bottom - maxBottom, 1),
      fits: minTop >= sr.top - 0.5 && maxBottom <= sr.bottom + 0.5,
    };
  }

  function measure() {
    const panel = $("chat-panel");
    const card = $("composer-card");
    const wrap = $("composer-wrap");
    const slot = $("stats-slot");
    const line = $("stats-line");
    const pr = rectOf(panel), cr = rectOf(card), sr = rectOf(slot);
    const pop = qs(".chat-refpop:not([hidden])");
    let popMeasured = null;
    if (pop) {
      const r = rectOf(pop);
      popMeasured = {
        name: pop.id,
        left: round(r.left, 2), right: round(r.right, 2), width: round(r.width, 2), top: round(r.top, 2), bottom: round(r.bottom, 2),
        cardLeft: round(cr.left, 2), cardRight: round(cr.right, 2), cardWidth: round(cr.width, 2),
        deltaLeft: round(r.left - cr.left, 2), deltaRight: round(cr.right - r.right, 2), deltaWidth: round(r.width - cr.width, 2),
        gapAboveInput: round(rectOf($("composer-input")).top - r.bottom, 2),
      };
    }
    const stats = statsRows();
    return {
      view: state.view,
      theme: state.theme,
      band: pr.width >= 620 ? "wide" : "narrow",
      panelWidth: round(pr.width, 1),
      cardWidth: round(cr.width, 1),
      cardTop: round(cr.top, 2),
      cardBottomToPanelBottom: round(pr.bottom - cr.bottom, 1),
      wrapPaddingBottom: round(parseFloat(getComputedStyle(wrap).paddingBottom), 1),
      slotHeight: round(sr.height, 1),
      statsSlotScrollHeight: round(line.scrollHeight, 1),
      stats,
      baseline: baselineProbe(),
      popover: popMeasured,
      changesOpen: state.changesOpen,
      changesHidden: $("changes-toggle").hidden,
      toastCalls: toastCalls.length,
      toastHidden: $("toast").hidden,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 0.5,
      bodyOverflowX: $("chat-body").scrollWidth > $("chat-body").clientWidth + 1,
    };
  }

  function updateReadouts() {
    const m = measure();
    $("rd-panel").textContent = `${m.panelWidth}px · ${m.band === "wide" ? "宽档" : "窄档"}`;
    $("rd-card").textContent = `${m.cardWidth}px`;
    $("rd-gap").textContent = `${m.cardBottomToPanelBottom}px`;
    $("rd-slot").textContent = `${m.slotHeight}px`;
    $("rd-stats").textContent = m.stats.count ? `${m.stats.rows} 行 · ${m.stats.contentHeight}px${m.stats.fits ? "" : " · 溢出"}` : "空白预留";
    $("rd-pop").textContent = m.popover
      ? `左 ${m.popover.deltaLeft} / 右 ${m.popover.deltaRight} / 宽 ${m.popover.deltaWidth}`
      : "未打开";
    $("rd-base").textContent = m.baseline ? `${m.baseline.maxDelta}px` : "—";
    $("rd-toast").textContent = String(m.toastCalls);
  }

  /* ---------- 事件绑定 ---------- */
  $("#theme").addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = state.theme;
    $("#theme").textContent = state.theme === "dark" ? "切换浅色" : "切换深色";
    requestAnimationFrame(updateReadouts);
  });
  $("#view-select").addEventListener("change", (e) => setView(e.target.value));
  $("#state-select").addEventListener("change", (e) => { state.changes = e.target.value; renderChanges(); });
  $("#stats-select").addEventListener("change", (e) => { state.stats = e.target.value; renderStats(); requestAnimationFrame(updateReadouts); });
  $("#popover-select").addEventListener("change", (e) => {
    const v = e.target.value;
    if (v === "none") closePopover(false);
    else openPopover(v, $(popBtns[v]));
    e.target.value = state.popover || "none";
  });
  // 浮层下拉框选择后保持显示当前值
  const syncPopoverSelect = () => { $("#popover-select").value = state.popover || "none"; };

  $("#btn-plus").addEventListener("click", (e) => { openPopover("plus", e.currentTarget); syncPopoverSelect(); });
  $("#btn-at").addEventListener("click", (e) => { openPopover("at", e.currentTarget); syncPopoverSelect(); });
  $("#btn-slash").addEventListener("click", (e) => { openPopover("slash", e.currentTarget); syncPopoverSelect(); });

  const ta = $("chat-ta");
  ta.addEventListener("input", () => {
    const v = ta.value;
    const last = v.slice(-1);
    if (last === "@") { openPopover("at", ta); syncPopoverSelect(); }
    else if (last === "/" && (v.length === 1 || /\s$/.test(v.slice(0, -1)))) { openPopover("slash", ta); syncPopoverSelect(); }
    updateReadouts();
  });

  $("#changes-toggle").addEventListener("click", (e) => { e.stopPropagation(); toggleChanges(); });

  qsa("[data-new-session]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      newSession(btn.getAttribute("data-new-session") || "service", btn);
    });
  });
  qsa(".ws-sess-list .ws-sess[data-session], .ws-sess--draft").forEach((row) => {
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      if (row.classList.contains("ws-sess--draft")) return;
      openSession(row.getAttribute("data-session"), row);
    });
  });
  qsa(".ws-proj-main").forEach((btn) => {
    btn.addEventListener("click", () => {
      const proj = btn.closest(".ws-proj");
      const id = proj.getAttribute("data-project");
      const meta = projectMeta[id];
      const list = $(meta.list);
      if (!list) return;
      const willOpen = list.hidden;
      list.hidden = !willOpen;
      const chev = qs(".ws-chev", proj);
      if (chev) chev.textContent = willOpen ? "⌄" : "›";
    });
  });

  document.addEventListener("pointerdown", (e) => {
    if (state.popover) {
      const pop = $(popEls[state.popover]);
      const triggers = [$("btn-plus"), $("btn-at"), $("btn-slash"), ta];
      if (!pop.contains(e.target) && !triggers.some((t) => t && t.contains(e.target))) {
        closePopover(false);
        syncPopoverSelect();
        updateReadouts();
      }
    }
    if (state.changesOpen && !$("changes-pop").contains(e.target) && !$("changes-toggle").contains(e.target)) {
      closeChanges();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.popover) {
      e.preventDefault();
      closePopover(true);
      syncPopoverSelect();
      updateReadouts();
      return;
    }
    if (state.changesOpen) {
      e.preventDefault();
      closeChanges();
      $("changes-toggle").focus({ preventScroll: true });
    }
  });

  window.addEventListener("resize", () => {
    applyReadingColumn();
    placeChangesPop();
    updateReadouts();
  });
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => { applyReadingColumn(); placeChangesPop(); updateReadouts(); }).observe($("chat-panel"));
  }

  /* ---------- 对外接口（供设计验证脚本读取与驱动） ---------- */
  window.__cr212 = {
    toastCalls,
    measure,
    baselineProbe,
    setView,
    setTheme: (t) => {
      state.theme = t === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = state.theme;
      $("#theme").textContent = state.theme === "dark" ? "切换浅色" : "切换深色";
      requestAnimationFrame(updateReadouts);
    },
    setChanges: (v) => { state.changes = v === "clean" ? "clean" : "changed"; $("#state-select").value = state.changes; renderChanges(); },
    setStats: (v) => { state.stats = v === "empty" ? "empty" : "full"; $("#stats-select").value = state.stats; renderStats(); requestAnimationFrame(updateReadouts); },
    setPopover: (v) => {
      if (v === "plus" || v === "at" || v === "slash") openPopover(v, $(popBtns[v]));
      else closePopover(false);
      syncPopoverSelect();
    },
    newSession: (projectId, opts) => showDraft(projectId || "service", opts || null),
    failNextNewSession: () => { state.failNextNewSession = true; },
    resetToast: () => {
      toastCalls.length = 0;
      clearTimeout(toastTimer);
      $("toast").hidden = true;
      updateReadouts();
    },
    demoToast: (msg, kind) => toast(msg || "示例提示", kind || "info"),
    state: () => ({ ...state }),
    updateReadouts,
  };

  /* ---------- 初始化 ---------- */
  const query = new URLSearchParams(location.search);
  const qTheme = query.get("theme");
  if (qTheme === "dark") { state.theme = "dark"; document.documentElement.dataset.theme = "dark"; $("#theme").textContent = "切换浅色"; }
  else { state.theme = "light"; document.documentElement.dataset.theme = "light"; }
  if (query.get("state") === "clean") state.changes = "clean";
  if (query.get("stats") === "empty") state.stats = "empty";
  if (query.get("view") === "workbench" || query.get("view") === "sidebar") state.view = query.get("view");
  const qPop = query.get("popover");

  $("#state-select").value = state.changes;
  $("#stats-select").value = state.stats;
  renderStats();
  $("#changes-toggle").hidden = state.changes !== "changed";
  setView(state.view);
  if (qPop === "plus" || qPop === "at" || qPop === "slash") {
    openPopover(qPop, $(popBtns[qPop]));
  }
  syncPopoverSelect();
  updateReadouts();
})();