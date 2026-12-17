/* UI-CR162-v1（继承并替代 UI-CR139-v3 设置区）：
 * 六款执行器（Claude / Codex / Grok / MiMo / Kimi / DSH）在 SDK 管理与 CLI 管理中
 * 统一全局 npm 装卸、规范化路径（无 \\?\ / //?/）与完全一致的表单结构。
 * 实例、模型、任务及日志均为合成夹具，不接入真实业务或 IPC。
 */
(() => {
  "use strict";
  const params = new URLSearchParams(location.search);
  if (params.get("demo") !== "cli-integration") return;

  const { store, esc, icon, cliLogo } = UI;
  const sdk = window.CR085Sdk;
  const baseContent = sdk.content;
  const dshVersion = "0.2.2-rc.5";
  const registryPackage = "@deepseek-ai/dsh";
  const effortNames = { low: "低", medium: "中", high: "高" };
  const model = (id, name, levels = []) => ({ id, name, efforts: levels.map(id => ({ id, name: effortNames[id] })) });
  const approvalMode = (id, name, description) => ({ id, name, description, desc: description, enabled: true });

  const profiles = {
    mimo: {
      name: "MiMo Code", bin: "mimo.cmd", version: "0.1.18", prevVersion: "0.1.17",
      profile: "工作台模型配置", source: "@mimo-ai/cli", minNode: "20.10.0",
      models: [model("mimo-chat", "MiMo 对话模型", ["low", "high"]), model("mimo-fast", "MiMo 快速模型")],
      permissions: [
        approvalMode("default", "默认模式", "需要手动确认每个操作，适合谨慎使用"),
        approvalMode("agent", "代理模式", "自动接受文件创建/编辑，减少确认步骤"),
        approvalMode("full", "全自动", "完全自动化，绕过所有权限检查【谨慎使用】"),
      ],
      authHint: "检查模型管理中该模型关联的端点和凭据，保存后重新检测。",
      providerHint: "在平台模型管理配置模型、API 地址和有效凭据。"
    },
    kimi: {
      name: "Kimi Code", bin: "kimi.cmd", version: "2.9.1", prevVersion: "2.9.0",
      profile: "工作台模型配置", source: "@moonshot-ai/kimi-code", minNode: "22.19.0",
      models: [model("kimi-chat", "Kimi 对话模型", ["low", "high"]), model("kimi-fast", "Kimi 快速模型")],
      permissions: [
        approvalMode("default", "默认模式", "需要手动确认每个操作，适合谨慎使用"),
        approvalMode("agent", "代理模式", "自动接受文件创建/编辑，减少确认步骤"),
        approvalMode("full", "全自动", "完全自动化，绕过所有权限检查【谨慎使用】"),
      ],
      authHint: "检查模型管理中该模型关联的端点和凭据，保存后重新检测。",
      providerHint: "在模型管理补充模型的 API 地址和有效凭据。"
    },
    dsh: {
      name: "DSH", bin: "dsh.cmd", version: dshVersion, prevVersion: "0.2.2-rc.4",
      profile: "acp", source: registryPackage, minNode: "24.9.0",
      models: [model("dsh-chat", "DeepSeek 对话模型", ["medium", "high"]), model("dsh-fast", "DeepSeek 快速模型")],
      permissions: [
        approvalMode("default", "默认模式", "需要手动确认每个操作，适合谨慎使用"),
        approvalMode("agent", "代理模式", "自动接受文件创建/编辑，减少确认步骤"),
        approvalMode("full", "全自动", "完全自动化，绕过所有权限检查【谨慎使用】"),
      ],
      authHint: "检查平台模型管理中该模型的端点和凭据，完成后重新检测。",
      providerHint: "为当前 ACP 配置关联有可用凭据的模型。"
    }
  };
  const keys = Object.keys(profiles);
  const releaseVersions = {
    mimo: ["0.1.18", "0.1.17", "0.1.16"],
    kimi: ["2.9.1", "2.9.0", "2.8.4"],
    dsh: ["0.2.2-rc.5", "0.2.2-rc.4", "0.2.2-rc.3"]
  };
  const hasProfile = id => Object.hasOwn(profiles, id);
  // 默认演示态：mimo 有新版本可升级、kimi 已是最新、dsh 未安装（预发布通道），便于一次性对比全部状态。
  const defaultFixture = { mimo: "update", kimi: "ready", dsh: "missing" };
  const entries = {};
  const locks = {};
  const failures = {};
  const panelKey = id => `cr138:${id}`;

  /** CR-162：统一规范化 Windows 全局 npm 安装路径，彻底剥离 \\?\ / //?/ 前缀。 */
  function normalizeInstallPath(raw) {
    if (!raw) return "";
    let value = String(raw).trim();
    if (/^(\\\\\?\\UNC\\|\/\/\?\/UNC\/)/i.test(value)) {
      value = "\\\\" + value.replace(/^(\\\\\?\\UNC\\|\/\/\?\/UNC\/)/i, "").replace(/\//g, "\\");
    } else if (/^(\\\\\?\\|\/\/\?\/)/i.test(value)) {
      value = value.replace(/^(\\\\\?\\|\/\/\?\/)/i, "").replace(/\//g, "\\");
    }
    return value;
  }
  const globalNpmPath = id => normalizeInstallPath(`C:\\Users\\demo\\AppData\\Roaming\\npm\\${profiles[id].bin}`);
  const ver = v => String(v || "").replace(/^v/, "");
  const labelVersion = v => v ? `v${ver(v)}` : "版本未知";
  const tag = (text, kind = "gray") => `<span class="tag ${kind}">${esc(text)}</span>`;
  const note = (text, error = false) => text ? `<p class="s85-feedback${error ? " error" : ""}" role="${error ? "alert" : "status"}">${esc(text)}</p>` : "";
  const attrs = (action, id = "") => `data-cr138-settings-action="${action}" data-id="${id}" data-cr138-focus="${action}:${id}"`;
  const button = (text, action, id, classes = "", disabled = false) => `<button type="button" class="btn sm ${classes}" ${attrs(action, id)}${disabled ? " disabled" : ""}>${text}</button>`;
  const logo = id => cliLogo(id, 30);
  const option = (value, name, current, disabled = false) => `<option value="${esc(value)}"${current === value ? " selected" : ""}${disabled ? " disabled" : ""}>${esc(name)}</option>`;

  function capabilities(id) {
    const instance = entries[id];
    const profile = profiles[id];
    if (!profile || !instance) return null;
    const verified = instance.adapter === "verified";
    return {
      models: instance.modelsAvailable ? profile.models : [],
      permissions: instance.permissionAvailable ? profile.permissions : [],
      approval: verified && instance.approvalAvailable,
      question: verified && instance.approvalAvailable && id === "kimi",
      defaults: { model: instance.saved.model, effort: instance.saved.effort, permission: instance.saved.permission },
      profile: profile.profile
    };
  }

  function projection(id) {
    const entry = entries[id];
    if (!entry) return null;
    const cap = capabilities(id);
    const reasons = [
      ["missing", entry.install === "missing", "未安装", "先在 SDK 管理安装此执行器。"],
      ["invalid", entry.install === "invalid", "检测失败", "全局 npm 入口检测失败，请点击刷新重试。"],
      ["unknown-version", !entry.version, "版本未知", "已检测到入口，尚未识别版本。"],
      ["empty", !cap.models.length, "无可用模型", "没有与此执行器兼容的已启用模型，请检查模型管理。"],
      ["invalid-model", !!entry.saved.model && !cap.models.some(m => m.id === entry.saved.model), "模型已失效", "已保存模型已不可用，请选择可用模型。"],
      ["disabled", !entry.enabled, "已停用", "在 CLI 管理启用后可用于普通会话。"]
    ];
    const [reasonCode, , status, reason] = reasons.find(item => item[1]) || ["", false, "已安装", ""];
    return {
      id, name: profiles[id].name, enabled: entry.enabled, ready: !reasonCode && entry.adapter === "verified",
      reasonCode, reason, status, installed: entry.install === "detected", version: entry.version,
      busy: Boolean(locks[id]), fixture: entry.fixture
    };
  }

  function loadFixture(id, key) {
    const def = profiles[id];
    const exists = !["missing", "node-low", "source-unavailable"].includes(key);
    const saved = {
      model: key === "invalid-model" ? "retired-model" : def.models[0]?.id || "",
      effort: exists ? def.models[0]?.efforts[0]?.id || "" : "",
      permission: def.permissions[0]?.id || "default"
    };
    const instance = {
      fixture: key,
      enabled: exists && key !== "disabled",
      install: exists ? "detected" : "missing",
      version: exists ? def.version : "",
      path: exists ? globalNpmPath(id) : "",
      adapter: exists && id !== "dsh" ? "verified" : "unverified",
      auth: exists ? "ready" : "unknown",
      provider: exists ? "ready" : "unknown",
      modelsAvailable: !["empty"].includes(key),
      approvalAvailable: key !== "permission",
      permissionAvailable: key !== "permission",
      saved,
      draft: { ...saved },
      node: key === "node-low" ? "20.11.0" : "24.22.3",
      target: def.version,
      routeOpen: false,
      routeSelected: "fallback",
      slots: [],
      savedSlots: [],
      feedback: null,
      running: key === "running",
      checked: exists ? "上次检测 · 全局 npm" : "尚未安装"
    };
    switch (key) {
      case "update":
        instance.version = def.prevVersion;
        instance.target = def.version;
        break;
      case "legacy-migrating":
        instance.install = "detected";
        instance.version = def.prevVersion;
        // 模拟旧版检测到的 verbatim 路径经过规范化后展示，无 \\?\ / //?/。
        instance.path = normalizeInstallPath(`\\\\?\\C:\\Users\\demo\\AppData\\Local\\NestCraft\\sdk-managed\\npm\\${id}\\generations\\legacy\\node_modules\\${def.source}\\bin.js`);
        instance.checked = "兼容旧私有安装 · 升级后自动迁入全局 npm";
        break;
      case "invalid":
        instance.install = "invalid";
        instance.version = "";
        instance.path = "";
        break;
    }
    instance.draft = { ...saved };
    entries[id] = instance;
  }

  const fixtureKeys = new Set([
    "ready", "missing", "update", "node-low", "source-unavailable",
    "disabled", "empty", "invalid-model", "invalid", "running",
    "legacy-migrating", "permission"
  ]);
  function emit(id) { window.dispatchEvent(new CustomEvent("cr138-executor-change", { detail: { id } })); }
  function useFixture(id, key) {
    if (!hasProfile(id) || !fixtureKeys.has(key) || locks[id]) return false;
    loadFixture(id, key);
    emit(id);
    redraw();
    return true;
  }
  for (const id of keys) loadFixture(id, defaultFixture[id]);

  function availableVersions(id, entry) {
    const base = [...releaseVersions[id]];
    const cur = ver(entry.version);
    if (entry.install === "detected" && cur && !base.includes(cur)) base.push(cur);
    return base;
  }

  function renderSdk(id) {
    const def = profiles[id], entry = entries[id], task = locks[id];
    const open = store.sdkOpen === panelKey(id);
    const installed = entry.install === "detected";
    const list = availableVersions(id, entry);
    const latest = releaseVersions[id][0];
    const hasUpdate = installed && !!entry.version && !!latest && ver(entry.version) !== ver(latest);
    const versionText = hasUpdate
      ? `${labelVersion(entry.version)} → ${labelVersion(latest)}`
      : installed
        ? labelVersion(entry.version)
        : "";
    const status = task
      ? `<span class="s85-loading" role="status">${esc(task.progress)}</span>`
      : hasUpdate
        ? tag("有新版本", "amber")
        : entry.install === "invalid"
          ? tag("检测失败", "red")
          : !installed
            ? tag("未安装", "gray")
            : "";
    const detail = renderInstallActions(id, entry, list, latest, !!task);
    return `<article class="s85-sdk-card" data-cr138-sdk="${id}">
      <button type="button" class="s85-sdk-head" ${attrs("expand-sdk", id)} aria-expanded="${open}" aria-controls="c138-sdk-body-${id}">
        <span class="s85-logo">${logo(id)}</span>
        <span class="s85-heading-copy"><b>${esc(def.name)}</b><span class="mono">${esc(def.source)}</span></span>
        <span class="s85-sdk-status">${status}${versionText ? `<span class="mono s85-version">${esc(versionText)}</span>` : ""}</span>
        ${icon(open ? "chevronUp" : "chevronDown", "ico-14")}
      </button>
      ${open ? `<div class="s85-sdk-body" id="c138-sdk-body-${id}">${detail}
        <div class="s85-field"><label>安装路径</label><div class="s85-path mono" tabindex="0" data-cr138-scroll="path:${id}" aria-label="${esc(def.name)} 安装路径">${esc(normalizeInstallPath(entry.path) || "—")}</div></div>
        ${note(entry.feedback?.text, entry.feedback?.error)}
      </div>` : ""}
    </article>`;
  }

  function renderInstallActions(id, entry, list, latest, busy) {
    const def = profiles[id];
    const target = list.includes(entry.target) ? entry.target : list[0] || "";
    const installed = entry.install === "detected";
    const same = installed && !!target && ver(entry.version) === ver(target);
    const nodeInsufficient = ["dsh", "kimi"].includes(id) && entry.fixture === "node-low";
    const disabled = busy || !target || same || nodeInsufficient || entry.running || entry.fixture === "source-unavailable";
    const label = busy
      ? "处理中…"
      : !target
        ? "暂无版本"
        : same
          ? `当前版本 ${labelVersion(entry.version)}`
          : installed
            ? `升级到 ${labelVersion(target)}`
            : `安装到 ${labelVersion(target)}`;
    const isPre = v => v.includes("-");
    return `<div class="s85-target-row">
        <div class="s85-field"><label for="c138-${id}-version">目标版本</label>
          <select id="c138-${id}-version" class="select" ${attrs("version", id)}${busy ? " disabled" : ""}>
            ${list.length
              ? list.map((v, idx) => option(v, `${labelVersion(v)}${idx === 0 ? (isPre(v) ? "（最新预发布）" : "（最新稳定）") : ver(v) === ver(entry.version) && installed ? "（当前）" : ""}`, target)).join("")
              : option("", "暂无版本", "")}
          </select>
        </div>
        ${button(`${icon("refresh", "ico-14")}刷新`, "refresh-sdk", id, "", busy)}
      </div>
      <div class="s85-sdk-actions">
        ${button(esc(label), "install", id, disabled ? "" : "primary", disabled)}
        ${installed ? button("卸载", "uninstall-ask", id, "danger", busy || entry.running) : ""}
        ${busy ? button("取消操作", "cancel-task", id) : ""}
      </div>
      ${nodeInsufficient ? note(`当前全局 Node v${entry.node} 低于所选版本要求的 >=${def.minNode}，请升级系统 Node.js 后重试。`, true) : ""}
      ${entry.running ? note("此执行器有进行中的会话，结束后可升级或卸载。") : ""}
      ${entry.fixture === "source-unavailable" ? note("npm registry 暂不可达，请检查网络或 registry 配置后刷新重试。", true) : ""}
      <div class="s85-status">当前版本 ${installed ? esc(labelVersion(entry.version)) : "未安装"} · 最新版本 ${latest ? esc(labelVersion(latest)) : "暂无"}</div>`;
  }

  const dirty = entry =>
    Object.keys(entry.saved).some(key => entry.saved[key] !== entry.draft[key]) ||
    JSON.stringify(entry.slots) !== JSON.stringify(entry.savedSlots);

  function renderCli(id) {
    const def = profiles[id], entry = entries[id], state = projection(id);
    const open = store.cliOpen === panelKey(id);
    const installed = entry.install === "detected";
    const statusTag = entry.install === "invalid"
      ? tag("检测失败", "red")
      : !installed
        ? tag("未安装", "gray")
        : "";
    return `<article class="s85-cli-card" data-cr138-cli="${id}"><div class="s85-cli-head">
      <button type="button" class="s85-cli-heading" ${attrs("expand-cli", id)} aria-expanded="${open}" aria-controls="c138-cli-body-${id}">
        ${logo(id)}<span class="s85-heading-copy"><b>${esc(def.name)}</b><span>${installed ? esc(labelVersion(entry.version)) : "—"}</span></span>
      </button>${statusTag}
      <button type="button" class="switch" ${attrs("toggle-cli", id)} role="switch" aria-label="启用 ${esc(def.name)}" aria-checked="${entry.enabled}"${state.busy || !installed ? " disabled" : ""}></button>
      <button type="button" class="icon-btn" ${attrs("expand-cli", id)} data-cr138-chevron aria-expanded="${open}" aria-controls="c138-cli-body-${id}" aria-label="${open ? "收起" : "展开"} ${esc(def.name)}">${icon(open ? "chevronUp" : "chevronDown", "ico-14")}</button>
    </div>${open ? renderCliFields(id) : ""}</article>`;
  }

  /** CR-162：CLI 管理表单与 Claude / Codex / Grok 100% 对齐——
   *  仅保留：任务模型路由 + 权限模式 + 保存 / 放弃修改 / 刷新；
   *  彻底移除：可执行文件路径、工具来源、启动配置、检测详情。
   */
  function renderCliFields(id) {
    const entry = entries[id], state = projection(id), { draft } = entry, cap = capabilities(id);
    const hasEdits = dirty(entry);
    const selectedMode = cap.permissions.find(item => item.id === draft.permission);
    const invalidPermission = !!cap.permissions.length && !selectedMode;
    const emptyModelReason = !cap.models.length
      ? "没有兼容的可对话模型，请在「模型管理」检查模型、API 格式、端点与密钥。"
      : "";
    return `<div class="s85-cli-body" id="c138-cli-body-${id}">
      ${renderRoute(id)}
      ${emptyModelReason ? note(emptyModelReason) : ""}
      <div class="s85-field"><label for="c138-cli-perm-${id}">权限模式</label>
        <select id="c138-cli-perm-${id}" class="select" ${attrs("permission", id)} aria-invalid="${invalidPermission}"${cap.permissions.length ? "" : " disabled"}>
          ${cap.permissions.length ? cap.permissions.map(p => option(p.id, p.name, draft.permission)).join("") : option("", "无可用权限模式", "")}
          ${invalidPermission ? option(draft.permission, "原权限已失效", draft.permission, true) : ""}
        </select>
        ${selectedMode ? `<p class="s85-status">${esc(selectedMode.description)}</p>` : ""}
      </div>
      <div class="s85-cli-footer">
        ${button("保存", "save", id, "primary", !hasEdits || state.busy)}
        ${button("放弃修改", "discard", id, "", !hasEdits)}
        ${button("刷新", "refresh-cli", id, "", state.busy)}
        ${hasEdits ? `<span class="s85-status" data-cr138-dirty="${id}">未保存</span>` : `<span class="s85-status" data-cr138-dirty="${id}"></span>`}
      </div>
      ${note(entry.feedback?.text, entry.feedback?.error)}
    </div>`;
  }

  function renderRoute(id) {
    const e = entries[id], def = profiles[id];
    const slot = e.routeSelected === "fallback" ? e.draft : e.slots[Number(e.routeSelected)];
    const models = e.fixture === "empty" ? [] : def.models;
    const selected = models.find(m => m.id === slot?.model), levels = selected?.efforts || [];
    const tab = (k, label, remove, idx) => `<span class="route-tab-wrap">
      <button class="route-tab ${e.routeSelected === k ? "on" : ""}" type="button" ${attrs(k === "fallback" ? "route-fallback" : "route-slot", id)}${idx !== undefined ? ` data-route-index="${idx}"` : ""} aria-pressed="${e.routeSelected === k}">${label}</button>
      ${remove ? `<button class="route-x" type="button" ${attrs("route-remove", id)} data-route-index="${idx}" aria-label="删除${label}" title="删除${label}">${icon("x", "ico-12")}</button>` : ""}
    </span>`;
    return `<div class="route-card ${e.routeOpen ? "open" : ""}"><div class="route-bar">
      <div class="route-tabs" aria-label="${esc(def.name)} 任务模型路由">
        ${tab("fallback", "兜底模型", false)}
        ${e.slots.map((_, i) => tab(String(i), `模型${i + 1}`, true, i)).join("")}
        ${e.slots.length < 5 ? `<button class="route-add" type="button" ${attrs("route-add", id)} aria-label="新增模型槽">${icon("plus", "ico-14")}新增</button>` : ""}
      </div>
      <span class="spacer"></span><span class="route-sum">${e.slots.length}/5</span>
      <button class="route-toggle" type="button" ${attrs("route-toggle", id)} aria-expanded="${e.routeOpen}" aria-label="${e.routeOpen ? "收起" : "展开"}模型配置">${icon(e.routeOpen ? "chevronUp" : "chevronDown", "ico-14")}</button>
    </div>
    ${e.routeOpen ? `<div class="route-detail">
      <div class="s85-model-grid">
        <div class="s85-field"><label for="c138-cli-model-${id}">${e.routeSelected === "fallback" ? "兜底模型" : "模型"}</label>
          <select class="select" id="c138-cli-model-${id}" ${attrs("model", id)}>
            ${option("", models.length ? (e.routeSelected === "fallback" ? "跟随主 agent" : "未选择模型") : "无可用模型", slot.model)}
            ${models.map(m => option(m.id, m.name, slot.model)).join("")}
            ${slot.model && !selected ? option(slot.model, "已保存模型不可用", slot.model, true) : ""}
          </select>
        </div>
        <div class="s85-field"><label for="c138-cli-effort-${id}">思考等级</label>
          <select class="select" id="c138-cli-effort-${id}" ${attrs("effort", id)}${levels.length ? "" : " disabled"}>
            ${option("", levels.length ? "沿用会话" : "未配置思考档位", slot.effort)}
            ${levels.map(l => option(l.id, l.name, slot.effort)).join("")}
          </select>
        </div>
      </div>
      ${slot.model && !selected ? `<p class="s85-feedback error" role="alert">已保存模型不可用，请重新选择。</p>` : ""}
      ${e.routeSelected !== "fallback" ? `<div class="s85-field"><label>执行任务类型</label><div class="chips">${UI.D.settings.taskTypes.map(t => `<button class="chip ${slot.types.includes(t) ? "on" : ""}" type="button" ${attrs("route-type", id)} data-route-type="${esc(t)}" aria-pressed="${slot.types.includes(t)}">${esc(t)}</button>`).join("")}</div></div>` : ""}
    </div>` : ""}</div>`;
  }

  function render(content) {
    const template = document.createElement("template");
    template.innerHTML = content;
    const root = template.content.querySelector(".s85-content");
    if (!root) return content;
    root.dataset.cr138Settings = "UI-CR162-v1";
    const sdkList = root.querySelector(".s85-sdk-list");
    const cliList = root.querySelector(".s85-cli-list");
    if (sdkList) {
      sdkList.insertAdjacentHTML("beforeend", keys.map(renderSdk).join(""));
      const refreshAll = root.querySelector('[data-s85="refresh-all"]');
      if (refreshAll) {
        refreshAll.removeAttribute("data-s85");
        refreshAll.dataset.cr138SettingsAction = "refresh-all";
        refreshAll.disabled = refreshAll.disabled || keys.some(id => Boolean(locks[id]));
      }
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
    const matches = "[data-cr138-scroll], [data-s85-scroll]";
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
    return {
      id: `s162-op-${++sdk.state.sequence}`, at: new Date().toISOString(),
      label: `${profiles[id].name} · ${label}`, status: "running",
      logs: [`[${time()}] ${label}（合成日志）`]
    };
  }

  function taskStart(id, action, label, progress, apply, logDetails) {
    const entry = entries[id];
    if (locks[id]) {
      const record = recordFor(id, label);
      record.status = "error";
      record.logs.push("同一执行器已有进行中的任务，请等待完成后重试。");
      remember(record);
      entry.feedback = { text: "同一执行器已有进行中的任务。", error: true };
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
      const result = outcome.error ? `${outcome.error}（已保留上次结果）` : outcome.text;
      record.logs.push(`[${time()}] ${result}`);
      entries[id].feedback = { text: result, error: !!outcome.error };
      emit(id);
      redraw();
    };
    task.timer = setTimeout(finish, 600);
    redraw();
    return true;
  }

  function cancelTask(id) {
    const task = locks[id];
    if (!task) return false;
    clearTimeout(task.timer);
    delete locks[id];
    task.record.status = "已取消";
    task.record.logs.push(`[${time()}] 已取消操作，保留上次结果。`);
    entries[id].feedback = { text: "已取消操作，上次结果已保留。" };
    redraw();
    return true;
  }

  function refreshOne(id) {
    const entry = entries[id], def = profiles[id];
    if (!entry) return false;
    const log = [
      `查询 npm ls -g --depth=0 --json · ${def.source}`,
      `拉取 registry 最新版本列表 · ${sdk.state.registry || "https://registry.npmjs.org"}`,
      "规范化 Windows 可执行入口路径（不含 \\\\?\\ 或 //?/）。"
    ];
    return taskStart(id, "refresh", "刷新", "刷新中…", () => {
      if (entry.fixture === "source-unavailable") {
        return { error: "版本列表刷新失败：无法连接安装源" };
      }
      if (entry.install === "invalid") {
        entry.install = "detected";
        entry.version = def.version;
        entry.path = globalNpmPath(id);
      }
      entry.checked = "刚刚检测 · 全局 npm";
      return { text: entry.install === "detected" ? `已同步全局安装状态 ${labelVersion(entry.version)} 与最新列表。` : "未检测到全局安装，已更新可选版本列表。" };
    }, log);
  }

  function installExecutor(id) {
    const entry = entries[id], def = profiles[id];
    const list = availableVersions(id, entry);
    const version = list.includes(entry.target) ? entry.target : list[0] || "";
    if (!version || entry.running || entry.fixture === "source-unavailable") return false;
    if (["dsh", "kimi"].includes(id) && entry.fixture === "node-low") return false;
    const verb = entry.install === "detected" ? `升级到 ${labelVersion(version)}` : `安装到 ${labelVersion(version)}`;
    return taskStart(id, "install", verb, "安装中…", () => {
      entry.install = "detected";
      entry.version = version;
      entry.target = version;
      entry.path = globalNpmPath(id);
      entry.enabled = true;
      entry.adapter = id === "dsh" ? "unverified" : "verified";
      entry.checked = "刚刚安装 · 全局 npm";
      return { text: `已通过全局 npm 安装 ${def.source}@${version}。` };
    }, [
      `预检全局 Node.js 版本（要求 >=${def.minNode}）… 通过`,
      `执行 npm install -g ${def.source}@${version} --registry ${sdk.state.registry || "https://registry.npmjs.org"}`,
      `全局入口校验通过：${globalNpmPath(id)}`,
      "本操作仅为设计原型演示，不执行真实安装。"
    ]);
  }

  function uninstallExecutor(id) {
    const entry = entries[id], def = profiles[id];
    if (entry.running || entry.install !== "detected") return false;
    return taskStart(id, "uninstall", "卸载", "卸载中…", () => {
      entry.install = "missing";
      entry.version = "";
      entry.path = "";
      entry.enabled = false;
      entry.adapter = "unverified";
      entry.checked = "刚刚卸载 · 全局 npm";
      return { text: `已从全局 npm 环境卸载 ${def.source}，配置和历史会话已保留。` };
    }, [
      `执行 npm uninstall -g ${def.source}`,
      "保留用户 CLI 模型路由、权限配置与历史会话。"
    ]);
  }

  function save(id) {
    const entry = entries[id], cap = capabilities(id), { draft } = entry;
    if (locks[id]) return;
    if (cap.models.length && draft.model && !cap.models.some(m => m.id === draft.model)) {
      entry.feedback = { text: "请先选择此执行器可用的模型。", error: true };
    } else if (cap.permissions.length && !cap.permissions.some(p => p.id === draft.permission)) {
      entry.feedback = { text: "请先选择此执行器可用的权限模式。", error: true };
    } else {
      entry.saved = { ...draft };
      entry.draft = { ...entry.saved };
      entry.savedSlots = JSON.parse(JSON.stringify(entry.slots));
      entry.feedback = { text: "CLI 偏好已保存；仅对之后的新会话生效（演示）。" };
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
    "refresh-sdk": id => refreshOne(id),
    "refresh-cli": id => refreshOne(id),
    "refresh-all": () => {
      if (keys.some(id => locks[id])) return;
      sdk.refreshSdk?.();
      for (const id of keys) refreshOne(id);
    },
    "cancel-task": cancelTask,
    install: installExecutor,
    "uninstall-ask": id => {
      UI.openSubDialog(
        `<div class="dlg-h"><h2>卸载 SDK</h2></div><div class="dlg-b"><p>将从全局 npm 环境卸载 ${esc(profiles[id].source)}。你的登录、配置和历史会话会保留。确定继续？</p></div><div class="dlg-f">${button("取消", "uninstall-dismiss", id)}${button("卸载", "uninstall-confirm", id, "danger")}</div>`,
        "modal-sm"
      );
    },
    "uninstall-dismiss": () => UI.closeSubDialog(),
    "uninstall-confirm": id => { UI.closeSubDialog(); uninstallExecutor(id); },
    "route-toggle": id => { entries[id].routeOpen = !entries[id].routeOpen; redraw(); },
    "route-fallback": id => { const e = entries[id]; e.routeOpen = e.routeSelected !== "fallback" || !e.routeOpen; e.routeSelected = "fallback"; redraw(); },
    "route-add": id => { const e = entries[id]; if (e.slots.length >= 5) return; e.slots.push({ model: "", effort: "", types: [] }); e.routeSelected = String(e.slots.length - 1); e.routeOpen = true; redraw(); },
    "route-slot": id => { const e = entries[id]; e.routeSelected = window.CR139RouteIndex; e.routeOpen = true; redraw(); },
    "route-remove": id => { const e = entries[id]; e.slots.splice(Number(window.CR139RouteIndex), 1); e.routeSelected = "fallback"; redraw(); },
    "route-type": id => { const e = entries[id], slot = e.slots[Number(e.routeSelected)]; if (!slot) return; const type = window.CR139RouteType; slot.types = slot.types.includes(type) ? slot.types.filter(t => t !== type) : [...slot.types, type]; redraw(); },
    save,
    discard: id => {
      const entry = entries[id];
      entry.draft = { ...entry.saved };
      entry.slots = JSON.parse(JSON.stringify(entry.savedSlots));
      entry.routeSelected = "fallback";
      entry.feedback = null;
      redraw();
    }
  };

  document.addEventListener("click", event => {
    const el = event.target.closest?.("button[data-cr138-settings-action]");
    const action = el && clickActions[el.dataset.cr138SettingsAction];
    if (!action || el.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.CR139RouteIndex = el.dataset.routeIndex;
    window.CR139RouteType = el.dataset.routeType;
    action(el.dataset.id);
  }, true);

  document.addEventListener("change", event => {
    const el = event.target;
    if (!el.matches("select[data-cr138-settings-action]")) return;
    const id = el.dataset.id, action = el.dataset.cr138SettingsAction, entry = entries[id];
    if (action === "version") {
      entry.target = el.value;
    } else if (action === "permission") {
      entry.draft.permission = el.value;
      entry.feedback = null;
    } else {
      const target = entry.routeSelected === "fallback" ? entry.draft : entry.slots[Number(entry.routeSelected)];
      target[action] = el.value;
      if (action === "model" && !capabilities(id).models.find(m => m.id === el.value)?.efforts.some(e => e.id === target.effort)) target.effort = "";
      entry.feedback = null;
    }
    redraw();
  }, true);

  function getRuntime(id) {
    const state = projection(id);
    const fields = capabilities(id);
    if (!state || !fields) return null;
    return { ...state, ...fields, models: fields.models.map(m => ({ ...m, levels: m.efforts.map(e => e.id) })) };
  }

  window.CR139Settings = {
    installingCount: () => Object.values(locks).filter(task => task.action === "install").length,
    version: "UI-CR162-v1",
    normalizeInstallPath,
    open,
    capabilities,
    getRuntime,
    useFixture,
    projections: id => id ? projection(id) : keys.map(projection),
    failNext: (id, action, message = "操作失败，请重试。") => { failures[`${id}:${action}`] = message; },
    detect: refreshOne,
    installDsh: () => installExecutor("dsh"),
    cancelTask
  };

  const initial = params.get("executor");
  if (hasProfile(initial) && fixtureKeys.has(params.get("fixture"))) loadFixture(initial, params.get("fixture"));
  if (hasProfile(initial) && ["install", "refresh"].includes(params.get("fail"))) window.CR139Settings.failNext(initial, params.get("fail"));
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
