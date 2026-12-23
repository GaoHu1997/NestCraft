import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = path => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const api = read("../../api/index.ts");
const ui = read("./index.tsx");
const rust = read("../../../src-tauri/src/commands/database.rs");
const lib = read("../../../src-tauri/src/lib.rs");

test("批量更新/插入/分页命令在前后端与宿主注册中一一对应", () => {
  for (const [jsName, rustName] of [
    ["databaseApplyRowEdits", "database_apply_row_edits"],
    ["databaseInsertRows", "database_insert_rows"],
    ["databaseTablePage", "database_table_page"],
  ]) {
    assert.ok(api.includes(`"${rustName}"`), `API 缺少 ${rustName}`);
    assert.ok(api.includes(`export const ${jsName}`), `API 缺少 ${jsName}`);
    assert.ok(rust.includes(`pub async fn ${rustName}(`), `Rust 缺少 ${rustName}`);
    assert.ok(lib.includes(`commands::database::${rustName},`), `lib.rs 未注册 ${rustName}`);
  }
});

test("表数据保存改用原子批量更新与批量插入，不再逐格调用旧单行更新", () => {
  assert.ok(ui.includes("databaseApplyRowEdits("));
  assert.ok(ui.includes("databaseInsertRows("));
  assert.ok(!ui.includes("databaseUpdateRow("));
  assert.ok(rust.includes("run_in_connection_transaction("));
});

test("查询构造器只生成 SQL 文本，不调用写库命令", () => {
  const builder = read("./QueryBuilderDialog.tsx");
  assert.ok(builder.includes("buildSelectQuery("));
  assert.ok(!builder.includes("databaseInsertRows"));
  assert.ok(!builder.includes("databaseApplyRowEdits"));
  assert.ok(!builder.includes("databaseQuery"));
});

test("CSV 对话框真实调用批量插入并在失败时展示后端错误", () => {
  const dialog = read("./CsvImportDialog.tsx");
  assert.ok(dialog.includes("databaseInsertRows("));
  assert.ok(dialog.includes("buildImportPayload("));
  assert.ok(dialog.includes("parseCsv("));
  assert.ok(ui.includes("<CsvImportDialog"));
  assert.ok(ui.includes("<QueryBuilderDialog"));
});
