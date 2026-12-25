/* UI-CR201-v1：模型选择浮层——默认路由 Auto 在模型选择列表中的呈现（仅设计演示，全部为合成夹具） */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const PROVIDERS = [
    {
      id: "openai", name: "OpenAI 官方", models: [
        { id: "gpt-6.2-sol", name: "gpt-6.2-sol", ctx: "128K", vision: true, think: true },
        { id: "gpt-6.3-astra", name: "gpt-6.3-astra", ctx: "200K", vision: true, think: true },
        { id: "gpt-6.1-terra", name: "gpt-6.1-terra", ctx: "128K", vision: true, think: true },
        { id: "gpt-6-luna", name: "gpt-6-luna", ctx: "64K", vision: true, think: false },
        { id: "gpt-6-sol", name: "gpt-6-sol", ctx: "128K", vision: true, think: true },
        { id: "gpt-5.6-sol", name: "gpt-5.6-sol", ctx: "128K", vision: false, think: true },
        { id: "gpt-5.6-terra", name: "gpt-5.6-terra", ctx: "64K", vision: false, think: false },
        { id: "gpt-5.6-luna", name: "gpt-5.6-luna", ctx: "64K", vision: false, think: false },
        { id: "gpt-5.5", name: "gpt-5.5", ctx: "128K", vision: false, think: true },
        { id: "gpt-5.4", name: "gpt-5.4", ctx: "64K", vision: false, think: false },
        { id: "gpt-4o", name: "gpt-4o", ctx: "128K", vision: true, think: false },
        { id: "gpt-4o-mini", name: "gpt-4o-mini", ctx: "64K", vision: true, think: false }
      ]
    },
    {
      id: "anthropic", name: "Anthropic 官方", models: [
        { id: "claude-opus-5.6", name: "claude-opus-5.6", ctx: "200K", vision: true, think: true },
        { id: "claude-sonnet-5.6", name: "claude-sonnet-5.6", ctx: "200K", vision: true, think: true },
        { id: "claude-sonnet-5", name: "claude-sonnet-5", ctx: "200K", vision: true, think: true },
        { id: "claude-haiku-5.5", name: "claude-haiku-5.5", ctx: "64K", vision: true, think: false },
        { id: "claude-haiku-4.5", name: "claude-haiku-4.5", ctx: "64K", vision: true, think: false },
        { id: "claude-opus-5.5", name: "claude-opus-5.5", ctx: "200K", vision: true, think: true }
      ]
    },
    {
      id: "google", name: "Google 官方", models: [
        { id: "gemini-4-neon", name: "gemini-4-neon", ctx: "200K", vision: true, think: true },
        { id: "gemini-4-argon", name: "gemini-4-argon", ctx: "200K", vision: true, think: true },
        { id: "gemini-4-carbon", name: "gemini-4-carbon", ctx: "128K", vision: true, think: true },
        { id: "gemini-3.8-flash", name: "gemini-3.8-flash", ctx: "128K", vision: true, think: false },
        { id: "gemini-3.7-flash", name: "gemini-3.7-flash", ctx: "64K", vision: true, think: false }
      ]
    },
    {
      id: "route", name: "路由组", route: true, models: [
        { id: "route-auto", name: "Auto", defaultRoute: true, auto: true, ctx: "128K", vision: true, think: true },
        { id: "route-1", name: "主力编码顺序池", ctx: "128K", vision: true, think: true },
        { id: "route-2", name: "极速响应池", ctx: "64K", vision: false, think: false },
        { id: "route-3", name: "多供应商轮流均衡", ctx: "128K", vision: true, think: true },
        { id: "route-4", name: "旗舰权重分流", ctx: "200K", vision: true, think: true },
        { id: "route-5", name: "深夜备用组", ctx: "64K", vision: false, think: false },
        { id: "route-6", name: "长上下文优先", ctx: "200K", vision: true, think: true }
      ]
    }
  ];

  const SCENES = {
    route: { provider: "route", selected: "route:route-auto", routeState: "ready", runtime: "平台主代理", theme: "light", scene: "默认：路由组 · Auto 可用并在列表首位" },
    openai: { provider: "openai", selected: "openai:gpt-6.2-sol", routeState: "ready", runtime: "平台主代理", theme: "light", scene: "普通供应商：左侧同列出现路由组（含 Auto）" },
    unconfigured: { provider: "route", selected: "route:route-1", routeState: "unconfigured", runtime: "平台主代理", theme: "light", scene: "Auto 待配置模型：仍在列表显示，禁用并提示" },
    disabled: { provider: "route", selected: "route:route-1", routeState: "disabled", runtime: "平台主代理", theme: "light", scene: "Auto 已停用：仍在列表显示，禁用并提示" },
    incompatible: { provider: "route", selected: "route:route-1", routeState: "incompatible", runtime: "Claude CLI", theme: "light", scene: "CLI 协议不兼容：Auto 禁用并提示" },
    dark: { provider: "route", selected: "route:route-auto", routeState: "ready", runtime: "平台主代理", theme: "dark", scene: "深色主题：路由组 · Auto 可用" },
    narrow: { provider: "route", selected: "route:route-auto", routeState: "ready", runtime: "平台主代理", theme: "light", scene: "390px 窄屏：Auto 仍可见可选" }
  };

  const params = new URLSearchParams(location.search);
  let sceneKey = SCENES[params.get("scene")] ? params.get("scene") : "route";
  let state = null;

  function initScene(key) {
    const s = SCENES[key] || SCENES.route;
    sceneKey = key in SCENES ? key : "route";
    document.documentElement.dataset.theme = params.get("theme") || s.theme;
    state = {
      provider: s.provider,
      selected: s.selected,
      routeState: s.routeState,
      runtime: s.runtime,
      query: "",
      effort: "medium"
    };
    document.body.dataset.scene = sceneKey;
    document.body.dataset.routeState = s.routeState;
    const sel = document.getElementById("scene-select");
    if (sel && sel.value !== sceneKey) sel.value = sceneKey;
  }

  function routeAutoState() {
    if (state.routeState === "unconfigured") return { selectable: false, tag: "待配置模型", tone: "warn" };
    if (state.routeState === "disabled") return { selectable: false, tag: "已停用", tone: "" };
    if (state.routeState === "incompatible") return { selectable: false, tag: "不适用当前 CLI", tone: "warn" };
    return { selectable: true, tag: "默认", tone: "default" };
  }

  function allModels() {
    const list = [];
    for (const p of PROVIDERS) for (const m of p.models) list.push({ ...m, providerId: p.id, providerName: p.name, route: !!p.route });
    return list;
  }
  function findSelected() {
    return allModels().find((m) => `${m.providerId}:${m.id}` === state.selected) || null;
  }
  function providerCount(p) {
    if (!p.route) return p.models.length;
    return p.models.length;
  }

  function rowsFor(p) {
    const q = state.query.trim().toLowerCase();
    return p.models.filter((m) => !q || `${m.name} ${m.id}`.toLowerCase().includes(q));
  }

  function capsHtml(m) {
    const vision = m.vision ? "on" : "off";
    const think = m.think ? "on" : "off";
    return `<span class="mr-caps"><span class="m-cap ctx" title="上下文 ${m.ctx}">${m.ctx}</span><span class="m-cap vision ${vision}" title="视觉：${m.vision ? "支持" : "不支持"}">◉</span><span class="m-cap think ${think}" title="思考：${m.think ? "支持" : "未声明"}">✦</span></span>`;
  }

  function render() {
    const sel = findSelected();
    const curProvider = PROVIDERS.find((p) => p.id === state.provider) || PROVIDERS[0];
    const rows = rowsFor(curProvider);
    const isRoute = curProvider.route;
    const auto = isRoute ? routeAutoState() : null;

    const providerRows = PROVIDERS.map((p) => `<button type="button" class="chat-provider-row${p.id === state.provider ? " on" : ""}" data-provider="${p.id}" aria-pressed="${p.id === state.provider}"><span class="ellipsis">${esc(p.name)}</span><span>${providerCount(p)}</span></button>`).join("");

    const modelRows = rows.map((m) => {
      const key = `${curProvider.id}:${m.id}`;
      const selected = key === state.selected;
      const isAuto = Boolean(m.auto);
      const unavailable = isAuto && auto && !auto.selectable;
      const tag = isAuto ? `<span class="mr-tag ${auto ? auto.tone : "default"}">${auto ? auto.tag : "默认"}</span>` : "";
      return `<button type="button" class="chat-model-row${selected ? " on" : ""}${unavailable ? " is-unavailable" : ""}" data-model="${esc(key)}" aria-pressed="${selected}" ${unavailable ? 'aria-disabled="true"' : ""} title="${esc(m.name)}">
        <span class="mr-main"><span class="mr-name">${esc(m.name)}</span>${tag}</span>${unavailable ? '<span class="mr-caps"><span class="m-cap">—</span></span>' : capsHtml(m)}
      </button>`;
    }).join("");

    let hint = "";
    if (isRoute && auto && !auto.selectable) {
      hint = state.routeState === "unconfigured"
        ? "默认路由 Auto 尚未配置模型：请先在 设置 → 模型路由 为低 / 中 / 高档配置模型后再选择。"
        : state.routeState === "disabled"
          ? "默认路由 Auto 已停用：可在 设置 → 模型路由 重新启用后再选择。"
          : "默认路由 Auto 当前配置的模型与 Claude CLI 的协议不兼容：请在 设置 → 模型路由 为对应协议配置模型。";
    }
    const hintHtml = hint ? `<div class="picker-hint" role="status">${esc(hint)}</div>` : "";

    const headerSummary = sel ? `${sel.name}${sel.providerName === "路由组" ? "" : " · " + sel.providerName}` : "未配置";
    const triggerText = sel ? `${sel.providerName} · <b>${esc(sel.name)}</b>` : "未配置";

    const autoSelected = Boolean(sel && sel.auto);
    let levelHtml;
    if (autoSelected) {
      levelHtml = `<div class="chat-level-head"><b>思考等级</b><span>跟随分发档位模型</span></div>
        <input class="chat-effort-range" type="range" min="0" max="2" step="1" value="1" disabled aria-label="思考等级（Auto 跟随档位）">
        <div class="chat-level-labels"><button type="button" disabled>低</button><button type="button" disabled>中</button><button type="button" disabled>高</button></div>`;
    } else {
      const levels = [["low", "低"], ["medium", "中"], ["high", "高"]];
      levelHtml = `<div class="chat-level-head"><b>思考等级</b><span>${{ low: "低", medium: "中", high: "高" }[state.effort] || "未选择档位"}</span></div>
        <input class="chat-effort-range" type="range" min="0" max="2" step="1" value="${levels.findIndex((x) => x[0] === state.effort)}" aria-label="思考等级">
        <div class="chat-level-labels">${levels.map(([k, label]) => `<button type="button" class="${k === state.effort ? "on" : ""}" data-effort="${k}" aria-pressed="${k === state.effort}">${label}</button>`).join("")}</div>`;
    }
    const feedback = autoSelected
      ? "默认路由 Auto 的思考参数跟随实际分发到的档位模型；如需固定档位，可改用具体模型或自定义路由组。"
      : (isRoute ? "路由组按规则自动选择成员模型；仅在首个输出前失败切换，不截断历史。" : "选择后仅作用于当前会话的后续请求。");

    document.getElementById("triggerChip").innerHTML = `模型：${triggerText}`;
    const pop = document.getElementById("pop");
    pop.innerHTML = `
      <header class="chat-pop-head">
        <b>模型</b><span title="${esc(headerSummary)}">${esc(headerSummary)}</span>
        <button class="chat-pop-close" type="button" aria-label="关闭模型选择">×</button>
      </header>
      <input class="chat-model-search" type="search" value="${esc(state.query)}" placeholder="搜索模型…" aria-label="搜索模型">
      <div class="chat-model-grid">
        <div class="chat-model-provider-pane">
          <div class="chat-model-providers" id="providerList" aria-label="模型供应商" data-scrollbar>${providerRows}</div>
        </div>
        <div class="chat-model-list" id="modelList" aria-label="可用模型" data-scrollbar>
          ${hintHtml}${modelRows || '<p class="picker-empty">没有匹配模型</p>'}
        </div>
      </div>
      <div class="chat-model-level">${levelHtml}</div>
      <p class="chat-model-feedback">${esc(feedback)}</p>`;
  }

  function updateSlice() {
    // 仅重绘模型列表以保持搜索输入焦点与选区（等价正式组件局部刷新）。
    const curProvider = PROVIDERS.find((p) => p.id === state.provider) || PROVIDERS[0];
    const isRoute = curProvider.route;
    const auto = isRoute ? routeAutoState() : null;
    const rows = rowsFor(curProvider);
    const listEl = document.getElementById("modelList");
    if (!listEl) return;
    const modelRows = rows.map((m) => {
      const key = `${curProvider.id}:${m.id}`;
      const selected = key === state.selected;
      const isAuto = Boolean(m.auto);
      const unavailable = isAuto && auto && !auto.selectable;
      const tag = isAuto ? `<span class="mr-tag ${auto ? auto.tone : "default"}">${auto ? auto.tag : "默认"}</span>` : "";
      return `<button type="button" class="chat-model-row${selected ? " on" : ""}${unavailable ? " is-unavailable" : ""}" data-model="${esc(key)}" aria-pressed="${selected}" ${unavailable ? 'aria-disabled="true"' : ""} title="${esc(m.name)}"><span class="mr-main"><span class="mr-name">${esc(m.name)}</span>${tag}</span>${unavailable ? '<span class="mr-caps"><span class="m-cap">—</span></span>' : capsHtml(m)}</button>`;
    }).join("");
    let hint = "";
    if (isRoute && auto && !auto.selectable) {
      hint = state.routeState === "unconfigured"
        ? "默认路由 Auto 尚未配置模型：请先在 设置 → 模型路由 为低 / 中 / 高档配置模型后再选择。"
        : state.routeState === "disabled"
          ? "默认路由 Auto 已停用：可在 设置 → 模型路由 重新启用后再选择。"
          : "默认路由 Auto 当前配置的模型与 Claude CLI 的协议不兼容：请在 设置 → 模型路由 为对应协议配置模型。";
    }
    listEl.innerHTML = `${hint ? `<div class="picker-hint" role="status">${esc(hint)}</div>` : ""}${modelRows || '<p class="picker-empty">没有匹配模型</p>'}`;
  }

  document.addEventListener("click", (e) => {
    const prov = e.target.closest("[data-provider]");
    if (prov) { state.provider = prov.dataset.provider; state.query = ""; render(); return; }
    const model = e.target.closest("[data-model]");
    if (model) {
      if (model.getAttribute("aria-disabled") === "true") return;
      state.selected = model.dataset.model;
      state.effort = "medium";
      render();
      return;
    }
    const effort = e.target.closest("[data-effort]");
    if (effort) { state.effort = effort.dataset.effort; render(); return; }
  });
  document.addEventListener("input", (e) => {
    if (e.target.matches(".chat-model-search")) { state.query = e.target.value; updateSlice(); }
  });

  const sceneSel = document.getElementById("scene-select");
  sceneSel.innerHTML = Object.entries(SCENES).map(([k, v]) => `<option value="${k}">${esc(v.scene)}</option>`).join("");
  sceneSel.addEventListener("change", (e) => { initScene(e.target.value); render(); });
  document.getElementById("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
  });

  initScene(sceneKey);
  render();
})();
