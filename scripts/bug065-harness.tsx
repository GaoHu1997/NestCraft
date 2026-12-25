import React, { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/orchestration/orchestration.css";
import "@/modules/orchestration/cr143-node.css";
import { NodeInspector } from "@/modules/orchestration/NodeInspector";
import { mountDbkit } from "@/dbkit/mount";
import type { FlowDefinition, FlowNode, OrchestrationExecutor } from "@/modules/orchestration/types";

declare global {
  interface Window {
    __BUG065__?: { ready: Promise<void>; dispose: () => void; error?: string };
  }
}

const model = {
  providerId: "magpie",
  providerName: "Magpie",
  protocol: "openai",
  modelRowId: "m1",
  modelId: "deepseek-v4.1",
  displayName: "DeepSeek V4.1",
  vision: false,
  defaultEffort: "high",
  efforts: { high: "high", low: "low" },
  contextWindow: 128000,
  maxTokens: 8192,
};
const executors: OrchestrationExecutor[] = [{
  id: "claude",
  displayName: "Claude Code",
  available: true,
  reason: null,
  models: [
    model,
    { ...model, modelRowId: "m2", modelId: "deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash 1017" },
  ],
  permissions: [
    { id: "default", name: "默认模式", description: "" },
    { id: "plan", name: "规划模式", description: "" },
  ],
  defaultPermission: "default",
}];
const node: FlowNode = {
  id: "exec-1",
  type: "exec",
  title: "① 画像与入口账本",
  x: 0,
  y: 0,
  config: {
    cli: "claude",
    providerId: "magpie",
    model: "deepseek-v4.1",
    effort: "high",
    permission: "default",
    prompt: "识别项目用途及前端 / 后端 / 全栈 / 桌面 / CLI / 库形态。\n整理项目画像与入口地图。",
    input: "宿主冻结的生产源码清单及接口",
    reference: "本次源码版本、入口覆盖与证据索引、当前有效产物和评审问题",
    outputLabel: "项目画像与完整入口账本",
  },
};
const definition: FlowDefinition = { schemaVersion: 2, nodes: [node], edges: [] };

function Host() {
  const mountRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mountPoint = mountRef.current;
    if (!mountPoint) return;
    let disposed = false;
    let handle: { dispose: () => void } | undefined;
    const ready = mountDbkit(mountPoint, { initialSourceId: "orders", showSourceBack: false })
      .then((mounted) => {
        if (disposed) mounted.dispose();
        else handle = mounted;
      })
      .catch((error) => {
        if (window.__BUG065__) window.__BUG065__.error = String(error);
      });
    window.__BUG065__ = {
      ready,
      dispose: () => {
        disposed = true;
        handle?.dispose();
      },
    };
    return () => {
      disposed = true;
      handle?.dispose();
    };
  }, []);
  return <>
    <section id="outside-host" className="orch-config-drawer orch-cr143-node" style={{ position: "fixed", inset: "auto", left: 0, top: 0, width: 440, height: 700, display: "block" }}>
      <div className="orch-drawer-body">
        <NodeInspector projectId="p" scope="code" node={node} edge={null} definition={definition}
          onChange={() => {}} onEdgeChange={() => {}} disabled={false} executors={executors} clis={[]} issues={[]} />
      </div>
    </section>
    <section id="outside-controls" style={{ position: "fixed", left: 0, top: 710, width: 440, padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
      <label htmlFor="outside-select">宿主普通下拉</label>
      <select id="outside-select" defaultValue="a"><option value="a">选项 A</option><option value="b">选项 B</option></select>
      <label htmlFor="outside-input">宿主 datalist 输入</label>
      <input id="outside-input" list="outside-datalist" defaultValue="" />
      <datalist id="outside-datalist"><option value="建议一" /><option value="建议二" /></datalist>
    </section>
    <div className="dbkit-root" id="dbkitRoot" style={{ position: "fixed", left: 460, top: 0, width: 960, height: 820 }}>
      <div className="dbkit-app-root" ref={mountRef} />
    </div>
  </>;
}

createRoot(document.getElementById("root")!).render(<Host />);
