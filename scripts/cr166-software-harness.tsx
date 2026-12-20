// CR-166 FEAT-010：正式 ChatPanel / MessageList / SubagentPanel 的隔离合成夹具。
// 仅在显式 ?preview=design 下安装 design-preview 的内存 IPC，再覆盖本夹具需要的
// chat_session_* / chat_messages 返回值。禁止读取真实会话、文件、CLI、凭证或网络。
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as api from "@/api";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installDesignPreview } from "@/smoke/design-preview";
import { installScrollbarReveal } from "@/components/scrollbar";
import { ChatPanel, type ChatController } from "@/modules/chat/ChatPanel";
import { SessionHistoryList } from "@/modules/chat/SessionList";
import { liveStatsFor } from "@/modules/chat/liveStats";
import { getRuntime, hydrateUsage, upsertSubagent, type SubagentCapabilitySnapshot, type SubagentInput } from "@/modules/chat/sessionRuntime";
import type { ChatMessage, SessionMeta } from "@/api";
import type { MemoryItem } from "@/api/memory";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/modules/workbench/workbench.css";

type FixtureWindow = Window & {
  __cr166Software?: {
    fixture: string;
    sessionId: string;
    open: () => void;
    rehydrateStats: () => void;
    inspect: () => Record<string, unknown>;
  };
};

const PROVENANCE = "CR166 软件验证隔离夹具；仅内存合成，不是实际用户会话。";
const SECRET_FULL_TASK = "CR166_SECRET_FULL_TASK_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_RAW_INPUT = "CR166_SECRET_RAW_INPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_RAW_RESULT = "CR166_SECRET_RAW_RESULT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_OUTPUT = "CR166_SECRET_OUTPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const TURN = "cr166-fixture-turn-1";
// 只由验证器从 UI-CR166-v1.2.1 设计页同源提取，随后映射成真实 IPC 模型。
// 匹配截图与 stress 数据分开；不更改任何生产 CSS 或滚动条样式。
const matchData = (window as any).__CR166_MATCH_DATA as any | undefined;

const capabilities: SubagentCapabilitySnapshot = {
  schemaVersion: 1,
  skills: {
    injected: [
      "code-review", "requirement-split", "ui-craft", "scroll-audit", "capability-map",
      "traceability", "rust-review", "react-review", "fixture-safety", "release-check",
      "evidence-index", "layout-check", "a11y-review", "error-boundaries", "test-design",
    ],
    inlined: ["code-review"],
    resourcesAvailable: ["code-review"],
    totalEnabled: 17,
  },
  mcps: {
    selected: ["filesystem", "knowledge-gateway", "linear-http"],
    injected: ["filesystem", "knowledge-gateway"],
    confirmedConnected: ["filesystem"],
    confirmation: "partial",
    skipped: [
      { name: "linear-http", reasonCode: "auth_required", reason: "HTTP MCP 未授权，默认安全跳过" },
      { name: "browser", reasonCode: "unsupported_transport", reason: "当前 CLI 不支持该传输" },
    ],
  },
  tools: { enabledCount: 18, groups: ["search", "project", "knowledge"], readonlyPruned: true },
  search: { worktree: true, rootCount: 3, extraDirCount: 1, webSearchEnabled: true, webEngines: ["tavily"] },
};

function copy<T>(value: T): T {
  return structuredClone(value);
}

function message(
  sessionId: string,
  index: number,
  role: ChatMessage["role"],
  content: string,
  meta: Record<string, unknown> | null = null,
): ChatMessage {
  return {
    id: `cr166-${role}-${index}`,
    sessionId,
    role,
    content,
    metaJson: meta ? JSON.stringify({ ...meta, simulated: true, provenance: PROVENANCE }) : null,
    refsJson: null,
    gitContextJson: null,
    createdAt: Date.UTC(2026, 11, 18, 2, 20, index),
  };
}

function longParagraph(label: string, lines = 10): string {
  return Array.from({ length: lines }, (_, index) =>
    `${label} ${index + 1}：这是隔离夹具的长正文，用于形成真实滚动位置；` +
    "内容只描述验证场景，不代表真实执行、真实文件或真实模型输出。",
  ).join("\n");
}

function seedSubagent(sessionId: string, input: SubagentInput, events: Partial<SubagentInput>[] = []): void {
  upsertSubagent(sessionId, input);
  for (const event of events) upsertSubagent(sessionId, { ...input, ...event, id: input.id });
}

