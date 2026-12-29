import * as api from "@/api";

/** CR-216：数据库设计模型的只读投影。
 *  模型不再来自项目 `docs/DB/*.md` 文件，而是应用 SQLite 中的记录：一个模型就是一张数据表，
 *  名称为「中文名（表名）」，字段为结构化列表，Feature 关联来自 `design_model_feature`。
 *  本模块只消费宿主返回的数据，不写库、不解析文件、不推断界面之外的关系。 */

export interface DesignModel {
  /** 稳定身份：DB-<键>；同一项目内唯一。 */
  id: string;
  /** 稳定模型键（宿主由稳定业务键派生，不随运行变化）。 */
  modelKey: string;
  /** 展示名称：中文名（表名）。 */
  title: string;
  /** 中文名。 */
  chineseName: string;
  /** 物理表名（模型名后缀，一表一模型）。 */
  tableName: string;
  /** 用途说明，可为空。 */
  description: string;
  /** 字段结构（序号、字段名、中文名、类型、是否必填、备注）。 */
  fields: api.DesignModelField[];
  /** 显式关联的 Feature 编号；同一张表可挂多个特性，未关联则进入「未关联模型」。 */
  featureIds: string[];
  /** 展示用来源说明（不是文件路径）。 */
  source: string;
  createdAt: string;
  updatedAt: string;
}

function toModel(item: api.DesignModelItem): DesignModel {
  const chineseName = item.chineseName ?? "";
  const tableName = item.tableName ?? "";
  const title = item.title || (chineseName && tableName ? `${chineseName}（${tableName}）` : chineseName || tableName || item.id);
  return {
    id: item.id,
    modelKey: item.modelKey ?? "",
    title,
    chineseName,
    tableName,
    description: item.description ?? "",
    fields: Array.isArray(item.fields) ? item.fields : [],
    featureIds: Array.isArray(item.featureIds) ? item.featureIds : [],
    source: `设计模型库 · 表 ${tableName || "未登记"}`,
    createdAt: item.createdAt ?? "",
    updatedAt: item.updatedAt ?? "",
  };
}

const inFlight = new Map<string, Promise<DesignModel[]>>();
/** 同一项目只合并在途请求，完成后清除；刷新会重新读取数据库。失败由调用方显示。 */
export function readDesignModels(projectId: string): Promise<DesignModel[]> {
  const key = projectId.trim().toLowerCase();
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = api.designModelList(projectId)
    .then(result => {
      if (!result || !Array.isArray(result.items)) throw new Error("设计模型查询结果无效");
      return result.items.map(toModel);
    })
    .finally(() => { if (inFlight.get(key) === request) inFlight.delete(key); });
  inFlight.set(key, request);
  return request;
}

/** CR-216：Feature 显式关联的模型编号。模型与 Feature 的关联由数据库 `design_model_feature` 保存，
 *  不再解析 Feature 文档中的 DB 编号；兼容旧数据：既接受模型 id，也接受模型键。 */
export function resolveDeclaredModels(models: DesignModel[], relation: string): DesignModel[] {
  return models.filter(model => model.id === relation || model.modelKey === relation);
}

/** 从已加载的模型列表构造成 Feature → 关联模型编号 的映射（与导图输入同构）。 */
export function featureModelIdsFrom(models: DesignModel[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const model of models) for (const featureId of model.featureIds) (out[featureId] ??= []).push(model.id);
  return out;
}

/** 把结构化的表字段渲染为详情用 Markdown（只读展示，表格沿用既有 .req-model-table-scroll 样式）。 */
export function modelFieldsMarkdown(model: Pick<DesignModel, "fields">): string {
  const lines: string[] = [];
  if (!model.fields.length) return "";
  lines.push("| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |", "| --- | --- | --- | --- | --- | --- |");
  for (const field of [...model.fields].sort((a, b) => a.ordinal - b.ordinal)) {
    const cell = (value: string | boolean) => String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(`| ${field.ordinal} | ${cell(field.name)} | ${cell(field.chineseName)} | ${cell(field.type)} | ${field.required ? "是" : "否"} | ${cell(field.note)} |`);
  }
  return lines.join("\n");
}
