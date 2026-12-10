/* UI-CR140-027-v1.2：搜索设置 · 引擎管理设计稿脚本（纯演示数据，不联网、不读密钥） */
(() => {
  "use strict";

  const ENGINES = [
    { id: "bing", name: "Bing", badge: "free", enabled: true, desc: "默认引擎，中文优化；无需 API Key。", needsKey: false },
    { id: "ddg", name: "DuckDuckGo", badge: "free", enabled: true, desc: "免 Key 备用源；偶发反爬限流，失败时自动降级到下一个引擎。", needsKey: false },
    { id: "tavily", name: "Tavily", badge: "key", enabled: true, desc: "AI 优化结果，支持时间过滤；未配置密钥时跳过。", needsKey: true, hasKey: true, base: "https://api.tavily.com" },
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
    ],
    partial: [
      { id: "bing", state: "ok", text: "成功", meta: "10 条 · 820ms" },
      { id: "ddg", state: "bad", text: "失败（bot-wall）", meta: "被反爬拦截，请稍后重试" },
      { id: "tavily", state: "ok", text: "成功", meta: "8 条 · 1360ms" },
    ],
    allfail: [
      { id: "bing", state: "bad", text: "失败（transient）", meta: "HTTP 503，已重试一次" },
      { id: "ddg", state: "bad", text: "失败（bot-wall）", meta: "被反爬拦截，请稍后重试" },
      { id: "tavily", state: "bad", text: "失败（quota）", meta: "额度不足，本会话不再尝试" },
    ],
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  let engines = [];
  let scene = "default";
  let results = {};
  let busy = false;
  let generation = 0;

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
    const test = results[e.id];
    if (test?.state === "bad") return { cls: "bad", text: "上次测试失败" };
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
        <button class="btn sm" data-test ${!e.enabled || e.cooling || busy ? "disabled" : ""}>测试</button>
        ${e.needsKey ? `<button class="ss-caret" data-expand aria-expanded="${e.expanded}" aria-label="展开 ${e.name} 配置">⌄</button>` : `<span class="ss-caret-spacer" aria-hidden="true"></span>`}
        <button class="switch" data-toggle role="switch" aria-checked="${e.enabled}" aria-label="${e.enabled ? "停用" : "启用"} ${e.name}"></button>
      `;
      box.appendChild(row);
      const result = results[e.id];
      if (result) {
        const feedback = document.createElement("div");
        feedback.className = "ss-inline-result " + result.state;
        feedback.setAttribute("role", "status");
        const dot = document.createElement("span"); dot.className = "ss-dot " + result.state; feedback.appendChild(dot);
        const text = document.createElement("span"); text.textContent = result.text + (result.meta ? " · " + result.meta : ""); feedback.appendChild(text);
        if (result.state === "bad") { const disable = document.createElement("button"); disable.className = "btn sm"; disable.dataset.disable = e.id; disable.textContent = e.enabled ? "禁用" : "已停用"; disable.disabled = !e.enabled; feedback.appendChild(disable); }
        box.appendChild(feedback);
      }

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
    $("#test-all").disabled = enabledOrder.length === 0 || busy;
    $("#engine-count").textContent = `${enabledOrder.length} / ${engines.length} 启用`;
  }

  function renderResults() {
    const values = Object.values(results);
    $("#test-summary").textContent = busy ? "正在测试已保存配置，最多两个引擎同时进行…" : values.length ? `${values.length} 个引擎：${values.filter(x => x.state === "ok").length} 成功 · ${values.filter(x => x.state === "bad").length} 失败 · ${values.filter(x => x.state === "skip").length} 跳过` : "测试使用已保存配置；结果显示在对应引擎下方。";
  }
  async function testEngines(list) {
    if (busy) return;
    busy = true;
    $("#save").disabled = true; $("#reset").disabled = true;
    const rev = ++generation;
    results = Object.fromEntries(list.map(e => [e.id, {state:"wait",text:"等待中"}]));
    let cursor = 0;
    async function worker() {
      while(cursor < list.length && rev === generation) {
        const e = list[cursor++];
        results[e.id] = {state:"run",text:"测试中…"}; renderEngines(); renderResults();
        await new Promise(resolve => setTimeout(resolve, 900));
        if(rev !== generation) return;
        results[e.id] = e.needsKey && !e.hasKey ? {state:"skip",text:"已跳过：未配置 API Key"} : e.id === "ddg" ? {state:"bad",text:"测试失败",meta:"被反爬拦截，请稍后重试"} : {state:"ok",text:"成功",meta:"8 条 · 900ms"};
        renderEngines(); renderResults();
      }
    }
    await Promise.all([worker(),worker()]);
    if(rev === generation) { busy = false; $("#save").disabled = false; $("#reset").disabled = false; renderEngines(); renderResults(); }
  }

  function applyScene(name) {
    scene = SCENES[name] ? name : "default";
    const cfg = SCENES[scene];
    engines = cloneEngines(cfg.engines);
    document.documentElement.dataset.theme = cfg.dark ? "dark" : "light";
    $("#frame").classList.toggle("narrow", Boolean(cfg.narrow));
    const picker = $("#scene");
    if (picker.value !== scene) picker.value = scene;
    generation++; busy = false; $("#save").disabled = false; $("#reset").disabled = false; results = Object.fromEntries((RESULTS[cfg.results] || []).map(r => [r.id,r]));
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
    if (e.target.closest("[data-test]") && engine) { void testEngines([engine]); return; }
    if (e.target.closest("[data-key]") && engine) {
      engine.hasKey = true;
      renderEngines();
      $("#scene-status").textContent = `${engine.name} 密钥已保存（演示）`;
      return;
    }
    if (e.target.closest("[data-disable]")) { const target=engines.find(x=>x.id===e.target.closest("[data-disable]").dataset.disable); if(target)target.enabled=false; renderEngines(); return; }
    if (e.target.id === "test-all") { void testEngines(engines.filter(e => e.enabled)); return; }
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
    resultRows: $$(".ss-inline-result").length,
    resultsHidden: Object.keys(results).length === 0,
    scrollable: $("#scroll").scrollHeight > $("#scroll").clientHeight,
  });

  applyScene(new URLSearchParams(location.search).get("scene") || "default");
})();
