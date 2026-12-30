import type { FlowDefinition, FlowNode, NodeRun, RunDetail, ValidationIssue } from "./types";
import { assessmentLocation, assessmentReceipt } from "./assessmentReport";

export type DeliverableStorage = "session" | "file" | "managed" | "database";
export type DeliverablePurpose = "final" | "internal";
export interface DeliverableDeclaration {
  key: string;
  nodeId: string;
  index: number;
  name: string;
  type: string;
  storage: DeliverableStorage | null;
  location: string;
  purpose: DeliverablePurpose | null;
  required: boolean | null;
}
export type DeliverableDetails = Record<string, { status: "loading" | "error" | "ready"; node?: NodeRun; error?: string }>;
export type DeliverableState = "expected" | "loading" | "read-error" | "recorded" | "recorded-shared" | "generated" | "generation-failed" | "missing" | "not-applicable" | "unknown";
export interface DeliverableMaterialization {
  runId: string;
  nodeRunId: string;
  attempt: number;
  resultAction: "write-design-documents";
  documentKind: "prd" | "lld" | "ui" | "db";
  documents: Array<{ path?: string; hash?: string; mode?: string; modelId?: string; title?: string; tableName?: string; state?: string }>;
  receipt: { readBack?: boolean; storage?: string };
  notApplicable: unknown;
}
export interface DeliverableManifestEntry extends DeliverableDeclaration {
  sourceTitle: string;
  legacy: boolean;
  state: DeliverableState;
  actualLocation?: string;
  reason?: string;
  attempt?: number;
  nodeRunId?: string;
}

export const deliverableStorageLabels: Record<DeliverableStorage, string> = {
  session: "会话结果", file: "项目文件", managed: "运行受管产物", database: "平台数据库",
};
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === "string" ? value : "";
const storage = (value: unknown): DeliverableStorage | null => value === "session" || value === "file" || value === "managed" || value === "database" ? value : null;
const purpose = (value: unknown): DeliverablePurpose | null => value === "final" || value === "internal" ? value : null;

export function readDeliverables(node: FlowNode): DeliverableDeclaration[] {
  const value: unknown = node.config.deliverables;
  return Array.isArray(value) ? value.map((entry: unknown, index) => {
    const item = record(entry);
    return {
      key: `${node.id}:${index}`, nodeId: node.id, index,
      name: text(item.name), type: text(item.type), storage: storage(item.storage), location: text(item.location),
      purpose: purpose(item.purpose), required: typeof item.required === "boolean" ? item.required : null,
    };
  }) : [];
}

