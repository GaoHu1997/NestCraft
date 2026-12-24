import { build } from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, closeSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const scopeCheckOnly = process.argv.includes("--check-scope");
const base = scopeCheckOnly ? "" : mkdtempSync(join(tmpdir(), "cr151-v5-live-"));
const flowVersion = process.env.CR151_FLOW_VERSION === "6" ? 6 : 5;
if (process.env.CR151_FLOW_VERSION && flowVersion !== 6) throw new Error("CR151_FLOW_VERSION 仅支持 6。v5 请直接运行旧入口。");
const projectRoot = join(base, "project");
const sourceMode = process.env.CR151_SOURCE_MODE ?? "fixture";
if (!["fixture", "workspace-code-only"].includes(sourceMode)) throw new Error("CR151_SOURCE_MODE 只能为 fixture 或 workspace-code-only。");
const workspaceRoot = resolve(".");
const fixtureRoot = resolve("docs/Test/cr151-effect/fixture");
const evidenceRoot = resolve(`docs/Test/cr151-effect/real-v${flowVersion}`);
const appExe = join(base, "agent-workbench.exe");
const sourceExe = resolve("src-tauri/target/debug/agent-workbench.exe");
const providerId = "prov-d4fbad9c37654865be95d7eefa597593";
const modelId = "tierflow_pro";
const relayDescriptorPath = join(base, "model-relay.json");
const relayUsagePath = join(base, "model-relay-usage.json");
const relayStopPath = join(base, "model-relay.stop");
const releaseSessionPath = join(base, "release-session.stop");
const holdSession = process.env.CR151_HOLD_SESSION === "1";
if (flowVersion >= 6 && holdSession) throw new Error("reverse@6 隔离验证不保留等待人工审核的会话。");
if (holdSession && sourceMode !== "fixture") throw new Error("保留会话仅适用于独立夹具。");
const relaySecretRef = "cr151-model-relay-ticket";
const isolatedDatabase = join(base, "data/db/workbench-smoke.db");
const isolatedCodexHome = join(base, "codex-home");
const isolatedUserProfile = join(base, "user-profile");
const verificationId = randomUUID();
const sessionStatePath = join(evidenceRoot, `session-${verificationId}`, "session-state.json");
const reverseExcludedDirs = new Set([
  ".git", ".hg", ".svn", "node_modules", "target", "dist", "dist-release", "build", "coverage", ".cache",
  ".nestcraft", ".vscode", ".idea", ".tmp", ".tmp-cr", "mockbin", "__pycache__", ".pytest_cache", ".next", ".nuxt",
  "docs", "test", "tests", "fixtures", "fixture", "__tests__", "spec", "specs", "screenshots",
]);
const commonExcludedDirPrefixes = new Set([
  ".git", ".hg", ".svn", "node_modules", "target", "dist", "dist-release", "build", "coverage", ".cache",
  ".nestcraft", ".vscode", ".idea", ".tmp", ".tmp-cr", "mockbin", "__pycache__", ".pytest_cache", ".next", ".nuxt",
]);
const sourceExtensions = new Set([
  "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte", "go", "py", "java", "kt", "kts", "swift",
  "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "sql", "sh", "ps1", "bat", "cmd", "toml", "yaml", "yml",
  "json", "jsonc", "css", "scss", "sass", "html", "htm", "xml", "gradle", "proto", "graphql", "gql",
]);
const skippedSourceFiles = new Set([
  "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "cargo.lock", "poetry.lock", "go.sum", "composer.lock", "bun.lockb", ".ds_store",
]);
const sensitiveSourceExtensions = new Set(["pem", "key", "p12", "pfx", "jks", "keystore", "der"]);
const sensitiveSourceDirectories = new Set([".git-credentials", ".ssh", "secrets", "credentials"]);
const scriptValidationPrefixes = new Set(["verify", "diagnose", "probe", "shot", "sim"]);
const scriptValidationTokens = new Set([
  "benchmark", "fixture", "fixtures", "harness", "regression", "test", "tests",
]);
const maxSourceFiles = 3000;
const maxSourceBytes = 128 * 1024 * 1024;
const maxSourceDepth = 24;
let selectedSourceFiles = [];
let selectedSourceExclusions = [];
let selectedSourceBytes = 0;
const sourceRelativePath = (root, absolute) => relative(root, absolute).replaceAll("\\", "/");
const sourceFileExclusion = (path) => {
  const lowerParts = path.toLowerCase().split("/");
  const name = lowerParts.at(-1) ?? "";
  const extension = name.lastIndexOf(".") > 0 ? name.slice(name.lastIndexOf(".") + 1) : "";
  if (sensitiveSourceExtensions.has(extension)
    || [".env", "secrets.json", "credentials", "credentials.json", "id_rsa", "id_ed25519", ".npmrc", ".pypirc"].includes(name)
    || name.startsWith(".env")) {
    return { rule: "reverse-sensitive-file-v1", reason: "敏感文件，仅登记路径，不读取内容" };
  }
  if (name.endsWith(".min.js") || name.endsWith(".map")) {
    return { rule: "reverse-generated-asset-v1", reason: "压缩或映射生成文件不单独作为产品行为证据" };
  }
  if (!sourceExtensions.has(extension)) return null;
  if (name.includes(".test.") || name.includes(".spec.") || name.startsWith("test_")
    || name.includes("_test.") || name.includes("_tests.")) {
    return { rule: "reverse-test-file-name-v1", reason: "测试源码不作为产品行为证据；测试断言可用于验证，但需回到实现源码" };
  }
  if (name.endsWith(".schema.json")) {
    return { rule: "reverse-generated-schema-v1", reason: "生成的序列化 schema 不单独视为用户可观察能力" };
  }
  const stem = name.slice(0, name.length - extension.length - 1);
  if (lowerParts[0] === "src" && lowerParts[1] === "smoke" && stem.endsWith("-suite")) {
    return { rule: "reverse-smoke-suite-v1", reason: "冒烟测试套件不作为产品行为证据" };
  }
  if (lowerParts[0] === "scripts") {
    if (lowerParts.some((part) => part.endsWith("-evidence"))) {
      return { rule: "reverse-script-evidence-v1", reason: "验证证据目录中的归档文件不参与产品取证" };
    }
    const tokens = stem.split(/[-_.]/);
    if (scriptValidationPrefixes.has(tokens[0]) || tokens.some((token) => scriptValidationTokens.has(token))) {
      return { rule: "reverse-script-validation-v1", reason: "scripts 中命名明确的验证、夹具、取证或生成检查脚本不作为产品行为" };
    }
  }
  if (lowerParts.slice(1, -1).includes("licenses") && name.includes("copyright") && extension === "html") {
    return { rule: "reverse-license-notice-v1", reason: "第三方版权声明页面不作为产品行为证据" };
  }
  return null;
};
const collectWorkspaceSourceFiles = (root) => {
  const paths = [];
  const excludedSources = [];
  let totalBytes = 0;
  const visit = (directory, depth) => {
    if (depth >= maxSourceDepth) return;
    for (const name of readdirSync(directory).sort()) {
      const absolute = join(directory, name);
      const details = lstatSync(absolute);
      if (details.isSymbolicLink()) continue;
      const path = sourceRelativePath(root, absolute);
      const lowerName = name.toLowerCase();
      if (details.isDirectory()) {
        if (sensitiveSourceDirectories.has(lowerName) || lowerName.startsWith(".env")) {
          excludedSources.push({ path, rule: "reverse-sensitive-directory-v1", reason: "敏感目录，仅登记路径，不遍历内容" });
          continue;
        }
        if (reverseExcludedDirs.has(lowerName)
          || [...commonExcludedDirPrefixes].some((excluded) => lowerName.startsWith(`${excluded}-`))) continue;
        visit(absolute, depth + 1);
      } else if (details.isFile()) {
        const exclusion = sourceFileExclusion(path);
        if (exclusion) {
          excludedSources.push({ path, rule: exclusion.rule, reason: exclusion.reason });
          continue;
        }
        const extension = lowerName.lastIndexOf(".") > 0 ? lowerName.slice(lowerName.lastIndexOf(".") + 1) : "";
        if (!sourceExtensions.has(extension) || skippedSourceFiles.has(lowerName) || hasBinaryPrefix(absolute)) continue;
        if (paths.length >= maxSourceFiles) {
          throw new Error(`当前源码清单超过宿主上限 ${maxSourceFiles} 个文件；拒绝静默截断。`);
        }
        if (totalBytes + details.size > maxSourceBytes) {
          throw new Error(`当前源码清单超过宿主上限 ${maxSourceBytes} 字节；拒绝静默截断。`);
        }
        totalBytes += details.size;
        paths.push(path);
      }
    }
  };
  visit(root, 0);
  selectedSourceBytes = totalBytes;
  selectedSourceExclusions = excludedSources.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return paths.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
};
const hasBinaryPrefix = (path) => {
  const descriptor = openSync(path, "r");
  const prefix = Buffer.alloc(8192);
  try {
    const count = readSync(descriptor, prefix, 0, prefix.length, 0);
    return prefix.subarray(0, count).includes(0);
  } finally {
    closeSync(descriptor);
  }
};
const summarizeExclusions = (rows) => Object.fromEntries([...new Set(rows.map((item) => item.rule))].sort()
  .map((rule) => [rule, rows.filter((item) => item.rule === rule).length]));
