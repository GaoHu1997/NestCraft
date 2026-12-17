import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

const argumentsList = process.argv.slice(2);
const releaseOnly = argumentsList[0] === "--release";
const stateArg = releaseOnly ? argumentsList[1] : argumentsList[0];
const requestArg = releaseOnly ? null : argumentsList[1];
const outputArg = releaseOnly ? null : argumentsList[2];
if (!stateArg || !isAbsolute(stateArg) || (!releaseOnly && (!requestArg || !isAbsolute(requestArg) || (outputArg && !isAbsolute(outputArg))))) {
  throw new Error("用法：node scripts/cr151-native-session.mjs <session-state.json绝对路径> <request.json绝对路径> | node scripts/cr151-native-session.mjs --release <session-state.json绝对路径>");
}

const evidenceRoots = ["real-v5", "real-v6"].flatMap((version) => {
  const candidate = resolve(`docs/Test/cr151-effect/${version}`);
  return existsSync(candidate) && !lstatSync(candidate).isSymbolicLink() ? [realpathSync(candidate)] : [];
});
const statePath = resolve(stateArg);
const sessionDirectoryPath = dirname(statePath);
const sessionDirectory = realpathSync(sessionDirectoryPath);
const evidenceRoot = evidenceRoots.find((root) => sessionDirectory === join(root, basename(sessionDirectoryPath))
  && realpathSync(statePath).startsWith(`${root}${sep}`));
if (lstatSync(statePath).isSymbolicLink() || lstatSync(sessionDirectoryPath).isSymbolicLink()
  || !evidenceRoot) {
  throw new Error("session-state 必须位于 CR-151 隔离证据目录且不能是符号链接。");
}
const state = JSON.parse(readFileSync(statePath, "utf8"));
if (state.schemaVersion !== 1 || state.status !== "held" || !/^[0-9a-f-]{36}$/i.test(state.verificationId)
  || typeof state.projectId !== "string" || typeof state.flowId !== "string" || typeof state.runId !== "string"
  || ![undefined, "fixture", "workspace-code-only"].includes(state.sourceMode)
  || !Number.isSafeInteger(state.holdDeadline) || state.holdDeadline <= Date.now()) {
  throw new Error("CR-151 隔离会话状态无效或已释放。");
}
if (basename(sessionDirectoryPath) !== `session-${state.verificationId}`) {
  throw new Error("session-state 文件夹与验证编号不匹配。");
}

const base = resolve(state.base);
const tempRoot = realpathSync(tmpdir());
const baseReal = realpathSync(base);
const baseRelative = relative(tempRoot, baseReal);
const projectDirectory = join(baseReal, "project");
const validationMarker = join(baseReal, ".cr151-native-validation");
const fixtureMarker = join(baseReal, "project/.cr151-fixture");
if (lstatSync(base).isSymbolicLink() || isAbsolute(baseRelative) || baseRelative.startsWith("..")
  || baseRelative.includes(sep) || !basename(baseReal).startsWith("cr151-v5-live-")
  || state.projectRoot !== projectDirectory || lstatSync(projectDirectory).isSymbolicLink()
  || realpathSync(projectDirectory) !== projectDirectory
  || !existsSync(validationMarker) || lstatSync(validationMarker).isSymbolicLink()
  || !statSync(validationMarker).isFile() || readFileSync(validationMarker, "utf8") !== "CR-151 isolated validation\n"
  || !existsSync(fixtureMarker) || lstatSync(fixtureMarker).isSymbolicLink() || !statSync(fixtureMarker).isFile()) {
  throw new Error("隔离项目路径标记不匹配；拒绝调用原生桥。");
}

if (releaseOnly) {
  const releasePath = resolve(state.releasePath);
  const expectedReleasePath = join(baseReal, "release-session.stop");
  if (releasePath !== expectedReleasePath) {
    throw new Error("隔离会话释放路径无效。");
  }
  if (existsSync(releasePath)) {
    if (lstatSync(releasePath).isSymbolicLink() || !statSync(releasePath).isFile()
      || readFileSync(releasePath, "utf8") !== "release\n") {
      throw new Error("隔离会话释放标记无效。");
    }
  } else {
    writeFileSync(releasePath, "release\n", { flag: "wx" });
  }
  process.stdout.write(`${JSON.stringify({ status: "release-requested", verificationId: state.verificationId })}\n`);
  process.exit(0);
}

