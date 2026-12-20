import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import type { NodeRun, NodeToolApproval, NodeToolReceipt } from "./types";
import { isActive } from "./types";

export interface NodeToolApprovalState {
  approvals: NodeToolApproval[];
  loading: boolean;
  error: string;
  operationErrors: Record<string, string>;
  submitting: ReadonlySet<string>;
  refresh: () => void;
  decide: (approval: NodeToolApproval, decision: "approved" | "rejected") => Promise<void>;
}

export type ApprovalToolType = "file" | "platform" | "mcp" | "terminal";

export interface ApprovalTargetMeta {
  type: ApprovalToolType;
  title: string;
  label: string;
  target: string;
  policy: string;
}

export interface SafeArgumentsProjection {
  readable: boolean;
  complete: boolean;
  hasSensitiveKey: boolean;
  hasAbsolutePath: boolean;
  displayArgs: Record<string, unknown> | null;
  text: string;
}

export type ApprovalDisplayState =
  | NodeToolApproval["decision"]
  | "stale"
  | "submitting"
  | "readonly";

const SENSITIVE_KEY_RE = /token|secret|password|authorization|credential|apikey|api_key|private_key|cookie/i;
const ABSOLUTE_PATH_RE = /^(?:[a-z]:[\\/]|\\\\|\/|file:)/i;

const PROGRAM_LABELS: Record<string, string> = {
  node: "Node.js",
  git: "Git",
  dotnet: ".NET",
  python: "Python",
  java: "Java",
  go: "Go",
  cargo: "Cargo",
  rustc: "Rust compiler",
};

function sanitizeValue(
  value: unknown,
  key: string,
  flags: { complete: boolean; hasSensitiveKey: boolean; hasAbsolutePath: boolean },
): unknown {
  if (key && SENSITIVE_KEY_RE.test(key)) {
    flags.complete = false;
    flags.hasSensitiveKey = true;
    return "[已脱敏：凭据]";
  }
  if (typeof value === "string" && ABSOLUTE_PATH_RE.test(value.trim())) {
    flags.complete = false;
    flags.hasAbsolutePath = true;
    return "[已隐藏：项目外绝对路径]";
  }
  if (Array.isArray(value)) {
    return value.map(item => sanitizeValue(item, key, flags));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).map(([entryKey, entryVal]) => [
      entryKey,
      sanitizeValue(entryVal, entryKey, flags),
    ]);
    return Object.fromEntries(entries);
  }
  return value;
}

export function projectSafeApprovalArguments(
  args: unknown,
  sensitiveRedacted = false,
): SafeArgumentsProjection {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {
      readable: false,
      complete: false,
      hasSensitiveKey: false,
      hasAbsolutePath: false,
      displayArgs: null,
      text: "",
    };
  }
  const flags = {
    complete: !sensitiveRedacted,
    hasSensitiveKey: sensitiveRedacted,
    hasAbsolutePath: false,
  };
  try {
    const displayArgs = sanitizeValue(args, "", flags) as Record<string, unknown>;
    const text = JSON.stringify(displayArgs, null, 2) ?? "";
    if (!text) {
      return { readable: false, complete: false, hasSensitiveKey: flags.hasSensitiveKey, hasAbsolutePath: flags.hasAbsolutePath, displayArgs: null, text: "" };
    }
    return {
      readable: true,
      complete: flags.complete,
      hasSensitiveKey: flags.hasSensitiveKey,
      hasAbsolutePath: flags.hasAbsolutePath,
      displayArgs,
      text,
    };
  } catch {
    return {
      readable: false,
      complete: false,
      hasSensitiveKey: flags.hasSensitiveKey,
      hasAbsolutePath: flags.hasAbsolutePath,
      displayArgs: null,
      text: "",
    };
  }
}

function safeInlineText(value: unknown, fallback = "—"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (ABSOLUTE_PATH_RE.test(trimmed)) return "[已隐藏：项目外绝对路径]";
  return trimmed;
}

function stableMcpAlias(serverId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < serverId.length; i++) {
    hash ^= serverId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `user_mcp_${(hash >>> 0).toString(16).slice(0, 4).padStart(4, "0")}`;
}

