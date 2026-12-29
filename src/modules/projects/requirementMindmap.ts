import type { RequirementNode } from "@/api";
import type { ReadingSource } from "./requirementSources";
import type { DesignModel } from "./requirementModels";

/** UI-CR066：标准层级思维导图的布局与关系计算。
 *  层级固定为 Vision → Epic → Feature → Story/Bug；父在左、子在右，父节点垂直居中于其子树。
 *  本模块只做只读投影与几何计算，不写需求、不改父子关系。 */

export type MindmapKind = "project" | "vision" | "epic" | "feature" | "story" | "bug" | "model";

export interface MindmapNode {
  key: string;
  id: string;
  kind: MindmapKind;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  /** 父项编号缺失或不在集合内时为 true，表示关系待修复而非静默丢弃。 */
  broken: boolean;
  /** CR-187：模型附属关联投影的模型编号与所属 Feature；关系 id 与模型源身份分开。 */
  modelId?: string;
  relationFeatureId?: string;
  missingModel?: boolean;
  /** CR-189：模型节点像灯笼一样竖向悬挂在 Feature 下方。 */
  lantern?: boolean;
}

export interface MindmapEdge { from: string; to: string; d: string; /** 模型关联是虚线，不是父子实线。 */ dashed?: boolean; /** CR-189：Feature 底边到灯笼顶边的竖向悬挂线。 */ lantern?: boolean }

export interface MindmapLayout {
  nodes: MindmapNode[];
  edges: MindmapEdge[];
  width: number;
  height: number;
}

export const MINDMAP_H_GAP = 58;
export const MINDMAP_V_GAP = 16;
export const MINDMAP_NODE_HEIGHT = 46;
/* CR-189：Feature 下方灯笼式模型附属节点的紧凑尺寸与间距。 */
export const MINDMAP_LANTERN_HEIGHT = 34;
export const MINDMAP_LANTERN_GAP = 12;
export const MINDMAP_LANTERN_START_GAP = 22;
export const MINDMAP_LANTERN_MAX_WIDTH = 220;

const KIND_ORDER: Record<string, number> = { project: 0, vision: 0, epic: 1, feature: 2, story: 3, bug: 4, model: 5 };

/** 每个节点类型允许新增的直接下级；Story/Bug 没有下级。 */
export const MINDMAP_CHILD_KIND: Partial<Record<MindmapKind, MindmapKind>> = {
  vision: "epic", epic: "feature", feature: "story",
};

export function mindmapKindLabel(kind: string): string {
  return { project: "项目", vision: "Vision", epic: "Epic", feature: "Feature", story: "Story", bug: "Bug", model: "模型" }[kind] ?? kind;
}