if (scopeCheckOnly) {
  for (const [path, expected] of [
    ["scripts/product-tool.ts", null], ["scripts/render-invoice.ts", null], ["scripts/credit-check.ts", null],
    ["scripts/cr151-product.sh", null], ["src/smoke/runner.ts", null], ["src/verify-document.ts", null],
    ["src-tauri/semantic/model/tokenizer.json", null], ["src-tauri/managed-runner-release/runner.js", null],
    ["scripts/cr055-editor-evidence/browser.js", "reverse-script-evidence-v1"],
    ["scripts/VERIFY-app.mjs", "reverse-script-validation-v1"],
    ["scripts/core-harness.tsx", "reverse-script-validation-v1"],
    ["src/smoke/ui-suite.ts", "reverse-smoke-suite-v1"],
    ["runner/licenses/Rust-COPYRIGHT-library.html", "reverse-license-notice-v1"],
    ["src/order.test.ts", "reverse-test-file-name-v1"], ["src/out.min.js", "reverse-generated-asset-v1"],
    [".env.local", "reverse-sensitive-file-v1"],
  ]) {
    if ((sourceFileExclusion(path)?.rule ?? null) !== expected) throw new Error(`排除规则与预期不符：${path}`);
  }
  const paths = collectWorkspaceSourceFiles(workspaceRoot);
  const included = new Set(paths);
  if (included.size !== paths.length || selectedSourceExclusions.some((row) => included.has(row.path) || !row.reason || !row.rule)) {
    throw new Error("源码清单与逐项排除记录重叠或缺少排除依据。");
  }
  console.log(JSON.stringify({ sourceFiles: paths.length, sourceBytes: selectedSourceBytes,
    excludedEntries: selectedSourceExclusions.length, exclusionsByRule: summarizeExclusions(selectedSourceExclusions) }));
  process.exit(0);
}
const copyWorkspaceSource = (source, target) => {
  selectedSourceFiles = collectWorkspaceSourceFiles(source);
  const frozenPaths = [...selectedSourceFiles];
  const frozenExclusions = structuredClone(selectedSourceExclusions);
  const frozenBytes = selectedSourceBytes;
  const sourceFilesBeforeCopy = snapshotSourceFiles(source, frozenPaths);
  let copiedSourceBytes = 0;
  for (const path of frozenPaths) {
    const from = join(source, path);
    const targetPath = join(target, path);
    const details = lstatSync(from);
    if (!details.isFile() || details.isSymbolicLink()) throw new Error(`源码副本拒绝特殊文件：${path}`);
    copiedSourceBytes += details.size;
    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(from, targetPath);
  }
  if (copiedSourceBytes !== frozenBytes || frozenPaths.length > maxSourceFiles || copiedSourceBytes > maxSourceBytes) {
    throw new Error("隔离副本源码清单超过限制或在冻结期间发生变化；拒绝启动模型运行。");
  }
  const copiedPaths = collectWorkspaceSourceFiles(target);
  const copiedExclusions = structuredClone(selectedSourceExclusions);
  const copiedIncludedBytes = selectedSourceBytes;
  const copiedFiles = snapshotSourceFiles(target, copiedPaths);
  const sourcePathsAfterCopy = collectWorkspaceSourceFiles(source);
  const sourceExclusionsAfterCopy = structuredClone(selectedSourceExclusions);
  const sourceBytesAfterCopy = selectedSourceBytes;
  const sourceFilesAfterCopy = snapshotSourceFiles(source, sourcePathsAfterCopy);
  assertSourcePathSet(frozenPaths, copiedPaths, "隔离副本");
  assertSourcePathSet(frozenPaths, sourcePathsAfterCopy, "工作区");
  if (copiedExclusions.length !== 0 || JSON.stringify(frozenExclusions) !== JSON.stringify(sourceExclusionsAfterCopy)) {
    throw new Error("隔离副本包含排除源码，或工作区逐文件排除清单在冻结期间发生变化；拒绝启动模型运行。");
  }
  assertSourceFileSnapshot(sourceFilesBeforeCopy, copiedFiles, "隔离副本");
  assertSourceFileSnapshot(sourceFilesBeforeCopy, sourceFilesAfterCopy, "工作区");
  if (copiedIncludedBytes !== frozenBytes || sourceBytesAfterCopy !== frozenBytes) {
    throw new Error("隔离副本、冻结前工作区和源文件大小不一致；拒绝启动模型运行。");
  }
  selectedSourceFiles = frozenPaths;
  selectedSourceExclusions = frozenExclusions;
  selectedSourceBytes = frozenBytes;
  writeFileSync(join(target, ".cr151-fixture"), "current-workspace-code-v1\n", { flag: "wx" });
  mkdirSync(join(target, "docs/Plan"), { recursive: true });
  return { paths: frozenPaths, bytes: frozenBytes, files: copiedFiles, excludedSources: frozenExclusions };
};
const hashSelectedSources = (root, paths) => Object.fromEntries(paths.map((path) => [path, hash(readFileSync(join(root, path)))]));
const snapshotSourceFiles = (root, paths) => paths.map((path) => {
  const bytes = readFileSync(join(root, path));
  return { path, sha256: hash(bytes), byteLength: bytes.length };
});
const assertSourcePathSet = (expected, actual, label) => {
  if (new Set(expected).size !== expected.length || new Set(actual).size !== actual.length
    || expected.length !== actual.length || expected.some((path, index) => path !== actual[index])) {
    throw new Error(`${label}源码路径集合与冻结清单不完全一致；拒绝启动模型运行。`);
  }
};
const assertSourceFileSnapshot = (expected, actual, label) => {
  if (expected.length !== actual.length || expected.some((file, index) => file.path !== actual[index]?.path
    || file.sha256 !== actual[index]?.sha256 || file.byteLength !== actual[index]?.byteLength)) {
    const changed = expected.find((file, index) => file.path !== actual[index]?.path
      || file.sha256 !== actual[index]?.sha256 || file.byteLength !== actual[index]?.byteLength)?.path ?? "文件清单";
    throw new Error(`${label}源码冻结文件与副本不一致：${changed}；拒绝启动模型运行。`);
  }
};
const environment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES(?:\(X86\))?|PUBLIC|USERNAME|USERDOMAIN|COMPUTERNAME|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|NUMBER_OF_PROCESSORS|OS)$/i.test(name))),
  APPDATA: join(base, "roaming"),
  LOCALAPPDATA: join(base, "local"),
  USERPROFILE: isolatedUserProfile,
  HOME: isolatedUserProfile,
  CODEX_HOME: isolatedCodexHome,
  TEMP: join(base, "temp"),
  TMP: join(base, "temp"),
  HOMEDRIVE: isolatedUserProfile.slice(0, 2),
  HOMEPATH: isolatedUserProfile.slice(2),
  TAURI_SMOKE: "1",
  SMOKE_KEEP_DB: "1",
  WEBVIEW2_USER_DATA_FOLDER: join(base, "webview2"),
};
for (const name of Object.keys(environment)) {
  if (/^(?:TAURI_SMOKE$|SMOKE_|WEBVIEW2_|NESTCRAFT_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|XAI_|GROK_|TIERFLOW_|AGENT_WORKBENCH_|CR151_)/i.test(name)) {
    delete environment[name];
  }
}
Object.assign(environment, {
  CODEX_HOME: isolatedCodexHome,
  TAURI_SMOKE: "1",
  SMOKE_KEEP_DB: "1",
  WEBVIEW2_USER_DATA_FOLDER: join(base, "webview2"),
  CR151_NATIVE_VALIDATION: "1",
});
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (read, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch {}
    await pause(300);
  }
  throw new Error(`等待超时：${label}`);
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const relayTableColumns = new Map([
  ["provider", ["id", "name", "protocol", "disabled", "createdAt", "updatedAt", "apiMode", "sortOrder", "headersJson", "fingerprintJson"]],
  ["provider_endpoint", ["id", "providerId", "protocol", "baseUrl", "enabled", "createdAt"]],
  ["model", ["id", "providerId", "modelId", "displayName", "text", "vision", "imageGen", "effortsJson", "defaultEffort", "contextWindow", "maxTokens", "createdAt", "sortOrder"]],
  ["provider_key", ["id", "providerId", "secretRef", "masked", "enabled", "protocol", "modelsJson", "createdAt", "scopeSource", "probedAt"]],
]);
const validateRelayDescriptor = (descriptor, expected, now = Date.now()) => {
  if (!descriptor || descriptor.schemaVersion !== 1 || descriptor.providerId !== expected.providerId
    || descriptor.modelId !== expected.modelId || typeof descriptor.token !== "string"
    || !/^[a-f0-9]{32}$/.test(descriptor.token) || descriptor.maxRequests !== 64
    || !Number.isSafeInteger(descriptor.expiresAt) || descriptor.expiresAt <= now
    || descriptor.expiresAt > now + 151 * 60 * 1000) {
    throw new Error("应用托管模型代理返回了无效或过期的调用描述符。");
  }
  let endpoint;
  try { endpoint = new URL(descriptor.baseUrl); } catch {
    throw new Error("应用托管模型代理未返回有效的本机调用地址。");
  }
  if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1"
    || !endpoint.port || Number(endpoint.port) < 1 || Number(endpoint.port) > 65535
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || endpoint.pathname !== "/v1") {
    throw new Error("应用托管模型代理地址不满足隔离调用边界。");
  }
  const baseUrl = endpoint.href.replace(/\/$/, "");
  if (!Array.isArray(descriptor.tables) || descriptor.tables.length !== relayTableColumns.size) {
    throw new Error("应用托管模型代理缺少唯一的隔离路由表。");
  }
  const tables = new Map();
  for (const entry of descriptor.tables) {
    if (!Array.isArray(entry) || entry.length !== 2 || !relayTableColumns.has(entry[0])
      || tables.has(entry[0]) || !Array.isArray(entry[1]) || entry[1].length !== 1) {
      throw new Error("应用托管模型代理返回了未获准的路由表或记录数。");
    }
    const row = entry[1][0];
    const columns = relayTableColumns.get(entry[0]);
    if (!row || typeof row !== "object" || Array.isArray(row)
      || Object.keys(row).length !== columns.length || columns.some((column) => !Object.hasOwn(row, column))) {
      throw new Error("应用托管模型代理返回了未获准的路由字段。");
    }
    tables.set(entry[0], row);
  }
  const provider = tables.get("provider");
  const routeEndpoint = tables.get("provider_endpoint");
  const model = tables.get("model");
  const key = tables.get("provider_key");
  let efforts;
  let scopedModels;
  try {
    efforts = JSON.parse(model.effortsJson);
    scopedModels = JSON.parse(key.modelsJson);
  } catch {
    throw new Error("应用托管模型代理返回了无效的模型范围或思考档位。");
  }
  const optionalPositiveInteger = (value) => value === null || (Number.isSafeInteger(value) && value > 0);
  const optionalText = (value) => value === null || (typeof value === "string" && value.length <= 512 && !/[\r\n\0]/.test(value));
  if (provider.id !== expected.providerId || provider.name !== "CR151 应用托管验证"
    || provider.protocol !== "openai" || provider.disabled !== 0 || provider.apiMode !== "Responses"
    || provider.sortOrder !== 0 || provider.headersJson !== null || provider.fingerprintJson !== null
    || !Number.isSafeInteger(provider.createdAt) || provider.createdAt < now - 5 * 60 * 1000
    || provider.createdAt > now + 30000 || provider.updatedAt !== provider.createdAt
    || routeEndpoint.id !== "cr151-model-relay-endpoint" || routeEndpoint.providerId !== expected.providerId
    || routeEndpoint.protocol !== "openai" || routeEndpoint.baseUrl !== baseUrl || routeEndpoint.enabled !== 1
    || routeEndpoint.createdAt !== provider.createdAt || model.id !== "cr151-model-relay-model"
    || model.providerId !== expected.providerId || model.modelId !== expected.modelId || model.displayName !== expected.modelId
    || model.text !== 1 || ![0, 1].includes(model.vision) || model.imageGen !== 0 || model.sortOrder !== 0
    || model.createdAt !== provider.createdAt || !optionalText(model.defaultEffort)
    || !optionalPositiveInteger(model.contextWindow) || !optionalPositiveInteger(model.maxTokens)
    || !efforts || typeof efforts !== "object" || Array.isArray(efforts)
    || Object.entries(efforts).some(([name, value]) => name.length > 128 || typeof value !== "string" || value.length > 512 || /[\r\n\0]/.test(`${name}${value}`))
    || key.id !== "cr151-model-relay-key" || key.providerId !== expected.providerId
    || key.secretRef !== relaySecretRef || key.masked !== "validation-only" || key.enabled !== 1 || key.protocol !== "Responses"
    || key.createdAt !== provider.createdAt || key.scopeSource !== null || key.probedAt !== null
    || !Array.isArray(scopedModels) || scopedModels.length !== 1 || scopedModels[0] !== expected.modelId) {
    throw new Error("应用托管模型代理的隔离路由与指定模型或限时票据边界不一致。");
  }
  return {
    providerId: expected.providerId,
    modelId: expected.modelId,
    baseUrl,
    token: descriptor.token,
    expiresAt: descriptor.expiresAt,
    maxRequests: descriptor.maxRequests,
    tables: [...relayTableColumns.keys()].map((name) => [name, [tables.get(name)]]),
  };
};
const seedModelRoute = (relayRoute) => {
  let database;
  try {
    database = new DatabaseSync(isolatedDatabase);
    database.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;");
    for (const [table, rows] of relayRoute.tables) {
      for (const row of rows) {
        const columns = relayTableColumns.get(table);
        database.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
          .run(...columns.map((column) => row[column] ?? null));
      }
    }
    database.exec("COMMIT;");
  } catch {
    throw new Error("隔离数据库模型路由准备失败；没有复制密钥值或原始数据库。");
  } finally {
    database?.close();
  }
  mkdirSync(join(base, "data/secrets"), { recursive: true });
  writeFileSync(join(base, "data/secrets/secrets.json"), JSON.stringify({ [relaySecretRef]: relayRoute.token }), { flag: "wx", mode: 0o600 });
  return { providerId: relayRoute.providerId, modelId: relayRoute.modelId };
};
const hashTree = (root) => {
  const entries = {};
  const visit = (directory) => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name);
      const info = statSync(absolute);
      if (info.isDirectory()) visit(absolute);
      else entries[relative(root, absolute).replaceAll("\\", "/")] = hash(readFileSync(absolute));
    }
  };
  visit(root);
  return Object.fromEntries(Object.entries(entries).sort(([left], [right]) => left.localeCompare(right)));
};
const hashTreeSnapshot = (snapshot) => hash(Buffer.from(JSON.stringify(snapshot)));
let bridgeRequestNumber = 0;
let lastBridgeCommand = null;
const invokeThroughNativeBridge = async (command, args = {}) => {
  lastBridgeCommand = command;
  const requestId = `${verificationId}-${++bridgeRequestNumber}`;
  const requestDirectory = join(base, "native-ipc/requests");
  const responsePath = join(base, "native-ipc/responses", `${requestId}.json`);
  const temporaryPath = join(requestDirectory, `${requestId}.tmp`);
  writeFileSync(temporaryPath, JSON.stringify({ requestId, command, args }), { flag: "wx" });
  renameSync(temporaryPath, join(requestDirectory, `${requestId}.json`));
  const response = await until(() => existsSync(responsePath) ? JSON.parse(readFileSync(responsePath, "utf8")) : null,
    Number(process.env.CR151_IPC_TIMEOUT_MS ?? 330000), `Tauri 原生 IPC：${command}`);
  rmSync(responsePath, { force: true });
  if (!response.ok) throw new Error(`Tauri IPC ${command} 失败：${safeDiagnosticText(response.error)}`);
  return response.value;
};
const summary = (snapshot) => {
  return Object.fromEntries(["epics", "features", "stories", "acceptanceCriteria"].map((key) => [
    key,
    Array.isArray(snapshot[key]) ? snapshot[key].length : null,
  ]));
};
const reverseCoverageSummary = (candidate, runDetail, frozenSourceFileCount) => {
  const inventoryNode = (runDetail.nodes ?? []).find((node) => node.status === "succeeded"
    && node.config?.reverseContract === "inventory" && typeof node.output === "string");
  let pathStates = { frozenSourceFiles: frozenSourceFileCount, unavailable: true };
  if (inventoryNode) {
    try {
      const inventory = JSON.parse(inventoryNode.output);
      const paths = Array.isArray(inventory.checkedPaths) ? inventory.checkedPaths : [];
      const states = paths.reduce((counts, row) => {
        const state = typeof row.status === "string" ? row.status : "unknown";
        counts[state] = (counts[state] ?? 0) + 1;
        return counts;
      }, {});
      pathStates = {
        frozenSourceFiles: frozenSourceFileCount,
        dispositionCount: paths.length,
        confirmedWindowBytes: paths.reduce((total, row) => total + (row.windowProgress?.byteOffset ?? 0), 0),
        partiallyReadFiles: paths.filter((row) => row.status !== "checked" && row.windowProgress?.byteOffset > 0).length,
        entryCount: inventory.surfaces?.length ?? null,
        entryEvidenceFiles: new Set((inventory.evidenceRefs ?? []).map((row) => row.path).filter(Boolean)).size,
        checked: states.checked ?? 0,
        unsupported: states.unsupported ?? 0,
        excludedWithReason: states.excluded_with_reason ?? 0,
        unresolved: states.unresolved ?? 0,
        other: Object.fromEntries(Object.entries(states).filter(([state]) => !["checked", "unsupported", "excluded_with_reason", "unresolved"].includes(state))),
        matchesFrozenSourceCount: paths.length === frozenSourceFileCount,
      };
    } catch {
      pathStates = { frozenSourceFiles: frozenSourceFileCount, unavailable: true };
    }
  }
  const evidenceById = new Map((candidate.evidenceRefs ?? [])
    .filter((reference) => typeof reference?.id === "string" && typeof reference?.path === "string")
    .map((reference) => [reference.id, reference.path]));
  const storyEvidencePaths = new Set();
  let storiesWithSourceEvidence = 0;
  const stories = Array.isArray(candidate.stories) ? candidate.stories : [];
  for (const story of stories) {
    const paths = (story.evidenceRefs ?? []).map((id) => evidenceById.get(id)).filter(Boolean);
    if (paths.length) storiesWithSourceEvidence += 1;
    for (const path of paths) storyEvidencePaths.add(path);
  }
  const coverageStates = (candidate.coverage ?? []).reduce((counts, row) => {
    const state = typeof row.status === "string" ? row.status : "unknown";
    counts[state] = (counts[state] ?? 0) + 1;
    return counts;
  }, {});
  return {
    validationStatus: candidate.validation?.status ?? null,
    surfaceCoverage: { total: Array.isArray(candidate.coverage) ? candidate.coverage.length : null, states: coverageStates },
    frozenSourcePaths: pathStates,
    storyEvidence: {
      stories: stories.length,
      storiesWithSourceEvidence,
      uniqueSourceFiles: storyEvidencePaths.size,
    },
  };
};
const reasonDigest = (reason) => reason ? {
  code: String(reason).match(/^[A-Za-z0-9_-]+/)?.[0] ?? "unclassified",
  length: Buffer.byteLength(String(reason)),
  sha256: hash(Buffer.from(String(reason))),
} : null;
const safeDiagnosticText = (value, limit = 2000) => String(value ?? "")
  .replaceAll(relayRoute?.token ?? "\u0000", "[REDACTED]")
  .replaceAll(base, "<isolated>")
  .replaceAll("\u0000", "")
  .replace(/\b(authorization)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^\s,;"']+/gi, "$1=[REDACTED]")
  .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
  .replace(/(["']?\b(?:api[_-]?key|access[_-]?token|secret[_-]?key)\b["']?\s*[:=]\s*["']?)[^"'`\s,;}\]]+(["']?)/gi, "$1[REDACTED]$2")
  .replace(/\b(api[_-]?key|access[_-]?token|secret[_-]?key)\s+[^\s,;"']+/gi, "$1=[REDACTED]")
  .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]")
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|ya29\.[A-Za-z0-9._-]{20,})\b/g, "[REDACTED]")
  .slice(0, limit);
const usageSummary = (usage) => usage ? Object.fromEntries(
  ["inputTokens", "outputTokens", "cacheTokens", "cost"].map((key) => [key, usage[key] ?? null]),
) : null;
const nodeDiagnostic = (node) => {
  const artifact = node.artifact && typeof node.artifact === "object" ? node.artifact : null;
  const batch = artifact?.scanBatch;
  const repair = artifact?.outputRepair && typeof artifact.outputRepair === "object" ? artifact.outputRepair : null;
  return {
    nodeId: node.nodeId ?? node.id,
    attempt: node.attempt ?? null,
    status: node.status,
    failureClass: node.failureClass ?? null,
    reason: reasonDigest(node.reason),
    reasonText: node.reason ? safeDiagnosticText(node.reason) : null,
    usage: usageSummary(node.usage),
    input: node.input == null ? null : { bytes: Buffer.byteLength(node.input), sha256: hash(Buffer.from(node.input)) },
    output: node.output == null ? null : { bytes: Buffer.byteLength(node.output), sha256: hash(Buffer.from(node.output)) },
    artifact: artifact ? {
      kind: artifact.kind ?? null,
      artifactStatus: artifact.artifactStatus ?? null,
      keys: Object.keys(artifact).sort(),
      validationError: reasonDigest(artifact.validationError),
      validationErrorText: artifact.validationError ? safeDiagnosticText(artifact.validationError) : null,
      outputRepair: repair ? {
        status: repair.status ?? null,
        attempts: repair.attempt ?? null,
        maxAttempts: repair.maxAttempts ?? null,
        diagnostics: repair.diagnostics == null ? null : safeDiagnosticText(JSON.stringify(repair.diagnostics), 10000),
        history: Array.isArray(repair.history) ? repair.history.map((attempt) => ({
          attempt: attempt.attempt ?? null,
          status: attempt.status ?? null,
          kind: attempt.kind ?? null,
          processFailure: attempt.processFailure ? safeDiagnosticText(attempt.processFailure) : null,
          diagnostics: attempt.diagnostics == null ? null : safeDiagnosticText(JSON.stringify(attempt.diagnostics), 10000),
        })) : null,
      } : null,
      scanBatch: batch ? {
        totalBatches: batch.totalBatches ?? null,
        sealedCount: Array.isArray(batch.sealed) ? batch.sealed.length : null,
        requestCount: batch.requestCount ?? null,
        roundsCompleted: batch.roundsCompleted ?? null,
        inventoryStatus: batch.inventoryStatus ?? null,
        failureReceipts: batch.failures?.map(({ batchId, round, kind, stage, processExitCode }) => ({ batchId, round, kind, stage, processExitCode })) ?? null,
        repairsUsed: batch.repairsUsed ?? null,
        successBytes: batch.successBytes ?? null,
        failedBytes: batch.failedBytes ?? null,
        usage: Array.isArray(batch.usage) ? batch.usage.map(usageSummary) : null,
        failureCount: Array.isArray(batch.failures) ? batch.failures.length : null,
      } : null,
    } : null,
  };
};
const messageDiagnostics = async (invoke, projectId, runId, node) => {
  if (!node.id) return null;
  try {
    const messages = await invoke("orchestration_node_messages", { projectId, runId, nodeRunId: node.id });
    const signalMessages = {};
    for (const message of messages) {
      if (message.role !== "tool_result" || message.meta?.isError !== true) continue;
      const record = (kind) => (signalMessages[kind] ??= []).push(message.seq);
      const content = String(message.content ?? "").toLowerCase();
      if (/\b429\b|rate.?limit|quota|insufficient_quota/.test(content)) record("quota_or_rate_limit");
      if (/\b401\b|\b403\b|unauthorized|authentication|permission denied/.test(content)) record("authentication_or_permission");
      if (/timeout|timed out/.test(content)) record("timeout");
      if (/not found|enoent|no such file/.test(content)) record("missing_file_or_command");
      if (/invalid.*(argument|config)|unknown field|unrecognized/.test(content)) record("invalid_cli_configuration");
    }
    const diagnostics = {
      count: messages.length,
      roles: messages.reduce((counts, message) => {
        counts[message.role] = (counts[message.role] ?? 0) + 1;
        return counts;
      }, {}),
      toolNames: messages.reduce((counts, message) => {
        const name = message.meta?.name;
        if (["shell", "Read", "Glob", "Grep", "Write", "Edit"].includes(name)) {
          counts[name] = (counts[name] ?? 0) + 1;
        }
        return counts;
      }, {}),
      errorToolResults: messages.filter((message) => message.role === "tool_result" && message.meta?.isError === true).length,
      failureSignals: Object.keys(signalMessages).sort(),
      signalMessages,
      entries: messages.map((message) => ({
        seq: message.seq,
        role: message.role,
        bytes: Buffer.byteLength(message.content ?? ""),
        sha256: hash(Buffer.from(message.content ?? "")),
        cli: ["codex", "claude", "grok"].includes(message.meta?.cli) ? message.meta.cli : null,
        toolName: ["shell", "Read", "Glob", "Grep", "Write", "Edit"].includes(message.meta?.name) ? message.meta.name : null,
        isError: typeof message.meta?.isError === "boolean" ? message.meta.isError : null,
        exitCode: Number.isSafeInteger(message.meta?.exitCode) ? message.meta.exitCode : null,
      })),
    };
    if (sourceMode === "fixture" && process.env.CR151_CAPTURE_SYNTHETIC_TRACE === "1" && node.status === "failed") {
      let remaining = 512 * 1024;
      diagnostics.trace = messages
        .filter((message) => ["assistant", "tool_use", "tool_result"].includes(message.role))
        .map((message) => {
          const content = safeDiagnosticText(message.content, Number.MAX_SAFE_INTEGER);
          const bytes = Buffer.byteLength(content);
          if (remaining <= 0) return null;
          const clipped = Buffer.from(content).subarray(0, Math.min(bytes, 48 * 1024, remaining)).toString("utf8");
          remaining -= Buffer.byteLength(clipped);
          return {
            seq: message.seq,
            role: message.role,
            toolName: ["shell", "Read", "Glob", "Grep", "Write", "Edit"].includes(message.meta?.name) ? message.meta.name : null,
            isError: typeof message.meta?.isError === "boolean" ? message.meta.isError : null,
            exitCode: Number.isSafeInteger(message.meta?.exitCode) ? message.meta.exitCode : null,
            content: clipped,
            truncated: Buffer.byteLength(clipped) < bytes,
          };
        })
        .filter(Boolean);
    }
    return diagnostics;
  } catch {
    return { unavailable: true };
  }
};
const copyEvidenceProject = (source, target, runIds) => {
  if (!existsSync(source)) return false;
  mkdirSync(target, { recursive: true });
  const projectPaths = [".cr151-fixture", "src", "docs/Plan"];
  for (const relativePath of [...new Set(projectPaths)]) {
    const from = join(source, relativePath);
    if (existsSync(from)) {
      const destination = join(target, relativePath);
      mkdirSync(dirname(destination), { recursive: true });
      if (statSync(from).isDirectory()) cpSync(from, destination, { recursive: true, errorOnExist: true, force: false });
      else copyFileSync(from, destination);
    }
  }
  for (const runId of Array.isArray(runIds) ? runIds : [runIds]) {
    const runArtifacts = join(source, ".nestcraft/orchestration-runs", runId);
    if (existsSync(runArtifacts)) {
      const artifactsTarget = join(target, ".nestcraft/orchestration-runs", runId);
      mkdirSync(dirname(artifactsTarget), { recursive: true });
      cpSync(runArtifacts, artifactsTarget, { recursive: true, errorOnExist: true, force: false });
    }
  }
  return true;
};

let app;
let relay;
let relayRoute;
let invoke;
const appEvents = [];
const relayEvents = [];
let appStderr = "";
let appStdout = "";
let requirementsBefore;
let sourceBefore;
let manifestPath;
let requirementsRoot;
let sourceRoot;
let workspaceSourceSummary;
let sessionState;
let completedRunIds = [];
let failedBridgeCommand = null;
let result = {
  status: "running",
  flowVersion,
  scope: sourceMode === "workspace-code-only"
    ? `真实 Tauri/WebView2 IPC 与当前工作区代码隔离副本；需求树由 reverse@${flowVersion} 在隔离项目中处理，不写入正式仓库；供应商凭据仅由原生应用托管代理消费`
    : `真实 Tauri/WebView2 IPC 与隔离合成项目；供应商凭据仅由原生应用托管代理消费，验证脚本只接收本次限时票据；reverse@${flowVersion} 结果只留在隔离项目`,
  sourceMode,
  verificationId,
  base,
  checks: [],
};

try {
  for (const folder of ["data/db", "roaming", "local", "user-profile", "codex-home", "temp", "webview2"]) {
    mkdirSync(join(base, folder), { recursive: true });
  }
  const preparedRoute = { providerId, modelId };
  copyFileSync(sourceExe, appExe);
  writeFileSync(join(base, ".cr151-native-validation"), "CR-151 isolated validation\n", { flag: "wx" });
  manifestPath = `${projectRoot}.cr151-source-manifest-v1.json`;
  if (sourceMode === "workspace-code-only") {
    workspaceSourceSummary = copyWorkspaceSource(workspaceRoot, projectRoot);
    const manifestFiles = workspaceSourceSummary.files;
    const sourceHash = hash(Buffer.from(JSON.stringify(manifestFiles)));
    const excludedSources = workspaceSourceSummary.excludedSources;
    const exclusionHash = hash(Buffer.from(JSON.stringify(excludedSources)));
    writeFileSync(manifestPath, `${JSON.stringify({ fixture: "cr151-current-workspace-code-v1", revision: "workspace-v2", sourceHash, exclusionHash, files: manifestFiles, excludedSources }, null, 2)}\n`, { flag: "wx" });
    result.currentWorkspaceSource = {
      sourceFiles: manifestFiles.length,
      sourceBytes: workspaceSourceSummary.bytes,
      sourceHash,
      excludedSourceFiles: excludedSources.length,
      exclusionHash,
      exclusionsByRule: summarizeExclusions(excludedSources),
    };
  } else {
    execFileSync(process.execPath, [join(fixtureRoot, "prepare.mjs"), projectRoot], { stdio: "ignore" });
    selectedSourceFiles = collectWorkspaceSourceFiles(projectRoot);
  }
  requirementsRoot = join(projectRoot, "docs/Plan");
  sourceRoot = sourceMode === "workspace-code-only" ? projectRoot : join(projectRoot, "src");
  requirementsBefore = hashTree(requirementsRoot);
  sourceBefore = sourceMode === "workspace-code-only" ? hashSelectedSources(sourceRoot, selectedSourceFiles) : hashTree(sourceRoot);

  relay = spawn(sourceExe, ["--cr151-model-relay", base, preparedRoute.providerId, preparedRoute.modelId], {
    cwd: base,
    env: { ...environment, CR151_MODEL_RELAY: "1" },
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  relay.on("error", () => relayEvents.push({ event: "error", code: "relay_start_failed" }));
  relay.on("exit", (code, signal) => relayEvents.push({ event: "exit", code, signal }));
  relay.on("close", (code, signal) => relayEvents.push({ event: "close", code, signal }));
  relay.stdin?.on("error", () => relayEvents.push({ event: "stdin_closed" }));
  let descriptor;
  await until(() => {
    if (relay.exitCode !== null || relay.signalCode !== null || relayEvents.some((event) => event.event === "error")) return true;
    if (!existsSync(relayDescriptorPath)) return false;
    const metadata = lstatSync(relayDescriptorPath);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 8192) {
      throw new Error("应用托管模型代理描述符不满足隔离文件边界。");
    }
    try {
      descriptor = JSON.parse(readFileSync(relayDescriptorPath, "utf8"));
      return true;
    } catch {
      return false;
    }
  }, 30000, "应用托管模型代理和完整描述符就绪");
  if (!descriptor || relay.exitCode !== null || relay.signalCode !== null) {
    throw new Error("应用托管模型代理启动失败，未执行模型调用。");
  }
  relayRoute = validateRelayDescriptor(descriptor, preparedRoute);
  result.checks.push({ name: "原生应用托管模型代理已绑定单一模型及限时调用票据", status: "passed" });

  app = spawn(appExe, [], { cwd: base, env: environment, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  app.stdout?.on("data", (chunk) => { appStdout = `${appStdout}${chunk.toString()}`.slice(-10000); });
  app.stderr?.on("data", (chunk) => { appStderr = `${appStderr}${chunk.toString()}`.slice(-10000); });
  app.on("error", (error) => appEvents.push({ event: "error", message: safeDiagnosticText(error?.stack ?? error) }));
  app.on("exit", (code, signal) => appEvents.push({ event: "exit", code, signal }));
  app.on("close", (code, signal) => appEvents.push({ event: "close", code, signal }));
  await until(() => existsSync(join(base, "native-ipc/requests"))
    && existsSync(join(base, "native-ipc/responses")), 120000, "CR-151 原生 IPC 桥就绪");
  invoke = invokeThroughNativeBridge;

  const route = seedModelRoute(relayRoute);
  const [models, clis] = await Promise.all([invoke("model_candidates"), invoke("sdk_list")]);
  const model = models.find((candidate) => candidate.providerId === route.providerId
    && candidate.modelId === route.modelId && candidate.protocol === "openai");
  const cli = clis.find((candidate) => candidate.id === "codex" && candidate.enabled
    && candidate.installState === "installed");
  if (!model || !cli) throw new Error("隔离应用未发现目标模型和已安装的 CLI 执行器。");
  result.checks.push({ name: "隔离应用加载正式前端及指定模型路由", status: "passed", modelId: route.modelId });
  const templateBundle = join(base, "reverse-template.mjs");
  await build({
    entryPoints: [resolve("src/modules/orchestration/templates.ts")],
    outfile: templateBundle,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    packages: "external",
    logLevel: "silent",
  });
  const { flowTemplate } = await import(pathToFileURL(templateBundle).href);
  result.checks.push({ name: "从正式前端源码创建当前逆向模板", status: "passed" });

  const project = await invoke("create_project", {
    name: sourceMode === "workspace-code-only" ? "CR151 当前仓库代码逆向隔离验证" : "CR151 真实模型隔离验证",
    kind: "code",
    rootUri: projectRoot,
  });
  result.projectId = project.id;
  await invoke("chat_session_create", {
    projectId: project.id,
    runner: "cli",
    cliId: cli.id,
    providerId: model.providerId,
    modelId: model.modelId,
    effort: "high",
  });
  await invoke("orchestration_authorize", {
    projectId: project.id,
    enabled: true,
    reason: "CR151 隔离真实模型效果验证",
  });

  let definition = flowTemplate("reverse", models, clis, ["codex"]);
  if (definition.nodes.find((node) => node.id === "start")?.config?.templateVersion !== flowVersion) {
    throw new Error(`当前产品逆向模板不是 reverse@${flowVersion}。`);
  }
  const includedNodes = new Set(["start", "scan", "evidence-interaction", "evidence-service", "evidence-integration", "extract", "end"]);
  definition.nodes = definition.nodes.filter((node) => includedNodes.has(node.id));
  definition.edges = definition.edges.filter((edge) => includedNodes.has(edge.from) && includedNodes.has(edge.to));
  if (!definition.edges.some((edge) => edge.from === "extract")) definition.edges.push({ id: "cr151-extract-end", from: "extract", to: "end", condition: null });
  if (sourceMode === "workspace-code-only") {
    const start = definition.nodes.find((node) => node.id === "start");
    start.config.reverseMode = "source-only";
    if (flowVersion < 6) start.config.reverseAugmentationVersion = 1;
  }
  for (const node of definition.nodes) {
    if (node.type !== "exec") continue;
    node.config.cli = cli.id;
    node.config.providerId = model.providerId;
    node.config.model = model.modelId;
    node.config.effort = "";
    node.config.permission = node.config.reverseContract ? "agent" : "plan";
  }
  definition.nodes.find((node) => node.id === "end").config.status = "succeeded";
  const validation = await invoke("orchestration_flow_validate", { definition });
  if (validation.length) throw new Error(`reverse@${flowVersion} 子流程无效：${JSON.stringify(validation)}`);
  if (flowVersion >= 6) {
    const extract = definition.nodes.find((node) => node.id === "extract");
    if (extract?.config?.candidateMode !== "auto-register" || extract?.config?.resultAction !== "register-requirements"
      || definition.nodes.some((node) => node.type === "review" || node.type === "wait_human")) {
      throw new Error("reverse@6 缺少自动登记配置，或包含运行后人工审核／确认节点。");
    }
    const longRunningNodes = new Set(["scan", "evidence-interaction", "evidence-service", "evidence-integration", "extract"]);
    if (definition.nodes.some((node) => longRunningNodes.has(node.id) && node.config?.timeoutSec !== 3600)) {
      throw new Error("reverse@6 模型产出节点必须使用3600秒单节点期限，并受120分钟整次运行预算约束。");
    }
    result.checks.push({ name: "reverse@6 扫描、取证与归并节点保留3600秒单节点预算", status: "passed" });
  }
  result.checks.push({ name: `产品 reverse@${flowVersion} 三域取证与候选提取结构有效`, status: "passed" });

  const saved = await invoke("orchestration_flow_save", { input: {
    projectId: project.id,
    scope: "code",
    id: null,
    name: `CR151 reverse@${flowVersion} 隔离实测`,
    description: "真实模型候选效果实测；只写入隔离项目需求",
    revision: 0,
    definition,
  } });
  result.flowId = saved.id;
  await invoke("orchestration_flow_publish", { projectId: project.id, flowId: saved.id, revision: saved.revision });
  const plan = await invoke("orchestration_plan_prepare", { projectId: project.id, flowId: saved.id });
  result.plan = {
    sourceFiles: plan.sourceScope?.fileCount,
    sourceBytes: plan.sourceScope?.totalBytes,
    blockers: plan.blockers,
  };
  if (sourceMode === "workspace-code-only") {
    const localManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const localFiles = localManifest.files;
    const localExclusions = localManifest.excludedSources;
    const scopePaths = plan.sourceScope?.paths;
    const scopeFiles = plan.sourceScope?.files;
    const scopeExclusions = plan.sourceScope?.excludedSources;
    const samePaths = (left, right) => {
      if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
      const leftSet = new Set(left);
      return leftSet.size === left.length && left.every((path) => typeof path === "string")
        && new Set(right).size === right.length && right.every((path) => leftSet.has(path));
    };
    const localPaths = localFiles.map((file) => file.path);
    const scopeFilePaths = Array.isArray(scopeFiles) ? scopeFiles.map((file) => file.path) : null;
    const localSizes = new Map(localFiles.map((file) => [file.path, file.byteLength]));
    const scopeSizesMatch = Array.isArray(scopeFiles) && scopeFiles.length === localFiles.length
      && scopeFiles.every((file) => localSizes.has(file.path) && file.size === localSizes.get(file.path));
    const exclusionsMatch = Array.isArray(scopeExclusions) && scopeExclusions.length === 0
      && Array.isArray(localExclusions) && localManifest.exclusionHash === hash(Buffer.from(JSON.stringify(localExclusions)))
      && JSON.stringify(localExclusions) === JSON.stringify(workspaceSourceSummary.excludedSources);
    const computedScopeManifestHash = `sha256:${hash(Buffer.from(JSON.stringify([...localFiles]
      .sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
      .map((file) => ({ identity: file.sha256, path: file.path, size: file.byteLength })))))}`;
    result.plan.sourcePathCount = Array.isArray(scopePaths) ? scopePaths.length : null;
    result.plan.sourceScopeManifestHash = plan.sourceScope?.manifestHash ?? null;
    result.plan.computedSourceScopeManifestHash = computedScopeManifestHash;
    result.plan.localContentManifestHash = localManifest.sourceHash;
    result.plan.excludedSourceFiles = scopeExclusions?.length ?? null;
    if (plan.sourceScope?.fileCount !== selectedSourceFiles.length || plan.sourceScope?.totalBytes !== workspaceSourceSummary.bytes
      || !samePaths(scopePaths, selectedSourceFiles) || !samePaths(scopeFilePaths, selectedSourceFiles)
      || !samePaths(localPaths, selectedSourceFiles) || !scopeSizesMatch
      || !exclusionsMatch
      || computedScopeManifestHash !== plan.sourceScope?.manifestHash) {
      throw new Error("隔离副本源码路径、逐文件大小或排除审计与宿主计划清单不一致；不启动模型运行。");
    }
  }
  if (plan.blockers.length) throw new Error(`实测计划被阻断：${JSON.stringify(plan.blockers)}`);
  const run = await invoke("orchestration_run_now", {
    projectId: project.id,
    flowId: saved.id,
    requestId: randomUUID(),
    planHash: plan.planHash,
    sourceScopeHash: plan.sourceScope.manifestHash,
    sourceConsent: true,
  });
  result.runId = run.id;
  completedRunIds = [run.id];
  result.checks.push({ name: "正式 IPC 启动冻结源码逆向运行", status: "passed", runId: run.id });

  let detail = run;
  let lastStatus = "";
  const deadline = Date.now() + 125 * 60 * 1000;
  let extracted = false;
  const runIds = [run.id];
  const evidenceNodeIds = ["evidence-interaction", "evidence-service", "evidence-integration"];
  const resumedEvidenceNodes = new Set();
  while (Date.now() < deadline) {
    await pause(3000);
    detail = await invoke("orchestration_run_get", { projectId: project.id, runId: run.id });
    const status = `${detail.status}|${(detail.nodes ?? []).map((node) => `${node.nodeId ?? node.id}:${node.status}`).join(",")}`;
    if (status !== lastStatus) {
      process.stdout.write(`${JSON.stringify({ runId: run.id, status: detail.status, nodes: (detail.nodes ?? []).map((node) => ({ nodeId: node.nodeId ?? node.id, status: node.status })) })}\n`);
      lastStatus = status;
    }
    const extract = detail.nodes?.find((node) => (node.nodeId ?? node.id) === "extract");
    if (flowVersion >= 6) {
      const reconcileState = extract?.artifact?.automaticReconcile?.state;
      const terminal = ["succeeded", "partial", "failed", "cancelled"].includes(detail.status);
      const reconciliationSettled = ["succeeded", "partial"].includes(reconcileState);
      if (terminal && (reconciliationSettled || detail.status === "failed" || detail.status === "cancelled")) {
        extracted = extract?.status === "succeeded" && reconciliationSettled;
        break;
      }
      continue;
    }
    if (extract?.status === "succeeded") { extracted = true; break; }
    const failedEvidence = evidenceNodeIds
      .map((nodeId) => detail.nodes?.find((node) => (node.nodeId ?? node.id) === nodeId))
      .find((node) => node?.status === "failed"
        && !/permission_denied|config_missing|quota_or_model|local_validation_limit|供应商拒绝权限或认证|SOURCE_SCOPE_CHANGED|timeout|cancelled/.test(`${node.failureClass} ${node.reason}`)
        && !resumedEvidenceNodes.has(node.nodeId ?? node.id));
    const failedEvidenceId = failedEvidence?.nodeId ?? failedEvidence?.id;
    const scanSucceeded = detail.nodes?.find((node) => (node.nodeId ?? node.id) === "scan")?.status === "succeeded";
    const otherEvidenceStatuses = failedEvidenceId
      ? evidenceNodeIds.filter((nodeId) => nodeId !== failedEvidenceId)
        .map((nodeId) => detail.nodes?.find((node) => (node.nodeId ?? node.id) === nodeId)?.status)
      : [];
    const otherEvidenceSucceeded = failedEvidenceId && otherEvidenceStatuses.every((nodeStatus) => nodeStatus === "succeeded");
    const otherEvidenceSettled = otherEvidenceStatuses.every((nodeStatus) => ["succeeded", "failed", "blocked"].includes(nodeStatus));
    const resumeTerminalFailures = process.env.CR151_RESUME_FAILED_EVIDENCE === "1"
      && detail.status === "failed" && otherEvidenceSettled;
    if (failedEvidence && scanSucceeded && (otherEvidenceSucceeded || resumeTerminalFailures)) {
      resumedEvidenceNodes.add(failedEvidenceId);
      const resume = {
        nodeId: failedEvidenceId,
        mode: "resume",
        previousFailure: reasonDigest(failedEvidence.reason),
        preservesSuccessfulUpstream: true,
        attempts: 1,
      };
      (result.resumes ??= []).push(resume);
      process.stdout.write(`${failedEvidenceId} 首次失败，保留已成功域并续跑一次：${JSON.stringify(resume.previousFailure)}\n`);
      detail = await invoke("orchestration_run_retry", {
        projectId: project.id,
        runId: run.id,
        nodeId: failedEvidenceId,
        mode: "resume",
      });
      lastStatus = "";
      continue;
    }
    if (["failed", "cancelled", "succeeded"].includes(detail.status)) break;
  }
  result.runStatus = detail.status;
  result.nodes = [...(detail.nodes ?? []), ...(detail.history ?? [])].map(nodeDiagnostic);
  result.scanCoverage = reverseCoverageSummary({}, detail, result.plan.sourceFiles).frozenSourcePaths;
  if (!extracted && flowVersion < 6) throw new Error("三域取证或候选提取未全部成功，候选不可评分。");
  if (flowVersion >= 6 && !extracted) {
    throw new Error(`reverse@6 未以成功或部分完成状态完成自动对账：run=${detail.status}，extract=${detail.nodes?.find((node) => (node.nodeId ?? node.id) === "extract")?.status}。`);
  }
  result.checks.push({ name: `真实模型完成 reverse@${flowVersion} 取证与自动对账`, status: "passed" });

  const candidates = await invoke("orchestration_reverse_candidates", { projectId: project.id, runId: run.id });
  const candidateItem = candidates.find((item) => item.runId === run.id && item.status === "succeeded"
    && item.requirements?.kind === "requirements_candidate" && item.requirements?.schemaVersion === 1);
  if (!candidateItem) throw new Error("运行没有可验证的原始 requirements_candidate 工件。");
  const candidate = candidateItem.requirements;
  const candidatePath = join(evidenceRoot, `candidate-${flowVersion >= 6 ? run.id : verificationId}.json`);
  mkdirSync(evidenceRoot, { recursive: true });
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2));
  writeFileSync(candidatePath, candidateBytes, { flag: "wx" });
  result.candidate = summary(candidate);
  result.candidateCoverage = reverseCoverageSummary(candidate, detail, result.plan.sourceFiles);
  result.candidateHash = hash(candidateBytes);
  result.candidatePath = relative(resolve("."), candidatePath).replaceAll("\\", "/");
  result.candidateRunStatus = candidateItem.status;
  result.candidateHashFromHost = candidateItem.candidateHash ?? null;
  const comparison = await invoke("orchestration_reverse_reconcile_compare", { projectId: project.id, runId: run.id });
  const comparisonPath = join(evidenceRoot, `comparison-${flowVersion >= 6 ? run.id : verificationId}.json`);
  writeFileSync(comparisonPath, `${JSON.stringify(comparison, null, 2)}\n`, { flag: "wx" });
  result.comparisonPath = relative(resolve("."), comparisonPath).replaceAll("\\", "/");
  const requirementsAfter = hashTree(requirementsRoot);
  const sourceAfter = sourceMode === "workspace-code-only" ? hashSelectedSources(sourceRoot, selectedSourceFiles) : hashTree(sourceRoot);
  result.requirementsAfterHash = hashTreeSnapshot(requirementsAfter);
  result.sourceAfterHash = hashTreeSnapshot(sourceAfter);
  result.sourceManifestHash = comparison.sourceManifestHash;
  result.localManifestHash = comparison.localManifestHash;
  result.comparisonSummary = {
    itemCount: comparison.items?.length ?? null,
    states: Object.fromEntries([...new Set((comparison.items ?? []).map((item) => item.matchState))]
      .map((state) => [state, comparison.items.filter((item) => item.matchState === state).length])),
    changedFields: comparison.items?.reduce((count, item) => count + (item.fields ?? []).filter((field) => field.state !== "same").length, 0) ?? null,
    blocked: comparison.blockReasons ?? [],
  };
  if (flowVersion >= 6) {
    const flattenRequirementTree = (tree) => {
      const rows = [];
      const visit = (node, parentId = null) => {
        rows.push({ ...node, parentId: node.parentId ?? parentId });
        for (const child of node.children ?? []) visit(child, node.entityId);
      };
      for (const node of tree ?? []) visit(node);
      return rows;
    };
    const readPublicRequirements = async (runId) => {
      const tree = await invoke("read_requirements", { projectId: project.id });
      const nodes = flattenRequirementTree(tree);
      const stories = nodes.filter((node) => node.kind === "story");
      const storyDocuments = await Promise.all(stories.map(async (node) => {
        const content = await invoke("read_doc", { sourceUri: node.sourceUri });
        const parent = nodes.find((candidate) => candidate.entityId === node.parentId);
        const criteria = content.match(/^\s*-\s+AC-[A-Z0-9_-]+[：:].+$/gm) ?? [];
        return {
          id: node.entityId,
          title: node.title,
          parentId: node.parentId,
          parentKind: parent?.kind ?? null,
          sourceUri: node.sourceUri,
          documentHash: hash(Buffer.from(content)),
          acceptanceCriteriaCount: criteria.length,
          hasAcceptanceSection: /^##\s+验收标准\s*$/m.test(content),
          localProtectionMarker: content.includes("CR151_LOCAL_PROTECTION_VERIFICATION"),
        };
      }));
      const byId = new Map(nodes.map((node) => [node.entityId, node]));
      const invalidParentLinks = nodes.filter((node) => {
        const parent = node.parentId ? byId.get(node.parentId) : null;
        if (node.kind === "epic") return node.parentId != null;
        if (node.kind === "feature") return parent?.kind !== "epic";
        if (node.kind === "story") return parent?.kind !== "feature";
        return false;
      }).map((node) => node.entityId);
      const missingAcceptance = storyDocuments.filter((doc) => doc.acceptanceCriteriaCount === 0 || !doc.hasAcceptanceSection)
        .map((doc) => doc.id);
      const counts = {
        epics: nodes.filter((node) => node.kind === "epic").length,
        features: nodes.filter((node) => node.kind === "feature").length,
        stories: stories.length,
        acceptanceCriteria: storyDocuments.reduce((total, doc) => total + doc.acceptanceCriteriaCount, 0),
      };
      const entities = nodes.filter((node) => ["epic", "feature", "story"].includes(node.kind));
      const snapshot = {
        runId,
        counts,
        entityIds: entities.map((node) => node.entityId).sort(),
        identitySignatures: entities.map((node) => `${node.kind}\u0000${node.parentId ?? ""}\u0000${node.title.trim().toLocaleLowerCase().replace(/\s+/g, " ")}`),
        invalidParentLinks,
        missingAcceptance,
        storyDocuments,
        treeHash: hash(Buffer.from(JSON.stringify(nodes.map(({ children, ...node }) => node)))),
      };
      const path = join(evidenceRoot, `requirement-readback-${runId}.json`);
      writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx" });
      snapshot.path = relative(resolve("."), path).replaceAll("\\", "/");
      return { snapshot, nodes };
    };
    const extractNode = detail.nodes?.find((node) => (node.nodeId ?? node.id) === "extract");
    result.automaticReconcile = extractNode?.artifact?.automaticReconcile ?? null;
    result.runs = [{ runId: run.id, status: detail.status, candidate: result.candidate, automaticReconcile: result.automaticReconcile }];
    result.requirementReadback = (await readPublicRequirements(run.id)).snapshot;
    if (!result.automaticReconcile || !["succeeded", "partial"].includes(result.automaticReconcile.state)) {
      throw new Error("reverse@6 缺少有效自动对账回执；拒绝声称已完成。");
    }
    result.checks.push({ name: "正式 read_requirements/read_doc 回读 Epic、Feature、Story、AC 与父链", status: "passed", counts: result.requirementReadback.counts });
    if (result.requirementReadback.invalidParentLinks.length || result.requirementReadback.missingAcceptance.length) {
      throw new Error("需求页公共回读发现无效父链或缺少 AC 的 Story。");
    }
    const shouldRepeat = process.env.CR151_REPEAT_RUN !== "0";
    const relayUsageBeforeRepeat = existsSync(relayUsagePath)
      ? (() => { try { return JSON.parse(readFileSync(relayUsagePath, "utf8")); } catch { return null; } })()
      : null;
    const remainingRequests = relayUsageBeforeRepeat?.schemaVersion === 1
      ? relayUsageBeforeRepeat.maxRequests - relayUsageBeforeRepeat.requestCount
      : 0;
    const repeatMinimumRequests = sourceMode === "fixture" ? 12 : 30;
    const repeatBudgetSufficient = remainingRequests >= repeatMinimumRequests;
    if (shouldRepeat && repeatBudgetSufficient && result.requirementReadback.counts.stories > 0) {
      const firstStory = (await invoke("read_requirements", { projectId: project.id }))
        .flatMap((node) => {
          const rows = [];
          const visit = (entry, parentId = null) => {
            rows.push({ ...entry, parentId: entry.parentId ?? parentId });
            for (const child of entry.children ?? []) visit(child, entry.entityId);
          };
          visit(node);
          return rows;
        })
        .find((node) => node.kind === "story");
      if (!firstStory || !isAbsolute(firstStory.sourceUri)) throw new Error("无法通过正式需求树读取可用于保护验证的 Story 原件。");
      const canonicalRequirementsRoot = realpathSync(requirementsRoot);
      const canonicalStoryPath = realpathSync(firstStory.sourceUri);
      if (!canonicalStoryPath.toLowerCase().startsWith(`${canonicalRequirementsRoot.toLowerCase()}${sep}`)) {
        throw new Error("本地改动保护验证拒绝写入隔离需求根目录之外。");
      }
      const storyBeforeEdit = await invoke("read_doc", { sourceUri: firstStory.sourceUri });
      if (storyBeforeEdit.includes("CR151_LOCAL_PROTECTION_VERIFICATION")) throw new Error("Story 原文已经包含本地保护标记。");
      writeFileSync(firstStory.sourceUri, `${storyBeforeEdit.trimEnd()}\n\n人工保留备注：CR151_LOCAL_PROTECTION_VERIFICATION\n`);
      result.localProtection = { entityId: firstStory.entityId, sourceUri: firstStory.sourceUri, marker: "CR151_LOCAL_PROTECTION_VERIFICATION" };
      result.repeatSkippedReason = null;
      const repeatPlan = await invoke("orchestration_plan_prepare", { projectId: project.id, flowId: saved.id });
      if (repeatPlan.blockers?.length) throw new Error(`同源复跑计划被阻断：${JSON.stringify(repeatPlan.blockers)}`);
      const repeatRun = await invoke("orchestration_run_now", {
        projectId: project.id,
        flowId: saved.id,
        requestId: randomUUID(),
        planHash: repeatPlan.planHash,
        sourceScopeHash: repeatPlan.sourceScope.manifestHash,
        sourceConsent: true,
      });
      runIds.push(repeatRun.id);
      completedRunIds = [...runIds];
      let repeatDetail = repeatRun;
      let repeatLastStatus = "";
      while (Date.now() < deadline) {
        await pause(3000);
        repeatDetail = await invoke("orchestration_run_get", { projectId: project.id, runId: repeatRun.id });
        const repeatStatus = `${repeatDetail.status}|${(repeatDetail.nodes ?? []).map((node) => `${node.nodeId ?? node.id}:${node.status}`).join(",")}`;
        if (repeatStatus !== repeatLastStatus) {
          process.stdout.write(`${JSON.stringify({ runId: repeatRun.id, status: repeatDetail.status, nodes: (repeatDetail.nodes ?? []).map((node) => ({ nodeId: node.nodeId ?? node.id, status: node.status })) })}\n`);
          repeatLastStatus = repeatStatus;
        }
        const repeatExtract = repeatDetail.nodes?.find((node) => (node.nodeId ?? node.id) === "extract");
        const repeatReconcileState = repeatExtract?.artifact?.automaticReconcile?.state;
        if (["succeeded", "partial", "failed", "cancelled"].includes(repeatDetail.status)
          && (["succeeded", "partial"].includes(repeatReconcileState) || ["failed", "cancelled"].includes(repeatDetail.status))) break;
      }
      const repeatExtract = repeatDetail.nodes?.find((node) => (node.nodeId ?? node.id) === "extract");
      const repeatCandidatePage = await invoke("orchestration_reverse_candidates", { projectId: project.id, runId: repeatRun.id });
      const repeatCandidate = repeatCandidatePage.find((item) => item.runId === repeatRun.id && item.status === "succeeded"
        && item.requirements?.kind === "requirements_candidate" && item.requirements?.schemaVersion === 1);
      const repeatReadback = (await readPublicRequirements(repeatRun.id)).snapshot;
      const previousIdentityCounts = new Map();
      for (const signature of result.requirementReadback.identitySignatures) {
        previousIdentityCounts.set(signature, (previousIdentityCounts.get(signature) ?? 0) + 1);
      }
      const repeatIdentityCounts = new Map();
      for (const signature of repeatReadback.identitySignatures) {
        repeatIdentityCounts.set(signature, (repeatIdentityCounts.get(signature) ?? 0) + 1);
      }
      const duplicateIdentitySignatures = [...repeatIdentityCounts]
        .filter(([signature, count]) => count > (previousIdentityCounts.get(signature) ?? 0))
        .map(([signature, count]) => ({ signature, previousCount: previousIdentityCounts.get(signature) ?? 0, repeatCount: count }));
      result.repeatRun = {
        runId: repeatRun.id,
        status: repeatDetail.status,
        candidate: repeatCandidate ? summary(repeatCandidate.requirements) : null,
        automaticReconcile: repeatExtract?.artifact?.automaticReconcile ?? null,
        requirementReadback: repeatReadback,
        sameSourceManifest: repeatPlan.sourceScope?.manifestHash === plan.sourceScope?.manifestHash,
        localMarkerPreserved: repeatReadback.storyDocuments.find((doc) => doc.id === firstStory.entityId)?.localProtectionMarker === true,
        requirementCountDelta: Object.fromEntries(Object.keys(result.requirementReadback.counts)
          .map((key) => [key, repeatReadback.counts[key] - result.requirementReadback.counts[key]])),
        duplicateIdentitySignatures,
        preexistingEntityIdsPreserved: result.requirementReadback.entityIds.every((id) => repeatReadback.entityIds.includes(id)),
      };
      if (!result.repeatRun.automaticReconcile || !["succeeded", "partial"].includes(result.repeatRun.automaticReconcile.state)) {
        throw new Error("同源复跑没有形成有效自动对账回执。");
      }
      if (!result.repeatRun.sameSourceManifest || !result.repeatRun.localMarkerPreserved
        || !result.repeatRun.preexistingEntityIdsPreserved || result.repeatRun.duplicateIdentitySignatures.length) {
        throw new Error("同源复跑未维持来源指纹，或覆盖了隔离需求中的本地修改。");
      }
      if (Object.values(result.repeatRun.requirementCountDelta).some((delta) => delta < 0)) {
        throw new Error("同源复跑导致需求树已登记实体数量下降。");
      }
      result.runs.push({
        runId: repeatRun.id,
        status: repeatDetail.status,
        candidate: result.repeatRun.candidate,
        automaticReconcile: result.repeatRun.automaticReconcile,
      });
      result.checks.push({ name: "同源码复跑保持需求树与本地修改，并公共回读自动登记结果", status: "passed", runId: repeatRun.id });
      result.checks.push({ name: "同源复跑的原需求 ID 全部保留且无完全同父同标题重复项", status: "passed", runId: repeatRun.id });
      result.runIds = runIds;
      completedRunIds = [...runIds];
      result.runId = run.id;
      result.status = repeatDetail.status === "partial" || result.repeatRun.automaticReconcile.state === "partial"
        ? "partial-auto-registered" : "succeeded-auto-registered";
    } else {
      result.repeatSkippedReason = !shouldRepeat
        ? "CR151_REPEAT_RUN=0"
        : !repeatBudgetSufficient
          ? `模型代理剩余请求预算不足（${remainingRequests}，本模式复跑要求至少${repeatMinimumRequests}）`
          : "首次运行未自动登记可回读的 Story";
      result.repeatRun = { status: "skipped", reason: result.repeatSkippedReason };
    }
    result.runIds = [...completedRunIds];
    result.requirementsChangedByAutomaticReconcile = JSON.stringify(requirementsBefore) !== JSON.stringify(requirementsAfter);
    result.requirementsUnchanged = false;
  } else {
    result.requirementsUnchanged = JSON.stringify(requirementsBefore) === JSON.stringify(requirementsAfter);
  }
  result.sourceUnchanged = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter);
  result.sourceInputManifestHash = JSON.parse(readFileSync(manifestPath, "utf8")).sourceHash;
  if (sourceMode === "fixture") result.fixtureManifestHash = result.sourceInputManifestHash;
  if (flowVersion < 6) result.checks.push({ name: "候选阶段需求文件保持原样", status: result.requirementsUnchanged ? "passed" : "failed" });
  result.checks.push({ name: "冻结源码运行后保持原样", status: result.sourceUnchanged ? "passed" : "failed" });
  if ((flowVersion < 6 && !result.requirementsUnchanged) || !result.sourceUnchanged) throw new Error("隔离运行发生意外需求文件或源码变化。");
  result.status = flowVersion >= 6
    ? detail.status === "partial" || result.automaticReconcile?.state === "partial" ? "partial-auto-registered" : "succeeded-auto-registered"
    : "candidate-generated-needs-manual-audit";
  if (holdSession) {
    const frozenProjectPath = join(evidenceRoot, `fixture-initial-${verificationId}`);
    copyEvidenceProject(projectRoot, frozenProjectPath, run.id);
    const frozenManifestPath = join(evidenceRoot, `source-manifest-initial-${verificationId}.json`);
    writeFileSync(frozenManifestPath, readFileSync(manifestPath), { flag: "wx" });
    result.initialEvidenceProjectPath = relative(resolve("."), frozenProjectPath).replaceAll("\\", "/");
    result.initialSourceManifestPath = relative(resolve("."), frozenManifestPath).replaceAll("\\", "/");
    const requestedHoldMs = Number(process.env.CR151_HOLD_TIMEOUT_MS ?? 120 * 60 * 1000);
    if (!Number.isSafeInteger(requestedHoldMs) || requestedHoldMs <= 0 || requestedHoldMs > 120 * 60 * 1000) {
      throw new Error("隔离会话保留时间必须为不超过120分钟的正整数毫秒。");
    }
    const holdDeadline = Math.min(Date.now() + requestedHoldMs, relayRoute.expiresAt - 15000);
    if (holdDeadline <= Date.now()) throw new Error("模型代理即将到期，无法保留隔离会话。");
    sessionState = {
      schemaVersion: 1,
      status: "held",
      verificationId,
      sourceMode,
      sourceManifestPath: manifestPath,
      sourceInputManifestHash: result.sourceInputManifestHash,
      base,
      projectRoot,
      projectId: project.id,
      runId: run.id,
      flowId: saved.id,
      flowRevision: saved.revision,
      heldAt: new Date().toISOString(),
      holdDeadline,
      relayExpiresAt: relayRoute.expiresAt,
      releasePath: releaseSessionPath,
      candidatePath,
      comparisonPath,
      initialEvidenceProjectPath: frozenProjectPath,
      initialSourceManifestPath: frozenManifestPath,
    };
    mkdirSync(dirname(sessionStatePath), { recursive: true });
    writeFileSync(sessionStatePath, `${JSON.stringify(sessionState, null, 2)}\n`, { flag: "wx" });
    result.sessionStatePath = relative(resolve("."), sessionStatePath).replaceAll("\\", "/");
    result.session = { status: "held", holdDeadline };
    process.stdout.write(`${JSON.stringify({ status: "session-held", sessionStatePath, holdDeadline, releasePath: releaseSessionPath, message: "首轮证据已冻结；会话可继续通过原生桥进行人工审核和下一轮。票据保持限时，未自动接纳需求。" })}\n`);
    while (Date.now() < holdDeadline && !existsSync(releaseSessionPath)) {
      if (app.exitCode !== null || app.signalCode !== null) throw new Error("保留中的隔离应用已退出。");
      if (relay.exitCode !== null || relay.signalCode !== null) throw new Error("保留中的模型代理已退出。");
      await pause(1000);
    }
    if (existsSync(releaseSessionPath) && (lstatSync(releaseSessionPath).isSymbolicLink() || !statSync(releaseSessionPath).isFile())) {
      throw new Error("隔离会话释放标记无效。");
    }
    result.session = { ...result.session, status: existsSync(releaseSessionPath) ? "released" : "expired", endedAt: new Date().toISOString() };
    const currentState = JSON.parse(readFileSync(sessionStatePath, "utf8"));
    sessionState = { ...currentState, ...result.session };
    writeFileSync(sessionStatePath, `${JSON.stringify(sessionState, null, 2)}\n`);
    result.status = existsSync(releaseSessionPath) ? "candidate-generated-session-released-needs-manual-audit" : "candidate-generated-session-expired-needs-manual-audit";
  }
} catch (error) {
  result.status = "blocked-or-failed";
  failedBridgeCommand = lastBridgeCommand;
  result.error = {
    ...reasonDigest(String(error?.stack ?? error)),
    command: failedBridgeCommand,
    ...(!result.projectId ? { text: safeDiagnosticText(error?.stack ?? error, 2000) } : {}),
  };
  result.appEventsAtFailure = appEvents.slice();
  result.appStateAtFailure = app ? {
    pid: app.pid ?? null,
    exitCode: app.exitCode,
    signalCode: app.signalCode,
  } : null;
  if (!result.projectId && appStderr) result.appStderr = safeDiagnosticText(appStderr, 10000);
  if (!result.projectId && appStdout) result.appStdout = safeDiagnosticText(appStdout, 10000);
  process.exitCode = 1;
} finally {
  if (sessionState?.status === "held") {
    try {
      sessionState = { ...JSON.parse(readFileSync(sessionStatePath, "utf8")), status: "failed", endedAt: new Date().toISOString() };
      writeFileSync(sessionStatePath, `${JSON.stringify(sessionState, null, 2)}\n`);
    } catch {}
  }
  if (invoke && result.projectId && result.runId && app?.pid && app.exitCode === null && app.signalCode === null) {
    try {
      const finalDetail = await invoke("orchestration_run_get", { projectId: result.projectId, runId: result.runId });
      result.runStatus = finalDetail.status;
      const allNodes = [...(finalDetail.nodes ?? []), ...(finalDetail.history ?? [])];
      const diagnosedNodes = await Promise.all(allNodes.map(async (node) => ({
        ...nodeDiagnostic(node),
        messages: await messageDiagnostics(invoke, result.projectId, result.runId, node),
      })));
      const traces = Object.fromEntries(diagnosedNodes
        .filter((node) => Array.isArray(node.messages?.trace))
        .map((node) => [`${node.nodeId}#${node.attempt ?? 1}`, node.messages.trace]));
      result.nodes = diagnosedNodes.map(({ messages, ...node }) => ({
        ...node,
        messages: Object.fromEntries(Object.entries(messages ?? {}).filter(([key]) => key !== "trace")),
      }));
      if (Object.keys(traces).length) {
        const transcriptPath = join(evidenceRoot, `trace-${verificationId}.json`);
        mkdirSync(evidenceRoot, { recursive: true });
        writeFileSync(transcriptPath, `${JSON.stringify(traces, null, 2)}\n`, { flag: "wx" });
        result.transcriptPath = relative(resolve("."), transcriptPath).replaceAll("\\", "/");
      }
    } catch {
      result.diagnosticsUnavailable = true;
      result.diagnosticsUnavailableCommand = lastBridgeCommand;
    }
  } else if (result.projectId && result.runId && app && (!app.pid || app.exitCode !== null || app.signalCode !== null)) {
    result.diagnosticsUnavailable = true;
    result.diagnosticsUnavailableCommand = lastBridgeCommand;
  }
  if (requirementsRoot && requirementsBefore && existsSync(requirementsRoot)) {
    try {
      const requirementsAfter = hashTree(requirementsRoot);
      if (sessionState) {
        result.sessionRequirementsAfterHash = hashTreeSnapshot(requirementsAfter);
        result.sessionRequirementsUnchangedFromInitial = JSON.stringify(requirementsBefore) === JSON.stringify(requirementsAfter);
      } else {
        result.requirementsAfterHash = hashTreeSnapshot(requirementsAfter);
        result.requirementsUnchanged = JSON.stringify(requirementsBefore) === JSON.stringify(requirementsAfter);
      }
    } catch {
      result.requirementsHashUnavailable = true;
    }
  }
  if (sourceRoot && sourceBefore && existsSync(sourceRoot)) {
    try {
      const sourceAfter = sourceMode === "workspace-code-only"
        ? hashSelectedSources(sourceRoot, selectedSourceFiles)
        : hashTree(sourceRoot);
      if (sessionState) {
        result.sessionSourceAfterHash = hashTreeSnapshot(sourceAfter);
        result.sessionSourceUnchangedFromInitial = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter);
      } else {
        result.sourceAfterHash = hashTreeSnapshot(sourceAfter);
        result.sourceUnchanged = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter);
      }
    } catch {
      result.sourceHashUnavailable = true;
    }
  }
  if (app?.pid) {
    try { execFileSync("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); }
    catch {}
    if (app.exitCode === null && app.signalCode === null) {
      await Promise.race([new Promise((done) => app.once("close", done)), pause(8000)]);
    }
  }
  if (relay?.pid) {
    try { writeFileSync(relayStopPath, "stop\n", { flag: "wx" }); } catch {}
    relay.stdin?.end();
    if (relay.exitCode === null && relay.signalCode === null) {
      await Promise.race([new Promise((done) => relay.once("close", done)), pause(3000)]);
    }
    if (relay.exitCode === null && relay.signalCode === null) {
      try { execFileSync("taskkill.exe", ["/PID", String(relay.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch {}
      await Promise.race([new Promise((done) => relay.once("close", done)), pause(3000)]);
    }
  }
  if (existsSync(relayUsagePath) && !lstatSync(relayUsagePath).isSymbolicLink()
    && statSync(relayUsagePath).size <= 1024) {
    try {
      const usage = JSON.parse(readFileSync(relayUsagePath, "utf8"));
      if (usage.schemaVersion === 1 && usage.maxRequests === 64
        && Number.isSafeInteger(usage.requestCount) && usage.requestCount >= 0
        && usage.requestCount <= usage.maxRequests && typeof usage.requestLimitReached === "boolean") {
        result.modelRelayUsage = usage;
      }
    } catch {}
  }
  if (!result.modelRelayUsage) result.modelRelayUsageUnavailable = true;
  const appStopped = !app?.pid || app.exitCode !== null || app.signalCode !== null;
  const relayStopped = !relay?.pid || relay.exitCode !== null || relay.signalCode !== null;
  result.relayStopped = relayStopped;
  result.relayEvents = relayEvents;
  result.isolatedDirectoryCleaned = appStopped && relayStopped;
  if (appStopped && relayStopped) {
    try {
      if (sourceMode === "fixture" && result.projectId && result.runId && !sessionState
        && copyEvidenceProject(projectRoot, join(evidenceRoot, `fixture-${verificationId}`), completedRunIds.length ? completedRunIds : result.runId)) {
        result.evidenceProjectPath = relative(resolve("."), join(evidenceRoot, `fixture-${verificationId}`)).replaceAll("\\", "/");
      }
      if (manifestPath && existsSync(manifestPath) && !sessionState) {
        const manifestPathCopy = join(evidenceRoot, `source-manifest-${verificationId}.json`);
        mkdirSync(evidenceRoot, { recursive: true });
        writeFileSync(manifestPathCopy, readFileSync(manifestPath), { flag: "wx" });
        result.sourceManifestPath = relative(resolve("."), manifestPathCopy).replaceAll("\\", "/");
      }
    } catch {
      result.evidenceArchiveFailed = true;
    }
    if (sessionState && result.projectId) {
      try {
        const currentState = JSON.parse(readFileSync(sessionStatePath, "utf8"));
        const runIds = [...new Set([...(currentState.allowedRunIds ?? []), ...completedRunIds, result.runId])];
        const finalProjectPath = join(evidenceRoot, `fixture-final-${verificationId}`);
        if (copyEvidenceProject(projectRoot, finalProjectPath, runIds)) {
          result.finalEvidenceProjectPath = relative(resolve("."), finalProjectPath).replaceAll("\\", "/");
        }
        for (const revision of ["v2", "v3"]) {
          const currentManifestPath = `${projectRoot}.cr151-source-manifest-${revision}.json`;
          if (existsSync(currentManifestPath)) {
            const archivedManifestPath = join(dirname(sessionStatePath), `source-manifest-${revision}-${verificationId}.json`);
            writeFileSync(archivedManifestPath, readFileSync(currentManifestPath), { flag: "wx" });
          }
        }
        result.sessionCommandLog = (currentState.commandLog ?? []).map((item) => ({
          at: item.at,
          command: item.command,
          requestHash: item.requestHash,
          status: item.status,
          errorCode: item.errorCode,
          evidencePath: item.evidencePath,
        }));
      } catch {
        result.sessionEvidenceArchiveFailed = true;
      }
    }
    try {
      const actualBase = realpathSync(base);
      const isolatedChild = relative(realpathSync(tmpdir()), actualBase);
      if (lstatSync(base).isSymbolicLink() || isAbsolute(isolatedChild) || isolatedChild.startsWith("..")
        || isolatedChild.includes("/") || isolatedChild.includes("\\")
        || !basename(actualBase).startsWith("cr151-v5-live-")) {
        throw new Error("隔离目录清理边界核验失败。");
      }
      rmSync(base, { recursive: true, force: true });
    }
    catch { result.isolatedDirectoryCleaned = false; }
  }
  mkdirSync(evidenceRoot, { recursive: true });
  const reportPath = join(evidenceRoot, `run-${verificationId}.json`);
  writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ status: result.status, runId: result.runId, nodes: (result.nodes ?? []).map((node) => ({ nodeId: node.nodeId, attempt: node.attempt, status: node.status, failureClass: node.failureClass, reason: node.reason?.code, usage: node.usage, messages: node.messages?.count })), candidate: result.candidate, candidateCoverage: result.candidateCoverage, candidatePath: result.candidatePath, comparisonPath: result.comparisonPath, transcriptPath: result.transcriptPath, evidenceProjectPath: result.evidenceProjectPath, reportPath, error: result.error?.code ?? null }, null, 2)}\n`);
}
