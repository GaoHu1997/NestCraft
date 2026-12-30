import test from "node:test";
import assert from "node:assert/strict";
import { analyzeSqlCompletion } from "./sqlCompletion.ts";

// 与 SqlEditor.ts 的 SQL_KEYWORDS / SQL_FUNCTIONS 保持一致（测试用精简关键字表，覆盖 ORDER BY / GROUP BY 等）。
const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "ALTER", "DROP",
  "TABLE", "VIEW", "INDEX", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "ON", "USING",
  "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "UNION", "UNION ALL", "AS", "AND", "OR", "NOT", "IN",
  "EXISTS", "BETWEEN", "LIKE", "IS", "NULL", "CASE", "WHEN", "THEN", "ELSE", "END", "DISTINCT", "ALL", "ASC",
  "DESC", "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN", "WITH", "RECURSIVE", "RETURNING", "IF", "BY",
];
const FUNCTIONS = ["COUNT", "SUM", "AVG", "MAX", "MIN", "ROUND", "NOW", "COALESCE"];

// 模拟 TiDB 连接下的真实元数据补全数据（schema db_a，mysql 方言，反引号标识符）。
const DATA = {
  orders: ["id", "order_no", "status", "owner_id", "created_at"],
  __tables__: ["orders"],
  __views__: [],
  __schemas__: ["db_a"],
  __meta__: {
    version: 1, schema: "db_a", dialect: "mysql",
    relations: { orders: { kind: "table", comment: "订单表", columns_known: true, name_parts: ["orders"] } },
    columns: {
      orders: {
        id: { type: "bigint", comment: "主键" },
        order_no: { type: "varchar(32)", comment: null },
        status: { type: "varchar(16)", comment: null },
        owner_id: { type: "bigint", comment: null },
        created_at: { type: "datetime", comment: null },
      },
    },
  },
};

function labelsFor(sql, data = DATA) {
  const result = analyzeSqlCompletion(sql, sql.length, data, KEYWORDS, FUNCTIONS, "db_a", "`");
  return (result?.options ?? []).map((option) => option.label);
}
function boostsFor(sql, data = DATA) {
  const result = analyzeSqlCompletion(sql, sql.length, data, KEYWORDS, FUNCTIONS, "db_a", "`");
  return new Map((result?.options ?? []).map((option) => [option.label, option.boost]));
}

test("BUG-077: FROM 表名后补全列表包含 ORDER BY，并在字段候选之前", () => {
  const labels = labelsFor("SELECT * FROM orders ");
  assert.ok(labels.includes("ORDER BY"), `expected ORDER BY in ${JSON.stringify(labels)}`);
  assert.ok(labels.includes("GROUP BY"));
  assert.ok(labels.indexOf("ORDER BY") < labels.indexOf("id"));
});

test("BUG-077: 输入 o / ord 后仍能看到 ORDER BY（含 WHERE 条件后与空条件位置、AND/OR 后）", () => {
  for (const sql of [
    "SELECT * FROM orders o",
    "SELECT * FROM orders ord",
    "SELECT * FROM orders WHERE id = 1 o",
    "SELECT * FROM orders WHERE o",
    "SELECT * FROM orders WHERE id = 1 AND o",
    "SELECT status FROM orders GROUP BY status o",
  ]) {
    const labels = labelsFor(sql);
    assert.ok(labels.includes("ORDER BY"), `${sql} → ${JSON.stringify(labels)}`);
  }
});

test("BUG-077: 无补全元数据（加载中/失败）时 FROM 表名后与空条件位置仍提供 ORDER BY", () => {
  for (const sql of ["SELECT * FROM orders ", "SELECT * FROM orders WHERE o", "SELECT * FROM orders WHERE id = 1 AND o"]) {
    const labels = labelsFor(sql, {});
    assert.ok(labels.includes("ORDER BY"), `${sql} → ${JSON.stringify(labels)}`);
  }
});

test("BUG-077: 输入 ORDER / GROUP 后优先提示 BY，输入 b 命中 BY，空格后可补 BY", () => {
  const afterOrder = labelsFor("SELECT * FROM orders ORDER ");
  assert.equal(afterOrder[0], "BY", `ORDER 后首个候选应为 BY：${JSON.stringify(afterOrder)}`);
  assert.ok(afterOrder.includes("ORDER BY"), "ORDER 后同时保留关键字候选（输入 o 可回到 ORDER BY）");
  const afterB = labelsFor("SELECT * FROM orders ORDER b");
  assert.equal(afterB[0], "BY", `ORDER b 首位候选应为 BY：${JSON.stringify(afterB)}`);
  assert.equal(labelsFor("SELECT * FROM orders GROUP b")[0], "BY");
  assert.ok(labelsFor("SELECT * FROM orders ORDER o").includes("ORDER BY"));
});

test("BUG-077: ORDER BY 之后仍按既有语义补全字段与 ASC/DESC/LIMIT/OFFSET", () => {
  const columns = labelsFor("SELECT * FROM orders ORDER BY ");
  for (const expected of ["status", "created_at"]) {
    assert.ok(columns.includes(expected), `ORDER BY 后应补全字段 ${expected}：${JSON.stringify(columns)}`);
  }
  const operators = labelsFor("SELECT * FROM orders ORDER BY id ");
  for (const expected of ["ASC", "DESC", "LIMIT", "OFFSET"]) {
    assert.ok(operators.includes(expected), `expected ${expected} in ${JSON.stringify(operators)}`);
  }
});

test("BUG-077: 语句起始保持既有语义，不把 ORDER BY 放在首位或加入开头列表", () => {
  const labels = labelsFor("");
  assert.equal(labels[0], "SELECT");
  assert.ok(!labels.includes("ORDER BY"));
});
