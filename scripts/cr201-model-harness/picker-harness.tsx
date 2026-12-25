// CR-201 / FEAT-014 隔离组件验证夹具：真实 ModelPicker + ChatOverlayProvider + chat.css/model-picker.css + 合成候选与状态回执。
// 不连接真实 Tauri、路由配置、供应商或网络；不代表真实桌面/供应商可用性。
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { ChatOverlayProvider, useChatOverlay } from "@/modules/chat/overlay";
import { ModelPicker } from "@/modules/chat/ModelPicker";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/components/pane-resize.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/model-picker.css";
import { installScrollbarReveal } from "@/components/scrollbar";

const w = window as any;
installScrollbarReveal();

const mk = (providerId: string, providerName: string, protocol: string, modelId: string, displayName: string, opts: any = {}) => ({
  providerId, providerName, protocol, modelRowId: `${providerId}:${modelId}:${protocol}`, modelId, displayName,
  vision: opts.vision ?? true, defaultEffort: opts.defaultEffort ?? "medium",
  efforts: opts.efforts ?? { off: null, low: "low", medium: "medium", high: "high" },
  contextWindow: opts.contextWindow ?? 128000, maxTokens: opts.maxTokens ?? 8192,
});

const REAL_MODELS = [
  // OpenAI 官方（12）
  mk("openai", "OpenAI 官方", "openai", "gpt-6.2-sol", "gpt-6.2-sol", { contextWindow: 128000 }),
  mk("openai", "OpenAI 官方", "openai", "gpt-6.3-astra", "gpt-6.3-astra", { contextWindow: 200000 }),
  mk("openai", "OpenAI 官方", "openai", "gpt-6.1-terra", "gpt-6.1-terra", { contextWindow: 128000 }),
  mk("openai", "OpenAI 官方", "openai", "gpt-6-luna", "gpt-6-luna", { contextWindow: 64000, efforts: {} }),
  mk("openai", "OpenAI 官方", "openai", "gpt-6-sol", "gpt-6-sol", { contextWindow: 128000 }),
  mk("openai", "OpenAI 官方", "openai", "gpt-5.6-sol", "gpt-5.6-sol", { contextWindow: 128000, vision: false }),
  mk("openai", "OpenAI 官方", "openai", "gpt-5.6-terra", "gpt-5.6-terra", { contextWindow: 64000, vision: false, efforts: {} }),
  mk("openai", "OpenAI 官方", "openai", "gpt-5.6-luna", "gpt-5.6-luna", { contextWindow: 64000, vision: false, efforts: {} }),
  mk("openai", "OpenAI 官方", "openai", "gpt-5.5", "gpt-5.5", { contextWindow: 128000, vision: false }),
  mk("openai", "OpenAI 官方", "openai", "gpt-5.4", "gpt-5.4", { contextWindow: 64000, vision: false, efforts: {} }),
  mk("openai", "OpenAI 官方", "openai", "gpt-4o", "gpt-4o", { contextWindow: 128000, efforts: {} }),
  mk("openai", "OpenAI 官方", "openai", "gpt-4o-mini", "gpt-4o-mini", { contextWindow: 64000, efforts: {} }),
  // Anthropic 官方（6）
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-opus-5.6", "claude-opus-5.6", { contextWindow: 200000 }),
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-sonnet-5.6", "claude-sonnet-5.6", { contextWindow: 200000 }),
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-sonnet-5", "claude-sonnet-5", { contextWindow: 200000 }),
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-haiku-5.5", "claude-haiku-5.5", { contextWindow: 64000, efforts: {} }),
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-haiku-4.5", "claude-haiku-4.5", { contextWindow: 64000, efforts: {} }),
  mk("anthropic", "Anthropic 官方", "anthropic", "claude-opus-5.5", "claude-opus-5.5", { contextWindow: 200000 }),
  // Google 官方（5）
  mk("google", "Google 官方", "openai", "gemini-4-neon", "gemini-4-neon", { contextWindow: 200000 }),
  mk("google", "Google 官方", "openai", "gemini-4-argon", "gemini-4-argon", { contextWindow: 200000 }),
  mk("google", "Google 官方", "openai", "gemini-4-carbon", "gemini-4-carbon", { contextWindow: 128000 }),
  mk("google", "Google 官方", "openai", "gemini-3.8-flash", "gemini-3.8-flash", { contextWindow: 128000, efforts: {} }),
  mk("google", "Google 官方", "openai", "gemini-3.7-flash", "gemini-3.7-flash", { contextWindow: 64000, efforts: {} }),
];

const CUSTOM_ROUTES: [string, string, number, boolean][] = [
  ["route-1", "主力编码顺序池", 128000, true],
  ["route-2", "极速响应池", 64000, false],
  ["route-3", "多供应商轮流均衡", 128000, true],
  ["route-4", "旗舰权重分流", 200000, true],
  ["route-5", "深夜备用组", 64000, false],
  ["route-6", "长上下文优先", 200000, true],
];
const customRoutes = (protocol: string) =>
  CUSTOM_ROUTES.map(([id, name, ctx, vision]) =>
    mk("__route_groups__", "路由组", protocol, `${id}::${protocol}`, name, { contextWindow: ctx, vision, efforts: id === "route-2" || id === "route-5" ? {} : undefined }));
const autoCandidate = (protocol: string) =>
  mk("__route_groups__", "路由组", protocol, `route-auto::${protocol}`, "Auto", { contextWindow: 128000 });

