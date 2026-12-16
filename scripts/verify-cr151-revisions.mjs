import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [argument, option] = process.argv.slice(2);
if (!argument || !isAbsolute(argument) || (option && option !== "--release") || process.argv.length > 4) {
  throw new Error("用法：node scripts/verify-cr151-revisions.mjs <session-state.json 绝对路径> [--release]");
}
const statePath = resolve(argument);
const evidenceRoot = realpathSync(resolve("docs/Test/cr151-effect/real-v5"));
const sessionDir = dirname(statePath);
const bridge = resolve("scripts/cr151-native-session.mjs");
const update = resolve("docs/Test/cr151-effect/fixture/update.mjs");
const output = join(sessionDir, "revisions");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
const save = (name, value) => writeFileSync(join(output, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
const requireCheck = (condition, message) => {
  if (!condition) throw new Error(message);
};
function readFile(path) {
  const info = lstatSync(path);
  requireCheck(info.isFile() && !info.isSymbolicLink() && realpathSync(path) === path && info.size <= 4 * 1024 * 1024,
    "隔离验证只读取受限目录内的普通文件。");
  return readFileSync(path);
}
const readJson = (path) => JSON.parse(readFile(path).toString("utf8"));
requireCheck(dirname(sessionDir) === evidenceRoot && basename(statePath) === "session-state.json"
  && realpathSync(sessionDir) === sessionDir && !lstatSync(sessionDir).isSymbolicLink(), "隔离会话路径无效。");
const state = readJson(statePath);
const { verificationId, projectId, flowId, runId, projectRoot, base, holdDeadline } = state;
requireCheck(state.schemaVersion === 1 && state.sourceMode === "fixture" && state.status === "held"
  && /^[0-9a-f-]{36}$/i.test(verificationId) && basename(sessionDir) === `session-${verificationId}`
  && Number.isSafeInteger(holdDeadline) && Date.now() < holdDeadline && !existsSync(output), "仅接受未执行本序列的有效预约夹具会话。");
requireCheck(dirname(base) === realpathSync(tmpdir()) && basename(base).startsWith("cr151-v5-live-")
  && realpathSync(base) === base && projectRoot === join(base, "project") && realpathSync(projectRoot) === projectRoot
  && readFile(join(base, ".cr151-native-validation")).toString() === "CR-151 isolated validation\n"
  && readFile(join(projectRoot, ".cr151-fixture")).toString().trim() === "cr151-reservation-v1", "拒绝操作夹具以外的目录。");
const manifestPath = (revision) => `${projectRoot}.cr151-source-manifest-${revision}.json`;
requireCheck(!existsSync(manifestPath("v2")) && !existsSync(manifestPath("v3")), "隔离项目已有后续版本。");
const initial = readJson(manifestPath("v1"));
requireCheck(initial.sourceHash === state.sourceInputManifestHash && initial.initialRequirements?.length > 0,
  "初始夹具清单与会话不符。");

function inventory(directory) {
  const entries = [];
  const visit = (path) => {
    const info = lstatSync(path);
    requireCheck(!info.isSymbolicLink() && realpathSync(path) === path, "隔离文件树包含链接。");
    if (info.isDirectory()) {
      for (const name of readdirSync(path).sort((left, right) => left.localeCompare(right))) visit(join(path, name));
    } else {
      const bytes = readFile(path);
      entries.push({ path: relative(projectRoot, path).replaceAll("\\", "/"), sha256: hash(bytes), byteLength: bytes.length });
    }
  };
  visit(join(projectRoot, directory));
  return entries;
}

function checkProject(revision) {
  const manifest = readJson(manifestPath(revision));
  const files = inventory("src");
  const sourceHash = digest([...inventory(".cr151-fixture"), ...files]);
  const requirementsHash = digest(inventory("docs/Plan"));
  requireCheck(manifest.fixture === "cr151-reservation-v1" && manifest.revision === revision
    && manifest.sourceHash === sourceHash && digest(manifest.files) === sourceHash, "源码指纹与冻结版本不一致。");
  requireCheck(requirementsHash === digest(initial.initialRequirements) && requirementsHash === digest(manifest.initialRequirements),
    "本地需求与初始清单不一致，停止后续运行。");
  const scope = files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
    .map((file) => ({ identity: file.sha256, path: file.path, size: file.byteLength }));
  return { revision, sourceHash, requirementsHash, sourceFiles: files.length, scopeHash: `sha256:${digest(scope)}` };
}

function invoke(command, args) {
  const request = join(output, `request-${randomUUID()}.json`);
  const timeout = Math.min(60000, holdDeadline - Date.now() - 5000);
  requireCheck(timeout > 0, "隔离会话即将到期，停止派发。");
  writeFileSync(request, JSON.stringify({ command, args: { projectId, ...args } }), { flag: "wx" });
  try {
    const response = JSON.parse(execFileSync(process.execPath, [bridge, statePath, request], {
      windowsHide: true, timeout, encoding: "utf8", maxBuffer: 12 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
    }));
    requireCheck(response.ok, `${command} 失败，详见隔离会话命令记录。`);
    return response.value;
  } finally {
    unlinkSync(request);
  }
}

async function extract(stage, before) {
  const plan = invoke("orchestration_plan_prepare", { flowId });
  requireCheck(plan.blockers?.length === 0 && plan.sourceScope?.manifestHash === before.scopeHash
    && plan.sourceScope.fileCount === before.sourceFiles, "运行计划未通过源码范围核对。");
  const run = invoke("orchestration_run_now", {
    flowId, requestId: randomUUID(), planHash: plan.planHash, sourceScopeHash: before.scopeHash, sourceConsent: true,
  });
  requireCheck(run.id && run.projectId === projectId && run.flowId === flowId, "运行归属异常。");
  stage.runId = run.id;
  const deadline = Math.min(holdDeadline - 15000, Date.now() + 30 * 60000);
  let detail = run;
  let lastStatus;
  while (Date.now() < deadline) {
    const nodes = detail.nodes.map(({ nodeId, status }) => ({ nodeId, status }));
    const status = JSON.stringify({ stage: stage.name, runId: run.id, status: detail.status, nodes });
    if (status !== lastStatus) process.stdout.write(`${status}\n`);
    lastStatus = status;
    stage.nodes = nodes;
    stage.runStatus = detail.status;
    requireCheck(!["cancelled", "failed", "waiting_human"].includes(detail.status), "本轮未能完成，后续版本停止。");
    if (detail.status === "succeeded") {
      requireCheck(nodes.some((node) => node.nodeId === "extract" && node.status === "succeeded"), "未生成完整候选。");
      const candidates = invoke("orchestration_reverse_candidates", { runId: run.id });
      const item = candidates.find((entry) => entry.runId === run.id && entry.status === "succeeded");
      const comparison = invoke("orchestration_reverse_reconcile_compare", { runId: run.id });
      return { candidate: item?.requirements, comparison };
    }
    await pause(4000);
    detail = invoke("orchestration_run_get", { runId: run.id });
    requireCheck(detail.id === run.id && detail.projectId === projectId, "收到其他运行的状态。");
  }
  invoke("orchestration_run_cancel", { runId: run.id });
  throw new Error("本轮达到时间上限，已请求停止。");
}

function record(stage, candidate, comparison) {
  requireCheck(candidate?.kind === "requirements_candidate" && candidate.schemaVersion === 1
    && candidate.manifestHash === stage.before.scopeHash && comparison.runId === stage.runId
    && comparison.projectId === projectId && comparison.sourceManifestHash === stage.before.scopeHash,
    "候选或对照结果与本轮冻结来源不符。");
  const proofs = new Map(inventory("src").map((file) => [file.path, file.sha256]));
  const refs = new Set();
  for (const evidence of candidate.evidenceRefs) {
    requireCheck(proofs.has(evidence.path) && evidence.sourceHash === `sha256:${proofs.get(evidence.path)}`
      && evidence.snapshotId === candidate.snapshotId, "候选引用了其他版本源码。");
    const lines = readFile(join(projectRoot, evidence.path)).toString().replace(/\n$/, "").split("\n").length;
    requireCheck(Number.isSafeInteger(evidence.startLine) && Number.isSafeInteger(evidence.endLine)
      && evidence.startLine >= 1 && evidence.endLine >= evidence.startLine && evidence.endLine <= lines, "候选证据越界。");
    refs.add(evidence.id);
  }
  const groups = ["epics", "features", "stories", "acceptanceCriteria"];
  for (const key of groups) {
    requireCheck(candidate[key].length > 0 && candidate[key].every((row) => row.evidenceRefs?.length
      && row.evidenceRefs.every((id) => refs.has(id))), "候选实体缺少有效证据。");
  }
  stage.counts = Object.fromEntries(groups.map((key) => [key, candidate[key].length]));
  stage.evidenceCount = refs.size;
  stage.validationStatus = candidate.validation?.status;
  stage.candidateHash = comparison.candidateHash;
  stage.criterionTextHash = digest(candidate.acceptanceCriteria.map(({ given, when, then }) => JSON.stringify([given, when, then])).sort());
  stage.hierarchy = comparison.items.map((item) => ({
    kind: item.kind, title: item.candidate.title, localEntityId: item.localEntityId, matchState: item.matchState,
    ruleValueHint: item.matchReason?.includes("请核对数值") ? item.matchReason : undefined,
  }));
  stage.blockReasons = comparison.blockReasons;
  stage.businessHours = [...new Set(JSON.stringify([candidate.stories, candidate.acceptanceCriteria])
    .match(/\d+\s*小时/g)?.map((quantity) => parseInt(quantity, 10)) ?? [])];
  save(`${stage.name}-candidate.json`, candidate);
  save(`${stage.name}-comparison.json`, comparison);
}

mkdirSync(output);
const report = { verificationId, projectId, flowId, scope: "只生成及对照候选，未接纳、未评分", stages: [] };
try {
  for (const name of ["v1", "v2", "v2-recheck", "v3"]) {
    const revision = name === "v2-recheck" ? "v2" : name;
    const stage = { name, status: "running" };
    report.stages.push(stage);
    if (name === "v2" || name === "v3") {
      checkProject(name === "v2" ? "v1" : "v2");
      execFileSync(process.execPath, [update, projectRoot, revision], { windowsHide: true, timeout: 30000, stdio: "ignore" });
    }
    stage.before = checkProject(revision);
    if (name === "v1") {
      stage.runId = runId;
      record(stage, readJson(join(evidenceRoot, `candidate-${verificationId}.json`)),
        readJson(join(evidenceRoot, `comparison-${verificationId}.json`)));
    } else {
      const { candidate, comparison } = await extract(stage, stage.before);
      record(stage, candidate, comparison);
    }
    stage.after = checkProject(revision);
    requireCheck(digest(stage.after) === digest(stage.before), "候选生成前后的项目指纹不一致。");
    stage.status = "candidate-compared";
    if (name === "v2-recheck") {
      const prior = report.stages.find((item) => item.name === "v2");
      stage.sameSource = stage.before.sourceHash === prior.before.sourceHash;
      stage.sameCriterionText = stage.criterionTextHash === prior.criterionTextHash;
      stage.sameTitlesAndMatches = digest(stage.hierarchy) === digest(prior.hierarchy);
      requireCheck(stage.sameSource, "复查源码版本已变化。");
    }
    process.stdout.write(`${JSON.stringify({ stage: name, status: stage.status, counts: stage.counts, businessHours: stage.businessHours })}\n`);
    save(`${name}-result.json`, stage);
  }
  report.status = "candidate-sequence-complete";
} catch (error) {
  report.status = "stopped";
  const stage = report.stages.at(-1);
  stage.status = "failed";
  stage.error = error.code ?? (error.cmd ? "child_process_failed" : error.message);
  process.stderr.write(`${stage.name} 失败，${stage.error}\n`);
  process.exitCode = 1;
} finally {
  save("summary.json", report);
  if (option === "--release" && Date.now() < holdDeadline) {
    execFileSync(process.execPath, [bridge, "--release", statePath], { windowsHide: true, timeout: 15000, stdio: "inherit" });
  }
}