export function classifyApprovalTarget(approval: NodeToolApproval, node?: NodeRun): ApprovalTargetMeta {
  const args = approval.arguments && typeof approval.arguments === "object" && !Array.isArray(approval.arguments)
    ? approval.arguments
    : {};
  const name = approval.toolName || "";
  if (name === "fs_write" || name === "fs_edit") {
    const pathText = typeof args.path === "string" ? safeInlineText(args.path, "项目内文件") : "项目内文件";
    return {
      type: "file",
      title: "文件工具",
      label: "目标文件",
      target: pathText,
      policy: "项目内文件 · 单次调用",
    };
  }
  if (name.startsWith("platform:")) {
    const original = name.slice("platform:".length) || "platform";
    const entity = typeof args.parentEntityId === "string"
      ? safeInlineText(args.parentEntityId, "")
      : typeof args.entityId === "string"
        ? safeInlineText(args.entityId, "")
        : "";
    const scope = entity ? `${approval.projectId} · ${entity}` : approval.projectId;
    return {
      type: "platform",
      title: "平台工具",
      label: "工具 / 项目作用域",
      target: `${original} / ${scope}`,
      policy: "项目绑定 · 仍核验业务权限",
    };
  }
  if (name.startsWith("mcp:")) {
    const rest = name.slice("mcp:".length);
    const sep = rest.indexOf(":");
    const serverId = sep > 0 ? rest.slice(0, sep) : "mcp";
    const original = sep > 0 ? rest.slice(sep + 1) : rest || "tool";
    const alias = approval.serverAlias && approval.serverAlias.trim()
      ? safeInlineText(approval.serverAlias, stableMcpAlias(serverId))
      : stableMcpAlias(serverId);
    return {
      type: "mcp",
      title: "用户 MCP 工具",
      label: "稳定别名 / 原始工具",
      target: `${alias} / ${original} · ${serverId}`,
      policy: "未知外部副作用按写处理 · 配置指纹绑定",
    };
  }
  if (name.startsWith("terminal:")) {
    const alias = typeof args.programAlias === "string" ? safeInlineText(args.programAlias, "managed_command") : "managed_command";
    const programLabel = PROGRAM_LABELS[alias.toLowerCase()] ?? alias;
    const perm = String(approval.permission ?? node?.config?.permission ?? "default") || "default";
    const network = approval.network
      ? safeInlineText(approval.network, perm === "full" ? "Allowed" : "Disabled")
      : perm === "full"
        ? "Allowed"
        : "Disabled";
    return {
      type: "terminal",
      title: "受控终端／构建",
      label: "宿主程序 / 固定工作目录",
      target: `${programLabel} · alias=${alias} / node.root`,
      policy: `网络 ${network} · 继承 ${perm} · 不接受工具参数升级`,
    };
  }
  return {
    type: "platform",
    title: "平台工具",
    label: "工具 / 项目作用域",
    target: `${safeInlineText(name, "unknown")} / ${approval.projectId}`,
    policy: "项目绑定 · 仍核验业务权限",
  };
}

export function approvalBelongsToAttempt(approval: NodeToolApproval, node: NodeRun): boolean {
  return approval.nodeRunId === node.id && approval.attempt === node.attempt &&
    !!node.executionAttemptId && approval.executionAttemptId === node.executionAttemptId;
}

export function canDecideNodeToolApproval(approval: NodeToolApproval, nodes: NodeRun[], now: number): boolean {
  return approval.decision === "pending" && Number.isFinite(approval.expiresAt) && approval.expiresAt > now &&
    nodes.some(node => approvalBelongsToAttempt(approval, node) && node.status === "running");
}

/** Only live requests bound to the node's current execution attempt appear in RunView. */
export function pendingApprovalsForRunNode(approvals: NodeToolApproval[], node: NodeRun, now: number): NodeToolApproval[] {
  if (node.status !== "running" || !node.executionAttemptId) return [];
  return approvals.filter(approval => approval.decision === "pending" && approval.expiresAt > now && approvalBelongsToAttempt(approval, node));
}