/** 中文按全角、英文按半角估算像素宽；节点右侧还要放两个 22px 图标，一并计入。 */
export function mindmapNodeWidth(title: string): number {
  let width = 0;
  for (const ch of title || "") width += /[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(ch) ? 13 : 7;
  return Math.round(Math.min(320, Math.max(200, width + 66 + 50)));
}

/** 关系索引：一次 O(N) 预编译，供布局、目录树与折叠点复用。
 *  CR-163：原实现每次求子项都 `nodes.filter(...)` 扫全表，根节点还额外做全图 DFS，
 *  布局、目录、折叠点各算一遍，缩放与点选时又在 render 中重算，整图达 4×O(N²)。 */
export interface MindmapChildIndex {
  nodes: MindmapSourceNode[];
  byId: Map<string, MindmapSourceNode>;
  /** 显式父项 → 直接子项（按 id 排序，保持既有展示顺序）。 */
  direct: Map<string, MindmapSourceNode[]>;
  /** 无显式父项或父项不在集合内的条目；它们仍挂在 Vision/Project 下，但不伪造父项。 */
  orphans: MindmapSourceNode[];
  /** CR-189：Feature 显式关联的模型附属节点（悬挂灯笼），不进入正常需求子项／Story 列。 */
  lanterns: Map<string, MindmapSourceNode[]>;
  models: MindmapSourceNode[];
}

export function buildMindmapChildIndex(nodes: MindmapSourceNode[]): MindmapChildIndex {
  const byId = new Map<string, MindmapSourceNode>();
  for (const node of nodes) if (!byId.has(node.id)) byId.set(node.id, node);
  const direct = new Map<string, MindmapSourceNode[]>();
  const lanterns = new Map<string, MindmapSourceNode[]>();
  const orphans: MindmapSourceNode[] = [];
  const models: MindmapSourceNode[] = [];
  for (const node of nodes) {
    if (node.kind === "model") {
      models.push(node);
      if (node.relationFeatureId) {
        const bucket = lanterns.get(node.relationFeatureId);
        if (bucket) bucket.push(node);
        else lanterns.set(node.relationFeatureId, [node]);
        continue;
      }
    }
    const parent = node.parentId ? byId.get(node.parentId) : null;
    if (!parent) {
      if (node.kind !== "vision") orphans.push(node);
      continue;
    }
    const bucket = direct.get(parent.id);
    if (bucket) bucket.push(node);
    else direct.set(parent.id, [node]);
  }
  return { nodes, byId, direct, orphans, lanterns, models };
}

function sortChildren(list: MindmapSourceNode[]): MindmapSourceNode[] {
  return list.sort((a, b) =>
    (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.id.localeCompare(b.id));
}

/** 收集一个节点的全部直接子项；折叠状态只影响渲染，不影响关系计算。
 *  传入预建 `index` 时为 O(k)；省略时临时建一次索引（O(N)），不再退化为 O(N²)。 */
export function mindmapChildren(
  nodes: MindmapSourceNode[],
  node: { id: string; kind: string },
  index?: MindmapChildIndex,
): MindmapSourceNode[] {
  const source = index ?? buildMindmapChildIndex(nodes);
  const out = (source.direct.get(node.id) ?? []).filter(candidate => candidate.id !== node.id);
  if (node.kind === "vision" || node.kind === "project") {
    // 没有显式父项的条目仍挂在 Vision 下，避免丢失需求；但不会伪造父项文本。
    const seen = new Set(out.map(item => item.id));
    const adopt = (candidate: MindmapSourceNode) => {
      if (candidate.id === node.id || candidate.kind === "vision" || seen.has(candidate.id)) return;
      seen.add(candidate.id);
      out.push(candidate);
    };
    if (node.kind === "project") {
      // 项目视图：Epic／断链条目都提升为一级；模型不再作为项目级树分支。
      for (const candidate of source.nodes) {
        if (candidate.kind === "epic") adopt(candidate);
      }
      for (const candidate of source.orphans) adopt(candidate);
    } else {
      for (const candidate of source.orphans) {
        if (!candidate.parentId) adopt(candidate);
      }
    }
    // CR-187/188：模型只以 Feature 附属关联投影出现，不再整体挂到 Vision／项目根下。
    // Reachability ignores folding so collapsed descendants never become fallback roots.
    const reached = new Set([node.id]);
    const visit = (item: MindmapSourceNode) => {
      if (reached.has(item.id)) return;
      reached.add(item.id);
      for (const child of source.direct.get(item.id) ?? []) visit(child);
    };
    out.forEach(visit);
    for (const candidate of source.nodes) {
      if (reached.has(candidate.id)) continue;
      // CR-189：悬挂灯笼由所属 Feature 渲染，不得当作断链需求兜底挂到根。
      if (candidate.kind === "model" && candidate.relationFeatureId) continue;
      let representative = candidate;
      const ancestors = new Set<string>();
      while (!ancestors.has(representative.id)) {
        ancestors.add(representative.id);
        const parent = representative.parentId ? source.byId.get(representative.parentId) : null;
        if (!parent || reached.has(parent.id)) break;
        representative = parent;
      }
      out.push({ ...representative, broken: true });
      visit(representative);
    }
  }
  return sortChildren(out);
}

/** 折叠点显示依据：忽略折叠状态，只要有下级就显示。
 *  根节点复用 `mindmapChildren` 的完整归并；其余节点查预建邻接表，避免逐个扫全表。 */
export function mindmapFoldableIds(index: MindmapChildIndex, rootId: string, rootKind: string): Set<string> {
  const foldable = new Set<string>();
  for (const [parentId, children] of index.direct) if (children.length) foldable.add(parentId);
  /* CR-189：仅悬挂模型、没有 Story 子项的 Feature 也可折叠（折叠同时隐藏其灯笼）。 */
  for (const [featureId, lanterns] of index.lanterns) if (lanterns.length) foldable.add(featureId);
  if (mindmapChildren(index.nodes, { id: rootId, kind: rootKind }, index).length) foldable.add(rootId);
  return foldable;
}

/** 层级布局：父在左、子在右；子节点纵向排开，父节点垂直居中于其子树。 */
export function layoutMindmap(
  root: { id: string; kind: string; title: string },
  nodes: MindmapSourceNode[],
  collapsed: Set<string>,
  index?: MindmapChildIndex,
): MindmapLayout {
  const childIndex = index ?? buildMindmapChildIndex(nodes);
  const byId = childIndex.byId;
  const placed: MindmapNode[] = [];
  const edges: MindmapEdge[] = [];
  const seen = new Set<string>();
  let cursor = 0;

  const place = (node: { id: string; kind: string; title: string; parentId?: string | null; broken?: boolean }, depth: number, x: number): MindmapNode | null => {
    if (seen.has(node.id)) return null;
    seen.add(node.id);
    const source = byId.get(node.id);
    const width = mindmapNodeWidth(node.title || node.id);
    const children = mindmapChildren(nodes, node as { id: string; kind: string }, childIndex)
      .filter(child => !collapsed.has(node.id));
    const childNodes: MindmapNode[] = [];
    children.forEach(child => {
      const result = place(child, depth + 1, x + width + MINDMAP_H_GAP);
      if (result) childNodes.push(result);
    });
    const y = childNodes.length
      ? (childNodes[0].y + childNodes[0].height / 2 + childNodes[childNodes.length - 1].y + childNodes[childNodes.length - 1].height / 2) / 2 - MINDMAP_NODE_HEIGHT / 2
      : (cursor += MINDMAP_NODE_HEIGHT + MINDMAP_V_GAP) - MINDMAP_NODE_HEIGHT - MINDMAP_V_GAP;
    if (!childNodes.length) cursor = y + MINDMAP_NODE_HEIGHT + MINDMAP_V_GAP;
    const sourceNode = byId.get(node.id);
    const entry: MindmapNode = {
      key: node.id, id: node.id, kind: node.kind as MindmapKind, title: node.title || node.id,
      x, y, width, height: MINDMAP_NODE_HEIGHT, depth,
      broken: Boolean(node.broken) || (node.kind !== "vision" && node.kind !== "project" && !!node.parentId && !byId.has(node.parentId)),
      ...(sourceNode?.modelId ? { modelId: sourceNode.modelId } : {}),
      ...(sourceNode?.relationFeatureId ? { relationFeatureId: sourceNode.relationFeatureId } : {}),
      ...(sourceNode?.missingModel ? { missingModel: true } : {}),
    };
    placed.push(entry);
    /* 需求父子连线：Feature→Story 仍为右侧实线贝塞尔；模型只通过下方灯笼悬挂（CR-189）。 */
    childNodes.forEach(child => edges.push({
      from: node.id, to: child.id, d: mindmapEdgePath(entry, child),
      dashed: child.kind === "model",
    }));
    /* CR-189：Feature 的模型附属节点沿同一竖直轴线悬挂在下方，为悬挂栈预留纵向空间。 */
    if (node.kind === "feature" && !collapsed.has(node.id)) {
      const lanterns = childIndex.lanterns.get(node.id) ?? [];
      if (lanterns.length) {
        const lanternWidth = Math.min(width, MINDMAP_LANTERN_MAX_WIDTH);
        const lanternX = x + (width - lanternWidth) / 2;
        let lanternY = y + MINDMAP_NODE_HEIGHT + MINDMAP_LANTERN_START_GAP;
        for (const lanternSource of lanterns) {
          const lantern: MindmapNode = {
            key: lanternSource.id, id: lanternSource.id, kind: "model", title: lanternSource.title || lanternSource.id,
            x: lanternX, y: lanternY, width: lanternWidth, height: MINDMAP_LANTERN_HEIGHT, depth: depth + 1, broken: false,
            ...(lanternSource.modelId ? { modelId: lanternSource.modelId } : {}),
            ...(lanternSource.relationFeatureId ? { relationFeatureId: lanternSource.relationFeatureId } : {}),
            ...(lanternSource.missingModel ? { missingModel: true } : {}),
            lantern: true,
          };
          placed.push(lantern);
          edges.push({ from: node.id, to: lantern.id, d: mindmapLanternEdgePath(entry, lantern), dashed: true, lantern: true });
          lanternY += MINDMAP_LANTERN_HEIGHT + MINDMAP_LANTERN_GAP;
        }
        const tailBottom = lanternY - MINDMAP_LANTERN_GAP;
        if (tailBottom + MINDMAP_V_GAP > cursor) cursor = tailBottom + MINDMAP_V_GAP;
      }
    }
    return entry;
  };

  place({ ...root, parentId: null }, 0, 24);
  return {
    nodes: placed,
    edges,
    width: placed.reduce((max, node) => Math.max(max, node.x + node.width), 0) + 24,
    height: cursor + 24,
  };
}

/** 父右边缘到子左边缘的贝塞尔连线。 */
export function mindmapEdgePath(from: MindmapNode, to: MindmapNode): string {
  const x1 = from.x + from.width, y1 = from.y + from.height / 2;
  const x2 = to.x, y2 = to.y + to.height / 2;
  const bend = Math.max(24, (x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/** CR-189：Feature 底边中心到模型灯笼顶边中心的竖向虚线。 */
export function mindmapLanternEdgePath(from: MindmapNode, to: MindmapNode): string {
  const x = from.x + from.width / 2;
  return `M ${x} ${from.y + from.height} L ${to.x + to.width / 2} ${to.y}`;
}

/** 把需求源摊平为导图可用的集合（Vision 在前，其余按已解析的父子关系）；
 *  CR-187／CR-189：模型在 Feature 下方生成附属投影（灯笼），关系 id 与模型源身份分开，不是需求实体的父子项。
 *  CR-216：模型与关联改由应用数据库（一表一模型、design_model_feature）提供；入参 featureModelIds 即由数据库关联构造。 */
export function mindmapSource(
  sources: ReadingSource[],
  models: DesignModel[] = [],
  featureModelIds: Record<string, string[]> = {},
): MindmapSourceNode[] {
  const nodes: MindmapSourceNode[] = sources.map(source => ({
    id: source.entityId ?? source.key,
    kind: source.kind,
    parentId: source.node?.parentId ?? null,
    title: source.title,
  }));
  for (const feature of nodes) {
    if (feature.kind !== "feature" || !feature.id) continue;
    for (const modelId of featureModelIds[feature.id] ?? []) {
      /* CR-216：与 requirementModels.resolveDeclaredModels 同一口径（模型 id 或模型键匹配）；
       * 本模块保持无运行时依赖的纯投影，供只读布局验证脚本直接加载。
       * 数据库记录是唯一的模型事实，缺记录时保留一个待核对占位，不按名称猜测。 */
      const matched = models.filter(model => model.id === modelId || model.modelKey === modelId);
      const targets = matched.length
        ? matched.map(model => ({ id: model.id, title: model.title, missingModel: false }))
        : [{ id: modelId, title: "未找到设计模型（待核对）", missingModel: true }];
      for (const target of targets) {
        const relationId = `MODEL-LINK:${feature.id}:${target.id}`;
        if (nodes.some(node => node.id === relationId)) continue;
        nodes.push({
          id: relationId,
          kind: "model",
          parentId: feature.id,
          title: target.title,
          modelId: target.id,
          relationFeatureId: feature.id,
          missingModel: target.missingModel,
        });
      }
    }
  }
  return nodes;
}

/** 导图集合中的最小形状：只依赖 id/kind/parentId/title，避免与 API 类型耦合。 */
export interface MindmapSourceNode {
  id: string;
  kind: MindmapKind | "file";
  parentId: string | null;
  title: string;
  broken?: boolean;
  /** CR-187：模型附属关联投影的源模型编号、所属 Feature 与目标缺失标记。 */
  modelId?: string;
  relationFeatureId?: string;
  missingModel?: boolean;
}

/** 需求树（含 Vision 根）投影为导图集合；用于正式软件的树形数据。 */
export function mindmapSourceFromTree(tree: RequirementNode[]): MindmapSourceNode[] {
  const out: MindmapSourceNode[] = [];
  const seen = new Set<string>();
  const visit = (node: RequirementNode) => {
    if (seen.has(node.entityId)) return;
    seen.add(node.entityId);
    out.push({ id: node.entityId, kind: node.kind, parentId: node.parentId, title: node.title });
    node.children.forEach(visit);
  };
  tree.forEach(visit);
  return out;
}
