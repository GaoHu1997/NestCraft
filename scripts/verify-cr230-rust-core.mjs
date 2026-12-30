import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const folder = resolve("docs/tmp/cr230-rust-core"), sourceFolder = resolve("src-tauri/src/commands/orchestration");
await mkdir(join(folder, "src"), { recursive: true });
const read = name => readFile(join(sourceFolder, name), "utf8").then(text => text.replaceAll("\r\n", "\n"));
const report = await read("refactor_report.rs"), files = await read("files.rs"), tests = await read("refactor_report_tests.rs"), types = await read("types.rs");
const slice = (source, start, end) => { const begin = source.indexOf(start), finish = source.indexOf(end, begin); if (begin < 0 || finish < 0) throw new Error("源码锚点失效：" + start); return source.slice(begin, finish); };
const dimensionsStart = report.lastIndexOf("#[derive(Deserialize)]", report.indexOf("struct Dimensions"));
const core = slice(report, "const HEADINGS", "#[cfg(test)]") + report.match(/pub\(super\) const SCORE_CONTRACT[^\n]+/)[0] + "\n" + slice(report, "pub(super) fn applies", "pub(super) fn publish") + report.slice(dimensionsStart, report.indexOf("pub(super) fn record_score")) + report.slice(report.indexOf("fn can_supplement"));
const fileCore = slice(files, "fn link(", "fn text_extension(") + slice(files, "pub(super) fn ensure_directory(", "#[derive(Clone, Debug, Deserialize, Serialize)]");
const helpers = slice(tests, "fn spec(", "fn setup(") + slice(tests, "fn merge_output(", "#[test]");
const setup = [
  'fn setup()->((),RunDetail) {',
  ' let definition=definition();',
  ' let nodes:Vec<NodeRun>=definition.nodes.iter().map(|node|serde_json::from_value(json!({"id":format!("node-{}",node.id),"nodeId":node.id,"title":node.title,"type":node.kind,"status":"pending","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":[],"usage":{"inputTokens":null,"outputTokens":null,"cacheTokens":null,"cost":null},"config":node.config,"artifact":null,"review":null})).unwrap()).collect();',
  ' ((),serde_json::from_value(json!({"id":"fixture-run","projectId":"p","flowId":"flow","name":"隔离合成","versionId":"version","versionNo":1,"trigger":"manual","status":"running","completionLevel":"complete","plannedAt":null,"startedAt":1,"endedAt":null,"createdAt":1,"reason":null,"completed":0,"total":9,"tokens":null,"cost":null,"definition":definition,"nodes":nodes,"history":[],"events":[],"edges":{}})).unwrap())',
  '}',
].join("\n");
const selected = [];
for (const name of ["cr230_content_contract", "cr230_assemble_is", "cr230_invalid_merge", "cr230_file_roundtrip", "cr230_file_failure", "cr230_score_version", "cr230_supplement_requires"]) {
  const start = tests.lastIndexOf("#[test]", tests.indexOf("fn " + name)), end = tests.indexOf("#[test]", start + 1);
  if (start < 0) throw new Error("测试锚点缺失：" + name);
  selected.push(tests.slice(start, end < 0 ? tests.length : end));
}
const source = [
  '#![allow(dead_code,unused_imports)]',
  'mod types {', types, '}',
  'mod store { pub fn hash(text:impl AsRef<[u8]>)->String { use sha2::{Digest,Sha256}; format!("{:x}",Sha256::digest(text.as_ref())) } }',
  'mod files { use std::path::{Path,PathBuf,Component};', fileCore, '}',
  'mod report { use crate::{files,store,types::*};use serde::{Deserialize,Serialize};use serde_json::{json,Value};use std::{io::Write,path::Path};',
  core,
  '#[cfg(test)] mod tests { use super::*;', helpers, setup, ...selected, '}', '}',
].join("\n");
await writeFile(join(folder, "Cargo.toml"), '[package]\nname="cr230-rust-core"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\nsha2="0.10"\nuuid={version="1",features=["v4"]}\n');
await writeFile(join(folder, "src/lib.rs"), source);
const result = spawnSync("cargo", ["test", "--offline", "--manifest-path", join(folder, "Cargo.toml")], { encoding: "utf8", timeout: 180000, windowsHide: true, env: { ...process.env, CARGO_TARGET_DIR: join(folder, "target") } });
process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? "");
const evidence = { time: new Date().toISOString(), scope: "正式类型、报告组装／文件保存／评分解析／补充决策及7项原始测试的隔离运行；不覆盖Tauri、SQLite、调度器和模型", sourceHashes: Object.fromEntries([["refactor_report.rs", report], ["refactor_report_tests.rs", tests], ["types.rs", types], ["files.rs", files]].map(([name, body]) => [name, createHash("sha256").update(body).digest("hex")])), selectedTests: selected.length, status: result.status, error: result.error?.message, stdout: result.stdout, stderr: result.stderr };
await writeFile(resolve("docs/Test/cr230-rust-core-results.json"), JSON.stringify(evidence, null, 2));
if (result.error || result.status !== 0) process.exitCode = 1;
