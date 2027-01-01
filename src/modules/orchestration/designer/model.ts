import type {
  FlowDefinition,
  FlowEdge,
  FlowNode,
  ValidationIssue,
} from "../types";

export type IOKind = "json" | "document" | "text" | "memory";
export type IOPurpose = "intermediate" | "final" | "handoff";
export type IOFieldType = "string" | "boolean" | "number" | "object" | "array";

export interface SourceRef {
  nodeId: string;
  portId: string;
  fieldId?: string;
}

export interface IOField {
  id: string;
  name: string;
  type: IOFieldType;
  required: boolean;
}

export interface IOPort {
  id: string;
  name: string;
  alias: string;
  kind: IOKind;
  purpose: IOPurpose;
  required: boolean;
  fields?: IOField[];
  format?: "Markdown" | "DOCX" | "PDF" | "HTML";
  location?: "run" | "project";
  path?: string;
  layers?: string[];
}

export interface IOInput {
  id: string;
  alias: string;
  kind: IOKind;
  required: boolean;
  aggregation: "single" | "collect" | "first";
  sources: SourceRef[];
  expectedTypes: string[];
  layers?: string[];
}

export interface NodeIO {
  version: 1;
  /**
   * declared/model 是普通模型端口；host/host 由宿主专用执行链装配输入、
   * 校验原件后发布独立只读投影。两组必须成对出现。
   */
  inputMode: "declared" | "host";
  outputMode: "model" | "host";
  inputs: IOInput[];
  outputs: IOPort[];
}

export interface Layer {
  id: string;
  title: string;
  detail: string;
}

export const layers: Layer[] = [
  { id: "00-scan", title: "扫描与资料", detail: "入口、范围与来源索引" },
  { id: "10-requirements", title: "需求与规则", detail: "目标、约束与待确认项" },
  { id: "20-review", title: "评审与反馈", detail: "结论、异议与补证要求" },
  { id: "30-designs", title: "设计与方案", detail: "设计决定与版本引用" },
  { id: "40-acceptance", title: "验收与证据", detail: "验收结果及证据位置" },
  { id: "90-handoffs", title: "节点交接", detail: "进度、未决事项与后续入口" },
];

export interface ResolvedSource {
  node: FlowNode;
  port: IOPort;
  field: IOField | null;
  type: string;
  path: string;
}

export interface AvailableSource extends ResolvedSource {
  ref: SourceRef;
}

export interface PortUse {
  label: string;
  nodeId: string;
  edgeId?: string;
  input?: IOInput;
}

export interface ConditionSpec {
  version: 1;
  fallback?: boolean;
  source?: SourceRef;
  expectedType?: "boolean" | "number" | "string";
  op?: "eq" | "ne" | "gte" | "contains";
  value?: string;
}

export interface DesignIssue extends ValidationIssue {
  nodeId?: string;
  edgeId?: string;
  tab?: "inputs" | "prompt" | "outputs";
  inputId?: string;
  portId?: string;
}

export type VisualKind =
  | "task"
  | "review"
  | "output"
  | "gateway"
  | "parallel"
  | "join"
  | "start"
  | "end"
  | "human"
  | "system";

const aliases: Record<IOKind, string> = {
  json: "json",
  document: "document",
  text: "text",
  memory: "memory",
};

