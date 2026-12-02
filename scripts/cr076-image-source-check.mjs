/**
 * BUG-007 单元检查：会话正文图片地址解析。
 *
 * 覆盖：渲染层百分号编码还原、绝对路径判定、相对路径拼项目根、
 * 协议地址直通、失败占位回退路径。
 *
 * 用法：node scripts/cr076-image-source-check.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { transformSync } from "esbuild";

const sourcePath = "src/modules/chat/imageSource.ts";
const source = fs.readFileSync(sourcePath, "utf8");
const compiled = transformSync(source, {
  loader: "ts",
  format: "esm",
  target: "es2022",
});
const p = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`,
);

let passed = 0;
const check = (title, fn) => {
  fn();
  passed++;
  console.log(`PASS ${title}`);
};

const ROOT = "\\\\?\\D:\\unzip\\NestCraft\\data\\examples\\v2\\work\\nestcraft-intro";

check("渲染层百分号编码的盘符路径还原为绝对路径", () => {
  assert.equal(
    p.resolveImgPath("D:%5Cunzip%5CNestCraft%5Cdata%5Cgenerated-images%5Ca.png"),
    "D:\\unzip\\NestCraft\\data\\generated-images\\a.png",
  );
  assert.equal(
    p.resolveImgPath("D:%5Cunzip%5CNestCraft%5Cdata%5Cgenerated-images%5Ca.png", ROOT),
    "D:\\unzip\\NestCraft\\data\\generated-images\\a.png",
  );
});

check("中文名百分号编码还原后仍是同一绝对路径", () => {
  const encoded =
    "D:%5Cunzip%5CNestCraft%5Cdata%5Cgenerated-images%5C%E4%B8%AD%E6%96%87-%E5%9B%BE.png";
  assert.equal(
    p.resolveImgPath(encoded),
    "D:\\unzip\\NestCraft\\data\\generated-images\\中文-图.png",
  );
});

check("未编码的盘符绝对路径原样保留", () => {
  assert.equal(
    p.resolveImgPath("D:\\unzip\\NestCraft\\a.png", ROOT),
    "D:\\unzip\\NestCraft\\a.png",
  );
  assert.equal(
    p.resolveImgPath("D:/unzip/NestCraft/a.png", ROOT),
    "D:/unzip/NestCraft/a.png",
  );
});

check("Unix 绝对路径不拼项目根", () => {
  assert.equal(p.resolveImgPath("/abs/unix/a.png", ROOT), "/abs/unix/a.png");
});

check("相对路径拼到项目根且不误判为绝对路径", () => {
  assert.equal(
    p.resolveImgPath("sub%20dir/a.png", ROOT),
    `${ROOT}/sub dir/a.png`,
  );
  assert.equal(
    p.resolveImgPath("sub/a.png", ROOT),
    `${ROOT}/sub/a.png`,
  );
});

check("协议地址原样返回，不受项目根影响", () => {
  for (const url of [
    "http://example.com/a.png",
    "https://example.com/a.png",
    "data:image/png;base64,AAA",
    "blob:http://localhost/abc",
    "asset://localhost/x.png",
  ]) {
    assert.equal(p.resolveImgPath(url, ROOT), url);
  }
});

check("无项目根时相对路径保持相对", () => {
  assert.equal(p.resolveImgPath("sub/a.png"), "sub/a.png");
});

check("非法百分号编码不抛出，原样返回", () => {
  assert.equal(p.resolveImgPath("D:%E0%A4%A"), "D:%E0%A4%A");
  assert.equal(p.decodeImgSrc("D:%E0%A4%A"), "D:%E0%A4%A");
});

check("失败占位回退：原始为空时用解码后的地址", () => {
  assert.equal(p.imgFallbackPath("", "D:\\a\\b.png"), "D:\\a\\b.png");
  assert.equal(p.imgFallbackPath("D:%5Ca%5Cb.png", "ignored"), "D:%5Ca%5Cb.png");
});

console.log(`\n${passed} 项通过`);