const decisionLabels: Record<ApprovalDisplayState, string> = {
  pending: "等待审批",
  submitting: "提交中",
  approved: "已允许一次",
  consumed: "批准已使用",
  rejected: "已拒绝",
  expired: "已过期",
  cancelled: "已取消",
  stale: "历史尝试",
  error: "读取失败",
  blocked: "受管底座不可用",
  unknown: "结果未知",
  completed: "已完成",
  failed: "真实失败",
  config_changed: "配置已改变",
  readonly: "只读查看",
  policy_allowed: "宿主策略无需人审",
};

function isTerminalReceiptCompleteSuccess(receipt: NodeToolReceipt | null | undefined): boolean {
  if (!receipt) return true;
  return (
    receipt.status === "succeeded" &&
    receipt.executed === true &&
    receipt.exitCode === 0 &&
    receipt.outputComplete === true &&
    receipt.treeStopped === true &&
    receipt.cleanupComplete === true &&
    !receipt.cleanupError
  );
}

export function resolveApprovalDisplayState(
  approval: NodeToolApproval,
  node: NodeRun,
  now: number,
  readOnly: boolean,
  projection: SafeArgumentsProjection,
  target: ApprovalTargetMeta,
): ApprovalDisplayState {
  if (approval.configurationChanged || approval.decision === "config_changed") return "config_changed";
  if (!projection.readable || !projection.complete || approval.decision === "error") return "error";
  if (approval.decision === "blocked") return "blocked";
  if (approval.decision === "unknown") return "unknown";
  if (approval.decision === "failed") return "failed";
  if (approval.decision === "completed") {
    if (target.type === "terminal" && approval.receipt && !isTerminalReceiptCompleteSuccess(approval.receipt)) {
      return "failed";
    }
    return "completed";
  }
  if (approval.decision === "policy_allowed") return "policy_allowed";
  if (approval.decision === "pending") {
    if (!Number.isFinite(approval.expiresAt) || approval.expiresAt <= now) return "expired";
    if (!canDecideNodeToolApproval(approval, [node], now)) return "stale";
    if (readOnly) return "readonly";
    if (approval.policyBypass) return "policy_allowed";
    return "pending";
  }
  return approval.decision;
}

function formatApprovalTtl(expiresAt: number, now: number): string {
  if (!Number.isFinite(expiresAt)) return "有效期不可识别";
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `剩余 ${mm}:${ss} · 有效期不超过 5 分钟及运行 deadline`;
}

function explanationForState(
  displayState: ApprovalDisplayState,
  target: ApprovalTargetMeta,
  approval: NodeToolApproval,
  node: NodeRun,
): string {
  switch (displayState) {
    case "pending":
      return "此调用等待你的决定；只影响这一次工具调用，其它独立节点继续运行。";
    case "submitting":
      return "正在提交本次决定；重复操作已禁用，不发出第二次批准。";
    case "approved":
      return "只允许了这一次调用，尚不代表执行成功；请核对本次工具回执。";
    case "consumed":
      return "本次批准已消费，不能再次使用；执行结果以工具回执为准。";
    case "rejected":
      return "已拒绝本次调用，宿主未启动该工具；不影响其它独立节点。";
    case "expired":
      return "已超过本请求有效期，宿主未启动该调用；旧批准不能重放。";
    case "cancelled":
      return "本请求已取消，不能恢复批准；是否已有副作用以回执为准，不自动重放。";
    case "stale":
      return approval.attempt !== node.attempt
        ? `这是第 ${approval.attempt} 次尝试的历史请求；当前活动尝试为第 ${node.attempt} 次，禁止恢复或重放。`
        : "此请求不属于当前活动执行尝试，禁止恢复或重放。";
    case "error":
      return "无法完整核对本次参数，禁止批准。重试只重新读取同一请求，不执行工具。";
    case "blocked":
      return target.type === "terminal"
        ? "受管环境未满足安装信任、旁置 runner 或网络策略校验；未启动（executed=false），不是成功，也不是结果未知。请修正节点配置后开始新尝试。"
        : `${target.title}的目录、权限或配置校验未满足；宿主未启动（executed=false），不是成功，也不是结果未知。核对当前工具配置后创建新请求，不复用旧批准。`;
    case "unknown":
      return "副作用可能已发出，但退出或清理结果无法确认。结果未知，禁止自动重放；保留本次回执供核查。";
    case "completed":
      return target.type === "terminal"
        ? "本次完整回执记录已完成。终端仅在 exitCode=0、输出完整、进程树停止且清理完成时使用此状态。"
        : "本次完整工具回执记录已完成；业务是否成功以该工具真实回执为准。";
    case "failed":
      return target.type === "terminal"
        ? "本次工具回执为失败；非零退出、输出不完整或清理失败不能标为成功，不复用旧批准。"
        : "本次工具返回错误／业务校验失败，不能显示成功；请核对该工具回执，不复用旧批准。";
    case "config_changed":
      return "宿主配置指纹与本请求不一致，旧批准已失效。重新读取不能恢复此批准；修正配置后创建新请求。";
    case "readonly":
      return "当前为只读查看；即使请求仍有效，也不能提交批准或拒绝。历史消息始终只读。";
    case "policy_allowed":
      return "当前 agent/full 由宿主策略免人审，仍核验本次身份、参数、配置与期限；不是已执行或已成功。";
    default:
      return "本次工具调用状态已记录，请核对调用身份与回执。";
  }
}