const names: Record<IOKind, string> = {
  json: "结构化数据",
  document: "文档",
  text: "纯文本",
  memory: "运行分层记忆",
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function validKind(value: unknown): value is IOKind {
  return value === "json" || value === "document" || value === "text" || value === "memory";
}

function normalizedInput(value: Record<string, unknown>, index: number): IOInput {
  const sourceValues = Array.isArray(value.sources) ? value.sources : [];
  const sourceList: SourceRef[] = [];
  for (const source of sourceValues) {
    if (!record(source) || typeof source.nodeId !== "string" || typeof source.portId !== "string") continue;
    sourceList.push({
      nodeId: source.nodeId,
      portId: source.portId,
      ...(typeof source.fieldId === "string" ? { fieldId: source.fieldId } : {}),
    });
  }
  const kind = validKind(value.kind) ? value.kind : "json";
  return {
    id: text(value.id, `invalid-input-${index}`),
    alias: text(value.alias),
    kind,
    required: bool(value.required, true),
    aggregation: value.aggregation === "collect" || value.aggregation === "first" ? value.aggregation : "single",
    sources: sourceList,
    expectedTypes: (Array.isArray(value.expectedTypes) ? value.expectedTypes : []).filter((item): item is string => typeof item === "string"),
    ...(kind === "memory"
      ? { layers: (Array.isArray(value.layers) ? value.layers : []).filter((item): item is string => typeof item === "string") }
      : typeof value.layers !== "undefined"
        ? { layers: (Array.isArray(value.layers) ? value.layers : []).filter((item): item is string => typeof item === "string") }
        : {}),
  };
}

function normalizedPort(value: Record<string, unknown>, index: number): IOPort {
  const kind = validKind(value.kind) ? value.kind : "json";
  const fields: IOField[] = (Array.isArray(value.fields) ? value.fields : [])
    .filter(record)
    .map((field, fieldIndex) => ({
      id: text(field.id, `invalid-field-${index}-${fieldIndex}`),
      name: text(field.name),
      type: field.type === "boolean" || field.type === "number" || field.type === "object" || field.type === "array"
        ? field.type
        : "string",
      required: bool(field.required, true),
    }));
  const port: IOPort = {
    id: text(value.id, `invalid-port-${index}`),
    name: text(value.name),
    alias: text(value.alias),
    kind,
    purpose: kind === "memory"
      ? "handoff"
      : value.purpose === "final"
        ? "final"
        : "intermediate",
    required: bool(value.required, true),
    ...(kind === "json" ? { fields } : {}),
  };
  if (kind === "document") {
    port.format = value.format === "DOCX" || value.format === "PDF" || value.format === "HTML" ? value.format : "Markdown";
    port.location = value.location === "project" ? "project" : "run";
    port.path = text(value.path);
  }
  if (kind === "memory" || value.layers !== undefined) {
    port.layers = (Array.isArray(value.layers) ? value.layers : []).filter((item): item is string => typeof item === "string");
  }
  return port;
}

function id(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function kindOf(node: FlowNode): VisualKind {
  if (node.type === "start" || node.type === "end" || node.type === "human" || node.type === "system" || node.type === "review") {
    return node.type;
  }
  if (node.type === "join") return "join";
  if (node.type === "branch") return node.config.mode === "parallel" ? "parallel" : "gateway";
  return node.config.designerKind === "output" ? "output" : "task";
}

export function getIO(node: FlowNode): NodeIO {
  const raw = node.config.io;
  if (!record(raw)) {
    return { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] };
  }
  return {
    version: 1,
    inputMode: raw.inputMode === "host" ? "host" : "declared",
    outputMode: raw.outputMode === "host" ? "host" : "model",
    inputs: (Array.isArray(raw.inputs) ? raw.inputs : []).filter(record).map(normalizedInput),
    outputs: (Array.isArray(raw.outputs) ? raw.outputs : []).filter(record).map(normalizedPort),
  };
}

export function setIO(node: FlowNode, io: NodeIO): FlowNode {
  return { ...node, config: { ...node.config, io: { ...io, version: 1 } } };
}

export function newPort(kind: IOKind, index: number): IOPort {
  const number = index + 1;
  const common = {
    id: id("port"),
    name: `${names[kind]} ${number}`,
    alias: `${aliases[kind]}_${number}`,
    kind,
    required: true,
  };
  if (kind === "json") {
    return {
      ...common,
      purpose: "intermediate",
      fields: [{ id: id("field"), name: "value", type: "string", required: true }],
    };
  }
  if (kind === "document") {
    return {
      ...common,
      purpose: "intermediate",
      format: "Markdown",
      location: "run",
      path: `中间文档/输出-${number}.md`,
    };
  }
  if (kind === "memory") {
    return { ...common, purpose: "handoff", layers: ["90-handoffs"] };
  }
  return { ...common, purpose: "intermediate" };
}

export function newInput(kind: IOKind, index: number): IOInput {
  return {
    id: id("input"),
    alias: `${aliases[kind]}_${index + 1}`,
    kind,
    required: true,
    aggregation: "single",
    sources: [],
    expectedTypes: [],
    ...(kind === "memory" ? { layers: [] } : {}),
  };
}

export function upstream(graph: FlowDefinition, nodeId: string): Set<string> {
  const found = new Set<string>();
  const pending = [nodeId];
  while (pending.length) {
    const current = pending.pop()!;
    for (const edge of graph.edges) {
      if (edge.to !== current || edge.kind === "return" || edge.from === nodeId || found.has(edge.from)) continue;
      found.add(edge.from);
      pending.push(edge.from);
    }
  }
  return found;
}

export function resolve(graph: FlowDefinition, source?: SourceRef | null): ResolvedSource | null {
  if (!source) return null;
  const node = graph.nodes.find(item => item.id === source.nodeId);
  const port = node ? getIO(node).outputs.find(item => item.id === source.portId) : undefined;
  if (!node || !port) return null;
  const field = source.fieldId ? port.fields?.find(item => item.id === source.fieldId) ?? null : null;
  if (source.fieldId && !field) return null;
  return {
    node,
    port,
    field,
    type: field?.type ?? port.kind,
    path: [node.id, port.alias, field?.name].filter(Boolean).join("."),
  };
}

export function sources(graph: FlowDefinition, nodeId: string): AvailableSource[] {
  const reachable = upstream(graph, nodeId);
  return graph.nodes
    .filter(node => reachable.has(node.id) && node.config.coordinationRole !== "planner")
    .flatMap(node => getIO(node).outputs.flatMap(port => {
      const portRef: SourceRef = { nodeId: node.id, portId: port.id };
      const portResolved = resolve(graph, portRef);
      const items: AvailableSource[] = portResolved ? [{ ref: portRef, ...portResolved }] : [];
      if (port.kind === "json") {
        for (const field of port.fields ?? []) {
          const ref: SourceRef = { ...portRef, fieldId: field.id };
          const resolved = resolve(graph, ref);
          if (resolved) items.push({ ref, ...resolved });
        }
      }
      return items;
    }));
}

export function renameInput(node: FlowNode, original: string, replacement: string): FlowNode {
  if (original === replacement || typeof node.config.prompt !== "string") return node;
  const prompt = node.config.prompt.replace(
    /\{\{\s*([A-Za-z_]\w*)\s*\}\}/g,
    (token, name: string) => name === original ? `{{${replacement}}}` : token,
  );
  return { ...node, config: { ...node.config, prompt } };
}

export function parseCondition(edge: FlowEdge): ConditionSpec | null {
  if (typeof edge.condition !== "string" || !edge.condition) return null;
  const text = edge.condition.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!record(parsed) || parsed.version !== 1) return null;
    const value = parsed as unknown as Partial<ConditionSpec>;
    if (value.fallback === true) return { version: 1, fallback: true };
    if (!value.source || typeof value.source.nodeId !== "string" || typeof value.source.portId !== "string" || typeof value.source.fieldId !== "string") {
      return null;
    }
    if (!["boolean", "number", "string"].includes(value.expectedType ?? "") || !["eq", "ne", "gte", "contains"].includes(value.op ?? "") || typeof value.value !== "string") {
      return null;
    }
    return {
      version: 1,
      fallback: false,
      source: { nodeId: value.source.nodeId, portId: value.source.portId, fieldId: value.source.fieldId },
      expectedType: value.expectedType,
      op: value.op,
      value: value.value,
    };
  } catch {
    return null;
  }
}

