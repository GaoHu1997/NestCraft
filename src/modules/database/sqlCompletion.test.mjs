import test from "node:test";
import assert from "node:assert/strict";
import { acceptCompletion, completionCandidates, completionToken, SQL_COMPLETION_KEYWORDS } from "./sqlCompletion.ts";

test("completionToken extracts the identifier prefix before the caret", () => {
  assert.deepEqual(completionToken("select id from pro", 19), { start: 15, token: "pro" });
  assert.deepEqual(completionToken("select _id", 10), { start: 7, token: "_id" });
  assert.equal(completionToken("select id from pro", 0), null);
  assert.equal(completionToken("select 1 + ", 11), null);
});

test("completionCandidates prefers tables, then columns, then keywords and dedupes", () => {
  const items = completionCandidates("in", ["invoices", "IN"], ["index_no"], undefined, 12);
  assert.equal(items[0], "invoices");
  assert.equal(items[1], "IN");
  assert.equal(items[2], "index_no");
  assert.ok(items.includes("INSERT"));
  assert.equal(new Set(items.map(item => item.toLowerCase())).size, items.length);
  assert.equal(items.length, 7);
  assert.equal(completionCandidates("s", ["sales", "students", "suppliers", "services"], [], undefined, 3).length, 3);
});

test("completionCandidates still offers keywords with empty database context and no token gives none", () => {
  const items = completionCandidates("sel", [], []);
  assert.deepEqual(items, ["SELECT"]);
  assert.ok(SQL_COMPLETION_KEYWORDS.includes("ORDER BY"));
  assert.deepEqual(completionCandidates("", ["projects"], ["id"]), []);
  assert.deepEqual(completionCandidates("zzzz", ["projects"], ["id"]), []);
});

test("acceptCompletion replaces only the prefix token and preserves suffix", () => {
  const result = acceptCompletion("select * from pro where id = 1", 14, 17, "projects");
  assert.equal(result.sql, "select * from projects where id = 1");
  assert.equal(result.caret, 22);
  const keyword = acceptCompletion("sel id", 0, 3, "SELECT");
  assert.equal(keyword.sql, "SELECT id");
  assert.equal(keyword.caret, 6);
  assert.equal(acceptCompletion("from pro", 5, 8, "projects").sql, "from projects");
});
