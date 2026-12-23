import test from "node:test";
import assert from "node:assert/strict";
import { resultSetAt, resultSetsOf } from "./resultSets.ts";

const primary = { columns: ["id"], rows: [["1"]], truncated: false };
const second = { columns: ["total"], rows: [["2"]], truncated: true };

test("single result keeps primary shape only", () => {
  assert.deepEqual(resultSetsOf(primary), [primary]);
});

test("extra result sets follow the primary set in order", () => {
  const sets = resultSetsOf({ ...primary, extraResultSets: [second] });
  assert.deepEqual(sets.map(set => set.columns[0]), ["id", "total"]);
  assert.equal(sets[1].truncated, true);
  assert.equal(resultSetsOf(primary).length, 1);
});

test("result set index clamps to available sets and tolerates invalid values", () => {
  const result = { ...primary, extraResultSets: [second] };
  assert.equal(resultSetAt(result, 1).columns[0], "total");
  assert.equal(resultSetAt(result, 9).columns[0], "total");
  assert.equal(resultSetAt(result, -1).columns[0], "id");
  assert.equal(resultSetAt(result, 0.5).columns[0], "id");
  assert.equal(resultSetAt(primary, 3).columns[0], "id");
});
