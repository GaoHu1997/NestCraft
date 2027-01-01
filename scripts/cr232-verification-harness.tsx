import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { installScrollbarReveal } from "@/components/scrollbar";
import { FlowDesigner } from "@/modules/orchestration/designer/FlowDesigner";
import { encodeCondition } from "@/modules/orchestration/designer/model";
import type {
  FlowDefinition,
  FlowEdge,
  FlowNode,
  InsertableKind,
  OrchestrationExecutor,
  ValidationIssue,
} from "@/modules/orchestration/types";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "./cr232-verification-harness.css";

type FixturePort = {
  id: string;
  name: string;
  alias: string;
  kind: "json" | "document" | "text" | "memory";
  purpose: "intermediate" | "final" | "handoff";
  required: boolean;
  fields?: Array<{ id: string; name: string; type: string; required: boolean }>;
  format?: "Markdown" | "DOCX" | "PDF" | "HTML";
  location?: "run" | "project";
  path?: string;
  layers?: string[];
};

type FixtureInput = {
  id: string;
  alias: string;
  kind: "json" | "document" | "text" | "memory";
  required: boolean;
  aggregation: "single" | "collect" | "first";
  sources: Array<{ nodeId: string; portId: string; fieldId?: string }>;
  expectedTypes: string[];
  layers?: string[];
};

type FixtureNode = {
  id: string;
  kind: "start" | "task" | "review" | "output" | "gateway" | "parallel" | "join" | "human" | "system" | "end";
  title: string;
  x: number;
  y: number;
  prompt?: string;
  inputs: FixtureInput[];
  ports: FixturePort[];
  files?: Array<{ path: string; name: string; size: number; usage?: string }>;
  cli?: string;
  effort?: string;
  coordinationRole?: "planner";
  collaboration?: {
    version: 1;
    featureId: string;
    maxCalls: number;
    autoRecovery: boolean;
    dynamic: boolean;
  };
};

type FixtureEdge = {
  id: string;
  from: string;
  to: string;
  source?: { nodeId: string; portId: string; fieldId?: string };
  expectedType?: "boolean" | "number" | "string";
  op?: "eq" | "ne" | "gte" | "contains";
  value?: string;
  fallback?: boolean;
};

type Fixture = { nodes: FixtureNode[]; edges: FixtureEdge[] };

declare global {
  interface Window {
    __CR232_FIXTURES__: { ordinary: Fixture; collaboration: Fixture };
  }
}

const typeFor = (kind: FixtureNode["kind"]): FlowNode["type"] => {
  if (kind === "task" || kind === "output") return "exec";
  if (kind === "gateway" || kind === "parallel") return "branch";
  return kind;
};

function toDefinition(fixture: Fixture): FlowDefinition {
  const nodes: FlowNode[] = fixture.nodes.map(node => {
    const io = {
      version: 1,
      inputs: (node.inputs ?? []).map(input => ({
        id: input.id,
        alias: input.alias,
        kind: input.kind,
        required: input.required,
        aggregation: input.aggregation,
        sources: input.sources,
        expectedTypes: input.expectedTypes,
        ...(input.layers ? { layers: input.layers } : {}),
      })),
      outputs: (node.ports ?? []).map(port => ({
        ...port,
        fields: port.fields?.map(field => ({
          ...field,
          type: field.type as "string" | "boolean" | "number" | "object" | "array",
        })),
      })),
    };
    const files = (node.files ?? []).map(file => ({
      path: file.path,
      name: file.name,
      size: file.size,
      usage: file.usage === "reference" ? "reference" : "input",
    }));
    return {
      id: node.id,
      type: typeFor(node.kind),
      title: node.title,
      x: node.x,
      y: node.y,
      config: {
        ...(node.prompt ? { prompt: node.prompt } : {}),
        ...(node.kind === "output" ? { designerKind: "output" } : {}),
        ...(node.kind === "gateway" ? { mode: "sequential", conditionMode: "edges" } : {}),
        ...(node.kind === "parallel" ? { mode: "parallel" } : {}),
        ...(node.cli ? { cli: node.cli } : {}),
        ...(node.effort ? { effort: node.effort } : {}),
        ...(node.coordinationRole ? { coordinationRole: node.coordinationRole } : {}),
        ...(node.collaboration ? { collaboration: node.collaboration } : {}),
        ...(files.length ? { inputFiles: files } : {}),
        io,
      },
    };
  });
  const edges: FlowEdge[] = fixture.edges.map(edge => ({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    kind: "normal",
    condition: edge.fallback
      ? encodeCondition({ version: 1, fallback: true })
      : edge.source && edge.expectedType && edge.op && edge.value !== undefined
        ? encodeCondition({
            version: 1,
            fallback: false,
            source: edge.source,
            expectedType: edge.expectedType,
            op: edge.op,
            value: edge.value,
          })
        : null,
  }));
  return { schemaVersion: 1, direction: "forward", origin: "manual", nodes, edges };
}