function seedRuntime(sessionId: string): void {
  const activityRunning = { phase: "tool" as const, text: "正在调用 fs_grep 检索 dispatch.rs · 已执行 3 次工具", toolCount: 3, updatedAt: Date.now() };
  const activityDone = { phase: "done" as const, text: "已完成 · 共调用 4 次工具，点击查看完整过程", toolCount: 4, updatedAt: Date.now() };
  const activityApproval = { phase: "waiting_approval" as const, text: "等待主会话审批：ssh_exec", toolCount: 1, updatedAt: Date.now() };
  const activityFailure = { phase: "failed" as const, text: "执行失败 · CLI 返回受控故障", toolCount: 1, updatedAt: Date.now() };

  seedSubagent(sessionId, {
    id: "sa-codex-1", task: "检索 dispatch.rs 权限路径", taskName: "检索 dispatch.rs 权限路径", status: "running",
    cli: "codex", requestedCli: "codex", actualCli: "codex", processStarted: true,
    fullTask: SECRET_FULL_TASK, output: SECRET_OUTPUT, parentId: sessionId, parentToolCallId: "call-codex-1",
    turnId: TURN, generation: 1, messageSequence: 3, durationMs: 12500, tokens: 932,
    activity: activityRunning, capabilitiesSnapshot: capabilities,
  }, [
    { kind: "thinking", content: "CR166_DETAIL_THINKING：先核对 Worktree 搜索范围与工具裁剪。", messageId: "codex-think", sequence: 1, textMode: "snapshot" },
    { kind: "tool_use", content: "读取 dispatch.rs", toolName: "fs_grep", toolCallId: "codex-tool-1", toolInput: { path: "dispatch.rs" }, messageId: "codex-tool", sequence: 2 },
    { kind: "tool_result", content: longParagraph("CR166_DETAIL_TOOL_RESULT", 8), toolCallId: "codex-tool-1", messageId: "codex-result", sequence: 3 },
    { kind: "text", content: "CR166_DETAIL_CODEX_BODY：详情页应展示完整过程与能力来源。\n" + longParagraph("详情长正文", 45), messageId: "codex-text", sequence: 4, textMode: "snapshot" },
  ]);

  seedSubagent(sessionId, {
    id: "sa-claude-2", task: "复核 chat.css 过程布局", taskName: "复核 chat.css 过程布局", status: "completed",
    cli: "claude", requestedCli: "claude", actualCli: "claude", processStarted: true,
    fullTask: SECRET_FULL_TASK, output: SECRET_OUTPUT, parentId: sessionId, parentToolCallId: "call-claude-2",
    turnId: TURN, generation: 1, messageSequence: 5, durationMs: 27800, tokens: 1240,
    activity: activityDone, capabilitiesSnapshot: { ...capabilities, tools: { enabledCount: 22, groups: "all", readonlyPruned: false } },
  }, [
    { kind: "text", content: "CR166_DETAIL_CLAUDE_BODY：浅深主题下的过程块保持同一左轴。", messageId: "claude-text", sequence: 1, textMode: "snapshot" },
    { kind: "tool_use", content: "读取 chat.css", toolName: "fs_read", toolCallId: "claude-tool-1", toolInput: { path: "chat.css" }, messageId: "claude-tool", sequence: 2 },
    { kind: "tool_result", content: longParagraph("CR166_DETAIL_CLAUDE_RESULT", 6), toolCallId: "claude-tool-1", messageId: "claude-result", sequence: 3 },
    { kind: "text", content: "CR166_DETAIL_CLAUDE_FINAL：复核完成。", messageId: "claude-final", sequence: 4, textMode: "snapshot" },
  ]);

  seedSubagent(sessionId, {
    id: "sa-grok-approval", task: "等待审批的远程检查", taskName: "等待审批的远程检查", status: "running",
    cli: "grok", requestedCli: "grok", actualCli: "grok", processStarted: true,
    fullTask: "等待审批任务；详情正文只在只读页面展示。", output: null, parentId: sessionId, parentToolCallId: "call-grok-approval",
    turnId: TURN, generation: 1, messageSequence: 7, durationMs: 7400, tokens: 311,
    activity: activityApproval, capabilitiesSnapshot: { ...capabilities, mcps: { selected: ["filesystem"], injected: ["filesystem"], confirmedConnected: [], confirmation: "unconfirmed", skipped: [{ name: "linear-http", reasonCode: "auth_required", reason: "HTTP MCP 未授权" }] } },
  }, [
    { kind: "tool_use", content: "ssh_exec", toolName: "ssh_exec", toolCallId: "grok-tool-1", messageId: "grok-tool", sequence: 1 },
  ]);

  seedSubagent(sessionId, {
    id: "sa-exec-failed", task: "执行器已启动但返回失败", taskName: "执行器已启动但返回失败", status: "failed",
    cli: "claude", requestedCli: "claude", actualCli: "claude", processStarted: true,
    fullTask: "执行失败任务详情", output: "CR166_EXEC_FAILURE_DETAIL：受控失败原因只在详情页展示。", parentId: sessionId,
    parentToolCallId: "call-exec-failed", turnId: TURN, generation: 1, messageSequence: 8, durationMs: 1200, tokens: 44,
    activity: activityFailure, capabilitiesSnapshot: capabilities,
  }, [
    { kind: "text", content: "CR166_DETAIL_FAILURE_BODY：失败前已完成能力注入。", messageId: "failed-text", sequence: 1 },
  ]);

  // 有真实运行态但没有本轮能力快照：详情必须明确显示未知，不能借用当前配置补值。
  seedSubagent(sessionId, {
    id: "sa-unknown-snapshot", task: "旧事件能力未知", taskName: "旧事件能力未知", status: "completed",
    cli: "codex", requestedCli: "codex", actualCli: "codex", processStarted: true,
    fullTask: "旧事件只读详情", output: null, parentId: sessionId, parentToolCallId: "call-unknown-snapshot",
    turnId: TURN, generation: 1, messageSequence: 10, durationMs: 3800, tokens: 118,
    activity: null, capabilitiesSnapshot: null,
  }, [
    { kind: "text", content: "CR166_DETAIL_UNKNOWN_BODY：本代没有上报能力快照。", messageId: "unknown-text", sequence: 1, textMode: "snapshot" },
  ]);
}