const hasControlCharacter = (value: string) => /[\u0000-\u001f\u007f-\u009f]/.test(value);
const hasLocalPath = (value: string) => /[a-z]:[\\/]|\\\\|file:\/\/|(?:^|[^\p{L}\p{N}\p{M}_./\\~-])\/(?!\/)/iu.test(value) || value.split(/[\s"'()（）`]+/u).some(word => /^(?:[\\/~]|[a-z]:|file:\/\/)/i.test(word));

export function isDeliverableRelativePath(value: string): boolean {
  const location = value.trim();
  return !!location && !hasLocalPath(location) && !location.split(/[\\/]/).includes("..") && !location.split(/[\\/]/)[0].includes(":") && !hasControlCharacter(location);
}

export function validateDeliverables(definition: FlowDefinition): ValidationIssue[] {
  return definition.nodes.flatMap(node => {
    const value: unknown = node.config.deliverables;
    if (value === undefined) return [];
    if (!Array.isArray(value)) return [{ code: "deliverables_invalid", focus: node.id, message: "交付物声明必须是列表，请核对该节点配置。" }];
    const countIssues: ValidationIssue[] = value.length > 100 ? [{ code: "deliverables_count", focus: node.id, message: "单个节点交付物声明不能超过100项。" }] : [];
    const targets = new Set<string>();
    return [...countIssues, ...readDeliverables(node).flatMap(item => {
      const issues: ValidationIssue[] = [];
      const add = (code: string, message: string) => issues.push({ code, focus: node.id, message: `交付物 ${item.index + 1}：${message}` });
      if (!item.name.trim() || !item.type.trim() || !item.location.trim()) add("deliverable_required", "请填写名称、类型和目标位置。");
      if (Array.from(item.name).length > 100 || Array.from(item.type).length > 100 || Array.from(item.location).length > 2000) add("deliverable_length", "名称与类型不能超过100字，目标位置不能超过2000字（含首尾空白）。");
      if (hasControlCharacter(item.location.trim()) || hasLocalPath(item.location.trim())) add("deliverable_local_path", "位置不能包含本机绝对路径或控制字符。");
      if (!item.storage) add("deliverable_storage", "请选择有效的存放方式。");
      if (item.storage && item.storage !== "session" && item.location.trim()) {
        const target = `${item.storage}:${item.location.trim().replace(/\\/g, "/")}`;
        if (targets.has(target)) add("deliverable_duplicate_target", "同一存放方式的目标位置不能重复；请合并声明或填写独立位置。");
        targets.add(target);
      }
      if (!item.purpose) add("deliverable_purpose", "请选择最终交付或内部中间产物。");
      if (item.required === null) add("deliverable_required_flag", "请明确是否为必需交付。");
      if ((item.storage === "file" || item.storage === "managed") && item.location.trim() && !isDeliverableRelativePath(item.location)) add("deliverable_location", "位置须为允许范围内的相对路径，不得使用绝对路径、向上越界或控制字符。");
      return issues;
    })];
  });
}

export function withTemplateDeliverableDefaults(definition: FlowDefinition): FlowDefinition {
  const templateRef: unknown = definition.nodes.find(node => node.type === "start")?.config.templateRef;
  if (!["refactor-assessment", "forward", "reverse"].includes(text(templateRef))) return definition;
  return { ...definition, nodes: definition.nodes.map(node => {
    if (Object.prototype.hasOwnProperty.call(node.config, "deliverables")) return node;
    let declaration: { name: string; type: string; storage: DeliverableStorage; location: string; purpose: "final"; required: boolean } | undefined;
    const session = (name: string) => ({ name, type: "报告", storage: "session" as const, location: `本次运行 → ${node.title} → 输出结果`, purpose: "final" as const, required: true });
    if (templateRef === "refactor-assessment" && node.id === "report") declaration = session("重构设计输入报告");
    else if (templateRef === "forward" && node.id === "verify") declaration = session("验证报告");
    else if (templateRef === "reverse" && node.config.resultAction === "write-design-documents") {
      const kind: unknown = node.config.documentKind;
      if (kind === "prd" || kind === "lld" || kind === "ui") declaration = { name: `${kind.toUpperCase()} 资料`, type: `${kind.toUpperCase()} 文档`, storage: "file", location: `docs/${kind.toUpperCase()}/`, purpose: "final", required: true };
      else if (kind === "db") declaration = { name: "数据模型", type: "库内模型", storage: "database", location: "应用模型库 → 当前项目 → 运行后按回执确认", purpose: "final", required: true };
    }
    return declaration ? { ...node, config: { ...node.config, deliverables: [declaration] } } : node;
  }) };
}

export function isDeliverableResultNode(node: FlowNode): boolean {
  return node.type === "end" || ["resultSummary", "report", "summary"].some(key => {
    const value: unknown = node.config[key];
    return value === true || typeof value === "string" && !!value.trim();
  }) || /(?:^|[-_])(report|summary|result)(?:$|[-_])/i.test(node.id);
}

export function currentDeliverableAttempts(run: RunDetail): Map<string, NodeRun> {
  const latest = new Map<string, NodeRun>();
  for (const node of run.nodes) {
    const previous = latest.get(node.nodeId);
    if (!previous || node.attempt > previous.attempt || node.attempt === previous.attempt && (node.startedAt ?? 0) >= (previous.startedAt ?? 0)) latest.set(node.nodeId, node);
  }
  return latest;
}

export function isCurrentDeliverableDetail(attempt: NodeRun, detail: DeliverableDetails[string] | undefined): boolean {
  return detail?.status === "ready" && detail.node?.id === attempt.id && detail.node.nodeId === attempt.nodeId && detail.node.attempt === attempt.attempt && detail.node.status === attempt.status && detail.node.endedAt === attempt.endedAt;
}

function evidence(attempt: NodeRun | undefined, details: DeliverableDetails) {
  if (!attempt) return { attempt, node: undefined, detail: undefined, complete: false };
  const detail = details[attempt.id];
  const actual = isCurrentDeliverableDetail(attempt, detail) ? detail?.node : undefined;
  const nonempty = !!text(attempt.output).trim() || Object.keys(record(attempt.artifact)).length > 0;
  return { attempt, node: actual ?? (nonempty ? attempt : undefined), detail, complete: !!actual };
}

function handoffPath(node: NodeRun | undefined): string {
  const path = text(record(record(node?.artifact).handoff).path).trim();
  return isDeliverableRelativePath(path) ? path : "";
}

function materialization(node: NodeRun, run: RunDetail): DeliverableMaterialization | null {
  const item = record(record(node.artifact).materialization);
  if (item.runId !== run.id || item.nodeRunId !== node.id || item.attempt !== node.attempt || item.resultAction !== "write-design-documents" || !["prd", "lld", "ui", "db"].includes(text(item.documentKind))) return null;
  const receipt = record(item.receipt);
  return {
    runId: run.id, nodeRunId: node.id, attempt: node.attempt, resultAction: "write-design-documents", documentKind: item.documentKind as DeliverableMaterialization["documentKind"],
    documents: Array.isArray(item.documents) ? item.documents.map((value: unknown) => {
      const row = record(value);
      return { path: text(row.path), hash: text(row.hash), mode: text(row.mode), modelId: text(row.modelId), title: text(row.title), tableName: text(row.tableName), state: text(row.state) };
    }) : [],
    receipt: { readBack: receipt.readBack === true, storage: text(receipt.storage) }, notApplicable: item.notApplicable,
  };
}
const samePath = (left: string, right: string) => left.trim().replace(/\\/g, "/") === right.trim().replace(/\\/g, "/");
function materializedDocuments(node: NodeRun, run: RunDetail) {
  const receipt = materialization(node, run);
  return { receipt, files: receipt?.documentKind !== "db" && receipt?.receipt.readBack ? receipt.documents.filter(row => isDeliverableRelativePath(row.path ?? "") && !!row.hash && ["created", "reused"].includes(row.mode ?? "")) : [], models: receipt?.documentKind === "db" && receipt.receipt.readBack && receipt.receipt.storage === "sqlite" ? receipt.documents.filter(row => !!row.modelId && !!row.title && row.state === "stored") : [] };
}

function projectEntry(declaration: DeliverableDeclaration, source: FlowNode, run: RunDetail | undefined, attempt: NodeRun | undefined, details: DeliverableDetails, siblingCount: number, duplicateTarget = false): DeliverableManifestEntry {
  const entry: DeliverableManifestEntry = { ...declaration, sourceTitle: source.title, legacy: false, state: run ? "unknown" : "expected", attempt: attempt?.attempt, nodeRunId: attempt?.id };
  if (!run) return entry;
  if (duplicateTarget) return { ...entry, reason: "多项声明共用同一目标，未逐项核实；实际产物单列" };
  const actual = evidence(attempt, details);
  if (actual.detail?.status === "loading") return { ...entry, state: "loading" };
  if (actual.detail?.status === "error") return { ...entry, state: "read-error", reason: actual.detail.error || "节点产物回执读取失败，生成状态未知。" };
  if (!actual.node || !attempt) return { ...entry, reason: attempt ? "节点详情尚未读取，不能由流程状态推断产物是否生成。" : "本次运行尚无该节点的尝试回执。" };
  const output = text(actual.node.output).trim();
  const path = handoffPath(actual.node);
  if (declaration.storage === "managed" && declaration.purpose === "final" && assessmentReceipt(run, actual.node)) {
    const location = assessmentLocation(run, actual.node);
    if (location && (siblingCount === 1 || samePath(declaration.location, location))) return { ...entry, state: "generated", actualLocation: `运行受管产物 → ${location}`, reason: "宿主报告回执已按运行、节点尝试、版本和精确位置匹配并回读；评分不影响交付。" };
    if (!location) return { ...entry, state: "generation-failed", reason: "报告文件未生成或回执无效；完整正文已保留，可在输出结果重试保存，不重新分析。" };
  }
  if (declaration.storage === "session" && output) return { ...entry, state: siblingCount > 1 ? "recorded-shared" : "recorded", actualLocation: `本次运行 → ${source.title} → 输出结果`, reason: "本节点已归档实际输出；共用输出不证明每项交付内容完整，会话结果不因此自动写入文件。" };
  if (declaration.storage === "managed" && declaration.purpose === "internal" && path && (siblingCount === 1 || samePath(declaration.location, path))) return { ...entry, state: "generated", actualLocation: `运行受管产物 → ${path}`, reason: "来自本次节点尝试的 artifact.handoff.path 内部归档引用，不表示最终报告或项目目标文件已写入。" };
  const materialized = materializedDocuments(actual.node, run);
  const notApplicable = text(materialized.receipt?.notApplicable).trim();
  if (notApplicable && materialized.receipt?.documents.length === 0 && (declaration.storage === "database" && materialized.receipt.documentKind === "db" || declaration.storage === "file" && materialized.receipt.documentKind === "ui")) return { ...entry, state: "not-applicable", reason: notApplicable };
  if (declaration.storage === "file") {
    const file = materialized.files.find(row => samePath(row.path ?? "", declaration.location));
    if (file) return { ...entry, state: "generated", actualLocation: `项目根目录 → ${file.path}`, reason: "宿主物化回执已按本次运行、节点尝试和精确相对路径匹配并回读。" };
    const artifact = record(actual.node.artifact);
    const draft = text(artifact.path).trim();
    if (artifact.kind === "draft" && isDeliverableRelativePath(draft) && samePath(draft, declaration.location)) return { ...entry, state: "generated", actualLocation: `项目根目录 → ${draft}`, reason: "来自本次节点尝试的宿主新草稿引用，不覆盖原件。" };
  }
  if (declaration.storage === "database") {
    const model = materialized.models.find(row => declaration.location.trim() === row.modelId || declaration.location.trim() === `平台数据库 → ${row.title}（${row.modelId}）`);
    if (model) return { ...entry, state: "generated", actualLocation: `平台数据库 → ${model.title}（${model.modelId}）`, reason: "宿主登记回执已按本次运行、节点尝试和模型标识匹配，SQLite 回读为已存储。" };
  }
  if (actual.complete && attempt.status === "failed") return { ...entry, state: "generation-failed", reason: attempt.reason || actual.node.reason || "本次节点尝试执行失败；未取得对应交付物的有效回执。" };
  if (actual.complete && attempt.status === "succeeded" && !output && !Object.keys(record(actual.node.artifact)).length && declaration.storage !== "database") return { ...entry, state: "missing", reason: "该尝试已完成且完整详情未记录输出或产物。" };
  return { ...entry, reason: declaration.storage === "database" ? "尚无可核对的数据库实体登记回执；不能以预期实体定位代替实际位置。" : declaration.storage === "file" ? "尚无项目文件生成回执；会话输出或运行归档不能证明预期项目文件已生成。" : path ? "存在运行归档，但尚不能对应到此项交付声明。" : "尚无对应交付物的有效回执，实际位置未提供。" };
}

export function deliverableManifestEntries(definition: FlowDefinition, run?: RunDetail, details: DeliverableDetails = {}): DeliverableManifestEntry[] {
  const attempts = run ? currentDeliverableAttempts(run) : new Map<string, NodeRun>();
  return definition.nodes.flatMap(source => {
    const declarations = readDeliverables(source);
    const attempt = attempts.get(source.id);
    const rows = declarations.map(item => {
      const siblings = declarations.filter(sibling => sibling.storage === item.storage);
      const duplicateTarget = !!item.storage && item.storage !== "session" && !!item.location.trim() && siblings.filter(sibling => samePath(sibling.location, item.location)).length > 1;
      return projectEntry(item, source, run, attempt, details, siblings.length, duplicateTarget);
    });
    const claims = new Map<string, DeliverableManifestEntry[]>();
    for (const row of rows) {
      if (row.storage === "session" || row.state !== "generated" || !row.actualLocation) continue;
      const identity = row.actualLocation.trim().replace(/\\/g, "/");
      const matches = claims.get(identity) ?? [];
      matches.push(row);
      claims.set(identity, matches);
    }
    for (const matches of claims.values()) {
      if (matches.length < 2) continue;
      for (const row of matches) {
        row.state = "unknown";
        row.actualLocation = undefined;
        row.reason = "多项声明共用同一目标，未逐项核实；实际产物单列";
      }
    }
    if (!run || !attempt || ["start", "end", "human", "branch"].includes(source.type)) return rows;
    const actual = evidence(attempt, details);
    if (!actual.node) return rows;
    const name = text(actual.node.config.outputLabel).trim() || text(source.config.outputLabel).trim() || `${source.title} · 输出结果`;
    const base: DeliverableDeclaration = { key: `${source.id}:actual-output`, nodeId: source.id, index: -1, name, type: "会话结果", storage: "session", location: "", purpose: "final", required: null };
    const fromActual = (item: DeliverableDeclaration, location: string, reason: string): DeliverableManifestEntry => ({ ...item, sourceTitle: source.title, legacy: !declarations.length, state: actual.detail?.status === "error" ? "read-error" : actual.detail?.status === "loading" ? "loading" : "generated", actualLocation: actual.detail?.status === "error" || actual.detail?.status === "loading" ? undefined : location, reason: actual.detail?.status === "error" ? actual.detail.error || "读取失败，生成状态未知。" : reason, attempt: attempt.attempt, nodeRunId: attempt.id });
    const materialized = materializedDocuments(actual.node, run);
    const notApplicable = text(materialized.receipt?.notApplicable).trim();
    if (!declarations.length && notApplicable && materialized.receipt?.documents.length === 0 && ["ui", "db"].includes(materialized.receipt.documentKind)) rows.push({ ...fromActual({ ...base, key: `${source.id}:actual-not-applicable`, type: materialized.receipt.documentKind === "db" ? "库内模型" : "UI 文档", storage: materialized.receipt.documentKind === "db" ? "database" : "file" }, "", notApplicable), state: actual.detail?.status === "loading" ? "loading" : actual.detail?.status === "error" ? "read-error" : "not-applicable" });
    for (const [index, file] of materialized.files.entries()) {
      if (!rows.some(row => row.storage === "file" && row.state === "generated" && (samePath(row.location, file.path ?? "") || row.actualLocation === `项目根目录 → ${file.path}`))) rows.push(fromActual({ ...base, key: `${source.id}:actual-file:${index}`, name: file.path?.split(/[\\/]/).pop() || name, type: `${materialized.receipt?.documentKind.toUpperCase()} 文档`, storage: "file" }, `项目根目录 → ${file.path}`, "来自宿主身份匹配且已回读的物化回执；此实际条目未对应到交付声明，不补造预期位置。"));
    }
    for (const [index, model] of materialized.models.entries()) {
      const location = `平台数据库 → ${model.title}（${model.modelId}）`;
      if (!rows.some(row => row.storage === "database" && row.state === "generated" && row.actualLocation === location)) rows.push(fromActual({ ...base, key: `${source.id}:actual-model:${index}`, name: model.title || name, type: "库内模型", storage: "database" }, location, "来自宿主身份匹配且已回读的 SQLite 模型回执；不按声明顺序分配模型，不补造预期位置。"));
    }
    if (!declarations.length && text(actual.node.output).trim()) rows.push({ ...projectEntry(base, source, run, attempt, details, 1), legacy: true });
    const path = handoffPath(actual.node);
    if (path && !rows.some(row => row.storage === "managed" && row.state === "generated")) rows.push({ ...projectEntry({ ...base, key: `${source.id}:actual-handoff`, name: `${name} · 运行归档`, type: "受管归档", storage: "managed", purpose: "internal" }, source, run, attempt, details, 1), legacy: !declarations.length });
    const artifact = record(actual.node.artifact);
    const draft = text(artifact.path).trim();
    if (artifact.kind === "draft" && isDeliverableRelativePath(draft) && !rows.some(row => row.storage === "file" && row.state === "generated" && (samePath(row.location, draft) || row.actualLocation === `项目根目录 → ${draft}`))) rows.push(fromActual({ ...base, key: `${source.id}:actual-draft`, name: draft.split(/[\\/]/).pop() || name, type: "Markdown 草稿", storage: "file" }, `项目根目录 → ${draft}`, "来自本次节点尝试的宿主新草稿引用；没有对应声明，不补造预期位置。"));
    if (!rows.length && Object.keys(artifact).length) rows.push({ ...projectEntry({ ...base, key: `${source.id}:actual-artifact`, name: `${name} · 产物记录`, type: text(artifact.kind) || "归档记录", storage: null }, source, run, attempt, details, 0), legacy: true });
    return rows;
  });
}
