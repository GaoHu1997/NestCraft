import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { setupInvoke, type WorkspaceChangesSummary } from "../src/api";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { Composer } from "../src/modules/chat/Composer";
import { WorkspaceChangesBar } from "../src/modules/chat/WorkspaceChangesBar";
import { StatsBar, type StatsData } from "../src/modules/chat/StatsBar";
import { ChatOverlayProvider, useChatOverlay } from "../src/modules/chat/overlay";
import { ReadingColumnHandles, useReadingColumn } from "../src/modules/chat/reading-column";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/modules/chat/chat.css";
import "../src/modules/chat/chat-narrow.css";
import "../src/modules/chat/message-zcode.css";

const params = new URLSearchParams(location.search);
const width = Number(params.get("panelWidth") || innerWidth);
document.documentElement.dataset.theme = params.get("theme") || "light";
const calls: { command: string; args: unknown }[] = [];
const failures: string[] = [];
const errors: string[] = [];
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const diff = ["diff --git a/src/synthetic.ts b/src/synthetic.ts", "--- a/src/synthetic.ts", "+++ b/src/synthetic.ts", "@@ -1,2 +1,2 @@", "-const value = 'before';", "+const value = 'after';", ...Array.from({ length: 120 }, (_, index) => ` ${index}: synthetic context only`)].join("\n");
const files = [
  { path: "src/modules/chat/ChatPanel.tsx", status: "M", additions: 128, deletions: 34 },
  { path: "src/modules/chat/chat.css", status: "M", additions: 42, deletions: 11 },
  { path: "docs/PRD/CR-182-AI会话区变更入口与底部布局稳定.md", status: "A", additions: 86, deletions: 0 },
  { path: "src/modules/chat/WorkspaceChangesBar.tsx", status: "M", additions: 19, deletions: 7 },
];
const summary = (state: string): WorkspaceChangesSummary | null => {
  if (["clean", "loading", "error"].includes(state)) return null;
  const list = [...files, ...Array.from({ length: 102 }, (_, index) => ({ path: `src/synthetic/file-${String(index).padStart(3, "0")}.ts`, status: "M", additions: 1, deletions: 0 }))];
  return { isWorktree: state === "worktree", workspaceRoot: "D:/synthetic/cr182/worktree", sourceRoot: state === "worktree" ? "D:/synthetic/cr182/source" : null, baseCommit: "0123456789abcdef", files: list, totalAdditions: state === "large" ? 987654321 : 13100, totalDeletions: state === "large" ? 123456789 : 23 };
};
const empty: StatsData = { rounds: null, msgs: 0, modelMs: null, toolMs: null, ttftMs: null, tps: null, tokensIn: null, tokensOut: null, cacheRead: null, contextUsed: null, contextLimit: null };
const statistics: Record<string, StatsData> = {
  empty,
  full: { ...empty, rounds: 12, steps: 36, tps: 24, msgs: 24, modelMs: 12340, toolMs: 3200, ttftMs: 800, tokensIn: 4000, cacheRead: 6000, tokensOut: 12000, contextUsed: 38400, contextLimit: 128000 },
  partial: { ...empty, rounds: 12, tokensIn: 7000, contextUsed: 38400 },
  zero: { ...empty, rounds: 0, steps: 0, tps: 0, tokensIn: 0, cacheRead: 0, tokensOut: 0, contextUsed: 0, contextLimit: 128000 },
  long: { ...empty, rounds: 999999999, steps: 999999999, tps: 999999999, tokensIn: 999999999999, cacheRead: 999999999999, tokensOut: 999999999999, contextUsed: 999999999999, contextLimit: 999999999999, modelMs: 999999999, toolMs: 999999999, ttftMs: 999999999 },
};

(window as any).__TAURI_INTERNALS__ = {
  invoke: async (command: string, args: unknown) => {
    calls.push({ command, args });
    if (command === "chat_workspace_file_diff") {
      if (failures.includes("diff")) throw new Error("合成 Diff 读取失败");
      return diff;
    }
    if (command === "chat_worktree_apply_to_source") {
      if (failures.includes("merge")) throw new Error("合成三方合并冲突：未改任何文件");
      return { appliedFiles: 4, message: "合成三方合并完成；没有磁盘写入" };
    }
    throw new Error(`隔离夹具拒绝未授权 IPC：${command}`);
  },
};
setupInvoke();
installScrollbarReveal();