function buildMessages(sessionId: string): ChatMessage[] {
  const rows: ChatMessage[] = [
    message(sessionId, 1, "user", "请核对 CR-166 的能力传递与思考过程显示。", { turnId: TURN, messageSequence: 0 }),
    message(sessionId, 2, "assistant", "", {
      turnId: TURN, messageSequence: 1,
      thinking: longParagraph("主代理思考步骤", 28),
      thinkingMs: 6900,
      isFinal: false,
    }),
    message(sessionId, 3, "tool_use", "fs_grep", {
      turnId: TURN, messageSequence: 2, toolId: "tool-main-search", input: JSON.stringify({ query: "capabilitiesSnapshot", path: "src/modules/chat" }),
    }),
    message(sessionId, 4, "tool_result", longParagraph("主工具输出", 34), {
      turnId: TURN, messageSequence: 2, toolId: "tool-main-search", toolOutput: longParagraph("主工具输出", 34), isError: false,
    }),
    message(sessionId, 5, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 3, toolId: "call-codex-1", input: JSON.stringify({ cli: "codex", taskName: "检索 dispatch.rs 权限路径", task: SECRET_FULL_TASK, raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 6, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "async_launched", agentId: "sa-codex-1", actualCli: "codex", processStarted: true, output: SECRET_OUTPUT, raw: SECRET_RAW_RESULT, activity: { phase: "tool", text: "正在调用 fs_grep 检索 dispatch.rs", toolCount: 3 }, capabilitiesSnapshot: capabilities }), {
      turnId: TURN, messageSequence: 3, toolId: "call-codex-1", isError: false,
    }),
    message(sessionId, 7, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 5, toolId: "call-claude-2", input: JSON.stringify({ cli: "claude", taskName: "复核 chat.css 过程布局", task: SECRET_FULL_TASK, raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 8, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "completed", agentId: "sa-claude-2", actualCli: "claude", processStarted: true, output: SECRET_OUTPUT, raw: SECRET_RAW_RESULT, durationMs: 27800, tokens: 1240 }), {
      turnId: TURN, messageSequence: 5, toolId: "call-claude-2", isError: false,
    }),
    message(sessionId, 9, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 7, toolId: "call-grok-approval", input: JSON.stringify({ cli: "grok", taskName: "等待审批的远程检查", task: "等待审批任务", raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 10, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "async_launched", agentId: "sa-grok-approval", actualCli: "grok", processStarted: true, activity: { phase: "waiting_approval", text: "等待主会话审批：ssh_exec", toolCount: 1 } }), {
      turnId: TURN, messageSequence: 7, toolId: "call-grok-approval", isError: false,
    }),
    message(sessionId, 11, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 8, toolId: "call-exec-failed", input: JSON.stringify({ cli: "claude", taskName: "执行器已启动但返回失败", task: "执行失败任务详情", raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 12, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "failed", agentId: "sa-exec-failed", actualCli: "claude", processStarted: true, output: "CR166_EXEC_FAILURE_DETAIL：受控失败原因只在详情页展示。", raw: SECRET_RAW_RESULT }), {
      turnId: TURN, messageSequence: 8, toolId: "call-exec-failed", isError: true,
    }),
    // 启动前失败故意不在 sessionRuntime 建立记录，验证缺 runtime 的诚实降级。
    message(sessionId, 13, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 9, toolId: "call-launch-failed", input: JSON.stringify({ cli: "claude", taskName: "启动前失败的子智能体", task: "CR166 launch failure", raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 14, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "launch_failed", requestedCli: "claude", processStarted: false, error: "CLI 未安装（合成失败）" }), {
      turnId: TURN, messageSequence: 9, toolId: "call-launch-failed", isError: true,
    }),
    // 旧 nativeSubagent 快照：没有可信 turnId/generation/events，不应伪造详情跳转或 activity。
    message(sessionId, 15, "system", "CR166_OLD_NATIVE_OUTPUT_SHOULD_NOT_APPEAR", {
      kind: "nativeSubagent", producerId: "old-native-without-detail", status: "done", cli: "codex",
      fullTask: SECRET_FULL_TASK, output: "CR166_OLD_NATIVE_OUTPUT_SHOULD_NOT_APPEAR", raw: SECRET_RAW_RESULT,
    }),
    message(sessionId, 16, "tool_use", "codex_spawn_agent", {
      turnId: TURN, messageSequence: 12, toolId: "old-codex-call", input: JSON.stringify({ taskName: "旧 Codex 历史无详情", task: SECRET_FULL_TASK, raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 17, "tool_result", JSON.stringify({ status: "completed", agentId: "old-codex-no-detail", output: SECRET_OUTPUT, raw: SECRET_RAW_RESULT }), {
      turnId: TURN, messageSequence: 12, toolId: "old-codex-call", isError: false,
    }),
    message(sessionId, 18, "tool_use", "subagent", {
      turnId: TURN, messageSequence: 14, toolId: "old-dispatch-call", input: JSON.stringify({ cli: "claude", taskName: "旧 receipt 历史无详情", task: SECRET_FULL_TASK, raw: SECRET_RAW_INPUT }),
    }),
    message(sessionId, 19, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "completed", agentId: "old-receipt-no-detail", processStarted: true, actualCli: "claude", output: SECRET_OUTPUT, raw: SECRET_RAW_RESULT }), {
      turnId: TURN, messageSequence: 14, toolId: "old-dispatch-call", isError: false,
    }),
  ];

  // 额外的长正文给主消息流和输入区提供真实 overflow；不改变前面的过程顺序。
  for (let i = 0; i < 18; i++) {
    rows.push(message(sessionId, 20 + i, "assistant", longParagraph(`补充正文 ${i + 1}`, 5), { turnId: TURN, messageSequence: 20 + i, isFinal: i === 17, finalSource: i === 17 ? "model" : undefined }));
  }
  rows.push(message(sessionId, 99, "assistant", "CR166_FINAL_SYNTHETIC：只读组件验证夹具已就绪。", { turnId: TURN, messageSequence: 99, isFinal: true, finalSource: "model" }));
  return rows;
}

function buildMatchedFixture(sessionId: string): ChatMessage[] {
  let index = 200;
  const rows: ChatMessage[] = [];
  for (const [turnIndex, turn] of matchData.turns.entries()) {
    const turnId = `cr166-match-turn-${turnIndex + 1}`;
    const meta = {
      turnId,
      ...(turn.workDurationMs != null ? { workDurationMs: turn.workDurationMs, workDurationSource: "fixture-design-dom" } : {}),
      ...(turn.thinkingMs != null ? { thinkingMs: turn.thinkingMs } : {}),
    };
    const isLastTurn = turnIndex === matchData.turns.length - 1;
    const user = message(sessionId, index++, "user", turn.user, { ...meta, messageSequence: 0 });
    user.createdAt = turnIndex === 0 ? Date.UTC(2026, 11, 18, 0, 32) : matchData.clock - (turn.workDurationMs ?? 0);
    rows.push(user);
    rows.push(message(sessionId, index++, "assistant", "", { ...meta, messageSequence: 1, thinking: turn.thinking, isFinal: false }));
    const toolsToEmit = turn.tools.length === 1 && isLastTurn
      ? [
          { name: turn.tools[0].name, input: '{"scope":"capabilitiesSnapshot"}', output: turn.tools[0].output },
          { name: "workbench.fs_read", input: '{"path":"src-tauri/src/commands/dispatch.rs","offset":625,"limit":24}', output: turn.tools[0].output },
        ]
      : turn.tools.length === 1 && !isLastTurn
        ? [
            { name: turn.tools[0].name, input: '{"pattern":"merge_built_in_workbench","path":"src-tauri/src/commands"}', output: turn.tools[0].output },
            { name: "workbench.fs_read", input: '{"path":"src-tauri/src/commands/search_tools.rs","offset":156,"limit":32}', output: turn.tools[0].output },
          ]
        : turn.tools.map((t: any) => ({ name: t.name, input: t.input ?? "{}", output: t.output }));
    for (const [toolIndex, tool] of toolsToEmit.entries()) {
      const toolId = `${turnId}-tool-${toolIndex + 1}`;
      rows.push(message(sessionId, index++, "tool_use", tool.name, { ...meta, messageSequence: 2 + toolIndex * 2, toolId, input: tool.input }));
      rows.push(message(sessionId, index++, "tool_result", tool.output, { ...meta, messageSequence: 3 + toolIndex * 2, toolId }));
    }
    if (turnIndex === matchData.turns.length - 1) {
      for (const [agentIndex, agent] of matchData.agents.entries()) {
        const callId = `match-call-${agent.id}`;
        const seq = 10 + agentIndex * 2;
        const snapshot: SubagentCapabilitySnapshot = {
          schemaVersion: 1,
          skills: { injected: ["rust-ipc-audit", "ui-craft-review", "sql-index-check"], inlined: agent.cli === "claude" ? ["ui-craft-review"] : ["rust-ipc-audit", "sql-index-check"], totalEnabled: 3 },
          mcps: { selected: ["workbench", "github-mcp", "linear-http"], injected: agent.cli === "claude" ? ["workbench"] : ["workbench", "github-mcp"], confirmedConnected: ["workbench"], confirmation: "pending", skipped: [{ name: "linear-http", reasonCode: "auth_required", reason: "HTTP OAuth 未授权" }] },
          tools: { enabledCount: agent.cli === "claude" ? 14 : 24, groups: "all", readonlyPruned: agent.cli === "claude" },
          search: { worktree: true, rootCount: agent.cli === "claude" ? 1 : 2, extraDirCount: agent.cli === "claude" ? 0 : 1, webSearchEnabled: true, webEngines: agent.cli === "claude" ? ["Tavily"] : ["Tavily", "Bing"] },
        };
        const base: SubagentInput = {
          id: agent.id, task: agent.task, taskName: agent.title, fullTask: agent.task,
          cli: agent.cli, requestedCli: agent.cli, actualCli: agent.cli, processStarted: true,
          status: agent.status === "已完成" ? "completed" : "running", parentId: sessionId,
          turnId, generation: 1, parentToolCallId: callId, messageSequence: seq,
          model: agent.model, durationMs: agent.durationMs, tokens: agent.tokens,
          activity: { phase: agent.status === "已完成" ? "done" : "tool", text: agent.activity, toolCount: agent.cli === "claude" ? 4 : 3, updatedAt: Date.now() },
          capabilitiesSnapshot: snapshot,
        };
        const matchedClock = matchData.clock;
        const events: any[] = [{ kind: "thinking", content: agent.thinking, messageId: `${agent.id}-think`, sequence: 1,
          at: agent.thinkingMs != null ? matchedClock - agent.thinkingMs : null }];
        for (const [n, tool] of agent.tools.entries()) {
          events.push({ kind: "tool_use", toolName: tool.name, toolCallId: `${agent.id}-tool-${n}`, content: tool.name, toolInput: tool.input ?? "{}", messageId: `${agent.id}-use-${n}`, sequence: 2 + n * 2, at: matchedClock });
          events.push({ kind: "tool_result", toolCallId: `${agent.id}-tool-${n}`, content: tool.output, messageId: `${agent.id}-res-${n}`, sequence: 3 + n * 2, at: matchedClock });
        }
        events.push({ kind: "text", content: agent.final, messageId: `${agent.id}-final`, sequence: 30, at: matchedClock });
        seedSubagent(sessionId, base, events);
        rows.push(message(sessionId, index++, "tool_use", "subagent", { ...meta, messageSequence: seq, toolId: callId, input: JSON.stringify({ cli: agent.cli, taskName: agent.title, task: agent.task }) }));
        rows.push(message(sessionId, index++, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: agent.status === "已完成" ? "completed" : "async_launched", agentId: agent.id, actualCli: agent.cli, processStarted: true, generation: 1 }), { ...meta, messageSequence: seq, toolId: callId }));
      }
    }
    if (turn.final) {
      rows.push(message(sessionId, index++, "assistant", turn.final, { ...meta, messageSequence: 50, isFinal: true, finalSource: "model" }));
    }
  }
  return rows;
}

