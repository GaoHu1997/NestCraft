import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { ReverseReviewHost } from "../src/modules/orchestration/ReverseReviewHost";
import type { ReverseReconcileDecision, ReverseReconcileFieldPath, ReverseReconcileSnapshot } from "../src/modules/orchestration/types";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/modules/orchestration/orchestration.css";
import "../src/modules/orchestration/cr143.css";
import "../src/modules/orchestration/cr143-run.css";

interface FixtureCall { command: string; args: Record<string, unknown> }
interface FixtureWindow extends Window {
  __TAURI_INTERNALS__: Record<string, unknown>;
  __TAURI_EVENT_PLUGIN_INTERNALS__: Record<string, unknown>;
  __CR151_REVIEW_HARNESS__: { calls: FixtureCall[]; getSnapshot: () => ReverseReconcileSnapshot };
}

const fixtureWindow = window as unknown as FixtureWindow;
const query = new URLSearchParams(location.search);
const theme = query.get("theme") === "dark" ? "dark" : "light";
const driftOnSave = query.has("drift");
const readOnly = query.has("readonly");
const projectId = "cr151-isolated-project";
const runId = "cr151-isolated-run";
const calls: FixtureCall[] = [];
const emptyFields = { title: "", content: "", acceptanceCriteria: [] };
const storyCandidate = {
  title: "代码取消预约",
  content: "由预约服务处理取消流程。",
  acceptanceCriteria: [
    "AC-STORY-018-01：预约人可在开始前 6 小时取消并释放名额。",
    "AC-STORY-018-02：已取消的预约不能重复取消。",
  ],
};
const storyLocal = {
  title: "人工调整过的取消预约",
  content: "保留人工补充的退款规则。",
  acceptanceCriteria: [
    "AC-STORY-018-01：预约人可在开始前 12 小时取消并释放名额。",
    "AC-STORY-018-03：人工补充的退款说明仍需保留。",
  ],
};
const difference = (path: ReverseReconcileFieldPath, local: unknown, code: unknown, state: string, hash: string) => ({
  path,
  baselineCode: local,
  baselineLocal: local,
  local,
  code,
  state,
  differenceHash: hash,
  decision: null,
});

const candidateItem = {
  candidateKey: "candidate-epic-reservation",
  candidateAnchor: "epic:reservation-platform",
  mappingId: null,
  identityId: "identity-epic-reservation",
  kind: "epic" as const,
  parentKey: null,
  parentEntityId: null,
  localEntityId: null,
  localSourceUri: null,
  localDocumentHash: null,
  matchState: "unmatched_candidate",
  matchReason: "隔离验证：当前需求树没有对应史诗。",
  matchScore: 0,
  candidateDifferenceHash: "candidate-epic-hash-v1",
  candidateDecision: null,
  fields: [],
  evidenceIds: ["evidence-reservation-entry"],
  candidate: { title: "预约平台业务目标", content: "支持用户预约、管理与取消服务。", acceptanceCriteria: [] },
  local: { ...emptyFields },
  evidence: [{ id: "evidence-reservation-entry", path: "src/reservation/service.ts", startLine: 18, endLine: 34 }],
};

const storyItem = {
  candidateKey: "candidate-story-cancellation",
  candidateAnchor: "story:reservation-cancellation",
  mappingId: "identity-story-cancellation",
  identityId: "identity-story-cancellation",
  kind: "story" as const,
  parentKey: "candidate-feature-reservation",
  parentEntityId: "FEAT-004",
  localEntityId: "STORY-018",
  localSourceUri: "docs/Plan/Story/STORY-018-取消预约.md",
  localDocumentHash: "local-document-hash-v1",
  matchState: "matched",
  matchReason: "依据已确认的映射记录找到同一用户故事。",
  matchScore: 1,
  candidateDifferenceHash: "candidate-story-hash-v1",
  candidateDecision: null,
  fields: [
    difference("title", storyLocal.title, storyCandidate.title, "code_only", "difference-title-v1"),
    difference("content", storyLocal.content, storyCandidate.content, "conflict", "difference-content-v1"),
    difference("acceptanceCriteria:AC-STORY-018-01", storyLocal.acceptanceCriteria[0], storyCandidate.acceptanceCriteria[0], "conflict", "difference-criteria-01-v1"),
    difference("acceptanceCriteria:AC-STORY-018-02", null, storyCandidate.acceptanceCriteria[1], "code_only", "difference-criteria-02-v1"),
    difference("acceptanceCriteria:local:AC-STORY-018-03", storyLocal.acceptanceCriteria[1], null, "local_only", "difference-criteria-03-v1"),
  ],
  evidenceIds: ["evidence-cancellation-service"],
  candidate: storyCandidate,
  local: storyLocal,
  evidence: [{ id: "evidence-cancellation-service", path: "src/reservation/cancellation.ts", startLine: 42, endLine: 81 }],
};

