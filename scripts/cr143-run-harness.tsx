import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { RunView } from "../src/modules/orchestration/RunView";
import type { FlowSummary, NodeMessage, NodeRun, RunDetail } from "../src/modules/orchestration/types";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/modules/orchestration/orchestration.css";
import "../src/modules/orchestration/cr143.css";

interface FixtureData { flows: FlowSummary[]; runs: RunDetail[]; capturedAt: number }
interface FixtureCall { command: string; args: Record<string, unknown> }
interface FixtureWindow extends Window {
  __CR143_FIXTURE__: FixtureData;
  __CR143_RUN_HARNESS__: { calls: FixtureCall[]; getRuns: () => RunDetail[]; messageMode: string };
  __TAURI_INTERNALS__: Record<string, unknown>;
  __TAURI_EVENT_PLUGIN_INTERNALS__: Record<string, unknown>;
}

const fixtureWindow = window as unknown as FixtureWindow;
const query = new URLSearchParams(location.search);
const theme = query.get("theme") === "dark" ? "dark" : "light";
const scene = query.get("scene") ?? "run";
const messageMode = query.get("messages") ?? "full";
const data = structuredClone(fixtureWindow.__CR143_FIXTURE__);
const projectId = "cr143-isolated-project";
const calls: FixtureCall[] = [];
let runs = data.runs;
const first = runs[0];
const sourceStatus = scene === "success" ? "succeeded" : scene === "cancelled" ? "cancelled" : scene === "failed" ? "failed" : "running";
if (scene === "empty") runs = [];
else if (first && ["success", "cancelled", "failed", "rework", "all-states"].includes(scene)) {
  first.status = sourceStatus;
  first.endedAt = sourceStatus === "running" ? null : data.capturedAt + 60000;
  first.nodes = first.nodes.map((node, index) => {
    const status = scene === "all-states" ? ["pending", "running", "succeeded", "failed", "skipped", "cancelled", "rework"][index % 7]
      : scene === "rework" ? node.nodeId === "work" ? "running" : node.type === "end" ? "pending" : "succeeded"
      : scene === "success" ? "succeeded" : index < 3 ? "succeeded" : index === 3 ? sourceStatus : sourceStatus === "failed" ? "skipped" : "cancelled";
    return { ...node, status, attempt: scene === "rework" && node.nodeId === "work" ? 2 : 1,
      output: status === "succeeded" ? node.output ?? `${node.title}已有的最终结果。` : null,
      reason: status === "failed" ? "隔离夹具：CLI 连接中断" : null,
      failureClass: status === "failed" ? "exec_failed" : null };
  });
  first.reason = scene === "failed" ? "节点执行失败，下游已停止。点击失败节点查看原因。" : scene === "rework" ? "评审未通过，正在沿退回线修改。第 2 次尝试 · 最多 3 次返工。" : null;
}
if (first && query.has("attempts")) {
  const current = first.nodes.find(node => node.nodeId === "work")!;
  const previous = structuredClone(current);
  previous.id += "-previous";
  previous.status = "failed";
  previous.reason = "历史尝试的失败记录";
  previous.config.prompt = "历史尝试提示词，只属于第一次尝试。";
  previous.output = "历史尝试已有最终结果。";
  first.history = [...first.history, previous];
  current.attempt = 2;
  current.config.prompt = "当前尝试提示词，只属于第二次尝试。";
}
if (first && messageMode === "missing") {
  first.nodes = first.nodes.map(node => ({ ...node, output: null, artifact: null }));
}

const messagesFor = (run: RunDetail, node: NodeRun): NodeMessage[] => {
  if (messageMode === "error") throw new Error("隔离夹具：会话暂不可读");
  if (messageMode === "missing" || messageMode === "final") return [];
  if (!["exec", "review"].includes(node.type)) return [];
  const prefix = `${node.id}:message:`;
  const contents: Array<[NodeMessage["role"], string, Record<string, unknown>]> = [
    ["user", String(node.config.prompt ?? ""), { cli: node.config.cli, model: node.config.model }],
    ["assistant", "我会先核对输入资料，再完成当前节点的工作，并将结果写入指定文件。", { cli: node.config.cli }],
    ["tool_use", "read_file", { toolId: `${node.id}:read`, input: { path: node.config.inputMaterials ?? "项目资料" }, cli: node.config.cli }],
    ["tool_result", `已读取输入资料：${String(node.config.inputMaterials ?? "当前项目资料")}`, { toolId: `${node.id}:read`, cli: node.config.cli }],
    ["assistant", "已核对当前任务的范围与上游输出。\n\n1. 资料中的目标和约束完整。\n2. 本次只处理当前节点负责的内容。\n3. 需要补充的事项将随结果一并列出。", { cli: node.config.cli }],
    ["tool_use", "write_file", { toolId: `${node.id}:write`, input: { path: node.config.outputName, content: node.output ?? "整理本次节点结果。" }, cli: node.config.cli }],
    ["tool_result", "已记录本次结果。", { toolId: `${node.id}:write`, cli: node.config.cli }],
    ["assistant", run.status === "failed" ? "连接中断后未继续执行，没有新的输出结果。" : "结果包含本次处理的内容、依据与未解决事项。后续节点将读取这份文件继续工作。", { cli: node.config.cli, final: true }],
  ];
  const tools = query.get("tools");
  if (tools === "orphan") contents.splice(2, 1);
  else if (tools === "partial") contents.splice(3, 1);
  else if (tools === "interleaved") [contents[3], contents[4]] = [contents[4], contents[3]];
  else if (tools === "failed") contents[3] = ["tool_result", "隔离夹具：文件读取失败。", { ...contents[3][2], isError: true, exitCode: 1 }];
  if (query.has("longtool")) contents[3] = ["tool_result", Array.from({ length: 45 }, (_, index) => `归档工具结果 ${index + 1}：保留本次读取的原始正文与来源。`).join("\n"), contents[3][2]];
  if (query.has("long")) for (let index = 0; index < 18; index++) contents.push(["assistant", `隔离归档记录 ${index + 1}：${"保留原始事实与当前范围，不补造执行过程。".repeat(12)}`, { cli: node.config.cli }]);
  return contents.map(([role, content, meta], index) => ({ id: prefix + index, runId: messageMode === "foreign" ? "foreign-run" : run.id, nodeRunId: node.id, seq: index + 1, role, content, meta, createdAt: data.capturedAt + index * 1000 }));
};

