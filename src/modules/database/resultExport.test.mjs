import test from "node:test";
import assert from "node:assert/strict";
import { csvDownloadName, resultViewToCsv } from "./resultExport.ts";

test("exports CSV headers and rows with CRLF endings", () => {
  assert.equal(
    resultViewToCsv(["id", "name"], [["1", "Ada"], ["2", "Lin"]]),
    "id,name\r\n1,Ada\r\n2,Lin\r\n",
  );
});

test("quotes commas, quotes and line breaks per CSV", () => {
  assert.equal(
    resultViewToCsv(["value", "note"], [["a,b", 'say "hi"'], ["multi\nline", "cr\r"]],),
    'value,note\r\n"a,b","say ""hi"""\r\n"multi\nline","cr\r"\r\n',
  );
});

test("NULL becomes an empty field and missing cells align with visible columns", () => {
  assert.equal(resultViewToCsv(["id", "name"], [["1"], [null, "Ada", "hidden"]]), "id,name\r\n1,\r\n,Ada\r\n");
});

test("exports only headers when the view has zero rows", () => {
  assert.equal(resultViewToCsv(["id", "name"], []), "id,name\r\n");
});

test("download name is stable and filesystem-safe for a timestamp", () => {
  assert.equal(csvDownloadName(Date.UTC(2026, 11, 23, 12, 34, 56, 789)), "query-result-2026-12-23T12-34-56-789Z.csv");
  assert.equal(csvDownloadName(Date.UTC(2026, 11, 23, 12, 34, 56, 789), "table-preview"), "table-preview-2026-12-23T12-34-56-789Z.csv");
});
