import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const playwrightPath =
  process.env.PLAYWRIGHT_ENTRY ||
  "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(playwrightPath).href);

const root = process.cwd();
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runId = `run-${stamp}-${randomUUID().slice(0, 8)}`;
const outBase = path.resolve(root, "docs/Test/cr155-v2.3-software");
const out = path.join(outBase, runId);
await mkdir(outBase, { recursive: true });
await mkdir(out); // 唯一新目录，绝不覆盖任何旧证据

const sha256 = value => createHash("sha256").update(value).digest("hex");
const softwareSourcePaths = [
  "src/modules/orchestration/api.ts",
  "src/modules/orchestration/types.ts",
  "src/modules/orchestration/NodeInspector.tsx",
  "src/modules/orchestration/NodeTerminalConfig.tsx",
  "src/modules/orchestration/NodeToolApprovals.tsx",
  "src/modules/orchestration/RunNodePopover.tsx",
  "src/modules/orchestration/cr155-v23.css",
  "src/modules/orchestration/orchestration.css",
  "src/components/scrollbar.ts",
  "scripts/verify-cr155-v23-software.mjs",
];
const sources = await Promise.all(
  softwareSourcePaths.map(async rel => ({
    path: rel,
    sha256: sha256(await readFile(path.resolve(root, rel))),
  })),
);

const result = {
  version: "UI-CR155-v2.3-software",
  designBaseline: {
    version: "UI-CR155-v2.3",
    sourceHash: "320c0f42a93514a4d2cc052f633eb833b318aa859803fb53b08e08c904c6aa40",
    scenesRoot: "docs/Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c",
  },
  runId,
  startedAt: new Date().toISOString(),
  sourceHash: sha256(JSON.stringify(sources)),
  sources,
  outDir: out,
  environment: {
    platform: process.platform,
    node: process.version,
    zoom: "100%",
    deviceScaleFactor: 1,
    hideScrollbarsRemoved: true,
  },
  checks: [],
  failures: [],
  images: [],
  scrollSequences: [],
  pageErrors: [],
  externalRequests: [],
  limits: [
    "使用真实生产 React 组件（NodeConfigDrawer/NodeInspector/NodeTerminalConfig/NodeSession/NodeToolApprovalPanel/RunNodePopover）与生产 CSS 及全局 700ms installScrollbarReveal。",
    "通过 esbuild 替换 @tauri-apps/api/core 模拟 IPC 响应；尚未接入真实桌面端 Tauri 宿主与 src-tauri/src/lib.rs 命令注册。",
    "自动断言/DOM 检查不替代真实逐图视觉审查，需用 read_image 逐对核验成对截图。",
  ],
};

function check(name, pass, detail) {
  const rec = { name, pass: !!pass, ...(detail === undefined ? {} : { detail }) };
  result.checks.push(rec);
  if (!pass) result.failures.push(rec);
}