const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command.startsWith("plugin:event|")) return 1;
  if (command === "orchestration_run_list") {
    if (scene === "error") throw new Error("隔离夹具：运行记录读取失败");
    if (scene === "loading") return new Promise(() => {});
    const list = runs.filter(run => !args.flowId || run.flowId === args.flowId);
    return structuredClone(scene === "foreign" ? list.map(run => ({ ...run, projectId: "foreign-project" })) : list);
  }
  if (command === "orchestration_run_get") {
    if (scene === "detail-error") throw new Error("隔离夹具：运行详情读取失败");
    if (scene === "loading") return new Promise(() => {});
    const run = runs.find(item => item.id === args.runId);
    if (!run || args.projectId !== projectId) throw new Error("隔离夹具：运行不属于当前项目");
    return structuredClone(scene === "detail-foreign" ? { ...run, projectId: "foreign-project" } : run);
  }
  if (command === "orchestration_node_messages") {
    const run = runs.find(item => item.id === args.runId);
    const node = run && [...run.nodes, ...run.history].find(item => item.id === args.nodeRunId);
    if (!run || !node || args.projectId !== projectId) throw new Error("隔离夹具：尝试不属于本次运行");
    return structuredClone(messagesFor(run, node));
  }
  if (command === "orchestration_run_cancel") {
    const run = runs.find(item => item.id === args.runId)!;
    run.status = "stopping";
    return structuredClone(run);
  }
  if (command === "get_theme") return theme;
  throw new Error(`隔离夹具禁止的命令：${command}`);
};

fixtureWindow.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined, convertFileSrc: (path: string) => path };
fixtureWindow.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
fixtureWindow.__CR143_RUN_HARNESS__ = { calls, getRuns: () => structuredClone(runs), messageMode };
document.documentElement.dataset.theme = theme;
installScrollbarReveal();

function Fixture() {
  const [sessionOpen, setSessionOpen] = useState(false);
  const [currentRun, setCurrentRun] = useState<RunDetail | null>(null);
  const name = data.flows[0]?.name ?? "预约主流程交付";
  return <ToastProvider>
    <header className="fixture-appbar"><span className="fixture-brand"><img src="/docs/UI/brand-assets-v2/favicon.png" alt="" /><b>栖造</b></span><span className="fixture-project">预约服务</span><nav className="fixture-nav"><span>需求</span><span className="selected">任务</span></nav><span className="fixture-spacer" /><small className="fixture-synthetic">组件验证 · 合成样例</small><span className="fixture-theme">◐</span></header>
    <div className={`fixture-workspace orch-panel orch-cr143${sessionOpen ? " session" : ""}`}>
      <aside className="fixture-sidebar"><h2>编排</h2><div className="fixture-search"><input aria-label="搜索任务" placeholder="搜索任务" readOnly /></div><div className="fixture-task-list">{data.flows.map((flow, index) => <div className={`fixture-task-row${index === 0 ? " selected" : ""}`} key={flow.id}><i className={`fixture-dot ${index === 0 ? currentRun?.status ?? "running" : ""}`} /><span>{flow.name}</span></div>)}</div><div className="fixture-sidebar-foot">所有任务统一在这里管理</div></aside>
      <main className="fixture-main"><header className="fixture-task-header"><div className="fixture-title"><h1>{name}</h1><button className="fixture-copy" aria-label="复制任务编码">⧉</button><span className={`cr143-run-badge ${currentRun?.status ?? "running"}`}>{currentRun?.status === "succeeded" ? "成功" : currentRun?.status === "failed" ? "失败" : currentRun?.status === "cancelled" ? "已停止" : "运行中"}</span><span className="fixture-spacer" /><button className="fixture-stop" disabled>停止</button></div><div className="fixture-description"><span>开始于 {new Date(data.capturedAt).toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}</span><span>·</span><span>手动执行</span><span>·</span><span>第 1 次尝试</span></div><div className="fixture-viewbar"><span>流程</span><span className="selected">运行记录</span><small className="fixture-save">✓ 已自动保存</small></div></header>
        <div className="fixture-run-body"><RunView projectId={projectId} flows={data.flows} initialFlowId={data.flows[0]?.id ?? null} initialRunId={scene === "empty" ? null : data.runs[0]?.id ?? null} authorized active onSessionChange={setSessionOpen} onRunChange={setCurrentRun} /></div>
      </main>
    </div>
  </ToastProvider>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
