// CR-179 定向检查：只从平台工具回执抽取真实图片，不扫描目录、不推断正文。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const outDir = path.resolve("docs/tmp/cr179-tool-images");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "toolImages.mjs");
await esbuild.build({
  entryPoints: [path.resolve("src/modules/chat/toolImages.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  logLevel: "silent",
});
const { toolImageItems } = await import(`file://${outfile}?t=${Date.now()}`);

const checks = [];
const check = (name, fn) => {
  try {
    fn();
    checks.push({ name, ok: true });
  } catch (error) {
    checks.push({ name, ok: false, error: String(error && error.message || error) });
  }
};

check("generate_image 单图", () => {
  const raw = JSON.stringify({
    images: [{ artifactRef: "image-1", filePath: "D:\\data\\generated-images\\rose.png", mime: "image/png", width: 1254, height: 1254 }],
    summary: "已保存 1 张图片",
    generationCompleted: true,
  });
  const items = toolImageItems(raw, p => `asset://localhost/${encodeURIComponent(p)}`);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "rose.png");
  assert.ok(items[0].src.startsWith("asset://localhost/"));
});

check("generate_image 多图按顺序", () => {
  const raw = JSON.stringify({
    images: [
      { filePath: "/tmp/a.png", mime: "image/png" },
      { filePath: "/tmp/b.webp", mime: "image/webp" },
      { filePath: "/tmp/c.jpg", mime: "image/jpeg" },
    ],
  });
  assert.deepEqual(toolImageItems(raw).map(item => item.name), ["a.png", "b.webp", "c.jpg"]);
});

check("image_artifact_read 顶层 filePath", () => {
  const raw = JSON.stringify({ artifactRef: "image-2", filePath: "C:\\生成\\烈火玫瑰.png", mime: "image/png", verified: true });
  assert.equal(toolImageItems(raw).length, 1);
});

check("非图片 MIME 与路径不产生图卡", () => {
  assert.equal(toolImageItems(JSON.stringify({ filePath: "D:\\a.txt", mime: "text/plain" })).length, 0);
  assert.equal(toolImageItems(JSON.stringify({ filePath: "D:\\a.pdf" })).length, 0);
});

check("重复路径只保留一次", () => {
  const raw = JSON.stringify({ images: [{ filePath: "D:\\a.png" }, { filePath: "D:\\a.png" }] });
  assert.equal(toolImageItems(raw).length, 1);
});

check("非 JSON 与空值安全", () => {
  assert.equal(toolImageItems("not json").length, 0);
  assert.equal(toolImageItems("").length, 0);
  assert.equal(toolImageItems(null).length, 0);
});

check("summary 中的 Markdown 不作为图片源", () => {
  const raw = JSON.stringify({ summary: "![x](D:/data/a.png)" });
  assert.equal(toolImageItems(raw).length, 0);
});

const failed = checks.filter(item => !item.ok);
fs.writeFileSync(path.resolve("docs/Test/cr179-tool-images-results.json"), JSON.stringify({ checks, failed: failed.length, total: checks.length }, null, 2), "utf8");
if (failed.length) {
  for (const item of failed) console.error("FAIL:", item.name, item.error);
  process.exit(1);
}
console.log(`CR-179 tool image parsing: ${checks.length}/${checks.length} passed`);
