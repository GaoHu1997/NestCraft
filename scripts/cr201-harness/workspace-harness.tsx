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
import { WorkspaceHome } from "@/modules/workspace/WorkspaceHome";
import { SettingsArchive } from "@/modules/settings/SettingsArchive";

installScrollbarReveal();

const mode = new URLSearchParams(location.search).get("mode") || "workspace";
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";

function Root() {
  if (mode === "archive") {
    return (
      <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <SettingsArchive active />
      </div>
    );
  }
  return (
    <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}>
      <WorkspaceHome />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProvider>
      <ToastProvider><Root /></ToastProvider>
    </AppProvider>
  </React.StrictMode>,
);
