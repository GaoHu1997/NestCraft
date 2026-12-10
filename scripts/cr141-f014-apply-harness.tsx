// FEAT-014：正式 ChatPanel/ModelPicker 配置回调；所有 IPC、模型和会话均为隔离合成数据。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { ChatPanel, type ChatController } from "@/modules/chat/ChatPanel";
import { ToastProvider } from "@/components/ui";
import { AppProvider } from "@/store/app";
import { installScrollbarReveal } from "@/components/scrollbar";
import type { ModelCandidate, SessionMeta } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/workbench/workbench.css";

const copy = <T,>(value: T): T => structuredClone(value);
const now = Date.now();
const initialDraft = "保留这段尚未发送的草稿";
const mainId = "cr141-f014-apply-main", otherId = "cr141-f014-apply-other", projectId = "cr141-f014-project";
const model = (providerId: string, providerName: string, modelId: string, displayName: string): ModelCandidate => ({
  providerId, providerName, modelId, displayName, protocol: "openai", modelRowId: `${providerId}-${modelId}`,
  vision: true, contextWindow: 128000, maxTokens: 8192, efforts: { off: null, low: "low", medium: "medium", high: "high" }, defaultEffort: "medium",
});
const models = [model("p", "示例供应商", "model-a", "模型 A"), model("p", "示例供应商", "model-b", "模型 B"),
  ...Array.from({ length: 11 }, (_, i) => model("p", "示例供应商", `model-${i + 2}`, `示例模型 ${String(i + 3).padStart(2, "0")}`)),
  model("p", "示例供应商", "route-r", "路由组 R"), model("p2", "供应商 2", "model-a", "模型 A"),
  ...Array.from({ length: 7 }, (_, i) => model("p2", "供应商 2", `model-${i + 15}`, `示例模型 ${String(i + 16).padStart(2, "0")}`)),
  ...Array.from({ length: 16 }, (_, i) => model(`provider-${i + 2}`, `供应商 ${i + 3}`, "model-a", "模型 A")),
];
const sessions: SessionMeta[] = [mainId, otherId, "cr141-f014-project-main"].map((id, i) => ({
  id, projectId: i === 2 ? projectId : null, serverId: null, title: i === 0 ? "切换模型与思考等级" : "另一项任务",
  cliId: null, providerId: "p", modelId: i === 1 ? "model-b" : "model-a", effort: i === 1 ? "low" : "high",
  draft: i === 1 ? "另一会话草稿" : initialDraft, unread: null, pinnedAt: 0, createdAt: now - i, updatedAt: now - i,
  messageCount: 0, featureId: null, sessionRole: "ordinary", binding: null, runner: "platform", permissionMode: "platform:limited",
}));
const memory = new Map([["p:model-a", "high"], ["p:model-b", "low"]]);
const calls: { command: string; args: Record<string, unknown> }[] = [];
const pending = new Map<string, () => void>();
const results: Record<string, { value?: unknown; error?: string; pending?: boolean }> = {};
const captured = new Map<string, (patch: any) => unknown>();
let controller: ChatController | null = null;
let setProject: (value?: string) => void = () => {};
let failNext: string | null = null, holdNext: string | null = null, settingsEvents = 0;
const session = (id: string) => { const row = sessions.find(row => row.id === id); if (!row) throw Error("合成会话不存在"); return row; };
const finish = (kind: string, value: unknown) => {
  const snapshot = copy(value);
  if (holdNext !== kind) return snapshot;
  holdNext = null;
  return new Promise(resolve => pending.set(kind, () => resolve(snapshot)));
};
const fail = (kind: string) => { if (failNext === kind) { failNext = null; throw Error(`合成 ${kind} 保存失败`); } };
mockWindows("main");
mockIPC(async (command, raw: any = {}) => {
  const args = raw ?? {};
  calls.push({ command, args: copy(Object.fromEntries(Object.entries(args).filter(([key]) => key !== "channel"))) });
  if (command === "get_theme") return new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
  if (command === "set_theme" || command === "set_setting") return null;
  if (command === "get_setting") return args.key === "chat.defaultPlatformPermission" ? "limited" : args.key === "chat.sendMode" ? "queue" : null;
  if (command === "sdk_cli_candidates") return [];
  if (command === "model_candidates") return copy(models);
  if (command === "chat_sessions_page") {
    const items = sessions.filter(row => row.projectId === (args.projectId ?? null));
    return { items: copy(items), total: items.length, hasMore: false, nextCursor: null };
  }
  if (command === "chat_session_get") return finish("get", copy(session(args.id)));
  if (command === "chat_messages") return [];
  if (command === "chat_status") return false;
  if (command === "chat_running_sessions" || command === "chat_platform_operations") return [];
  if (command === "chat_session_stats") return null;
  if (command === "chat_action_status") return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
  if (command === "chat_session_set_permission") {
    fail("permission"); const row = session(args.id); row.permissionMode = `platform:${args.permissionId}`;
    return finish("permission", copy(row));
  }
  if (command === "chat_session_update") {
    const row = session(args.id);
    if (args.ordinaryConfiguration) {
      fail("configure");
      const providerId = args.providerId ?? row.providerId, modelId = args.modelId ?? row.modelId;
      if (args.expectedProviderId && (args.expectedProviderId !== row.providerId || args.expectedModelId !== row.modelId)) throw Error("合成模型身份已变化");
      const candidate = models.find(model => model.providerId === providerId && model.modelId === modelId);
      if (!candidate) throw Error("合成模型不可用");
      const same = row.providerId === providerId && row.modelId === modelId;
      const effort = args.effort ?? (same ? row.effort : memory.get(`${providerId}:${modelId}`)) ?? candidate.defaultEffort;
      if (args.effort !== undefined) memory.set(`${providerId}:${modelId}`, args.effort);
      Object.assign(row, { providerId, modelId, effort });
      return finish("configure", copy(row));
    }
    if (args.draft !== undefined) row.draft = args.draft;
    if (args.unread !== undefined) row.unread = args.unread || null;
    return null;
  }
  if (command === "chat_session_generate_title") return copy(session(args.id));
  if (["project_ui_preference_get", "pane_preferences_get", "window_ui_get"].includes(command)) return null;
  if (command.endsWith("_save") || command.endsWith("_set")) return null;
  throw Error(`CR141-F014-apply夹具不支持IPC：${command}`);
}, { shouldMockEvents: true });
window.addEventListener("app:settings-changed", () => { settingsEvents++; });
installScrollbarReveal();

