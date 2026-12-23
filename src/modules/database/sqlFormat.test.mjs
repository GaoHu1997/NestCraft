import test from "node:test";
import assert from "node:assert/strict";
import { formatSqlText } from "./sqlFormat.ts";

test("formats common SELECT keywords and comma/operator spacing", () => {
  assert.equal(
    formatSqlText("select id,name from projects where kind='code' and id>=1;"),
    "select id, name\nfrom projects\nwhere kind = 'code'\nand id >= 1;",
  );
});

test("does not rewrite whitespace inside quoted values", () => {
  assert.equal(formatSqlText("select 'a  b, c' as value from t;"), "select 'a  b, c' as value\nfrom t;");
});

test("empty input stays empty and nested query text remains executable text", () => {
  assert.equal(formatSqlText("  \n\t"), "");
  assert.equal(formatSqlText("select * from (select id from t) q;"), "select *\nfrom (select id\nfrom t) q;");
});
