/* UI-CR138-v1：搜索设置 · 引擎管理设计稿脚本（纯演示数据，不联网、不读密钥） */
(() => {
  "use strict";

  const ENGINES = [
    { id: "bing", name: "Bing", badge: "free", enabled: true, desc: "默认引擎，中文优化；无需 API Key。", needsKey: false },
    { id: "ddg", name: "DuckDuckGo", badge: "free", enabled: true, desc: "免 Key 备用源；偶发反爬限流，失败时自动降级到下一个引擎。", needsKey: false },
    { id: "tavily", name: "Tavily", badge: "key", enabled: true, desc: "AI 优化结果，支持时间过滤；未配置密钥时跳过。", needsKey: true, hasKey: true, base: "https://api.tavily.com" },
    { id: "exa", name: "Exa", badge: "key", enabled: false, desc: "语义搜索，适合英文资料；需要 API Key。", needsKey: true, hasKey: false, base: "https://api.exa.ai" },
  ];

  const SCENES = {
    default: { engines: "default", results: null },
    nokey: { engines: "nokey", results: null },
    empty: { engines: "empty", results: null },
    cooling: { engines: "cooling", results: null },
    testing: { engines: "default", results: "testing" },
    partial: { engines: "default", results: "partial" },
    allfail: { engines: "default", results: "allfail" },
    narrow: { engines: "default", results: null, narrow: true },
    dark: { engines: "default", results: null, dark: true },
  };

  const RESULTS = {
    testing: [
      { id: "bing", state: "run", text: "测试中…", meta: "" },
      { id: "ddg", state: "wait", text: "等待中", meta: "" },
      { id: "tavily", state: "wait", text: "等待中", meta: "" },
      { id: "exa", state: "skip", text: "已跳过：未配置 API Key", meta: "" },
    ],
    partial: [
      { id: "bing", state: "ok", text: "成功", meta: "10 条 · 0.82s" },
      { id: "ddg", state: "bad", text: "失败（bot-wall）", meta: "被反爬拦截，冷却 60 秒" },
      { id: "tavily", state: "ok", text: "成功", meta: "8 条 · 1.36s" },
      { id: "exa", state: "skip", text: "已跳过：未配置 API Key", meta: "" },
    ],
    allfail: [
      { id: "bing", state: "bad", text: "失败（transient）", meta: "HTTP 503，已重试一次" },
      { id: "ddg", state: "bad", text: "失败（bot-wall）", meta: "被反爬拦截，冷却 60 秒" },
      { id: "tavily", state: "bad", text: "失败（quota）", meta: "额度不足，本会话不再尝试" },
      { id: "exa", state: "skip", text: "已跳过：未配置 API Key", meta: "" },
    ],
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  let engines = [];
  let scene = "default";

  function cloneEngines(mode) {
    const list = ENGINES.map(e => ({ ...e, expanded: false, cooling: null, testState: null }));
    if (mode === "nokey") {
      list.forEach(e => { if (e.needsKey) { e.hasKey = false; if (e.id === "tavily") e.enabled = true; } });
    }
    if (mode === "empty") list.forEach(e => { e.enabled = false; });
    if (mode === "cooling") list.forEach(e => { if (e.id === "ddg") e.cooling = 42; });
    // 未启用的排在启用之后也保持原顺序，本设计不做自动重排
    return list;
  }

  function badge(e) {
    if (e.badge === "free") return '<span class="badge free">免费</span>';
    return '<span class="badge key">API KEY</span>';
  }

  function stateOf(e) {
    if (e.testState === "ok") return { cls: "ok", text: "上次测试成功" };
    if (e.testState === "bad") return { cls: "bad", text: "上次测试失败" };
    if (e.cooling) return { cls: "warn", text: `冷却 ${e.cooling}s` };
    if (!e.enabled) return { cls: "", text: "已停用" };
    if (e.needsKey && !e.hasKey) return { cls: "warn", text: "未配置，将跳过" };
    return { cls: "ok", text: "已启用" };
  }

  function renderEngines() {
    const box = $("#engines");
    box.innerHTML = "";
    const enabledOrder = engines.filter(e => e.enabled);
    engines.forEach((e, index) => {
      const st = stateOf(e);
      const row = document.createElement("div");
      row.className = "ss-engine" + (e.enabled ? "" : " is-off") + (e.cooling ? " is-cooling" : "");
      row.dataset.id = e.id;
      const pos = enabledOrder.indexOf(e);
      row.innerHTML = `
        <span class="ss-drag" aria-hidden="true" title="拖动排序（设计稿用 ↑↓ 演示）">⠿</span>
        <span class="ss-order">
          <button data-move="up" aria-label="上移 ${e.name}" ${!e.enabled || pos <= 0 ? "disabled" : ""}>▲</button>
          <button data-move="down" aria-label="下移 ${e.name}" ${!e.enabled || pos < 0 || pos >= enabledOrder.length - 1 ? "disabled" : ""}>▼</button>
        </span>
        <div class="ss-engine-main">
          <div class="ss-engine-title"><b>${e.name}</b>${badge(e)}<span class="ss-state ${st.cls}">${st.text}</span></div>
          <p>${e.desc}</p>
        </div>
        <button class="btn sm" data-test ${!e.enabled || e.cooling ? "disabled" : ""}>测试</button>
        <button class="ss-caret" data-expand aria-expanded="${e.expanded}" aria-label="展开 ${e.name} 配置" ${e.needsKey ? "" : "disabled title=\"免密钥引擎无需配置\""}>⌄</button>
        <button class="switch" data-toggle role="switch" aria-checked="${e.enabled}" aria-label="${e.enabled ? "停用" : "启用"} ${e.name}"></button>
      `;
      box.appendChild(row);

      if (e.needsKey && e.expanded) {
        const cfg = document.createElement("div");
        cfg.className = "ss-config";
        cfg.dataset.for = e.id;
        cfg.innerHTML = `
          <div class="row"><label>API 地址</label><input class="mono" value="${e.base}" aria-label="${e.name} API 地址"></div>
          <div class="row"><label>API Key</label>
            <div class="inline">
              <input type="password" value="" placeholder="${e.hasKey ? "已配置（留空保持不变）" : "填写 API Key"}" aria-label="${e.name} API Key">
              <button class="btn sm" data-key>${e.hasKey ? "更换" : "保存"}</button>
            </div>
          </div>
          <p class="hint">密钥写入本机受管密钥文件，界面与工具返回值只显示是否已配置；留空保存表示不改动。</p>
        `;
        box.appendChild(cfg);
      }
    });
    $("#engines-empty").hidden = enabledOrder.length > 0;
    $("#test-all").disabled = enabledOrder.length === 0;
    $("#engine-count").textContent = `${enabledOrder.length} / ${engines.length} 启用`;
  }

  function renderResults() {
    const card = $("#results-card");
    const preset = SCENES[scene].results;
    const list = preset ? RESULTS[preset] : null;
    if (!list) { card.hidden = true; return; }
    card.hidden = false;
    $("#results").innerHTML = list.map(r => {
      const e = engines.find(x => x.id === r.id);
      return `<li data-id="${r.id}">
        <span class="ss-dot ${r.state}"></span>
        <span><b>${e ? e.name : r.id}</b> <span class="msg">${r.text}</span></span>
        <span class="msg">${r.meta}</span>
        <button class="btn sm" data-disable ${r.state === "bad" ? "" : "disabled"}>禁用</button>
      </li>`;
    }).join("");
    const ok = list.filter(r => r.state === "ok").length;
    const bad = list.filter(r => r.state === "bad").length;
    const skip = list.filter(r => r.state === "skip").length;
    const running = list.some(r => r.state === "run" || r.state === "wait");
    $("#test-summary").textContent = running
      ? "正在逐个测试已启用引擎（互不影响，失败不会中断其余测试）"
      : `${list.length} 个引擎：${ok} 成功 · ${bad} 失败 · ${skip} 跳过`;
    $("#results-card h3").textContent = running ? "引擎测试 · 进行中" : "引擎测试结果";
  }

  function applyScene(name) {
    scene = SCENES[name] ? name : "default";
    const cfg = SCENES[scene];
    engines = cloneEngines(cfg.engines);
    document.documentElement.dataset.theme = cfg.dark ? "dark" : "light";
    $("#frame").classList.toggle("narrow", Boolean(cfg.narrow));
    const picker = $("#scene");
    if (picker.value !== scene) picker.value = scene;
    renderEngines();
    renderResults();
    $("#scene-status").textContent = "";
  }

  // 事件：使用事件委托，重渲染后仍有效
  document.addEventListener("click", e => {
    const row = e.target.closest(".ss-engine");
    const id = row?.dataset.id;
    const engine = id ? engines.find(x => x.id === id) : null;

    if (e.target.closest("[data-toggle]") && engine) {
      engine.enabled = !engine.enabled;
      renderEngines(); renderResults();
      return;
    }
    if (e.target.closest("[data-expand]") && engine) {
      engine.expanded = !engine.expanded;
      renderEngines();
      return;
    }
    if (e.target.closest("[data-move]") && engine) {
      const dir = e.target.closest("[data-move]").dataset.move;
      const on = engines.filter(x => x.enabled);
      const i = on.indexOf(engine);
      const j = dir === "up" ? i - 1 : i + 1;
      if (j >= 0 && j < on.length) {
        const other = on[j];
        const a = engines.indexOf(engine), b = engines.indexOf(other);
        [engines[a], engines[b]] = [engines[b], engines[a]];
      }
      renderEngines(); renderResults();
      return;
    }
    if (e.target.closest("[data-test]") && engine) {
      const btn = e.target.closest("[data-test]");
      btn.disabled = true; btn.textContent = "测试中…";
      setTimeout(() => {
        engine.testState = engine.id === "ddg" ? "bad" : "ok";
        if (engine.testState === "bad") engine.cooling = 60;
        renderEngines();
        $("#scene-status").textContent = `${engine.name} 测试完成`;
        setTimeout(() => { $("#scene-status").textContent = ""; }, 2400);
      }, 900);
      return;
    }
    if (e.target.closest("[data-key]") && engine) {
      engine.hasKey = true;
      renderEngines();
      $("#scene-status").textContent = `${engine.name} 密钥已保存（演示）`;
      return;
    }
    if (e.target.closest("[data-disable]")) {
      const li = e.target.closest("li");
      const target = engines.find(x => x.id === li.dataset.id);
      if (target) { target.enabled = false; target.cooling = null; }
      renderEngines();
      li.querySelector("[data-disable]").disabled = true;
      $("#scene-status").textContent = `${target ? target.name : ""} 已停用`;
      return;
    }
    if (e.target.id === "test-all") {
      $("#results-card").hidden = false;
      $("#results").innerHTML = engines.filter(e => e.enabled).map(e => `
        <li data-id="${e.id}"><span class="ss-dot wait"></span><span><b>${e.name}</b> <span class="msg">等待中</span></span><span class="msg"></span><button class="btn sm" disabled>禁用</button></li>
      `).join("");
      $("#results-card h3").textContent = "引擎测试 · 进行中";
      $("#test-summary").textContent = "正在逐个测试已启用引擎（互不影响，失败不会中断其余测试）";
      const enabled = engines.filter(e => e.enabled);
      enabled.forEach((e, i) => setTimeout(() => {
        e.testState = e.needsKey && !e.hasKey ? null : (e.id === "ddg" ? "bad" : "ok");
        if (e.testState === "bad") e.cooling = 60;
        renderEngines();
        if (i === enabled.length - 1) {
          const rows = enabled.map(x => ({
            id: x.id,
            state: x.needsKey && !x.hasKey ? "skip" : (x.testState === "bad" ? "bad" : "ok"),
            text: x.needsKey && !x.hasKey ? "已跳过：未配置 API Key" : (x.testState === "bad" ? "失败（bot-wall）" : "成功"),
            meta: x.needsKey && !x.hasKey ? "" : (x.testState === "bad" ? "被反爬拦截，冷却 60 秒" : "9 条 · " + (0.6 + i * 0.3).toFixed(2) + "s"),
          }));
          $("#results").innerHTML = rows.map(r => `<li data-id="${r.id}"><span class="ss-dot ${r.state}"></span><span><b>${engines.find(x => x.id === r.id).name}</b> <span class="msg">${r.text}</span></span><span class="msg">${r.meta}</span><button class="btn sm" data-disable ${r.state === "bad" ? "" : "disabled"}>禁用</button></li>`).join("");
          const ok = rows.filter(r => r.state === "ok").length, bad = rows.filter(r => r.state === "bad").length, skip = rows.filter(r => r.state === "skip").length;
          $("#test-summary").textContent = `${rows.length} 个引擎：${ok} 成功 · ${bad} 失败 · ${skip} 跳过`;
          $("#results-card h3").textContent = "引擎测试结果";
        }
      }, 500 + i * 450));
      return;
    }
    if (e.target.id === "save") {
      $("#scene-status").textContent = "已保存（设计演示；未写入任何配置）";
      setTimeout(() => { $("#scene-status").textContent = ""; }, 2600);
    }
    if (e.target.id === "reset") applyScene(scene);
  });

  $("#scene").addEventListener("change", e => applyScene(e.target.value));
  $("#theme").addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme === "dark";
    document.documentElement.dataset.theme = dark ? "light" : "dark";
  });

  // 供设计验证脚本读取：不依赖截图，检查结构与场景状态
  window.__designCheck = () => ({
    scene,
    theme: document.documentElement.dataset.theme,
    narrow: $("#frame").classList.contains("narrow"),
    engineCount: $$(".ss-engine").length,
    enabledCount: $$('.ss-engine .switch[aria-checked="true"]').length,
    hasEmpty: !$("#engines-empty").hidden,
    resultRows: $$("#results li").length,
    resultsHidden: $("#results-card").hidden,
    scrollable: $("#scroll").scrollHeight > $("#scroll").clientHeight,
  });

  applyScene(new URLSearchParams(location.search).get("scene") || "default");
})();