const CLI_CANDIDATES = [
  { id: "claude", package: "@anthropic-ai/claude-code", enabled: true, installState: "installed", version: "1.0.100" },
  { id: "codex", package: "@openai/codex", enabled: true, installState: "installed", version: "1.2.0" },
  { id: "grok", package: "@xai/grok-cli", enabled: true, installState: "installed", version: "1.0.0" },
];

function buildScene(name: string) {
  const all = [...REAL_MODELS];
  const scenes: Record<string, any> = {
    ready: {
      runner: "platform", cliId: null, cliCandidates: [],
      selection: { providerId: "__route_groups__", modelId: "route-auto::openai", effort: null },
      models: [...all, autoCandidate("openai"), ...customRoutes("openai")],
      autoStatus: { enabled: true, hasValidMembers: true, protocols: ["openai", "anthropic"] },
    },
    "ready-fallback": {
      runner: "platform", cliId: null, cliCandidates: [],
      selection: { providerId: "__route_groups__", modelId: "route-1::openai", effort: "medium" },
      models: [...all, ...customRoutes("openai")],
      autoStatus: { enabled: true, hasValidMembers: true, protocols: ["openai"] },
    },
    unconfigured: {
      runner: "platform", cliId: null, cliCandidates: [],
      selection: { providerId: "__route_groups__", modelId: "route-1::openai", effort: "medium" },
      models: [...all, ...customRoutes("openai")],
      autoStatus: { enabled: true, hasValidMembers: false, protocols: [] },
    },
    disabled: {
      runner: "platform", cliId: null, cliCandidates: [],
      selection: { providerId: "__route_groups__", modelId: "route-1::openai", effort: "medium" },
      models: [...all, ...customRoutes("openai")],
      autoStatus: { enabled: false, hasValidMembers: true, protocols: ["openai"] },
    },
    incompatible: {
      runner: "cli", cliId: "claude", cliCandidates: CLI_CANDIDATES,
      selection: { providerId: "__route_groups__", modelId: "route-1::anthropic", effort: "medium" },
      models: [...all, ...customRoutes("anthropic")],
      autoStatus: { enabled: true, hasValidMembers: true, protocols: ["openai"] },
    },
    "incompatible-codex": {
      runner: "cli", cliId: "codex", cliCandidates: CLI_CANDIDATES,
      selection: { providerId: "__route_groups__", modelId: "route-1::openai", effort: "medium" },
      models: [...all, ...customRoutes("openai")],
      autoStatus: { enabled: true, hasValidMembers: true, protocols: ["anthropic"] },
    },
    openai: {
      runner: "platform", cliId: null, cliCandidates: [],
      selection: { providerId: "openai", modelId: "gpt-6.2-sol", effort: "medium" },
      models: [...all, autoCandidate("openai"), ...customRoutes("openai")],
      autoStatus: { enabled: true, hasValidMembers: true, protocols: ["openai", "anthropic"] },
    },
  };
  return scenes[name] || scenes.ready;
}

const sceneName = new URLSearchParams(location.search).get("scene") || "ready";
const fixture = buildScene(sceneName);
w.__pickerMock = { autoStatus: fixture.autoStatus, statusCalls: 0 };
w.__pickerInit = fixture;
w.__TAURI_INTERNALS__ = {};
w.__ipc = async (cmd: string) => {
  if (cmd === "get_theme") return "light";
  if (cmd === "get_setting") return null;
  if (cmd === "model_routing_auto_status") {
    w.__pickerMock.statusCalls += 1;
    const status = w.__pickerMock.autoStatus;
    if (status === "reject") throw new Error("模拟状态接口失败");
    return structuredClone(status);
  }
  return null;
};

function PickerHost() {
  const overlay = useChatOverlay();
  const [selection, setSelection] = useState(fixture.selection);
  const [models, setModels] = useState(fixture.models);
  const patches = useRef<any[]>([]);
  useEffect(() => {
    w.__pickerTest = {
      scene: sceneName,
      models: () => models,
      state: () => selection,
      patches: () => patches.current,
      setModels: (next: any) => setModels(next),
      setSelection: (next: any) => setSelection(next),
    };
  });
  const picker = useMemo(() => (
    <ModelPicker
      addControl={<span className="harness-plus" aria-hidden="true">＋</span>}
      sendControl={<button type="button" className="chat-send" aria-label="发送">发送</button>}
      cliId={fixture.cliId}
      providerId={selection.providerId}
      modelId={selection.modelId}
      effort={selection.effort}
      permissionId="default"
      cliCandidates={fixture.cliCandidates}
      models={models}
      onChange={async (patch: any) => {
        patches.current.push(JSON.parse(JSON.stringify(patch)));
        setSelection((prev: any) => ({
          ...prev,
          ...(patch.providerId !== undefined ? { providerId: patch.providerId } : {}),
          ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
          ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
        }));
        return true;
      }}
      runner={fixture.runner}
      onRuntimeChange={() => {}}
      platformPermission={fixture.runner === "platform" ? "limited" : undefined}
      onPlatformPermissionChange={() => {}}
    />
  ), [models, selection]);
  return (
    <div ref={overlay.scopeRef} className="harness-shell">
      <div className="chat-composer-wrap">
        <div className="chat-composer">
          <div className="chat-tools">{picker}</div>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>
      <ChatOverlayProvider>
        <PickerHost />
      </ChatOverlayProvider>
    </ToastProvider>
  </AppProvider>,
);