function Panel() {
  const overlay = useChatOverlay();
  const panelRef = useRef<HTMLDivElement>(null);
  const reading = useReadingColumn(panelRef);
  const [state, setState] = useState(params.get("state") || "changed");
  const [stats, setStats] = useState(params.get("stats") || "empty");
  const [draft, setDraft] = useState("保留这条合成草稿、光标和选区，不发送也不执行。");
  const [refreshes, setRefreshes] = useState(0);
  const worktree = state === "worktree";
  useEffect(() => {
    (window as any).CR182Software = {
      ready: true, calls, errors, setState, setStats, setDraft,
      getState: () => ({ state, stats, draft, refreshes, overlay: overlay.activeOverlay, left: reading.left, right: reading.right }),
      fail: (kind: string, enabled: boolean) => { const index = failures.indexOf(kind); if (enabled && index < 0) failures.push(kind); else if (!enabled && index >= 0) failures.splice(index, 1); },
    };
  }, [state, stats, draft, refreshes, overlay.activeOverlay, reading.left, reading.right]);
  const changes = <WorkspaceChangesBar {...{ sessionId: "cr182-synthetic-session", projectId: "cr182-synthetic-project", rootUri: "D:/synthetic/cr182/source", summary: summary(state), loading: state === "loading", error: state === "error" ? "合成读取失败" : null, onRefresh: () => { setRefreshes(count => count + 1); if (state === "error") setState("changed"); } }} />;
  const hat = {
    gitStatus: { state: "branch" as const, branch: "feature/booking-idempotency", headOid: "0123456789abcdef" },
    branches: [{ name: "feature/booking-idempotency", current: true }, { name: "main", current: false }],
    worktree: { state: worktree ? "ready" as const : "local" as const, canChange: true, path: worktree ? "D:/synthetic/cr182/worktree" : null, baseCommit: "0123456789abcdef", reason: null },
    onWorktreeChange: (next: boolean) => setState(next ? "worktree" : "changed"),
    onCopyWorktree: () => {}, workspaceChanges: changes,
  };
  return <div id="software-panel" className="chat-panel" ref={node => { (panelRef as any).current = node; (overlay.scopeRef as any).current = node; }} style={{ width, maxWidth: "100%", height: "100%", ...reading.style }}>
    <div className="chat-head"><span className="chat-head-title">预约服务 / 新会话</span></div>
    <div className="chat-msgs chat-zcode-messages" aria-label="合成会话内容">
      <div style={{ textAlign: "center", padding: "140px 0" }}><h2>从一个想法开始</h2><p>隔离软件夹具；不发送、不读用户数据。</p></div>
      <div id="nested-scroll" style={{ maxHeight: 120, overflow: "auto" }}>{Array.from({ length: 35 }, (_, index) => <p key={index}>合成嵌套内容 {index}</p>)}</div>
      <div style={{ height: 850 }}>合成长消息占位</div>
      <ReadingColumnHandles controller={reading} />
    </div>
    <div className="chat-composer-wrap">
      <div className="chat-composer-input"><Composer scopeKey="cr182-isolated-draft" projectId="cr182-synthetic-project" rootUri="D:/synthetic/cr182/source" sessions={[]} value={draft} streaming={false} visionEnabled={false} hat={hat} onChange={setDraft} onSend={async () => { throw new Error("夹具禁止发送"); }} onStop={() => {}} /></div>
      <StatsBar data={statistics[stats]} />
    </div>
  </div>;
}
const host = document.getElementById("root")!;
// 只定义测试宿主尺寸；正式控件、浮层及滚动条不注入测试样式。
host.style.cssText = "display:flex;justify-content:center;height:calc(100vh - 68px);width:100%;margin-top:68px";
createRoot(host).render(<ToastProvider><ChatOverlayProvider><Panel /></ChatOverlayProvider></ToastProvider>);