export function encodeCondition(spec: ConditionSpec): string {
  const value: ConditionSpec = spec.fallback
    ? { version: 1, fallback: true }
    : {
        version: 1,
        fallback: false,
        source: spec.source,
        expectedType: spec.expectedType,
        op: spec.op,
        value: spec.value ?? "",
      };
  return JSON.stringify(value);
}

export function conditionLabel(definition: FlowDefinition, edge: FlowEdge): string {
  const condition = parseCondition(edge);
  if (condition?.fallback) return edge.kind === "return" ? "退回 · 默认（无效）" : "其余情况 · 默认";
  if (condition) {
    const resolved = resolve(definition, condition.source);
    if (!resolved?.field) return "字段已失效";
    const operator = condition.op === "eq" ? "=" : condition.op === "ne" ? "≠" : condition.op === "gte" ? "≥" : "包含";
    return `${edge.kind === "return" ? "退回 · " : ""}${resolved.field.name} ${operator} ${condition.value ?? ""}`;
  }
  const raw = typeof edge.condition === "string" ? edge.condition.trim() : "";
  if (edge.kind === "return") return raw === "false" ? "退回" : raw || "退回";
  if (raw === "true") return "通过";
  if (raw === "false") return "不通过";
  return raw || "未设置条件";
}

export function portUsers(definition: FlowDefinition, nodeId: string, portId: string): PortUse[] {
  const inputUses: PortUse[] = definition.nodes.flatMap(node =>
    getIO(node).inputs
      .filter(input => Array.isArray(input.sources) && input.sources.some(source => source?.nodeId === nodeId && source?.portId === portId))
      .map(input => ({ label: node.title, nodeId: node.id, input })),
  );
  const conditionUses: PortUse[] = definition.edges.flatMap(edge => {
    const condition = parseCondition(edge);
    if (!condition?.source || condition.fallback || condition.source.nodeId !== nodeId || condition.source.portId !== portId) return [];
    const from = definition.nodes.find(node => node.id === edge.from)?.title ?? "失效网关";
    const to = definition.nodes.find(node => node.id === edge.to)?.title ?? "失效节点";
    return [{ label: `${from} → ${to}`, nodeId: edge.from, edgeId: edge.id }];
  });
  return [...inputUses, ...conditionUses];
}

