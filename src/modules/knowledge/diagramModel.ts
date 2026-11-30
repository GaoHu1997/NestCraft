export type DiagramKind = "mind" | "flow";
export type MindNode = { data: { uid: string; text: string; expand: boolean; dir?: "left" | "right" }; children: MindNode[] };
type Point = { x: number; y: number };
type Label = string | (Point & { value: string });
export type FlowNode = Point & { id: string; type: "rect" | "diamond" | "ellipse"; text?: Label };
export type FlowEdge = { id: string; type: "polyline"; sourceNodeId: string; targetNodeId: string; text?: Label; pointsList?: Point[]; startPoint?: Point; endPoint?: Point; sourceAnchorId?: string; targetAnchorId?: string };
export type MindData = { root: MindNode; layout: "mindMap" | "logicalStructure"; color: "blue" | "teal" | "violet" };
export type FlowData = { nodes: FlowNode[]; edges: FlowEdge[] };
export type Diagram = { version: 1; kind: "mind"; data: MindData } | { version: 1; kind: "flow"; data: FlowData };
export const diagramKind = (path: string): DiagramKind | null => /\.mind\.json$/i.test(path) ? "mind" : /\.flow\.json$/i.test(path) ? "flow" : null;
export const diagramLabel = (kind: DiagramKind) => kind === "mind" ? "脑图" : "流程图";
export function newDiagram(kind: DiagramKind): Diagram {
  if (kind === "flow") return { version: 1, kind, data: { nodes: [{ id: crypto.randomUUID(), type: "ellipse", x: 150, y: 140, text: "开始" }], edges: [] } };
  return { version: 1, kind, data: { root: { data: { uid: crypto.randomUUID(), text: "中心主题", expand: true }, children: [] }, layout: "mindMap", color: "blue" } };
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("图文件数据结构无效");
  return value as Record<string, unknown>;
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error("绘图内容无效或超过数量限制");
  return value;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value) || /^(?:__proto__|constructor|prototype)$/.test(value)) throw new Error("图元素 ID 无效");
  return value;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.length > 320 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error("节点或连线文字无效或过长");
  return value;
}
function point(value: unknown): Point {
  const { x, y } = object(value);
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 100000 || Math.abs(y) > 100000) throw new Error("图元素坐标无效");
  return { x, y };
}
function label(value: unknown): Label | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return text(value);
  return { ...point(value), value: text(object(value).value) };
}
export function sanitizeMindRoot(root: unknown): MindNode {
  const seen = new Set<string>();
  function node(value: unknown, depth: number): MindNode {
    const raw = object(value), data = object(raw.data), uid = id(data.uid);
    if (depth > 24 || seen.size >= 500 || seen.has(uid)) throw new Error("脑图存在重复 ID 或超过 500 节点／24 层限制");
    seen.add(uid);
    return { data: { uid, text: text(data.text), expand: data.expand !== false, ...(data.dir === "left" || data.dir === "right" ? { dir: data.dir } : {}) }, children: list(raw.children ?? [], 500).map(child => node(child, depth + 1)) };
  }
  return node(root, 1);
}
export function sanitizeFlow(raw: unknown): FlowData {
  const value = object(raw), ids = new Set<string>();
  const unique = (input: unknown) => { const key = id(input); if (ids.has(key)) throw new Error("流程图元素 ID 重复"); ids.add(key); return key; };
  const nodes: FlowNode[] = list(value.nodes, 500).map(item => {
    const n = object(item);
    if (n.type !== "rect" && n.type !== "diamond" && n.type !== "ellipse") throw new Error("不支持该流程图形状");
    return { id: unique(n.id), type: n.type, ...point(n), text: label(n.text) };
  });
  const nodeIds = new Set(ids);
  const edges: FlowEdge[] = list(value.edges, 1000).map(item => {
    const e = object(item), sourceNodeId = id(e.sourceNodeId), targetNodeId = id(e.targetNodeId);
    if (e.type !== "polyline" || !nodeIds.has(sourceNodeId) || !nodeIds.has(targetNodeId)) throw new Error("流程图连线或端点无效");
    return { id: unique(e.id), type: "polyline", sourceNodeId, targetNodeId, text: label(e.text),
      startPoint: e.startPoint == null ? undefined : point(e.startPoint), endPoint: e.endPoint == null ? undefined : point(e.endPoint),
      pointsList: e.pointsList == null ? undefined : list(e.pointsList, 100).map(point),
      sourceAnchorId: e.sourceAnchorId == null ? undefined : id(e.sourceAnchorId), targetAnchorId: e.targetAnchorId == null ? undefined : id(e.targetAnchorId) };
  });
  return { nodes, edges };
}
export function parseDiagram(value: string, kind: DiagramKind): Diagram {
  if (new TextEncoder().encode(value).length > 1024 * 1024) throw new Error("图文件超过 1 MiB");
  const file = object(JSON.parse(value));
  if (file.version !== 1 || file.kind !== kind) throw new Error("图文件类型不符或版本不受支持");
  if (kind === "flow") return { version: 1, kind, data: sanitizeFlow(file.data) };
  const data = object(file.data);
  if (data.layout !== "mindMap" && data.layout !== "logicalStructure") throw new Error("不支持该脑图布局");
  if (data.color !== "blue" && data.color !== "teal" && data.color !== "violet") throw new Error("不支持该脑图颜色");
  return { version: 1, kind, data: { root: sanitizeMindRoot(data.root), layout: data.layout, color: data.color } };
}
