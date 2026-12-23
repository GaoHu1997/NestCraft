import test from "node:test";
import assert from "node:assert/strict";
import { resultViewToTsv } from "./resultCopy.ts";

test("copies column names and the supplied view rows as TSV", () => {
  assert.equal(resultViewToTsv(["id", "name"], [["1", "Ada"], ["2", "Lin"]]), "id\tname\n1\tAda\n2\tLin");
});

test("copies only headers for an empty filtered view", () => {
  assert.equal(resultViewToTsv(["id", "name"], []), "id\tname");
});

test("serializes NULL and quotes TSV control characters and quotes", () => {
  assert.equal(
    resultViewToTsv(["value", "note", "quote", "plain"], [[null, "a\tb", "a\"b", "a\r\nb"]]),
    'value\tnote\tquote\tplain\nNULL\t"a\tb"\t"a""b"\t"a\r\nb"',
  );
});

test("does not append an extra final newline", () => {
  assert.equal(resultViewToTsv(["id"], [["1"]]).endsWith("\n"), false);
});

test("matches the visible column count and fills missing cells", () => {
  assert.equal(resultViewToTsv(["id", "name"], [["1"], ["2", "Ada", "hidden"]]), "id\tname\n1\t\n2\tAda");
});