export function buildPromptSuggestion(node: FlowNode, definition: FlowDefinition): string {
  const io = getIO(node);
  const layerNames = (ids?: unknown) => (Array.isArray(ids) ? ids : []).map(item => layers.find(layer => layer.id === item)?.title ?? String(item)).join("、");
  const inputs = io.inputs.map(input =>
    `• {{${input.alias}}}  ${input.kind === "json" ? "JSON" : input.kind === "document" ? "文档" : input.kind === "memory" ? "分层记忆" : "纯文本"}${input.required ? "（必需）" : "（可选）"}${input.kind === "memory" ? `，按需读取${layerNames(input.layers)}` : ""}`,
  );
  const fileNames = node.config.inputFileNames && typeof node.config.inputFileNames === "object"
    ? node.config.inputFileNames as Record<string, string>
    : {};
  const files = (Array.isArray(node.config.inputFiles) ? node.config.inputFiles : [])
    .filter((item): item is string => typeof item === "string")
    .map(path => `• 本地附件  ${fileNames[path] ?? path.split(/[\\/]/).pop() ?? path}`);
  const outputs = io.outputs.map(port => {
    const detail = port.kind === "json"
      ? (Array.isArray(port.fields) ? port.fields : []).map(field => `${field?.name ?? ""} (${field?.type ?? ""})`).join("、")
      : port.kind === "memory" ? layerNames(port.layers) : port.format ?? "";
    const purpose = port.purpose === "final" ? "最终交付" : port.purpose === "handoff" ? "节点交接" : "中间产物";
    return `• ${port.name}（${purpose}${port.required ? "，必需" : "，可选"}）${detail}`;
  });
  if (node.config.coordinationRole === "planner") {
    outputs.push("• 仅返回一份计划提案 JSON（PlanPatchV1），写明目标、理由、预留调用次数与局部变更。不得改动权限和人工确认步骤。");
  }
  const additions = [
    inputs.length || files.length ? `【输入】\n${[...inputs, ...files].join("\n")}` : "",
    outputs.length ? `【交付要求】\n${outputs.join("\n")}` : "",
    node.config.coordinationRole === "planner"
      ? "提案须经人工批准，只针对本次运行。"
      : "核对必要输入和产物，标明材料出处，列出待确认项。",
  ].filter(Boolean).join("\n\n");
  const original = String(node.config.prompt ?? "").trimEnd();
  if (!additions || original.endsWith(additions)) return original;
  return [original, additions].filter(Boolean).join("\n\n");
}