function createFiller(index: number) {
  return {
    candidateKey: `candidate-story-${index}`,
    candidateAnchor: `story:reservation-${index}`,
    mappingId: `identity-story-${index}`,
    identityId: `identity-story-${index}`,
    kind: "story" as const,
    parentKey: "candidate-feature-reservation",
    parentEntityId: "FEAT-004",
    localEntityId: `STORY-${String(index + 30).padStart(3, "0")}`,
    localSourceUri: `docs/Plan/Story/STORY-${String(index + 30).padStart(3, "0")}-合成样例.md`,
    localDocumentHash: `local-document-hash-${index}`,
    matchState: "matched",
    matchReason: "同一业务身份的合成回归样例。",
    matchScore: 1,
    candidateDifferenceHash: `candidate-hash-${index}`,
    candidateDecision: null,
    fields: [
      difference("title", `预订能力 ${index}`, `预订能力 ${index}`, "same", `same-title-${index}`),
      difference("content", "保留人工需求正文。", "保留人工需求正文。", "same", `same-content-${index}`),
      difference("acceptanceCriteria", ["状态与范围一致。"], ["状态与范围一致。"], "same", `same-criteria-${index}`),
    ],
    evidenceIds: ["evidence-reservation-entry"],
    candidate: { title: `预订能力 ${index}`, content: "保留人工需求正文。", acceptanceCriteria: ["状态与范围一致。"] },
    local: { title: `预订能力 ${index}`, content: "保留人工需求正文。", acceptanceCriteria: ["状态与范围一致。"] },
    evidence: [{ id: "evidence-reservation-entry", path: "src/reservation/service.ts", startLine: 18, endLine: 34 }],
  };
}

let snapshot: ReverseReconcileSnapshot = {
  projectId,
  runId,
  candidateHash: "candidate-hash-cr151-v1",
  sourceManifestHash: "source-manifest-hash-cr151-v1",
  localManifestHash: "local-manifest-hash-cr151-v1",
  reviewHash: "review-hash-cr151-v1",
  items: [candidateItem, storyItem, ...Array.from({ length: 26 }, (_, index) => createFiller(index + 1))],
  readOnly,
  blockReasons: readOnly ? ["隔离验证：宿主返回只读快照。"] : [],
};

let driftApplied = false;
let reconcileCalls = 0;
const receiptTargets = () => [
  { targetId: "create-epic-reservation", entityId: "EPIC-002", kind: "epic", path: "docs/Plan/Epic/EPIC-002-预约平台业务目标.md", action: "create", expectedHash: null, newHash: "new-epic-hash", state: "applied" },
  { targetId: "update-story-cancellation", entityId: "STORY-018", kind: "story", path: "docs/Plan/Story/STORY-018-取消预约.md", action: "update", expectedHash: "local-document-hash-v1", newHash: "new-story-hash", state: "applied" },
];
const longReviewContent = Array.from({ length: 48 }, (_, index) => `## 隔离预览段落 ${index + 1}\n验证长预览、嵌套滚动和原文保护行为。`).join("\n\n");