function ApprovalCard({
  approval,
  taskName,
  node,
  state,
  active,
  readOnly,
  now,
  onViewSession,
}: {
  approval: NodeToolApproval;
  taskName: string;
  node: NodeRun;
  state: NodeToolApprovalState;
  active: boolean;
  readOnly: boolean;
  now: number;
  onViewSession?: () => void;
}) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copying, setCopying] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState("");

  const target = classifyApprovalTarget(approval, node);
  const projection = projectSafeApprovalArguments(approval.arguments, approval.sensitiveRedacted === true);
  const submitting = state.submitting.has(approval.id);
  const resolvedState = resolveApprovalDisplayState(approval, node, now, readOnly, projection, target);
  const displayState: ApprovalDisplayState = submitting ? "submitting" : resolvedState;
  const actionable = active && !readOnly && !submitting && resolvedState === "pending" && projection.readable && projection.complete && canDecideNodeToolApproval(approval, [node], now);
  const operationError = state.operationErrors[approval.id] || approval.error || "";

  const effectiveReceipt: NodeToolReceipt | null = approval.receipt
    ? (target.type === "terminal" && !isTerminalReceiptCompleteSuccess(approval.receipt) && approval.receipt.status === "succeeded"
      ? { ...approval.receipt, status: "failed", isError: true }
      : approval.receipt)
    : null;
  const safeReceiptText = effectiveReceipt
    ? JSON.stringify(
      sanitizeValue(effectiveReceipt, "", { complete: true, hasSensitiveKey: false, hasAbsolutePath: false }),
      null,
      2,
    )
    : "";

  const paramsSummaryLabel = projection.complete
    ? `完整工具参数与写入内容${target.type === "terminal" ? "（含宿主绑定字段）" : ""}`
    : "脱敏参数（不可批准）";

  const paramsToolHint = projection.complete
    ? (target.type === "terminal"
      ? "工具仅提交已选 programAlias 与 args；以下完整审批参数含宿主绑定的 programHash / installationId / cwdHash，无绝对路径，不能由工具改写。"
      : "本次完整安全参数，可选择和复制；无省略截断。")
    : "仅复制脱敏显示值，不提供原凭据或绝对路径。";

  const handleCopy = async () => {
    if (!projection.readable || copying) return;
    setCopying(true);
    setCopyFeedback("正在复制本次安全参数…");
    try {
      await navigator.clipboard.writeText(projection.text);
      setCopyFeedback(projection.complete ? "已复制本次完整参数。" : "已复制脱敏显示值，未复制凭据或绝对路径。");
    } catch {
      const pre = preRef.current;
      if (pre && typeof window !== "undefined" && typeof document !== "undefined") {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      setCopyFeedback("浏览器未开放剪贴板；已选择参数，可按 Ctrl+C 复制。");
    } finally {
      setCopying(false);
    }
  };

  const canRetryRead = displayState === "error" && projection.complete;

  return (
    <section
      className="cr155-approval-card cr155-approval-v23"
      data-approval-id={approval.id}
      data-tool-type={target.type}
      data-approval-state={displayState}
      aria-label="节点工具审批"
    >
      <header className="cr155-approval-card-head">
        <div>
          <span className="cr155-approval-eyebrow">单次工具调用</span>
          <h2>
            {target.title} <code>{approval.toolName}</code>
          </h2>
        </div>
        <span className="cr155-approval-badge">{decisionLabels[displayState]}</span>
      </header>

      <p className="cr155-approval-identity">
        {taskName} ／ {node.title} ／ 第 {approval.attempt} 次尝试
      </p>

      <dl className="cr155-approval-authority">
        <dt>项目</dt>
        <dd><code>{approval.projectId}</code></dd>
        <dt>运行</dt>
        <dd><code>{approval.runId}</code></dd>
        <dt>节点运行</dt>
        <dd><code>{approval.nodeRunId}</code></dd>
        <dt>执行尝试</dt>
        <dd><code>{approval.executionAttemptId}</code></dd>
        <dt>本次调用</dt>
        <dd><code>{approval.toolCallId}</code></dd>
        <dt>参数 SHA-256</dt>
        <dd><code data-args-hash="">{approval.finalArgsHash}</code></dd>
        <dt>审批有效期</dt>
        <dd><span data-approval-ttl="">{formatApprovalTtl(approval.expiresAt, now)}</span></dd>
      </dl>

      <dl className="cr155-approval-target">
        <dt>{target.label}</dt>
        <dd><code>{target.target}</code></dd>
        <dt>安全策略</dt>
        <dd>{target.policy}</dd>
      </dl>

      <p className="cr155-approval-status" role="status">
        {explanationForState(displayState, target, approval, node)}
      </p>

      {!projection.complete && (
        <p className="cr155-approval-inline-error" role="alert">
          {!projection.readable
            ? "完整参数尚未读取成功，不能批准。"
            : "宿主屏蔽了凭据／项目外路径，参数不可完整核对。本次禁止批准；修改调用后必须创建新请求。"}
        </p>
      )}

      {displayState === "error" && projection.complete && (
        <p className="cr155-approval-inline-error" role="alert">
          完整参数尚未读取成功，不能批准。
        </p>
      )}

      {!(displayState === "error" && projection.complete) && projection.readable && (
        <details className="cr155-approval-params" data-params-complete={String(projection.complete)}>
          <summary>{paramsSummaryLabel}</summary>
          <div className="cr155-approval-param-tools">
            <span className="cr155-approval-muted">{paramsToolHint}</span>
            <button
              type="button"
              className="orch-btn"
              data-cr155-approval="copy"
              disabled={copying}
              onClick={() => void handleCopy()}
            >
              {projection.complete ? "复制完整参数" : "复制脱敏参数"}
            </button>
          </div>
          <pre
            ref={preRef}
            tabIndex={0}
            aria-label={projection.complete ? "完整工具参数" : "脱敏工具参数"}
          >
            {projection.text}
          </pre>
        </details>
      )}

      {effectiveReceipt && (
        <details className="cr155-approval-receipt">
          <summary>
            本次工具回执 · {effectiveReceipt.status}
            {target.type === "terminal" && effectiveReceipt.phase ? ` / ${effectiveReceipt.phase}` : ""}
          </summary>
          <p className="cr155-approval-muted">
            {target.type === "terminal"
              ? `executed=${String(effectiveReceipt.executed ?? false)} · exitCode=${effectiveReceipt.exitCode ?? "null"} · 输出完整=${String(effectiveReceipt.outputComplete ?? false)} · 进程树停止=${String(effectiveReceipt.treeStopped ?? false)} · 清理完成=${String(effectiveReceipt.cleanupComplete ?? false)}`
              : `executed=${String(effectiveReceipt.executed ?? false)} · isError=${String(effectiveReceipt.isError ?? false)} · 本工具回执，不套用终端 exit / 进程树规则`}
          </p>
          <pre tabIndex={0} aria-label="完整工具回执">{safeReceiptText}</pre>
        </details>
      )}

      {operationError && <p className="cr155-approval-inline-error" role="alert">{operationError}</p>}
      {copyFeedback && <p className="cr155-approval-feedback" role="status">{copyFeedback}</p>}

      <footer className="cr155-approval-card-foot">
        {canRetryRead && (
          <button
            type="button"
            className="orch-btn"
            data-cr155-approval="retry"
            onClick={state.refresh}
          >
            重试读取
          </button>
        )}
        {onViewSession && (
          <button
            type="button"
            className="orch-btn"
            data-cr155-approval="session"
            onClick={onViewSession}
          >
            查看节点会话
          </button>
        )}
        <span className="cr155-approval-spacer" />
        <button
          type="button"
          className="orch-btn"
          data-cr155-approval="deny"
          disabled={!actionable}
          onClick={() => void state.decide(approval, "rejected")}
        >
          拒绝
        </button>
        <button
          type="button"
          className="orch-btn primary cr155-approval-primary"
          data-cr155-approval="allow"
          disabled={!actionable}
          onClick={() => void state.decide(approval, "approved")}
        >
          {submitting ? "提交中…" : "允许一次"}
        </button>
      </footer>
    </section>
  );
}