await installDesignPreview();
installScrollbarReveal();
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";

const host = window.__TAURI_INTERNALS__ as { invoke: (command: string, args?: any, options?: any) => Promise<any> };
const originalInvoke = host.invoke.bind(host);
const created = await api.chatSessionCreate({ runner: "cli", cliId: "claude", ...(matchData ? { projectId: "PRJ-1042" } : {}) });
const nowClock = matchData?.clock ?? Date.UTC(2026, 11, 20, 2, 10, 0);
const session: SessionMeta = {
  ...created,
  id: "cr166-software-isolated-session",
  title: matchData?.title ?? "CR-166 软件验证隔离会话",
  draft: "",
  messageCount: 99,
  runner: matchData ? "platform" : "cli",
  cliId: matchData ? null : "claude",
  ...(matchData ? { projectId: "PRJ-1042", providerId: "PRV-MAGPIE", modelId: "claude-sonnet-4-6", effort: "medium", permissionMode: "platform:limited" } : {}),
  sessionRole: "ordinary",
  createdAt: nowClock - 600_000,
  updatedAt: nowClock,
};
const peerSessions: SessionMeta[] = Array.isArray(matchData?.historySessions) && matchData.historySessions.length > 0
  ? matchData.historySessions.map((item: { id: string; title: string }, index: number) => ({
      ...session,
      id: `cr166-history-${item.id || index + 1}`,
      title: item.title,
      messageCount: 12 - index * 2,
      createdAt: nowClock - (index + 2) * 3_600_000,
      updatedAt: nowClock - (index + 1) * 1_800_000,
    }))
  : [];
