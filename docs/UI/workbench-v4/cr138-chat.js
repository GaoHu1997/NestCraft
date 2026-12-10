/* UI-CR139-v3 | 普通会话设计夹具，使用当前工作台及消息控件。 */
window.CR139Chat = (() => {
  "use strict";
  const query = new URLSearchParams(location.search);
  if (query.get("demo") !== "cli-integration") return null;

  const { D, store, esc, icon, cliLogo } = UI;
  const projectId = "PRJ-1042";
  const brands = { mimo: "MiMo Code", kimi: "Kimi Code CLI", dsh: "DSH" };
  const scenes = {
    default: ["平台新会话", "platform"],
    mimo: ["MiMo Code · 已就绪", "mimo"], kimi: ["Kimi Code CLI · 已就绪", "kimi"], retired: ["退役会话 · 保留历史", "zcode"], dsh: ["DSH · 已就绪", "dsh"],
    "invalid-model": ["旧模型失效", "mimo"], "empty-model": ["没有可用模型", "kimi"],
    unauthenticated: ["平台配置未就绪", "kimi"], "permission-invalid": ["旧权限档位失效", "kimi"],
    running: ["运行中配置锁定", "kimi"], approval: ["等待工具审批", "kimi"],
    "approval-expired": ["审批已过期", "mimo"], question: ["等待用户回答", "kimi"],
    "target-exit": ["执行器退出", "kimi"], "unknown-request": ["无法处理的请求", "dsh"],
    "dsh-stop": ["DSH · 首轮停止", "dsh"], "stop-unknown": ["DSH · 无法确认停止", "dsh"],
    "submission-unknown": ["DSH · 输入可能已提交", "dsh"],
    "mimo-replay": ["MiMo Code · 恢复历史", "mimo"], "dsh-resume": ["DSH · 继续历史", "dsh"],
    "kimi-resume": ["Kimi Code CLI · 继续历史", "kimi"], "resume-failed": ["暂时无法继续会话", "mimo"],
    error: ["最终失败详情", "kimi"], statistics: ["用量覆盖不完整", "mimo"],
    long: ["长内容与嵌套滚动", "mimo"]
  };
  const phaseFor = {
    running: "running", approval: "approval", question: "question", "dsh-stop": "running",
    "stop-unknown": "stop-unknown", "submission-unknown": "submission-unknown",
    "mimo-replay": "resumable", "dsh-resume": "resumable", "kimi-resume": "resumable", "resume-failed": "resumable",
    "approval-expired": "expired", "target-exit": "exit", "unknown-request": "unsupported", error: "failed"
  };
  const lockedPhases = new Set(["running", "approval", "question", "recovering", "stopping", "closing"]);
  const pendingPhases = new Set(["running", "approval", "question", "recovering"]);
  const blockedPhases = new Set(["stop-unknown", "submission-unknown"]);
  const original = {};
  let installed = false;
  let nextSession = 0;
  const reviewSessions = new Map();
  const platform = "platform";
  const scrollSelectors = ["#wb-scroll", "#ai-scroll"];
  const scope = () => UI.activeWindow()?.refId === projectId && !window.OfficeAI?.isActive();
  const current = () => scope() ? AIPanel.activeSession()?.cr138 : null;
  const layout = () => document.querySelector(".wb-conv, .ai-panel");
  const translate = id => brands[id] || (id === "zcode" ? "ZCode" : undefined) || (id === platform ? "栖造 NestCraft" : D.settings.clis.find(item => item.id === id)?.name || "CLI");
  const fail = (title, detail, code) => ({ role: "error", title, detail, code });
  const event = (eventType, extra = {}) => ({ role: "cr138-event", eventType, ...extra });
  const append = (session, ...items) => session.messages.push(...items);
  const reviewId = id => Object.hasOwn(brands, id);
  const nfmt = value => value == null ? "未上报" : new Intl.NumberFormat("zh-CN").format(value);
  const promptExample = "请核对预约时段的边界条件，先列出需要确认的三处。";
  const longOutput = Array.from({ length: 34 }, (_, index) => `${index + 1}. 复核可预约时段、停诊规则和冲突提示。记录来源与结论，再整理可核对的验收项。`).join("\n");

  function descriptor(id) {
    return window.CR139Settings?.capabilities(id) ?? null;
  }

  function modes(id) {
    return descriptor(id)?.permissions ?? [];
  }

  function nativeCatalog(id, state) {
    const models = descriptor(id)?.models ?? [];
    if (["empty-model", "unauthenticated"].includes(state.scene)) return [];
    const options = models.map(model => {
      const levels = model.efforts?.map(effort => effort.id) || [];
      return { name: model.name, modelId: model.id, thinking: levels.length > 0, levels, ctx: "—", available: true, on: true };
    });
    if (state.scene === "long") {
      for (let index = 0; index < 12; index++) {
        options.push({ name: `工作区模型样例 ${index + 1}`, modelId: `${id}-long-${index}`, thinking: false, levels: [], ctx: "—", available: true });
      }
    }
    return options.length ? [{ id: `${id}-workbench`, name: translate(id), enabled: true, models: options }] : [];
  }

  function readRuntime(id) {
    return window.CR139Settings?.projections(id) || { ready: false, status: "待检测", reason: "请先在 CLI 设置中检测。" };
  }

  function statusRow(title, text, type = "neutral", action = "") {
    const glyph = { neutral: "info", warn: "alert", failed: "error", done: "check" }[type];
    return `<div class="chat-error-strip c138-status" data-cr138-status="${type}" role="status">
      <div class="c138-status-main">${icon(glyph, "ico-14")}<b>${esc(title)}</b><span>${esc(text)}</span>${action}</div></div>`;
  }

  function failedRow(message, index) {
    const detailId = `cr138-error-detail-${index}`;
    const toggle = `<button type="button" class="c138-error-toggle" data-cr138-chat-act="error-details" aria-controls="${detailId}" aria-expanded="false" aria-label="查看错误详情">${icon("chevronRight", "ico-14")}</button>`;
    return `<div class="chat-error-strip c138-status c138-final-error" data-cr138-status="failed" role="status">
      <div class="c138-status-main">${icon("error", "ico-14")}<b>${esc(message.title)}</b><span>${esc(message.detail)}</span>${toggle}</div>
      <div class="c138-error-detail" id="${detailId}" hidden><small>${esc(message.code)}</small><pre tabindex="0" aria-label="错误原始信息">${esc(message.long || "执行器已结束本次请求。请检查配置与错误信息后发送新消息。\n诊断编号：demo-cr138-01")}</pre></div>
    </div>`;
  }

  function action(label, id, classes = "", attrs = "") {
    return `<button type="button" class="btn sm ${classes}" data-cr138-chat-act="${id}" ${attrs}>${esc(label)}</button>`;
  }

  function eventRow(message, index) {
    const state = current();
    const title = translate(state?.brand);
    if (message.eventType === "approval") {
      const summary = `${title} 请求执行工具`;
      const outcome = { allowed: "已允许一次", denied: "已拒绝", expired: "审批已过期", closed: "执行器已退出", stopped: "本轮已停止接受审批" }[message.outcome];
      return `<section class="chat-approval c138-request" aria-label="${esc(title)} 工具审批" data-cr138-request="approval">
        <strong>${esc(summary)}</strong><p>更新当前工作区的验收记录。</p>
        ${outcome ? `<p role="status">${outcome}</p>` : `<pre tabindex="0" aria-label="工具参数">${esc("文件：docs/acceptance/booking.md\n操作：追加本轮验收结论\n范围：当前演示工作区")}</pre>
        <div class="c138-request-actions">${action("拒绝", "deny", "", `data-index="${index}"`)}${action("允许一次", "allow", "primary", `data-index="${index}"`)}</div>`}</section>`;
    }
    if (message.eventType === "question") {
      const options = ["只复核当前预约流程", "再核对取消预约流程"];
      const outcome = message.outcome === "answered" ? `已回答：${options[message.choice]}` : message.outcome ? "已关闭，未提交回答" : "";
      return `<section class="chat-approval c138-request" aria-label="${esc(title)} 提问" data-cr138-request="question">
        <strong>${esc(title)} 需要你确认</strong><p>这轮验收要覆盖哪些流程？</p>
        ${outcome ? `<p role="status">${esc(outcome)}</p>` : `<div role="group" aria-label="选择答复" class="c138-replies">${options.map((option, i) => `<label><input type="radio" name="cr138-question-${index}" value="${i}" ${message.choice === i ? "checked" : ""}>${esc(option)}</label>`).join("")}</div>
          <div class="c138-request-actions">${action("结束提问", "dismiss-question", "", `data-index="${index}"`)}${action("提交回答", "answer", "primary", `data-index="${index}" ${message.choice == null ? "disabled" : ""}`)}</div>`}</section>`;
    }
    return "";
  }

  function demoMessage(message, index) {
    if (message.role === "error") return `<div class="msg assistant" data-ai-message-index="${index}"><div class="msg-body">${failedRow(message, index)}</div></div>`;
    if (message.role === "cr138-event") return `<div class="msg assistant" data-ai-message-index="${index}"><div class="msg-body">${eventRow(message, index)}</div></div>`;
    return null;
  }

  function baseMessages(long = false) {
    return [
      { role: "user", text: promptExample, time: "10:12", demoNativeMessageId: "cr138-original-question" },
      { role: "assistant", demoNativeMessageId: "cr138-original-answer", workMs: 3500, blocks: [
        { type: "thinking", text: "先核对预约时段，再确认停诊和冲突提示的来源。", duration: "1 秒" },
        { type: "tool", toolId: "cr138-doc-read", name: "fs.read", status: "完成", args: { path: "docs/acceptance/booking.md" },
          result: long ? longOutput : "找到时段上限、停诊以及冲突提示三项记录。" },
        { type: "text", text: long ? `已整理预约检查要点。\n\n${longOutput}` : "我已整理时段上限、停诊和冲突提示三项检查，原有记录可以继续核对。" }
      ] }
    ];
  }

  function seed(key) {
    const [title, brand] = scenes[key];
    const phase = phaseFor[key] || "idle";
    const messages = ["default", "kimi", "antigravity", "dsh", "empty-model", "unauthenticated", "permission-invalid"].includes(key)
      ? [] : ["dsh-stop", "running", "submission-unknown", "stop-unknown"].includes(key)
        ? [{ role: "user", text: promptExample, time: "10:12" }]
        : baseMessages(key === "long");
    if (key === "retired") messages.push(fail("此执行器已移除", "此前的会话内容仍可查看。请新建会话选择可用的执行器。", "CLI_RETIRED"));
    if (key === "approval") messages.push(event("approval"));
    if (key === "approval-expired") messages.push(event("approval", { outcome: "expired" }));
    if (key === "question") messages.push(event("question"));
    if (key === "target-exit") messages.push(event("approval", { outcome: "closed" }), fail("执行器已退出", "这次请求未完成，待审批操作已关闭。", "executor_exited"));
    if (key === "unknown-request") messages.push(fail("无法继续本次请求", "当前执行器发来了无法处理的交互请求，本轮已结束。", "unsupported_request"));
    if (key === "error") messages.push({ ...fail("请求未完成", "模型服务拒绝了本次请求，请检查模型配置。", "HTTP 403 · permission_error · req_demo_7f3a"), long: longOutput });
    const state = { scene: key, brand, phase, startedAt: Date.now(), attempt: 0, seen: false,
      nativeRef: messages.length > 0 ? `${brand}-demo-${nextSession + 1}` : null,
      draft: phase === "submission-unknown" ? "下一步请只核对取消预约的规则。" : phase === "stop-unknown" ? promptExample : key === "resume-failed" ? "请继续整理验收要点。" : "",
      sentInput: blockedPhases.has(phase) ? promptExample : null,
      usage: key === "statistics" ? { rounds: 2, steps: 2, partial: 1200, contextUsed: 18432, contextLimit: 65536, cost: "$0.0142", output: 345 } : null };
    if (key === "statistics") {
      messages.push({ role: "user", text: "请按来源整理本轮结果。", time: "10:18" },
        { role: "assistant", text: "已核对验收记录中的时段与冲突提示。" },
        { role: "subagent", sourceLabel: "状态未知", producerTask: "原生子任务 · 关联未确认", content: "本轮未上报子任务的身份和关系，无法计入统计。" });
    }
    const session = { id: `S-CR139-${++nextSession}`, title: key === "default" ? "新会话" : title, projectId,
      runner: brand === platform ? "platform" : "cli", cli: brand === platform ? null : brand,
      status: ["failed", "exit", "unsupported", "stop-unknown", "submission-unknown"].includes(phase) ? "failed" : "read",
      updated: "刚刚", tokens: "未上报", duration: "未计时", messages, cr138: state };
    D.ai.sessions.unshift(session);
    return session;
  }

  function attachScene(key) {
    const chosen = Object.hasOwn(scenes, key) ? key : "default";
    store.aiPop = null;
    store.aiTop = null;
    store.aiHistory = false;
    let session = reviewSessions.get(chosen);
    if (!session || !D.ai.sessions.includes(session)) {
      session = seed(chosen);
      reviewSessions.set(chosen, session);
    }
    AIPanel.selectCodeSession(session);
    if (!session.cr138.seen) {
      session.cr138.seen = true;
      if (session.cr138.brand === platform) CR130.startSession(session);
      else setSnapshot(session, session.cr138.brand, session.cr138.scene === "invalid-model", session.cr138.scene === "permission-invalid");
      store.aiInput = session.cr138.draft;
      store.aiStick = false;
    }
    UI.render();
  }

  function setSnapshot(session, brand, staleModel = false, stalePermission = false) {
    session.cr138.brand = brand;
    session.runner = store.aiRunner = brand === platform ? "platform" : "cli";
    session.cli = store.aiCli = brand === platform ? null : brand;
    const defaults = reviewId(brand) ? descriptor(brand)?.defaults : null;
    const savedMode = modes(brand).find(mode => mode.id === defaults?.permission);
    if (brand === platform || !reviewId(brand)) {
      CR130.applyPermission(session, brand);
    } else {
      session.permissionChoice = store.aiPermission = stalePermission ? "请选择权限" : savedMode?.name || modes(brand)[0]?.name || "逐次确认";
    }
    const native = reviewId(brand) ? nativeCatalog(brand, session.cr138)[0] : null;
    const model = native?.models.find(candidate => candidate.modelId === defaults?.model);
    session.modelChoice = D.ai.modelCatalog.current = staleModel ? { provider: translate(brand), model: "", level: "—" }
      : model ? { provider: native.name, model: model.name, level: model.levels.includes(defaults?.effort) ? defaults.effort : model.levels[0] || "—" }
        : CR130.resolveModel(null);
  }

  function stopTurn(session) {
    const state = session.cr138;
    if (!pendingPhases.has(state.phase)) return;
    const attempt = ++state.attempt;
    state.phase = "stopping";
    for (const message of session.messages) {
      if (message.role === "cr138-event" && !message.outcome) message.outcome = "stopped";
    }
    update(session);
    if (state.brand === "dsh") setTimeout(() => {
      if (attempt !== state.attempt) return;
      state.phase = "closing";
      update(session);
    }, 700);
    setTimeout(() => {
      if (attempt !== state.attempt) return;
      state.phase = "stopped";
      session.status = "read";
      update(session);
    }, state.brand === "dsh" ? 2300 : 800);
  }

  function update(session) {
    if (session === AIPanel.activeSession() && scope()) UI.render();
  }

  function restoreHistory(session) {
    const state = session.cr138;
    if (state.brand === "dsh") return;
    if (state.scene !== "mimo-replay" && state.scene !== "kimi-resume") return;
    // 合成恢复数据包含本地已有的消息。按原生身份合并，避免出现第二份旧消息或工具卡。
    const history = baseMessages();
    if (state.scene === "kimi-resume") history.reverse();
    const known = new Set(session.messages.map(message => message.demoNativeMessageId).filter(Boolean));
    for (const message of history) {
      if (known.has(message.demoNativeMessageId)) continue;
      append(session, message);
      known.add(message.demoNativeMessageId);
    }
  }

  function send(session) {
    const state = session.cr138;
    if (pendingPhases.has(state.phase)) { stopTurn(session); return; }
    if (blockedPhases.has(state.phase) || lockedPhases.has(state.phase) || state.scene === "retired") return;
    const text = store.aiInput.trim();
    if (!text) return;
    if (!readiness(state.brand, state).ready || !descriptor(state.brand)?.approval) {
      UI.toast("请先检查执行器的登录与就绪状态。草稿已保留。", "alert");
      return;
    }
    if (AIPanel.currentModel().available === false || !AIPanel.currentModel().name) {
      UI.toast("请先选择可用模型。草稿已保留。", "alert");
      return;
    }
    if (session.permissionChoice === "请选择权限" || (reviewId(state.brand) && state.brand !== "dsh" && !modes(state.brand).some(mode => mode.name === session.permissionChoice))) {
      UI.toast("请先选择会话权限。草稿已保留。", "alert");
      return;
    }
    const attempt = ++state.attempt;
    const resuming = ["resumable", "stopped"].includes(state.phase) && Boolean(state.nativeRef);
    const begin = () => {
      if (state.attempt !== attempt) return;
      state.phase = "running";
      state.startedAt = Date.now();
      state.sentInput = text;
      if (state.draft.trim() === text) state.draft = "";
      state.nativeRef ||= `${state.brand}-demo-${session.id}`;
      if (session === AIPanel.activeSession()) {
        if (store.aiInput.trim() === text) store.aiInput = "";
        store.aiStick = true;
      }
      append(session, { role: "user", text, time: "刚刚" });
      update(session);
      setTimeout(() => {
        if (state.attempt !== attempt) return;
        state.phase = "idle";
        session.status = "success";
        append(session, { role: "assistant", text: "我已整理本轮检查要点，历史中的验收记录仍可查看。" });
        update(session);
      }, 3200);
    };
    if (!resuming) { begin(); return; }
    state.phase = "recovering";
    update(session);
    setTimeout(() => {
      if (state.attempt !== attempt) return;
      if (state.scene === "resume-failed") {
        state.phase = "resumable";
        update(session);
        if (session === AIPanel.activeSession()) UI.toast("暂时无法继续此会话。草稿已保留，可稍后重试或新建会话。", "alert");
        return;
      }
      restoreHistory(session);
      begin();
    }, 1100);
  }

  function activeStatus(state) {
    switch (state.phase) {
      case "running": return AIPanel.workingRow();
      case "stopping": return statusRow("正在停止", "本轮已停止接受新操作，正在等待执行器确认。");
      case "closing": return statusRow("当前活动已取消", "仍在等待后台活动结束，确认后才可继续发送。");
      case "stopped": return statusRow("已停止", "原有对话已保留，可继续输入。", "done");
      case "recovering": return statusRow("正在继续此会话", "历史和草稿将保留。");
      case "stop-unknown": return statusRow("无法确认已停止", "当前会话暂时不能继续发送。草稿和历史已保留。", "warn", action("查看继续方式", "new-thread"));
      case "submission-unknown": return statusRow("无法确认输入是否已提交", "旧输入可能已执行。当前会话暂时不能继续发送，草稿和历史已保留。", "warn", action("查看继续方式", "new-thread"));
      default: return "";
    }
  }

  function reviewControls(state) {
    return `<div class="c138-review-tools" aria-label="设计演示控件">
      <label for="cr138-chat-scenario">演示场景</label><select id="cr138-chat-scenario" data-cr138-chat-scenario>
        ${Object.entries(scenes).map(([key, [label]]) => `<option value="${key}" ${state.scene === key ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>
      ${blockedPhases.has(state.phase) ? action("模拟重新打开会话", "simulate-reopen", "ghost") : ""}</div>`;
  }

  function readiness(id, state) {
    if (state?.brand === id) {
      if (state.scene === "unauthenticated") return { ready: false, status: "需要登录", reason: "请先在 CLI 管理检查平台模型与工具配置。" };
      if (state.scene === "empty-model") return { ready: false, status: "无可用模型", reason: "检查当前执行器的模型配置。" };
    }
    return readRuntime(id);
  }

  function adjustSend(state = current()) {
    const sendButton = layout()?.querySelector(".ai-send");
    if (!state || !sendButton) return;
    const stop = pendingPhases.has(state.phase);
    const disabled = !stop && (lockedPhases.has(state.phase) || blockedPhases.has(state.phase) || state.scene === "retired" || !store.aiInput.trim());
    const label = stop ? "停止" : "发送";
    sendButton.disabled = disabled;
    sendButton.title = blockedPhases.has(state.phase) ? "当前会话暂时不能继续发送" : lockedPhases.has(state.phase) && !stop ? "正在确认停止" : label;
    sendButton.setAttribute("aria-label", label);
    if (stop) sendButton.dataset.cr138ChatAct = "stop";
    else delete sendButton.dataset.cr138ChatAct;
    sendButton.innerHTML = icon(stop ? "stop" : "arrowUp", "ico-18");
  }

  const statLine = (label, content) => `<div><span>${esc(label)}</span><b>${esc(content)}</b></div>`;
  function renderStats(host, state) {
    const usage = state.usage;
    const button = host.querySelector('.ai-stat-wrap > [data-stat="tokens"]');
    const rows = button?.parentElement.querySelector(".stat-rows");
    const statTitle = button?.parentElement.querySelector(".pop-h .caption");
    if (usage && rows) {
      statTitle.textContent = "仅部分上报";
      rows.insertAdjacentHTML("afterbegin", statLine("本轮已知用量", `${nfmt(usage.partial)} tok · 覆盖不完整`));
    }
    const contextRows = host.querySelector('.ai-stat-wrap > [data-stat="context"]')?.parentElement.querySelector(".stat-rows");
    if (usage && contextRows) contextRows.insertAdjacentHTML("afterbegin", statLine("当前窗口用量", `${nfmt(usage.contextUsed)} / ${nfmt(usage.contextLimit)} tok`));
    const general = host.querySelector('.ai-stat-wrap > [data-stat="session"]')?.parentElement.querySelector(".stat-rows");
    if (general) general.insertAdjacentHTML("beforeend", statLine("会话累计费用", usage?.cost || "未上报"));
  }

  function constrainShortcuts(host, state) {
    const commands = host.querySelector('[data-chat-overlay="/"] .ai-menu-list');
    if (commands) commands.innerHTML = '<div class="ai-menu-group">当前执行器暂无可用的工作台指令。</div>';
    host.querySelectorAll('#ai-menu [data-kind="command"], #ai-menu [data-act="ai-search-grant"], #ai-menu [data-text="/goal "]').forEach(button => {
      button.disabled = true;
      button.title = "当前执行器暂不支持该工作台操作";
    });
    if (state.brand === "dsh") {
      const shortcut = host.querySelector('#ai-menu [data-act="ai-permission"]');
      if (shortcut) shortcut.disabled = true;
    }
  }

  function decorate(state) {
    const host = layout();
    if (!host || host.dataset.cr138Chat) return;
    host.dataset.cr138Chat = "UI-CR139-v1";
    host.dataset.cr138ChatPhase = state.phase;
    const header = host.querySelector(".wb-ch");
    if (header && !header.querySelector('[data-act="ai-new"]')) {
      header.insertAdjacentHTML("beforeend", `<button type="button" class="icon-btn" data-act="ai-new" title="新会话" aria-label="新会话">${icon("plus", "ico-14")}</button>`);
    }
    // 演示切换与产品表面分层，普通工作台布局、侧栏和用户控件仍由原型主体渲染。
    host.querySelector(".wb-ch, .ai-top")?.insertAdjacentHTML("afterend", reviewControls(state));
    const messages = scrollSelectors.map(selector => host.querySelector(selector)).find(Boolean);
    // ai.js 的侧栏渲染闭包保存原 message；只替换本轮设计定义的专属消息，不重建正文和输入。
    if (messages?.matches("#ai-scroll")) {
      AIPanel.activeSession().messages.forEach((message, index) => {
        const result = demoMessage(message, index);
        const element = result && messages.querySelector(`[data-ai-message-index="${index}"]`);
        if (element) element.outerHTML = result;
      });
    }
    messages?.insertAdjacentHTML("beforeend", activeStatus(state));
    if (messages && store.aiStick !== false) messages.scrollTop = messages.scrollHeight;
    if (reviewId(state.brand)) {
      constrainShortcuts(host, state);
      const model = AIPanel.currentModel();
      const trigger = host.querySelector("#ai-anchor-model");
      if (model.available === false && trigger) {
        trigger.querySelector(".ai-model-name").textContent = "未配置（不可用）";
        trigger.querySelector(".ai-model-effort").hidden = true;
      }
      const popup = host.querySelector("#ai-popup-model");
      if (popup && !nativeCatalog(state.brand, state).length) {
        const empty = popup.querySelector(".model-list .empty p");
        if (empty) empty.textContent = readiness(state.brand, state).reason || "检查此执行器的模型配置。";
      }
      if (state.brand === "dsh") {
        const permission = host.querySelector("#ai-anchor-perm");
        if (permission) permission.title = "DSH 在工具请求时逐次确认";
      }
      const runtime = host.querySelector("#ai-anchor-cli");
      if (runtime) {
        runtime.innerHTML = cliLogo(state.brand, 16);
        const label = `切换运行时：${translate(state.brand)}`;
        runtime.setAttribute("aria-label", label);
        if (!runtime.disabled) runtime.title = label;
      }
      const status = readiness(state.brand, state);
      if (!status.ready && !lockedPhases.has(state.phase)) {
        const go = action("打开 CLI 设置", "settings", "ghost", `data-id="${state.brand}"`);
        host.querySelector(".ai-composer")?.insertAdjacentHTML("beforebegin", `<div class="c138-preflight" role="status"><span><b>${esc(status.status)}</b> ${esc(status.reason)}</span>${go}</div>`);
      }
    }
    if (reviewId(state.brand)) adjustSend(state);
    renderStats(host, state);
    window.AIAnchors?.reposition();
  }

  function runnerMarkup(modelState) {
    const fragment = document.createElement("template");
    fragment.innerHTML = original.runnerPopup();
    for (const old of fragment.content.querySelectorAll('[data-act="ai-cli-set"]')) {
      if (reviewId(old.dataset.id) || old.dataset.id === "zcode") old.remove();
    }
    const separator = fragment.content.querySelector(".menu-sep");
    for (const [id, name] of Object.entries(brands)) {
      const status = readiness(id, modelState);
      const selected = modelState.brand === id;
      const detail = status.ready ? status.version || "可用于会话" : status.status;
      separator?.insertAdjacentHTML("beforebegin", `<button type="button" class="menu-item ${selected ? "on" : ""}" data-act="ai-cli-set" data-id="${id}" ${!status.ready ? 'disabled aria-disabled="true"' : ""}>${cliLogo(id, 20)}<span class="mi-main"><b>${name}</b><span>${esc(detail)}</span></span>${selected ? `<span class="check">${icon("check", "ico-14")}</span>` : ""}</button>`);
    }
    return fragment.innerHTML;
  }

  function chooseRuntime(id) {
    const state = current();
    if (!state) { original.selectRuntime(id); return; }
    if (lockedPhases.has(state.phase)) return;
    const session = AIPanel.activeSession();
    if (state.brand === id) { store.aiPop = null; UI.render(); return; }
    if (session.messages.length || blockedPhases.has(state.phase)) {
      UI.toast("已有消息的会话保留原运行时。请新建会话以切换。", "warn");
      return;
    }
    if (reviewId(id) && !readiness(id, state).ready) return;
    state.scene = "default";
    setSnapshot(session, id);
    store.aiPop = null;
    UI.render();
  }

  function initializeNewSession({ brand = platform, draft = "" } = {}) {
    const currentSession = AIPanel.activeSession();
    const session = seed("default");
    const state = session.cr138;
    if (currentSession?.cr138) currentSession.cr138.draft = store.aiInput;
    AIPanel.selectCodeSession(session);
    if (brand === platform) CR130.startSession(session);
    else setSnapshot(session, brand);
    state.seen = true;
    state.draft = draft;
    store.aiInput = draft;
    store.aiPop = null;
    store.aiMenu = null;
    store.aiTop = null;
    UI.render();
    document.getElementById("ai-input")?.focus({ preventScroll: true });
    return session;
  }

  function newThreadDialog(state) {
    const submitted = state.phase === "submission-unknown";
    const body = `<p class="c138-modal-text">${submitted ? "原输入可能已经执行。再次发送可能重复操作或产生额外费用。" : "无法确认旧会话是否已结束。新会话不会继续旧会话的运行。"} 原会话的历史和草稿仍可查看。</p>
      ${submitted ? `<div class="c138-sent-preview"><b>可能已提交的输入</b><pre>${esc(state.sentInput || "未记录")}</pre></div>` : ""}`;
    const footer = action("取消", "new-thread-cancel") + action("新建并保留草稿", "new-thread-keep") + (submitted && state.sentInput ? action("新建并重发此输入", "new-thread-resend", "primary") : "");
    UI.openDialog(UI.dlgShell("新建会话", `使用 ${translate(state.brand)} 开始新的对话。`, body, footer, "modal-sm c138-fresh-dialog"));
  }

  function answerRequest(session, what, index) {
    const state = session.cr138;
    const request = session.messages[index];
    if (!request || request.role !== "cr138-event" || request.outcome || !descriptor(state.brand)?.approval) return;
    const consent = what === "allow" || what === "deny";
    if (consent) {
      if (state.phase !== "approval" || request.eventType !== "approval") return;
      request.outcome = what === "allow" ? "allowed" : "denied";
      if (what === "allow") append(session, { role: "assistant", blocks: [{ type: "tool", toolId: "cr138-approval-update", name: "fs.write", status: "完成", args: { path: "docs/acceptance/booking.md" }, result: "已记录演示验收结论。" }] });
    } else {
      if (state.phase !== "question" || request.eventType !== "question" || !descriptor(state.brand)?.question) return;
      if (what === "answer" && request.choice == null) return;
      request.outcome = what === "answer" ? "answered" : "dismissed";
    }
    state.phase = "idle";
    session.status = "success";
    UI.render();
  }

  function applyHooks() {
    original.runnerPopup = CR069.runnerPopup;
    original.selectRuntime = CR069.selectRuntime;
    original.message = AIPanel.message;
    original.afterRender = AIPanel.afterRender;
    original.sync = AIPanel.syncRequestState;
    original.newSession = AIPanel.newSession;
    original.send = AIPanel.send;
    original.inputChanged = AIPanel.inputChanged;
    const modelSource = Object.getOwnPropertyDescriptor(D.ai.modelCatalog, "providers");
    const permissionSource = Object.getOwnPropertyDescriptor(D.ai, "permissions");
    let originalStats = D.ai.stats;
    let synced = null;
    let ownBusy = false;
    Object.defineProperty(D.ai.modelCatalog, "providers", { configurable: true, get() {
      const state = current();
      return state && reviewId(state.brand) ? nativeCatalog(state.brand, state) : modelSource.get.call(this);
    } });
    Object.defineProperty(D.ai, "permissions", { configurable: true, get() {
      const state = current();
      return state && reviewId(state.brand) ? modes(state.brand) : permissionSource.get.call(this);
    } });
    for (const key of ["subagents", "background"]) {
      let source = D.ai[key];
      Object.defineProperty(D.ai, key, { configurable: true, get() {
        const state = current();
        return state && reviewId(state.brand) ? [] : source;
      }, set(value) { source = value; } });
    }
    Object.defineProperty(D.ai, "stats", { configurable: true, get() {
      const state = current();
      if (!state || !reviewId(state.brand)) return originalStats;
      const usage = state.usage;
      const rounds = usage?.rounds ?? AIPanel.activeSession().messages.filter(message => message.role === "user").length;
      return { simulated: true, rounds: rounds || null, steps: usage?.steps, tokens: { partial: usage?.partial, output: usage?.output },
        context: { used: usage ? `${Math.round(usage.contextUsed / usage.contextLimit * 100)}%` : undefined, detail: usage ? "当前窗口占用" : undefined } };
    }, set(value) { originalStats = value; } });
    CR069.runnerPopup = () => current() ? runnerMarkup(current()) : original.runnerPopup();
    CR069.selectRuntime = chooseRuntime;
    AIPanel.message = function (message, index, ...args) {
      return (current() && demoMessage(message, index)) || original.message(message, index, ...args);
    };
    AIPanel.syncRequestState = function () {
      if (ownBusy) store.aiRuntimeBusy = false;
      original.sync();
      const state = current();
      if (state && synced !== state && state.seen) store.aiInput = state.draft;
      synced = state;
      ownBusy = Boolean(state && lockedPhases.has(state.phase));
      if (ownBusy) store.aiRuntimeBusy = true;
    };
    AIPanel.afterRender = function () {
      original.afterRender();
      const state = current();
      if (state) decorate(state);
    };
    AIPanel.newSession = function (feature) {
      if (scope() && !feature) return initializeNewSession();
      return original.newSession(feature);
    };
    AIPanel.inputChanged = function (input, composing) {
      const state = current();
      if (state) state.draft = input.value;
      original.inputChanged(input, composing);
      if (state && reviewId(state.brand)) adjustSend(state);
    };
    AIPanel.send = () => {
      const state = current();
      if (state && reviewId(state.brand)) return send(AIPanel.activeSession());
      return original.send();
    };
  }

  function installEvents() {
    document.addEventListener("change", event => {
      const target = event.target;
      if (target.matches("[data-cr138-chat-scenario]")) { attachScene(target.value); return; }
      if (!target.matches('[data-cr138-request="question"] input[type="radio"]')) return;
      const answer = target.closest("[data-cr138-request]").querySelector('[data-cr138-chat-act="answer"]');
      const request = AIPanel.activeSession()?.messages[Number(answer?.dataset.index)];
      if (request?.eventType !== "question" || request.outcome) return;
      request.choice = Number(target.value);
      answer.disabled = false;
    });
    document.addEventListener("keydown", event => {
      if (event.target.id !== "ai-input" || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      const state = current();
      if (!state || !reviewId(state.brand) || (!lockedPhases.has(state.phase) && !blockedPhases.has(state.phase))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    document.addEventListener("click", click => {
      const button = click.target.closest?.("[data-cr138-chat-act]");
      if (!button || !current()) return;
      click.preventDefault();
      click.stopImmediatePropagation();
      const name = button.dataset.cr138ChatAct;
      const session = AIPanel.activeSession();
      const state = session.cr138;
      if (name === "error-details") {
        const details = document.getElementById(button.getAttribute("aria-controls"));
        details.hidden = !details.hidden;
        button.setAttribute("aria-expanded", String(!details.hidden));
        button.setAttribute("aria-label", details.hidden ? "查看错误详情" : "收起错误详情");
      } else if (name === "stop") stopTurn(session);
      else if (["allow", "deny", "answer", "dismiss-question"].includes(name)) answerRequest(session, name, Number(button.dataset.index));
      else if (name === "new-thread" && blockedPhases.has(state.phase)) newThreadDialog(state);
      else if (name === "new-thread-cancel") UI.closeDialog();
      else if ((name === "new-thread-keep" || name === "new-thread-resend") && blockedPhases.has(state.phase)) {
        if (name === "new-thread-resend" && (state.phase !== "submission-unknown" || !state.sentInput)) return;
        const resend = name === "new-thread-resend";
        const draft = resend ? state.sentInput : store.aiInput;
        UI.closeDialog();
        const next = initializeNewSession({ brand: state.brand, draft });
        if (resend) send(next);
      } else if (name === "simulate-reopen") {
        const prior = D.ai.sessions.find(item => item !== session && item.projectId === projectId);
        if (prior) AIPanel.switchSession(prior.id);
        session.cr138 = structuredClone(state);
        AIPanel.switchSession(session.id);
        UI.toast("已重新打开原会话，历史和草稿已保留。");
      } else if (name === "settings") {
        if (state.scene === "unauthenticated") CR139Settings?.useFixture(button.dataset.id, "auth");
        if (state.scene === "empty-model") CR139Settings?.useFixture(button.dataset.id, "empty");
        CR139Settings?.open("cli", button.dataset.id);
      }
    }, true);
    window.addEventListener("cr138-executor-change", event => {
      const state = current();
      if (state?.brand !== event.detail.id) return;
      if (readRuntime(state.brand).ready && ["unauthenticated", "empty-model"].includes(state.scene)) {
        state.scene = "default";
        if (!AIPanel.activeSession().messages.length) setSnapshot(AIPanel.activeSession(), state.brand);
      }
      UI.render();
    });
  }

  function open(scenario = "default") {
    const theme = query.get("theme");
    if (theme === "light" || theme === "dark") {
      store.theme = theme;
      document.documentElement.dataset.theme = theme;
    }
    if (!installed) {
      installed = true;
      if ((!query.has("panel") || query.get("panel") === "chat") && !document.querySelector('#dialog[open]')) {
        Object.keys(brands).forEach(id => window.CR139Settings?.useFixture(id, "ready"));
      }
      applyHooks();
      installEvents();
    }
    const project = D.projects.find(item => item.id === projectId);
    if (!project) return;
    UI.openWindow("project", project.id, project.name);
    store.projectTab = "workbench";
    attachScene(scenario);
  }

  if (query.get("panel") === "chat") {
    document.addEventListener("DOMContentLoaded", () => {
      if (!installed) open(query.get("scenario") || "default");
    }, { once: true });
  }
  return { open, scenes: Object.keys(scenes) };
})();
