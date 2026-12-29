import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { WorkspaceHome } from "@/modules/workspace/WorkspaceHome";
import { ChatPanel } from "@/modules/chat/ChatPanel";
import { SessionHistoryList } from "@/modules/chat/SessionList";
import type { ChatController } from "@/modules/chat/ChatPanel";
import { restoreComposerDraft } from "@/modules/chat/Composer";
import * as api from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/theme/cr044.css";
import "@/theme/tab-overflow.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/theme/cr128.css";

installScrollbarReveal();
const qs = new URLSearchParams(location.search);
const mode = qs.get("mode") || "workspace";
document.documentElement.dataset.theme = qs.get("theme") === "dark" ? "dark" : "light";
(window as any).__cr200 = {
  seedDraftExtras: () => restoreComposerDraft("chat:p1::new", [{ kind: "file", objectId: "README.md", display: "README.md" }], [{ name: "表单截图.png", mime: "image/png", byteSize: 68, imageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6GkAAAAASUVORK5CYII=" }]),
};

function HistoryFixture() {
  const [items, setItems] = useState<api.SessionMeta[]>([]);
  const [loading, setLoading] = useState<"first" | "idle">("first");
  useEffect(() => {
    let alive = true;
    void api.chatSessions("p1").then((rows) => { if (!alive) return; setItems(rows); setLoading("idle"); }).catch(() => { if (alive) setLoading("idle"); });
    return () => { alive = false; };
  }, []);
  return <div style={{ height: "100vh", width: 300, display: "flex", flexDirection: "column", background: "var(--surface)" }}>
    <SessionHistoryList items={items} currentId="s1" runningIds={["s-run"]} total={items.length} hasMore={false} loading={loading} error={null} keyword="" onNew={() => {}} onSwitch={() => {}} onLoadMore={() => {}} onSearch={() => {}} onShowAll={() => {}} onRetry={() => {}} onDelete={() => {}} onCopyId={() => {}} onFork={() => {}} onPin={() => {}} onRename={() => {}} />
  </div>;
}

function WorkspaceFixture() {
  return <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}><WorkspaceHome /></div>;
}

function ChatFixture() {
  return <div style={{ height: "100vh", width: "420px", marginLeft: "340px", display: "flex", flexDirection: "column", position: "relative" }}><ChatPanel projectId="p1" rootUri="/demo/booking" visible /></div>;
}

createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>{mode === "history" ? <HistoryFixture /> : mode === "chat" ? <ChatFixture /> : <WorkspaceFixture />}</ToastProvider>
  </AppProvider>,
);