const allSessions: SessionMeta[] = [session, ...peerSessions];
const statsMode: "partial-known" | "complete-synthetic" = matchData?.statsMode === "complete-synthetic" ? "complete-synthetic" : "partial-known";
const fixtureRunning = matchData ? matchData.running !== false : false;
const fixtureMessages = matchData ? buildMatchedFixture(session.id) : buildMessages(session.id);
if (!matchData) seedRuntime(session.id);

function seedCompleteStatsRuntime(): void {
  if (!matchData || statsMode !== "complete-synthetic" || !matchData.stats) return;
  const s = matchData.stats;
  if (typeof s.tokensIn === "number" && typeof s.tokensOut === "number") {
    hydrateUsage(session.id, s.tokensIn, s.tokensOut, true, typeof s.cacheRead === "number" ? s.cacheRead : undefined, typeof s.contextUsed === "number" ? s.contextUsed : null);
  }
}

if (matchData && statsMode === "complete-synthetic" && matchData.stats) {
  const s = matchData.stats;
  const live = liveStatsFor(session.id);
  const modelMs = typeof s.modelMs === "number" ? s.modelMs : 0;
  const toolMs = typeof s.toolMs === "number" ? s.toolMs : 0;
  const rounds = typeof s.rounds === "number" ? s.rounds : 0;
  const steps = typeof s.steps === "number" ? s.steps : 0;
  const t0 = nowClock - Math.max(modelMs, toolMs, 1000);
  live.begin("cr166-syn-turn", t0, Math.max(0, rounds - 1));
  live.event("cr166-syn-turn", { type: "turnAccepted", userMessageId: "cr166-syn-user" }, t0);
  if (steps > 0) {
    const base = Math.floor(modelMs / steps);
    const rem = modelMs - base * steps;
    for (let i = 0; i < steps; i++) {
      const stepId = `cr166-syn-step-${i + 1}`;
      const dur = base + (i === steps - 1 ? rem : 0);
      live.event("cr166-syn-turn", { type: "generationStep", id: stepId, phase: "start" }, t0 + i * 10);
      live.event("cr166-syn-turn", { type: "generationStep", id: stepId, phase: "end", modelMs: dur }, t0 + i * 10 + dur);
    }
  }
  if (toolMs > 0) {
    live.event("cr166-syn-turn", { type: "toolUse", toolId: "cr166-syn-tool-1", name: "workbench.fs_grep", input: "{}" }, t0);
    live.event("cr166-syn-turn", { type: "toolResult", toolId: "cr166-syn-tool-1", output: "", isError: false }, t0 + toolMs);
  }
  live.finish("cr166-syn-turn", nowClock);
  seedCompleteStatsRuntime();
}