const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command.startsWith("plugin:event|")) return 1;
  if (args.projectId !== projectId) throw new Error("隔离 IPC：项目不匹配。");
  if (command === "orchestration_reverse_reconcile_compare") {
    if (args.runId !== runId) throw new Error("隔离 IPC：运行不匹配。");
    return structuredClone(snapshot);
  }
  if (command === "orchestration_reverse_reconcile_save") {
    if (args.reviewHash !== snapshot.reviewHash) throw new Error("隔离 IPC：审核 hash 已变化。");
    const decisions = args.decisions as ReverseReconcileDecision[];
    for (const decision of decisions) {
      const item = snapshot.items.find(candidate => candidate.identityId === decision.identityId);
      if (!item) continue;
      if (decision.path === "$candidate") item.candidateDecision = decision.choice;
      else {
        const field = item.fields.find(candidate => candidate.path === decision.path);
        if (field && field.differenceHash === decision.differenceHash) {
          field.decision = decision.choice;
          field.selectedValue = decision.selectedValue;
        }
      }
    }
    if (driftOnSave && !driftApplied) {
      const item = snapshot.items.find(candidate => candidate.identityId === storyItem.identityId)!;
      const field = item.fields.find(candidate => candidate.path === "content")!;
      field.differenceHash = "difference-content-v2";
      field.local = "同事更新后的本地业务说明。";
      field.code = "代码变更后的业务说明。";
      field.decision = null;
      field.selectedValue = undefined;
      snapshot.reviewHash = "review-hash-cr151-v2";
      driftApplied = true;
    }
    return structuredClone(snapshot);
  }
  if (command === "orchestration_reverse_reconcile_prepare") {
    if (args.reviewHash !== snapshot.reviewHash) throw new Error("隔离 IPC：审核 hash 已变化，需重新比对。");
    const decisions = args.decisions as ReverseReconcileDecision[];
    const targets: Array<Record<string, unknown>> = [];
    if (decisions.some(decision => decision.identityId === candidateItem.identityId && decision.path === "$candidate" && decision.choice === "accept_code")) {
      targets.push({
        targetId: "create-epic-reservation", identityId: candidateItem.identityId, entityId: "EPIC-002", kind: "epic", path: "docs/Plan/Epic/EPIC-002-预约平台业务目标.md",
        action: "create", newHash: "new-epic-hash", fields: candidateItem.candidate, codeFields: candidateItem.candidate, parentEntityId: null, candidateAnchor: candidateItem.candidateAnchor,
        content: `# EPIC-002 预约平台业务目标\n\n## 业务目标\n支持用户预约、管理与取消服务。\n\n${longReviewContent}\n\n## 来源\n本段来自宿主生成的完整新增文档。\n`,
      });
    }
    const storyDecisions = decisions.filter(decision => decision.identityId === storyItem.identityId && decision.path !== "$candidate");
    if (storyDecisions.length) {
      const fields = { ...storyLocal };
      for (const decision of storyDecisions) {
        if (decision.path === "title" && decision.choice === "accept_code") fields.title = storyCandidate.title;
        if (decision.path === "content" && decision.choice === "manual_merge") fields.content = String(decision.selectedValue ?? "");
        if (decision.path === "acceptanceCriteria:AC-STORY-018-01" && decision.choice === "manual_merge") {
          fields.acceptanceCriteria[0] = String(decision.selectedValue ?? "");
        }
        if (decision.path === "acceptanceCriteria:AC-STORY-018-02" && decision.choice === "accept_code") {
          fields.acceptanceCriteria.push(storyCandidate.acceptanceCriteria[1]);
        }
      }
      targets.push({
        targetId: "update-story-cancellation", identityId: storyItem.identityId, entityId: "STORY-018", kind: "story", path: storyItem.localSourceUri,
        action: "update", expectedHash: storyItem.localDocumentHash, newHash: "new-story-hash", fields, codeFields: storyCandidate, parentEntityId: "FEAT-004", candidateAnchor: storyItem.candidateAnchor,
        content: `# STORY-018 ${fields.title}\n\n## 用户故事\n我是预约用户，希望能取消预约。\n\n## 业务说明\n${fields.content}\n\n## 验收标准\n${fields.acceptanceCriteria.map(criterion => `- ${criterion}`).join("\n")}\n\n## 人工补充\n不得删除既有人工备注。\n`,
      });
    }
    return {
      projectId, runId, planId: "reconcile-plan-cr151-v1", planHash: "plan-hash-cr151-v1", reviewHash: snapshot.reviewHash,
      candidateHash: snapshot.candidateHash, sourceManifestHash: snapshot.sourceManifestHash, localManifestHash: snapshot.localManifestHash, targets, state: "prepared",
    };
  }
  if (command === "orchestration_reverse_reconcile_apply") {
    return { projectId, runId, planId: args.planId, planHash: args.expectedPlanHash, reviewHash: snapshot.reviewHash, candidateHash: snapshot.candidateHash, state: "partial", error: "合成夹具：模拟第一次写入中断。", targets: receiptTargets().map(target => ({ ...target, state: "partial" })) };
  }
  if (command === "orchestration_reverse_reconcile_reconcile") {
    reconcileCalls++;
    return { projectId, runId, planId: args.planId, planHash: args.expectedPlanHash, reviewHash: snapshot.reviewHash, candidateHash: snapshot.candidateHash, state: reconcileCalls === 1 ? "applied" : "unknown", error: null, targets: receiptTargets() };
  }
  throw new Error(`隔离 IPC 禁止未登记命令：${command}`);
};

fixtureWindow.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined };
fixtureWindow.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
fixtureWindow.__CR151_REVIEW_HARNESS__ = { calls, getSnapshot: () => structuredClone(snapshot) };
document.documentElement.dataset.theme = theme;
installScrollbarReveal();

function IsolatedReviewDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);

  return <>
    <main className="cr151-fixture-shell">
      <header className="cr151-fixture-head"><strong>流程编排 · 运行记录</strong><span>隔离 IPC 合成样例 · 不访问或写入真实项目</span></header>
      <section className="cr151-fixture-background" aria-hidden="true"><div className="cr151-fixture-sidebar"><strong>项目任务</strong><span>预约平台工作流</span><span>已运行的逆向扫描</span></div><div className="cr151-fixture-workspace"><h1>预约平台工作流</h1><p>代码逆向 · 第 3 轮已完成</p><div className="cr151-fixture-cards"><span>源码入口</span><span>业务域取证</span><span>候选审核</span></div></div></section>
    </main>
    <dialog ref={dialog} className="cr151-review-dialog" aria-label="逆向候选审核">
      <header className="cr151-review-toolbar"><div><strong>逆向结果</strong><small>预约平台 · reverse@5 · 隔离运行</small></div><span className="cr143-run-badge succeeded">成功</span><button type="button" className="orch-btn cr151-review-close" aria-label="关闭逆向审核" onClick={() => dialog.current?.close()}>×</button></header>
      <div className="cr151-review-host"><ReverseReviewHost projectId={projectId} runId={runId} visible /></div>
    </dialog>
  </>;
}

createRoot(document.getElementById("root")!).render(<IsolatedReviewDialog />);
