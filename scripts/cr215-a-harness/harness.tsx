// CR-212 部分 B（FEAT-010／STORY-124）软件隔离验证夹具：
// 真实 ChatPanel / StatsBar / WorkspaceChangesBar / Composer + 真实 CSS + 合成 __ipc。
import React from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { ChatPanel } from "@/modules/chat/ChatPanel";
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
const w = Number(qs.get("w"));
document.documentElement.dataset.theme = qs.get("theme") === "dark" ? "dark" : "light";

function ChatSurface(props: { width?: number }) {
  return (
    <ChatPanel
      projectId="p1"
      projectInfo={{ id: "p1", name: "预约服务", kind: "code", rootUri: "/demo/booking", isDefault: false }}
      rootUri="/demo/booking"
      office={false}
      visible
      variant={props.width ? "sidebar" : "workbench"}
      width={props.width}
      className={props.width ? "cr212b-panel" : "wb-chat-panel"}
    />
  );
}

function Panel() {
  // 窄档：固定面板宽度的 AI 侧栏形态；宽档：项目 AI 工作台的真实 .wb-conv 宿主（面板 width:100%）。
  if (w) {
    return (
      <div
        className="cr212b-host"
        style={{ display: "flex", justifyContent: "center", height: "100vh", width: "100vw", background: "var(--bg)" }}
      >
        <div style={{ width: w, height: "100%", minWidth: 0 }}>
          <ChatSurface width={w} />
        </div>
      </div>
    );
  }
  return (
    <div className="wb-shell" style={{ height: "100vh", width: "100vw" }}>
      <section className="wb-conv">
        <ChatSurface />
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>
      <Panel />
    </ToastProvider>
  </AppProvider>,
);