const executors: OrchestrationExecutor[] = [{
  id: "codex",
  displayName: "Codex",
  available: true,
  reason: null,
  defaultPermission: "plan",
  models: [{
    providerId: "fixture",
    providerName: "隔离供应商",
    protocol: "openai",
    modelRowId: "fixture-row",
    modelId: "fixture-model",
    displayName: "合成模型",
    vision: false,
    defaultEffort: "项目默认",
    efforts: {},
    contextWindow: 128000,
    maxTokens: 4096,
  }],
  permissions: [{ id: "plan", name: "只读规划", description: "隔离验证" }],
}];

function newNode(kind: InsertableKind): FlowNode {
  const id = crypto.randomUUID();
  const base = { id, x: 0, y: 0, config: {} as Record<string, unknown> };
  if (kind === "exec") return { ...base, type: "exec", title: "AI 执行节点", config: { cli: "Codex", effort: "项目默认", prompt: "处理 {{input_1}}" } };
  if (kind === "review") return { ...base, type: "review", title: "评审节点", config: { prompt: "独立复核上游资料" } };
  if (kind === "branch") return { ...base, type: "branch", title: "条件网关", config: { mode: "sequential", conditionMode: "edges" } };
  if (kind === "join") return { ...base, type: "join", title: "汇聚网关", config: {} };
  if (kind === "human") return { ...base, type: "human", title: "人工门", config: {} };
  if (kind === "system") return { ...base, type: "system", title: "系统步骤", config: {} };
  if (kind === "start") return { ...base, type: "start", title: "开始", config: {} };
  return { ...base, type: "end", title: "结束", config: {} };
}

type SaveStatus = "saved" | "dirty" | "saving" | "error";

