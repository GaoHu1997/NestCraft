import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatOverlayProvider, useChatOverlay } from "../src/modules/chat/overlay";
import { OperationApprovals, type ApprovalReceipt } from "../src/modules/servers/OperationApproval";
import type { PendingApproval } from "../src/api";
import { installScrollbarReveal } from "../src/components/scrollbar";
import "../src/theme/tokens.css";
import "../src/theme/base.css";

installScrollbarReveal();
const items: PendingApproval[] = Array.from({ length: 5 }, (_, index) => ({
  id: `approval-demo-${index}`, hostId: "demo-host", hostName: "演示主机",
  host: "192.0.2.10", port: 22, username: "demo", fingerprint: "SHA256:演示指纹",
  operation: null, command: `printf '演示审批 ${index + 1}'\n${"# 合成参数，仅供审批演示\n".repeat(6)}`,
  risk: "high", createdAt: Date.now() - index * 1000,
}));

function Panel() {
  const overlay = useChatOverlay();
  const [open, setOpen] = useState(false);
  const [receipts, setReceipts] = useState<ApprovalReceipt[]>([]);
  const [outside, setOutside] = useState(0);
  return <main style={{ padding: 24, height: "100dvh", display: "flex", flexDirection: "column", gap: 14 }}>
    <h1>会话审批 · 正式组件隔离验证</h1>
    <p>合成审批，不连接模型、CLI 或主机。</p>
    <div ref={overlay.scopeRef} style={{ maxWidth: 560 }}>
      <button className="btn" ref={button => overlay.registerTrigger("model", button)} data-chat-overlay-trigger="model"
        id="model-trigger" aria-expanded={overlay.activeOverlay === "model"}
        onClick={event => overlay.toggle("model", event.currentTarget)}>模型选择</button>
      {overlay.activeOverlay === "model" && <div role="dialog" aria-label="合成模型浮层" data-chat-overlay="model"
        style={{ position: "fixed", right: 16, bottom: 16, padding: 18, border: "1px solid var(--line)", background: "var(--surface)" }}>示例模型 · High</div>}
      <textarea className="textarea" aria-label="原草稿" defaultValue="原草稿与选区保持" style={{ marginTop: 12 }} />
    </div>
    <div style={{ display: "flex", gap: 8 }}>
      <button className="btn" id="open-approval" onClick={() => setOpen(true)}>打开运维审批</button>
      <button className="btn" id="outside" onClick={() => setOutside(value => value + 1)}>外部动作 {outside}</button>
    </div>
    <output aria-label="审批回执数">{receipts.length}</output>
    <OperationApprovals items={items} receipts={receipts} busy={null} open={open} onClose={() => setOpen(false)}
      decide={(item, decision) => setReceipts(value => [...value, { item,
        status: decision === "approve" ? "succeeded" : "rejected",
        message: decision === "approve" ? "合成执行结果，退出码 0" : "合成拒绝结果" }])} />
  </main>;
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
createRoot(document.getElementById("root")!).render(<ChatOverlayProvider><Panel /></ChatOverlayProvider>);
