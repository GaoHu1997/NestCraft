/* UI-CR139-v1：SDK 与 CLI 设置设计。实例、模型、任务及日志均为合成夹具。 */
(() => {
  "use strict";
  const params = new URLSearchParams(location.search);
  if (params.get("demo") !== "cli-integration") return;

  const { store, esc, icon } = UI;
  const sdk = window.CR085Sdk;
  const baseContent = sdk.content;
  const dshVersion = "0.2.2-rc.5";
  const registryPackage = "@deepseek-ai/dsh";
  const effortNames = { low: "低", medium: "中", high: "高" };
  const model = (id, name, levels = []) => ({ id, name, efforts: levels.map(id => ({ id, name: effortNames[id] })) });
  const approvalMode = (id, name, description) => ({ id, name, description, desc: description, enabled: true });
  const profiles = {
    mimo: {
      name: "MiMo Code", bin: "mimo.exe", version: "0.1.18", doc: "https://github.com/XiaomiMiMo/MiMo-Code#readme",
      profile: "官方 CLI 配置", source: "官方手动安装", models: [model("mimo-chat", "MiMo 对话模型", ["low", "high"]), model("mimo-fast", "MiMo 快速模型")],
      permissions: [approvalMode("build", "逐次审批", "原生执行模式。需要授权的操作由你逐次批准。")],
      authHint: "在官方终端执行 mimo auth login，完成登录后回这里重新检测。",
      providerHint: "检查 MiMo Code 当前登录账户的模型权限。"
    },
    zcode: {
      name: "ZCode", bin: "zcode.exe", version: "0.1.0", doc: "https://github.com/zai-org/ZCode#readme",
      profile: "工作台受管配置", source: "官方手动安装", models: [model("zcode-chat", "ZCode 对话模型", ["medium", "high"]), model("zcode-fast", "ZCode 快速模型")],
      permissions: [approvalMode("build", "逐次审批", "原生执行模式。需要授权的操作由你逐次批准。")],
      authHint: "检查模型管理中该模型关联的端点和凭据，保存后重新检测。",
      providerHint: "在模型管理补充模型的 API 地址和有效凭据。"
    },
    dsh: {
      name: "DSH", bin: "dsh.cmd", version: dshVersion, profile: "acp", source: registryPackage,
      models: [model("dsh-chat", "DeepSeek 对话模型", ["medium", "high"]), model("dsh-fast", "DeepSeek 快速模型")],
      permissions: [], authHint: "本地连接已通过。检查当前 DSH 配置关联的模型凭据，完成后重新检测。",
      providerHint: "为当前 ACP 配置关联有可用凭据的模型。"
    }
  };
  const keys = Object.keys(profiles);
  const hasProfile = id => Object.hasOwn(profiles, id);
  const defaultFixture = { mimo: "missing", zcode: "auth", dsh: "missing" };
  const entries = {};
  const locks = {};
  const failures = {};
  // 折叠状态键与存量的内置 dsh 子代理隔离，执行器仍使用稳定目录 ID。
  const panelKey = id => `cr138:${id}`;
  const knownPath = id => `C:\\Demo Tools\\${profiles[id].name}\\${profiles[id].bin}`;
  const labelVersion = v => v ? `v${v}` : "版本未知";
  const tag = (text, kind = "gray") => `<span class="tag ${kind}">${esc(text)}</span>`;
  const note = (text, error = false) => text ? `<p class="s85-feedback${error ? " error" : ""}" role="${error ? "alert" : "status"}">${esc(text)}</p>` : "";
  const attrs = (action, id = "") => `data-cr138-settings-action="${action}" data-id="${id}" data-cr138-focus="${action}:${id}"`;
  const button = (text, action, id, classes = "", disabled = false) => `<button type="button" class="btn sm ${classes}" ${attrs(action, id)}${disabled ? " disabled" : ""}>${text}</button>`;
  const logo = id => `<span class="s85-logo c138-settings-icon">${icon(id === "dsh" ? "box" : "terminal", "ico-16")}</span>`;
  const option = (value, name, current, disabled = false) => `<option value="${esc(value)}"${current === value ? " selected" : ""}${disabled ? " disabled" : ""}>${esc(name)}</option>`;

  function capabilities(id) {
    const instance = entries[id];
    const profile = profiles[id];
    if (!profile || !instance) return null;
    const verified = instance.adapter === "verified";
    return {
      models: verified && instance.modelsAvailable ? profile.models : [],
      permissions: verified && instance.permissionAvailable ? profile.permissions : [],
      approval: verified && instance.approvalAvailable,
      question: verified && instance.approvalAvailable && id === "zcode",
      defaults: { model: instance.saved.model, effort: instance.saved.effort, permission: instance.saved.permission },
      profile: profile.profile
    };
  }

  function projection(id) {
    const entry = entries[id];
    if (!entry) return null;
    const cap = capabilities(id);
    const reasons = [
      ["missing", entry.install === "missing", "未安装", "先在 SDK 管理安装或检测此执行器。"],
      ["invalid-path", entry.install === "invalid", "路径无效", "未找到可用入口，请核对可执行文件路径。"],
      ["unverified", entry.install === "pending", "待检测", "路径已保存，重新检测以确认入口和会话连接。"],
      ["unknown-version", !entry.version, "版本未知", "已找到入口，尚未识别版本。"],
      ["unsupported", entry.adapter === "unsupported", "版本不支持", "当前版本不支持普通会话。请安装兼容版本并重新检测。"],
      ["unverified", entry.adapter !== "verified", "待检测", "先检测会话连接，再核对模型和权限。"],
      ["auth", entry.auth !== "ready", "需要认证", profiles[id].authHint],
      ["provider", entry.provider !== "ready", "需要配置模型", profiles[id].providerHint],
      ["empty", !cap.models.length, "无可用模型", "没有与此执行器兼容的已启用模型。请检查模型管理。"],
      ["invalid-model", !cap.models.some(m => m.id === entry.saved.model), "模型已失效", "已保存模型已不可用，请选择可用模型。"],
      ["permission", !cap.approval || (id !== "dsh" && !cap.permissions.some(p => p.id === entry.saved.permission)), "权限不可用", "此实例当前无法兑现所选权限。"],
      ["disabled", !entry.enabled, "已停用", "在 CLI 管理启用后可用于普通会话。"]
    ];
    const [reasonCode, , status, reason] = reasons.find(item => item[1]) || ["", false, "可用于会话", ""];
    return { id, name: profiles[id].name, enabled: entry.enabled, ready: !reasonCode, reasonCode, reason, status,
      installed: entry.install === "detected", version: entry.version, busy: Boolean(locks[id]), fixture: entry.fixture };
  }

  function loadFixture(id, key) {
    const def = profiles[id];
    const exists = !["missing", "node-low"].includes(key);
    const saved = {
      path: exists ? knownPath(id) : "", model: key === "invalid-model" ? "retired-model" : def.models[0].id,
      effort: exists ? def.models[0].efforts[0]?.id || "" : "", permission: def.permissions[0]?.id || ""
    };
    const instance = {
      fixture: key, enabled: exists && key !== "disabled", install: exists ? "detected" : "missing",
      version: exists ? def.version : "", adapter: exists ? "verified" : "unverified", auth: exists ? "ready" : "unknown",
      provider: exists ? "ready" : "unknown", modelsAvailable: !["empty", "missing", "node-low"].includes(key),
      approvalAvailable: key !== "permission", permissionAvailable: key !== "permission", saved, draft: { ...saved },
      node: key === "node-low" ? "24.8.0" : "24.9.0", managed: id === "dsh" && exists && key !== "external",
      channel: id === "dsh" ? (exists ? "preview" : "stable") : "manual", target: id === "dsh" && exists ? dshVersion : "",
      details: false, feedback: null, running: key === "running", checked: exists ? "上次检测 · 演示" : "尚未检测"
    };
    switch (key) {
      case "auth": instance.auth = "required"; break;
      case "provider": instance.provider = "unconfigured"; break;
      case "invalid-path": instance.install = "invalid"; instance.version = ""; saved.path = "C:\\Demo Tools\\未找到\\cli.exe"; break;
      case "unknown-version": instance.version = ""; instance.adapter = "unverified"; break;
      case "unsupported": instance.version = "0.0.1"; instance.adapter = "unsupported"; break;
      case "update": instance.version = id === "dsh" ? "0.2.2-rc.4" : "0.0.1"; instance.adapter = "unsupported"; break;
    }
    instance.draft = { ...saved };
    entries[id] = instance;
  }

  const fixtureKeys = new Set(["ready", "missing", "auth", "provider", "unsupported", "empty", "invalid-model", "invalid-path",
    "unknown-version", "permission", "disabled", "update", "node-low", "external", "running"]);
  function emit(id) { window.dispatchEvent(new CustomEvent("cr138-executor-change", { detail: { id } })); }
  function useFixture(id, key) {
    if (!hasProfile(id) || !fixtureKeys.has(key) || locks[id]) return false;
    loadFixture(id, key);
    emit(id);
    redraw();
    return true;
  }
  for (const id of keys) loadFixture(id, defaultFixture[id]);

  function renderSdk(id) {
    const def = profiles[id], entry = entries[id], state = projection(id), task = locks[id];
    const open = store.sdkOpen === panelKey(id);
    const manual = id !== "dsh";
    const installed = entry.install === "detected";
    const update = !manual && installed && !!entry.version && entry.version !== dshVersion && entry.managed;
    const versionText = update ? `${labelVersion(entry.version)} → ${labelVersion(dshVersion)}` : installed ? labelVersion(entry.version) : "";
    const status = task ? `<span class="s85-loading" role="status">${esc(task.progress)}</span>`
      : update ? tag("有新版本", "amber") : !installed ? tag(state.status) : !entry.enabled ? tag("已停用") : "";
    const detail = manual ? `<div class="c138-settings-options"><div><b>安装渠道</b><p>从官方渠道安装后，返回检测可执行文件。</p></div>
      <a class="btn sm" href="${esc(def.doc)}" target="_blank" rel="noopener noreferrer">官方安装说明${icon("external", "ico-14")}</a></div>
      <div class="s85-sdk-actions">${button(`${icon("refresh", "ico-14")}重新检测`, "detect", id, "", !!task)}${button("配置路径", "open-cli", id)}</div>`
      : renderDshActions(entry, !!task);
    return `<article class="s85-sdk-card" data-cr138-sdk="${id}">
      <button type="button" class="s85-sdk-head" ${attrs("expand-sdk", id)} aria-expanded="${open}" aria-controls="c138-sdk-body-${id}">
        ${logo(id)}<span class="s85-heading-copy"><b>${def.name}</b><span${manual ? "" : ' class="mono"'}>${esc(def.source)}</span></span>
        <span class="s85-sdk-status">${status}${!manual && (entry.channel === "preview" || installed) ? tag("预发布", "amber") : ""}
        ${versionText ? `<span class="mono s85-version">${esc(versionText)}</span>` : ""}</span>${icon(open ? "chevronUp" : "chevronDown", "ico-14")}
      </button>
      ${open ? `<div class="s85-sdk-body" id="c138-sdk-body-${id}">${detail}
        <div class="s85-field"><div class="c138-path-label" id="c138-path-label-${id}">安装路径</div><div class="s85-path mono" aria-labelledby="c138-path-label-${id}" tabindex="0" data-cr138-scroll="path:${id}">${esc(entry.saved.path || "未检测到入口")}</div></div>
        <p class="s85-status" data-cr138-check="${id}">${esc(entry.checked)}</p>
        ${task ? `<div class="s85-sdk-actions">${button("取消操作", "cancel-task", id)}</div>` : ""}${note(entry.feedback?.text, entry.feedback?.error)}
      </div>` : ""}
    </article>`;
  }

  function renderDshActions(entry, busy) {
    const preview = entry.channel === "preview";
    const installed = entry.install === "detected";
    const same = installed && entry.target === entry.version;
    const nodeOk = entry.node === "24.9.0";
    const locked = installed && (entry.running || !entry.managed);
    const disabled = busy || !preview || !entry.target || same || locked || !nodeOk;
    const label = same ? `当前版本 v${entry.version}` : `${installed ? "升级到" : "安装到"} v${dshVersion}`;
    return `<div class="s85-model-grid">
      <div class="s85-field"><label for="c138-dsh-channel">版本通道</label><select id="c138-dsh-channel" class="select" ${attrs("channel", "dsh")}${busy ? " disabled" : ""}>
        ${option("stable", "稳定版", entry.channel)}${option("preview", "预发布版", entry.channel)}</select></div>
      <div class="s85-field"><label for="c138-dsh-version">目标版本</label><select id="c138-dsh-version" class="select" ${attrs("version", "dsh")}${busy || !preview ? " disabled" : ""}>
        ${preview ? option(dshVersion, `v${dshVersion}（预发布）`, entry.target) : option("", "暂无兼容稳定版", "")}</select></div>
      </div><p class="s85-status">Node.js ${esc(entry.node)} · 要求 ≥ 24.9.0</p>
      ${note(!nodeOk ? "请更新 Node.js 后重新检测。" : entry.running ? "此实例有会话正在运行，结束后可更新或卸载。" : installed && !entry.managed ? "此实例由外部安装，请通过原安装方式管理。" : "", !nodeOk)}
      <div class="s85-sdk-actions">${preview && (!installed || entry.managed) ? button(esc(label), "install", "dsh", "primary", disabled) : ""}
        ${button(`${icon("refresh", "ico-14")}刷新`, "detect", "dsh", "", busy)}
        ${installed && entry.managed ? button("卸载", "uninstall-ask", "dsh", "danger", busy || entry.running) : ""}</div>`;
  }

  const dirty = entry => Object.keys(entry.saved).some(key => entry.saved[key] !== entry.draft[key]);
  function renderCli(id) {
    const def = profiles[id], entry = entries[id], state = projection(id);
    const open = store.cliOpen === panelKey(id);
    const canEnable = state.installed && !!entry.version && entry.adapter === "verified";
    const showStatus = tag(state.status, state.ready ? "blue" : state.installed && !["disabled", "unsupported"].includes(state.reasonCode) ? "amber" : "gray");
    return `<article class="s85-cli-card c138-cli-card" data-cr138-cli="${id}"><div class="s85-cli-head">
      <button type="button" class="s85-cli-heading" ${attrs("expand-cli", id)} aria-expanded="${open}" aria-controls="c138-cli-body-${id}">
        ${logo(id)}<span class="s85-heading-copy"><b>${def.name}</b><span>${esc(entry.version ? labelVersion(entry.version) : id === "dsh" ? "预发布渠道" : def.source)}</span></span>
      </button>${showStatus}<button type="button" class="switch" ${attrs("toggle-cli", id)} role="switch" aria-label="启用 ${def.name} 普通会话" aria-checked="${entry.enabled}"${state.busy || !canEnable && !entry.enabled ? " disabled" : ""}></button>
      <button type="button" class="icon-btn" ${attrs("expand-cli", id)} data-cr138-chevron aria-expanded="${open}" aria-controls="c138-cli-body-${id}" aria-label="${open ? "收起" : "展开"} ${def.name}">${icon(open ? "chevronUp" : "chevronDown", "ico-14")}</button>
    </div>${open ? renderCliFields(id) : ""}</article>`;
  }

  function renderCliFields(id) {
    const def = profiles[id], entry = entries[id], state = projection(id), { draft } = entry, cap = capabilities(id);
    const hasEdits = dirty(entry), selectedModel = cap.models.find(item => item.id === draft.model), selectedMode = cap.permissions.find(item => item.id === draft.permission);
    const invalidModel = !!cap.models.length && !!draft.model && !selectedModel;
    const invalidPermission = !!cap.permissions.length && !selectedMode;
    const efforts = selectedModel?.efforts || [];
    return `<div class="s85-cli-body" id="c138-cli-body-${id}">
      ${note(state.reason)}
      <div class="s85-model-grid"><div class="s85-field"><label for="c138-cli-model-${id}">默认模型</label>
        <select id="c138-cli-model-${id}" class="select" ${attrs("model", id)} aria-invalid="${invalidModel}"${cap.models.length ? "" : " disabled"}>
        ${option("", cap.models.length ? "请选择模型" : "无可用模型", selectedModel ? draft.model : "")}
        ${cap.models.map(m => option(m.id, m.name, draft.model)).join("")}${invalidModel ? option(draft.model, "原模型不可用", draft.model, true) : ""}</select>
        ${invalidModel ? note("请选择此执行器可用的模型。", true) : ""}</div>
      <div class="s85-field"><label for="c138-cli-effort-${id}">思考等级</label>
        <select id="c138-cli-effort-${id}" class="select" ${attrs("effort", id)}${efforts.length ? "" : " disabled"}>
        ${option("", efforts.length ? "模型默认" : "无可选档位", draft.effort)}${efforts.map(e => option(e.id, e.name, draft.effort)).join("")}</select></div></div>
      ${id === "dsh" ? `<div class="s85-field c138-settings-options"><div><b>权限</b><p>${cap.approval ? "需要授权的工具操作会逐次询问。" : "审批能力尚未确认。"}</p></div></div>` :
        `<div class="s85-field"><label for="c138-cli-perm-${id}">权限模式</label><select id="c138-cli-perm-${id}" class="select" ${attrs("permission", id)} aria-invalid="${invalidPermission}"${cap.permissions.length ? "" : " disabled"}>
          ${cap.permissions.length ? cap.permissions.map(p => option(p.id, p.name, draft.permission)).join("") : option("", "无可用权限模式", "")}
          ${invalidPermission ? option(draft.permission, "原权限已失效", draft.permission, true) : ""}
        </select>${note(selectedMode?.description)}</div>`}
      <div class="s85-field"><label for="c138-cli-path-${id}">可执行文件路径</label><input id="c138-cli-path-${id}" class="input mono c138-settings-input" type="text" autocomplete="off" placeholder="${esc(knownPath(id))}" value="${esc(draft.path)}" ${attrs("path", id)}></div>
      <div class="c138-settings-options"><div><b>启动配置</b><p class="${id === "dsh" ? "mono" : ""}">${esc(def.profile)}</p></div>
        <div class="s85-sdk-actions">${button(`${icon("refresh", "ico-14")}重新检测`, "check-cli", id, "", state.busy)}
        ${state.busy ? button("取消操作", "cancel-task", id) : ""}</div>
      </div>${state.busy ? note(locks[id].progress) : ""}
      <details class="c138-settings-diagnostics" data-cr138-details="${id}"${entry.details ? " open" : ""}>
        <summary ${attrs("details", id)}>检测详情</summary>${renderDiagnostics(id)}</details>
      <div class="s85-cli-footer">${button("保存", "save", id, "primary", !hasEdits || state.busy)}${button("取消", "discard", id, "", !hasEdits)}<span class="s85-status" data-cr138-dirty="${id}">${hasEdits ? "未保存" : ""}</span></div>
      ${note(entry.feedback?.text, entry.feedback?.error)}
    </div>`;
  }

  function renderDiagnostics(id) {
    const def = profiles[id], entry = entries[id];
    const rows = [
      ["检测时间", entry.checked], ["安装入口", ({ detected: "已找到", invalid: "路径无效", missing: "未找到", pending: "待检测" })[entry.install]],
      ["版本", entry.version ? labelVersion(entry.version) : "尚未识别"], ["安装来源", id === "dsh" ? entry.managed ? "工作台管理" : entry.install === "detected" ? "外部安装" : "版本通道" : "用户安装"],
      ["会话连接", ({ verified: "通过（演示）", unsupported: "版本不支持", unverified: "尚未验证" })[entry.adapter]],
      ["会话协议", id === "zcode" ? "ZCode app-server" : "ACP"],
      [id === "dsh" ? "模型凭据" : "认证", ({ ready: "通过（演示）", required: "需要认证", unknown: "尚未检测" })[entry.auth]],
      ["模型配置", ({ ready: "已配置（演示）", unconfigured: "待配置", unknown: "尚未检测" })[entry.provider]],
      ["工具审批", entry.adapter === "verified" && entry.approvalAvailable ? "逐次询问" : "尚未确认"],
      ["会话范围", "普通 AI 会话"]
    ];
    if (id === "dsh") rows.splice(4, 0, ["Node.js", `${entry.node}（要求 ≥ 24.9.0）`], ["本地连接", entry.adapter === "verified" ? "通过（演示）" : "尚未验证"]);
    const hint = projection(id).reason;
    return `<div class="c138-settings-diag-scroll" data-cr138-scroll="diagnostics:${id}" tabindex="0" aria-label="${def.name} 检测详情"><dl>${rows.map(([title, text]) => `<div><dt>${title}</dt><dd>${esc(text)}</dd></div>`).join("")}</dl>
      ${hint ? `<p class="s85-status">${esc(hint)}</p>` : ""}
      ${["zcode", "dsh"].includes(id) && ["required", "unconfigured"].some(value => value === entry.auth || value === entry.provider) ? button("打开模型管理", "open-models", id) : ""}</div>`;
  }

  function render(content) {
    const template = document.createElement("template");
    template.innerHTML = content;
    const root = template.content.querySelector(".s85-content");
    if (!root) return content;
    root.dataset.cr138Settings = "UI-CR139-v1";
    const sdkList = root.querySelector(".s85-sdk-list");
    const cliList = root.querySelector(".s85-cli-list");
    if (sdkList) {
      sdkList.insertAdjacentHTML("beforeend", keys.map(renderSdk).join(""));
      const refreshAll = root.querySelector('[data-s85="refresh-all"]');
      refreshAll.removeAttribute("data-s85");
      refreshAll.dataset.cr138SettingsAction = "refresh-all";
      refreshAll.disabled = refreshAll.disabled || keys.some(id => Boolean(locks[id]));
    }
    if (cliList) cliList.insertAdjacentHTML("beforeend", keys.map(renderCli).join(""));
    return template.innerHTML;
  }
  sdk.content = tab => {
    const content = baseContent(tab);
    return tab === "cli" && content ? render(content) : content;
  };

  function redraw() {
    const scroll = document.querySelector(".set-scroll");
    if (!scroll?.querySelector("[data-cr138-settings]")) return;
    const current = document.activeElement;
    const matches = '[data-cr138-scroll], [data-s85-scroll]';
    const keyOf = el => el.dataset.cr138Scroll || el.dataset.s85Scroll;
    const captured = new Map([...scroll.querySelectorAll(matches)].map(el => [keyOf(el), [el.scrollTop, el.scrollLeft]]));
    const focus = current?.dataset?.cr138Focus || current?.dataset?.s85Focus;
    const byChevron = current?.hasAttribute?.("data-cr138-chevron");
    const selection = typeof current?.selectionStart === "number" ? [current.selectionStart, current.selectionEnd, current.selectionDirection] : null;
    const before = [scroll.scrollTop, scroll.scrollLeft];
    Screens.refreshSettings();
    [scroll.scrollTop, scroll.scrollLeft] = before;
    scroll.querySelectorAll(matches).forEach(el => {
      const point = captured.get(keyOf(el));
      if (point) [el.scrollTop, el.scrollLeft] = point;
    });
    if (!focus) return;
    const candidate = [...scroll.querySelectorAll("[data-cr138-focus], [data-s85-focus]")].find(el =>
      (el.dataset.cr138Focus || el.dataset.s85Focus) === focus && el.hasAttribute("data-cr138-chevron") === byChevron);
    if (candidate && !candidate.disabled) {
      candidate.focus({ preventScroll: true });
      if (selection && typeof candidate.setSelectionRange === "function") candidate.setSelectionRange(...selection);
    }
  }

  const time = () => new Date().toLocaleTimeString("zh-CN", { hour12: false });
  function remember(record) {
    sdk.state.history.unshift(record);
    sdk.state.history.splice(5);
    sdk.state.selected = record.id;
  }

  function recordFor(id, label) {
    return { id: `s138-op-${++sdk.state.sequence}`, at: new Date().toISOString(), label: `${profiles[id].name} · ${label}`, status: "running",
      logs: [`[${time()}] ${label}（合成日志）`] };
  }

  function taskStart(id, action, label, progress, apply, logDetails) {
    const entry = entries[id];
    if (locks[id]) {
      const record = recordFor(id, label);
      record.status = "error";
      record.logs.push("同一实例已有操作。请等待或取消当前操作后再试。");
      remember(record);
      entry.feedback = { text: "同一实例已有操作。", error: true };
      redraw();
      return false;
    }
    const record = recordFor(id, label);
    entry.feedback = null;
    remember(record);
    record.logs.push(...logDetails);
    const task = { record, action, progress };
    locks[id] = task;
    const finish = () => {
      if (locks[id] !== task) return;
      delete locks[id];
      const failure = failures[`${id}:${action}`];
      delete failures[`${id}:${action}`];
      const outcome = failure ? { error: failure } : apply();
      record.status = outcome.error ? "error" : "success";
      const result = outcome.error ? `${outcome.error} 已保留上次有效结果。` : outcome.text;
      record.logs.push(`[${time()}] ${result}`);
      entries[id].feedback = { text: result, error: !!outcome.error };
      emit(id);
      redraw();
    };
    task.timer = setTimeout(finish, 1100);
    redraw();
    return true;
  }

  function cancelTask(id) {
    const task = locks[id];
    if (!task) return false;
    clearTimeout(task.timer);
    delete locks[id];
    task.record.status = "已取消";
    task.record.logs.push(`[${time()}] 已取消操作，保留上次有效结果。`);
    entries[id].feedback = { text: "已取消操作。上次有效结果已保留。" };
    redraw();
    return true;
  }

  const validPathFormat = value => /^[a-zA-Z]:[\\/][^\r\n]*(?:\.exe|\.cmd|\.cjs)$/i.test(value);
  function detect(id, verifyChat = false) {
    const entry = entries[id], def = profiles[id];
    if (!entry) return false;
    const path = entry.saved.path;
    const label = verifyChat ? "检测会话连接" : "检测版本";
    const log = ["读取已保存的入口配置。", "读取上一次成功检测结果。", "检查当前平台和入口格式。",
      "检查入口存在性。", "核对入口文件类型。", "读取版本响应。", "分离本地检测与模型认证。",
      "保留用户安装和配置。", "路径及凭据不会写入操作日志。"];
    if (verifyChat) log.push("检查会话连接。", "核对权限和模型能力。", "检查原生配置边界。", "未创建新会话，未发送模型请求。");
    return taskStart(id, "detect", label, "检测中…", () => {
      if (path && (!validPathFormat(path) || /未找到|missing|invalid|not-found/i.test(path))) {
        if (entry.install === "pending") entry.install = "invalid";
        return { error: "无法读取该入口。请检查已保存路径。" };
      }
      if (!path && entry.install === "missing") {
        entry.checked = "刚刚检测 · 演示";
        return { text: "未检测到可用入口。" };
      }
      if (entry.install !== "detected" || verifyChat && entry.adapter === "unverified" && entry.version) {
        entry.install = "detected";
        entry.version = def.version;
        entry.adapter = verifyChat ? "verified" : "unverified";
        entry.auth = verifyChat ? "required" : "unknown";
        entry.provider = verifyChat ? "unconfigured" : "unknown";
        entry.modelsAvailable = verifyChat;
      } else if (verifyChat && entry.fixture === "auth") {
        // 夹具中的认证缺失保持稳定，真实认证需要在对应原生入口完成。
        entry.auth = "required";
      }
      entry.checked = "刚刚检测 · 演示";
      return { text: verifyChat ? projection(id).reason || "会话连接已通过（仿真）。" : "版本检测已完成（仿真）。" };
    }, log);
  }

  function installDsh() {
    const entry = entries.dsh;
    if (entry.channel !== "preview" || entry.target !== dshVersion || entry.node !== "24.9.0" || entry.running || entry.version === dshVersion || entry.install === "detected" && !entry.managed) return false;
    const label = `${entry.install === "detected" ? "升级到" : "安装到"} v${dshVersion}`;
    return taskStart("dsh", "install", label, "安装中…", () => {
      const oldPath = entry.saved.path;
      entry.install = "detected"; entry.version = dshVersion; entry.managed = true;
      entry.adapter = "unverified"; entry.auth = "unknown"; entry.provider = "unknown";
      entry.checked = "刚刚安装 · 演示";
      entry.saved.path = knownPath("dsh");
      if (entry.draft.path === oldPath) entry.draft.path = entry.saved.path;
      return { text: "安装已完成（仿真）。在 CLI 管理检测会话连接。" };
    }, ["使用预发布版本通道。", `校验核心包 ${registryPackage}@${dshVersion}。`, "检查 Node.js ≥ 24.9.0。",
      "读取当前安装所有权。", "检查是否有运行中的实例。", "使用受管目录。", "子依赖使用核心包锁定版本。", "验证包完整性。", "核对执行器入口。", "保留用户配置及登录。", "只记录仿真操作，未下载或写入安装文件。"]);
  }

  function uninstallDsh() {
    const entry = entries.dsh;
    if (!entry.managed || entry.running || entry.install !== "detected") return false;
    return taskStart("dsh", "uninstall", "卸载受管实例", "卸载中…", () => {
      const oldPath = entry.saved.path;
      entry.install = "missing"; entry.version = ""; entry.managed = false; entry.enabled = false;
      entry.adapter = "unverified"; entry.auth = "unknown"; entry.provider = "unknown"; entry.modelsAvailable = false;
      entry.checked = "刚刚卸载 · 演示"; entry.saved.path = "";
      if (entry.draft.path === oldPath) entry.draft.path = "";
      return { text: "已卸载受管实例（仿真）。登录和历史已保留。" };
    }, ["确认实例由工作台安装。", "确认没有正在运行的会话。", "仅移除受管安装文件。", "保留登录、配置和历史。"]);
  }

  function save(id) {
    const entry = entries[id], cap = capabilities(id), { draft } = entry;
    if (locks[id]) return;
    const path = draft.path.trim();
    if (path && (!validPathFormat(path) || /\.cjs$/i.test(path) && id !== "zcode")) {
      entry.feedback = { text: "请输入可执行文件的完整路径。", error: true };
    } else if (cap.models.length && !cap.models.some(m => m.id === draft.model)) {
      entry.feedback = { text: "请先选择此执行器可用的模型。", error: true };
    } else if (cap.permissions.length && !cap.permissions.some(p => p.id === draft.permission)) {
      entry.feedback = { text: "请先选择此执行器可用的权限。", error: true };
    } else {
      if (entry.saved.path !== path) {
        if (entry.running) { entry.feedback = { text: "运行中的实例不能调整路径。", error: true }; redraw(); return; }
        entry.install = path ? "pending" : "missing"; entry.version = ""; entry.adapter = "unverified";
        entry.auth = "unknown"; entry.provider = "unknown"; entry.modelsAvailable = false;
        entry.managed = false; entry.checked = "路径已变更 · 请重新检测";
      }
      entry.saved = { ...draft, path }; entry.draft = { ...entry.saved };
      entry.feedback = { text: "已保存（仿真）。后续新会话使用此默认值。" };
      emit(id);
    }
    redraw();
  }

  function open(pane, id = "") {
    store.sdkTab = pane === "sdk" ? "sdk" : "cli";
    if (hasProfile(id)) {
      if (pane === "sdk") store.sdkOpen = panelKey(id);
      else store.cliOpen = panelKey(id);
    }
    Screens.openSettings("cli");
    if (hasProfile(id)) {
      const card = document.querySelector(`[data-cr138-${store.sdkTab}='${id}']`);
      card?.scrollIntoView({ block: "nearest" });
      card?.querySelector("button")?.focus({ preventScroll: true });
    }
  }

  const clickActions = {
    "expand-cli": id => { store.cliOpen = store.cliOpen === panelKey(id) ? "" : panelKey(id); redraw(); },
    "expand-sdk": id => { store.sdkOpen = store.sdkOpen === panelKey(id) ? "" : panelKey(id); redraw(); },
    "toggle-cli": id => { entries[id].enabled = !entries[id].enabled; emit(id); redraw(); },
    "open-cli": id => open("cli", id),
    "open-models": () => Screens.openSettings("models"),
    detect: id => detect(id),
    "refresh-all": () => {
      if (keys.some(id => locks[id]) || !sdk.refreshSdk()) return;
      for (const id of keys) detect(id);
    },
    "check-cli": id => detect(id, true),
    "cancel-task": cancelTask,
    install: installDsh,
    "uninstall-ask": () => {
      UI.openSubDialog(`<div class="dlg-h"><h2>卸载 DSH？</h2><button type="button" class="icon-btn" ${attrs("uninstall-dismiss", "dsh")} aria-label="关闭">${icon("x", "ico-16")}</button></div>
        <div class="dlg-b"><p>将移除工作台安装的 v${esc(entries.dsh.version)}。保留登录、配置和历史。</p></div>
        <div class="dlg-f">${button("取消", "uninstall-dismiss", "dsh")}${button("卸载", "uninstall-confirm", "dsh", "danger")}</div>`, "modal-sm");
    },
    "uninstall-dismiss": () => UI.closeSubDialog(),
    "uninstall-confirm": () => { UI.closeSubDialog(); uninstallDsh(); },
    save,
    discard: id => { const entry = entries[id]; entry.draft = { ...entry.saved }; entry.feedback = null; redraw(); }
  };

  document.addEventListener("click", event => {
    const el = event.target.closest?.("button[data-cr138-settings-action]");
    const action = el && clickActions[el.dataset.cr138SettingsAction];
    if (!action || el.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    action(el.dataset.id);
  }, true);

  document.addEventListener("change", event => {
    const el = event.target;
    if (!el.matches("select[data-cr138-settings-action]")) return;
    const id = el.dataset.id, action = el.dataset.cr138SettingsAction, entry = entries[id];
    if (action === "channel") {
      entry.channel = el.value;
      entry.target = entry.channel === "preview" ? dshVersion : "";
    } else if (action === "version") {
      entry.target = el.value;
    } else {
      entry.draft[action] = el.value;
      if (action === "model" && !capabilities(id).models.find(m => m.id === el.value)?.efforts.some(e => e.id === entry.draft.effort)) entry.draft.effort = "";
      entry.feedback = null;
    }
    redraw();
  }, true);

  document.addEventListener("input", event => {
    const el = event.target;
    if (!el.matches('input[data-cr138-settings-action="path"]')) return;
    const entry = entries[el.dataset.id];
    entry.draft.path = el.value;
    const card = el.closest("[data-cr138-cli]"), hasEdits = dirty(entry);
    card.querySelector("[data-cr138-dirty]").textContent = hasEdits ? "未保存" : "";
    card.querySelector('[data-cr138-settings-action="save"]').disabled = !hasEdits || Boolean(locks[el.dataset.id]);
    card.querySelector('[data-cr138-settings-action="discard"]').disabled = !hasEdits;
  });

  document.addEventListener("toggle", event => {
    const id = event.target.dataset?.cr138Details;
    if (entries[id]) entries[id].details = event.target.open;
  }, true);

  function getRuntime(id) {
    const state = projection(id);
    const fields = capabilities(id);
    if (!state || !fields) return null;
    return { ...state, ...fields, models: fields.models.map(m => ({ ...m, levels: m.efforts.map(e => e.id) })) };
  }

  window.CR139Settings = {
    version: "UI-CR139-v1", open, capabilities, getRuntime, useFixture,
    projections: id => id ? projection(id) : keys.map(projection),
    failNext: (id, action, message = "检测或安装失败，请重试。") => { failures[`${id}:${action}`] = message; },
    detect, installDsh, cancelTask
  };

  const initial = params.get("executor");
  if (hasProfile(initial) && fixtureKeys.has(params.get("fixture"))) loadFixture(initial, params.get("fixture"));
  if (hasProfile(initial) && ["install", "detect"].includes(params.get("fail"))) window.CR139Settings.failNext(initial, params.get("fail"));
  const pane = params.get("panel") || params.get("pane");
  if (params.get("settings") === "cli" || ["sdk", "cli"].includes(pane)) {
    document.addEventListener("DOMContentLoaded", () => {
      const theme = params.get("theme");
      if (theme === "light" || theme === "dark") {
        store.theme = theme;
        document.documentElement.dataset.theme = theme;
      }
      open(pane || "cli", initial);
    }, { once: true });
  }
})();
