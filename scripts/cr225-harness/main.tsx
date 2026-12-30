import React from "react";
import { createRoot } from "react-dom/client";
import { setupInvoke } from "@/api";
import { ToastProvider } from "@/components/ui";
import { CodeArea } from "@/modules/editor";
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
import "@/components/pane-resize.css";

setupInvoke();
installScrollbarReveal();

function Harness() {
  return (
    <ToastProvider>
      <div style={{ width: "100vw", height: "100vh", display: "flex", flexDirection: "column" }}>
        <CodeArea rootUri="D:/demo-editor" projectId="proj-demo" visible />
      </div>
    </ToastProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
