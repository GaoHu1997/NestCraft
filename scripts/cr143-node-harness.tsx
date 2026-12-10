import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { NodeConfigDrawer } from "@/modules/orchestration/NodeConfigDrawer";
import { newNode } from "@/modules/orchestration/templates";
import type { FlowDefinition } from "@/modules/orchestration/types";
import type { ModelCandidate, SdkState } from "@/api";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/orchestration/orchestration.css";
import "@/modules/orchestration/cr143.css";

const theme = new URLSearchParams(location.search).get("theme") ?? "light";
document.documentElement.dataset.theme = theme;
installScrollbarReveal();
const requests: string[] = [];
(window as any).__TAURI_INTERNALS__ = {
  invoke: async (command: string) => {
    requests.push(command);
    if (command === "orchestration_files") return Array.from({ length: 70 }, (_, index) => ({ name: `资料-${index + 1}.md`, path: `docs/资料-${index + 1}.md` }));
    if (command === "orchestration_cron_preview") return { times: (window as any).__CR143_NODE_PREVIEW_TIMES__ ?? [0, 1, 2, 3, 4].map(offset => Date.UTC(2026, 11, 8 + offset, 1)), timezone: "Asia/Shanghai", note: "隔离合成预览" };
    throw new Error(`隔离夹具未开放命令：${command}`);
  },
};
const models: ModelCandidate[] = [
  ["openai", "GPT-5.2 Codex"], ["openai", "GPT-5.2"], ["anthropic", "Claude Sonnet 4.5"], ["anthropic", "Claude Opus 4.5"], ["openai", "Grok Code"],
].map(([protocol, modelId]) => ({ providerId: protocol, providerName: "示例供应商", protocol, modelId, modelRowId: modelId, displayName: modelId,
  vision: false, defaultEffort: "", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: 128000, maxTokens: 8192 }));
const clis: SdkState[] = ["claude", "codex", "grok"].map(id => ({ id, package: "合成目录", enabled: true, installState: "installed", version: "fixture", path: null }));
const blank: FlowDefinition = { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [], edges: [] };

function fromDesign(task: any): FlowDefinition {
  const kinds: Record<string, string> = { execution: "exec", decision: "branch", merge: "join" };
  return {
    schemaVersion: 1, direction: task.template === "reverse" ? "reverse" : "forward", origin: "manual",
    nodes: task.nodes.map((item: any) => ({ id: item.id, type: kinds[item.kind] ?? item.kind, title: item.title, x: 0, y: 0, config: {
      trigger: task.schedule.mode, ...task.schedule, source: item.kind === "decision" ? "review" : undefined,
      expression: 'verdict == "pass"', maxReturns: item.maxReturns, cli: item.cli?.toLowerCase(), providerId: item.cli === "Claude" ? "anthropic" : "openai", model: item.model,
      effort: "", permission: "plan", prompt: item.prompt, input: item.input, reference: item.reference, outputLabel: item.output,
      members: item.reviewers?.map((member: any, index: number) => ({ id: `member-${index}`, cli: member.cli.toLowerCase(), providerId: member.cli === "Claude" ? "anthropic" : "openai", model: member.model, effort: "", role: member.prompt })),
      inputFiles: [],
    } })),
    edges: task.edges.map((item: any, index: number) => ({ id: `edge-${index}`, from: item.from, to: item.to, kind: item.type === "return" ? "return" : undefined,
      condition: item.type === "return" ? "false" : task.nodes.find((node: any) => node.id === item.from)?.kind === "decision" ? "true" : null })),
  } as FlowDefinition;
}

function Harness() {
  const [definition, setDefinition] = useState(blank);
  const [selected, setSelected] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const [disabled, setDisabled] = useState(false);
  (window as any).CR143Node = {
    loadDesignTask: (task: any) => { setDefinition(fromDesign(task)); setSelected(null); },
    select: setSelected,
    state: () => ({ definition, selected, changes, requests: [...requests] }),
    disabled: setDisabled,
  };
  return <><header style={{ height: 54, borderBottom: "1px solid var(--line)", padding: "14px 20px" }}>NestCraft · 预约服务 · 节点组件隔离夹具</header>
    <main className="orch-panel orch-cr143" style={{ height: "calc(100dvh - 54px)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: 20 }}>{definition.nodes.map(node => <button id={`open-${node.id}`} className="orch-btn" key={node.id} onClick={() => setSelected(node.id)}>{node.title}</button>)}</div>
      <p style={{ padding: 20 }}>全部为合成资料与目录。未连接数据库、真实 CLI、模型或安装版。</p>
      {selected && <NodeConfigDrawer key={selected} projectId="cr143-isolated-node" scope="code" definition={definition}
        node={definition.nodes.find(node => node.id === selected) ?? null} edge={null} disabled={disabled} models={models} clis={clis} reviewClis={["claude", "codex"]}
        createNode={kind => newNode(kind, definition.nodes.length, models, clis, ["claude", "codex"])}
        onChange={next => { setDefinition(next); setChanges(count => count + 1); }} onClose={() => setSelected(null)}
        onDelete={id => { setDefinition(value => ({ ...value, nodes: value.nodes.filter(node => node.id !== id), edges: value.edges.filter(edge => edge.from !== id && edge.to !== id) })); setSelected(null); }} />}
    </main></>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
