/* UI-CR128-v1：顶部窗口标签栏溢出折叠测量与「折叠标签页」悬浮列表。
   设计演示资源，不接真实业务。
   规则：
   1. 首页固定为第一个小房子图标（32×32），常驻可见、不可关闭；
   2. 后续对象标签依次横向展开；
   3. 全部放得下时隐藏折叠按钮；放不下时保留首页 + 当前激活对象标签 + 按序尽可能多的标签，
      末尾显示双箭头向下（chevronsDown，向下的「》」）折叠按钮；
   4. 点击折叠按钮，悬浮下拉仅展示被折叠隐藏起来的标签页，点击即切换并提升至顶栏可见区。 */
window.CR128TopTabs = (function () {
  "use strict";
  const { D, store, esc, icon } = UI;

  const TAB_GAP = 0; // UI-CR128-v4：相连式标签彼此贴合，分隔由 1px 竖线承担
  const MORE_BTN_SPACE = 32; // 28px 按钮 + 4px 间距
  const RAIL_PAD = 2; // UI-CR128-v4：标签槽左右内边距
  let hiddenWindowIds = [];
  let pop = null;

  /* 定义「收起边界」：标签区可用宽度上限。
     标签从左侧依次排列，排到该边界后继续增加即触发折叠；折叠按钮固定贴在该边界右端。
     未触发折叠时按钮不出现、也不占位。 */
  function computeBoundary(topbar, bar) {
    const topRect = topbar.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    if (!topRect.width) return 0;
    const actions = topbar.querySelector(".top-actions") || topbar.querySelector(".window-controls");
    const rightLimit = actions ? actions.getBoundingClientRect().left : topRect.right - 16;
    const minDrag = window.innerWidth <= 720 ? 14 : 64;
    return Math.max(66, Math.floor(rightLimit - barRect.left - minDrag));
  }

  function layout() {
    const topbar = document.querySelector(".topbar");
    const bar = topbar && topbar.querySelector(".top-window-tabs");
    if (!topbar || !bar) {
      hiddenWindowIds = [];
      return;
    }
    const more = bar.querySelector(".top-tabs-more");
    const tabs = [...bar.querySelectorAll(":scope > .wtab")];
    if (!tabs.length || !more) return;

    // 先解除固定宽度、全部展开测量自然宽度与边界
    bar.style.maxWidth = "none";
    bar.style.width = "";
    bar.style.flex = "";
    tabs.forEach(t => { t.hidden = false; if (t.style.maxWidth) t.style.maxWidth = ""; });
    more.hidden = true;

    const boundary = computeBoundary(topbar, bar);
    bar.dataset.boundary = String(boundary);

    const widths = tabs.map(t => Math.ceil(t.getBoundingClientRect().width));
    const total = widths.reduce((sum, w, idx) => sum + w + (idx > 0 ? TAB_GAP : 0), 0);

    // 全部放得下：不固定宽度（收缩到内容宽），折叠按钮不出现、不占位
    if (total <= boundary || tabs.length <= 1) {
      hiddenWindowIds = [];
      more.hidden = true;
      more.removeAttribute("data-hidden-count");
      if (pop) closePop();
      return;
    }

    // 触发折叠：把标签区宽度固定到「收起边界」，折叠按钮靠右贴边界
    bar.style.flex = "0 0 auto";
    bar.style.width = boundary + "px";

    const usable = Math.max(widths[0] || 30, boundary - MORE_BTN_SPACE - RAIL_PAD * 2);
    const keep = new Set([0]); // 索引 0 为首页小房子，始终保留
    let used = widths[0] || 32;

    const activeIdx = tabs.findIndex(t => t.classList.contains("active"));
    if (activeIdx > 0 && used + TAB_GAP + widths[activeIdx] <= usable) {
      keep.add(activeIdx);
      used += TAB_GAP + widths[activeIdx];
    }

    for (let i = 1; i < tabs.length; i++) {
      if (keep.has(i)) continue;
      if (used + TAB_GAP + widths[i] > usable) continue;
      keep.add(i);
      used += TAB_GAP + widths[i];
    }

    // 若除首页外连当前激活项都因极端窄屏超宽，至少在非首页激活时尝试单独保留激活项并截断
    if (activeIdx > 0 && !keep.has(activeIdx) && usable > widths[0] + TAB_GAP + 64) {
      keep.add(activeIdx);
      tabs[activeIdx].style.maxWidth = Math.max(64, usable - widths[0] - TAB_GAP) + "px";
    }

    const nextHidden = [];
    tabs.forEach((t, i) => {
      const visible = keep.has(i);
      t.hidden = !visible;
      if (!visible && t.dataset.windowId) nextHidden.push(t.dataset.windowId);
    });

    hiddenWindowIds = nextHidden;
    if (!hiddenWindowIds.length) {
      more.hidden = true;
      more.removeAttribute("data-hidden-count");
      if (pop) closePop();
      return;
    }

    more.hidden = false;
    more.dataset.hiddenCount = String(hiddenWindowIds.length);
    const tip = `显示折叠的 ${hiddenWindowIds.length} 个标签页`;
    more.setAttribute("aria-label", tip);
    more.setAttribute("title", tip);
    more.setAttribute("aria-expanded", pop ? "true" : "false");

    if (pop) renderPopItems(more);
  }

  function tabVisualIcon(w) {
    if (w.kind === "server" && window.C075 && window.C075.tabIcon) return window.C075.tabIcon(w.refId);
    const iconName = w.kind === "project" ? "folder" : w.kind === "library" ? "book" : "server";
    return icon(iconName, "ico-14");
  }

  function positionPop(div, anchor) {
    if (!div || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = div.offsetWidth || 220;
    const h = div.offsetHeight || 120;
    const left = Math.max(8, Math.min(Math.round(r.right - w), window.innerWidth - w - 8));
    let top = Math.round(r.bottom + 6);
    if (top + h > window.innerHeight - 8) top = Math.max(8, Math.round(r.top - h - 6));
    div.style.left = left + "px";
    div.style.top = top + "px";
  }

  function renderPopItems(moreBtn) {
    if (!pop) return;
    const hiddenWindows = hiddenWindowIds
      .map(id => store.windows.find(w => w.id === id))
      .filter(Boolean);
    if (!hiddenWindows.length) {
      closePop();
      return;
    }
    pop.innerHTML = `<div class="top-tabs-pop-h"><span>折叠的标签页</span><span>${hiddenWindows.length}</span></div>` +
      hiddenWindows.map(w => {
        const label = w.title || w.refId;
        const on = store.active === w.id;
        return `<div class="top-tabs-pop-row ${on ? "on" : ""}" role="none" data-window-id="${esc(w.id)}">
          <button type="button" class="top-tabs-pop-pick" role="menuitem" data-cr128-pick="${esc(w.id)}" title="${esc(label)}">
            ${tabVisualIcon(w)}
            <span class="ellipsis">${esc(label)}</span>
          </button>
          <button type="button" class="top-tabs-pop-close" data-cr128-close="${esc(w.id)}" aria-label="关闭 ${esc(label)}" title="关闭 ${esc(label)}">${icon("close", "ico-12")}</button>
        </div>`;
      }).join("");
    const anchor = moreBtn || document.querySelector(".topbar .top-tabs-more");
    if (anchor) positionPop(pop, anchor);
  }

  function closePop() {
    if (pop) pop.remove();
    pop = null;
    document.querySelectorAll('.topbar .top-tabs-more[aria-expanded="true"]').forEach(b => b.setAttribute("aria-expanded", "false"));
  }

  function openPop(moreBtn) {
    if (!hiddenWindowIds.length) return;
    closePop();
    const div = document.createElement("div");
    div.className = "top-tabs-pop";
    div.id = "top-tabs-pop";
    div.setAttribute("role", "menu");
    div.setAttribute("aria-label", "折叠的标签页");
    document.body.appendChild(div);
    pop = div;
    moreBtn.setAttribute("aria-expanded", "true");
    renderPopItems(moreBtn);
  }

  document.addEventListener("click", e => {
    const more = e.target.closest(".top-tabs-more");
    if (more) {
      e.preventDefault();
      e.stopPropagation();
      if (pop) closePop();
      else openPop(more);
      return;
    }
    const pick = e.target.closest("[data-cr128-pick]");
    if (pick) {
      e.preventDefault();
      e.stopPropagation();
      const id = pick.dataset.cr128Pick;
      closePop();
      UI.switchWindow(id);
      return;
    }
    const closeBtn = e.target.closest("[data-cr128-close]");
    if (closeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const id = closeBtn.dataset.cr128Close;
      UI.closeWindow(id);
      // 若触发了确认弹窗则先收起下拉以免遮挡模态框；若直接关闭则同步重算
      if (document.getElementById("dialog")?.open) closePop();
      else afterRender();
      return;
    }
    if (pop && !e.target.closest(".top-tabs-pop")) {
      closePop();
    }
  }, true);

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && pop) {
      closePop();
      e.stopPropagation();
    }
  }, true);

  window.addEventListener("resize", () => {
    closePop();
    layout();
  });

  function afterRender() {
    layout();
    requestAnimationFrame(layout);
  }

  // 挂接原型渲染链
  const origRender = UI.render;
  if (typeof origRender === "function") {
    UI.render = function () {
      const res = origRender.apply(this, arguments);
      afterRender();
      return res;
    };
  }
  const pane = window.PaneResize;
  if (pane && typeof pane.afterRender === "function") {
    const origPane = pane.afterRender;
    pane.afterRender = function () {
      origPane.apply(this, arguments);
      afterRender();
    };
  }

  // URL 场景夹具支持：?demo=top-tabs（展开 3 个标签） / ?demo=top-tabs-overflow（展开多标签触发折叠） / ?demo=top-tabs-scroll（大量折叠标签触发下拉滚动）
  function bootstrapDemoScene() {
    const params = new URLSearchParams(location.search);
    const theme = params.get("theme");
    if (theme === "dark" || theme === "light") {
      store.theme = theme;
      document.documentElement.setAttribute("data-theme", theme);
    }
    const demo = params.get("demo");
    if (demo === "top-tabs") {
      (D.projects || []).slice(0, 2).forEach(p => UI.openWindow("project", p.id, p.name));
      if (D.knowledge?.libraries?.[0]) UI.openWindow("library", D.knowledge.libraries[0].id, D.knowledge.libraries[0].name);
      UI.switchWindow("home");
    } else if (demo === "top-tabs-overflow" || demo === "top-tabs-scroll") {
      (D.projects || []).forEach(p => UI.openWindow("project", p.id, p.name));
      (D.knowledge?.libraries || []).forEach(l => UI.openWindow("library", l.id, l.name));
      (D.servers || []).forEach(s => UI.openWindow("server", s.id, s.name));
      if (demo === "top-tabs-scroll") {
        // 合成额外演示窗口以验证折叠下拉 >320px 时的 UI-SCROLL-001 滚动条按需显示
        for (let i = 1; i <= 14; i++) {
          const id = `project:DEMO-EXTRA-${i}`;
          if (!store.windows.some(w => w.id === id)) {
            store.windows.push({
              id,
              kind: "project",
              refId: D.projects[0]?.id || "PRJ-1042",
              title: `研发专题工作区 · 模块 ${String(i).padStart(2, "0")}`,
              viewStates: structuredClone(store.windows.find(w => w.kind === "project")?.viewStates || {}),
              reopened: false
            });
          }
        }
      }
      if (D.projects?.[0]) UI.switchWindow("project:" + D.projects[0].id);
      if (params.get("openPop") === "1") {
        setTimeout(() => {
          const btn = document.querySelector(".topbar .top-tabs-more");
          if (btn && !btn.hidden) openPop(btn);
        }, 80);
      }
    }
    afterRender();
  }

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", bootstrapDemoScene);
  } else {
    setTimeout(bootstrapDemoScene, 0);
  }

  return Object.freeze({
    version: "UI-CR128-v1",
    layout,
    openPop,
    closePop,
    getHiddenWindowIds: () => hiddenWindowIds.slice()
  });
})();
