import type { FlowDefinition, FlowEdge, FlowNode, InsertableKind } from "./types";
import { isParallelBranch } from "./types";

export interface BranchRoute { edgeId: string; label: string; scope: string }
export type NodeFactory = (kind: InsertableKind) => FlowNode;

const edge = (from: string, to: string): FlowEdge => ({ id: crypto.randomUUID(), from, to });

export function branchRoutes(definition: FlowDefinition, node: FlowNode): BranchRoute[] {
  const routes = node.config.routes as Record<string, { label?: string; scope?: string }> | undefined;
  return definition.edges.filter(item => item.from === node.id).map((item, index) => ({
    edgeId: item.id,
    label: routes?.[item.id]?.label ?? definition.nodes.find(child => child.id === item.to)?.title ?? `分支 ${index + 1}`,
    scope: routes?.[item.id]?.scope ?? "",
  }));
}

export function insertOnEdge(definition: FlowDefinition, edgeId: string, kind: InsertableKind, create: NodeFactory): { definition: FlowDefinition; nodeId: string } {
  const original = definition.edges.find(item => item.id === edgeId);
  if (!original) throw new Error("连线已经变化，请重新选择插入位置。");
  const node = create(kind);
  const nodes = [...definition.nodes, node];
  const edges = definition.edges.map(item => item.id === edgeId ? { ...item, to: node.id } : item);
  if (kind === "branch") {
    const merge = create("join");
    merge.title = "汇聚分支结果";
    const children = [create("exec"), create("exec")];
    const paths = children.map(child => edge(node.id, child.id));
    node.title = "并行分支";
    node.config = { mode: "parallel", strategy: "按业务范围分流", joinId: merge.id, routes: Object.fromEntries(paths.map((path, index) => [path.id, { label: `分支 ${index + 1}`, scope: "" }])) };
    children.forEach((child, index) => {
      child.title = `分支 ${index + 1} · 执行任务`;
      child.config = { ...child.config, branchId: node.id, parallelGroup: node.id };
    });
    nodes.push(...children, merge);
    edges.push(...paths, ...children.map(child => edge(child.id, merge.id)), edge(merge.id, original.to));
  } else {
    edges.push(edge(node.id, original.to));
  }
  return { definition: { ...definition, nodes, edges }, nodeId: node.id };
}

export function saveNodeDraft(definition: FlowDefinition, node: FlowNode, upstreamIds: string[], routes: BranchRoute[] | null, create: NodeFactory): FlowDefinition {
  if (!definition.nodes.some(item => item.id === node.id)) throw new Error("节点已被移除，请重新打开配置。");
  let next = { ...definition, nodes: definition.nodes.map(item => item.id === node.id ? node : item), edges: [...definition.edges] };
  if (isParallelBranch(node) && routes) {
    if (routes.length < 2 || routes.length > 6) throw new Error("并行分支需要 2～6 条分支。");
    if (routes.some(route => !route.label.trim())) throw new Error("请填写每条分支名称。");
    const existing = next.edges.filter(item => item.from === node.id);
    const merge = next.nodes.find(item => item.id === node.config.joinId && item.type === "join");
    if (!merge) throw new Error("分支汇聚节点缺失，请先修复流程连线。");
    const removed = existing.filter(item => !routes.some(route => route.edgeId === item.id));
    const removedNodes = new Set<string>();
    for (const path of removed) {
      const childEdges = next.edges.filter(item => item.from === path.to);
      if (childEdges.some(item => item.to !== merge.id) || next.edges.some(item => item.to === path.to && item.from !== node.id)) {
        throw new Error("该分支包含其它连接，请先调整其节点依赖。");
      }
      removedNodes.add(path.to);
    }
    next.nodes = next.nodes.filter(item => !removedNodes.has(item.id));
    next.edges = next.edges.filter(item => !removedNodes.has(item.from) && !removedNodes.has(item.to));
    const routeConfig: Record<string, { label: string; scope: string }> = {};
    routes.forEach((route, index) => {
      let path = existing.find(item => item.id === route.edgeId);
      if (!path) {
        const child = create("exec");
        child.title = `分支 ${index + 1} · ${route.label.trim()}`;
        child.config = { ...child.config, branchId: node.id, parallelGroup: node.id, prompt: route.scope.trim() ? `仅在以下范围内执行：${route.scope.trim()}。保留证据与未知项。` : "" };
        path = { ...edge(node.id, child.id), id: route.edgeId };
        next.nodes.push(child);
        next.edges.push(path, edge(child.id, merge.id));
      }
      routeConfig[path.id] = { label: route.label.trim(), scope: route.scope };
    });
    next.nodes = next.nodes.map(item => item.id === node.id ? { ...item, config: { ...item.config, routes: routeConfig } } : item);
  }
  if (node.type !== "start") {
    const incoming = next.edges.filter(item => item.to === node.id);
    next.edges = [...next.edges.filter(item => item.to !== node.id), ...upstreamIds.map(id => incoming.find(item => item.from === id) ?? edge(id, node.id))];
  }
  return next;
}

export function removeFromFlow(definition: FlowDefinition, nodeId: string): FlowDefinition {
  const node = definition.nodes.find(item => item.id === nodeId);
  if (!node || node.type === "start" || node.type === "end") throw new Error("开始与结束节点需要保留。");
  if (node.type === "join") throw new Error("请通过分支节点一起调整汇聚结构。");
  const incoming = definition.edges.filter(item => item.to === nodeId);
  const outgoing = definition.edges.filter(item => item.from === nodeId);
  const removed = new Set([nodeId]);
  let successors = outgoing;
  if (isParallelBranch(node)) {
    const merge = definition.nodes.find(item => item.id === node.config.joinId);
    if (!merge) throw new Error("分支汇聚节点缺失，请先修复连线。");
    removed.add(merge.id);
    const pending = outgoing.map(item => item.to);
    while (pending.length) {
      const child = pending.pop()!;
      if (removed.has(child)) continue;
      removed.add(child);
      pending.push(...definition.edges.filter(item => item.from === child && item.to !== merge.id).map(item => item.to));
    }
    if (definition.edges.some(item => removed.has(item.to) && item.to !== nodeId && !removed.has(item.from))) throw new Error("分支仍被其它节点引用，请先调整依赖。");
    successors = definition.edges.filter(item => item.from === merge.id);
  } else if (incoming.some(item => isParallelBranch(definition.nodes.find(parent => parent.id === item.from)))) {
    throw new Error("请在分支配置中删除整条分支，保持至少两路。");
  }
  const edges = definition.edges.filter(item => !removed.has(item.from) && !removed.has(item.to));
  for (const parent of incoming) {
    for (const child of successors) {
      if (parent.from !== child.to && !edges.some(item => item.from === parent.from && item.to === child.to)) {
        edges.push({ ...edge(parent.from, child.to), condition: parent.condition ?? child.condition });
      }
    }
  }
  return { ...definition, nodes: definition.nodes.filter(item => !removed.has(item.id)), edges };
}
