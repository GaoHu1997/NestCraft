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
import { getRuntime, upsertSubagent, type SubagentCapabilitySnapshot, type SubagentInput } from "@/modules/chat/sessionRuntime";
import type { ChatMessage, SessionMeta } from "@/api";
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
    inspect: () => Record<string, unknown>;
  };
};

const PROVENANCE = "CR166 软件验证隔离夹具；仅内存合成，不是实际用户会话。";
const SECRET_FULL_TASK = "CR166_SECRET_FULL_TASK_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_RAW_INPUT = "CR166_SECRET_RAW_INPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_RAW_RESULT = "CR166_SECRET_RAW_RESULT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const SECRET_OUTPUT = "CR166_SECRET_OUTPUT_SHOULD_NEVER_APPEAR_ON_MAIN_CARD";
const TURN = "cr166-fixture-turn-1";
// 只由验证器从 UI-CR166-v1.1 设计页的合成 DOM 提取，随后映射成真实 IPC 模型。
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
};
const fixtureMessages = matchData ? buildMatchedFixture(session.id) : buildMessages(session.id);
if (!matchData) seedRuntime(session.id);

host.invoke = async (command: string, args: any = {}, options?: any) => {
  switch (command) {
    case "get_theme":
      return new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
    case "chat_sessions_page":
      return { items: [copy(session)], total: 1, hasMore: false, nextCursor: null };
    case "chat_session_get":
      return copy(session);
    case "chat_messages":
      return copy(fixtureMessages);
    case "chat_session_stats":
      if (matchData) return {
        schema: "dsh.session-stats.snapshot.v1", rule: "dsh", sessionId: session.id,
        source: "platform", scope: "session", complete: true, rounds: matchData.stats?.rounds ?? null,
        steps: matchData.stats?.steps ?? null, acceptedRounds: matchData.stats?.rounds ?? null,
        observedTurns: matchData.stats?.rounds ?? 0, unobservedTurns: 0,
        modelMs: matchData.stats?.modelMs ?? null, ttftMs: null, tps: null,
        simulated: true, provenance: "UI-CR166-v1.1 合成统计；不是实际用户记录",
      };
      return {
        schema: "dsh.session-stats.snapshot.v1", rule: "dsh", sessionId: session.id,
        source: "synthetic", scope: "session", complete: false, rounds: null, steps: null,
        observedTurns: 0, unobservedTurns: 0, modelMs: null, ttftMs: null, tps: null,
      };
    case "model_candidates":
      if (matchData) return [{ providerId: "PRV-MAGPIE", providerName: "MagpieGateway", protocol: "anthropic", modelRowId: "match-sonnet", modelId: "claude-sonnet-4-6", displayName: "Sonnet 4.6", vision: false, defaultEffort: "medium", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: matchData.stats?.contextLimit ?? null, maxTokens: 32768 }];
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
      return Boolean(matchData);
    case "chat_running_sessions":
      return [];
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
  useEffect(() => {
    if (controller && controller.currentId !== session.id) controller.openSession(session);
  }, [controller]);
  (window as FixtureWindow).__cr166Software = {
    fixture: "synthetic-memory-only",
    sessionId: session.id,
    open: () => controller?.openSession(session),
    inspect: () => ({
      fixture: "synthetic-memory-only",
      sessionId: session.id,
      messages: fixtureMessages.length,
      runtimeRows: getRuntime(session.id).subagents.map(row => ({
        id: row.id, status: row.status, activity: row.activity?.text ?? null,
        capabilities: row.capabilitiesSnapshot ? { skills: row.capabilitiesSnapshot.skills?.injected?.length ?? 0, mcps: row.capabilitiesSnapshot.mcps?.injected?.length ?? 0 } : null,
      })),
      sendsBlocked: true,
    }),
  };
  const hostWidth = matchData?.hostWidth ?? window.innerWidth;
  const wide = hostWidth >= 900;
  return <main className={`cr166-software-harness${wide ? " wb-conv" : ""}`} data-fixture="synthetic-memory-only" style={{ height: matchData ? `${matchData.hostHeight}px` : "100vh", width: `${hostWidth}px`, display: "flex", flexDirection: "column" }}>
    <ChatPanel className={`cr166-software-chat${wide ? " wb-chat-panel" : ""}`} variant={wide ? "workbench" : "sidebar"} width={wide ? undefined : hostWidth} height="100%" projectId={matchData ? "PRJ-1042" : undefined} rootUri={matchData ? "/demo/booking-service" : undefined} onController={setCurrentController} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Harness /></ToastProvider></AppProvider>);
