import { useEffect, useRef, useState } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import { NodeInspector } from "./NodeInspector";
import { branchRoutes, saveNodeDraft, setDecisionPaths, setDependencies, type BranchRoute, type NodeFactory } from "./flow-edit";
import { isParallelBranch, nodeLabels, type FlowDefinition, type FlowEdge, type FlowNode, type OrchestrationExecutor } from "./types";
import "./cr143-node.css";

interface Props {
  projectId: string;
  scope: "code" | "work";
  definition: FlowDefinition;
  node: FlowNode | null;
  edge: FlowEdge | null;
  disabled: boolean;
  models?: ModelCandidate[];
  clis?: SdkState[];
  executors?: OrchestrationExecutor[];
  capabilitiesLoading?: boolean;
  reviewClis?: string[];
  createNode: NodeFactory;
  onChange: (definition: FlowDefinition) => void;
  onClose: () => void;
  onDelete: (id: string) => void;
  normalizeOnOpen?: boolean;
  templateMode?: boolean;
  onSelectNode?: (nodeId: string) => void;
}

export function NodeConfigDrawer(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const node = props.definition.nodes.find(item => item.id === props.node?.id) ?? null;
  const edge = props.definition.edges.find(item => item.id === props.edge?.id) ?? null;
  const routes = node ? branchRoutes(props.definition, node) : [];
  const kindLabel = node ? nodeLabels[node.type] : "连线";

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    element?.querySelector<HTMLButtonElement>(".orch-drawer-close")?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const updateDefinition = (build: () => FlowDefinition) => {
    if (props.disabled) return;
    try {
      props.onChange(build());
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const updateNode = (next: FlowNode) => updateDefinition(() => ({
    ...props.definition,
    nodes: props.definition.nodes.map(item => item.id === next.id ? next : item),
  }));
  const updateRoutes = (next: BranchRoute[]) => {
    if (!node) return;
    updateDefinition(() => saveNodeDraft(
      props.definition,
      node,
      props.definition.edges.filter(item => item.to === node.id && item.kind !== "return").map(item => item.from),
      next,
      props.createNode,
    ));
  };
  const updateRoute = (edgeId: string, change: Partial<BranchRoute>) => {
    if (!node) return;
    const next = routes.map(route => route.edgeId === edgeId ? { ...route, ...change } : route);
    updateNode({ ...node, config: {
      ...node.config,
      routes: Object.fromEntries(next.map(route => [route.edgeId, { label: route.label, scope: route.scope }])),
    } });
  };

  return <dialog ref={dialog} className={`orch-config-drawer orch-cr143-node type-${node?.type ?? "edge"}`} aria-label="节点配置"
    onCancel={event => { event.preventDefault(); props.onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) props.onClose();
    }}>
    <header className="orch-drawer-head">
      <div><small>{kindLabel.endsWith("节点") || !node ? kindLabel : `${kindLabel}节点`}</small><h2>{node?.title || "连接条件"}</h2></div>
      <button type="button" className="orch-drawer-close" aria-label="关闭节点配置" onClick={props.onClose}>×</button>
    </header>
    <div className="orch-drawer-body">
      <NodeInspector key={node?.id ?? edge?.id ?? "empty"} projectId={props.projectId} scope={props.scope} node={node} edge={edge}
        definition={props.definition} onChange={updateNode}
        onEdgeChange={next => updateDefinition(() => ({ ...props.definition, edges: props.definition.edges.map(item => item.id === next.id ? next : item) }))}
        onDependenciesChange={(nodeId, ids) => updateDefinition(() => setDependencies(props.definition, nodeId, ids))}
        onDecisionPathsChange={(nodeId, passTo, returnTo) => updateDefinition(() => setDecisionPaths(props.definition, nodeId, passTo, returnTo))}
        disabled={props.disabled} models={props.models} clis={props.clis} executors={props.executors} capabilitiesLoading={props.capabilitiesLoading} reviewClis={props.reviewClis} issues={[]}
        normalizeOnOpen={props.normalizeOnOpen} templateMode={props.templateMode} onSelectNode={props.onSelectNode} />
      {node && isParallelBranch(node) && <section className="orch-branch-editor">
        <h3>并行分支</h3>
        <div className="orch-field"><label htmlFor="orch-branch-strategy">分流范围</label><input id="orch-branch-strategy" value={String(node.config.strategy ?? "")} disabled={props.disabled} onChange={event => updateNode({ ...node, config: { ...node.config, strategy: event.target.value } })} /></div>
        {routes.map((route, index) => <div className="orch-branch-row" key={route.edgeId}>
          <span>{index + 1}</span>
          <input aria-label={`分支 ${index + 1} 名称`} value={route.label} disabled={props.disabled} onChange={event => updateRoute(route.edgeId, { label: event.target.value })} />
          <button type="button" aria-label={`删除分支 ${index + 1}`} disabled={props.disabled || routes.length <= 2} onClick={() => updateRoutes(routes.filter(item => item.edgeId !== route.edgeId))}>×</button>
          <textarea aria-label={`分支 ${index + 1} 输入范围`} value={route.scope} disabled={props.disabled} onChange={event => updateRoute(route.edgeId, { scope: event.target.value })} />
        </div>)}
        <button type="button" className="orch-btn" disabled={props.disabled} onClick={() => updateRoutes([...routes, { edgeId: crypto.randomUUID(), label: `分支 ${routes.length + 1}`, scope: "" }])}>＋ 添加分支</button>
        <p className="orch-hint">各分支同时执行，汇聚节点等待全部分支完成。</p>
      </section>}
      <p className="orch-node-error" role={error ? "alert" : undefined}>{error}</p>
      {props.disabled && <p className="orch-note">当前只读，已有配置保持不变。</p>}
    </div>
    <footer className="orch-drawer-foot">
      {node && !["start", "end"].includes(node.type)
        ? <button type="button" className="orch-btn ghost orch-drawer-delete" disabled={props.disabled} onClick={() => props.onDelete(node.id)}>删除节点</button>
        : <small>{node ? "流程结构节点" : "修改自动保存"}</small>}
      <span className="orch-spacer" />
      <button type="button" className="orch-btn primary" onClick={props.onClose}>完成</button>
    </footer>
  </dialog>;
}
