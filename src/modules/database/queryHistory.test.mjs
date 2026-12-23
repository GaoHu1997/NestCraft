import test from "node:test";
import assert from "node:assert/strict";
import { addQueryHistory, MAX_QUERY_HISTORY, orderedQueryHistory, queryHistoryEntry, toggleQueryFavorite } from "./queryHistory.ts";

const entry = (id, at, favorite = false, ok = true) => ({
  id, sql: `select ${id};`, at, ok, rowCount: ok ? id : null, columnCount: ok ? 1 : null, error: ok ? "" : "失败", favorite,
});

test("new executions prepend and history is capped at 200 entries", () => {
  let history = [];
  for (let id = 1; id <= 201; id += 1) {
    history = addQueryHistory(history, queryHistoryEntry(id, `select ${id};`, id, { ok: true, rowCount: id, columnCount: 1 }));
  }
  assert.equal(history.length, MAX_QUERY_HISTORY);
  assert.equal(history[0].id, 201);
  assert.equal(history.at(-1).id, 2);
  assert.equal(history[0].favorite, false);
});

test("toggling favorite only changes the target entry and keeps order storage", () => {
  const history = [entry(1, 100), entry(2, 200)];
  const toggled = toggleQueryFavorite(history, 2);
  assert.equal(toggled.find(item => item.id === 2).favorite, true);
  assert.equal(toggled.find(item => item.id === 1).favorite, false);
  assert.equal(history.find(item => item.id === 2).favorite, false);
  assert.equal(toggleQueryFavorite(toggled, 2).find(item => item.id === 2).favorite, false);
});

test("ordered view puts favorites first and orders each group by recency", () => {
  const history = [entry(1, 100, true), entry(2, 300), entry(3, 200), entry(4, 400, true)];
  const ordered = orderedQueryHistory(history);
  assert.deepEqual(ordered.map(item => item.id), [4, 1, 2, 3]);
  assert.deepEqual(history.map(item => item.id), [1, 2, 3, 4]);
});

test("history entry records success and failure snapshots without mutating sql", () => {
  const ok = queryHistoryEntry(1, "SELECT 1;", 10, { ok: true, rowCount: 1, columnCount: 1 });
  const bad = queryHistoryEntry(2, "SELECT bad;", 11, { ok: false, error: "SQL 执行失败：bad table" });
  assert.equal(ok.ok, true);
  assert.equal(ok.rowCount, 1);
  assert.equal(ok.error, "");
  assert.equal(bad.ok, false);
  assert.equal(bad.rowCount, null);
  assert.equal(bad.error, "SQL 执行失败：bad table");
  assert.equal(bad.favorite, false);
});