const aliasPattern = /^[A-Za-z_]\w*$/;
const scalarTypes = new Set(["boolean", "number", "string"]);
const fieldTypes = new Set(["string", "boolean", "number", "object", "array"]);
const formatSuffix: Record<string, string> = { Markdown: ".md", DOCX: ".docx", PDF: ".pdf", HTML: ".html" };
const reviewJsonFieldTypes: Record<string, string> = {
  verdict: "string",
  decision: "string",
  rule: "string",
  summary: "string",
  passed: "boolean",
  approved: "boolean",
  ok: "boolean",
  issues: "array",
  dissent: "array",
  votes: "array",
  absentMembers: "array",
  passCount: "number",
  failCount: "number",
  abstainCount: "number",
  absentCount: "number",
  validCount: "number",
  memberCount: "number",
};

function normalizedPath(value: string): string {
  return value.replace(/\\/g, "/");
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function validateDesign(definition: FlowDefinition): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const add = (message: string, detail: Partial<DesignIssue> = {}, code = "designer.contract") => {
    issues.push({ code, message, focus: detail.edgeId ?? detail.nodeId ?? null, ...detail });
  };
  const nodes = new Map(definition.nodes.map(node => [node.id, node]));
  const starts = definition.nodes.filter(node => node.type === "start");
  const ends = definition.nodes.filter(node => node.type === "end");
  if (starts.length !== 1) add("流程需要且只能有一个开始节点", { nodeId: starts[0]?.id ?? "start" }, "flow.start");
  if (ends.length !== 1) add("流程需要且只能有一个结束节点", { nodeId: ends[0]?.id ?? "end" }, "flow.end");

  for (const node of definition.nodes) {
    if (!asText(node.title).trim()) add("请填写节点名称", { nodeId: node.id }, "node.title");
    if (node.type !== "start" && !definition.edges.some(edge => edge.to === node.id) && node.config.designerAdded === true) {
      add("缺少上游连线", { nodeId: node.id }, "node.incoming");
    }
    if (node.type !== "end" && !definition.edges.some(edge => edge.from === node.id) && node.config.designerAdded === true) {
      add("缺少下游连线", { nodeId: node.id }, "node.outgoing");
    }
    const raw = node.config.io;
    if (!raw) continue;
    if (typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).version !== 1) {
      add("节点输入输出声明版本不受支持，请保留原配置并核对版本", { nodeId: node.id, tab: "outputs" }, "io.version");
      continue;
    }
    const rawIO = raw as Record<string, unknown>;
    const inputMode = rawIO.inputMode === "host" ? "host" : "declared";
    const outputMode = rawIO.outputMode === "host" ? "host" : "model";
    if ((inputMode === "host") !== (outputMode === "host")) {
      add("宿主输入与宿主输出必须成对配置；不支持 declared/host 或 host/model 的半启用组合", { nodeId: node.id, tab: "outputs" }, "io.mode");
    }
    if (!Array.isArray(rawIO.inputs) || !Array.isArray(rawIO.outputs)) {
      add("节点 inputs 和 outputs 必须是数组", { nodeId: node.id, tab: "outputs" }, "io.shape");
      continue;
    }
    const rawInputs = rawIO.inputs as unknown[];
    const rawOutputs = rawIO.outputs as unknown[];
    const namesSeen = new Set<string>();
    const inputIds = new Set<string>();
    const reachable = upstream(definition, node.id);
    for (const candidate of rawInputs) {
      if (!record(candidate)) {
        add("输入项格式无效", { nodeId: node.id, tab: "inputs" }, "input.shape");
        continue;
      }
      const input = candidate as unknown as IOInput;
      const inputId = asText(input.id);
      const alias = asText(input.alias);
      const inputSources = asArray<SourceRef>(input.sources);
      const expectedTypes = asArray<string>(input.expectedTypes);
      const inputLayers = asArray<string>(input.layers);
      const where = { nodeId: node.id, tab: "inputs" as const, inputId };
      if (!inputId.trim() || inputIds.has(inputId)) add("输入存在缺失或重复的稳定身份", where, "input.id");
      inputIds.add(inputId);
      if (!aliasPattern.test(alias) || namesSeen.has(alias)) add("输入变量名无效或重复", where, "input.alias");
      namesSeen.add(alias);
      if (!["json", "document", "text", "memory"].includes(input.kind)) add("输入类型不受支持", where, "input.kind.invalid");
      if (typeof input.required !== "boolean") add("输入必需标记必须是布尔值", where, "input.required");
      if (!["single", "collect", "first"].includes(input.aggregation)) add("输入聚合规则不受支持", where, "input.aggregation");
      if (!Array.isArray(input.sources)) add(`输入 sources 必须是数组：${alias}`, where, "input.sources.shape");
      if (!Array.isArray(input.expectedTypes)) add(`输入的 expectedTypes 必须是数组：${alias}`, where, "input.expected.shape");
      if (expectedTypes.some(item => typeof item !== "string")) add(`输入的 expectedTypes 只能包含类型名：${alias}`, where, "input.expected.shape");
      if (input.layers !== undefined && !Array.isArray(input.layers)) add(`输入记忆层必须是数组：${alias}`, where, "input.memory.shape");
      if (inputLayers.some(item => typeof item !== "string")) add(`输入记忆层只能包含层标识：${alias}`, where, "input.memory.shape");
      if (!inputSources.length) add(`输入未绑定来源：${alias}`, where, "input.source");
      if (input.aggregation === "single" && inputSources.length !== 1) add("单来源输入只能绑定一个来源", where, "input.single");
      if (expectedTypes.length !== inputSources.length) add(`输入的期望类型数量与来源数量不一致：${alias}`, where, "input.expected.shape");
      inputSources.forEach((source, index) => {
        if (!source || typeof source !== "object" || typeof source.nodeId !== "string" || typeof source.portId !== "string") {
          add(`输入来源格式无效：${alias}`, where, "input.source.invalid");
          return;
        }
        if (source.fieldId !== undefined && typeof source.fieldId !== "string") {
          add(`输入来源字段标识无效：${alias}`, where, "input.source.invalid");
          return;
        }
        const resolved = resolve(definition, source);
        if (!resolved || !reachable.has(source.nodeId)) {
          add(`输入来源失效或不属于可达上游：${alias}`, where, "input.source.invalid");
          return;
        }
        if (resolved.node.config.coordinationRole === "planner") add(`输入不能读取计划提案：${alias}`, where, "input.source.planner");
        if (source.fieldId && resolved.port.kind !== "json") add(`输入不能读取非 JSON 字段：${alias}`, where, "input.source.field");
        if (resolved.port.kind !== input.kind) add(`输入类型与上游输出不匹配：${alias}`, where, "input.kind");
        if (expectedTypes[index] && expectedTypes[index] !== resolved.type) add(`字段类型已变化：${alias}`, where, "input.type.changed");
        if (input.kind === "memory" && (!inputLayers.length || new Set(inputLayers).size !== inputLayers.length || inputLayers.some(layer => !asArray<string>(resolved.port.layers).includes(layer)))) {
          add(`记忆层选择为空或不在上游声明范围：${alias}`, where, "input.memory");
        }
      });
    }

    const prompt = typeof node.config.prompt === "string" ? node.config.prompt : "";
    const variables = new Set(Array.from(prompt.matchAll(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g), match => match[1]));
    for (const name of variables) {
      if (!namesSeen.has(name)) add(`提示词中的 {{${name}}} 缺少输入绑定`, { nodeId: node.id, tab: "prompt" }, "prompt.variable");
    }

    const portAliases = new Set<string>();
    const outputIds = new Set<string>();
    for (const candidate of rawOutputs) {
      if (!record(candidate)) {
        add("输出项格式无效", { nodeId: node.id, tab: "outputs" }, "output.shape");
        continue;
      }
      const port = candidate as unknown as IOPort;
      const portId = asText(port.id);
      const portName = asText(port.name);
      const portAlias = asText(port.alias);
      const fields = asArray<IOField>(port.fields);
      const portLayers = asArray<string>(port.layers);
      const where = { nodeId: node.id, tab: "outputs" as const, portId };
      if (!portId.trim() || outputIds.has(portId)) add("输出端口存在缺失或重复的稳定身份", where, "output.id");
      outputIds.add(portId);
      if (!portName.trim()) add("请填写输出名称", where, "output.name");
      if (!aliasPattern.test(portAlias) || portAliases.has(portAlias)) add("输出引用名无效或重复", where, "output.alias");
      portAliases.add(portAlias);
      if (!["json", "document", "text", "memory"].includes(port.kind)) add("输出类型不受支持", where, "output.kind");
      if (typeof port.required !== "boolean") add("输出必需标记必须是布尔值", where, "output.required");
      if (port.fields !== undefined && !Array.isArray(port.fields)) add(`输出字段必须是数组：${portName}`, where, "output.fields.shape");
      if (port.layers !== undefined && !Array.isArray(port.layers)) add(`输出记忆层必须是数组：${portName}`, where, "output.layers.shape");
      if (portLayers.some(item => typeof item !== "string")) add(`输出记忆层只能包含层标识：${portName}`, where, "output.layers.shape");
      if (port.kind === "json" && !fields.length) add(`请为 ${portName} 定义至少一个 JSON 字段`, where, "output.json");
      if (port.kind !== "memory" && !["intermediate", "final"].includes(port.purpose)) add("请选择中间产物或最终交付", where, "output.purpose");
      if (port.kind === "memory") {
        if (port.purpose !== "handoff" || !portLayers.length || portLayers.some(layer => !layers.some(item => item.id === layer))) {
          add("运行记忆必须保留为本次运行交接，并至少选择一个已定义层", where, "output.memory");
        }
      }
      const fieldsSeen = new Set<string>();
      const fieldIds = new Set<string>();
      for (const field of fields) {
        if (!field || typeof field !== "object") {
          add("JSON 字段格式无效", where, "output.field");
          continue;
        }
        const fieldId = asText(field.id);
        const fieldName = asText(field.name);
        if (!fieldId.trim() || fieldIds.has(fieldId)) add("JSON 字段存在缺失或重复的稳定身份", where, "output.field.id");
        fieldIds.add(fieldId);
        if (typeof field.required !== "boolean") add("JSON 字段必填标记必须是布尔值", where, "output.field.required");
        if (!aliasPattern.test(fieldName) || fieldsSeen.has(fieldName) || !fieldTypes.has(field.type)) {
          add("JSON 字段名称无效、重复或类型不受支持", where, "output.field");
        }
        if (node.type === "review" && reviewJsonFieldTypes[fieldName] !== field.type) {
          add(`评审节点不能汇总字段 ${fieldName}，或字段类型不匹配`, where, "output.review.field");
        }
        fieldsSeen.add(fieldName);
      }
      if (port.kind === "document") {
        const path = normalizedPath(asText(port.path));
        const suffix = formatSuffix[port.format ?? "Markdown"];
        const parts = path.split("/");
        if (!["Markdown", "DOCX", "PDF", "HTML"].includes(port.format ?? "Markdown")) add("文档格式不受支持", where, "output.format");
        if (port.location !== "run" && port.location !== "project") add("文档保存范围不受支持", where, "output.location");
        if (!path.trim() || path.startsWith("/") || path.includes(":") || parts.some(part => !part || part === "." || part === "..")) {
          add("文档位置必须是所选范围内的相对路径", where, "output.path");
        } else if (suffix && !path.toLowerCase().endsWith(suffix.toLowerCase())) {
          add(`文件扩展名应为 ${suffix}`, where, "output.format");
        }
        if (node.type === "review" && !["Markdown", "HTML"].includes(port.format ?? "Markdown")) {
          add("评审节点由宿主汇总成员意见，文档仅支持 Markdown 或 HTML", where, "output.review.format");
        }
      }
    }

    if (node.config.inputFiles !== undefined && !Array.isArray(node.config.inputFiles)) {
      add("本地输入文件引用必须是数组", { nodeId: node.id, tab: "inputs" }, "input.files");
    }
    if (node.config.referenceFiles !== undefined && !Array.isArray(node.config.referenceFiles)) {
      add("参考文件引用必须是数组", { nodeId: node.id, tab: "inputs" }, "input.reference.files");
    }

    if (node.config.coordinationRole === "planner") {
      const collaboration = starts[0]?.config.collaboration as { dynamic?: boolean } | undefined;
      if (node.type !== "exec" || collaboration?.dynamic !== true) add("协调节点需要开始节点允许后续计划，并使用 AI 执行节点", { nodeId: node.id, tab: "prompt" }, "planner.enabled");
      if (rawOutputs.length) add("计划提案不能与业务输出共用，请改回普通执行或单独配置协调节点", { nodeId: node.id, tab: "prompt" }, "planner.output");
    }
  }

  for (const edge of definition.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) add("存在悬空连线", { edgeId: edge.id }, "edge.endpoint");
  }

  for (const node of definition.nodes) {
    if (node.type === "branch" && node.config.mode !== "parallel") {
      const edges = definition.edges.filter(edge => edge.from === node.id);
      const structured = node.config.conditionMode === "edges" || edges.some(edge => edge.condition?.trim().startsWith("{"));
      if (structured) {
        if (edges.length < 2) add("条件网关至少需要两条出线", { nodeId: node.id }, "gateway.outgoing");
        let fallbacks = 0;
        let returns = 0;
        for (const edge of edges) {
          const condition = parseCondition(edge);
          if (!condition) {
            add("出线缺少完整条件或默认路径", { edgeId: edge.id }, "gateway.condition");
            continue;
          }
          if (condition.fallback) {
            if (edge.kind === "return") {
              add("退回线必须配置显式不通过条件，不能作为默认分支", { edgeId: edge.id }, "return.fallback");
              continue;
            }
            fallbacks++;
            continue;
          }
          if (edge.kind === "return") returns++;
          const resolved = resolve(definition, condition.source);
          if (!resolved?.field || !upstream(definition, node.id).has(condition.source!.nodeId) || !scalarTypes.has(resolved.type)) {
            add("条件必须引用可达上游的 JSON 标量字段", { edgeId: edge.id }, "condition.source");
            continue;
          }
          if (condition.expectedType !== resolved.type) {
            add(`字段 ${resolved.field.name} 已改为 ${resolved.type}，请按新类型重设条件`, { edgeId: edge.id }, "condition.type.changed");
            continue;
          }
          const value = condition.value ?? "";
          if (condition.expectedType === "boolean" && !["true", "false"].includes(value)) add("条件值与字段类型不匹配", { edgeId: edge.id }, "condition.value");
          if (condition.expectedType === "number" && (value.trim() === "" || !Number.isFinite(Number(value)))) add("条件值与字段类型不匹配", { edgeId: edge.id }, "condition.value");
          if (condition.op === "gte" && condition.expectedType !== "number") add("比较方式不支持当前字段类型", { edgeId: edge.id }, "condition.op");
          if (condition.op === "contains" && condition.expectedType !== "string") add("比较方式不支持当前字段类型", { edgeId: edge.id }, "condition.op");
        }
        if (fallbacks !== 1) add("条件网关必须有且仅有一条默认分支", { nodeId: node.id }, "gateway.fallback");
        if (returns > 1) add("同一条件网关最多只能有一条类型化退回线", { nodeId: node.id }, "return.count");
        const returnEdges = edges.filter(edge => edge.kind === "return");
        for (const edge of returnEdges) {
          const target = nodes.get(edge.to);
          if (!target || ["start", "end", "human"].includes(target.type) || !upstream(definition, node.id).has(edge.to)) {
            add("退回目标必须是当前判断的上游业务节点", { edgeId: edge.id }, "return.target");
          }
          if (!Number.isInteger(node.config.maxReturns) || Number(node.config.maxReturns) < 0) {
            add("退回次数必须是非负整数", { nodeId: node.id }, "return.max");
          }
        }
      }
    }
    if (node.type === "join" && definition.edges.filter(edge => edge.to === node.id).length < 2) add("汇聚需要至少两条上游连线", { nodeId: node.id }, "join.incoming");
    if (node.type === "branch" && node.config.mode === "parallel") {
      const count = definition.edges.filter(edge => edge.from === node.id).length;
      if (count < 2 || count > 6) add("并行网关需要 2～6 条无条件出线", { nodeId: node.id }, "parallel.outgoing");
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (nodeId: string) => {
    if (visiting.has(nodeId)) {
      add("普通依赖不允许形成环", { nodeId }, "flow.cycle");
      return;
    }
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    for (const edge of definition.edges) {
      if (edge.from === nodeId && edge.kind !== "return") walk(edge.to);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  for (const node of definition.nodes) walk(node.id);
  return issues;
}

export function validationIssues(issues: DesignIssue[]): ValidationIssue[] {
  return issues.map(({ code, message, focus }) => ({ code, message, focus }));
}