const KIND_MAP: Record<string, string> = {
  事件: "event", 偏好: "preference", 任务: "goal", 线索: "fact", 待办: "goal", 假设: "fact",
  规范: "decision", 架构: "decision", 决策: "decision", 环境: "fact", 约定: "decision",
  风格: "preference", 习惯: "preference", 便签: "event",
};
function buildMemoryStore(): MemoryItem[] {
  const src = matchData?.memoryItems ?? {
    session: [
      { kind: "事件", text: "保留当前 Worktree 排查假设" },
      { kind: "偏好", text: "本轮先用只读核查" },
    ],
    project: [
      { kind: "规范", text: "项目默认使用 pnpm 与离线定向测试" },
      { kind: "架构", text: "前端和 Rust 命令按模块边界维护" },
    ],
    personal: [
      { kind: "偏好", text: "技术协作说明使用简体中文" },
      { kind: "偏好", text: "先验证依据再更新任务状态" },
    ],
  };
  const items: MemoryItem[] = [];
  let seq = 1;
  const pushTier = (scope: string, rows: { kind?: string; text: string }[] = []) => {
    for (const row of rows) {
      items.push({
        id: `cr166-mem-${seq++}`,
        scope,
        kind: KIND_MAP[row.kind ?? ""] ?? "event",
        memKey: null,
        content: row.text,
        sourceType: "manual",
        sourceRef: "cr166-isolated-fixture",
        trust: "own",
        importance: 3,
        confidence: 0.9,
        status: "active",
        supersededBy: null,
        accessCount: 0,
        lastAccessAt: null,
        createdAt: nowClock - seq * 60_000,
        updatedAt: nowClock - seq * 60_000,
      });
    }
  };
  pushTier(`session:${session.id}`, src.session);
  pushTier("project:PRJ-1042", src.project);
  pushTier("global", src.personal);
  return items;
}
const memoryStore: MemoryItem[] = buildMemoryStore();
let onMessagesLoaded: (() => void) | null = null;