export function NodeToolApprovalPanel({
  projectId,
  runId,
  taskName,
  node,
  state,
  active,
  readOnly,
  onViewSession,
  showEmpty = false,
}: {
  projectId: string;
  runId: string;
  taskName: string;
  node: NodeRun;
  state: NodeToolApprovalState;
  active: boolean;
  readOnly: boolean;
  onViewSession?: () => void;
  showEmpty?: boolean;
}) {
  const rows = state.approvals.filter(approval =>
    approval.projectId === projectId &&
    approval.runId === runId &&
    approval.nodeRunId === node.id &&
    approval.attempt === node.attempt,
  );
  const [now, setNow] = useState(() => Date.now());
  const hasLivePending = rows.some(item => item.decision === "pending" && Number.isFinite(item.expiresAt) && item.expiresAt > now);
  useEffect(() => {
    if (!hasLivePending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLivePending]);

  const showLoading = state.loading && !state.approvals.length;
  const showError = !!state.error;
  const showEmptyNotice = showEmpty && !showLoading && !showError && rows.length === 0;
  if (!showLoading && !showError && !showEmptyNotice && rows.length === 0) return null;

  return (
    <div className="cr155-approval-stack" aria-label="本次运行工具请求">
      {showLoading && (
        <p className="cr155-approval-query-loading" role="status">正在读取当前项目／运行的工具审批请求…</p>
      )}
      {showError && (
        <div className="cr155-approval-query-error" role="alert">
          <span>无法读取本次运行的工具审批：{state.error}</span>
          <button type="button" className="orch-btn" onClick={state.refresh}>重试读取</button>
        </div>
      )}
      {showEmptyNotice && (
        <p className="cr155-approval-query" role="status">当前运行没有有效的工具审批请求。历史记录仍只读，其它节点继续运行。</p>
      )}
      {rows.map(approval => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          taskName={taskName}
          node={node}
          state={state}
          active={active}
          readOnly={readOnly}
          now={now}
          onViewSession={onViewSession}
        />
      ))}
    </div>
  );
}

