// CR-212 部分 A（FEAT-011／STORY-021）软件隔离验证夹具：真实 WorkspaceHome / ChatPanel / SessionHistoryList + 真实 CSS + 合成 __ipc。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider, useToast } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { WorkspaceHome } from "@/modules/workspace/WorkspaceHome";
import { ChatPanel, type ChatController } from "@/modules/chat/ChatPanel";
import { SessionHistoryList } from "@/modules/chat/SessionList";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/theme/cr044.css";
import "@/theme/tab-overflow.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/theme/cr128.css";
import "@/modules/workbench/workbench.css";

installScrollbarReveal();
const qs = new URLSearchParams(location.search);
const mode = qs.get("mode") || "workspace";
document.documentElement.dataset.theme = qs.get("theme") === "dark" ? "dark" : "light";

// 提示机制自检：仅用于证明 toast 渲染与聚合真实可用（空调用可被识别）。
function ToastProbe() {
  const toast = useToast();
  return (
    <button
      id="toast-probe"
      type="button"
      aria-hidden="true"
      tabIndex={-1}
      style={{ position: "fixed", left: -9999, top: 0 }}
      onClick={() => toast("夹具提示自检", "info")}
    >
      probe
    </button>
  );
}

function WorkbenchFixture() {
  const [controller, setController] = useState<ChatController | null>(null);
  return (
    <div className="wb-shell" style={{ height: "100vh", width: "100vw" }}>
      <aside className="wb-hist" style={{ width: 288, flex: "0 0 288px" }}>
        {controller ? (
          <SessionHistoryList
            items={controller.sessions}
            currentId={controller.currentId}
            draftRow={controller.draftActive ? { active: true, hasContent: controller.draftHasContent } : null}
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
        ) : (
          <div style={{ padding: 16 }}>加载中…</div>
        )}
      </aside>
      <section className="wb-conv">
        <ChatPanel
          projectId="p1"
          projectInfo={{ id: "p1", name: "预约服务", kind: "code", rootUri: "/demo/booking", isDefault: false }}
          rootUri="/demo/booking"
          office={false}
          visible
          variant="workbench"
          className="wb-chat-panel"
          onController={setController}
        />
      </section>
    </div>
  );
}

function WorkspaceFixture() {
  return (
    <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}>
      <WorkspaceHome />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>
      <ToastProbe />
      {mode === "workbench" ? <WorkbenchFixture /> : <WorkspaceFixture />}
    </ToastProvider>
  </AppProvider>,
);