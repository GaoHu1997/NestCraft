import React from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/theme/cr044.css";
import "@/theme/tab-overflow.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/theme/cr128.css";
import App from "@/App";
import { WorkspaceHome } from "@/modules/workspace/WorkspaceHome";
import { SettingsCenter } from "@/modules/settings";

installScrollbarReveal();

const mode = new URLSearchParams(location.search).get("mode") || "workspace";

function WorkspaceFixture() {
  return <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}><WorkspaceHome /></div>;
}

function SettingsFixture() {
  return <SettingsCenter initialTab="archive" onOpenTab={() => {}} onClose={() => { window.dispatchEvent(new CustomEvent("cr196:settings-closed")); }} />;
}

function Root() {
  if (mode === "app") return <App />;
  if (mode === "settings") return <SettingsFixture />;
  return <WorkspaceFixture />;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProvider>
      <ToastProvider><Root /></ToastProvider>
    </AppProvider>
  </React.StrictMode>,
);