function Harness() {
  const query = new URLSearchParams(location.search);
  const scene = query.get("scene") ?? "edit";
  const collaboration = query.get("fixture") === "collaboration";
  const source = useMemo(
    () => {
      const definition = toDefinition(
        collaboration
          ? window.__CR232_FIXTURES__.collaboration
          : window.__CR232_FIXTURES__.ordinary,
      );
      if (scene !== "malformed") return definition;
      const broken = structuredClone(definition);
      const target = broken.nodes.find(node => node.id === "analyze");
      if (target) {
        target.config = {
          ...target.config,
          io: {
            version: 1,
            inputs: [
              null,
              {
                id: "broken-input",
                alias: { invalid: true },
                kind: { invalid: true },
                required: "yes",
                aggregation: "unknown",
                sources: "not-an-array",
                expectedTypes: { invalid: true },
                layers: "not-an-array",
              },
            ],
            outputs: [
              null,
              {
                id: "broken-port",
                name: { invalid: true },
                alias: ["invalid"],
                kind: "json",
                purpose: { invalid: true },
                required: "yes",
                fields: [
                  null,
                  { id: "broken-field", name: { invalid: true }, type: { invalid: true }, required: "yes" },
                ],
                layers: "not-an-array",
              },
            ],
          },
        };
      }
      const brokenEdge = broken.edges.find(edge => edge.from === "gate");
      if (brokenEdge) brokenEdge.condition = "null";
      return broken;
    },
    [collaboration, scene],
  );
  const [savedDefinition, setSavedDefinition] = useState(source);
  const [definition, setDefinition] = useState(source);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [activeVersion, setActiveVersion] = useState(3);
  const [saveCalls, setSaveCalls] = useState(0);
  const [selected, setSelected] = useState<string | null>("analyze");
  const [issueCount, setIssueCount] = useState(0);
  const [undoStack, setUndoStack] = useState<FlowDefinition[]>([]);
  const [redoStack, setRedoStack] = useState<FlowDefinition[]>([]);
  const [promptRevision, setPromptRevision] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readonly = scene === "readonly";
  const busy = status === "saving" || readonly;
  const dirty = status === "dirty" || status === "error" || JSON.stringify(definition) !== JSON.stringify(savedDefinition);

  useEffect(() => {
    installScrollbarReveal();
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  const change = (next: FlowDefinition) => {
    if (busy) return;
    setUndoStack(stack => [...stack.slice(-79), definition]);
    setRedoStack([]);
    setDefinition(next);
    setStatus("dirty");
  };
  const undo = () => {
    const previous = undoStack.at(-1);
    if (!previous || busy) return;
    setRedoStack(stack => [...stack, definition]);
    setUndoStack(stack => stack.slice(0, -1));
    setDefinition(previous);
    setStatus("dirty");
  };
  const redo = () => {
    const next = redoStack.at(-1);
    if (!next || busy) return;
    setUndoStack(stack => [...stack, definition]);
    setRedoStack(stack => stack.slice(0, -1));
    setDefinition(next);
    setStatus("dirty");
  };
  const discard = () => {
    if (busy || !dirty) return;
    setDefinition(savedDefinition);
    setUndoStack([]);
    setRedoStack([]);
    setStatus("saved");
  };
  const save = () => {
    if (busy || !dirty) return;
    setSaveCalls(calls => calls + 1);
    setStatus("saving");
    saveTimer.current = setTimeout(() => {
      if (scene === "error") {
        setStatus("error");
        return;
      }
      setSavedDefinition(definition);
      setActiveVersion(version => version + 1);
      setStatus("saved");
      setUndoStack([]);
      setRedoStack([]);
    }, scene === "slow" ? 4200 : 900);
  };

  return <div
    className="cr232-app"
    data-status={status}
    data-dirty={dirty ? "true" : "false"}
    data-active-version={activeVersion}
    data-save-calls={saveCalls}
  >
    <header className="cr232-appbar">
      <div className="cr232-brand"><span className="cr232-logo">↗</span><b>栖造</b><small>NestCraft</small></div>
      <span className="cr232-crumb">预约服务 <i>›</i> 项目编排</span>
      <strong className="cr232-title">需求分析与交付</strong>
      <span className="cr232-version">已生效 v{activeVersion}</span>
      <span className="cr232-grow" />
      <div className="cr232-actions">
        <span className={`cr232-save-state ${status}`} role="status" aria-live="polite">
          {status === "saved" ? "所有修改已保存并生效" : status === "dirty" ? "有未保存修改" : status === "saving" ? "正在校验并保存…" : "保存失败，草稿已保留"}
        </span>
        <button type="button" disabled={busy || !dirty} onClick={discard}>放弃修改</button>
        <button type="button" className="primary" disabled={busy || !dirty} onClick={save}>{status === "saving" ? "保存中…" : "保存并生效"}</button>
      </div>
    </header>
    <main className="cr232-stage">
      <FlowDesigner
        definition={definition}
        onChange={change}
        disabled={busy}
        executors={executors}
        projectId="fixture-project"
        scope="work"
        createNode={newNode}
        onMoreSettings={() => undefined}
        onImportFile={async () => ({ path: ".nestcraft/orchestration-inputs/fixture-policy.md", name: "预约规则.md", size: 428 })}
        onUndo={undo}
        onRedo={redo}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        selected={selected}
        onSelect={id => setSelected(id)}
        onIssues={(issues: ValidationIssue[]) => setIssueCount(issues.length)}
      />
    </main>
    <output className="cr232-harness-meta" aria-hidden="true">
      真实 FlowDesigner · 合成流程与宿主回调 · {issueCount} 项设计检查 · promptRevision {promptRevision}
    </output>
  </div>;
}

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.style.colorScheme = theme;
createRoot(document.getElementById("root")!).render(<Harness />);
