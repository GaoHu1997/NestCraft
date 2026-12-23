import test from "node:test";
import assert from "node:assert/strict";
import { CSV_IMPORT_MAX_BYTES, CSV_PREVIEW_ROW_LIMIT, parseCsv, previewCsv } from "./csvImport.ts";

test("previews CSV headers and rows with quoted commas and escaped quotes", () => {
  const result = previewCsv('id,name\r\n1,"a,b"\r\n2,"say ""hi"""');
  assert.equal(result.ok, true);
  assert.deepEqual(result.preview.headers, ["id", "name"]);
  assert.deepEqual(result.preview.rows, [["1", "a,b"], ["2", 'say "hi"']]);
  assert.equal(result.preview.totalRows, 2);
  assert.equal(result.preview.truncated, false);
});

test("keeps newlines inside quoted fields and supports LF", () => {
  const result = previewCsv('id,note\n1,"line1\nline2"');
  assert.equal(result.ok, true);
  assert.deepEqual(result.preview.rows, [["1", "line1\nline2"]]);
});

test("generates column names when there is no header row", () => {
  const result = previewCsv("1,Ada\n2,Lin", false);
  assert.equal(result.ok, true);
  assert.deepEqual(result.preview.headers, ["列 1", "列 2"]);
  assert.deepEqual(result.preview.rows, [["1", "Ada"], ["2", "Lin"]]);
  assert.equal(result.preview.totalRows, 2);
});

test("normalizes blank header labels and pads missing cells to visible width", () => {
  const result = previewCsv("id,,note\n1,only\n2,b,c");
  assert.equal(result.ok, true);
  assert.deepEqual(result.preview.headers, ["id", "列 2", "note"]);
  assert.deepEqual(result.preview.rows, [["1", "only", ""], ["2", "b", "c"]]);
});

test("reports empty content and syntax errors as recoverable errors", () => {
  assert.deepEqual(previewCsv("   \n"), { ok: false, error: "没有可预览的 CSV 内容" });
  assert.deepEqual(previewCsv('id,name\n1,"oops'), { ok: false, error: "存在未闭合的引号，请检查 CSV 文本" });
  assert.deepEqual(previewCsv('id,name\n1,a"b'), { ok: false, error: "引号位置无效：字段内的双引号需用两个双引号转义" });
  assert.deepEqual(previewCsv('id,name\n1,"a"x'), { ok: false, error: "引号结束后存在多余字符" });
});

test("caps preview rows while reporting the total row count", () => {
  const lines = ["id,value", ...Array.from({ length: 150 }, (_, index) => `${index + 1},v${index + 1}`)];
  const result = previewCsv(lines.join("\n"));
  assert.equal(result.ok, true);
  assert.equal(result.preview.rows.length, CSV_PREVIEW_ROW_LIMIT);
  assert.equal(result.preview.totalRows, 150);
  assert.equal(result.preview.truncated, true);
  assert.equal(result.preview.rows.at(-1)[0], "100");
});

test("rejects oversized text, too many rows and too many columns", () => {
  assert.deepEqual(previewCsv("a".repeat(CSV_IMPORT_MAX_BYTES + 1)), { ok: false, error: "CSV 文本超过 1 MiB 预览上限" });
  const manyRows = ["id", ...Array.from({ length: 5_000 }, (_, index) => String(index))].join("\n");
  assert.deepEqual(previewCsv(manyRows), { ok: false, error: "CSV 超过 5,000 行上限" });
  const manyColumns = Array.from({ length: 257 }, (_, index) => `c${index}`).join(",");
  assert.deepEqual(previewCsv(manyColumns), { ok: false, error: "CSV 超过 256 列上限" });
});

test("parseCsv returns every data row instead of the preview row cap", () => {
  const lines = ["id,value", ...Array.from({ length: 150 }, (_, index) => `${index + 1},v${index + 1}`)];
  const result = parseCsv(lines.join("\n"));
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.headers, ["id", "value"]);
  assert.equal(result.data.rows.length, 150);
  assert.equal(result.data.rows.at(-1)[1], "v150");
});

test("parseCsv keeps recoverable error shape and header flag", () => {
  assert.deepEqual(parseCsv("   \n"), { ok: false, error: "没有可预览的 CSV 内容" });
  const noHeader = parseCsv("1,Ada\n2,Lin", false);
  assert.equal(noHeader.ok, true);
  assert.deepEqual(noHeader.data.headers, ["列 1", "列 2"]);
  assert.equal(noHeader.data.rows.length, 2);
});
