import assert from "node:assert/strict";
import test from "node:test";
import { createFile, currentOfficeContent, getOfficeFile, officeSubscribe, saveDraft, saveOfficeFile } from "./office-model.ts";

test("提交表格草稿后，调用方的改动不污染草稿、原文或版本历史", () => {
  const project = "quality-sheet";
  const { id } = createFile(project, null, "台账.xlsx", "xlsx", "列名\n原文");
  const file = getOfficeFile(project, id);
  assert.equal(saveOfficeFile(project, id).version, 1);
  const incoming = structuredClone(file.content);
  incoming[1].rows[0][0] = "已编辑";
  assert.equal(saveDraft(project, id, incoming), true);
  incoming[1].rows[0][0] = "调用方稍后修改";
  assert.equal(currentOfficeContent(file)[1].rows[0][0], "已编辑");
  assert.equal(file.content[1].rows[0][0], "原文");
  assert.equal(saveOfficeFile(project, id).version, 2);
  assert.deepEqual(file.history.map(version => version.content[1].rows[0][0]), ["原文", "已编辑"]);
});

test("等值幻灯片不广播；恢复原文清草稿，首次保存仍产生版本", () => {
  const project = "quality-slides";
  const { id } = createFile(project, null, "演示.pptx", "pptx", "标题\n一条要点");
  const file = getOfficeFile(project, id);
  const initial = file.editGeneration;
  let notifications = 0;
  const unsubscribe = officeSubscribe(() => { notifications++; });
  try {
    assert.equal(saveDraft(project, id, file.draft), true);
    assert.equal(saveDraft(project, id, structuredClone(file.draft)), true);
    assert.equal(file.editGeneration, initial);
    assert.equal(notifications, 0);
    assert.notEqual(file.draft, null);
    assert.equal(saveOfficeFile(project, id).version, 1);
    const original = structuredClone(file.content);
    const edited = structuredClone(original);
    edited[0].pages[0].bullets.push("新增要点");
    assert.equal(saveDraft(project, id, edited), true);
    assert.equal(saveDraft(project, id, original), true);
    assert.equal(file.draft, null);
    assert.deepEqual(saveOfficeFile(project, id), { ok: true, version: 1, unchanged: true });
    assert.equal(notifications, 3);
  } finally {
    unsubscribe();
  }
});

test("空文本是有效草稿，重复清空不增加代次，恢复原文不产生新版本", () => {
  const project = "quality-text";
  const { id } = createFile(project, null, "说明.txt", "txt", "原文");
  const file = getOfficeFile(project, id);
  assert.equal(saveOfficeFile(project, id).version, 1);
  assert.equal(saveDraft(project, id, ""), true);
  assert.equal(currentOfficeContent(file), "");
  const generation = file.editGeneration;
  assert.equal(saveDraft(project, id, ""), true);
  assert.equal(file.editGeneration, generation);
  assert.equal(saveDraft(project, id, file.content), true);
  assert.equal(file.draft, null);
  assert.deepEqual(saveOfficeFile(project, id), { ok: true, version: 1, unchanged: true });
});