/** RunView owns one request stream; graph and node session share this state. */
export function useNodeToolApprovals(projectId: string, runId: string | null, nodes: NodeRun[], runStatus: string | null, active: boolean, readOnly: boolean): NodeToolApprovalState {
  const key = JSON.stringify([projectId, runId]);
  const [result, setResult] = useState<{ key: string; rows: NodeToolApproval[]; loading: boolean; error: string }>({ key: "", rows: [], loading: false, error: "" });
  const [revision, setRevision] = useState(0);
  const [operations, setOperations] = useState<{ key: string; submitting: Set<string>; errors: Record<string, string> }>({ key: "", submitting: new Set(), errors: {} });
  const request = useRef(0), operationEpoch = useRef(0), busy = useRef(new Set<string>());
  const scope = useRef({ key, projectId, runId, nodes, runStatus, active, readOnly });
  scope.current = { key, projectId, runId, nodes, runStatus, active, readOnly };
  useEffect(() => {
    operationEpoch.current++;
    busy.current.clear();
    setOperations({ key, submitting: new Set(), errors: {} });
    return () => { operationEpoch.current++; request.current++; busy.current.clear(); };
  }, [key]);
  useEffect(() => {
    if (!active || !runId) return;
    let live = true;
    let timer: number | undefined;
    const load = async () => {
      const sequence = ++request.current;
      setResult(previous => previous.key === key ? { ...previous, loading: previous.rows.length === 0 && !previous.error } : { key, rows: [], loading: true, error: "" });
      try {
        const rows = await api.nodeToolApprovals(projectId, runId);
        if (!live || sequence !== request.current || scope.current.key !== key) return;
        if (rows.some(row => row.projectId !== projectId || row.runId !== runId)) throw new Error("工具审批记录不属于当前项目或运行。");
        setResult({ key, rows, loading: false, error: "" });
      } catch (cause) {
        if (live && sequence === request.current && scope.current.key === key) setResult(previous => ({ key, rows: previous.key === key ? previous.rows : [], loading: false, error: String(cause) }));
      } finally {
        if (live && isActive(scope.current.runStatus ?? "")) timer = window.setTimeout(() => void load(), 1000);
      }
    };
    void load();
    return () => { live = false; request.current++; window.clearTimeout(timer); };
  }, [projectId, runId, key, active, runStatus, revision]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const decide = useCallback(async (approval: NodeToolApproval, decision: "approved" | "rejected") => {
    const current = scope.current;
    const projection = projectSafeApprovalArguments(approval.arguments, approval.sensitiveRedacted === true);
    if (!current.active || current.readOnly || !current.runId || !isActive(current.runStatus ?? "") ||
        approval.projectId !== current.projectId || approval.runId !== current.runId ||
        !projection.readable || !projection.complete ||
        !canDecideNodeToolApproval(approval, current.nodes, Date.now()) || busy.current.has(approval.id)) return;
    const sourceKey = current.key, epoch = operationEpoch.current;
    busy.current.add(approval.id);
    setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: previous.key === sourceKey ? { ...previous.errors, [approval.id]: "" } : {} }));
    try {
      const next = await api.decideNodeToolApproval(current.projectId, current.runId, approval.id, approval.finalArgsHash, decision);
      if (scope.current.key !== sourceKey || operationEpoch.current !== epoch) return;
      if (next.id !== approval.id || next.projectId !== current.projectId || next.runId !== current.runId || next.nodeRunId !== approval.nodeRunId || next.attempt !== approval.attempt || next.executionAttemptId !== approval.executionAttemptId || next.finalArgsHash !== approval.finalArgsHash) throw new Error("审批回执身份或参数已变化，请重新读取当前请求。");
      request.current++;
      setResult(previous => previous.key === sourceKey ? { ...previous, rows: previous.rows.map(row => row.id === next.id ? next : row) } : previous);
      refresh();
    } catch (cause) {
      if (scope.current.key === sourceKey && operationEpoch.current === epoch) setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: { ...(previous.key === sourceKey ? previous.errors : {}), [approval.id]: String(cause) } }));
    } finally {
      if (scope.current.key === sourceKey && operationEpoch.current === epoch) {
        busy.current.delete(approval.id);
        setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: previous.key === sourceKey ? previous.errors : {} }));
      }
    }
  }, [refresh]);
  return { approvals: result.key === key ? result.rows : [], loading: result.key !== key || result.loading, error: result.key === key ? result.error : "", operationErrors: operations.key === key ? operations.errors : {}, submitting: operations.key === key ? operations.submitting : new Set(), refresh, decide };
}
