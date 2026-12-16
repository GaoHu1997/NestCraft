// Dedicated synthetic native-host suite. No URL or browser injection entry; exact backend double gate required.
import { invoke, type RequirementNode } from "../api";
import type { FlowDefinition, PlanPrepare, RunDetail, SaveFlowInput } from "../modules/orchestration/types";

interface CaseConfig { id: "frontend-only" | "backend-only" | "mixed"; projectRoot: string; expected: { epics: number; features: number; stories: number; acceptanceCriteria: number } }
interface SuiteConfig { suite: string; mode: string; baseUrl: string; cases: CaseConfig[]; timeoutMs: number }
interface CaseEvidence { caseId: string; status: string; checks: string[]; projectId?: string; flowId?: string; runId?: string; draft?: unknown; plan?: unknown; final?: RunDetail; requirements?: RequirementNode[]; candidatePage?: unknown; candidateHash?: string; candidateReceipt?: unknown; error?: string }
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected native JSON object");
  return value as Record<string, unknown>;
};
const array = (value: unknown): unknown[] => { if (!Array.isArray(value)) throw new Error("Expected native array"); return value; };
const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
const flatten = (nodes: RequirementNode[]): RequirementNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
// Native Value and typed struct serialization may differ only in object key order.
// Keep every field and array order; missing/null remain distinct so a real contract change still fails.
export const canonicalNativeJson = (value: unknown): string => {
  const normalize = (item: unknown): unknown => Array.isArray(item) ? item.map(normalize)
    : item !== null && typeof item === "object" ? Object.fromEntries(Object.keys(item).sort().map(key => [key, normalize((item as Record<string, unknown>)[key])])) : item;
  return JSON.stringify(normalize(value));
};

// The legacy fs_read_file caps 1MiB. Full-run originals use the existing root/window-bound byte reader.
export async function readFullCandidateArtifact(rootUri: string, path: string, expectedHash: string, call: typeof invoke = invoke): Promise<{ text: string; sourceHash: string }> {
  const info = await call<{ docId: string; revision: string; sizeBytes: string; encoding: string; initialCursor: string }>("fs_perf_open_document", { rootUri, path });
  try {
    if (info.encoding !== "utf-8" || Number(info.sizeBytes) > 8 * 1024 * 1024) throw new Error("Candidate original encoding/size exceeds its native contract");
    let cursor = info.initialCursor, end = 0, text = "";
    while (true) {
      const page = await call<{ text: string; sourceStartByte: string; sourceEndByte: string; nextCursor: string | null; eof: boolean; sourceHash: string | null }>("fs_perf_read_window", { rootUri, docId: info.docId, revision: info.revision, cursor });
      if (Number(page.sourceStartByte) !== end || Number(page.sourceEndByte) < end) throw new Error("Candidate source windows are noncontiguous");
      text += page.text; end = Number(page.sourceEndByte);
      if (page.eof) {
        if (end !== Number(info.sizeBytes) || page.sourceHash !== expectedHash) throw new Error("Candidate original complete byte hash mismatch");
        return { text, sourceHash: page.sourceHash };
      }
      if (!page.nextCursor || Number(page.nextCursor) !== end || end <= Number(cursor)) throw new Error("Candidate source window failed to advance");
      cursor = page.nextCursor;
    }
  } finally { await call("fs_perf_close_document", { rootUri, docId: info.docId }).catch(() => {}); }
}

