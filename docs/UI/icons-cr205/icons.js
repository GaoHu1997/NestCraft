/* UI-CR205-v1 AI 侧栏与工作区图标重绘 · 设计稿脚本
   仅用于设计评审演示：不接入正式软件，不读取真实项目、会话或设置；姓名、计数均为合成夹具。 */
(function () {
  "use strict";

  const NAV = [
    { items: [
      { id: "usage", label: "用量统计", icon: "m-usage" },
      { id: "schedule", label: "日程", icon: "m-schedule" }
    ] },
    { items: [
      { id: "workspace", label: "工作区", icon: "ic-workspace" },
      { id: "projects", label: "项目管理", icon: "m-projects", count: "6", aria: "项目管理（6 个项目）" },
      { id: "knowledge", label: "知识库", icon: "m-knowledge", count: "4", aria: "知识库（4 个知识库）" },
      { id: "servers", label: "服务器管理", icon: "m-servers", count: "3", aria: "服务器管理（3 台服务器）" },
      { id: "database", label: "数据库管理", icon: "m-database" }
    ] }
  ];

  const SIZES = { normal: 18, narrow: 20 };

  const ic = (id, size) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><use href="#${id}"/></svg>`;

  function menuPreview(opts) {
    const { scene, mode, theme, active, caption } = opts;
    const narrow = mode === "narrow";
    const iconSize = narrow ? SIZES.narrow : SIZES.normal;
    let html = `<div class="nav-demo scope-${theme}" data-scene="${scene}"><div class="mnav" data-mode="${mode}" data-preview="${scene}" data-theme-scope="${theme}" aria-label="主菜单预览：${caption}">`;
    html += `<div class="mnav-head">${narrow ? "" : '<span class="nav-label">工作空间</span>'}<button type="button" class="mnav-toggle" aria-label="${narrow ? "展开主菜单" : "收起主菜单"}" title="${narrow ? "展开主菜单" : "收起主菜单"}">${ic(narrow ? "m-expand" : "m-collapse", 17)}</button></div>`;
    html += `<div class="mnav-list">`;
    for (const group of NAV) {
      html += `<div class="mnav-group">`;
      for (const item of group.items) {
        const aria = item.aria || item.label;
        const isActive = item.id === active;
        html += `<button type="button" class="nav-item${isActive ? " is-active" : ""}" data-item="${item.id}" title="${aria}"${isActive ? ' aria-current="page"' : ""}${narrow ? ` aria-label="${aria}"` : ""}>`
          + `<span class="nav-ico">${ic(item.icon, iconSize)}</span>`
          + `<span class="nav-txt">${item.label}</span>`
          + (item.count ? `<span class="nav-count">${item.count}</span>` : "")
          + `</button>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
    html += `<div class="mnav-spacer"></div>`;
    html += `<button type="button" class="mnav-user" aria-label="账户与设置"><span class="mnav-avatar" aria-hidden="true">林</span><span class="grow"><b>林知夏</b><small>个人工作台</small></span><span class="mnav-gear">${ic("m-settings", 15)}</span></button>`;
    html += `</div><span class="nav-caption">${caption}</span></div>`;
    return html;
  }

  const MENU_SCENES = [
    { scene: "menu-normal-light", mode: "normal", theme: "light", active: "workspace", caption: "普通 224px · 浅色 · 18px · 活动项「工作区」" },
    { scene: "menu-narrow-light", mode: "narrow", theme: "light", active: "schedule", caption: "极窄 64px · 浅色 · 20px · 「工作区」默认态" },
    { scene: "menu-normal-dark", mode: "normal", theme: "dark", active: "projects", caption: "普通 224px · 深色 · 18px · 「工作区」默认态" },
    { scene: "menu-narrow-dark", mode: "narrow", theme: "dark", active: "workspace", caption: "极窄 64px · 深色 · 20px · 活动项「工作区」" }
  ];

  function renderMenus() {
    const host = document.getElementById("menuScenes");
    if (!host) return;
    host.innerHTML = MENU_SCENES.map(menuPreview).join("");
  }

  function bindMenus() {
    document.querySelectorAll(".mnav[data-preview]").forEach((nav) => {
      nav.querySelectorAll(".nav-item").forEach((item) => {
        item.addEventListener("click", () => {
          nav.querySelectorAll(".nav-item").forEach((other) => {
            other.classList.remove("is-active");
            other.removeAttribute("aria-current");
          });
          item.classList.add("is-active");
          item.setAttribute("aria-current", "page");
        });
      });
    });
  }

  function bindTheme() {
    const buttons = [...document.querySelectorAll("[data-set-theme]")];
    const apply = (theme) => {
      document.body.setAttribute("data-theme", theme);
      buttons.forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.setTheme === theme)));
    };
    buttons.forEach((btn) => btn.addEventListener("click", () => apply(btn.dataset.setTheme)));
    apply(document.body.getAttribute("data-theme") === "dark" ? "dark" : "light");
  }

  function bindGrid() {
    const btn = document.getElementById("gridBtn");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const on = !document.body.classList.contains("show-grid");
      document.body.classList.toggle("show-grid", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  function bindAiToggle() {
    const live = document.getElementById("aiToggleLive");
    const state = document.getElementById("aiToggleState");
    if (!live) return;
    live.addEventListener("click", () => {
      const on = !live.classList.contains("on");
      live.classList.toggle("on", on);
      live.setAttribute("aria-pressed", String(on));
      const label = on ? "收起 AI 侧栏" : "展开 AI 侧栏";
      live.setAttribute("aria-label", "AI 侧栏");
      live.setAttribute("title", label);
      if (state) state.textContent = on ? "已展开 · 按下态" : "已收起 · 默认态";
    });
  }

  function init() {
    renderMenus();
    bindMenus();
    bindTheme();
    bindGrid();
    bindAiToggle();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