const harness = `
import React, { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { NodeConfigDrawer } from "./src/modules/orchestration/NodeConfigDrawer.tsx";
import { NodeSession } from "./src/modules/orchestration/NodeSession.tsx";
import { NodeToolApprovalPanel } from "./src/modules/orchestration/NodeToolApprovals.tsx";
import { RunNodePopover } from "./src/modules/orchestration/RunNodePopover.tsx";
import "./src/theme/tokens.css";
import "./src/theme/base.css";
import "./src/theme/workbench.css";
import "./src/theme/icons.css";
import "./src/theme/cr044.css";
import "./src/theme/tab-overflow.css";
import "./src/theme/cr051.css";
import "./src/theme/cr051-v6.css";
import "./src/theme/cr128.css";
import "./src/modules/orchestration/orchestration.css";
import "./src/modules/orchestration/cr143.css";
import "./src/modules/orchestration/cr143-node.css";
import "./src/modules/orchestration/cr143-run.css";
import "./src/modules/orchestration/cr155-approvals.css";
import { installScrollbarReveal } from "./src/components/scrollbar.ts";

installScrollbarReveal();

const DEMO_INSTALLATIONS = [
  {
    id: "verifier-demo-01",
    identityHash: "8d264a102d85dc665d84ac9205339e6da5cab916940c756c51cecebb9463b50a0",
    version: "Codex 0.166.0",
    createdAt: 1766196000000,
    valid: true,
    blockers: [],
  },
  {
    id: "verifier-demo-02",
    identityHash: "c5efcae8d9283f61b70225d61f1490629b09863d7216b811f1909c439dd7d388",
    version: "Codex 0.165.0",
    createdAt: 1766109600000,
    valid: false,
    blockers: ["固定版本／签名 hash 不匹配，旁置 runner 校验未通过"],
  },
];

const DEMO_PROGRAMS = [
  {
    alias: "node",
    label: "Node.js",
    program: "C:\\\\DesignDemo\\\\approved-programs\\\\node.exe",
    identity: {
      path: "C:\\\\DesignDemo\\\\approved-programs\\\\node.exe",
      sha256: "1ec79855725eb0a9a8cfd983d2e0d3494dc3b8b910af6df6f6cbfd91d412eaf9",
      bytes: 72410112,
    },
    valid: true,
    blockers: [],
  },
  {
    alias: "git",
    label: "Git",
    program: "C:\\\\DesignDemo\\\\approved-programs\\\\git.exe",
    identity: {
      path: "C:\\\\DesignDemo\\\\approved-programs\\\\git.exe",
      sha256: "544a0e45e44a45449d273e1c3c10d77dab8f70f52489cfb66a3e455c1a8aa8ae",
      bytes: 49216,
    },
    valid: true,
    blockers: [],
  },
  {
    alias: "dotnet",
    label: ".NET / dotnet",
    program: "C:\\\\DesignDemo\\\\approved-programs\\\\dotnet.exe",
    identity: {
      path: "C:\\\\DesignDemo\\\\approved-programs\\\\dotnet.exe",
      sha256: "70742d758e5a2bfba9a898022a5750ed7789f86ccfca70894005a62e0145ee41d4",
      bytes: 162816,
    },
    valid: true,
    blockers: [],
  },
  {
    alias: "node_old",
    label: "Node.js 旧标识",
    program: "C:\\\\DesignDemo\\\\approved-programs\\\\old-node.exe",
    identity: {
      path: "C:\\\\DesignDemo\\\\approved-programs\\\\old-node.exe",
      sha256: "578bf77dfd1d050485a2252d02fe1f8caa60893c138d41552ecb48f936c22e63b",
      bytes: 68112000,
    },
    valid: false,
    blockers: ["宿主批准标识已失效，不能选择"],
  },
];

const mockState = {
  capMode: "ready",
  canRegister: true,
  pickReturn: "C:\\\\DesignDemo\\\\helper-demo-03",
  extraInstallations: [],
  registerDelayMs: 180,
};
window.__mockTerminal = mockState;

window.__invokeHandler = async (cmd, payload) => {
  if (cmd === "orchestration_files") return [];
  if (cmd === "orchestration_node_command_capabilities") {
    if (mockState.capMode === "loading") {
      await new Promise(() => {});
    }
    if (mockState.capMode === "error") {
      throw new Error("VERIFIER_CONFIGURATION_UNAVAILABLE:HOST_REGISTRY_UNREACHABLE");
    }
    const installations =
      mockState.capMode === "empty"
        ? [...mockState.extraInstallations]
        : [...DEMO_INSTALLATIONS, ...mockState.extraInstallations];
    return {
      projectId: payload?.projectId || "proj-demo-031",
      installations,
      programs: DEMO_PROGRAMS,
      canRegister: mockState.canRegister,
      selectedInstallationId: null,
      trustedPrograms: [],
      registryBlockers: [],
      workDirectory: "node.root",
      shellAllowed: false,
      network: "inherits_node_permission",
      permissionRequired: true,
      automaticTrust: false,
    };
  }
  if (cmd === "pick_project_directory") {
    return mockState.pickReturn;
  }
  if (cmd === "orchestration_node_command_register") {
    await new Promise(r => setTimeout(r, mockState.registerDelayMs));
    const next = {
      id: "verifier-demo-03",
      identityHash: "8d264a102d85dc665d84ac9205339e6da5cab916940c756c51cecebb9463b50a0",
      version: "Codex 0.166.0",
      createdAt: Date.now(),
      valid: true,
      blockers: [],
    };
    if (!mockState.extraInstallations.some(item => item.id === next.id)) {
      mockState.extraInstallations = [...mockState.extraInstallations, next];
    }
    return next.id;
  }
  return [];
};

const model = (id, label, protocol = "openai") => ({
  providerId: "fixture-provider",
  providerName: "合成供应商",
  protocol,
  modelRowId: id,
  modelId: id,
  displayName: label,
  vision: false,
  defaultEffort: "medium",
  efforts: { off: null, low: "low", medium: "medium", high: "high" },
  contextWindow: 32768,
  maxTokens: 4096,
});
const permissions = [
  { id: "default", name: "默认模式", description: "默认策略" },
  { id: "auto", name: "自动审核", description: "自动审核" },
  { id: "agent", name: "代理模式", description: "工作区写入" },
  { id: "full", name: "完全访问", description: "完全访问" },
  { id: "plan", name: "规划模式", description: "只读规划" },
];
const executors = [
  { id: "codex", displayName: "Codex", available: true, reason: null, models: [model("codex-model", "GPT-5.2 Codex")], permissions, defaultPermission: "default" },
  { id: "claude", displayName: "Claude", available: true, reason: null, models: [model("claude-model", "Claude Sonnet 4.5", "anthropic")], permissions, defaultPermission: "default" },
];

const LONG_CONTENT = [
  "# 预约服务交付说明", "", "范围：取消预约后的名额回补，仅当前项目资料。",
  "保留运营已经修改的正文，不覆盖历史验收记录。", "", "## 本次核对",
  "1. 取消仅针对参与者本人的有效预约。", "2. 重复取消保持幂等，不重复释放名额。",
  "3. 满额与余量更新使用同一个容量边界。", "4. 失败时保留原记录并给出可恢复原因。",
  "5. 输出不包含账户凭据或项目外文件。", "6. 节点等待审批不暂停独立分支。",
  "7. 运行、节点、尝试与工具调用分别绑定。", "8. 参数改变必须创建新请求。",
  "9. 历史尝试不能恢复为当前批准。", "10. 只允许本次调用消费批准。",
  "11. 撤权或超时后不继续执行。", "12. 配置改变不能复用旧请求。",
  "13. 结果未知不得自动重放。", "14. 本说明仅用于 FEAT-031 软件对照验证。",
].join("\\n");

function makeApproval(opts) {
  const type = opts.toolType || "file";
  const decision = opts.decision || "pending";
  const attempt = opts.attempt ?? (opts.stale ? 1 : 2);
  const now = Date.now();
  const baseArgs =
    type === "file"
      ? { path: "docs/交付说明.md", content: LONG_CONTENT }
      : type === "platform"
        ? { projectId: "proj-demo-031", kind: "story", parentEntityId: "FEAT-031", title: "交付说明", content: LONG_CONTENT }
        : type === "mcp"
          ? { recordId: "demo-record-031", status: "prepared", notes: LONG_CONTENT }
          : {
              programAlias: "node",
              programHash: "1ec79855725eb0a9a8cfd983d2e0d3494dc3b8b910af6df6f6cbfd91d412eaf9",
              installationId: "verifier-demo-01",
              args: ["--check", "delivery-031.js"],
              cwdHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            };
  const args = opts.sensitive && type === "mcp"
    ? { ...baseArgs, authorization: "[不可执行的合成凭据占位]", exportPath: "C:\\\\DesignDemo\\\\private\\\\export.json" }
    : baseArgs;
  const toolName =
    type === "file"
      ? (opts.toolName || "fs_write")
      : type === "platform"
        ? "platform:write_requirement_doc"
        : type === "mcp"
          ? "mcp:mcp-demo-01:update_record"
          : "terminal:managed_command";
  const receipt = opts.receipt ?? (["completed", "failed", "blocked", "unknown", "cancelled"].includes(decision)
    ? (type === "terminal"
      ? {
          status: decision === "completed" ? "succeeded" : decision,
          phase: decision === "blocked" ? "not_started" : decision === "unknown" ? "workload_resumed" : "complete",
          exitCode: decision === "completed" ? 0 : decision === "failed" ? 2 : null,
          stdout: ["completed", "failed", "unknown"].includes(decision)
            ? Array.from({ length: 24 }, (_, i) => "校验日志 " + String(i + 1).padStart(2, "0") + "：核对受控终端执行身份、参数与回执完整性。").join("\\n")
            : "",
          stderr: decision === "failed" ? "命令校验失败：返回非零退出码。" : "",
          outputComplete: opts.incomplete ? false : decision !== "unknown",
          outputTruncated: false,
          treeStopped: decision !== "unknown",
          executed: !["blocked", "cancelled"].includes(decision),
          unknownReason: decision === "unknown" ? "已启动后无法确认进程树收尾，禁止自动重放。" : null,
          cleanupComplete: decision !== "unknown",
          cleanupError: decision === "unknown" ? "清理状态未知" : null,
          toolType: "terminal",
        }
      : {
          status: decision === "completed" ? "succeeded" : decision,
          executed: !["blocked", "cancelled"].includes(decision),
          isError: decision !== "completed",
          automaticReplayAllowed: false,
          content: decision === "blocked" ? "工具目录、权限或当前配置未满足前置条件。" : decision === "unknown" ? "外部副作用可能已发出，结果无法确认。" : "工具执行回执记录。",
          toolType: type,
        })
    : null);
  return {
    id: opts.id || ("approval-demo-" + type + "-1"),
    projectId: "proj-demo-031",
    runId: "flowrun-demo-031",
    nodeRunId: "node-run-work",
    attempt,
    executionAttemptId: opts.stale ? "attempt-demo-work-1" : "attempt-demo-work-2",
    toolCallId: opts.toolCallId || ("call-demo-" + type + "-1"),
    toolName,
    arguments: args,
    finalArgsHash: "20e3f5dda0e8976e33d8c72b5881f19cb87c303e6ae5a3aec496a0e220602187",
    decision,
    createdAt: now,
    expiresAt: decision === "expired" ? now - 1000 : now + 300000,
    serverAlias: type === "mcp" ? "user_mcp_4f0a" : null,
    permission: opts.permission || "default",
    network: (opts.permission === "full") ? "Allowed" : "Disabled",
    receipt,
    policyBypass: !!opts.policyBypass,
    configurationChanged: decision === "config_changed",
  };
}

function makeNodeRun(opts = {}) {
  return {
    id: "node-run-work",
    nodeId: "work",
    title: "实现任务",
    type: "exec",
    status: opts.status || "running",
    attempt: opts.attempt ?? 2,
    reason: opts.reason ?? null,
    failureClass: opts.failureClass ?? null,
    startedAt: Date.now() - 12000,
    endedAt: opts.endedAt ?? null,
    executionTaskId: "task-demo-031",
    executionAttemptId: opts.executionAttemptId ?? "attempt-demo-work-2",
    output: null,
    input: null,
    consumed: null,
    usage: { inputTokens: 120, outputTokens: 80, cacheTokens: null, cost: null },
    config: { cli: "codex", model: "GPT-5.2 Codex", permission: opts.permission || "default", prompt: "目标：实现任务。\\n\\n核对项目输入与约束并输出结果。" },
    artifact: null,
    review: null,
  };
}

function App() {
  const [spec, setSpec] = useState({ mode: "config", scenario: "selected", revision: 1 });
  const [definition, setDefinition] = useState(() => makeDefinition("selected"));
  const [approvals, setApprovals] = useState([]);
  const [submitting, setSubmitting] = useState(new Set());
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [approvalError, setApprovalError] = useState("");
  const [sessionClicks, setSessionClicks] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const popoverAnchor = useRef(null);

  function makeDefinition(scenario, permOverride) {
    const isReverse = scenario === "reverse";
    const permission = permOverride || (scenario === "plan" ? "plan" : scenario === "full" ? "full" : "default");
    const selectedInstallationId =
      ["selected", "full", "no-program", "error", "readonly", "no-register", "plan", "reverse"].includes(scenario)
        ? "verifier-demo-01"
        : scenario === "invalid"
          ? "verifier-demo-02"
          : scenario === "missing-install"
            ? "verifier-legacy-removed"
            : "";
    const trustedPrograms =
      ["selected", "full", "error", "invalid", "readonly", "no-register", "plan", "reverse"].includes(scenario)
        ? [DEMO_PROGRAMS[0].program]
        : [];
    const node = {
      id: "work",
      type: "exec",
      title: "实现任务",
      x: 0,
      y: 0,
      config: {
        cli: "codex",
        providerId: "fixture-provider",
        model: "codex-model",
        effort: "",
        permission,
        prompt: "目标：实现任务。\\n\\n输入：已选择的需求、设计与上游输出。\\n执行要求：核对当前项目资料，按设计完成编码与验证。",
        input: "当前项目资料",
        reference: "项目设计与约定",
        outputLabel: "交付说明.md",
        selectedInstallationId,
        trustedPrograms,
      },
    };
    return {
      schemaVersion: 1,
      direction: isReverse ? "reverse" : "forward",
      origin: "manual",
      nodes: [node],
      edges: [],
    };
  }

  window.__setCase = next => {
    setSessionClicks(0);
    setRefreshCount(0);
    if (next.mode === "config") {
      mockState.capMode = next.capMode || (["loading", "empty", "error"].includes(next.scenario) ? next.scenario : "ready");
      mockState.canRegister = next.scenario !== "no-register";
      mockState.pickReturn = next.pickReturn !== undefined ? next.pickReturn : "C:\\\\DesignDemo\\\\helper-demo-03";
      mockState.extraInstallations = [];
      setDefinition(makeDefinition(next.scenario, next.permission));
      setSpec({ ...next, revision: Date.now() + Math.random() });
      return;
    }
    if (next.mode === "session" || next.mode === "runstack") {
      const list = next.requests4
        ? ["file", "platform", "mcp", "terminal"].map((t, idx) =>
            makeApproval({
              id: "approval-demo-" + t + "-" + (idx + 1),
              toolCallId: "call-demo-" + t + "-" + (idx + 1),
              toolType: t,
              decision: "pending",
              permission: next.permission || "default",
            }),
          )
        : next.empty
          ? []
          : [makeApproval(next)];
      setApprovals(list);
      setSubmitting(new Set());
      setLoadingApprovals(!!next.loading);
      setApprovalError(next.queryError || "");
      setSpec({ ...next, revision: Date.now() + Math.random() });
      return;
    }
    setSpec({ ...next, revision: Date.now() + Math.random() });
  };

  window.__getState = () => ({
    nodeConfig: definition.nodes[0]?.config,
    approvals: approvals.map(a => ({ id: a.id, decision: a.decision })),
    sessionClicks,
    refreshCount,
  });

  const approvalState = useMemo(() => ({
    approvals,
    loading: loadingApprovals,
    error: approvalError,
    operationErrors: {},
    submitting,
    refresh: () => {
      setRefreshCount(c => c + 1);
      setApprovalError("");
      setApprovals(prev => prev.map(row => row.decision === "error" ? { ...row, decision: "pending" } : row));
    },
    decide: async (row, decision) => {
      setSubmitting(prev => new Set([...prev, row.id]));
      await new Promise(r => setTimeout(r, 260));
      setApprovals(prev => prev.map(item => (item.id === row.id ? { ...item, decision } : item)));
      setSubmitting(prev => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    },
  }), [approvals, loadingApprovals, approvalError, submitting]);

  if (spec.mode === "config") {
    return (
      <main className="orch-panel orch-cr143" style={{ height: "100vh", display: "block" }}>
        <NodeConfigDrawer
          key={spec.revision}
          projectId="proj-demo-031"
          scope="code"
          definition={definition}
          node={definition.nodes[0]}
          edge={null}
          disabled={spec.scenario === "readonly"}
          capabilitiesLoading={false}
          executors={executors}
          models={[]}
          clis={[]}
          createNode={() => definition.nodes[0]}
          onChange={setDefinition}
          onClose={() => {}}
          onDelete={() => {}}
        />
      </main>
    );
  }

  if (spec.mode === "session") {
    const nodeRun = makeNodeRun({
      attempt: spec.stale ? 1 : 2,
      executionAttemptId: spec.stale ? "attempt-demo-work-2" : "attempt-demo-work-2",
      permission: spec.permission || "default",
    });
    const displayNode = spec.stale
      ? { ...nodeRun, attempt: 1, executionAttemptId: "attempt-demo-work-2" }
      : nodeRun;
    const messages = Array.from({ length: 10 }, (_, idx) => ({
      id: "msg-" + idx,
      runId: "flowrun-demo-031",
      nodeRunId: "node-run-work",
      seq: idx + 1,
      role: idx % 2 === 0 ? "user" : "assistant",
      content: idx === 0
        ? "目标：实现任务。\\n\\n核对预约服务取消后的名额回补逻辑与单次调用审批要求。"
        : "执行记录 " + idx + "：正在验证当前节点运行上下文、项目绑定与输出完整性，确保独立分支不受单次工具等待阻塞。",
      meta: { cli: "codex" },
      createdAt: Date.now() - (10 - idx) * 1000,
    }));
    return (
      <main className="orch-panel orch-cr143 cr143-run-root" style={{ height: "100vh" }}>
        <NodeSession
          key={spec.revision}
          projectId="proj-demo-031"
          runId="flowrun-demo-031"
          taskName="预约服务 / 预约主流程交付"
          node={displayNode}
          messages={messages}
          error=""
          approvals={approvalState}
          active={true}
          readOnly={!!spec.readOnly}
          onRetry={() => {}}
          onBack={() => {}}
        />
      </main>
    );
  }

  if (spec.mode === "runstack") {
    const nodeRun = makeNodeRun({ permission: spec.permission || "default" });
    return (
      <main className="orch-panel orch-cr143 cr143-run-root" style={{ height: "100vh" }}>
        <div className="cr143-run-graph-view">
          <NodeToolApprovalPanel
            key={spec.revision}
            projectId="proj-demo-031"
            runId="flowrun-demo-031"
            taskName="预约服务 / 预约主流程交付"
            node={nodeRun}
            state={approvalState}
            active={true}
            readOnly={false}
            showEmpty={!!spec.empty}
            onViewSession={() => setSessionClicks(c => c + 1)}
          />
          <div className="cr143-run-graph" style={{ padding: 24, color: "var(--muted)" }}>
            <div style={{ margin: "auto" }}>运行流程图保留区域（节点等待审批不暂停独立分支）</div>
          </div>
        </div>
      </main>
    );
  }

  // popover mode for tool_result_unknown verification
  const failedNode = makeNodeRun({
    status: "failed",
    failureClass: "tool_result_unknown",
    reason: "受管命令启动后无法确认进程树退出与清理结果。",
    endedAt: Date.now(),
  });
  const snapshot = {
    id: "work",
    type: "exec",
    title: "实现任务",
    x: 0,
    y: 0,
    config: failedNode.config,
  };
  const fakeRun = {
    id: "flowrun-demo-031",
    projectId: "proj-demo-031",
    flowId: "flow-demo-031",
    name: "预约主流程交付",
    versionId: "v1",
    versionNo: 1,
    trigger: "manual",
    status: "failed",
    completionLevel: "partial",
    plannedAt: null,
    startedAt: Date.now() - 15000,
    endedAt: Date.now(),
    createdAt: Date.now() - 15000,
    reason: null,
    completed: 1,
    total: 3,
    tokens: null,
    cost: null,
    definition: { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [snapshot], edges: [] },
    nodes: [failedNode],
    history: [],
    events: [],
    edges: {},
  };
  return (
    <main className="orch-panel orch-cr143 cr143-run-root" style={{ height: "100vh", padding: 32 }}>
      <button ref={popoverAnchor} type="button" className="orch-btn">实现任务节点</button>
      <RunNodePopover
        run={fakeRun}
        node={failedNode}
        snapshot={snapshot}
        attempts={[failedNode]}
        anchor={popoverAnchor.current}
        messages={{ messages: [], error: "", reload: () => {} }}
        disabled={false}
        readOnly={false}
        busy={false}
        onClose={() => {}}
        onAttempt={() => {}}
        onSession={() => {}}
        onRetry={() => {}}
        onReview={async () => {}}
        onEndDecide={async () => {}}
      />
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`;

