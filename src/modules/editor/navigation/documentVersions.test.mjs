import test from "node:test";
import assert from "node:assert/strict";
import {
  currentLspDocumentVersion,
  nextLspDocumentVersion,
} from "./documentVersions.ts";

test("navigation uses the latest version already sent for the open document", () => {
  const root = `file:///version-test-${Date.now()}`;
  const path = `${root}/Main.java`;

  assert.equal(currentLspDocumentVersion(root, path), 1);
  assert.equal(nextLspDocumentVersion(root, path), 1);
  assert.equal(nextLspDocumentVersion(root, path), 2);
  assert.equal(currentLspDocumentVersion(root, path), 2);
  assert.equal(nextLspDocumentVersion(root, path), 3);
  assert.equal(currentLspDocumentVersion(root, path), 3);
});

test("closing a document sends its last version then resets its next open", () => {
  const root = `file:///version-close-test-${Date.now()}`;
  const path = `${root}/Main.java`;

  assert.equal(nextLspDocumentVersion(root, path), 1);
  assert.equal(nextLspDocumentVersion(root, path), 2);
  assert.equal(nextLspDocumentVersion(root, path, true), 2);
  assert.equal(currentLspDocumentVersion(root, path), 1);
  assert.equal(nextLspDocumentVersion(root, path), 1);
});