host.invoke = async (command: string, args: any = {}, options?: any) => {
  switch (command) {
    case "get_theme":
      return new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
    case "chat_sessions_page":
      return { items: copy(allSessions), total: allSessions.length, hasMore: false, nextCursor: null };
    case "chat_session_get":
      return copy(allSessions.find(row => row.id === args?.id) ?? session);
    case "chat_messages":
      if (statsMode === "complete-synthetic") {
        window.setTimeout(() => { seedCompleteStatsRuntime(); onMessagesLoaded?.(); }, 0);
        window.setTimeout(() => { seedCompleteStatsRuntime(); onMessagesLoaded?.(); }, 60);
      }
      return copy(fixtureMessages);
    case "chat_session_stats":
      if (matchData) return {
        schema: "dsh.session-stats.snapshot.v1", rule: "dsh", sessionId: session.id,
        source: "platform", scope: "session", complete: true, rounds: matchData.stats?.rounds ?? null,
        steps: matchData.stats?.steps ?? null, acceptedRounds: matchData.stats?.rounds ?? null,
        observedTurns: matchData.stats?.rounds ?? 0, unobservedTurns: 0,
        modelMs: statsMode === "complete-synthetic" ? (matchData.stats?.modelMs ?? null) : null, ttftMs: null, tps: null,
        simulated: true, provenance: `UI-CR166-v1.2.1 ${statsMode} 同源合成统计；不是实际用户记录`,
      };
      return {
        schema: "dsh.session-stats.snapshot.v1", rule: "dsh", sessionId: session.id,
        source: "synthetic", scope: "session", complete: false, rounds: null, steps: null,
        observedTurns: 0, unobservedTurns: 0, modelMs: null, ttftMs: null, tps: null,
      };
    case "model_candidates":
      if (matchData) return [{ providerId: "PRV-MAGPIE", providerName: "MagpieGateway", protocol: "anthropic", modelRowId: "match-sonnet", modelId: "claude-sonnet-4-6", displayName: "Sonnet 4.6", vision: false, defaultEffort: "medium", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: statsMode === "complete-synthetic" ? (matchData.stats?.contextLimit ?? null) : null, maxTokens: 32768 }];
      return originalInvoke(command, args, options);
    case "chat_worktree_status":
      if (matchData) return { state: "ready", canChange: false, path: "/demo/booking-service/.worktrees/cr166", baseCommit: "fixture-cr166", reason: null };
      return originalInvoke(command, args, options);
    case "git_status":
      if (matchData) return { repoRoot: "/demo/booking-service/.worktrees/cr166", state: "ready", branch: "feat/cr166-subagent", headOid: "fixture-cr166", upstream: null, ahead: 0, behind: 0, changes: [] };
      return originalInvoke(command, args, options);
    case "git_branches":
      if (matchData) return [{ name: "feat/cr166-subagent", kind: "local", current: true, ahead: 0, behind: 0 }];
      return originalInvoke(command, args, options);
    case "skill_list":
      if (matchData) return ["rust-ipc-audit", "ui-craft-review", "sql-index-check", "legacy-deploy-v1"].map((name, index) => ({ id: `match-${name}`, name, description: "UI-CR166-v1.1 合成设计样例", enabled: index < 3, sourceRef: `/demo/skills/${name}/SKILL.md`, builtin: false }));
      return Array.from({ length: 22 }, (_, index) => ({
        id: `fixture-skill-${index + 1}`, name: `fixture-skill-${index + 1}`,
        description: "隔离能力配置；不读取真实技能目录。", enabled: index !== 21,
        sourceRef: `/demo/skills/fixture-skill-${index + 1}/SKILL.md`, builtin: false,
      }));
    case "mcp_list":
      if (matchData) return ["workbench", "github-mcp", "linear-http"].map((name, index) => ({ id: `match-${name}`, name, transport: index < 2 ? "stdio" : "http", command: index < 2 ? "fixture-mcp" : null, args: [], env: {}, url: index < 2 ? null : "https://linear.fixture.invalid", enabled: true, authStatus: index < 2 ? "authenticated" : "unauthenticated", authRevision: 1, authMode: "oauth", allowInsecureLocalTls: false, tools: [] }));
      return Array.from({ length: 9 }, (_, index) => ({
        id: `fixture-mcp-${index + 1}`, name: index === 0 ? "filesystem" : `fixture-mcp-${index + 1}`,
        transport: index % 2 ? "http" : "stdio", command: index % 2 ? null : "fixture-mcp", args: [], env: { FIXTURE_TOKEN: "mock-****" },
        url: index % 2 ? "https://fixture.invalid/mcp" : null, enabled: true, authStatus: index === 0 ? "authenticated" : "unauthenticated",
        authRevision: 1, authMode: "oauth", allowInsecureLocalTls: false, tools: [{ name: "read_fixture", description: "内存工具" }],
      }));
    case "tool_list":
      if (matchData) return Array.from({ length: 28 }, (_, index) => ({ id: `match-tool-${index}`, name: `match-tool-${index}`, description: "UI-CR166-v1.1 合成设计样例", enabled: index < 24, risk: "low", builtin: true }));
      return Array.from({ length: 30 }, (_, index) => ({
        id: `fixture-tool-${index + 1}`, name: `fixture-tool-${index + 1}`,
        description: "隔离工具配置；不执行命令。", risk: "low", enabled: index !== 29, builtin: true,
      }));
    case "search_config_get":
      return {
        engines: matchData ? ["Tavily", "Bing", ...(matchData.dynamic ? Array.from({ length: 32 }, (_, index) => `fixture-engine-${index + 1}`) : [])] : Array.from({ length: 32 }, (_, index) => `fixture-engine-${index + 1}`), timeout: 10, maxResults: 10, cacheTtl: 5, market: "zh-CN", safeSearch: "moderate",
        webFetch: false, tavilyBase: "https://search.fixture.invalid", hasTavilyKey: false,
        allEngines: ["tavily", "bing"], platforms: [{ id: "tavily", name: "Tavily（配置）" }],
      };
    case "search_session_scope_get":
      return { projectRoot: "D:/worktrees/cr166-subagent", extraDirs: [matchData ? "D:/shared-specs/api-contracts" : "/demo/authorized-review"], permissionMode: "default" };
    case "chat_status":
      return fixtureRunning;
    case "chat_running_sessions":
      return fixtureRunning ? [session.id] : [];
    case "memory_tier_overview": {
      const active = memoryStore.filter(item => item.status === "active");
      const sessionScope = args?.sessionId ? `session:${args.sessionId}` : "";
      const projectScope = args?.projectId ? `project:${args.projectId}` : "";
      return {
        globalActive: active.filter(item => item.scope === "global").length,
        allProjectActive: active.filter(item => item.scope.startsWith("project:")).length,
        allSessionActive: active.filter(item => item.scope.startsWith("session:")).length,
        currentProjectActive: projectScope ? active.filter(item => item.scope === projectScope).length : 0,
        currentSessionActive: sessionScope ? active.filter(item => item.scope === sessionScope).length : 0,
      };
    }
    case "memory_list_items": {
      const rows = memoryStore.filter(item => (!args?.scope || item.scope === args.scope) && (!args?.status || item.status === args.status));
      return copy(rows.slice(0, args?.limit ?? 60));
    }
    case "memory_create_item": {
      const next: MemoryItem = {
        id: `cr166-mem-${memoryStore.length + 1}`,
        scope: String(args?.scope ?? `session:${session.id}`),
        kind: String(args?.kind ?? "event"),
        memKey: args?.memKey ?? null,
        content: String(args?.content ?? ""),
        sourceType: "manual",
        sourceRef: "cr166-isolated-fixture",
        trust: "own",
        importance: Number(args?.importance ?? 3),
        confidence: 0.9,
        status: "active",
        supersededBy: null,
        accessCount: 0,
        lastAccessAt: null,
        createdAt: nowClock,
        updatedAt: nowClock,
      };
      memoryStore.unshift(next);
      return copy(next);
    }
    case "memory_move_item_scope": {
      const found = memoryStore.find(item => item.id === args?.id);
      if (!found) throw new Error("memory item not found");
      const fromScope = found.scope;
      found.scope = String(args?.targetScope ?? found.scope);
      return { moved: true, fromScope, toScope: found.scope, synced: found.scope === "global", item: copy(found) };
    }
    case "memory_delete_item": {
      const found = memoryStore.find(item => item.id === args?.id);
      if (found) found.status = "deleted";
      return null;
    }
    case "memory_clear_session": {
      const scope = `session:${args?.sessionId ?? session.id}`;
      let count = 0;
      for (const item of memoryStore) {
        if (item.scope === scope && item.status === "active") { item.status = "deleted"; count += 1; }
      }
      return { cleared: true, scope, count };
    }
    case "memory_resediment_session":
      return { extracted: 0, simulated: true };
    case "chat_session_update":
      if (typeof args?.draft === "string") session.draft = args.draft;
      if (typeof args?.title === "string") session.title = args.title;
      return null;
    case "chat_send":
      throw new Error("CR166_FIXTURE_SEND_BLOCKED：软件验证夹具不执行真实发送");
    default:
      return originalInvoke(command, args, options);
  }
};

