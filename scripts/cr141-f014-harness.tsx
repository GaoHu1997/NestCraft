// CR-141 / FEAT-014：正式模型与浮层组件隔离夹具。记忆仅为前端合成回执，DB行为另跑Rust。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker, effectiveEfforts } from "@/modules/chat/ModelPicker";
import { Composer } from "@/modules/chat/Composer";
import { ChatOverlayProvider, useChatOverlay } from "@/modules/chat/overlay";
import { AppProvider, useApp } from "@/store/app";
import type { ModelCandidate } from "@/api";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";

installScrollbarReveal();
const model = (providerId: string, providerName: string, modelId: string, displayName: string): ModelCandidate => ({
  providerId, providerName, modelId, displayName, protocol: "openai", modelRowId: `${providerId}-${modelId}`,
  vision: true, contextWindow: 128000, maxTokens: 8192, efforts: { off: null, low: "low", medium: "medium", high: "high" }, defaultEffort: "medium",
});
// 前两组沿用 v4 样例。两侧滚动验证均为末 16 个空组加入同名合成候选。
const normalModels = [model("p", "示例供应商", "model-a", "模型 A"), model("p", "示例供应商", "model-b", "模型 B"),
  ...Array.from({ length: 11 }, (_, i) => model("p", "示例供应商", `model-${i + 2}`, `示例模型 ${String(i + 3).padStart(2, "0")}`)),
  model("p", "示例供应商", "route-r", "路由组 R"),
  model("p2", "供应商 2", "model-a", "模型 A"),
  ...Array.from({ length: 7 }, (_, i) => model("p2", "供应商 2", `model-${i + 15}`, `示例模型 ${String(i + 16).padStart(2, "0")}`)),
  ...Array.from({ length: 16 }, (_, i) => model(`provider-${i + 2}`, `供应商 ${i + 3}`, "model-a", "模型 A")),
];
const routeModels = [
  model("__route_groups__", "路由组", "route-a::openai", "路由组 R"),
  { ...model("__route_groups__", "路由组", "route-a::anthropic", "路由组 R"), protocol: "anthropic" },
];
type Choice = { providerId: string; modelId: string; effort: string | null };
type Patch = Parameters<Parameters<typeof ModelPicker>[0]["onChange"]>[0] & { expectedProviderId?: string; expectedModelId?: string };
const stableKey = (providerId: string, modelId: string) => `${providerId}\0${providerId === "__route_groups__" ? modelId.replace(/::(?:openai|anthropic)$/, "") : modelId}`;
const initialChoice: Choice = { providerId: "p", modelId: "model-a", effort: "high" };
const memory = new Map([[stableKey("p", "model-a"), "high"], [stableKey("p", "model-b"), "low"], [stableKey("p2", "model-a"), "medium"], [stableKey("__route_groups__", "route-a::openai"), "high"]]);
const requests: Patch[] = [];

