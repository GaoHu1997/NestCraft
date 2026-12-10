import { useEffect, useState } from "react";
import { approvalSource, type PendingApproval } from "./chatApprovals";

export function ComposerApproval({ request, count, pendingDecision, error, onDecide, onStop }: {
  request: PendingApproval;
  count: number;
  pendingDecision: boolean;
  error?: string;
  onDecide: (decision: "allowOnce" | "deny") => void;
  onStop: () => void;
}) {
  const [expired, setExpired] = useState(() => request.expiresAt != null && request.expiresAt <= Date.now());
  useEffect(() => {
    if (request.expiresAt == null || expired) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, request.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [request.expiresAt, expired]);
  const source = approvalSource(request.requestId, request.source);
  const server = source === "server";
  const label = server ? "服务器操作" : source === "platform" ? "栖造平台" : "Grok";
  const title = server ? "等待服务器操作审批" : "等待你的审批";
  const operation = request.toolTitle ?? request.toolName;
  const task = request.agentTask && request.agentTask !== operation ? `${request.agentTask} · ` : "";
  let sourceLabel = `${label} · ${task}${operation} · ${server ? "仅本条命令" : "仅本次操作"}`;
  let parameters = request.inputJson;
  if (server) {
    try {
      const input = JSON.parse(request.inputJson);
      const target = input?.target;
      if (typeof input?.command === "string" && target && typeof target === "object") {
        parameters = input.command;
        const host = typeof target.host === "string" ? target.host : "";
        const name = typeof target.name === "string" ? target.name : "服务器操作";
        const address = host ? `${host}${typeof target.port === "number" && target.port !== 22 ? `:${target.port}` : ""}` : "";
        const username = typeof target.username === "string" ? target.username : "";
        sourceLabel = [name, address, username, "本次连接", "仅本条命令"].filter(Boolean).join(" · ");
        if (typeof target.fingerprint === "string") parameters += `\n\n主机指纹：${target.fingerprint}`;
      }
    } catch { /* 未识别的参数保持原文供审阅。 */ }
  }
  return <section className="chat-composer-approval" aria-label="输入区待审操作" data-approval-request={request.requestId}>
    <header>
      <span className="chat-composer-approval-dot" aria-hidden="true" />
      <h3 tabIndex={-1}>{title}</h3>
      {count > 1 && <span className="chat-composer-approval-count">共 {count} 项待审 · 逐项决定</span>}
    </header>
    <div className="chat-composer-approval-source">{sourceLabel}</div>
    <pre tabIndex={0} aria-label={server ? "服务器审批参数" : "审批参数"}>{parameters}</pre>
    <p>{server ? "提案已提交，命令尚未执行。主会话继续等待本次审批结果。" : "主会话保留原调用，收到审批结果后继续。"}</p>
    {pendingDecision && <p role="status">提交中，原调用继续等待。</p>}
    {expired && <p role="status">审批有效期已过，等待原请求结算。</p>}
    {error && <p className="chat-composer-approval-error" role="alert">{error}</p>}
    <footer>
      <button type="button" onClick={onStop}>停止任务</button>
      <button type="button" disabled={pendingDecision || expired} onClick={() => onDecide("deny")}>拒绝</button>
      <button type="button" className="primary" disabled={pendingDecision || expired} onClick={() => onDecide("allowOnce")}>允许一次</button>
    </footer>
  </section>;
}