function Harness() {
  const [controller, setCurrentController] = useState<ChatController | null>(null);
  const [statsTick, setStatsTick] = useState(0);
  useEffect(() => {
    onMessagesLoaded = () => {
      seedCompleteStatsRuntime();
      setStatsTick(v => v + 1);
    };
    return () => { onMessagesLoaded = null; };
  }, []);
  useEffect(() => {
    if (controller && controller.currentId !== session.id) {
      controller.openSession(session);
    }
  }, [controller]);
  (window as FixtureWindow).__cr166Software = {
    fixture: "synthetic-memory-only",
    sessionId: session.id,
    open: () => controller?.openSession(session),
    rehydrateStats: () => { seedCompleteStatsRuntime(); setStatsTick(v => v + 1); },
    inspect: () => ({
      fixture: "synthetic-memory-only",
      sessionId: session.id,
      statsMode,
      statsTick,
      messages: fixtureMessages.length,
      runtimeRows: getRuntime(session.id).subagents.map(row => ({
        id: row.id, status: row.status, activity: row.activity?.text ?? null,
        capabilities: row.capabilitiesSnapshot ? { skills: row.capabilitiesSnapshot.skills?.injected?.length ?? 0, mcps: row.capabilitiesSnapshot.mcps?.injected?.length ?? 0 } : null,
      })),
      sendsBlocked: true,
    }),
  };
  if (matchData?.workbenchShell) {
    const shellWidth = matchData.shellWidth ?? window.innerWidth;
    const shellHeight = matchData.shellHeight ?? window.innerHeight;
    const leftWidth = matchData.leftRailWidth ?? 260;
    return <main className="cr166-software-harness wb-shell" data-fixture="synthetic-memory-only" data-stats-tick={statsTick} style={{ height: `${shellHeight}px`, width: `${shellWidth}px` }}>
      <aside className="wb-hist" style={{ width: `${leftWidth}px`, flex: `0 0 ${leftWidth}px` }} aria-label="会话历史">
        {controller
          ? <SessionHistoryList
              items={controller.sessions}
              currentId={controller.currentId}
              runningIds={controller.runningIds}
              total={controller.total}
              hasMore={controller.hasMore}
              loading={controller.loading}
              error={controller.error}
              keyword={controller.keyword}
              onSwitch={controller.openSession}
              onNew={controller.newSession}
              onLoadMore={controller.loadMore}
              onSearch={controller.search}
              onShowAll={controller.showAll}
              onRetry={controller.retry}
              onDelete={controller.remove}
              onCopyId={controller.copyId}
              onFork={controller.fork}
              onPin={controller.pin}
              onRename={controller.rename}
              pinned={null}
            />
          : <div className="wb-hist-loading" role="status" aria-live="polite">加载会话…</div>}
      </aside>
      <section className="wb-conv" aria-label="当前会话">
        <ChatPanel className="cr166-software-chat wb-chat-panel" variant="workbench" height="100%" projectId="PRJ-1042" rootUri="/demo/booking-service" onController={setCurrentController} />
      </section>
    </main>;
  }
  const hostWidth = matchData?.hostWidth ?? window.innerWidth;
  const wide = hostWidth >= 900;
  return <main className={`cr166-software-harness${wide ? " wb-conv" : ""}`} data-fixture="synthetic-memory-only" data-stats-tick={statsTick} style={{ height: matchData ? `${matchData.hostHeight}px` : "100vh", width: `${hostWidth}px`, display: "flex", flexDirection: "column" }}>
    <ChatPanel className={`cr166-software-chat${wide ? " wb-chat-panel" : ""}`} variant={wide ? "workbench" : "sidebar"} width={wide ? undefined : hostWidth} height="100%" projectId={matchData ? "PRJ-1042" : undefined} rootUri={matchData ? "/demo/booking-service" : undefined} onController={setCurrentController} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Harness /></ToastProvider></AppProvider>);