function Panel() {
  const overlay = useChatOverlay();
  const { setThemeMode } = useApp();
  const [choice, setChoice] = useState<Choice>(initialChoice);
  const [models, setModels] = useState(normalModels);
  const [failSave, setFailSave] = useState(false);
  const [draft, setDraft] = useState("保留这段尚未发送的草稿");
  const [actions, setActions] = useState(0);
  const apply = (patch: Patch) => {
    requests.push(structuredClone(patch));
    if (failSave) return false;
    if ((patch.expectedProviderId && patch.expectedProviderId !== choice.providerId) ||
      (patch.expectedModelId && stableKey(patch.expectedProviderId!, patch.expectedModelId) !== stableKey(choice.providerId, choice.modelId))) {
      return false;
    }
    const providerId = patch.providerId ?? choice.providerId, modelId = patch.modelId ?? choice.modelId;
    const candidate = models.find(m => m.providerId === providerId && m.modelId === modelId);
    if (!candidate) return false;
    const valid = effectiveEfforts(candidate.efforts);
    if (Object.keys(candidate.efforts).length && !valid.length) return false;
    const same = stableKey(providerId, modelId) === stableKey(choice.providerId, choice.modelId);
    const expected = patch.effort !== undefined ? patch.effort : same ? choice.effort : memory.get(stableKey(providerId, modelId));
    const effort = expected && valid.includes(expected) ? expected : candidate.defaultEffort && valid.includes(candidate.defaultEffort) ? candidate.defaultEffort : valid[0] ?? null;
    if (patch.effort !== undefined) memory.set(stableKey(providerId, modelId), patch.effort);
    setChoice({ providerId, modelId, effort });
    return true;
  };
  (window as any).__cr141F014 = {
    state: () => ({ choice, requests: structuredClone(requests), actions }),
    fixture: () => normalModels,
    theme: setThemeMode,
    models: (kind: string) => {
      setFailSave(kind === "save-failed");
      if (kind === "reset") {
        memory.set(stableKey("p", "model-a"), "high");
        memory.set(stableKey("p", "model-b"), "low");
        setChoice(initialChoice);
      }
      setModels(kind === "no-valid" ? normalModels.map(m => m.modelId === "model-a" && m.providerId === "p" ? { ...m, efforts: { high: " " }, defaultEffort: "high" } : m)
        : kind === "removed" ? normalModels.filter(m => m.modelId !== "model-a" || m.providerId !== "p")
          : kind === "route" ? [...normalModels, ...routeModels] : kind === "empty" ? [] : normalModels);
    },
    selectRouteProtocol: () => { setChoice(c => ({ ...c, modelId: c.modelId.endsWith("::openai") ? "route-a::anthropic" : "route-a::openai" })); },
    remember: (providerId: string, modelId: string, effort: string) => { memory.set(stableKey(providerId, modelId), effort); },
    forget: (providerId: string, modelId: string) => { memory.delete(stableKey(providerId, modelId)); },
    hiddenScope: (visible: boolean) => { const panel = document.querySelector(".chat-panel") as HTMLElement; panel.hidden = !visible; },
  };
  return <div ref={overlay.scopeRef} className="chat-panel chat-panel-workbench" style={{ width: "min(100%, 1100px)", height: "100vh", margin: "0 auto", display: "flex", flexDirection: "column" }}>
    <header className="chat-head"><b>切换模型与思考等级</b><button id="outside-action" onClick={() => setActions(n => n + 1)}>外部原操作</button><button id="open-modal" onClick={() => (document.querySelector("#visible-modal") as HTMLDialogElement).showModal()}>真正审批模态</button></header>
    <div className="chat-msgs" style={{ flex: 1 }}><div className="msg user"><div className="msg-body">切换模型后，保留每个模型上次选择的思考等级。</div></div><div className="msg assistant"><div className="msg-body"><p>模型 A 记住 High，模型 B 记住 Low。切回各模型时恢复自己的档位。</p><p>在下方打开模型菜单，可以连续切换并调整。点击外部关闭；菜单内选择不关闭。</p></div></div></div>
    <div className="chat-composer-wrap"><Composer scopeKey="cr141-f014-isolated" sessions={[]} value={draft} streaming={false}
      runner="platform" onChange={setDraft} onSend={async () => false} onStop={() => {}}
      renderControls={({ add, send }) => <ModelPicker addControl={add} sendControl={send} cliId={null} providerId={choice.providerId}
        modelId={choice.modelId} effort={choice.effort} cliCandidates={[]} models={models} runner="platform"
        platformPermission="limited" onChange={apply} onRuntimeChange={() => {}} />} /></div>
    <dialog id="closed-modal" aria-modal="true"><p>关闭后仍保留的审批 DOM</p></dialog>
    <section hidden><div aria-modal="true" role="dialog">隐藏页签中的模态</div></section>
    <div id="transparent-modal" aria-modal="true" role="dialog" style={{ visibility: "hidden" }}>不可见模态</div>
    <dialog id="visible-modal" aria-modal="true"><p>实际可见审批模态</p><button id="close-modal" onClick={() => (document.querySelector("#visible-modal") as HTMLDialogElement).close()}>关闭审批</button></dialog>
  </div>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ChatOverlayProvider><Panel /></ChatOverlayProvider></AppProvider>);