const bundle = await build({
  stdin: { contents: harness, resolveDir: root, sourcefile: "cr155-v23-entry.tsx", loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  outfile: "bundle.js",
  jsx: "automatic",
  logLevel: "error",
  plugins: [
    {
      name: "cr155-v23-mock",
      setup(b) {
        b.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "mock" }));
        b.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({ path: "event", namespace: "mock" }));
        b.onLoad({ filter: /^core$/, namespace: "mock" }, () => ({
          contents: "export async function invoke(cmd, args) { return window.__invokeHandler(cmd, args); } export function convertFileSrc(p) { return String(p ?? ''); } export function isTauri() { return false; }",
          loader: "js",
        }));
        b.onLoad({ filter: /^event$/, namespace: "mock" }, () => ({
          contents: "export async function listen() { return () => {}; } export async function emit() {}",
          loader: "js",
        }));
        b.onResolve({ filter: /^@\// }, args =>
          b.resolve("./src/" + args.path.slice(2), { resolveDir: root, kind: args.kind }),
        );
      },
    },
  ],
});

const jsText = bundle.outputFiles.find(f => f.path.endsWith("bundle.js")).text;
const cssText = bundle.outputFiles.find(f => f.path.endsWith("bundle.css"))?.text ?? "";

const server = createServer((req, res) => {
  const urlPath = new URL(req.url, "http://127.0.0.1").pathname;
  if (urlPath === "/favicon.ico") {
    res.writeHead(204).end();
    return;
  }
  if (urlPath === "/bundle.js") {
    res.setHeader("content-type", "text/javascript;charset=utf-8");
    res.end(jsText);
    return;
  }
  if (urlPath === "/bundle.css") {
    res.setHeader("content-type", "text/css;charset=utf-8");
    res.end(cssText);
    return;
  }
  res.setHeader("content-type", "text/html;charset=utf-8");
  res.end(
    '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>',
  );
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  executablePath:
    process.env.SOFTWARE_BROWSER ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
result.environment.browser = browser.version();
result.environment.browserPath =
  process.env.SOFTWARE_BROWSER ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
page.on("pageerror", err => result.pageErrors.push(String(err)));
page.on("request", req => {
  if (/^https?:/.test(req.url()) && !req.url().startsWith(baseUrl)) {
    result.externalRequests.push(req.url());
  }
});

async function shot(name) {
  const filename = `${name}.png`;
  const filePath = path.join(out, filename);
  await page.screenshot({ path: filePath });
  result.images.push(filename);
  return filename;
}

async function setEnv(width, height, theme) {
  await page.setViewportSize({ width, height });
  await page.evaluate(t => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

async function setCase(spec) {
  await page.evaluate(s => window.__setCase(s), spec);
  await page.waitForTimeout(160);
}

async function openTerminalSection() {
  const details = page.locator(".orch-execution-advanced");
  const isOpen = await details.evaluate(el => el.open);
  if (!isOpen) {
    await details.locator("> summary").click();
    await page.waitForTimeout(100);
  }
  await page.locator(".cr155-terminal-config").scrollIntoViewIfNeeded();
  await page.locator(".cr155-terminal-config").evaluate(el => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(820); // 让滚到位的抽屉滚动条自然隐藏（UI-SCROLL-001 700ms）
}

async function verifyRealWheel(label, targetSelector, outerSelector, verifyExtra) {
  const target = page.locator(targetSelector).first();
  const outer = outerSelector ? page.locator(outerSelector).first() : null;
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(820);
  const metrics0 = await target.evaluate(el => ({
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    clientWidth: el.clientWidth,
    active: el.classList.contains("scrollbar-active"),
  }));
  check(`${label}: 容器真实溢出`, metrics0.scrollHeight > metrics0.clientHeight, metrics0);
  check(`${label}: 初始无 scrollbar-active`, !metrics0.active, metrics0);

  const box = await target.boundingBox();
  assert.ok(box && box.width > 10 && box.height > 10, `${label} boundingBox`);
  const cx = box.x + Math.min(box.width / 2, 120);
  const cy = box.y + Math.min(box.height / 2, 80);

  // 悬停不唤醒
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(140);
  const afterHover = await target.evaluate(el => el.classList.contains("scrollbar-active"));
  check(`${label}: 静止 hover 不唤醒滚动条`, !afterHover);
  const initialImg = await shot(`${label}-initial`);

  // 真实 mouse.wheel -> active
  const outerBefore = outer ? await outer.evaluate(el => ({ scrollTop: el.scrollTop, active: el.classList.contains("scrollbar-active") })) : null;
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(90);
  const metricsActive = await target.evaluate(el => ({
    scrollTop: el.scrollTop,
    clientWidth: el.clientWidth,
    active: el.classList.contains("scrollbar-active"),
  }));
  const outerActive = outer ? await outer.evaluate(el => ({ scrollTop: el.scrollTop, active: el.classList.contains("scrollbar-active") })) : null;
  check(`${label}: 真实 wheel 产生滚动并激活 scrollbar-active`, metricsActive.scrollTop > metrics0.scrollTop && metricsActive.active, metricsActive);
  check(`${label}: 滚动不改变容器宽度`, metricsActive.clientWidth === metrics0.clientWidth, { before: metrics0.clientWidth, after: metricsActive.clientWidth });
  if (outerActive && outerBefore) {
    check(`${label}: 嵌套滚动隔离（父区未唤醒）`, !outerActive.active && outerActive.scrollTop === outerBefore.scrollTop, { outerBefore, outerActive });
  }
  const activeImg = await shot(`${label}-active`);

  // 连续滚动重置 700ms 计时
  await page.waitForTimeout(420);
  // The first wheel usually lands at the lower boundary. Reverse direction so
  // the second real wheel always changes scrollTop and emits a scroll event.
  await page.mouse.wheel(0, -80);
  // Let Chromium dispatch the real scroll event before measuring the 700ms window.
  await page.waitForTimeout(60);
  await page.waitForTimeout(300);
  const metricsCont = await target.evaluate(el => ({
    scrollTop: el.scrollTop,
    active: el.classList.contains("scrollbar-active"),
  }));
  check(`${label}: 连续 wheel 重置 700ms 计时仍显示`, metricsCont.active, metricsCont);
  const continuousImg = await shot(`${label}-continuous`);

  // 停止滚动 820ms (>700ms) 自动隐藏
  await page.waitForTimeout(820);
  const metricsIdle = await target.evaluate(el => ({
    scrollTop: el.scrollTop,
    clientWidth: el.clientWidth,
    active: el.classList.contains("scrollbar-active"),
  }));
  check(`${label}: 末次 wheel 后 >700ms 隐藏 scrollbar-active`, !metricsIdle.active, metricsIdle);
  check(`${label}: 停滚后宽度保持稳定`, metricsIdle.clientWidth === metrics0.clientWidth);
  const idleImg = await shot(`${label}-idle`);

  if (verifyExtra) await verifyExtra();
  result.scrollSequences.push({ label, targetSelector, outerSelector, frames: [initialImg, activeImg, continuousImg, idleImg] });
}

try {
  await page.goto(baseUrl);
  await page.locator("dialog.orch-config-drawer").waitFor();

  // =========================================================================
  // 1. 受控终端配置矩阵：1440×900 / 900×900 / 390×844 × light / dark
  // =========================================================================
  for (const [width, height, theme] of [
    [1440, 900, "light"],
    [1440, 900, "dark"],
    [900, 900, "light"],
    [900, 900, "dark"],
    [390, 844, "light"],
    [390, 844, "dark"],
  ]) {
    const tag = `config-selected-${width}-${theme}`;
    await setEnv(width, height, theme);
    await setCase({ mode: "config", scenario: "selected" });
    await openTerminalSection();

    const drawerWidth = (await page.locator("dialog.orch-config-drawer").boundingBox()).width;
    check(`${tag}: 抽屉宽度对齐 440px/窄屏全宽`, Math.abs(drawerWidth - Math.min(440, width)) < 2, { drawerWidth });
    check(`${tag}: 位于文件权限字段之后`, await page.evaluate(() => {
      const perm = document.getElementById("orch-permission")?.closest(".orch-field");
      const term = document.querySelector(".cr155-terminal-config");
      return !!(perm && term && perm.nextElementSibling === term);
    }));
    const domText = await page.locator(".cr155-terminal-config").innerText();
    check(`${tag}: 绝不暴露本机绝对路径`, !domText.includes("C:\\DesignDemo") && !domText.includes("approved-programs"));
    check(`${tag}: 标注 shellAllowed=false 且无手填路径输入框`, domText.includes("shellAllowed=false") && (await page.locator('.cr155-terminal-config input:not([readonly]):not([type="checkbox"])').count()) === 0);
    check(`${tag}: 固定工作目录只读`, await page.locator("#cr155-terminal-cwd").inputValue() === "node.root · 当前项目根目录");
    check(`${tag}: 默认权限网络为 Disabled · default`, await page.locator("#cr155-terminal-network").inputValue() === "Disabled · default");
    await shot(`sw-${tag}`);
  }

  // 390 dark 底部全权限 Allowed · full 视图
  await setEnv(390, 844, "dark");
  await setCase({ mode: "config", scenario: "full" });
  await openTerminalSection();
  await page.locator("#cr155-terminal-network").scrollIntoViewIfNeeded();
  await page.waitForTimeout(820);
  check("config-full-390-dark: 仅 full 继承 Allowed", (await page.locator("#cr155-terminal-network").inputValue()) === "Allowed · full");
  await shot("sw-config-full-bottom-390-dark");

  // 真实 wheel：390 dark 程序列表内层滚动 + 抽屉外层隔离
  await setCase({ mode: "config", scenario: "selected" });
  await openTerminalSection();
  await verifyRealWheel("sw-scroll-programs-390-dark", ".cr155-terminal-programs", ".orch-drawer-body");

  // 1440 light 各配置状态及交互流
  await setEnv(1440, 900, "light");

  // unconfigured: 无默认信任 -> 选择环境 -> 勾选/取消程序 -> 验证 node.config.trustedPrograms 精确写入与移除
  await setCase({ mode: "config", scenario: "unconfigured" });
  await openTerminalSection();
  check("config-unconfigured: 初始未选择环境", (await page.locator("#cr155-terminal-installation").inputValue()) === "");
  check("config-unconfigured: 未选环境时程序勾选框禁用", await page.locator('input[data-program-alias="node"]').isDisabled());
  await shot("sw-config-unconfigured-1440-light");
  await page.locator("#cr155-terminal-installation").selectOption("verifier-demo-01");
  await page.waitForTimeout(80);
  check("config-unconfigured: 选择环境后有效程序可勾选", !(await page.locator('input[data-program-alias="node"]').isDisabled()));
  check("config-unconfigured: 失效程序仍禁用", await page.locator('input[data-program-alias="node_old"]').isDisabled());
  await page.locator('input[data-program-alias="node"]').check();
  await page.waitForTimeout(80);
  const afterCheck = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-unconfigured: 勾选写入 item.program 到 trustedPrograms", JSON.stringify(afterCheck.trustedPrograms) === JSON.stringify(["C:\\DesignDemo\\approved-programs\\node.exe"]));
  await page.locator('input[data-program-alias="node"]').uncheck();
  await page.waitForTimeout(80);
  const afterUncheck = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-unconfigured: 取消勾选移除 trustedPrograms", Array.isArray(afterUncheck.trustedPrograms) && afterUncheck.trustedPrograms.length === 0);

  // 切换原权限字段 default -> full -> plan 观察网络与禁用态（不清空既有选择）
  await setCase({ mode: "config", scenario: "selected" });
  await openTerminalSection();
  await page.locator("#orch-permission").selectOption("full");
  await page.waitForTimeout(100);
  check("config-permission-switch: 切 full 网络实时变 Allowed · full", (await page.locator("#cr155-terminal-network").inputValue()) === "Allowed · full");
  await page.locator("#orch-permission").selectOption("plan");
  await page.waitForTimeout(100);
  const planState = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-permission-switch: 切 plan 禁用终端但不清空已保存选择", (await page.locator("#cr155-terminal-installation").isDisabled()) && planState.selectedInstallationId === "verifier-demo-01" && planState.trustedPrograms.length === 1);
  await shot("sw-config-plan-1440-light");

  // loading / empty / error / invalid / missing-install / no-program / no-register / readonly / reverse
  await setCase({ mode: "config", scenario: "loading", capMode: "loading" });
  await openTerminalSection();
  check("config-loading: 显示加载态且禁用选择", (await page.locator(".cr155-terminal-status").innerText()).includes("正在读取"));
  await shot("sw-config-loading-1440-light");

  await setCase({ mode: "config", scenario: "empty", capMode: "empty" });
  await openTerminalSection();
  check("config-empty: 空列表明确提示无自动信任", (await page.locator(".cr155-terminal-status").innerText()).includes("不自动信任"));
  await shot("sw-config-empty-1440-light");

  await setCase({ mode: "config", scenario: "error", capMode: "error" });
  await openTerminalSection();
  const errCfg = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-error: 读取失败保留原选择", errCfg.selectedInstallationId === "verifier-demo-01" && errCfg.trustedPrograms.length === 1);
  await shot("sw-config-error-1440-light");
  // 重试恢复
  await page.evaluate(() => { window.__mockTerminal.capMode = "ready"; });
  await page.locator('button[data-cr155-terminal="retry"]').click();
  await page.waitForTimeout(200);
  check("config-error: 重新读取成功后恢复可用且保留选择", (await page.locator("#cr155-terminal-installation").inputValue()) === "verifier-demo-01");

  await setCase({ mode: "config", scenario: "invalid" });
  await openTerminalSection();
  check("config-invalid: 保留失效环境告警并提供清除按钮", (await page.locator(".cr155-terminal-badge").innerText()) === "已失效" && (await page.locator('button[data-cr155-terminal="clear"]').count()) === 1);
  await shot("sw-config-invalid-1440-light");
  await page.locator('button[data-cr155-terminal="clear"]').click();
  await page.waitForTimeout(80);
  check("config-invalid: 点击清除失效选择生效", (await page.locator("#cr155-terminal-installation").inputValue()) === "");

  await setCase({ mode: "config", scenario: "missing-install" });
  await openTerminalSection();
  check("config-missing-install: 不在列表中的旧 ID 保留告警与清除", (await page.locator(".cr155-terminal-installation").innerText()).includes("verifier-legacy-removed") && (await page.locator('button[data-cr155-terminal="clear"]').count()) === 1);

  await setCase({ mode: "config", scenario: "no-program" });
  await openTerminalSection();
  check("config-no-program: 缺程序不显示已选择", (await page.locator(".cr155-terminal-badge").innerText()) === "待配置");
  await shot("sw-config-no-program-1440-light");

  await setCase({ mode: "config", scenario: "no-register" });
  await openTerminalSection();
  check("config-no-register: canRegister=false 禁用登记但仍可选已有环境", (await page.locator('button[data-cr155-terminal="register"]').isDisabled()) && !(await page.locator("#cr155-terminal-installation").isDisabled()));
  await shot("sw-config-no-register-1440-light");

  await setCase({ mode: "config", scenario: "readonly" });
  await openTerminalSection();
  const roCfg = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-readonly: 只读禁用并保留既有配置", (await page.locator(".cr155-terminal-badge").innerText()) === "已禁用" && roCfg.selectedInstallationId === "verifier-demo-01" && roCfg.trustedPrograms.length === 1);
  await shot("sw-config-readonly-1440-light");

  await setCase({ mode: "config", scenario: "reverse" });
  await openTerminalSection();
  const revCfg = await page.evaluate(() => window.__getState().nodeConfig);
  check("config-reverse: 逆向节点禁用并说明原因且不清空配置", (await page.locator(".cr155-terminal-status").innerText()).includes("逆向") && (await page.locator("#cr155-terminal-installation").isDisabled()) && revCfg.selectedInstallationId === "verifier-demo-01");
  await shot("sw-config-reverse-1440-light");

  // 登记环境流程：展开确认 -> 取消；再展开 -> 目录取消 -> 再展开 -> 成功登记但绝不自动选中
  await setCase({ mode: "config", scenario: "unconfigured", pickReturn: null });
  await openTerminalSection();
  await page.locator('button[data-cr155-terminal="register"]').click();
  await page.waitForTimeout(80);
  check("config-register: 展开内联登记确认区", (await page.locator(".cr155-terminal-register").count()) === 1);
  await shot("sw-config-register-confirm-1440-light");
  await page.locator('button[data-cr155-terminal="cancel"]').click();
  await page.waitForTimeout(80);
  check("config-register: 取消登记保持未选中", (await page.locator("#cr155-terminal-installation").inputValue()) === "");
  await page.locator('button[data-cr155-terminal="register"]').click();
  await page.locator('button[data-cr155-terminal="confirm"]').click();
  await page.waitForTimeout(100);
  check("config-register: 原生目录选择器返回 null 视为取消", (await page.locator(".cr155-terminal-feedback").innerText()).includes("已取消"));
  await page.evaluate(() => { window.__mockTerminal.pickReturn = "C:\\DesignDemo\\helper-demo-03"; });
  await page.locator('button[data-cr155-terminal="register"]').click();
  await page.locator('button[data-cr155-terminal="confirm"]').click();
  await page.waitForTimeout(350);
  const regOptions = await page.locator("#cr155-terminal-installation option").evaluateAll(opts => opts.map(o => o.value));
  check("config-register: 登记成功后出现新环境且不自动信任选中", regOptions.includes("verifier-demo-03") && (await page.locator("#cr155-terminal-installation").inputValue()) === "");

  // 原生 textarea 真实 wheel（草稿/焦点/选区保持 + 抽屉外层隔离）
  await setCase({ mode: "config", scenario: "selected" });
  const promptEl = page.locator("#orch-prompt");
  await promptEl.fill(Array.from({ length: 50 }, (_, i) => `第${i + 1}行：受控终端与节点提示词草稿保留验证。`).join("\n"));
  await promptEl.evaluate(el => {
    el.focus();
    el.setSelectionRange(5, 16);
  });
  await verifyRealWheel("sw-scroll-prompt-1440-light", "#orch-prompt", ".orch-drawer-body", async () => {
    const kept = await promptEl.evaluate(el => ({
      hasLine50: el.value.includes("第50行"),
      start: el.selectionStart,
      end: el.selectionEnd,
      focused: document.activeElement === el,
    }));
    check("sw-scroll-prompt-1440-light: 停滚后草稿/焦点/选区完整保持", kept.hasLine50 && kept.start === 5 && kept.end === 16 && kept.focused, kept);
  });

  // =========================================================================
  // 2. 四类工具审批卡（NodeSession）：多视口浅深 + 完整参数复制 + 敏感禁批 + 全终态
  // =========================================================================
  await setEnv(1440, 900, "light");
  for (const [toolType, expectedTitle] of [
    ["file", "文件工具"],
    ["platform", "平台工具"],
    ["mcp", "用户 MCP 工具"],
    ["terminal", "受控终端／构建"],
  ]) {
    await setCase({ mode: "session", toolType, decision: "pending" });
    await page.waitForTimeout(100);
    const card = page.locator(".cr155-approval-card.cr155-approval-v23");
    check(`approval-${toolType}-1440-light: 渲染正确目标标题`, (await card.locator("h2").innerText()).includes(expectedTitle));
    const authText = await card.locator(".cr155-approval-authority").innerText();
    check(`approval-${toolType}-1440-light: 展示 7 项统一身份与 TTL`,
      authText.includes("proj-demo-031") &&
      authText.includes("flowrun-demo-031") &&
      authText.includes("node-run-work") &&
      authText.includes("attempt-demo-work-2") &&
      authText.includes("call-demo-") &&
      authText.includes("20e3f5dda0e8976e") &&
      authText.includes("剩余"));
    await shot(`sw-approval-${toolType}-1440-light`);
  }

  // terminal 展开完整绑定参数 + 真实剪贴板一键复制验证
  await setCase({ mode: "session", toolType: "terminal", decision: "pending" });
  await page.locator(".cr155-approval-params summary").click();
  await page.waitForTimeout(100);
  const preText = await page.locator(".cr155-approval-params pre").innerText();
  check("terminal-bound-params: 含 programAlias/programHash/installationId/cwdHash 且无绝对路径",
    preText.includes("programAlias") &&
    preText.includes("programHash") &&
    preText.includes("installationId") &&
    preText.includes("cwdHash") &&
    !preText.includes("C:\\"));
  await page.locator('button[data-cr155-approval="copy"]').click();
  await page.waitForTimeout(140);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const copyFeedback = await page.locator(".cr155-approval-feedback").innerText();
  check("terminal-bound-params: 真实剪贴板内容与完整参数逐字一致",
    copied.replace(/\r\n/g, "\n").trim() === preText.replace(/\r\n/g, "\n").trim() && copyFeedback.includes("已复制本次完整参数"),
    { copyFeedback });
  await shot("sw-terminal-bound-parameters-1440-light");

  // 900×900 浅/深 + 390×844 浅/深审批矩阵
  await setEnv(900, 900, "dark");
  await setCase({ mode: "session", toolType: "mcp", decision: "pending" });
  await shot("sw-approval-mcp-900-dark");
  await setEnv(900, 900, "light");
  await setCase({ mode: "session", toolType: "terminal", decision: "pending", permission: "full" });
  check("approval-terminal-900-light-full: full 权限显示网络 Allowed", (await page.locator(".cr155-approval-target").innerText()).includes("网络 Allowed"));
  await shot("sw-approval-terminal-900-light");

  // 390×844 dark：历史尝试 stale + 敏感参数脱敏禁批 + 完整参数真实 wheel
  await setEnv(390, 844, "dark");
  await setCase({ mode: "session", toolType: "mcp", decision: "pending", stale: true });
  check("approval-stale-390-dark: 历史尝试禁操作",
    (await page.locator(".cr155-approval-badge").innerText()) === "历史尝试" &&
    (await page.locator('button[data-cr155-approval="allow"]').isDisabled()) &&
    (await page.locator('button[data-cr155-approval="deny"]').isDisabled()));
  await shot("sw-stale-390-dark");

  await setCase({ mode: "session", toolType: "mcp", decision: "pending", sensitive: true });
  await page.locator(".cr155-approval-params summary").click();
  await page.waitForTimeout(100);
  const sensDom = await page.locator(".cr155-approval-card").innerText();
  check("approval-sensitive-390-dark: DOM 零原凭据/绝对路径且禁止批准",
    !sensDom.includes("不可执行的合成凭据占位") &&
    !sensDom.includes("C:\\DesignDemo") &&
    sensDom.includes("[已脱敏：凭据]") &&
    sensDom.includes("[已隐藏：项目外绝对路径]") &&
    (await page.locator('button[data-cr155-approval="allow"]').isDisabled()));
  await page.locator('button[data-cr155-approval="copy"]').click();
  await page.waitForTimeout(120);
  const sensCopied = await page.evaluate(() => navigator.clipboard.readText());
  check("approval-sensitive-390-dark: 剪贴板仅含脱敏显示值",
    !sensCopied.includes("不可执行的合成凭据占位") && !sensCopied.includes("C:\\DesignDemo") && sensCopied.includes("[已脱敏：凭据]"));
  await shot("sw-sensitive-390-dark");

  // 真实 wheel：390 dark 完整参数 <pre> 滚动 + 外层 .cr143-session-body 隔离
  await setCase({ mode: "session", toolType: "file", decision: "pending" });
  await page.locator(".cr155-approval-params summary").click();
  await page.waitForTimeout(100);
  await verifyRealWheel("sw-scroll-params-390-dark", ".cr155-approval-params pre", ".cr143-session-body");

  // 真实 wheel：1440 dark 会话外层 .cr143-session-body
  await setEnv(1440, 900, "dark");
  await setCase({ mode: "session", toolType: "file", decision: "pending" });
  await verifyRealWheel("sw-scroll-session-1440-dark", ".cr143-session-body", null);

  // 终态矩阵（1440 浅/深）与交互流
  await setEnv(1440, 900, "light");

  // pending -> submitting -> approved（确认提交中禁用重复 & 允许一次不等于已成功）
  await setCase({ mode: "session", toolType: "file", decision: "pending" });
  await page.locator('button[data-cr155-approval="allow"]').click();
  await page.waitForTimeout(80);
  check("approval-submitting: 提交中禁用重复批准",
    (await page.locator(".cr155-approval-badge").innerText()) === "提交中" &&
    (await page.locator('button[data-cr155-approval="allow"]').isDisabled()));
  await page.waitForTimeout(320);
  const approvedText = await page.locator(".cr155-approval-status").innerText();
  check("approval-approved: 允许一次明确不代表已成功",
    (await page.locator(".cr155-approval-badge").innerText()) === "已允许一次" && approvedText.includes("尚不代表执行成功"));
  await shot("sw-approved-1440-light");

  // pending -> rejected
  await setCase({ mode: "session", toolType: "platform", decision: "pending" });
  await page.locator('button[data-cr155-approval="deny"]').click();
  await page.waitForTimeout(350);
  check("approval-rejected: 已拒绝状态与禁操作",
    (await page.locator(".cr155-approval-badge").innerText()) === "已拒绝" &&
    (await page.locator('button[data-cr155-approval="allow"]').isDisabled()));
  await shot("sw-rejected-1440-light");

  for (const [dec, expectedBadge, expectedPhrase, toolType, shotName] of [
    ["consumed", "批准已使用", "不能再次使用", "file", "sw-consumed-1440-light"],
    ["expired", "已过期", "旧批准不能重放", "file", "sw-expired-1440-light"],
    ["cancelled", "已取消", "不自动重放", "mcp", "sw-cancelled-1440-light"],
    ["blocked", "受管底座不可用", "executed=false", "terminal", "sw-blocked-1440-light"],
    ["unknown", "结果未知", "禁止自动重放", "terminal", "sw-unknown-1440-light"],
    ["config_changed", "配置已改变", "重新读取不能恢复此批准", "mcp", "sw-config-changed-1440-light"],
  ]) {
    await setCase({ mode: "session", toolType, decision: dec });
    const badge = await page.locator(".cr155-approval-badge").innerText();
    const body = await page.locator(".cr155-approval-status").innerText();
    check(`approval-state-${dec}: 终态文案与禁操作`,
      badge === expectedBadge && body.includes(expectedPhrase) && !body.includes("undefined") &&
      (await page.locator('button[data-cr155-approval="allow"]').isDisabled()),
      { badge, body });
    if (["blocked", "unknown"].includes(dec)) {
      await page.locator(".cr155-approval-receipt summary").click();
      await page.waitForTimeout(80);
    }
    await shot(shotName);
  }

  // 不完整终端回执自动降级为 failed
  await setCase({ mode: "session", toolType: "terminal", decision: "completed", incomplete: true });
  await page.locator(".cr155-approval-receipt summary").click();
  await page.waitForTimeout(80);
  check("approval-terminal-incomplete: outputComplete=false 不冒称完成自动降级为真实失败",
    (await page.locator(".cr155-approval-badge").innerText()) === "真实失败" &&
    (await page.locator(".cr155-approval-receipt summary").innerText()).includes("failed"));
  await shot("sw-terminal-incomplete-1440-light");

  // error 状态重试读取
  await setCase({ mode: "session", toolType: "file", decision: "error" });
  check("approval-error-retry: error 状态显示重试读取按钮", (await page.locator('button[data-cr155-approval="retry"]').count()) === 1);
  await shot("sw-error-retry-1440-light");
  await page.locator('button[data-cr155-approval="retry"]').click();
  await page.waitForTimeout(100);
  check("approval-error-retry: 点击重试读取触发刷新恢复", (await page.evaluate(() => window.__getState().refreshCount)) === 1 && (await page.locator(".cr155-approval-badge").innerText()) === "等待审批");

  // readonly & policy_allowed
  await setCase({ mode: "session", toolType: "terminal", decision: "pending", readOnly: true });
  check("approval-readonly: 只读模式禁操作", (await page.locator(".cr155-approval-badge").innerText()) === "只读查看" && (await page.locator('button[data-cr155-approval="allow"]').isDisabled()));
  await shot("sw-readonly-1440-light");

  await setCase({ mode: "session", toolType: "terminal", decision: "pending", permission: "agent", policyBypass: true });
  check("approval-policy-allowed: 免人审仍展示约束且不冒称成功",
    (await page.locator(".cr155-approval-badge").innerText()) === "宿主策略无需人审" &&
    (await page.locator(".cr155-approval-status").innerText()).includes("不是已执行或已成功"));
  await shot("sw-policy-allowed-1440-light");

  // =========================================================================
  // 3. 运行栈 4 张并发审批卡（独立决定 + 真实 wheel 滚动）
  // =========================================================================
  await setCase({ mode: "runstack", requests4: true });
  await page.waitForTimeout(120);
  check("runstack-requests4: 同时展示 4 类独立审批卡", (await page.locator(".cr155-approval-card").count()) === 4);
  await shot("sw-requests4-run-1440-light");
  await verifyRealWheel("sw-scroll-runstack-1440-light", ".cr155-approval-stack", null);
  // 批准第一张，确认仅第一张变更，其余 3 张仍 pending
  await page.locator(".cr155-approval-card").first().locator('button[data-cr155-approval="allow"]').click();
  await page.waitForTimeout(350);
  const stackDecisions = await page.evaluate(() => window.__getState().approvals.map(a => a.decision));
  check("runstack-requests4: 批准第 1 张不批准其余 3 张",
    JSON.stringify(stackDecisions) === JSON.stringify(["approved", "pending", "pending", "pending"]),
    { stackDecisions });
  await page.locator(".cr155-approval-card").first().locator('button[data-cr155-approval="session"]').click();
  check("runstack-requests4: 查看节点会话按钮触发回调", (await page.evaluate(() => window.__getState().sessionClicks)) === 1);

  // =========================================================================
  // 4. RunNodePopover: tool_result_unknown 映射验证
  // =========================================================================
  await setCase({ mode: "popover" });
  await page.waitForTimeout(100);
  const popText = await page.locator(".cr143-run-popover").innerText();
  check("popover-tool-result-unknown: 精确映射「工具结果未知」且不误报权限不足",
    popText.includes("工具结果未知") &&
    popText.includes("外部副作用状态无法确认，已禁止自动重放；请人工核对后再决定是否重试。") &&
    !popText.includes("权限不足"),
    { popText });
  await shot("sw-popover-tool-result-unknown-1440-light");

  check("global: 零页面脚本异常", result.pageErrors.length === 0, result.pageErrors);
  check("global: 零外部网络请求", result.externalRequests.length === 0, result.externalRequests);

  result.finishedAt = new Date().toISOString();
  result.passed = result.checks.filter(c => c.pass).length;
  result.failed = result.failures.length;
  await writeFile(path.join(out, "checks.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ runId, out, browser: result.environment.browser, passed: result.passed, failed: result.failed, images: result.images.length, scrollSequences: result.scrollSequences.length }));
  if (result.failed > 0) {
    console.error("FAILURES:", JSON.stringify(result.failures, null, 2));
    process.exitCode = 1;
  }
} catch (error) {
  result.fatalError = String(error);
  result.stack = error?.stack;
  await writeFile(path.join(out, "failure.json"), JSON.stringify(result, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
