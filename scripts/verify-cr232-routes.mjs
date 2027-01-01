// CR-232：运行正式 crate 的保存、出线路由与输入输出定向测试。
// 不启动 Tauri、真实模型、定时任务或业务数据。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const root = process.cwd();
const runner = path.resolve("scripts/run-cr136-rust-tests.ps1");
const targetDir = path.resolve("src-tauri/target");
const filters = [
  "commands::orchestration::designer_execution::tests",
  "commands::orchestration::flow::designer_routes::tests",
  "commands::orchestration::designer_io::tests",
];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const command = `& ${quote(runner)} -CargoTargetDir ${quote(targetDir)} -Filters @(${filters.map(quote).join(",")})`;
const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], {
  cwd: root,
  encoding: "utf8",
  timeout: 900000,
  windowsHide: true,
  maxBuffer: 20 * 1024 * 1024,
});
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");

const evidence = path.join(root, "docs/Test");
const logs = filters.map(filter => {
  const name = filter.replace(/[^a-zA-Z0-9-]/g, "");
  const file = path.join(evidence, `cr136-cli-${name}-regression.log`);
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const summary = text.match(/test result: ([^\r\n]+)/)?.[1] ?? "未生成测试摘要";
  return { filter, file: path.relative(root, file).replaceAll("\\", "/"), summary };
});
const sources = [
  "src-tauri/src/commands/orchestration/designer_routes.rs",
  "src-tauri/src/commands/orchestration/designer_execution.rs",
  "src-tauri/src/commands/orchestration/designer_io.rs",
];
const record = {
  time: new Date().toISOString(),
  status: result.status,
  error: result.error?.message,
  scope: "正式 crate 的整图保存与激活、节点执行 I/O、JSON 类型校验、文档与分层记忆写入、评审输出适配和出线条件路由定向测试；隔离合成流程，不启动 Tauri/WebView2、真实 SQLite 业务库、真实模型或定时/业务运行。",
  logs,
  hashes: Object.fromEntries(sources.map(file => [
    file,
    createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex"),
  ])),
  stdout: result.stdout ?? "",
  stderr: result.stderr ?? "",
};
fs.mkdirSync(evidence, { recursive: true });
fs.writeFileSync(path.join(evidence, "cr232-routes-results.json"), JSON.stringify(record, null, 2));
if (result.status !== 0 || result.error) process.exitCode = 1;