if (statSync(resolve(requestArg)).size > 4 * 1024 * 1024) throw new Error("隔离桥命令文件超过4MiB。");
const request = JSON.parse(readFileSync(resolve(requestArg), "utf8"));
const allowed = new Set([
  "orchestration_plan_prepare", "orchestration_run_now", "orchestration_run_get",
  "orchestration_run_retry", "orchestration_run_cancel", "orchestration_node_messages",
  "orchestration_reverse_candidates", "orchestration_reverse_candidates_page",
  "orchestration_reverse_reconcile_compare", "orchestration_reverse_reconcile_save",
  "orchestration_reverse_reconcile_prepare", "orchestration_reverse_reconcile_apply",
  "orchestration_reverse_reconcile_reconcile",
  "read_requirements", "read_doc",
]);
if (!request || !allowed.has(request.command) || typeof request.args !== "object" || request.args === null || Array.isArray(request.args)) {
  throw new Error("隔离桥命令或参数无效。");
}
if (request.command !== "read_doc" && request.args.projectId !== state.projectId) {
  throw new Error("隔离桥命令必须明确绑定当前隔离项目。");
}

const assertBoundIds = (value) => {
  if (Array.isArray(value)) return value.forEach(assertBoundIds);
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "projectId" && child !== state.projectId) throw new Error("拒绝操作隔离会话以外的项目。");
    if (key === "flowId" && child !== state.flowId) throw new Error("拒绝操作隔离会话以外的流程。");
    assertBoundIds(child);
  }
};
assertBoundIds(request.args);
const runBoundCommands = new Set([
  "orchestration_run_get", "orchestration_run_retry", "orchestration_run_cancel",
  "orchestration_node_messages", "orchestration_reverse_candidates",
  "orchestration_reverse_candidates_page", "orchestration_reverse_reconcile_compare",
  "orchestration_reverse_reconcile_save", "orchestration_reverse_reconcile_prepare",
]);
const runId = request.args.runId;
if (runBoundCommands.has(request.command)
  && (typeof runId !== "string" || !(state.allowedRunIds ?? [state.runId]).includes(runId))) {
  throw new Error("隔离会话拒绝未知 runId；只能操作本会话创建的运行。");
}
if (["orchestration_reverse_reconcile_apply", "orchestration_reverse_reconcile_reconcile"].includes(request.command)
  && (typeof request.args.planId !== "string" || !(state.allowedPlanIds ?? []).includes(request.args.planId))) {
  throw new Error("隔离会话拒绝未知 planId；只能应用本会话生成的预览计划。");
}
if (["orchestration_plan_prepare", "orchestration_run_now"].includes(request.command)
  && request.args.flowId !== state.flowId) {
  throw new Error("隔离会话只能执行本会话的逆向流程。");
}
if (request.command === "read_requirements" && request.args.projectId !== state.projectId) {
  throw new Error("read_requirements 只能读取当前隔离项目。");
}
if (request.command === "read_doc") {
  const source = request.args.sourceUri;
  if (typeof source !== "string" || !isAbsolute(source)) throw new Error("read_doc 只接受隔离项目内的绝对路径。");
  const canonicalProject = realpathSync(join(baseReal, "project"));
  const canonicalSource = realpathSync(source);
  if (!canonicalSource.startsWith(`${canonicalProject}${sep}`)) throw new Error("read_doc 路径超出隔离项目。");
}

