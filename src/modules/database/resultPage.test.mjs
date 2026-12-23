import test from "node:test";
import assert from "node:assert/strict";
import { clampResultPage, pageResultRows, RESULT_PAGE_SIZE, resultPageCount } from "./resultPage.ts";
import { beginQueryTab, createQueryTab, replaceQueryTab, settleQueryTab } from "./queryTabs.ts";

test("page count handles empty, exact multiples and remainders", () => {
  assert.equal(resultPageCount(0), 1);
  assert.equal(resultPageCount(1), 1);
  assert.equal(resultPageCount(RESULT_PAGE_SIZE), 1);
  assert.equal(resultPageCount(RESULT_PAGE_SIZE + 1), 2);
  assert.equal(resultPageCount(250), 3);
  assert.equal(resultPageCount(250, 50), 5);
});

test("page clamp keeps a page number inside the available range", () => {
  assert.equal(clampResultPage(0, 250), 1);
  assert.equal(clampResultPage(-3, 250), 1);
  assert.equal(clampResultPage(9, 250), 3);
  assert.equal(clampResultPage(2, 250), 2);
  assert.equal(clampResultPage(1.5, 250), 1);
  assert.equal(clampResultPage(5, 0), 1);
});

test("page rows slice only loaded rows without mutating input", () => {
  const rows = Array.from({ length: 250 }, (_, index) => index + 1);
  assert.deepEqual(pageResultRows(rows, 1).slice(0, 2), [1, 2]);
  assert.equal(pageResultRows(rows, 1).length, 100);
  assert.equal(pageResultRows(rows, 2).length, 100);
  const lastPage = pageResultRows(rows, 3);
  assert.equal(lastPage.length, 50);
  assert.equal(lastPage[0], 201);
  assert.equal(lastPage.at(-1), 250);
  assert.equal(rows.length, 250);
  assert.deepEqual(pageResultRows([], 1), []);
});

test("out of range pages clamp to the last non-empty page", () => {
  const rows = ["a", "b", "c"];
  assert.deepEqual(pageResultRows(rows, 9, 2), ["c"]);
  assert.deepEqual(pageResultRows(rows, -2, 2), ["a", "b"]);
});

test("query tabs keep page independently and reset on filter, sort or new result", () => {
  let tabs = [createQueryTab(1, "查询 1", "select 1;"), createQueryTab(2, "查询 2", "select 2;")];
  assert.deepEqual(tabs.map(tab => tab.resultPage), [1, 1]);
  tabs = replaceQueryTab(tabs, 1, { resultPage: 3 });
  assert.deepEqual(tabs.map(tab => tab.resultPage), [3, 1]);
  tabs = replaceQueryTab(tabs, 1, { resultFilter: "abc", resultPage: 1 });
  assert.equal(tabs[0].resultPage, 1);
  tabs = replaceQueryTab(tabs, 1, { resultSortColumn: 0, resultSortDirection: "desc", resultPage: 1 });
  assert.equal(tabs[0].resultPage, 1);
  tabs = replaceQueryTab(tabs, 0, { resultPage: 2 });
  tabs = beginQueryTab(tabs, 0, 7);
  tabs = settleQueryTab(tabs, 0, 7, { columns: ["id"], rows: [["1"]], truncated: false });
  assert.equal(tabs[0].resultPage, 1);
});
