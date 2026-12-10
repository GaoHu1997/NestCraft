// Local UI probe: production React components, isolated browser IPC, and no host Git/CLI/model calls.
import React from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui";
import { AppProvider } from "@/store/app";
import { installScrollbarReveal } from "@/components/scrollbar";
import { installDesignPreview } from "@/smoke/design-preview";
import { ChatPanel } from "@/modules/chat/ChatPanel";
import type { ChatController } from "@/modules/chat/ChatPanel";
import type { ChatWorktreeStatus, Project, SessionMeta } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/workbench/workbench.css";

const probe = new URLSearchParams(location.search);
document.documentElement.dataset.theme = probe.get("theme") ?? "light";
installScrollbarReveal();
await installDesignPreview();
const internals = window.__TAURI_INTERNALS__!;
const original = internals.invoke.bind(internals);
const project = await original<Project>("create_project", { name: "Worktree 合成测试", kind: "code", rootUri: "/demo/worktree-source" });
const placement = new Map<string, "planned" | "ready" | "missing">();
const operations: { id: string; expected: unknown }[] = [];
const fakePath = 'C:\\示例\\栖造\\chat-worktrees\\60182b07\\checkout';
const view = (state: ChatWorktreeStatus["state"], canChange: boolean, reason: string | null = null): ChatWorktreeStatus => ({
  state, canChange, reason, path: state === "ready" || state === "missing" ? fakePath : null,
  baseCommit: state === "ready" || state === "missing" ? "4fa8c21" : null,
});
let controller: ChatController | null;
let failNext = false;
let worktreeBranch: string | null = null;
const branches = Array.from({ length: 25 }, (_, i) => ({ name: i ? `feature/example-${i}` : "main", kind: "local", current: i === 0 }));
const stage = probe.get("sidebar") === "1" ? "sidebar" : "workbench";
Object.assign(window, { worktreeProbe: {
  operations, failNext() { failNext = true; }, setWorktreeBranch(branch: string) { worktreeBranch = branch; },
  async open(id: string) { controller?.openSession(await original<SessionMeta>("chat_session_get", { id })); },
  get currentId() { return controller?.currentId; },
  setMissing(id: string) { placement.set(id, "missing"); },
} });
internals.invoke = (async (command: string, raw: Record<string, unknown> = {}, options?: unknown) => {
  if (command === "git_status") return raw.repoPath === fakePath
    ? { state: worktreeBranch ? "ready" : "detached", branch: worktreeBranch, headOid: "76051fe" }
    : { state: "ready", branch: "main", headOid: "4fa8c21" };
  if (command === "git_branches") return raw.repoPath === fakePath
    ? [...branches.map(branch => ({ ...branch, current: false })), ...(worktreeBranch ? [{ name: worktreeBranch, current: true, kind: "local" }] : [])]
    : branches;
  if (command === "chat_session_generate_title") return original("chat_session_get", { id: raw.id });
  if (command === "chat_worktree_status") {
    const id = raw.sessionId as string | null;
    const state = id ? placement.get(id) : undefined;
    if (state === "ready") return view("ready", false);
    if (state === "missing") return view("missing", false, "会话的 Worktree 已失效，请恢复原目录或新建会话。");
    if (state === "planned") return view("planned", true);
    if (id && (await original<SessionMeta>("chat_session_get", {id})).messageCount) return view("local", false, "已开始的会话不能切换工作区，请新建会话。");
    return view("local", true);
  }
  if (command === "chat_worktree_set") {
    const id = raw.sessionId as string;
    if (raw.enabled) { placement.set(id, "planned"); return view("planned", true); }
    placement.delete(id); return view("local", true);
  }
  if (command === "chat_send") {
    const id = (raw.payload as { sessionId: string }).sessionId;
    operations.push({ id, expected: raw.worktreeExpected });
    if (placement.get(id) === "planned") {
      await new Promise(done => setTimeout(done, 720));
      if (failNext) { failNext = false; throw new Error("无法创建 Worktree。请检查 Git 仓库及目录权限后重试。"); }
      placement.set(id, "ready");
    } else if (placement.get(id) === "missing") throw new Error("会话的 Worktree 已失效，请恢复原目录或新建会话。");
  }
  return original(command, raw, options as never);
}) as typeof internals.invoke;

const frame = document.getElementById("root")!;
Object.assign(frame.style, { margin: "12px auto", width: `min(calc(100% - 28px), ${stage === "sidebar" ? 340 : 858}px)`, height: "min(65vh, 584px)" });
if (stage === "workbench") frame.classList.add("wb-conv");
createRoot(frame).render(<AppProvider><ToastProvider><ChatPanel projectId={project.id} rootUri={project.rootUri} width={stage === "sidebar" ? 340 : undefined}
  className={stage === "workbench" ? "wb-chat-panel" : undefined} variant={stage} onController={value => { controller = value; }}/></ToastProvider></AppProvider>);
