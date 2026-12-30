/* UI-CR219-v1 设计原型交互（仅设计演示，不接入真实业务）。
   演示：输入框键入 ! 打开单步 CLI 选择浮层 → 过滤／选择 → 在光标处插入纯文本 !<cli>；
   多个标识共存于一条消息；不创建任务、无任务 chip／dock 标记／指令块；发送后按标识演示主代理派发。 */
(() => {
  "use strict";
  const ALL_CLIS = [
    { id: "codex", name: "codex", version: "0.52.0", glyph: "CO" },
    { id: "claude", name: "claude", version: "2.1.0", glyph: "CL" },
    { id: "grok", name: "grok", version: "1.0.4", glyph: "GR" },
    { id: "mimo", name: "mimo", version: "0.9.2", glyph: "MI" },
    { id: "kimi", name: "kimi", version: "1.2.0", glyph: "KI" },
    { id: "dsh", name: "DeepSeek Harness", version: "0.3.1", glyph: "DS" },
  ];
  const SCENES = {
    "picker-open": { value: "测试!", popOpen: true, runner: "platform", clis: ALL_CLIS },
    "picker-filter": { value: "修复!d", popOpen: true, runner: "platform", clis: ALL_CLIS },
    "picker-empty": { value: "测试!zzz", popOpen: true, runner: "platform", clis: ALL_CLIS },
    "markers": { value: "测试!codex，修复!dsh，写报告。", popOpen: false, runner: "platform", clis: ALL_CLIS },
    "literal": { value: "完成了!", popOpen: false, runner: "platform", clis: ALL_CLIS },
    "sent": { value: "测试!codex，修复!dsh，写报告。", popOpen: false, runner: "platform", clis: ALL_CLIS, sent: true },
    "sent-unmarked": { value: "写报告。", popOpen: false, runner: "platform", clis: ALL_CLIS, sent: true },
    "cli-main": { value: "测试!", popOpen: true, runner: "cli", clis: ALL_CLIS },
    "no-cli": { value: "测试!", popOpen: true, runner: "platform", clis: [] },
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  const state = {
    scene: "picker-open",
    value: "测试!",
    sentText: "",
    popOpen: true,
    runner: "platform",
    clis: ALL_CLIS,
    trigger: null,
    toastCount: 0,
  };

  const ta = $("chat-ta");
  const pop = $("pop-excl");
  const body = $("body-excl");
  const foot = $("excl-foot");

  function detectTrigger(value, caret) {
    // 光标位于已有标识中间（后面仍紧邻标识字符）时不触发，避免选中后破坏已有标识。
    if (/^[A-Za-z0-9_-]/.test(value.slice(caret))) return null;
    const before = value.slice(0, caret);
    const m = /(?<!!)!([A-Za-z0-9_-]*)$/.exec(before);
    if (!m) return null;
    const query = m[1];
    // 已完整键入某个可用 CLI id（含刚选中插入的 !codex）时不再重复弹层；点击或移动光标也不会重开。
    if (query && state.clis.some((c) => c.id.toLowerCase() === query.toLowerCase())) return null;
    return { from: m.index, to: caret, query };
  }

  function recognizedMarkers(text) {
    const out = [];
    const re = /!([A-Za-z0-9_-]+)/g;
    let m;
    while ((m = re.exec(text))) {
      const hit = state.clis.find((c) => c.id.toLowerCase() === m[1].toLowerCase());
      if (hit) out.push(hit.id);
    }
    return out;
  }

  function visibleRows() {
    return [...body.querySelectorAll("button.chat-ref-row:not(:disabled)")];
  }

  function renderPopover() {
    pop.hidden = !state.popOpen;
    if (!state.popOpen) return;
    const q = state.trigger ? state.trigger.query : "";
    pop.dataset.query = q;
    $("excl-query").textContent = state.runner === "platform" ? (q ? `筛选 ${q}` : "已启用且已安装的 CLI") : "CLI 主会话";
    if (state.runner !== "platform") {
      body.innerHTML = `<div class="clipop-lock" role="status">当前会话由 CLI 直接执行，不支持用 ! 指定其他 CLI 子智能体；请新建栖造 NestCraft 会话</div>`;
      foot.textContent = "CLI 主会话：! 保留为普通文本，不插入标识、不派发";
      return;
    }
    if (!state.clis.length) {
      body.innerHTML = `<div class="chat-ref-empty" role="status">未配置可用 CLI</div>
        <button type="button" class="chat-ref-row clipop-settings" data-excl-action="settings"><span class="name">前往 CLI 配置管理</span><span class="sub">设置 → SDK 与 CLI</span></button>`;
      foot.textContent = "未配置可用 CLI 时不插入标识；! 保留为普通文本";
      return;
    }
    const ql = q.toLowerCase();
    const rows = state.clis.filter((c) => !ql || c.id.toLowerCase().startsWith(ql) || c.name.toLowerCase().startsWith(ql));
    if (!rows.length) {
      body.innerHTML = `<div class="chat-ref-empty" role="status" aria-live="polite">没有匹配项</div>`;
      foot.textContent = "没有匹配项；按 Enter 发送原文，或按 Esc 保留普通 !";
      return;
    }
    body.innerHTML = rows.map((c) => `<button type="button" class="chat-ref-row clipop-row" data-cli-choose="${c.id}" aria-label="${esc(c.id)}${c.name !== c.id ? `（${esc(c.name)}）` : ""}，版本 ${c.version}，已启用并已安装">
      <span class="cli-logo" aria-hidden="true">${c.glyph}</span>
      <span class="clipop-main"><b>${esc(c.id)}${c.name !== c.id ? `<small>${esc(c.name)}</small>` : ""}</b><span>版本 ${c.version} · 已启用并已安装</span></span>
      <span class="clipop-insert">↵ 插入 !${esc(c.id)}</span>
    </button>`).join("");
    foot.textContent = "选中后在光标处插入 !<cli>；不选择时 ! 保留为普通文字";
  }

  function parseTasks(text) {
    return text.split(/[，,。；;\n]+/).map((s) => s.trim()).filter(Boolean).map((seg) => {
      const m = /^(.*?)(?<!!)!([A-Za-z0-9_-]+)$/.exec(seg);
      if (!m) return { task: seg, cli: null };
      const hit = state.clis.find((c) => c.id.toLowerCase() === m[2].toLowerCase());
      if (!hit) return { task: seg, cli: null };
      return { task: m[1].trim(), cli: hit.id };
    });
  }

  function renderSentTurn(text, append) {
    const stream = $("sent-stream");
    if (!append) stream.innerHTML = "";
    const tasks = parseTasks(text);
    const marked = tasks.filter((t) => t.cli);
    const unmarked = tasks.filter((t) => !t.cli);
    const article = document.createElement("article");
    article.className = "turn";
    const user = document.createElement("div");
    user.className = "msg-user";
    const bubble = document.createElement("div");
    bubble.className = "user-bubble";
    bubble.textContent = text;
    user.appendChild(bubble);
    article.appendChild(user);
    const assistant = document.createElement("div");
    assistant.className = "msg-assistant";
    const reply = document.createElement("div");
    reply.className = "sent-reply";
    const p = document.createElement("p");
    if (marked.length) {
      const parts = marked.map((t) => `「${t.task}」按 ${t.cli} 派发独立子智能体`);
      let sentence = `收到：${parts.join("；")}。`;
      if (unmarked.length) sentence += `未带标识的「${unmarked.map((t) => t.task).join("」「")}」由我按既有规则判定，无需委派、直接处理。`;
      p.textContent = sentence;
    } else {
      p.textContent = "收到，消息里没有 !<cli> 标识：由我按既有规则判定，无需派发子智能体，直接处理。";
    }
    reply.appendChild(p);
    assistant.appendChild(reply);
    if (marked.length) {
      const wrap = document.createElement("div");
      wrap.className = "sent-subagents";
      wrap.style.marginTop = "10px";
      for (const t of marked) {
        const cli = state.clis.find((c) => c.id === t.cli);
        const card = document.createElement("div");
        card.className = "subagent-card";
        card.dataset.subagentCli = t.cli;
        card.innerHTML = `<span class="sa-ico" aria-hidden="true">${cli.glyph}</span>
          <span class="sa-main"><b>${esc(t.task)} · ${esc(t.cli)} 子智能体</b><span>任务：${esc(t.task)}（自包含任务说明由主代理整理）</span></span>
          <span class="sa-cli">!${esc(t.cli)}</span><span class="sa-state">运行中</span>`;
        wrap.appendChild(card);
      }
      assistant.appendChild(wrap);
    }
    const note = document.createElement("p");
    note.className = "sent-footnote";
    note.style.marginTop = "10px";
    note.textContent = "演示说明：主代理只读取消息正文里的内联标识；未创建任务，未追加任何指令块。";
    assistant.appendChild(note);
    article.appendChild(assistant);
    stream.appendChild(article);
    stream.hidden = false;
    $("chat-stream").hidden = true;
    $("chat-body").scrollTop = $("chat-body").scrollHeight;
  }

  function renderReadouts() {
    $("rd-pop").textContent = state.popOpen ? (state.runner === "platform" ? "选择子智能体" : "CLI 主会话只读说明") : "未打开";
    $("rd-rows").textContent = state.popOpen ? String(visibleRows().length) : "0";
    const empty = state.popOpen ? body.querySelector(".chat-ref-empty") : null;
    $("rd-empty").textContent = empty ? empty.textContent.trim() : "—";
    const source = state.value || state.sentText;
    const markers = recognizedMarkers(source);
    const counts = new Map();
    for (const id of markers) counts.set(id, (counts.get(id) || 0) + 1);
    $("rd-markers").textContent = counts.size ? [...counts].map(([id, n]) => `${id}×${n}`).join(" · ") : "无";
    const taskEls = document.querySelectorAll('[data-testid="todo-panel"], .chat-task-chip, .chat-todo-cli, .chat-todo-list').length;
    $("rd-tasks").textContent = `${taskEls}（不创建任务）`;
    const directives = [...document.querySelectorAll(".user-bubble")].filter((b) => b.textContent.includes("[任务执行 CLI 指定]")).length + document.querySelectorAll(".sent-directive").length;
    $("rd-directive").textContent = directives ? String(directives) : "无";
    $("rd-toast").textContent = String(state.toastCount);
  }

  function render() {
    renderPopover();
    renderReadouts();
  }

  function applyScene(name) {
    const scene = SCENES[name] || SCENES["picker-open"];
    state.scene = SCENES[name] ? name : "picker-open";
    state.runner = scene.runner;
    state.clis = scene.clis;
    state.sentText = scene.sent ? scene.value : "";
    state.value = scene.sent ? "" : scene.value;
    state.popOpen = Boolean(scene.popOpen) && !scene.sent;
    state.trigger = state.popOpen ? detectTrigger(state.value, state.value.length) : null;
    if (state.popOpen && !state.trigger) {
      const idx = state.value.lastIndexOf("!");
      state.trigger = { from: idx >= 0 ? idx : state.value.length, to: state.value.length, query: idx >= 0 ? state.value.slice(idx + 1) : "" };
    }
    ta.value = state.value;
    $("scene-select").value = state.scene;
    $("session-kind").textContent = state.runner === "platform" ? "栖造 NestCraft 主代理会话" : "Codex CLI 会话";
    $("chat-stream").hidden = Boolean(scene.sent);
    $("sent-stream").hidden = !scene.sent;
    if (scene.sent) {
      renderSentTurn(scene.value, false);
    } else {
      $("sent-stream").innerHTML = "";
    }
    $("excl-note").hidden = true;
    render();
  }

  function updateTrigger() {
    if (ta.selectionStart !== ta.selectionEnd) {
      state.trigger = null;
      state.popOpen = false;
    } else {
      const found = detectTrigger(ta.value, ta.selectionStart);
      state.trigger = found;
      state.popOpen = Boolean(found);
    }
    render();
  }

  function closePopover(restoreFocus) {
    state.popOpen = false;
    state.trigger = null;
    render();
    if (restoreFocus) ta.focus({ preventScroll: true });
  }

  function insertCli(id) {
    const from = state.trigger ? state.trigger.from : ta.selectionStart;
    const to = state.trigger ? state.trigger.to : ta.selectionStart;
    const token = `!${id}`;
    const next = state.value.slice(0, from) + token + state.value.slice(to);
    state.value = next;
    ta.value = next;
    state.popOpen = false;
    state.trigger = null;
    render();
    requestAnimationFrame(() => {
      ta.focus({ preventScroll: true });
      const pos = from + token.length;
      ta.setSelectionRange(pos, pos);
    });
  }

  function send() {
    const text = state.value.trim();
    if (!text) return;
    state.sentText = text;
    state.value = "";
    ta.value = "";
    state.popOpen = false;
    state.trigger = null;
    renderSentTurn(text, true);
    render();
  }

  function note(text) {
    const el = $("excl-note");
    el.textContent = text;
    el.hidden = false;
    window.setTimeout(() => { el.hidden = true; }, 2400);
  }

  ta.addEventListener("input", () => {
    state.value = ta.value;
    updateTrigger();
  });
  ta.addEventListener("click", updateTrigger);
  ta.addEventListener("keyup", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) updateTrigger();
  });
  ta.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (state.popOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const rows = visibleRows();
      const row = e.key === "ArrowDown" ? rows[0] : rows[rows.length - 1];
      if (row) { e.preventDefault(); row.focus({ preventScroll: true }); }
      return;
    }
    if (e.key === "Escape" && state.popOpen) {
      e.preventDefault();
      e.stopPropagation();
      closePopover(true);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const q = state.trigger ? state.trigger.query : "";
      if (state.popOpen && q) {
        const row = visibleRows()[0];
        if (row) { row.click(); return; }
      }
      send();
    }
  });

  body.addEventListener("click", (e) => {
    const row = e.target.closest("[data-cli-choose]");
    if (row) { insertCli(row.dataset.cliChoose); return; }
    if (e.target.closest('[data-excl-action="settings"]')) note("已打开「设置 → SDK 与 CLI」（设计演示，不接入真实设置页）");
  });
  body.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const row = e.target.closest("button.chat-ref-row");
    if (!row) return;
    const rows = visibleRows();
    const idx = rows.indexOf(row);
    if (idx < 0) return;
    const next = rows[(idx + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length];
    if (next) { e.preventDefault(); next.focus({ preventScroll: true }); }
  });
  pop.querySelector('[data-close="excl"]').addEventListener("click", () => closePopover(true));

  document.addEventListener("pointerdown", (e) => {
    if (!state.popOpen) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    if (target.closest("#pop-excl") || target === ta) return;
    closePopover(false);
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.popOpen && !e.defaultPrevented) closePopover(true);
  });

  $("btn-send").addEventListener("click", send);
  $("scene-select").addEventListener("change", (e) => applyScene(e.currentTarget.value));
  $("theme").addEventListener("click", () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    $("theme").textContent = next === "dark" ? "切换浅色" : "切换深色";
    renderReadouts();
  });

  window.__cr219 = {
    state,
    applyScene,
    insertCli,
    send,
    closePopover,
    measure() {
      const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      const card = $("composer-card");
      const open = !pop.hidden;
      const cr = r(card), pr = r(pop);
      const rows = open ? [...body.querySelectorAll(".clipop-row")].map((el) => ({ id: el.dataset.cliChoose, label: el.getAttribute("aria-label"), text: el.innerText.replace(/\s+/g, " ").trim() })) : [];
      const emptyEl = open ? body.querySelector(".chat-ref-empty") : null;
      const lockEl = open ? body.querySelector(".clipop-lock") : null;
      const source = state.value || state.sentText;
      return {
        scene: state.scene,
        theme: document.documentElement.dataset.theme,
        value: ta.value,
        sentText: state.sentText,
        popOpen: open,
        popRole: pop.getAttribute("role"),
        popLabel: pop.getAttribute("aria-label"),
        popQuery: open ? (state.trigger ? state.trigger.query : "") : "",
        deltaLeft: open ? Math.round((pr.left - cr.left) * 100) / 100 : null,
        deltaRight: open ? Math.round((pr.right - cr.right) * 100) / 100 : null,
        deltaWidth: open ? Math.round((pr.width - cr.width) * 100) / 100 : null,
        cardTop: cr.top,
        popTop: open ? pr.top : null,
        popBottom: open ? pr.bottom : null,
        rows,
        emptyText: emptyEl ? emptyEl.textContent.trim() : "",
        emptyRole: emptyEl ? emptyEl.getAttribute("role") : null,
        lockText: lockEl ? lockEl.textContent.trim() : "",
        settings: Boolean(open && body.querySelector('[data-excl-action="settings"]')),
        groupTitles: open ? pop.querySelectorAll(".chat-ref-group-title").length : 0,
        markers: recognizedMarkers(source),
        taskDock: document.querySelectorAll('[data-testid="todo-panel"], .chat-task-chip, .chat-todo-cli, .chat-todo-list').length,
        directiveBlocks: [...document.querySelectorAll(".user-bubble")].filter((b) => b.textContent.includes("[任务执行 CLI 指定]")).length + document.querySelectorAll(".sent-directive").length,
        subagents: [...document.querySelectorAll("#sent-stream .subagent-card")].map((c) => ({ cli: c.dataset.subagentCli, text: c.innerText.replace(/\s+/g, " ").trim() })),
        userBubbles: [...document.querySelectorAll(".user-bubble")].map((b) => b.textContent),
        replies: [...document.querySelectorAll(".sent-reply p")].map((p) => p.textContent),
        toolbarExcl: document.querySelectorAll('[data-chat-overlay-trigger="!"], #btn-excl').length,
        docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        popOverflowX: open ? body.scrollWidth - body.clientWidth : 0,
        popBodyScrollable: open ? body.scrollHeight > body.clientHeight : false,
        chatBodyScrollable: $("chat-body").scrollHeight > $("chat-body").clientHeight,
        activeTag: document.activeElement ? document.activeElement.tagName : "",
        activeId: document.activeElement ? document.activeElement.id : "",
      };
    },
  };

  const params = new URLSearchParams(location.search);
  const theme = params.get("theme") === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  $("theme").textContent = theme === "dark" ? "切换浅色" : "切换深色";
  applyScene(params.get("scene") || "picker-open");
})();
