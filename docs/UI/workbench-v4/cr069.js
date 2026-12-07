/* UI-CR114-v1：统一运行时选择；仅演示，不连接真实业务。 */
window.CR069 = (function () {
  "use strict";
  const { D, store, esc, icon, toast, render } = UI;
  const initial = D.ai.sessions.find(s => s.id === store.aiSession);
  store.aiRunner = initial?.runner || (initial?.messages?.length ? "cli" : "platform");
  const isPlatform = () => store.aiRunner === "platform";
  function platformAvailable() {
    return (D.settings.providers || []).some(p => p.enabled && (p.models || []).some(m =>
      (m.modalities || []).includes("文本") && !(m.modalities || []).includes("生图") &&
      (p.endpoints || []).some(e => e.on !== false && e.url) &&
      (p.keys || []).some(k => k.on)));
  }
  function platformCatalog() {
    return (D.settings.providers || []).filter(p => p.enabled).map(p => ({
      id: p.id, name: p.name, enabled: true,
      models: (p.models || []).filter(m => (m.modalities || []).includes("文本") && !(m.modalities || []).includes("生图") &&
        (p.endpoints || []).some(e => e.on !== false && e.url) && (p.keys || []).some(k => k.on))
        .map(m => ({
          ...m, name: m.name, modelId: m.id,
          ctx: m.context ? (m.context / 1000) + "K" : "—",
          vision: (m.modalities || []).includes("图片"), image: false, available: true,
          protocol: /anthropic/i.test(p.protocol || "") ? "Anthropic" : "OpenAI"
        }))
    })).filter(g => g.models.length);
  }
  const descriptor = Object.getOwnPropertyDescriptor(D.ai.modelCatalog, "providers");
  if (descriptor?.get) {
    const base = descriptor.get.bind(D.ai.modelCatalog);
    Object.defineProperty(D.ai.modelCatalog, "providers", {
      configurable: true, get: () => isPlatform() ? platformCatalog() : base()
    });
  }
  function runtimeLogo(id, size) {
    return id === "platform"
      ? `<img src="../brand-assets-v2/logo-sail.png" width="${size}" height="${size}" alt="" style="object-fit:contain">`
      : UI.cliLogo(id, size);
  }
  function runnerPopup() {
    const busy = Boolean(store.aiBusy || store.aiRuntimeBusy), ok = platformAvailable();
    const item = (id, name, detail, enabled, selected) => `<button class="menu-item ${selected ? "on" : ""}" data-act="ai-cli-set" data-id="${esc(id)}" ${busy || !enabled ? 'disabled aria-disabled="true"' : ""}>${runtimeLogo(id, 18)}<span class="mi-main"><b>${esc(name)}</b><span>${esc(detail)}</span></span>${selected ? `<span class="check">${icon("check", "ico-14")}</span>` : ""}</button>`;
    return `<div class="ai-pop ai-pop-cli" id="ai-popup-cli" data-ai-popup="cli" role="dialog" aria-label="切换运行时" tabindex="-1">
      <div class="pop-h">运行时<button class="icon-btn" data-ai-popup-close="cli" aria-label="关闭运行时选择">${icon("x", "ico-14")}</button></div>
      ${item("platform", "栖造 NestCraft", ok ? "内置运行时" : "未配置可用模型", true, isPlatform())}
      ${D.settings.clis.filter(c => c.installed).map(c => item(c.id, c.name, c.version || "版本未知", c.enabled !== false && c.available !== false, !isPlatform() && store.aiCli === c.id)).join("")}
      ${!ok ? `<button class="menu-item" data-act="open-settings" data-tab="provider">${icon("sliders", "ico-14")}配置模型供应商</button>` : ""}
      <div class="menu-sep"></div><button class="menu-item" data-act="open-settings" data-tab="cli">${icon("sliders", "ico-14")}CLI 配置管理</button>
    </div>`;
  }
  function selectRuntime(id) {
    if (store.aiBusy || store.aiRuntimeBusy) return;
    const session = window.AIPanel?.activeSession();
    const next = id === "platform" ? "platform" : "cli";
    if (next === store.aiRunner && (next === "platform" || id === store.aiCli)) {
      store.aiPop = null;
      render();
      return;
    }
    if (next !== store.aiRunner && session?.messages?.length) {
      toast("已有消息的会话不能切换运行通道；请新建会话"); return;
    }
    const modelRef = window.CR130?.currentRef();
    store.aiRunner = next;
    store.aiCli = next === "cli" ? id : null;
    if (session) { session.runner = next; session.cli = store.aiCli; }
    if (window.CR130) {
      CR130.applyPermission(session, id);
      D.ai.modelCatalog.current = CR130.resolveModel(modelRef ?? undefined);
      if (session) session.modelChoice = { ...D.ai.modelCatalog.current };
    }
    store.aiPop = null;
    document.body.classList.remove("wb-borrow-ai");
    render();
  }
  return { isPlatform, runnerPopup, runtimeLogo, selectRuntime };
})();