const requestId = `${state.verificationId}-external-${randomUUID()}`;
const requestDirectory = join(baseReal, "native-ipc/requests");
const requestPath = join(requestDirectory, `${requestId}.json`);
const responsePath = join(baseReal, "native-ipc/responses", `${requestId}.json`);
const temporaryPath = join(requestDirectory, `${requestId}.tmp`);
for (const directory of [join(baseReal, "native-ipc"), requestDirectory, dirname(responsePath)]) {
  if (lstatSync(directory).isSymbolicLink() || realpathSync(directory) !== directory || !statSync(directory).isDirectory()) {
    throw new Error("隔离桥目录必须是本会话的真实目录。");
  }
}
const requestTimeout = Number(process.env.CR151_SESSION_IPC_TIMEOUT_MS ?? 300000);
if (!Number.isSafeInteger(requestTimeout) || requestTimeout <= 0 || requestTimeout > 300000) {
  throw new Error("IPC 等待时间必须为不超过300000的正整数毫秒。");
}
process.once("exit", () => {
  for (const path of [temporaryPath, requestPath, responsePath]) {
    try {
      if (!existsSync(path)) continue;
      const metadata = lstatSync(path);
      if (!metadata.isSymbolicLink() && metadata.isFile()) rmSync(path);
    } catch {}
  }
});
writeFileSync(temporaryPath, JSON.stringify({ requestId, command: request.command, args: request.args }), { flag: "wx" });
renameSync(temporaryPath, requestPath);

const deadline = Math.min(Date.now() + requestTimeout, state.holdDeadline);
let response;
while (Date.now() < deadline) {
  if (existsSync(responsePath)) {
    if (lstatSync(responsePath).isSymbolicLink() || statSync(responsePath).size > 4 * 1024 * 1024) {
      throw new Error("原生桥响应无效或超过4MiB。");
    }
    response = JSON.parse(readFileSync(responsePath, "utf8"));
    break;
  }
  await new Promise((done) => setTimeout(done, 250));
}
if (!response) throw new Error("等待隔离项目原生 IPC 超时。");
const sanitize = (value) => String(value ?? "")
  .replaceAll(baseReal, "<isolated>")
  .replace(/\b(authorization)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^\s,;"']+/gi, "$1=[REDACTED]")
  .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
  .replace(/(["']?\b(?:api[_-]?key|access[_-]?token|secret[_-]?key)\b["']?\s*[:=]\s*["']?)[^"'`\s,;}\]]+(\s*["']?)/gi, "$1[REDACTED]$2")
  .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]");
const sanitizeValue = (value) => {
  if (typeof value === "string") return sanitize(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    /^(?:authorization|api[_-]?key|access[_-]?token|secret[_-]?key|token)$/i.test(key) ? "[REDACTED]" : sanitizeValue(child),
  ]));
};
const safeResponse = sanitizeValue(response);