export async function runReverseCoverageSuite(): Promise<void> {
  // Re-check immediately before loading any fixture configuration or invoking project/provider writes.
  if (!await invoke<boolean>("smoke_reverse_coverage_flag")) return;
  const records: CaseEvidence[] = [];
  const report: Record<string, unknown> = {
    suite: "reverse-coverage-native-20261211", status: "running", startedAt: new Date().toISOString(), records,
    scope: "Deterministic protocol CLI stand-in + real native IPC/default template/host validation/registration/restricted stdio gateway. Not installed CLI/model semantic quality, similarity or user acceptance.",
    unverified: ["Real installed CLI local-model integration (agent996 probe is separate)", "Negative/security/resume scenarios", "Design/software visual comparison and UI-SCROLL-001 dynamic evidence", "Model discovery/semantic completeness/similarity", "User acceptance"],
  };
  const persist = async () => {
    await invoke<string>("smoke_report_write", { content: JSON.stringify(report, null, 2) });
  };
  try {
    const config = await invoke<SuiteConfig>("smoke_reverse_coverage_config");
    if (config.mode === "real-model-experiment") {
      await runRealModelExperiment(object(config), report, persist);
      return;
    }
    if (config.suite !== report.suite || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(config.baseUrl)) throw new Error("Invalid dedicated native suite configuration");
    if (config.cases.map(item => item.id).join(",") !== "frontend-only,backend-only,mixed") throw new Error("Only the three owned synthetic fixture cases may run");
    const sdk = await invoke<{ id: string; enabled: boolean; installState: string }[]>("sdk_list");
    if (!sdk.some(row => row.id === "claude" && row.enabled && row.installState === "installed")) throw new Error("The explicitly staged Claude protocol fixture is unavailable");
    await invoke("set_setting", { key: "memory.extract.enabled", value: "0" });
    await invoke("set_setting", { key: "chat.title.semantic.enabled", value: "0" });
    for (const fixture of config.cases) {
      const evidence: CaseEvidence = { caseId: fixture.id, status: "running", checks: [] }; records.push(evidence);
      const check = (name: string, passed: unknown) => { if (!passed) throw new Error(`${fixture.id}: ${name}`); evidence.checks.push(name); };
      try {
        const model = "reverse-native-fixture";
        const providerId = await invoke<string>("provider_save", { draft: { id: null, name: `Native fixture ${fixture.id}`, protocol: "anthropic", apiMode: "Anthropic", disabled: false, headersJson: null,
          keys: [{ id: null, alias: "synthetic fixture only", secret: "synthetic-not-a-real-credential", enabled: true, protocol: "", models: [] }],
          endpoints: [{ id: null, protocol: "anthropic", baseUrl: config.baseUrl, enabled: true }],
          models: [{ id: null, modelId: model, displayName: model, text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192 }] } });
        await invoke("set_setting", { key: "chat.lastModel", value: JSON.stringify({ providerId, modelId: model }) });
        const project = await invoke<{ id: string }>("create_project", { name: `Native fixture ${fixture.id}`, kind: "code", rootUri: fixture.projectRoot });
        evidence.projectId = project.id;
        await invoke("orchestration_authorize", { projectId: project.id, enabled: true, reason: "Owned synthetic source, deterministic protocol CLI, loopback-only provider" });
        const draft = await invoke<{ definition: FlowDefinition; templateVersion: number }>("orchestration_reverse_default", { projectId: project.id });
        evidence.draft = draft;
        const definition = draft.definition;
        check("IPC returned genuine 18-node/24-edge reverse v4", draft.templateVersion === 4 && definition.nodes.length === 18 && definition.edges.length === 24
          && definition.nodes.some(node => node.id === "start" && node.config.templateRef === "reverse" && node.config.templateVersion === 4 && node.config.reverseAugmentationVersion === 1));
        // Host-plumbing controls keep the native topology/prompts; only choose the explicit source-only mode.
        definition.nodes.find(node => node.type === "start")!.config.reverseMode = "source-only";
        check("Both default review nodes require restricted artifact reads", definition.nodes.filter(node => node.type === "review").every(node => node.config.reviewInputMode === "restricted_artifact_read"));
        check("Native default validates without synthetic rewriting", (await invoke<unknown[]>("orchestration_flow_validate", { definition })).length === 0);
        const input: SaveFlowInput = { projectId: project.id, scope: "code", id: null, name: `Native IPC default ${fixture.id}`, description: "Unmodified IPC reverse default with deterministic fixture outputs; not semantic quality evidence", revision: 0, definition };
        const saved = await invoke<{ id: string; revision: number; definition: FlowDefinition }>("orchestration_flow_save", { input });
        evidence.flowId = saved.id;
        check("Saved native flow preserves the actual default", canonicalNativeJson(saved.definition) === canonicalNativeJson(definition));
        const target = { projectId: project.id, flowId: saved.id };
        await invoke("orchestration_flow_publish", { ...target, revision: saved.revision });
        const plan = await invoke<PlanPrepare>("orchestration_plan_prepare", target); evidence.plan = plan;
        check("Published native plan has no blockers and a complete frozen inventory", plan.blockers.length === 0 && !!plan.sourceScope?.fileCount && !plan.sourceScope.truncated);
        const running = await invoke<{ id: string }>("orchestration_run_now", { ...target, requestId: crypto.randomUUID(), planHash: plan.planHash, sourceScopeHash: plan.sourceScope?.manifestHash, sourceConsent: true });
        evidence.runId = running.id; await persist();
        const deadline = Date.now() + Math.min(300000, config.timeoutMs);
        let final: RunDetail;
        while (true) {
          final = await invoke<RunDetail>("orchestration_run_get", { projectId: project.id, runId: running.id });
          evidence.final = final;
          if (["succeeded", "failed", "cancelled", "waiting_human"].includes(final.status)) break;
          if (Date.now() >= deadline) {
            // Cancellation uses the native API; do not leave an unobserved fixture run active.
            await invoke("orchestration_run_cancel", { projectId: project.id, runId: running.id }).catch(() => {});
            throw new Error("Native fixture deadline exceeded; cancellation requested, completion unknown");
          }
          await pause(250);
        }
        check("Native run and all 18 nodes reached succeeded", final.status === "succeeded" && final.nodes.length === 18 && final.nodes.every(node => node.status === "succeeded"));
        const snapshotId = final.nodes.find(node => node.nodeId === "scan")?.artifact?.snapshotId;
        for (const id of ["scan", "evidence-interaction", "evidence-service", "evidence-integration", "extract"]) {
          const node = final.nodes.find(item => item.nodeId === id)!;
          check(`${id} has a real CLI attempt and sealed originals`, !!node.executionAttemptId && !!node.executionTaskId && node.artifact?.artifactStatus === "sealed" && array(node.artifact.originals).length > 0);
          check(`${id} bound to the same source snapshot`, typeof snapshotId === "string" && node.artifact?.snapshotId === snapshotId);
        }
        const extract = final.nodes.find(node => node.nodeId === "extract")!;
        const receipt = object(JSON.parse(extract.output ?? "null"));
        const candidate = object(receipt.candidate);
        check("Host registered and read back the complete validated candidate", object(receipt.receipt).visible === true && object(candidate.validation).status === "valid"
          && array(candidate.epics).length === fixture.expected.epics && array(candidate.features).length === fixture.expected.features
          && array(candidate.stories).length === fixture.expected.stories && array(candidate.acceptanceCriteria).length === fixture.expected.acceptanceCriteria);
        const candidates = await invoke<{ items: unknown[]; offset: number; total: number; hasMore: boolean }>("orchestration_reverse_candidates_page", { projectId: project.id, runId: running.id, offset: 0, limit: 1 });
        evidence.candidatePage = candidates;
        check("Run-scoped candidate API returns this extract attempt, not cumulative requirements", candidates.offset === 0 && candidates.total === 1 && !candidates.hasMore && candidates.items.length === 1);
        const item = object(candidates.items[0]);
        const queried = object(item.requirements);
        check("Run-scoped query exposes full E/F/S/structured AC and the exact native candidate", item.runId === running.id && item.nodeRunId === extract.id && item.attempt === extract.attempt
          && queried.kind === "requirements_candidate" && queried.schemaVersion === 1
          && array(queried.epics).length === fixture.expected.epics && array(queried.features).length === fixture.expected.features
          && array(queried.stories).length === fixture.expected.stories && array(queried.acceptanceCriteria).length === fixture.expected.acceptanceCriteria
          && canonicalNativeJson(queried) === canonicalNativeJson(candidate));
        const candidateHandoff = object(extract.artifact?.candidateHandoff);
        const candidateBody = await invoke<string>("fs_read_file", { rootUri: fixture.projectRoot, path: candidateHandoff.path });
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(candidateBody));
        const candidateHash = `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
        evidence.candidateHash = candidateHash;
        evidence.candidateReceipt = receipt.receipt;
        check("Full queried candidate matches sealed original hash and real registration receipt", candidateHash === candidateHandoff.hash
          && canonicalNativeJson(JSON.parse(candidateBody)) === canonicalNativeJson(queried) && object(receipt.receipt).visible === true);
        const allCandidates = await invoke<unknown[]>("orchestration_reverse_candidates", { projectId: project.id, runId: running.id });
        check("Nonpaged run-scoped API agrees with the explicit candidate page", canonicalNativeJson(allCandidates) === canonicalNativeJson(candidates.items));
        const tree = await invoke<RequirementNode[]>("read_requirements", { projectId: project.id }); evidence.requirements = tree;
        const rows = flatten(tree);
        check("Requirements page exposes exact E/F/S counts", rows.filter(row => row.kind === "epic").length === fixture.expected.epics
          && rows.filter(row => row.kind === "feature").length === fixture.expected.features && rows.filter(row => row.kind === "story").length === fixture.expected.stories);
        for (const row of rows.filter(item => ["epic", "feature", "story"].includes(item.kind))) {
          const content = await invoke<string>("read_doc", { sourceUri: row.sourceUri });
          check(`${row.entityId} has visible real body and parent identity`, content.length > 0 && (row.kind === "epic" || rows.some(parent => parent.entityId === row.parentId)));
        }
        for (const id of ["prd", "lld", "db", "ui"]) {
          const document = object(JSON.parse(final.nodes.find(node => node.nodeId === id)?.output ?? "null"));
          const documents = array(document.documents);
          check(`${id} has actual host readback or explicit not-applicable reason`, documents.length > 0 ? object(document.receipt).readBack === true : typeof document.notApplicable === "string" && document.notApplicable.length > 0);
          for (const raw of documents) {
            const item = object(raw);
            const actual = await invoke<string>("fs_read_file", { rootUri: fixture.projectRoot, path: item.path });
            check(`${id} persisted body matches the native receipt`, actual === item.content);
          }
        }
        check("Both native reviews completed genuine restricted-read host checks", final.nodes.filter(node => node.type === "review").every(node => node.review?.conclusion?.verdict === "pass" && node.review.messages.length >= 2));
        evidence.status = "host-fixture-checks-passed-not-semantic-acceptance";
      } catch (error) { evidence.status = "failed-or-unverified"; evidence.error = String(error); }
      await persist();
    }
    report.status = records.length === 3 && records.every(row => row.status === "host-fixture-checks-passed-not-semantic-acceptance")
      ? "host-fixture-checks-passed-not-semantic-acceptance" : "failed-or-unverified";
  } catch (error) { report.status = "blocked-or-failed"; report.error = String(error); }
  finally { report.endedAt = new Date().toISOString(); await persist(); }
}

export async function initializeRealFullSdk(projectRoot: string, call: typeof invoke = invoke): Promise<Record<string, unknown>> {
  const normalizePath = (path: string) => path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").toLowerCase();
  const root = normalizePath(projectRoot);
  if (!root.endsWith("/projects/mixed")) throw new Error("Full SDK registration requires the owned mixed project");
  const expected = root.slice(0, -"/projects/mixed".length) + "/cli/claude.exe";
  const detected = await call<{ id: string; enabled: boolean; installState: string; version: string | null }>("sdk_detect_one", { sdkId: "claude", force: true });
  if (detected.id !== "claude" || !detected.enabled || detected.installState !== "installed" || !/^2\.1\.345(?:\s|$)/.test(detected.version ?? "")) throw new Error("Real Claude SDK detection must report verified version 2.1.345, not a mock version");
  await call("smoke_use_real_cli", { cliId: "claude" });
  const snapshot = await call<{ states: { id: string; enabled: boolean; installState: string; version: string | null; path: string | null }[] }>("sdk_snapshot");
  const state = snapshot.states.find(item => item.id === "claude");
  if (!state?.enabled || state.installState !== "installed" || state.version !== detected.version || typeof state.path !== "string" || normalizePath(state.path) !== expected) throw new Error("Public SDK snapshot must preserve the real version and exact owned CLI path");
  return { id: state.id, installState: state.installState, version: state.version, path: "<OWNED_ROOT>/cli/claude.exe", registration: "real public detection + PATH registration" };
}

async function runRealModelExperiment(config: Record<string, unknown>, report: Record<string, unknown>, persist: () => Promise<void>): Promise<void> {
  if (config.baseUrl !== "http://127.0.0.1:3425" || !["group/free-model", "group/gpt-6.1-sol"].includes(String(config.model)) || config.parallelism !== 2 || config.timeoutMs !== 7200000) throw new Error("Explicit full experiment contract mismatch");
  const reservation = object(config.reservation);
  if (config.model === "group/gpt-6.1-sol" && (config.experimentId !== "reverse-augmentation-20261212" || reservation.amendmentId !== "gpt-6_1-sol-20261212" || !/^[a-f0-9]{64}$/.test(String(reservation.amendmentSha256)) || reservation.model !== config.model || reservation.endpoint !== config.baseUrl || ![2, 3].includes(Number(reservation.slot)))) throw new Error("Explicit immutable model amendment required");
  if (![1, 2, 3].includes(Number(reservation.slot)) || typeof reservation.requestId !== "string") throw new Error("Full experiment requires a global reserved slot");
  const cases = array(config.cases);
  if (cases.length !== 1 || object(cases[0]).id !== "mixed") throw new Error("Full experiment only accepts the owned mixed source root");
  const projectRoot = object(cases[0]).projectRoot;
  report.mode = "real-model-experiment";
  report.scope = "Explicit loopback real-model run of the native reverse v3 template. Full source-only candidate collection; no A input, fixed counts or implied pass.";
  report.reservation = reservation;
  report.sourcePolicy = config.sourcePolicy;
  const record: Record<string, unknown> = { caseId: "mixed", mode: "real-model-experiment", status: "preparing", candidates: [], checks: [] };
  report.records = [record];
  const checks = record.checks as string[];
  const demand = (name: string, ok: unknown) => { if (!ok) throw new Error(name); checks.push(name); };
  let projectId: string | undefined, runId: string | undefined;
  try {
    // Fresh full data has no SDK detection cache. Real public detection precedes the native default;
    // never use SMOKE_MOCKBIN (which fabricates 9.9.9-mock) or write installed state directly.
    record.sdk = await initializeRealFullSdk(String(projectRoot));
    checks.push("Real public SDK detection preserved 2.1.345 and the exact owned CLI path");
    const provider = await invoke<{ providerId: string; model: string }>("smoke_reverse_coverage_provider");
    demand("Backend created an explicit provider without exposing its key", typeof provider.providerId === "string" && provider.model === config.model);
    await invoke("set_setting", { key: "memory.extract.enabled", value: "0" });
    await invoke("set_setting", { key: "chat.title.semantic.enabled", value: "0" });
    await invoke("set_setting", { key: "chat.lastModel", value: JSON.stringify({ providerId: provider.providerId, modelId: provider.model }) });
    const project = await invoke<{ id: string }>("create_project", { name: `Full reverse slot ${reservation.slot}`, kind: "code", rootUri: projectRoot });
    projectId = project.id; record.projectId = projectId;
    if (config.experimentId === "reverse-augmentation-20261212") record.t0 = await invoke("smoke_reverse_coverage_tree", { projectId, phase: "t0", runId: null });
    await invoke("orchestration_authorize", { projectId, enabled: true, reason: "Reserved limited full-source experiment; explicit loopback model and fresh owned data" });
    const draft = await invoke<{ definition: FlowDefinition; templateVersion: number }>("orchestration_reverse_default", { projectId });
    const expectedVersion = config.experimentId === "reverse-augmentation-20261212" ? 4 : 3;
    demand("Native default matches admitted version with 18 nodes and restricted Claude reviewers", draft.templateVersion === expectedVersion && draft.definition.nodes.length === 18
      && draft.definition.nodes.filter(node => node.type === "review").every(node => node.config.reviewInputMode === "restricted_artifact_read" && array(node.config.members).every(member => object(member).cli === "claude")));
    record.defaultDefinition = draft.definition;
    const definition = structuredClone(draft.definition);
    const start = definition.nodes.find(node => node.type === "start")!;
    // Explicit experiment scheduling parameters only; no topology, prompt or business-contract rewriting.
    start.config.parallelism = 2; start.config.maxRunMinutes = 120;
    if (config.experimentId === "reverse-augmentation-20261212") {
      demand("New mode is explicit and baseline version is supported", ["source-only", "augment-existing"].includes(String(config.reverseMode)) && start.config.reverseAugmentationVersion === 1);
      start.config.reverseMode = config.reverseMode;
      report.experimentId = config.experimentId; report.reverseMode = config.reverseMode;
    }
    demand("Both stages retain three business review attempts", definition.nodes.filter(node => node.id === "requirements-gate" || node.id === "documents-gate").every(node => node.config.maxReturns === 2));
    demand("Native full graph validates", (await invoke<unknown[]>("orchestration_flow_validate", { definition })).length === 0);
    const saved = await invoke<{ id: string; revision: number; definition: FlowDefinition }>("orchestration_flow_save", { input: { projectId, scope: "code", id: null, name: `Full native reverse slot ${reservation.slot}`, description: "Limited real model experiment; actual candidate/review results, not fixed success", revision: 0, definition } });
    record.flowId = saved.id; demand("Native save preserves all experiment fields", canonicalNativeJson(saved.definition) === canonicalNativeJson(definition));
    const target = { projectId, flowId: saved.id };
    await invoke("orchestration_flow_publish", { ...target, revision: saved.revision });
    const plan = await invoke<PlanPrepare>("orchestration_plan_prepare", target); record.plan = plan;
    demand("Full plan has no blockers or truncated source", plan.blockers.length === 0 && !!plan.sourceScope?.fileCount && !plan.sourceScope.truncated);
    await invoke("smoke_reverse_coverage_claim");
    const running = await invoke<{ id: string }>("orchestration_run_now", { ...target, requestId: reservation.requestId, planHash: plan.planHash, sourceScopeHash: plan.sourceScope?.manifestHash, sourceConsent: true });
    runId = running.id; record.runId = runId; record.status = "running"; await persist();
    const deadline = Date.now() + 7200000;
    let final: RunDetail;
    while (true) {
      final = await invoke<RunDetail>("orchestration_run_get", { projectId, runId }); record.final = final;
      if (["succeeded", "failed", "cancelled", "waiting_human"].includes(final.status)) break;
      if (Date.now() >= deadline) { await invoke("orchestration_run_cancel", { projectId, runId }).catch(() => {}); throw new Error("Full experiment timed out; cancellation requested, terminal result unverified"); }
      await pause(1000);
    }
    record.nativeStatus = final.status; record.status = final.status; report.status = final.status;
    record.reviewStates = final.nodes.filter(node => node.type === "review").map(node => ({ nodeId: node.nodeId, status: node.status, reason: node.reason, review: node.review }));
    // Collect every candidate attempt for this run, including failed/partial registration candidates.
    const attempts = [...final.nodes, ...(final.history ?? [])];
    const collected: unknown[] = []; let offset = 0;
    while (true) {
      const page = await invoke<{ items: unknown[]; total: number; hasMore: boolean }>("orchestration_reverse_candidates_page", { projectId, runId, offset, limit: 50 });
      if (page.hasMore && !page.items.length) throw new Error("Candidate page failed to advance");
      for (const value of page.items) {
        const item = object(value); demand("Candidate is scoped to this native run", item.runId === runId);
        const candidate = object(item.requirements);
        const node = attempts.find(attempt => attempt.id === item.nodeRunId);
        const entry: Record<string, unknown> = { ...item, counts: Object.fromEntries(["epics", "features", "stories", "acceptanceCriteria", "coverage"].map(key => [key, array(candidate[key]).length])), validation: candidate.validation };
        if (node?.artifact?.candidateHandoff) {
          const handoff = object(node.artifact.candidateHandoff);
          entry.candidateHandoff = handoff;
          try {
            const artifact = await readFullCandidateArtifact(String(projectRoot), String(handoff.path), String(handoff.hash));
            demand("Attempt candidate exact bytes/hash and EFS/AC match", artifact.sourceHash === handoff.hash && canonicalNativeJson(JSON.parse(artifact.text)) === canonicalNativeJson(candidate));
            entry.candidateHash = artifact.sourceHash; entry.hashStatus = "verified";
          } catch (error) {
            // Keep the complete query candidate for scoring; I/O limits never erase it or fake hash proof.
            entry.hashStatus = "failed-or-unverified"; entry.hashError = String(error); record.collectionStatus = "partial-unverified";
          }
        } else entry.hashStatus = "unavailable-not-verified";
        if (node?.output) { try { const output = object(JSON.parse(node.output)); entry.registrationReceipt = output.receipt ?? null; entry.registrationState = node.artifact?.registrationState ?? null; } catch { entry.receiptStatus = "unavailable-not-verified"; } }
        collected.push(entry);
      }
      offset += page.items.length;
      if (!page.hasMore) { demand("All candidate attempts collected without a fixed count", collected.length === page.total); break; }
    }
    record.candidates = collected;
    record.requirementsPage = await invoke<RequirementNode[]>("read_requirements", { projectId });
    if (config.experimentId === "reverse-augmentation-20261212") record.t1 = await invoke("smoke_reverse_coverage_tree", { projectId, phase: "t1", runId });
    record.note = "Actual final status is preserved, including failed/incomplete/partial. Candidate list is per run, not cumulative page counts; no similarity or user acceptance inferred.";
  } catch (error) {
    record.error = String(error);
    // Never turn a failed native result into a successful experiment because collection finished.
    if (!["failed", "cancelled", "incomplete", "partial", "waiting_human"].includes(String(record.status))) record.status = "failed-or-unverified";
    report.status = record.status;
    if (runId && projectId) record.lastObserved = await invoke<RunDetail>("orchestration_run_get", { projectId, runId }).catch(() => null);
  }
  await persist();
}
