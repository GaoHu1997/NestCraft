import { useEffect, useRef, useState } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import { Icon } from "@/components/icons";
import { NodeInspector } from "./NodeInspector";
import { nodeIcons } from "./FlowCanvas";
import { branchRoutes, saveNodeDraft, type BranchRoute, type NodeFactory } from "./flow-edit";
import { defaultConfig } from "./templates";
import { flowValidate } from "./api";
import { executionEfforts } from "./effort";
import { insertableKinds, isParallelBranch, nodeLabels, reverseDefaultConfig, reversePortLabels, usesExecutionCli, type FlowDefinition, type FlowEdge, type FlowNode, type InsertableKind } from "./types";

interface Props {
  projectId: string; scope: "code" | "work"; definition: FlowDefinition; node: FlowNode | null; edge: FlowEdge | null;
  disabled: boolean; models: ModelCandidate[]; clis: SdkState[]; reviewClis: string[]; createNode: NodeFactory;
  onSave: (definition: FlowDefinition, original: FlowDefinition) => void; onClose: () => void; onDelete: (id: string) => void;
  normalizeOnOpen?: boolean;
}

export function NodeConfigDrawer(props: Props) {
  const original = useRef(structuredClone(props.definition));
  const [node, setNode] = useState(() => props.node ? structuredClone(props.node) : null);
  const [edge, setEdge] = useState(() => props.edge ? structuredClone(props.edge) : null);
  const [upstream, setUpstream] = useState(() => props.definition.edges.filter(item => item.to === props.node?.id).map(item => item.from));
  const [routes, setRoutes] = useState<BranchRoute[]>(() => props.node ? branchRoutes(props.definition, props.node) : []);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const typeConfigs = useRef<Record<string, Record<string, unknown>>>({});
  const fixedReverse = !!reverseDefaultConfig(original.current);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    element?.querySelector<HTMLInputElement>("#orch-node-title")?.focus({ preventScroll: true });
    return () => { element?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const updateKind = (kind: InsertableKind) => {
    if (!node || fixedReverse || props.disabled || ["start", "end", "branch", "join"].includes(node.type) || ["branch", "join"].includes(kind)) return;
    typeConfigs.current[node.type] = node.config;
    const config: Record<string, unknown> = { ...defaultConfig(kind, props.models, props.clis, props.reviewClis), ...typeConfigs.current[kind], description: node.config.description ?? "" };
    if (kind === "exec" && props.definition.direction === "reverse") config.permission = config.cli === "grok" ? "default" : "plan";
    setNode({ ...node, type: kind, config });
    setError("");
  };
  const save = async () => {
    if (props.disabled || saving) return;
    setSaving(true); setError("");
    try {
      let next = original.current;
      if (node) {
        if (!node.title.trim()) throw new Error("请输入节点名称。");
        let configured = node;
        if (!fixedReverse && usesExecutionCli(node) && !node.config.cli) throw new Error("请选择可用 CLI 和模型。");
        if (node.type === "join" && node.config.mode === "model") configured = { ...node, config: { ...defaultConfig("exec", props.models, props.clis, props.reviewClis), ...node.config } };
        if (usesExecutionCli(configured) && configured.config.effort) {
          const cli = String(configured.config.cli);
          const model = props.models.find(item => item.providerId === configured.config.providerId && item.modelId === configured.config.model && item.protocol === (cli === "claude" ? "anthropic" : "openai"));
          if (!executionEfforts(cli, model).includes(String(configured.config.effort))) throw new Error("当前 CLI 或模型不支持所选思考等级，请重新选择。");
        }
        next = fixedReverse ? { ...next, nodes: next.nodes.map(item => item.id === configured.id ? configured : item) }
          : saveNodeDraft(next, configured, upstream, isParallelBranch(node) ? routes : null, props.createNode);
      } else if (edge) next = { ...next, edges: next.edges.map(item => item.id === edge.id ? edge : item) };
      const issues = await flowValidate(next);
      const ownIssues = issues.filter(issue => issue.focus === (node?.id ?? edge?.id) && (!fixedReverse || issue.code === "REVERSE_TEMPLATE_CONTRACT"));
      if (ownIssues.length) throw new Error(ownIssues.map(issue => issue.message).join("；"));
      props.onSave(next, original.current);
      props.onClose();
    } catch (error) { setError(String(error instanceof Error ? error.message : error)); }
    finally { setSaving(false); }
  };
  const localDefinition = { ...original.current, edges: [...original.current.edges.filter(item => item.to !== node?.id), ...upstream.map(id => original.current.edges.find(item => item.to === node?.id && item.from === id) ?? { id: `draft:${id}`, from: id, to: node!.id })] };
  return <dialog ref={dialog} className={`orch-config-drawer type-${node?.type ?? "edge"}`} aria-label="节点配置" onCancel={event => { event.preventDefault(); props.onClose(); }} onClick={event => { if (event.target === event.currentTarget) { const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left) props.onClose(); } }}>
    <header className="orch-drawer-head"><span className="orch-drawer-kind"><Icon name={nodeIcons[node?.type ?? ""] ?? "link"} size={20} /></span><div><small>{node ? nodeLabels[node.type] : "连线"} · 节点配置</small><h2>{node?.title ?? "连接条件"}</h2><p>修改只影响草稿{props.disabled ? " · 当前只读" : ""}</p></div><button className="orch-drawer-close" aria-label="关闭节点配置" onClick={props.onClose}><Icon name="x" size={17} /></button></header>
    <div className="orch-drawer-body">
      {!fixedReverse && node && !["start", "end"].includes(node.type) && <section className="orch-drawer-types"><h3>节点类型 <small>共用配置方式</small></h3><div>{insertableKinds.map(kind => <button type="button" key={kind} className={`type-${kind}${node.type === kind ? " on" : ""}`} disabled={props.disabled || (["branch", "join"].includes(kind) || ["branch", "join"].includes(node.type)) && kind !== node.type} onClick={() => updateKind(kind)}><Icon name={nodeIcons[kind]} size={15} />{nodeLabels[kind]}</button>)}</div><p className="orch-hint">分支与汇聚由画布连线插入并维护结构。</p></section>}
      {fixedReverse && node ? <>
        <div className="orch-field"><label htmlFor="orch-node-title">节点名称</label><input id="orch-node-title" value={node.title} maxLength={100} disabled={props.disabled} onChange={event => setNode({ ...node, title: event.target.value })} /></div>
        <div className="orch-field"><label htmlFor="orch-reverse-description">任务说明</label><textarea id="orch-reverse-description" rows={4} value={String(node.config.description ?? "")} disabled={props.disabled} onChange={event => setNode({ ...node, config: { ...node.config, description: event.target.value } })} /></div>
        {(node.config.reverseOutput || reversePortLabels[node.id]) && <><h3>必需产物</h3><p><code>{String(node.config.reverseOutput ?? reversePortLabels[node.id])}</code></p></>}
        {node.config.prompt && <details><summary>查看模板提示词与完成条件</summary><pre className="orch-log">{String(node.config.prompt)}</pre></details>}
        {typeof node.config.reverseRequiredFacet === "string" && <p className="orch-hint">平台按冻结源码中的项目表面判断是否适用；具备充分依据才跳过此节点。</p>}
        <p className="orch-note">节点职责、必需产物与上游依赖由模板管理。取证或校验失败时，可在运行详情定位生产节点。</p>
      </> : <NodeInspector key={node?.type ?? "edge"} projectId={props.projectId} scope={props.scope} node={node} edge={edge} definition={localDefinition} onChange={setNode} onEdgeChange={setEdge} onDependenciesChange={(_id, ids) => setUpstream(ids)} disabled={props.disabled || fixedReverse} models={props.models} clis={props.clis} reviewClis={props.reviewClis} issues={[]} normalizeOnOpen={props.normalizeOnOpen} />}
      {node && isParallelBranch(node) && <section className="orch-branch-editor"><h3>分支条件</h3><div className="orch-field"><label htmlFor="orch-branch-strategy">分流策略</label><input id="orch-branch-strategy" value={String(node.config.strategy ?? "")} disabled={props.disabled} onChange={event => setNode({ ...node, config: { ...node.config, strategy: event.target.value } })} /></div>{routes.map((route, index) => <div className="orch-branch-row" key={route.edgeId}><span>{String.fromCharCode(65 + index)}</span><input aria-label={`分支 ${index + 1} 名称`} value={route.label} disabled={props.disabled} onChange={event => setRoutes(items => items.map(item => item.edgeId === route.edgeId ? { ...item, label: event.target.value } : item))} /><button aria-label={`删除分支 ${index + 1}`} disabled={props.disabled || routes.length <= 2} onClick={() => setRoutes(items => items.filter(item => item.edgeId !== route.edgeId))}>×</button><textarea aria-label={`分支 ${index + 1} 输入范围`} value={route.scope} disabled={props.disabled} placeholder="本分支分析的业务或路径范围" onChange={event => setRoutes(items => items.map(item => item.edgeId === route.edgeId ? { ...item, scope: event.target.value } : item))} /></div>)}<button className="orch-btn" disabled={props.disabled || routes.length >= 6} onClick={() => setRoutes(items => [...items, { edgeId: crypto.randomUUID(), label: `分支 ${items.length + 1}`, scope: "" }])}>＋ 添加分支</button><p className="orch-hint">全部分支同时激活；文字定义各分片的输入范围。保存后补齐执行节点与汇聚输入。</p></section>}
      {node && !["start", "exec"].includes(node.type) && <section className="orch-drawer-upstream"><h3>上游输入</h3><div>{upstream.map(id => <span key={id}>{original.current.nodes.find(item => item.id === id)?.title ?? id}</span>)}</div></section>}
      <div className="orch-note">保存只更新编排草稿，修改后需重新确认计划。</div>
    </div>
    {error && <p className="orch-drawer-error" role="alert">{error}</p>}
    <footer className="orch-drawer-foot">{!fixedReverse && node && !["start", "end", "join"].includes(node.type) && <button className="orch-btn ghost danger" disabled={props.disabled || saving} onClick={() => props.onDelete(node.id)}>删除节点</button>}<span className="orch-spacer" /><button className="orch-btn" onClick={props.onClose}>取消</button><button className="orch-btn primary" disabled={props.disabled || saving || fixedReverse && !node} onClick={() => void save()}>{saving ? "校验中…" : "保存节点"}</button></footer>
  </dialog>;
}