const requestDirectoryForLog = dirname(statePath);
const updatedStatePath = statePath;
const sessionEvidenceDirectory = requestDirectoryForLog;
let evidencePath = null;
if (safeResponse.ok && ["orchestration_reverse_candidates", "orchestration_reverse_reconcile_compare", "orchestration_reverse_reconcile_apply", "orchestration_reverse_reconcile_reconcile"].includes(request.command)) {
  const suffix = Date.now();
  const filePath = join(sessionEvidenceDirectory, `${request.command}-${suffix}.json`);
  const serialized = `${JSON.stringify(safeResponse.value, null, 2)}\n`;
  writeFileSync(filePath, serialized, { flag: "wx" });
  evidencePath = relative(evidenceRoot, filePath).replaceAll("\\", "/");
  if (request.command === "orchestration_reverse_candidates" && typeof runId === "string") {
    const projectSnapshot = join(sessionEvidenceDirectory, `project-${runId}-${requestId}`);
    mkdirSync(projectSnapshot, { recursive: true });
    const manifest = findMatchingManifest(projectDirectory, state);
    const projectPaths = state.sourceMode === "workspace-code-only"
      ? [".cr151-fixture", "docs/Plan", ...manifest.value.files.map((file) => file.path)]
      : [".cr151-fixture", "src", "docs/Plan"];
    for (const relativePath of [...new Set(projectPaths)]) {
      const sourcePath = join(baseReal, "project", relativePath);
      if (existsSync(sourcePath)) {
        const details = lstatSync(sourcePath);
        if (details.isSymbolicLink() || (!details.isDirectory() && !details.isFile())) {
          throw new Error("隔离项目快照拒绝符号链接或特殊文件。");
        }
        const targetPath = join(projectSnapshot, relativePath);
        if (details.isDirectory()) {
          mkdirSync(dirname(targetPath), { recursive: true });
          copyTreeNoLinks(sourcePath, targetPath);
        } else {
          mkdirSync(dirname(targetPath), { recursive: true });
          writeFileSync(targetPath, readFileSync(sourcePath), { flag: "wx" });
        }
      }
    }
    const runArtifacts = join(baseReal, "project/.nestcraft/orchestration-runs", runId);
    if (existsSync(runArtifacts)) {
      const targetArtifacts = join(projectSnapshot, ".nestcraft/orchestration-runs", runId);
      mkdirSync(dirname(targetArtifacts), { recursive: true });
      copyTreeNoLinks(runArtifacts, targetArtifacts);
    }
    let sourceManifestPath = null;
    if (manifest) {
      const manifestTarget = join(sessionEvidenceDirectory, `source-manifest-${runId}-${requestId}.json`);
      writeFileSync(manifestTarget, `${JSON.stringify(manifest.value, null, 2)}\n`, { flag: "wx" });
      sourceManifestPath = relative(evidenceRoot, manifestTarget).replaceAll("\\", "/");
    }
    evidencePath = relative(evidenceRoot, projectSnapshot).replaceAll("\\", "/");
    state.lastCandidateRunId = runId;
    state.lastCandidateSourceManifestHash = manifest?.value?.sourceHash ?? null;
    state.lastCandidateManifestPath = sourceManifestPath;
  }
}
const commandLog = Array.isArray(state.commandLog) ? state.commandLog : [];
commandLog.push({
  at: new Date().toISOString(),
  command: request.command,
  requestHash: createHash("sha256").update(JSON.stringify(request.args)).digest("hex"),
  status: safeResponse.ok ? "completed" : "failed",
  errorCode: safeResponse.ok ? null : String(safeResponse.error ?? "IPC_FAILED").match(/^[A-Za-z0-9_-]+/)?.[0] ?? "IPC_FAILED",
  evidencePath,
});
state.commandLog = commandLog;
if (request.command === "orchestration_run_now" && safeResponse.ok && typeof safeResponse.value?.id === "string") {
  state.allowedRunIds = [...new Set([...(state.allowedRunIds ?? [state.runId]), safeResponse.value.id])];
}
if (request.command === "orchestration_reverse_reconcile_prepare" && safeResponse.ok
  && typeof safeResponse.value?.planId === "string") {
  state.allowedPlanIds = [...new Set([...(state.allowedPlanIds ?? []), safeResponse.value.planId])];
}
state.lastCommandAt = new Date().toISOString();
const stateTemp = join(requestDirectoryForLog, `.session-state-${randomUUID()}.tmp`);
writeFileSync(stateTemp, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx" });
renameSync(stateTemp, updatedStatePath);

if (outputArg) {
  const outputPath = resolve(outputArg);
  const outputParent = realpathSync(dirname(outputPath));
  if (!outputParent.startsWith(`${evidenceRoot}${sep}`) || existsSync(outputPath)
    || (lstatSync(dirname(outputPath)).isSymbolicLink())) {
    throw new Error("输出只能写入 CR-151 隔离证据目录内的新文件。");
  }
  writeFileSync(outputPath, `${JSON.stringify(safeResponse, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${JSON.stringify({ ok: safeResponse.ok, outputPath: relative(evidenceRoot, outputPath).replaceAll("\\", "/") })}\n`);
} else {
  process.stdout.write(`${JSON.stringify(safeResponse, null, 2)}\n`);
}

function copyTreeNoLinks(source, target) {
  const metadata = lstatSync(source);
  if (metadata.isSymbolicLink()) throw new Error("隔离证据目录拒绝复制符号链接。");
  if (metadata.isDirectory()) {
    mkdirSync(target, { recursive: false });
    for (const name of readdirSync(source)) {
      copyTreeNoLinks(join(source, name), join(target, name));
    }
    return;
  }
  if (!metadata.isFile()) throw new Error("隔离证据目录拒绝复制特殊文件。");
  writeFileSync(target, readFileSync(source), { flag: "wx" });
}

function findMatchingManifest(project, state) {
  if (state.sourceMode === "workspace-code-only") {
    const expectedManifestPath = `${project}.cr151-source-manifest-v1.json`;
    if (state.sourceManifestPath !== expectedManifestPath
      || lstatSync(expectedManifestPath).isSymbolicLink()
      || !lstatSync(expectedManifestPath).isFile()
      || statSync(expectedManifestPath).size > 2 * 1024 * 1024) {
      throw new Error("当前源码清单路径或文件属性无效，拒绝归档候选。");
    }
    const value = JSON.parse(readFileSync(expectedManifestPath, "utf8"));
    if (value.fixture !== "cr151-current-workspace-code-v1" || !["workspace-v1", "workspace-v2"].includes(value.revision)
      || !Array.isArray(value.files) || value.files.length > 3000
      || value.sourceHash !== createHash("sha256").update(JSON.stringify(value.files)).digest("hex")
      || value.sourceHash !== state.sourceInputManifestHash) {
      throw new Error("当前源码清单版本或哈希不匹配，拒绝归档候选。");
    }
    let totalBytes = 0;
    const seenPaths = new Set();
    for (const file of value.files) {
      const path = file?.path;
      if (typeof path !== "string" || !path || path.includes("\\") || path.startsWith("/")
        || path.split("/").some((part) => !part || part === "." || part === "..")
        || seenPaths.has(path) || !/^[a-f0-9]{64}$/.test(file.sha256)
        || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0) {
        throw new Error("当前源码清单包含无效路径或文件指纹，拒绝归档候选。");
      }
      seenPaths.add(path);
      const absolute = join(project, path);
      const details = lstatSync(absolute);
      const canonical = realpathSync(absolute);
      if (!details.isFile() || details.isSymbolicLink()
        || !canonical.toLowerCase().startsWith(`${project.toLowerCase()}${sep}`)) {
        throw new Error("当前源码清单路径超出隔离项目或不是普通文件。");
      }
      const bytes = readFileSync(absolute);
      if (bytes.length !== file.byteLength
        || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
        throw new Error("候选运行期间冻结源码发生变化，拒绝归档。");
      }
      totalBytes += bytes.length;
      if (totalBytes > 128 * 1024 * 1024) throw new Error("当前源码清单超过128MiB归档上限。");
    }
    return { value, path: expectedManifestPath };
  }
  const current = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const absolute = join(directory, name);
      const metadata = lstatSync(absolute);
      if (metadata.isSymbolicLink()) throw new Error("冻结源码包含符号链接，拒绝归档。");
      const path = relative(project, absolute).replaceAll("\\", "/");
      if (metadata.isDirectory()) {
        if (path === "src" || path.startsWith("src/")) visit(absolute);
      } else if (metadata.isFile() && (path === ".cr151-fixture" || path.startsWith("src/"))) {
        const bytes = readFileSync(absolute);
        current.push({ path, sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length });
      }
    }
  };
  visit(project);
  current.sort((left, right) => left.path.localeCompare(right.path));
  for (const revision of ["v3", "v2", "v1"]) {
    const path = `${project}.cr151-source-manifest-${revision}.json`;
    if (!existsSync(path) || lstatSync(path).isSymbolicLink()) continue;
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value.revision !== revision || value.fixture !== "cr151-reservation-v1"
      || value.sourceHash !== createHash("sha256").update(JSON.stringify(value.files)).digest("hex")
      || JSON.stringify(value.files) !== JSON.stringify(current)) continue;
    return { value, path };
  }
  return null;
}
