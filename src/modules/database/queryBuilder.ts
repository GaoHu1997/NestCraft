/** 可视化 SELECT 构造：只使用真实表结构与字段白名单，不接收 SQL 表达式。 */
export type QueryDialect = "mysql" | "postgres" | "mssql" | "oracle";
export type QueryFilterOperator =
  | "=" | "<>" | ">" | ">=" | "<" | "<="
  | "LIKE" | "NOT LIKE" | "IN" | "NOT IN" | "IS NULL" | "IS NOT NULL";
export type QueryValueKind = "text" | "number" | "boolean";

export interface QueryFilter {
  column: string;
  operator: QueryFilterOperator;
  value: string;
  valueKind: QueryValueKind;
  join: "AND" | "OR";
}

export interface QueryOrder {
  column: string;
  descending: boolean;
}

export interface QuerySpec {
  columns: string[];
  filters: QueryFilter[];
  orderBy: QueryOrder[];
  limit: number;
}

export const MAX_QUERY_LIMIT = 100_000;
export const MAX_QUERY_FILTERS = 20;
export const FILTER_OPERATORS: QueryFilterOperator[] = [
  "=", "<>", ">", ">=", "<", "<=", "LIKE", "NOT LIKE", "IN", "NOT IN", "IS NULL", "IS NOT NULL",
];

/** 七类数据源到 SQL 方言的映射：Oracle 与达梦共用 Oracle 风格方言，人大金仓走 PostgreSQL 方言。 */
export function queryDialect(kind: string): QueryDialect {
  if (kind === "mysql" || kind === "tidb") return "mysql";
  if (kind === "postgresql" || kind === "kingbase") return "postgres";
  if (kind === "sqlserver") return "mssql";
  return "oracle";
}

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function identifier(dialect: QueryDialect, name: string): string {
  if (!name || /[\u0000-\u001f]/.test(name)) throw new Error("对象名称为空或包含控制字符。");
  if (dialect === "mysql") return `\`${name.replace(/`/g, "``")}\``;
  if (dialect === "mssql") return `[${name.replace(/\]/g, "]]")}]`;
  return `"${name.replace(/"/g, '""')}"`;
}

/** 文本字面量按方言转义，避免各库反斜杠转义模式差异带来的注入风险。 */
function textLiteral(dialect: QueryDialect, value: string): string {
  if (value.length > 8192 || value.includes("\0")) throw new Error("过滤值不能包含 NUL，且不能超过 8192 字符。");
  if (dialect === "mysql") {
    const hex = Array.from(new TextEncoder().encode(value), byte => byte.toString(16).padStart(2, "0")).join("");
    return `CONVERT(X'${hex}' USING utf8mb4)`;
  }
  const escaped = value.replace(/'/g, "''");
  if (dialect === "postgres") return `E'${escaped.replace(/\\/g, "\\\\")}'`;
  return `${dialect === "mssql" ? "N" : ""}'${escaped}'`;
}

function numberLiteral(value: string, column: string): string {
  const raw = value.trim();
  if (!NUMBER_PATTERN.test(raw) || !Number.isFinite(Number(raw))) throw new Error(`「${column}」的过滤值必须是有限数字。`);
  return raw;
}

function booleanLiteral(dialect: QueryDialect, value: string): string {
  const lowered = value.trim().toLowerCase();
  if (lowered !== "true" && lowered !== "false") throw new Error("布尔值请填写 true 或 false。");
  const truthy = lowered === "true";
  if (dialect === "oracle" || dialect === "mssql") return truthy ? "1" : "0";
  return truthy ? "TRUE" : "FALSE";
}

function valueLiteral(dialect: QueryDialect, value: string, valueKind: QueryValueKind, column: string): string {
  if (valueKind === "number") return numberLiteral(value, column);
  if (valueKind === "boolean") return booleanLiteral(dialect, value);
  if (valueKind === "text") return textLiteral(dialect, value);
  throw new Error("不支持的过滤值类型。");
}

export function buildSelectQuery(
  dialect: QueryDialect,
  table: { schema: string; name: string; columns: string[] },
  spec: QuerySpec,
): string {
  if (!["mysql", "postgres", "mssql", "oracle"].includes(dialect)) throw new Error("不支持的目标数据库方言。");
  if (!table.name || !table.name.trim()) throw new Error("请选择目标表。");
  if (!Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > MAX_QUERY_LIMIT) {
    throw new Error(`最大行数必须是 1–${MAX_QUERY_LIMIT} 的整数。`);
  }
  const known = new Set(table.columns);
  const column = (name: string) => {
    if (!known.has(name)) throw new Error(`字段「${name}」不在当前表结构中。`);
    return identifier(dialect, name);
  };
  if (!spec.columns.length) throw new Error("请至少选择一个输出字段。");
  if (new Set(spec.columns).size !== spec.columns.length) throw new Error("输出字段不能重复。");
  if (spec.filters.length > MAX_QUERY_FILTERS) throw new Error(`最多支持 ${MAX_QUERY_FILTERS} 个过滤条件。`);

  const expression = (filter: QueryFilter): string => {
    const field = column(filter.column);
    if (!FILTER_OPERATORS.includes(filter.operator)) throw new Error("不支持的过滤运算符。");
    if (filter.operator === "IS NULL" || filter.operator === "IS NOT NULL") return `${field} ${filter.operator}`;
    if (filter.operator === "IN" || filter.operator === "NOT IN") {
      const items = filter.value.split(",").map(item => item.trim()).filter(item => item.length > 0);
      if (!items.length) throw new Error(`「${filter.column}」的 ${filter.operator} 过滤请填写至少一个值（逗号分隔）。`);
      if (items.length > 500) throw new Error(`「${filter.column}」的 ${filter.operator} 列表最多 500 项。`);
      const literals = items.map(item => valueLiteral(dialect, item, filter.valueKind, filter.column));
      return `${field} ${filter.operator} (${literals.join(", ")})`;
    }
    if ((filter.operator === "LIKE" || filter.operator === "NOT LIKE") && filter.valueKind !== "text") {
      throw new Error("LIKE 过滤请使用文本值类型（% / _ 为通配符）。");
    }
    return `${field} ${filter.operator} ${valueLiteral(dialect, filter.value, filter.valueKind, filter.column)}`;
  };

  const whereParts = spec.filters.map((filter, index) => {
    if (index > 0 && filter.join !== "AND" && filter.join !== "OR") throw new Error("不支持的条件连接方式。");
    return (index > 0 ? `${filter.join} ` : "") + expression(filter);
  });

  const orderRules: QueryOrder[] = [];
  for (const rule of spec.orderBy) {
    column(rule.column);
    if (!orderRules.some(item => item.column === rule.column)) orderRules.push(rule);
  }

  const owner = table.schema ? `${identifier(dialect, table.schema)}.` : "";
  const top = dialect === "mssql" ? `TOP ${spec.limit} ` : "";
  let sql = `SELECT ${top}${spec.columns.map(column).join(", ")}\nFROM ${owner}${identifier(dialect, table.name)}`;
  if (whereParts.length) sql += `\nWHERE ${whereParts.join("\n  ")}`;
  if (orderRules.length) {
    sql += `\nORDER BY ${orderRules.map(rule => `${identifier(dialect, rule.column)} ${rule.descending ? "DESC" : "ASC"}`).join(", ")}`;
  }
  if (dialect === "mysql" || dialect === "postgres") sql += `\nLIMIT ${spec.limit}`;
  else if (dialect === "oracle") sql += `\nFETCH FIRST ${spec.limit} ROWS ONLY`;
  return sql;
}