function currentApply() {
  const trigger = document.querySelector("[data-chat-overlay-trigger=model]") as any;
  let fiber = trigger?.[Object.keys(trigger ?? {}).find(key => key.startsWith("__reactFiber$")) ?? ""];
  while (fiber) {
    if (fiber.type?.name === "ModelPicker" && typeof fiber.memoizedProps?.onChange === "function") return fiber.memoizedProps.onChange as (patch: any) => unknown;
    fiber = fiber.return;
  }
  throw Error("正式 ModelPicker 回调尚未挂载");
}
const invoke = (name: string, patch: any, capturedName?: string) => {
  const callback = capturedName ? captured.get(capturedName) : currentApply();
  if (!callback) throw Error("原回调不存在");
  results[name] = { pending: true };
  Promise.resolve().then(() => callback(patch)).then(value => { results[name] = { value: value === undefined ? "__undefined" : value }; }, error => { results[name] = { error: String(error) }; });
};
function Fixture() {
  const [active, assign] = useState<ChatController | null>(null);
  const [project, selectProject] = useState<string | undefined>();
  controller = active; setProject = selectProject;
  return <AppProvider><ToastProvider><div style={{ height: "100dvh", display: "flex", flexDirection: "column", minHeight: 0 }}>
    <div style={{ flex: "0 0 34px", display: "flex", alignItems: "center", padding: "0 14px", borderBottom: "1px solid var(--line)", fontSize: 11, color: "var(--muted)" }}>CR-141 · FEAT-014 · 正式回调隔离验证 <span id="fixture-current">{active?.currentId ?? "载入中"}</span></div>
    <main style={{ flex: 1, minHeight: 0, display: "flex" }}><ChatPanel variant="workbench" className="wb-chat-panel" height="100%" projectId={project} onController={assign} /></main>
  </div></ToastProvider></AppProvider>;
}
(window as any).__cr141F014Apply = {
  mainId, otherId, projectId, initialDraft,
  state: () => ({ currentId: controller?.currentId, sessions: copy(sessions), shown: copy(controller?.sessions ?? []), calls: copy(calls), pending: [...pending.keys()], results: copy(results), settingsEvents }),
  models: () => copy(models),
  fail: (kind: string) => { failNext = kind; }, hold: (kind: string) => { holdNext = kind; },
  release: (kind: string) => { const resolve = pending.get(kind); pending.delete(kind); resolve?.(); },
  apply: invoke, capture: (name: string) => captured.set(name, currentApply()),
  open: (id: string) => controller?.openSession(copy(session(id))), project: (value?: string) => setProject(value),
};
createRoot(document.getElementById("root")!).render(<Fixture />);
